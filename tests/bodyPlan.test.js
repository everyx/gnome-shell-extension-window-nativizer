/**
 * The body settle: its math in `settleClipBody`, the live reads a paint resolves from, and the
 * owner that hands both cuts a frozen snapshot and advances once per pass.
 * Run: pnpm test
 */

import {
    BODY_SETTLE_TOLERANCE,
    BodyPlan,
    cutsParted,
    cutParityWarning,
    readActorSize,
    readBodySizes,
    readPaintVolumeBox,
    readWindowSize,
    resolveBodyAuthority,
    resolvePaintBody,
    settleClipBody,
    windowResizedSince,
    windowSizeFrom,
} from '../src/effects/bodyPlan.js';
import {resolveClipSize} from '../src/effects/clipParams.js';
import {INVARIANT_STRIKES} from '../src/lib/diagnosticInvariants.js';

const size = (width, height = 600) => ({width, height});
const settleFields = snapshot => ({
    previousBody: snapshot.previousBody,
    previousAuthority: snapshot.previousAuthority,
    previousWindowSize: snapshot.previousWindowSize,
    pairDisagreementStrikes: snapshot.pairDisagreementStrikes,
    tolerance: snapshot.tolerance,
});

describe('readWindowSize', () => {
    it('falls back to the frame rect when the buffer has no extent', () => {
        const win = {
            get_frame_rect: () => ({x: 0, y: 0, ...size(790)}),
            get_buffer_rect: () => ({x: 0, y: 0, width: 0, height: 0}),
        };
        expect(readWindowSize(win)).toEqual(size(790));
    });

    it('reads no frame when the buffer already answers, because this runs on the paint clock', () => {
        let frameReads = 0;
        const win = {
            get_frame_rect: () => {
                frameReads++;
                return {x: 0, y: 0, ...size(800)};
            },
            get_buffer_rect: () => ({x: 0, y: 0, ...size(830)}),
        };
        expect(readWindowSize(win)).toEqual(size(830));
        expect(frameReads).toBe(0);
    });

    it('answers null when neither read is usable', () => {
        expect(readWindowSize(null)).toBeNull();
        expect(readWindowSize({})).toBeNull();
        expect(readWindowSize({
            get_frame_rect: () => ({x: 0, y: 0, width: 0, height: 0}),
            get_buffer_rect: () => null,
        })).toBeNull();
    });

    it('reads a window that is being torn down as unknown rather than throwing', () => {
        const win = {
            get_frame_rect: () => {
                throw new Error('window is gone');
            },
            get_buffer_rect: () => {
                throw new Error('window is gone');
            },
        };
        expect(readWindowSize(win)).toBeNull();
    });
});

describe('windowSizeFrom', () => {
    it('takes the buffer box, which is the space both reads are in', () => {
        // A declared ring is the difference between the two: the frame is the buffer minus the
        // client's own extents, and the settle compares the pair against the buffer.
        expect(windowSizeFrom(size(800), size(830))).toEqual(size(830));
    });

    it('answers null when neither source is paintable', () => {
        expect(windowSizeFrom(null, null)).toBeNull();
        expect(windowSizeFrom({width: 0, height: 600}, {width: 800, height: 0})).toBeNull();
    });

    it('is the rule the snapshot and the live read share, so neither owns it', () => {
        // A pass snapshot: plain rects, no window and no platform read behind them.
        const windowSize = windowSizeFrom({x: 0, y: 0, ...size(800)}, {x: 0, y: 0, ...size(830)});
        const win = {
            get_frame_rect: () => ({x: 0, y: 0, ...size(800)}),
            get_buffer_rect: () => ({x: 0, y: 0, ...size(830)}),
        };
        expect(windowSize).toEqual(readWindowSize(win));
    });
});

