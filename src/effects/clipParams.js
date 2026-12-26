import {insetsEqual, rectEquals, sameSize} from '../platform/rect.js';
import {INVARIANT_STRIKES, twoDecimals} from '../lib/diagnosticInvariants.js';
import {offscreenPaintBox} from '../lib/offscreenBox.js';
import {clipFrameFor} from '../lib/snap.js';

/** Outline as the shader's vec4, 0..255 channels scaled to 0..1; `null` (no outline) is alpha 0. */
export function outlineVector(outline) {
    return outline
        ? [
            outline.color[0] > 1 ? outline.color[0] / 255 : outline.color[0],
            outline.color[1] > 1 ? outline.color[1] / 255 : outline.color[1],
            outline.color[2] > 1 ? outline.color[2] / 255 : outline.color[2],
            outline.alpha,
        ]
        : [0, 0, 0, 0];
}

/** Not a no-op: a zero-extent frame zeroes `inSquare`, so the window reads as fully transparent. */
export function isPaintableFrame(frame) {
    return Boolean(frame) && frame.width > 0 && frame.height > 0;
}

/** Target allocation, else the window actor: a container can read 0 while its child paints. */
export function resolveClipSize(targetSize, windowActorSize) {
    if (isPaintableFrame(targetSize))
        return {width: targetSize.width, height: targetSize.height};
    if (isPaintableFrame(windowActorSize))
        return {width: windowActorSize.width, height: windowActorSize.height};
    return null;
}

/**
 * Whether Clutter can lay out a non-empty offscreen target for this actor.
 *
 * `_clutter_actor_box_enlarge_for_effects()` returns early on a zero-area box and pads every other
 * one by 3px, so a zero on either axis is the whole condition: a sub-pixel axis is padded, not lost.
 * A null read is unknown, and the caller keeps its last verdict.
 */
export function hasOffscreenArea(actorSize = null) {
    if (!actorSize)
        return null;
    return actorSize.width > 0 && actorSize.height > 0;
}

/** The one verdict the effect's `enabled` follows: three clocks, none of which may override another. */
export function clipShouldRun({wanted = true, hasArea = true, suspended = false} = {}) {
    return Boolean(wanted) && Boolean(hasArea !== false) && !suspended;
}

/** One logical px: above the `buffer / scale` residue, below the whole-pixel defects. */
export const BODY_SETTLE_TOLERANCE = 1.0;

export function windowResizedSince(windowSize, previousWindowSize) {
    if (!isPaintableFrame(windowSize) || !isPaintableFrame(previousWindowSize))
        return false;
    return windowSize.width !== previousWindowSize.width ||
        windowSize.height !== previousWindowSize.height;
}

/** Mid-resize the actor leads and the container trails, so the preference flips. */
export function resolveBodyAuthority(targetSize, windowActorSize, resizeInFlight) {
    if (!resizeInFlight)
        return resolveClipSize(targetSize, windowActorSize);
    if (isPaintableFrame(windowActorSize))
        return {width: windowActorSize.width, height: windowActorSize.height};
    if (isPaintableFrame(targetSize))
        return {width: targetSize.width, height: targetSize.height};
    return null;
}

function maxSizeDelta(a, b) {
    return Math.max(Math.abs(a.width - b.width), Math.abs(a.height - b.height));
}

function holdBody(previousBody, authority) {
    return isPaintableFrame(previousBody) ? {...previousBody} : authority;
}

export function settleClipBody(targetSize, windowActorSize, previousBody = null,
    previousAuthority = null, windowSize = null, previousWindowSize = null,
    tolerance = BODY_SETTLE_TOLERANCE, pairDisagreementStrikes = 0) {
    const windowResized = windowResizedSince(windowSize, previousWindowSize);
    const authority = resolveBodyAuthority(targetSize, windowActorSize, windowResized);
    const windowKnown = isPaintableFrame(windowSize) && isPaintableFrame(previousWindowSize);
    if (!authority)
        return {authority: null, body: null, unsettled: false, pairDisagreementStrikes: 0, windowKnown};
    if (!isPaintableFrame(targetSize) || !isPaintableFrame(windowActorSize))
        return {authority, body: authority, unsettled: false, pairDisagreementStrikes: 0, windowKnown};
    // Strictly greater: exactly the tolerance is agreement, the same boundary the warning uses.
    const pairDisagrees = maxSizeDelta(targetSize, windowActorSize) > tolerance;
    // Inclusive: between-pass residue stays under it; only a whole-pixel move crosses the line.
    const bodyMoved = isPaintableFrame(previousAuthority) &&
        maxSizeDelta(authority, previousAuthority) >= tolerance;
    const windowMoved = !windowKnown || maxSizeDelta(windowSize, previousWindowSize) >= tolerance;

    if (pairDisagrees && !windowResized) {
        const targetMatches = windowKnown && maxSizeDelta(targetSize, windowSize) <= tolerance;
        const actorMatches = windowKnown && maxSizeDelta(windowActorSize, windowSize) <= tolerance;
        if (targetMatches !== actorMatches) {
            return {
                authority,
                body: targetMatches ? targetSize : windowActorSize,
                unsettled: false,
                pairDisagreementStrikes: 0,
                windowKnown,
            };
        }
        // Spent is a state, not a count: past the budget the number means "gave up" and stops.
        const strikes = Math.min(INVARIANT_STRIKES, pairDisagreementStrikes + 1);
        if (strikes >= INVARIANT_STRIKES) {
            return {
                authority,
                body: windowActorSize,
                unsettled: false,
                pairDisagreementStrikes: strikes,
                windowKnown,
            };
        }
        return {
            authority,
            body: holdBody(previousBody, authority),
            unsettled: true,
            pairDisagreementStrikes: strikes,
            windowKnown,
        };
    }

    const unsettled = bodyMoved && !windowMoved;
    if (!unsettled)
        return {authority, body: authority, unsettled: false, pairDisagreementStrikes: 0, windowKnown};
    return {
        authority,
        body: holdBody(previousBody, authority),
        unsettled: true,
        pairDisagreementStrikes: 0,
        windowKnown,
    };
}

