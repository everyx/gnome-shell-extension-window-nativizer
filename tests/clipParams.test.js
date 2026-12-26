/**
 * RoundedClipEffect upload-decision unit tests (jasmine-gjs).
 * Run: pnpm test
 */

import {BODY_SETTLE_TOLERANCE, clipShouldRun, clipGeometryChanges, clipParamChanges, cutParityWarning, cutsParted, effectiveCornerRadius, hasOffscreenArea, outlineVector, paintPlan, resolveBodyAuthority, resolveClipSize, resolvePaintBody, settleClipBody, windowResizedSince} from '../src/effects/clipParams.js';

const insets = (left, top, right, bottom) => ({left, top, right, bottom});
const MONITOR_SCALE_4_3 = 4 / 3;

/** @returns {object} A cached params state built from raw setParams arguments */
function state({inset = insets(0, 0, 0, 0), radius = 8, outline = null,
    erase = false, clearStroke = false, scale = 1.0} = {}) {
    return {
        insets: inset,
        radius,
        outline: outlineVector(outline),
        erase,
        clearStroke,
        scale,
    };
}

/** @returns {object} A setParams call payload */
function params({inset = insets(0, 0, 0, 0), radius = 8, outline = null,
    erase = false, clearStroke = false, scale = 1.0} = {}) {
    return {insets: inset, radius, outline, erase, clearStroke, scale};
}

describe('clipParamChanges', () => {
    it('changes nothing for an identical call, so setParams does not repaint', () => {
        const changes = clipParamChanges(state(), params());
        expect(changes.changed).toBe(false);
        expect(changes.scale).toBeUndefined();
        expect(changes.radius).toBeUndefined();
        expect(changes.outline).toBeUndefined();
        expect(changes.erase).toBeUndefined();
        expect(changes.clearStroke).toBeUndefined();
        expect(changes.frame).toBeUndefined();
    });

    it('reports only the radius when the radius moves', () => {
        const changes = clipParamChanges(state({radius: 8}), params({radius: 12}));
        expect(changes.changed).toBe(true);
        expect(changes.radius).toBe(12);
        expect(changes.scale).toBeUndefined();
        expect(changes.outline).toBeUndefined();
        expect(changes.erase).toBeUndefined();
        expect(changes.clearStroke).toBeUndefined();
        expect(changes.frame).toBeUndefined();
    });

    it('invalidates the cached frame when the insets move', () => {
        const changes = clipParamChanges(state(), params({inset: insets(1, 2, 3, 4)}));
        expect(changes.changed).toBe(true);
        expect(changes.frame).toBe(true);
        expect(changes.radius).toBeUndefined();
        expect(changes.scale).toBeUndefined();
    });

    it('reports every decision from a null previous', () => {
        const changes = clipParamChanges(null, params({
            inset: insets(1, 2, 3, 4), radius: 14, outline: {color: [255, 0, 0], alpha: 0.5},
            erase: true, clearStroke: true, scale: 2,
        }));
        expect(changes.changed).toBe(true);
        expect(changes.scale).toBe(2);
        expect(changes.radius).toBe(14);
        expect(changes.outline).toEqual([1, 0, 0, 0.5]);
        expect(changes.erase).toBe(true);
        expect(changes.clearStroke).toBe(true);
        expect(changes.frame).toBe(true);
    });

    it('normalizes an outline against the cached vec4, not the raw object', () => {
        const cached = state({outline: {color: [255, 128, 0], alpha: 0.25}});
        expect(cached.outline).toEqual([1, 128 / 255, 0, 0.25]);
        expect(clipParamChanges(cached, params({outline: {color: [1, 128 / 255, 0], alpha: 0.25}})).outline)
            .toBeUndefined();
        expect(clipParamChanges(cached, params({outline: {color: [1, 0.5, 0], alpha: 0.25}})).outline)
            .toEqual([1, 0.5, 0, 0.25]);
    });

    it('leaves an invalid scale out of the decisions', () => {
        expect(clipParamChanges(state({scale: 1}), params({scale: 0})).changed).toBe(false);
        expect(clipParamChanges(state({scale: 1}), params({scale: Number.NaN})).changed).toBe(false);
    });

    it('reports the scale alone when the monitors the buffer reaches do not change', () => {
        // The target is allocated at the highest scale the buffer reaches, not at the frame's, so a
        // frame that moves onto another monitor with the same set in reach moves the body's scale
        // and leaves the FBO's allocation alone - which is why only the candidate set rebuilds it.
        const reached = [1, MONITOR_SCALE_4_3, 2];
        const changes = clipParamChanges(
            {...state({scale: 1}), candidates: reached},
            {...params({scale: MONITOR_SCALE_4_3}), candidates: reached});
        expect(changes.scale).toBe(MONITOR_SCALE_4_3);
        expect(changes.candidates).toBeUndefined();
    });
});

