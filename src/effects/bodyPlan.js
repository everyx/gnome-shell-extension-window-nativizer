import {isPaintableFrame, resolveClipSize} from './clipParams.js';
import {INVARIANT_STRIKES, twoDecimals} from '../lib/diagnosticInvariants.js';
import {sameSize} from '../platform/rect.js';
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

export function resolvePaintBody({targetSize = null, windowActorSize = null, windowSize = null} = {},
    plan = null) {
    return settleClipBody(targetSize, windowActorSize,
        plan?.previousBody ?? null, plan?.previousAuthority ?? null,
        windowSize, plan?.previousWindowSize ?? null,
        plan?.tolerance ?? BODY_SETTLE_TOLERANCE,
        plan?.pairDisagreementStrikes ?? 0);
}

function copySize(size) {
    return size ? {width: size.width, height: size.height} : null;
}

function freezeSize(size) {
    const copy = copySize(size);
    return copy ? Object.freeze(copy) : null;
}

export class BodyPlan {
    constructor({tolerance = BODY_SETTLE_TOLERANCE} = {}) {
        this._tolerance = tolerance;
        this.reset();
    }

    snapshot() {
        const view = {
            previousBody: freezeSize(this._body),
            previousAuthority: freezeSize(this._authority),
            previousWindowSize: freezeSize(this._windowSize),
            pairDisagreementStrikes: this._strikes,
            tolerance: this._tolerance,
            resolve: reads => resolvePaintBody(reads, view),
        };
        return Object.freeze(view);
    }

    reset() {
        this._body = null;
        this._authority = null;
        this._windowSize = null;
        this._strikes = 0;
    }

    advance({targetSize = null, windowActorSize = null, windowSize = null} = {}) {
        const settled = settleClipBody(targetSize, windowActorSize,
            this._body, this._authority, windowSize, this._windowSize, this._tolerance, this._strikes);
        this._body = copySize(settled.body);
        this._authority = copySize(settled.authority);
        this._windowSize = copySize(windowSize);
        this._strikes = settled.pairDisagreementStrikes;
        return settled;
    }
}
