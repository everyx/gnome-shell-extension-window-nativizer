import {BODY_SETTLE_TOLERANCE, isPaintableFrame, settleClipBody} from './clipParams.js';
import {getWindowBufferRect, getWindowFrameRect} from '../platform/window.js';

/** A live actor's size, or null when gone or the read throws: an unowned actor can vanish. */
export function readActorSize(actor) {
    if (!actor)
        return null;
    try {
        return {width: actor.width, height: actor.height};
    } catch {
        return null;
    }
}

/** Clutter enlarges the paint-volume box, origin included; its origin can leave the allocation. */
export function readPaintVolumeBox(actor) {
    try {
        const volume = actor?.get_paint_volume?.();
        if (!volume)
            return null;
        const width = volume.get_width?.();
        const height = volume.get_height?.();
        if (!Number.isFinite(width) || !Number.isFinite(height) || !(width > 0) || !(height > 0))
            return null;
        const origin = volume.get_origin?.();
        const x = Number.isFinite(origin?.x) ? origin.x : 0;
        const y = Number.isFinite(origin?.y) ? origin.y : 0;
        return {x, y, width, height};
    } catch {
        return null;
    }
}

function sizeOf(rect) {
    return isPaintableFrame(rect) ? {width: rect.width, height: rect.height} : null;
}

/** The window's own size as the settle's independent reading: `buffer_rect`, the box the pair is compared in. */
export function windowSizeFrom(frameRect, bufferRect) {
    return sizeOf(bufferRect) ?? sizeOf(frameRect);
}

export function readWindowSize(win) {
    return sizeOf(getWindowBufferRect(win)) ?? sizeOf(getWindowFrameRect(win));
}

export function readBodySizes(clipTarget, windowActor, win) {
    return {
        targetSize: readActorSize(clipTarget),
        windowActorSize: readActorSize(windowActor),
        windowSize: readWindowSize(win),
    };
}

export class BodyPlan {
    constructor({tolerance = BODY_SETTLE_TOLERANCE} = {}) {
        this._tolerance = tolerance;
        this.reset();
    }

    get settle() {
        return {
            previousBody: this._body,
            previousAuthority: this._authority,
            previousWindowSize: this._windowSize,
            pairDisagreementStrikes: this._strikes,
            tolerance: this._tolerance,
        };
    }

    reset() {
        this._body = null;
        this._authority = null;
        this._windowSize = null;
        this._strikes = 0;
    }

    next({targetSize = null, windowActorSize = null, windowSize = null} = {}) {
        const settled = settleClipBody(targetSize, windowActorSize,
            this._body, this._authority, windowSize, this._windowSize, this._tolerance, this._strikes);
        this._body = settled.body;
        this._authority = settled.authority;
        this._windowSize = windowSize;
        this._strikes = settled.pairDisagreementStrikes;
        return settled;
    }
}