describe('resolveClipSize', () => {
    it('prefers the target read while it is usable', () => {
        expect(resolveClipSize({width: 825, height: 960}, {width: 825, height: 960}))
            .toEqual({width: 825, height: 960});
        expect(resolveClipSize({width: 800, height: 600}, {width: 825, height: 960}))
            .toEqual({width: 800, height: 600});
    });

    it('falls back to the window actor when the target read is not usable', () => {
        // The Wayland surface container at 0x0 while the window actor is healthy: the container's
        // surface child still paints at full size, so the window actor is the authority.
        expect(resolveClipSize({width: 0, height: 0}, {width: 825, height: 960}))
            .toEqual({width: 825, height: 960});
        expect(resolveClipSize({width: 0, height: 960}, {width: 825, height: 960}))
            .toEqual({width: 825, height: 960});
        expect(resolveClipSize({width: 825, height: -1}, {width: 825, height: 960}))
            .toEqual({width: 825, height: 960});
    });

    it('is degenerate only when neither the target nor the window actor has an extent', () => {
        expect(resolveClipSize({width: 0, height: 0}, {width: 0, height: 0})).toBeNull();
        expect(resolveClipSize(null, null)).toBeNull();
        expect(resolveClipSize({width: 0, height: 0}, undefined)).toBeNull();
    });

    it('holds one verdict across successive paints for a healthy window, whatever the target reads', () => {
        const windowActor = {width: 825, height: 960};
        // The container's allocation read flaps 0 -> real -> 0 across paints (a buffer swap while
        // opening, a lagging layout during a drag). The resolved size must not follow the unusable
        // reads, so the clip neither suspends nor re-enables per paint.
        for (const targetRead of [0, 825, 0, 0, 825]) {
            const size = resolveClipSize(
                {width: targetRead, height: targetRead ? 960 : 0}, windowActor);
            expect(size).withContext(`target read ${targetRead}`).toEqual({width: 825, height: 960});
        }
    });
});

describe('windowResizedSince (is a resize in flight)', () => {
    it('reports a moved window size and not a standing one', () => {
        expect(windowResizedSince({width: 802, height: 600}, {width: 800, height: 600})).toBeTrue();
        expect(windowResizedSince({width: 800, height: 602}, {width: 800, height: 600})).toBeTrue();
        expect(windowResizedSince({width: 800, height: 600}, {width: 800, height: 600})).toBeFalse();
    });

    it('treats an unknown size on either side as not a resize', () => {
        // With no previous pass there is nothing to compare, and a failed read is not movement.
        expect(windowResizedSince({width: 800, height: 600}, null)).toBeFalse();
        expect(windowResizedSince(null, {width: 800, height: 600})).toBeFalse();
        expect(windowResizedSince({width: 0, height: 0}, {width: 800, height: 600})).toBeFalse();
    });
});

describe('resolveBodyAuthority (resize-aware body authority)', () => {
    it('keeps the target preference in steady state', () => {
        expect(resolveBodyAuthority({width: 800, height: 600}, {width: 825, height: 960}, false))
            .toEqual({width: 800, height: 600});
    });

    it('prefers the window actor while a resize is in flight', () => {
        // The container trails the actor by 2px; the actor is the fresh read the cut must follow.
        expect(resolveBodyAuthority({width: 798, height: 600}, {width: 800, height: 600}, true))
            .toEqual({width: 800, height: 600});
    });

    it('falls back to the other read when the preferred one has no extent', () => {
        expect(resolveBodyAuthority({width: 800, height: 600}, {width: 0, height: 0}, true))
            .toEqual({width: 800, height: 600});
        expect(resolveBodyAuthority({width: 0, height: 0}, {width: 800, height: 600}, false))
            .toEqual({width: 800, height: 600});
        expect(resolveBodyAuthority({width: 0, height: 0}, {width: 0, height: 0}, true)).toBeNull();
    });
});