describe('readActorSize', () => {
    it('reads a live actor and treats a torn-down one as unknown', () => {
        expect(readActorSize({width: 800, height: 600})).toEqual(size(800));
        expect(readActorSize(null)).toBeNull();
        expect(readActorSize({
            get width() {
                throw new Error('needs an allocation');
            },
        })).toBeNull();
    });

    it('reads the paint-volume box, including the origin Clutter enlarges from', () => {
        const volume = {
            get_width: () => 1324,
            get_height: () => 858.2642211914062,
            get_origin: () => ({x: -23, y: -23}),
        };
        expect(readPaintVolumeBox({get_paint_volume: () => volume}))
            .toEqual({x: -23, y: -23, width: 1324, height: 858.2642211914062});
        const noOrigin = {get_width: () => 1119, get_height: () => 653.25};
        expect(readPaintVolumeBox({get_paint_volume: () => noOrigin}))
            .toEqual({x: 0, y: 0, width: 1119, height: 653.25});
        expect(readPaintVolumeBox({get_paint_volume: () => null})).toBeNull();
        expect(readPaintVolumeBox({get_paint_volume: () => ({
            get_width: () => 0, get_height: () => 100,
        })})).toBeNull();
        expect(readPaintVolumeBox({
            get_paint_volume: () => {
                throw new Error('torn down');
            },
        })).toBeNull();
        expect(readPaintVolumeBox({})).toBeNull();
    });

    it('gathers the three reads one paint settles from', () => {
        const win = {get_frame_rect: () => ({x: 0, y: 0, ...size(800)})};
        const reads = readBodySizes({width: 800, height: 600}, {width: 800, height: 600}, win);
        expect(reads).toEqual({
            targetSize: size(800),
            windowActorSize: size(800),
            windowSize: size(800),
        });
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
            const settled = resolvePaintBody({targetSize: target, windowActorSize: actor, windowSize: ok}, plan());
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
            const settled = resolvePaintBody({targetSize: size(containerReads[i]), windowActorSize: size(actorReads[i]),
                windowSize: size(actorReads[i])}, p);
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
        const settled = resolvePaintBody({targetSize: size(900), windowActorSize: size(901), windowSize: size(901)}, p);
        expect(settled.authority).toEqual(size(901));
        expect(settled.body).toEqual(size(901));
        expect(settled.unsettled).toBeFalse();
    });

    it('resolves an unsettled pair to the read the window own size confirms', () => {
        const settled = resolvePaintBody({targetSize: size(798), windowActorSize: size(800), windowSize: size(800)}, plan());
        expect(settled.authority).toEqual(size(798));
        expect(settled.body).toEqual(size(800));
        expect(settled.unsettled).toBeFalse();
    });

    it('holds the previous body when it moves between passes with the window size unchanged', () => {
        // The focus hand-off: the target and the actor trail together, so the pair agrees while
        // the body moved since the previous pass. The window's own size is the independent tell:
        // it is still the previous one, so the fresh pair is stale and the body is held.
        const settled = resolvePaintBody({targetSize: size(798), windowActorSize: size(798), windowSize: size(800)}, plan());
        expect(settled.authority).toEqual(size(798));
        expect(settled.body).toEqual(size(800));
        expect(settled.unsettled).toBeTrue();
    });

    it('is unchanged in steady state', () => {
        const settled = resolvePaintBody({targetSize: size(800), windowActorSize: size(800), windowSize: size(800)}, plan());
        expect(settled.authority).toEqual(size(800));
        expect(settled.body).toEqual(size(800));
        expect(settled.unsettled).toBeFalse();
    });

    it('does not latch: once the authority stops moving the next paint uses the fresh body', () => {
        // The focus hand-off holds 800 against a 798 authority. The next pass carries that 798 as
        // the previous authority, so the fresh body is acted on rather than held forever.
        const held = resolvePaintBody({targetSize: size(798), windowActorSize: size(798), windowSize: size(800)}, plan());
        expect(held.body).toEqual(size(800));
        const restored = resolvePaintBody({targetSize: size(798), windowActorSize: size(798), windowSize: size(800)},
            plan({previousBody: held.body, previousAuthority: held.authority}));
        expect(restored.body).toEqual(size(798));
        expect(restored.unsettled).toBeFalse();
    });

    it('treats a null plan as an unknown previous read, like the first pass', () => {
        const settled = resolvePaintBody({targetSize: size(400), windowActorSize: size(400), windowSize: size(400)}, null);
        expect(settled.body).toEqual(size(400));
        expect(settled.unsettled).toBeFalse();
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

describe('BodyPlan (a window’s settle, owned in one place)', () => {
    it('starts with no reference points, like a first pass', () => {
        expect(settleFields(new BodyPlan().snapshot())).toEqual({
            previousBody: null,
            previousAuthority: null,
            previousWindowSize: null,
            pairDisagreementStrikes: 0,
            tolerance: 1.0,
        });
    });

    it('hands the paints the state it held before the pass advanced', () => {
        const plan = new BodyPlan();
        plan.advance({targetSize: size(800), windowActorSize: size(800), windowSize: size(800)});

        // What a paint gets after this pass is what the next pass finds as its starting point.
        expect(settleFields(plan.snapshot())).toEqual({
            previousBody: size(800),
            previousAuthority: size(800),
            previousWindowSize: size(800),
            pairDisagreementStrikes: 0,
            tolerance: 1.0,
        });
    });

    it('does not move a snapshot a paint already holds', () => {
        const plan = new BodyPlan();
        plan.advance({targetSize: size(800), windowActorSize: size(800), windowSize: size(800)});
        const handed = plan.snapshot();

        plan.advance({targetSize: size(900), windowActorSize: size(900), windowSize: size(900)});

        expect(handed.previousBody).toEqual(size(800));
        expect(handed.previousWindowSize).toEqual(size(800));
        expect(plan.snapshot().previousBody).toEqual(size(900));
    });

    it('holds a body that moved while the window did not, and restores it on the next pass', () => {
        const plan = new BodyPlan();
        plan.advance({targetSize: size(800), windowActorSize: size(800), windowSize: size(800)});

        // The focus hand-off: both reads trail by the same pixel, the window's own size did not move.
        const held = plan.advance({targetSize: size(798), windowActorSize: size(798), windowSize: size(800)});
        expect(held.authority).toEqual(size(798));
        expect(held.body).toEqual(size(800));
        expect(held.unsettled).toBeTrue();

        // Once the authority stops moving, the fresh body is acted on rather than held forever.
        const restored = plan.advance({targetSize: size(798), windowActorSize: size(798), windowSize: size(800)});
        expect(restored.body).toEqual(size(798));
        expect(restored.unsettled).toBeFalse();
    });

    it('carries the strike count between passes and acts after the bound', () => {
        const plan = new BodyPlan();
        plan.advance({targetSize: size(800), windowActorSize: size(800), windowSize: size(800)});

        // A pair that disagrees with a window size that confirms neither read: held while the count
        // is below the bound, then the window actor is preferred over holding forever.
        const target = size(796);
        const actor = size(804);
        let settled = null;
        for (let i = 0; i < INVARIANT_STRIKES; i++)
            settled = plan.advance({targetSize: target, windowActorSize: actor, windowSize: size(800)});

        expect(settled.body).toEqual(actor);
        expect(settled.unsettled).toBeFalse();
        expect(plan.snapshot().pairDisagreementStrikes).toBe(INVARIANT_STRIKES);
    });

    it('restarts the count when the pair agrees again', () => {
        const plan = new BodyPlan();
        plan.advance({targetSize: size(800), windowActorSize: size(800), windowSize: size(800)});
        plan.advance({targetSize: size(796), windowActorSize: size(804), windowSize: size(800)});
        expect(plan.snapshot().pairDisagreementStrikes).toBe(1);

        plan.advance({targetSize: size(800), windowActorSize: size(800), windowSize: size(800)});
        expect(plan.snapshot().pairDisagreementStrikes).toBe(0);
    });

    it('reads a pass with no actor at all as unresolvable rather than throwing', () => {
        const settled = new BodyPlan().advance({targetSize: null, windowActorSize: null, windowSize: null});
        expect(settled.body).toBeNull();
        expect(settled.authority).toBeNull();
    });

    it('can drop its reference points, so a new decoration episode starts fresh', () => {
        const plan = new BodyPlan();
        plan.advance({targetSize: size(800), windowActorSize: size(800), windowSize: size(800)});
        expect(plan.snapshot().previousBody).toEqual(size(800));

        plan.reset();

        // Nothing survives: a hold that outlived a gap would draw the body from before it.
        expect(settleFields(plan.snapshot())).toEqual({
            previousBody: null,
            previousAuthority: null,
            previousWindowSize: null,
            pairDisagreementStrikes: 0,
            tolerance: 1.0,
        });
        // And the next pass behaves like a first one: with no previous window size to confirm either
        // read, the settle holds rather than believing the pair, which is the documented first-pass
        // behaviour and the opposite of carrying the old body forward.
        expect(plan.advance({targetSize: size(450), windowActorSize: size(700), windowSize: size(700)}))
            .toEqual(jasmine.objectContaining({body: size(450), unsettled: true}));
    });

    it('resolves any number of paints without moving the owner, until advance spends one strike', () => {
        const plan = new BodyPlan();
        plan.advance({targetSize: size(800), windowActorSize: size(800), windowSize: size(800)});
        const snapshot = plan.snapshot();
        const reads = {targetSize: size(796), windowActorSize: size(804), windowSize: size(800)};

        // Two cuts and a shadow fade resolve one paint several times over; none of that is a pass,
        // so the strike count the owner holds does not move under them.
        for (let i = 0; i < 5; i++) {
            const settled = snapshot.resolve(reads);
            expect(settled.unsettled).toBeTrue();
            expect(settled.body).toEqual(size(800));
            expect(settled.pairDisagreementStrikes).toBe(1);
        }
        expect(settleFields(plan.snapshot())).toEqual(settleFields(snapshot));
        expect(plan.snapshot().pairDisagreementStrikes).toBe(0);

        // One advance spends exactly one strike, however many resolves preceded it.
        expect(plan.advance(reads).pairDisagreementStrikes).toBe(1);
        expect(plan.snapshot().pairDisagreementStrikes).toBe(1);
        expect(snapshot.pairDisagreementStrikes).toBe(0);

        // Resolving against the fresh snapshot spends the second strike in its answer only.
        for (let i = 0; i < 3; i++)
            expect(plan.snapshot().resolve(reads).pairDisagreementStrikes).toBe(2);
        expect(plan.snapshot().pairDisagreementStrikes).toBe(1);
        expect(plan.advance(reads).pairDisagreementStrikes).toBe(2);
        expect(plan.snapshot().pairDisagreementStrikes).toBe(2);
    });

    it('keeps a snapshot bound to the reference points it was taken at, after the owner advances', () => {
        const plan = new BodyPlan();
        plan.advance({targetSize: size(800), windowActorSize: size(800), windowSize: size(800)});
        const snapshot = plan.snapshot();
        expect(Object.isFrozen(snapshot)).toBeTrue();
        expect(Object.isFrozen(snapshot.previousBody)).toBeTrue();

        plan.advance({targetSize: size(900), windowActorSize: size(900), windowSize: size(900)});

        // The snapshot a kept cut still holds settles against 800; a fresh one against 900, where
        // the same reads are a resize it follows rather than a hold.
        const reads = {targetSize: size(798), windowActorSize: size(798), windowSize: size(800)};
        expect(snapshot.resolve(reads).body).toEqual(size(800));
        expect(plan.snapshot().resolve(reads).body).toEqual(size(798));
    });

});