export function cutsParted(clip, shadow, tolerance = BODY_SETTLE_TOLERANCE) {
    if (!clip?.body || !shadow?.body)
        return null;
    if (!sameSize(clip.windowSize, shadow.windowSize))
        return null;
    const delta = maxSizeDelta(clip.body, shadow.body);
    return delta > tolerance ? {delta} : null;
}

const px = value => Number.isInteger(value) ? `${value}` : twoDecimals(value);

export function cutParityWarning(clip, shadow, delta) {
    const size = rect => `${px(rect.width)}x${px(rect.height)}`;
    return `Cut parity: the clip drew a ${size(clip.body)} body and the shadow a ${size(shadow.body)} ` +
        `one, both reading a ${size(clip.windowSize)} window (delta ${px(delta)}px)`;
}

export function resolvePaintBody(targetSize, windowActorSize, windowSize, plan = null) {
    return settleClipBody(targetSize, windowActorSize,
        plan?.previousBody ?? null, plan?.previousAuthority ?? null,
        windowSize, plan?.previousWindowSize ?? null,
        plan?.tolerance ?? BODY_SETTLE_TOLERANCE,
        plan?.pairDisagreementStrikes ?? 0);
}

function sameVector(a, b) {
    return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

function sameCandidates(a, b) {
    const left = a ?? [];
    const right = b ?? [];
    return left.length === right.length && left.every((value, i) => value === right[i]);
}

/** Diffs what setParams() stores; `frame: true` invalidates the cached frame, not an upload. */
export function clipParamChanges(prev, next) {
    const scaleValid = typeof next.scale === 'number' && next.scale > 0 && Number.isFinite(next.scale);
    const scaleChanged = scaleValid && (!prev || prev.scale !== next.scale);

    const nextCandidates = Array.isArray(next.candidates) && next.candidates.length
        ? next.candidates : null;
    const candidatesChanged = !prev || !sameCandidates(prev.candidates ?? null, nextCandidates);

    const insetsChanged = !prev || !insetsEqual(prev.insets, next.insets);
    const radiusChanged = !prev || prev.radius !== next.radius;

    const nextOutline = outlineVector(next.outline);
    const outlineChanged = !prev || !prev.outline || !sameVector(prev.outline, nextOutline);

    const nextErase = Boolean(next.erase);
    const nextClearStroke = Boolean(next.clearStroke);
    const eraseChanged = !prev || prev.erase !== nextErase;
    const clearStrokeChanged = !prev || prev.clearStroke !== nextClearStroke;

    const changed = insetsChanged || radiusChanged || outlineChanged ||
        eraseChanged || clearStrokeChanged || scaleChanged || candidatesChanged;

    return {
        changed,
        scale: scaleChanged ? next.scale : undefined,
        candidates: candidatesChanged ? nextCandidates : undefined,
        radius: radiusChanged ? next.radius : undefined,
        outline: outlineChanged ? nextOutline : undefined,
        erase: eraseChanged ? nextErase : undefined,
        clearStroke: clearStrokeChanged ? nextClearStroke : undefined,
        frame: insetsChanged || undefined,
    };
}

/** Diffs the paint-time geometry caches; `next.frame` is reused from the snap, not copied. */
export function clipGeometryChanges(prev, next) {
    const changes = {};
    if (!prev || prev.scale !== next.scale)
        changes.scale = next.scale;
    if (!sameSize(prev, next))
        changes.size = [next.width, next.height];
    const frame = next.frame;
    if (!rectEquals(prev?.frame, frame))
        changes.frame = [frame.x, frame.y, frame.width, frame.height];
    return changes;
}

/** `sdRoundedBox` needs r <= half the smaller side; a body under 2*radius over-rounds instead. */
export function effectiveCornerRadius(radius, frame) {
    const wanted = Number.isFinite(radius) && radius > 0 ? radius : 0;
    if (!isPaintableFrame(frame))
        return wanted;
    return Math.min(wanted, Math.min(frame.width, frame.height) / 2);
}

export function paintPlan({
    targetSize = null, windowActorSize = null, windowSize = null, fbo = null,
    paintSize = null, scale = 1.0, candidates = null, insets = null, phase = null,
    bodyPlan = null, fboScale = null, radius = 0,
} = {}) {
    const size = resolveClipSize(targetSize, windowActorSize);
    if (!size)
        return {suspend: 'no-size'};
    const body = resolvePaintBody(targetSize, windowActorSize, windowSize, bodyPlan).body;
    const frame = phase ? clipFrameFor(body, insets, scale, phase) : null;
    if (!isPaintableFrame(frame))
        return {suspend: 'no-frame'};
    return {
        suspend: null,
        body,
        size,
        frame,
        radius: effectiveCornerRadius(radius, frame),
        box: offscreenPaintBox(paintSize ?? size, scale, fbo, candidates, fboScale),
    };
}