describe('settleClipBody (do not act on an unsettled target/actor pair)', () => {
    it('says whether it could read the window at all, which the report needs', () => {
        // Deciding needs both of the window's own readings, and so does reporting: a settle with no
        // size to compare against is not undecided about the window, it is blind to it.
        const size = {width: 400, height: 300};
        expect(settleClipBody(size, size, null, null, size, size).windowKnown).toBeTrue();
        expect(settleClipBody(size, size, null, null, null, size).windowKnown).toBeFalse();
        // The first pass of a window: nothing to compare this size against yet.
        expect(settleClipBody(size, size, null, null, size, null).windowKnown).toBeFalse();
    });

    it('acts on the fresh body when the target and the window actor agree', () => {
        const settled = settleClipBody({width: 400, height: 300}, {width: 400, height: 300}, null);
        expect(settled.authority).toEqual({width: 400, height: 300});
        expect(settled.body).toEqual({width: 400, height: 300});
        expect(settled.unsettled).toBeFalse();
    });

    it('holds the previous body while the two disagree, and re-arms when they agree', () => {
        const previous = {width: 402, height: 300};
        const held = settleClipBody({width: 400, height: 300}, {width: 402, height: 300}, previous);
        expect(held.unsettled).toBeTrue();
        expect(held.body).toEqual(previous);
        // The fresh read is still named, so the shadow can warn on it while the cut stays put.
        expect(held.authority).toEqual({width: 400, height: 300});

        // The two reads agree again: the fresh body is acted on at once - no latch to the held one.
        const restored = settleClipBody({width: 404, height: 300}, {width: 404, height: 300}, held.body);
        expect(restored.unsettled).toBeFalse();
        expect(restored.body).toEqual({width: 404, height: 300});
    });

    it('is silent for a sub-pixel difference and uses the target read', () => {
        // `buffer / scale` on a fractional monitor leaves this residue by construction. 0.8px is
        // below the settle tolerance and above the old 0.5px body tolerance.
        const settled = settleClipBody({width: 400.8, height: 300}, {width: 400, height: 300}, null);
        expect(settled.unsettled).toBeFalse();
        expect(settled.body).toEqual({width: 400.8, height: 300});
    });

    it('treats a degenerate target read as the documented fallback, not a disagreement', () => {
        const settled = settleClipBody({width: 0, height: 0}, {width: 400, height: 300}, null);
        expect(settled.unsettled).toBeFalse();
        expect(settled.body).toEqual({width: 400, height: 300});
    });

    it('treats a difference of exactly the tolerance as agreement, as the warning does', () => {
        const atTolerance = settleClipBody(
            {width: 400 + BODY_SETTLE_TOLERANCE, height: 300}, {width: 400, height: 300},
            {width: 402, height: 300});
        expect(atTolerance.unsettled).toBeFalse();
        expect(atTolerance.body).toEqual({width: 400 + BODY_SETTLE_TOLERANCE, height: 300});
    });

    it('holds the previous body once the difference passes the tolerance', () => {
        const past = settleClipBody(
            {width: 400 + BODY_SETTLE_TOLERANCE + 0.01, height: 300}, {width: 400, height: 300},
            {width: 402, height: 300});
        expect(past.unsettled).toBeTrue();
        expect(past.body).toEqual({width: 402, height: 300});
    });

    // A window that declares a ring: both reads name the same buffer box - Mutter sizes the
    // window actor from the window's buffer rect and the clip target is only adopted when its
    // geometry matches that same rect - so the pair reads exactly as it does on any other
    // window. The reference is that same buffer box, which is why the ring cannot reach the
    // verdict: the frame is the buffer minus the client's own extents, so reading it here left
    // every ring window unable to confirm either read.
    it('reads the same buffer box from both sides on a window that declares a ring', () => {
        const buffer = {width: 850, height: 650};
        const settled = settleClipBody(buffer, buffer, buffer, buffer, buffer, buffer);
        expect(settled.unsettled).toBeFalse();
        expect(settled.body).toEqual(buffer);

        // A stale half - one reader not yet written to the new buffer - is confirmed against the
        // buffer: the other read matches it, so the fresh one is acted on at once.
        const fresh = settleClipBody(buffer, {width: 848, height: 648}, buffer, buffer, buffer, buffer);
        expect(fresh.unsettled).toBeFalse();
        expect(fresh.body).toEqual(buffer);
    });

    it('holds the previous body when it moves between passes and the window size stands still', () => {
        // The focus hand-off: the target and the window actor trail together by a whole pixel, so
        // the pair comparison sees agreement, while the window's own frame has not changed. The
        // body's movement since the previous pass is the tell, and both cuts keep the old body.
        const held = settleClipBody({width: 798, height: 600}, {width: 798, height: 600},
            {width: 800, height: 600}, {width: 800, height: 600},
            {width: 800, height: 600}, {width: 800, height: 600});
        expect(held.unsettled).toBeTrue();
        expect(held.body).toEqual({width: 800, height: 600});
        // The fresh authority is still named, so the body-authority warning can report it.
        expect(held.authority).toEqual({width: 798, height: 600});
    });

    it('uses the new body when the window resized with it', () => {
        // The precondition is the focus-hand-off hold; the resize then moves the body and the
        // window's own frame together, so the new body is real and must be used.
        const held = settleClipBody({width: 798, height: 600}, {width: 798, height: 600},
            {width: 800, height: 600}, {width: 800, height: 600},
            {width: 800, height: 600}, {width: 800, height: 600});
        expect(held.unsettled).toBeTrue();
        const fresh = settleClipBody({width: 700, height: 600}, {width: 700, height: 600},
            held.body, held.authority, {width: 700, height: 600}, {width: 800, height: 600});
        expect(fresh.unsettled).toBeFalse();
        expect(fresh.body).toEqual({width: 700, height: 600});
    });

    it('follows the window actor while a resize is in flight and the container lags', () => {
        // The interactive-resize case: the window actor has taken the new, larger size and the
        // surface container's allocation trails it by a frame, so the pair differs by 2px. The
        // window's own size moved with the actor, which says the actor is the fresh read; the cut
        // must track the frame the user is dragging, not the older, smaller container box. The
        // lagging pair is expected here, so it is not held.
        const resized = settleClipBody({width: 798, height: 600}, {width: 800, height: 600},
            {width: 796, height: 600}, {width: 798, height: 600},
            {width: 800, height: 600}, {width: 798, height: 600});
        expect(resized.unsettled).toBeFalse();
        expect(resized.authority).toEqual({width: 800, height: 600});
        expect(resized.body).toEqual({width: 800, height: 600});
    });

    it('resolves a persistent pair disagreement to the read the window own size confirms', () => {
        // First pass: the window's own size is unknown, so nothing confirms either read and the
        // previous body is held.
        const held = settleClipBody({width: 798, height: 600}, {width: 800, height: 600},
            {width: 798, height: 600});
        expect(held.unsettled).toBeTrue();
        expect(held.pairDisagreementStrikes).toBe(1);
        // The window's own size is now readable and matches the actor: that is the read it
        // confirms, so the actor is acted on instead of holding the stale container again.
        const settled = settleClipBody({width: 798, height: 600}, {width: 800, height: 600},
            held.body, held.authority, {width: 800, height: 600}, {width: 800, height: 600},
            BODY_SETTLE_TOLERANCE, held.pairDisagreementStrikes);
        expect(settled.unsettled).toBeFalse();
        expect(settled.body).toEqual({width: 800, height: 600});
    });

    it('bounds the pair hold: an unknown window size prefers the actor after the strike count', () => {
        // Neither read can be confirmed because the window's own size is unreadable, so the first
        // pass holds. The second counts the second consecutive disagreement and falls back to the
        // window actor rather than holding forever.
        const held = settleClipBody({width: 798, height: 600}, {width: 800, height: 600});
        expect(held.unsettled).toBeTrue();
        expect(held.body).toEqual({width: 798, height: 600});
        const settled = settleClipBody({width: 798, height: 600}, {width: 800, height: 600},
            held.body, held.authority, null, null, BODY_SETTLE_TOLERANCE, held.pairDisagreementStrikes);
        expect(settled.unsettled).toBeFalse();
        expect(settled.body).toEqual({width: 800, height: 600});
    });

    it('does not hold a body change below the tolerance', () => {
        // Precondition: a whole-pixel move from 799.5 to 798 is held.
        const held = settleClipBody({width: 798, height: 600}, {width: 798, height: 600},
            {width: 800, height: 600}, {width: 799.5, height: 600},
            {width: 800, height: 600}, {width: 800, height: 600});
        expect(held.unsettled).toBeTrue();
        // A sub-pixel move from the held authority is the normal residue, not a hold.
        const normal = settleClipBody({width: 798.5, height: 600}, {width: 798.5, height: 600},
            held.body, held.authority, {width: 800, height: 600}, {width: 800, height: 600});
        expect(normal.unsettled).toBeFalse();
        expect(normal.body).toEqual({width: 798.5, height: 600});
    });

    it('treats a between-pass move of exactly the tolerance as movement', () => {
        const at = settleClipBody({width: 799, height: 600}, {width: 799, height: 600},
            {width: 800, height: 600}, {width: 800, height: 600},
            {width: 800, height: 600}, {width: 800, height: 600});
        expect(at.unsettled).toBeTrue();
        expect(at.body).toEqual({width: 800, height: 600});
    });

    it('does not latch: the hold clears once the body authority stops moving', () => {
        // The focus hand-off pass holds the previous body...
        const held = settleClipBody({width: 798, height: 600}, {width: 798, height: 600},
            {width: 800, height: 600}, {width: 800, height: 600},
            {width: 800, height: 600}, {width: 800, height: 600});
        expect(held.unsettled).toBeTrue();
        // ...and the very next pass acts on the fresh body, even though it still differs from the
        // held one: the authority no longer moved since the previous pass.
        const restored = settleClipBody({width: 798, height: 600}, {width: 798, height: 600},
            held.body, held.authority, {width: 800, height: 600}, {width: 800, height: 600});
        expect(restored.unsettled).toBeFalse();
        expect(restored.body).toEqual({width: 798, height: 600});
    });
});

