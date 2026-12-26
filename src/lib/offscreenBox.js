import {isPositiveFinite, roundHalfAwayFromZero} from '../platform/numeric.js';

/** Upstream's rounding margin before the `ceilf` (0.75f). */
export const ENLARGE_ROUNDING_PAD = 0.75;

/** Upstream's total padding per axis (the `- 3`), split 2 near / 1 far on an integer box. */
export const ENLARGE_TOTAL_PAD = 3;

/** Trap: `CLUTTER_NEARBYINT` is half away from zero, not ties-to-even as its name suggests. */
function enlargeAxis(origin, length) {
    const far = Math.ceil(origin + length + ENLARGE_ROUNDING_PAD);
    const near = far - roundHalfAwayFromZero(length) - ENLARGE_TOTAL_PAD;
    return {near, far};
}

/** The scale is float32 upstream, so a double 376.000017 must land on 376 before rounding. */
function roundTo256ths(value) {
    return Math.round(value * 256) / 256;
}

function usableScale(scale) {
    return isPositiveFinite(scale) ? scale : 1.0;
}

/** One axis on the device grid: `end - start` is the axis's FBO extent. */
function scaledAxis(origin, length, s) {
    const {near, far} = enlargeAxis(origin, length);
    return {
        start: Math.floor(roundTo256ths(near * s)),
        end: Math.ceil(roundTo256ths(far * s)),
    };
}

function finite(value) {
    return Number.isFinite(value) ? value : 0;
}

function axisBox(size) {
    return {
        x: finite(size?.x),
        y: finite(size?.y),
        width: finite(size?.width),
        height: finite(size?.height),
    };
}

/** `width`/`height` span `p / quadSize`; `offsetX`/`offsetY` are the shader's `uFboOffset`. */
export function offscreenQuad(size, scale = 1.0) {
    const s = usableScale(scale);
    const box = axisBox(size);
    const x = scaledAxis(box.x, box.width, s);
    const y = scaledAxis(box.y, box.height, s);
    return {
        width: (x.end - x.start) / s,
        height: (y.end - y.start) / s,
        offsetX: -x.start / s,
        offsetY: -y.start / s,
    };
}

/** Same derivation undivided, in device px: that is what a read FBO is compared against. */
export function offscreenDeviceExtent(size, scale = 1.0) {
    const s = usableScale(scale);
    const box = axisBox(size);
    const x = scaledAxis(box.x, box.width, s);
    const y = scaledAxis(box.y, box.height, s);
    return {width: x.end - x.start, height: y.end - y.start};
}

/** One px of slack: FBO edges carry subpixel phase, so an edge may move a pixel. */
export const OFFSCREEN_BOX_TOLERANCE = 1;

export function offscreenScaleCandidates(scales) {
    if (!Array.isArray(scales))
        return null;
    const out = [];
    for (const scale of scales) {
        if (!isPositiveFinite(scale))
            continue;
        for (const value of [scale, Math.ceil(scale)]) {
            if (!out.some(seen => Math.abs(seen - value) < 1e-6))
                out.push(value);
        }
    }
    return out.length ? out.sort((a, b) => a - b) : null;
}

function extentDistance(a, b) {
    return Math.max(Math.abs(a.width - b.width), Math.abs(a.height - b.height));
}

export function resolveOffscreenScale(size, target, scale, candidates = null) {
    // Never `get_resource_scale()`: its `ceilf` makes 1.25 and 4/3 both 2, drawing the body at 62.5%.
    const declared = usableScale(scale);
    const offers = Array.isArray(candidates) && candidates.length ? candidates : [declared];
    if (!Number.isFinite(target?.width) || !Number.isFinite(target?.height) ||
        !(target.width > 0) || !(target.height > 0))
        return {scale: declared, explained: true};

    let best = null;
    let bestOffset = Infinity;
    for (const candidate of offers) {
        if (!isPositiveFinite(candidate))
            continue;
        const offset = extentDistance(offscreenDeviceExtent(size, candidate), target);
        if (offset < bestOffset) {
            best = candidate;
            bestOffset = offset;
        }
    }
    if (best === null || bestOffset > OFFSCREEN_BOX_TOLERANCE)
        return {scale: declared, explained: false};
    return {scale: best, explained: true};
}

export function offscreenExtent(derived, target, scale) {
    if (!Number.isFinite(target?.width) || !Number.isFinite(target?.height))
        return {width: derived.width, height: derived.height};
    const s = usableScale(scale);
    return {width: target.width / s, height: target.height / s};
}

export function offscreenUniformsStale(quad, offset, box) {
    return quad[0] !== box.extent.width || quad[1] !== box.extent.height ||
        offset[0] !== box.offsetX || offset[1] !== box.offsetY;
}

export function offscreenPaintBox(size, scale, target, candidates = null, fboScale = null) {
    const s = usableScale(scale);
    const quad = offscreenQuad(size, s);
    const derived = {width: quad.width, height: quad.height};
    const box = {scale: s, extent: derived, offsetX: quad.offsetX, offsetY: quad.offsetY, fboScale};
    if (!Number.isFinite(target?.width) || !Number.isFinite(target?.height) ||
        !(target.width > 0) || !(target.height > 0))
        return box;   // An unreadable target says nothing about the FBO's scale, so history survives.
    const pick = resolveOffscreenScale(size, target, s, candidates);
    if (!pick.explained) {
        // `paint_texture` unscales by the scale the FBO was allocated at, not the declared one.
        if (!isPositiveFinite(fboScale))
            return {...box, fboScale: null};
        // The offsets place the actor inside that extent, so they belong to the FBO's grid too.
        const fboQuad = offscreenQuad(size, fboScale);
        return {
            ...box,
            extent: {width: target.width / fboScale, height: target.height / fboScale},
            offsetX: fboQuad.offsetX,
            offsetY: fboQuad.offsetY,
        };
    }
    const picked = pick.scale;
    const fboQuad = picked === s ? quad : offscreenQuad(size, picked);
    return {
        scale: picked,
        extent: offscreenExtent(quad, target, picked),
        offsetX: fboQuad.offsetX,
        offsetY: fboQuad.offsetY,
        fboScale: picked,
    };
}
