import {insetsEqual, rectEquals, sameSize} from '../platform/rect.js';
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
    targetSize = null, windowActorSize = null, fbo = null,
    paintBox = null, scale = 1.0, candidates = null, insets = null, phase = null,
    settled = null, fboScale = null, radius = 0,
} = {}) {
    const size = resolveClipSize(targetSize, windowActorSize);
    if (!size)
        return {suspend: 'no-size'};
    const body = settled?.body ?? size;
    const frame = phase ? clipFrameFor(body, insets, scale, phase) : null;
    if (!isPaintableFrame(frame))
        return {suspend: 'no-frame'};
    return {
        suspend: null,
        body,
        size,
        frame,
        radius: effectiveCornerRadius(radius, frame),
        box: offscreenPaintBox(paintBox ?? size, scale, fbo, candidates, fboScale),
    };
}