describe('resolvePaintBody (the paint clock)', () => {
    const size = (width, height = 600) => ({width, height});
    // The plan the decoration hands for a pass: the reference points and the window's own size as
    // of the previous pass. The current window size is the third argument, read live at paint.
    const plan = ({
        previousBody = size(800), previousAuthority = size(800),
        previousWindowSize = size(800),
    } = {}) => ({previousBody, previousAuthority, previousWindowSize});

    it('answers a body whenever the paint got past its own size gate', () => {
        // The clip's paint suspends unless resolveClipSize found an extent, and that gate passes
        // exactly when the target or the window actor is paintable. Every such combination has an
        // authority, so a settled body is never null while the paint is still running. The paint
        // used to carry a `?? size` fallback for the case that cannot happen; this pins the reason
        // it could go.
        const bad = {width: 0, height: 0};
        const ok = size(800);
        for (const [target, actor] of [[ok, ok], [bad, ok], [ok, bad], [null, ok]]) {
            expect(resolveClipSize(target, actor)).withContext('paint is still running')
                .not.toBeNull();
            const settled = resolvePaintBody(target, actor, ok, plan());
            expect(settled.body).withContext('body is answered, never null').not.toBeNull();
        }
    });

    it('tracks the live window actor at every paint while a drag is in flight', () => {
        // The manager resolves once per debounced pass, so the plan is fixed with the reference
        // points from before; the window's own size and the actor grow every paint while the target
        // (surface container) trails. The body must follow the live actor, not freeze at the pass.
        const p = plan();
        const actorReads = [802, 804, 806, 808, 810];
        const containerReads = [800, 802, 804, 806, 808];
        for (let i = 0; i < actorReads.length; i++) {
            const settled = resolvePaintBody(size(containerReads[i]), size(actorReads[i]),
                size(actorReads[i]), p);
            expect(settled.body).withContext(`paint ${i}: actor ${actorReads[i]}, container ${containerReads[i]}`)
                .toEqual(size(actorReads[i]));
            expect(settled.unsettled).withContext(`paint ${i}`).toBeFalse();
        }
    });

    it('sees a resize on the first paint, before any pass has recorded it', () => {
        // The drag starts between two passes: the plan still carries the resting window size, but
        // the live window size has moved. The pair disagreement is then a resize, not an unsettled
        // read, so the actor is followed instead of holding the resting body.
        const p = plan({previousWindowSize: size(800)});
        const settled = resolvePaintBody(size(900), size(901), size(901), p);
        expect(settled.authority).toEqual(size(901));
        expect(settled.body).toEqual(size(901));
        expect(settled.unsettled).toBeFalse();
    });

    it('resolves an unsettled pair to the read the window own size confirms', () => {
        const settled = resolvePaintBody(size(798), size(800), size(800), plan());
        expect(settled.authority).toEqual(size(798));
        expect(settled.body).toEqual(size(800));
        expect(settled.unsettled).toBeFalse();
    });

    it('holds the previous body when it moves between passes with the window size unchanged', () => {
        // The focus hand-off: the target and the actor trail together, so the pair agrees while
        // the body moved since the previous pass. The window's own size is the independent tell:
        // it is still the previous one, so the fresh pair is stale and the body is held.
        const settled = resolvePaintBody(size(798), size(798), size(800), plan());
        expect(settled.authority).toEqual(size(798));
        expect(settled.body).toEqual(size(800));
        expect(settled.unsettled).toBeTrue();
    });

    it('is unchanged in steady state', () => {
        const settled = resolvePaintBody(size(800), size(800), size(800), plan());
        expect(settled.authority).toEqual(size(800));
        expect(settled.body).toEqual(size(800));
        expect(settled.unsettled).toBeFalse();
    });

    it('does not latch: once the authority stops moving the next paint uses the fresh body', () => {
        // The focus hand-off holds 800 against a 798 authority. The next pass carries that 798 as
        // the previous authority, so the fresh body is acted on rather than held forever.
        const held = resolvePaintBody(size(798), size(798), size(800), plan());
        expect(held.body).toEqual(size(800));
        const restored = resolvePaintBody(size(798), size(798), size(800),
            plan({previousBody: held.body, previousAuthority: held.authority}));
        expect(restored.body).toEqual(size(798));
        expect(restored.unsettled).toBeFalse();
    });

    it('treats a null plan as an unknown previous read, like the first pass', () => {
        const settled = resolvePaintBody(size(400), size(400), size(400), null);
        expect(settled.body).toEqual(size(400));
        expect(settled.unsettled).toBeFalse();
    });
});

