import {frameFromInsets, ZERO_INSETS} from './frame.js';
import {isPositiveFinite, snapDirection, SnapDirection} from '../platform/numeric.js';

export function snapCoordToGrid(value, scale, direction = SnapDirection.ROUND) {
    if (!isPositiveFinite(scale))
        return value;
    return snapDirection(value * scale, direction) / scale;
}

export function snapActorBodyFrame(bufferSize, insets, scale) {
    if (!(scale > 0) || !Number.isFinite(scale)) {
        const size = {
            width: bufferSize?.width ?? 0,
            height: bufferSize?.height ?? 0,
        };
        const frame = frameFromInsets(size, insets ?? ZERO_INSETS);
        if (frame.width > 0 && frame.height > 0)
            return frame;
        return {x: 0, y: 0, width: Math.max(0, size.width), height: Math.max(0, size.height)};
    }

    const leftMargin = insets?.left ?? 0;
    const topMargin = insets?.top ?? 0;
    const rightMargin = insets?.right ?? 0;
    const bottomMargin = insets?.bottom ?? 0;

    // Inward so the body never includes a transparent strip of the client's ring.
    const left = snapCoordToGrid(leftMargin, scale, SnapDirection.CEIL) || 0;
    const top = snapCoordToGrid(topMargin, scale, SnapDirection.CEIL) || 0;
    const right = snapCoordToGrid(bufferSize.width - rightMargin, scale, SnapDirection.FLOOR);
    const bottom = snapCoordToGrid(bufferSize.height - bottomMargin, scale, SnapDirection.FLOOR);

    const width = Math.max(0, right - left);
    const height = Math.max(0, bottom - top);

    if (width > 0 && height > 0)
        return {x: left, y: top, width, height};

    return {
        x: 0,
        y: 0,
        width: Math.max(0, bufferSize?.width ?? 0),
        height: Math.max(0, bufferSize?.height ?? 0),
    };
}

export const ZERO_PHASE = Object.freeze({x: 0, y: 0});

export function clipFrameFor(actorSize, insets, scale, phase) {
    const frame = snapActorBodyFrame(actorSize, insets, scale);
    return {
        x: frame.x + phase.x,
        y: frame.y + phase.y,
        width: frame.width,
        height: frame.height,
    };
}


export function setActorBox(box, x1, y1, x2, y2) {
    box.init(x1, y1, x2, y2);
}

/** The baked corner, or the cast's own half where it is narrower than two of them. */
export function cornerSpan(width, height, corner) {
    return Math.max(0, Math.min(corner, Math.max(0, width) / 2, Math.max(0, height) / 2));
}

/** Writes x0..x3 then y0..y3. */
function writeSliceCoords(out, cast, corner) {
    const width = Math.max(0, cast.width);
    const height = Math.max(0, cast.height);
    const span = cornerSpan(width, height, corner);

    const x0 = cast.x;
    const x3 = Math.max(x0 + width, x0 + 2 * span);
    const y0 = cast.y;
    const y3 = Math.max(y0 + height, y0 + 2 * span);

    out[0] = x0;
    out[1] = Math.max(out[0], x0 + span);
    out[2] = Math.max(out[1], x3 - span);
    out[3] = Math.max(out[2], x3);

    out[4] = y0;
    out[5] = Math.max(out[4], y0 + span);
    out[6] = Math.max(out[5], y3 - span);
    out[7] = Math.max(out[6], y3);
}

export function sliceRects(cast, corner) {
    const s = [0, 0, 0, 0, 0, 0, 0, 0];
    writeSliceCoords(s, cast, corner);

    return [
        {x1: s[0], y1: s[4], x2: s[1], y2: s[5]},
        {x1: s[2], y1: s[4], x2: s[3], y2: s[5]},
        {x1: s[0], y1: s[6], x2: s[1], y2: s[7]},
        {x1: s[2], y1: s[6], x2: s[3], y2: s[7]},
        {x1: s[1], y1: s[4], x2: s[2], y2: s[5]},
        {x1: s[1], y1: s[6], x2: s[2], y2: s[7]},
        {x1: s[0], y1: s[5], x2: s[1], y2: s[6]},
        {x1: s[2], y1: s[5], x2: s[3], y2: s[6]},
    ];
}

const SLICE_COORDS = [0, 0, 0, 0, 0, 0, 0, 0];

/** Mutates 8 caller boxes in place, reusing SLICE_COORDS: TL, TR, BL, BR, then the four edges. */
export function sliceBoxesInto(boxes, cast, corner) {
    writeSliceCoords(SLICE_COORDS, cast, corner);
    const s = SLICE_COORDS;

    setActorBox(boxes[0], s[0], s[4], s[1], s[5]);
    setActorBox(boxes[1], s[2], s[4], s[3], s[5]);
    setActorBox(boxes[2], s[0], s[6], s[1], s[7]);
    setActorBox(boxes[3], s[2], s[6], s[3], s[7]);
    setActorBox(boxes[4], s[1], s[4], s[2], s[5]);
    setActorBox(boxes[5], s[1], s[6], s[2], s[7]);
    setActorBox(boxes[6], s[0], s[5], s[1], s[6]);
    setActorBox(boxes[7], s[2], s[5], s[3], s[6]);
}
