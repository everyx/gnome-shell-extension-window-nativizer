/** GTK 4.24 GskRectSnap: FLOOR/CEIL equal upstream; ROUND deviates (origin-odd epsilon). */

import {frameFromInsets, ZERO_INSETS} from './frame.js';
import {isPositiveFinite, snapDirection, SnapDirection} from '../platform/numeric.js';

/** Matches gsk_rect_snap_to_grid's scalar projection; the ROUND edge carries our deviation. */
export function snapCoordToGrid(value, scale, direction = SnapDirection.ROUND) {
    if (!isPositiveFinite(scale))
        return value;
    return snapDirection(value * scale, direction) / scale;
}

/** Snaps each outer inset margin separately, so the body frame cannot drift by a fraction. */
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

    const physW = Math.round(bufferSize.width * scale);
    const physH = Math.round(bufferSize.height * scale);

    const mLeft = Math.round(leftMargin * scale);
    const mTop = Math.round(topMargin * scale);
    const mRight = Math.round(rightMargin * scale);
    const mBottom = Math.round(bottomMargin * scale);

    const left = mLeft / scale;
    const top = mTop / scale;
    const right = Math.max(mLeft, physW - mRight) / scale;
    const bottom = Math.max(mTop, physH - mBottom) / scale;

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

/** The cut and the shadow's cutout are one edge, so the buffer phase is a required input here. */
export function clipFrameFor(actorSize, insets, scale, phase) {
    const frame = snapActorBodyFrame(actorSize, insets, scale);
    return {
        x: frame.x + phase.x,
        y: frame.y + phase.y,
        width: frame.width,
        height: frame.height,
    };
}


/** Writes a Clutter.ActorBox in place; every caller holds one, so nothing is allocated. */
export function setActorBox(box, x1, y1, x2, y2) {
    box.init(x1, y1, x2, y2);
}

/**
 * The span both cuts are laid out with: the baked corner, or the cast's own half where a window is
 * narrower than two of them. One derivation, so the destination boxes and the shadow's UVs cannot
 * disagree about how much of the bake a corner shows.
 */
export function cornerSpan(width, height, corner) {
    return Math.max(0, Math.min(corner, Math.max(0, width) / 2, Math.max(0, height) / 2));
}

/**
 * Writes x0..x3 then y0..y3.
 *
 * The far edge is grown to fit two spans, because the grid can leave the snapped cast a fraction
 * narrower: pulling a cutline in instead rescaled that corner's share of the bake. The clamps are
 * not redundant - two independently rounded cutlines can still invert by an ulp.
 */
function writeSnappedSliceCoords(out, cast, corner, scale) {
    const width = Math.max(0, cast.width);
    const height = Math.max(0, cast.height);
    const span = cornerSpan(width, height, corner);

    const x0 = snapCoordToGrid(cast.x, scale, SnapDirection.ROUND);
    const x3 = Math.max(snapCoordToGrid(cast.x + width, scale, SnapDirection.ROUND), x0 + 2 * span);
    const y0 = snapCoordToGrid(cast.y, scale, SnapDirection.ROUND);
    const y3 = Math.max(snapCoordToGrid(cast.y + height, scale, SnapDirection.ROUND), y0 + 2 * span);

    out[0] = x0;
    out[1] = Math.max(out[0], x0 + span);
    out[2] = Math.max(out[1], x3 - span);
    out[3] = Math.max(out[2], x3);

    out[4] = y0;
    out[5] = Math.max(out[4], y0 + span);
    out[6] = Math.max(out[5], y3 - span);
    out[7] = Math.max(out[6], y3);
}

/** The same slices as plain rects, so the arithmetic can be read as data. */
export function snapSliceRects(cast, corner, scale) {
    const s = [0, 0, 0, 0, 0, 0, 0, 0];
    writeSnappedSliceCoords(s, cast, corner, scale);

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
export function snapSliceBoxesInto(boxes, cast, corner, scale) {
    writeSnappedSliceCoords(SLICE_COORDS, cast, corner, scale);
    const s = SLICE_COORDS;

    // box.init() avoids float ULP seams at slice joins: (float)a + (float)(b - a) != (float)b.
    setActorBox(boxes[0], s[0], s[4], s[1], s[5]);
    setActorBox(boxes[1], s[2], s[4], s[3], s[5]);
    setActorBox(boxes[2], s[0], s[6], s[1], s[7]);
    setActorBox(boxes[3], s[2], s[6], s[3], s[7]);
    setActorBox(boxes[4], s[1], s[4], s[2], s[5]);
    setActorBox(boxes[5], s[1], s[6], s[2], s[7]);
    setActorBox(boxes[6], s[0], s[5], s[1], s[6]);
    setActorBox(boxes[7], s[2], s[5], s[3], s[6]);

    return boxes;
}