describe('clipGeometryChanges', () => {
    const frame = (x, y, width, height) => ({x, y, width, height});

    it('reports nothing when the size and frame are unchanged', () => {
        const prev = {scale: 1, width: 800, height: 600, frame: frame(0, 0, 800, 600)};
        expect(clipGeometryChanges(prev, {scale: 1, width: 800, height: 600, frame: frame(0, 0, 800, 600)}))
            .toEqual({});
    });

    it('reports the frame alone when an inset invalidation changed its width', () => {
        const prev = {scale: 1, width: 800, height: 600, frame: frame(0, 0, -1, 600)};
        const changes = clipGeometryChanges(prev, {scale: 1, width: 800, height: 600, frame: frame(0, 0, 780, 600)});
        expect(changes.frame).toEqual([0, 0, 780, 600]);
        expect(changes.scale).toBeUndefined();
        expect(changes.size).toBeUndefined();
    });

    it('reports scale and size independently of the frame', () => {
        const prev = {scale: 1, width: 800, height: 600, frame: frame(0, 0, 800, 600)};
        const changes = clipGeometryChanges(prev, {scale: 2, width: 810, height: 600, frame: frame(0, 0, 800, 600)});
        expect(changes.scale).toBe(2);
        expect(changes.size).toEqual([810, 600]);
        expect(changes.frame).toBeUndefined();
    });
});

describe('paintPlan (what one paint acts on, decided as values)', () => {
    const box = (width, height) => ({width, height});
    const PHASE = {x: 0, y: 0};
    const pane = {left: 8, top: 8, right: 8, bottom: 8};
    const reads = (over = {}) => ({
        targetSize: box(400, 300), windowActorSize: box(400, 300), windowSize: box(400, 300),
        fbo: box(403, 303), scale: 1, candidates: [1], insets: pane, phase: PHASE,
        bodyPlan: null, ...over,
    });

    it('suspends when neither the target nor the window actor can be measured', () => {
        expect(paintPlan(reads({targetSize: null, windowActorSize: null})))
            .toEqual({suspend: 'no-size'});
        // A zero-extent target is unmeasured, not an empty window.
        expect(paintPlan(reads({targetSize: box(0, 300), windowActorSize: null})))
            .toEqual({suspend: 'no-size'});
    });

    it('stands the window actor in for a target that reads 0, as Clutter paints it', () => {
        const plan = paintPlan(reads({targetSize: box(0, 0)}));
        expect(plan.suspend).toBeNull();
        expect(plan.size).toEqual({width: 400, height: 300});
    });

    it('suspends rather than erasing the window when there is no phase to cut with', () => {
        // Insets larger than the body clamp to it rather than degenerating the frame, so a missing
        // phase is the only way to reach this gate in practice.
        expect(paintPlan(reads({phase: null}))).toEqual({suspend: 'no-frame'});
        expect(paintPlan(reads({insets: {left: 300, top: 300, right: 300, bottom: 300}}))
            .frame.width).toBeGreaterThan(0);
    });

    it('folds the phase into the frame, so a half-pixel lands on the physical grid', () => {
        // The one property that ties the plan to the shader: 8px of inset at 1.25 plus the 0.3
        // logical px Mutter snapped to is 8.3, and that is what uFrame must carry.
        const wide = {targetSize: box(500, 400), windowActorSize: box(500, 400),
            windowSize: box(500, 400), fbo: box(504, 404), scale: 1.25, candidates: [1.25]};
        expect(paintPlan(reads({...wide, phase: {x: 0.3, y: 0}})).frame)
            .toEqual({x: 8.3, y: 8, width: 484, height: 384});
        expect(paintPlan(reads({...wide, phase: {x: 0, y: 0}})).frame)
            .toEqual({x: 8, y: 8, width: 484, height: 384});
    });

    it('hands back the size, the frame and the box when everything is readable', () => {
        const plan = paintPlan(reads());
        expect(plan.suspend).toBeNull();
        expect(plan.size).toEqual({width: 400, height: 300});
        expect(plan.frame).toEqual(jasmine.objectContaining({x: 8, y: 8, width: 384, height: 284}));
        expect(plan.box.extent).toEqual({width: 403, height: 303});
    });

    it('lays the shader box out from the paint volume while the frame keeps the actor size', () => {
        const plan = paintPlan(reads({
            targetSize: box(1119, 653), windowActorSize: box(1119, 653), windowSize: box(1119, 653),
            paintBox: {x: 0, y: 0, width: 1119, height: 653.2500610351562},
            fbo: box(1497, 876), scale: 1.3333333730697632,
            candidates: [1.3333333730697632],
            insets: {left: 2.25, top: 2.25, right: 2.25, bottom: 2.25},
            phase: {x: 0, y: 0},
        }));
        expect(plan.size).toEqual(box(1119, 653));
        expect(plan.frame.x).toBeCloseTo(2.25, 4);
        expect(plan.frame.y).toBeCloseTo(2.25, 4);
        expect(plan.frame.width).toBeCloseTo(1114.5, 4);
        expect(plan.frame.height).toBeCloseTo(648, 4);
        expect(plan.box.extent.height).toBeCloseTo(657, 4);
        expect(plan.box.offsetY).toBeCloseTo(1.5, 4);
    });

    it('passes a non-zero paint-volume origin through to the shader box', () => {
        // xtty at 4/3: the 1278x812 container's paint volume is rooted at (-23,-23.007), so
        // the FBO origin sits 25.5/24 logical from the actor, not 2.25/1.5. The frame stays
        // on the actor allocation.
        const plan = paintPlan(reads({
            targetSize: box(1278, 812), windowActorSize: box(1278, 812), windowSize: box(1278, 812),
            paintBox: {x: -23, y: -23.007081985473633, width: 1324, height: 858.2642211914062},
            fbo: box(1770, 1148), scale: 1.3333333730697632,
            candidates: [1.3333333730697632],
            insets: {left: 25, top: 25, right: 25, bottom: 25},
            phase: {x: 0, y: 0},
        }));
        expect(plan.frame.height).toBeCloseTo(761.25, 4);
        expect(plan.box.offsetX).toBeCloseTo(25.5, 4);
        expect(plan.box.offsetY).toBeCloseTo(24, 4);
    });

    it('still plans a paint for a box no scale explains', () => {
        // An FBO allocated for another size is not a reason to blank the frame. With the scale that
        // explained it known, the mask is laid out in the drawn quad; without one, the derivation.
        const plan = paintPlan(reads({fbo: box(460, 303), fboScale: 1}));
        expect(plan.suspend).toBeNull();
        expect(plan.box.extent).toEqual({width: 460, height: 303});
        expect(paintPlan(reads({fbo: box(460, 303)})).box.extent).toEqual({width: 403, height: 303});
    });
});

describe('effectiveCornerRadius (the radius the body can hold)', () => {
    it('passes a radius the frame can hold through unchanged', () => {
        expect(effectiveCornerRadius(15, {width: 400, height: 300})).toBe(15);
    });

    it('clamps to half the smaller side, which is what sdRoundedBox needs', () => {
        expect(effectiveCornerRadius(15, {width: 20, height: 300})).toBe(10);
        expect(effectiveCornerRadius(15, {width: 300, height: 20})).toBe(10);
        // A body exactly twice the radius holds it whole.
        expect(effectiveCornerRadius(15, {width: 30, height: 30})).toBe(15);
    });

    it('answers zero for a radius that is not a usable number', () => {
        expect(effectiveCornerRadius(undefined, {width: 400, height: 300})).toBe(0);
        expect(effectiveCornerRadius(NaN, {width: 400, height: 300})).toBe(0);
        expect(effectiveCornerRadius(-5, {width: 400, height: 300})).toBe(0);
    });

    it('reaches the plan, so the uniform is narrowed where the frame is known', () => {
        // A body of 20 with 8px insets leaves a 4px frame: the pass's 15px radius cannot fit.
        const tiny = {targetSize: {width: 20, height: 300}, windowActorSize: {width: 20, height: 300},
            windowSize: {width: 20, height: 300}, fbo: {width: 23, height: 303}, scale: 1,
            candidates: [1], insets: {left: 8, top: 8, right: 8, bottom: 8}, phase: {x: 0, y: 0},
            bodyPlan: null, radius: 15};
        expect(paintPlan(tiny).radius).toBe(2);
    });
});

describe('cutsParted (one window size, one body)', () => {
    const box = (width, height = width) => ({width, height});
    const cut = (windowSize, body) => ({windowSize: box(windowSize), body: box(body)});

    it('says nothing until both cuts have painted', () => {
        expect(cutsParted(null, cut(800, 800))).toBeNull();
        expect(cutsParted(cut(800, 800), null)).toBeNull();
        expect(cutsParted({windowSize: box(800), body: null}, cut(800, 800))).toBeNull();
    });

    it('says nothing while the two reads name different geometry', () => {
        // Between the two paints the window can move, and then the two bodies are supposed to differ:
        // the record is not evidence of a fault unless both read the same window.
        expect(cutsParted(cut(800, 800), cut(790, 790))).toBeNull();
    });

    it('says nothing when one window size settled on one body', () => {
        expect(cutsParted(cut(800, 780), cut(800, 780))).toBeNull();
    });

    it('parted when one body is off by more than the settle tolerance', () => {
        const parted = cutsParted(cut(800, 780), cut(800, 788));
        expect(parted).not.toBeNull();
        expect(parted.delta).toBe(8);
        // The tolerance is the settle's own, so a sub-pixel residue at a fractional scale stays quiet.
        expect(cutsParted(cut(800, 780), cut(800, 780.5))).toBeNull();
    });

    it('names both bodies and the window in the line it reports', () => {
        expect(cutParityWarning(cut(800, 780), cut(800, 788), 8))
            .toBe('Cut parity: the clip drew a 780x780 body and the shadow a 788x788 one, ' +
                'both reading a 800x800 window (delta 8px)');
    });
});

describe('hasOffscreenArea (no area, no offscreen pass)', () => {
    const size = (width, height) => ({width, height});

    it('refuses a zero on either axis, which is what the assertion is about', () => {
        expect(hasOffscreenArea(size(0, 300))).toBe(false);
        expect(hasOffscreenArea(size(400, 0))).toBe(false);
        expect(hasOffscreenArea(size(0, 0))).toBe(false);
    });

    it('accepts any positive box, sub-pixel axes included', () => {
        // Upstream pads every non-zero-area box by 3px and only bails on an exactly zero area.
        expect(hasOffscreenArea(size(400, 300))).toBe(true);
        expect(hasOffscreenArea(size(0.4, 300))).toBe(true);
    });

    it('answers null for an unreadable actor, which is not "no area"', () => {
        expect(hasOffscreenArea(null)).toBeNull();
    });
});

describe('clipShouldRun (three clocks, one verdict)', () => {
    it('is on only when every clock agrees', () => {
        expect(clipShouldRun({wanted: true, hasArea: true, suspended: false})).toBe(true);
    });

    it('cannot be turned on by one clock against another', () => {
        // A pass that wants the clip must not override a zero area, and a re-allocation must not
        // override the paint's own suspension - both were reachable before this was one function.
        expect(clipShouldRun({wanted: true, hasArea: false, suspended: false})).toBe(false);
        expect(clipShouldRun({wanted: true, hasArea: true, suspended: true})).toBe(false);
        expect(clipShouldRun({wanted: false, hasArea: true, suspended: false})).toBe(false);
    });

    it('defaults to on when nothing has spoken', () => {
        expect(clipShouldRun()).toBe(true);
    });
});
