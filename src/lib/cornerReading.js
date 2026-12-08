import {requiresCornerVerification} from './detector.js';

const ALPHA_DROP_THRESHOLD = 32;
import {buildRuleKey} from './rules.js';

/** Whether our corner arc cuts only solid pixels; null before the first frame or unreadable. */
export function isClipSafe(sample) {
    if (!sample || !Array.isArray(sample.corners) || sample.corners.length < 4)
        return null;
    const {corners, interior} = sample;
    if (!Number.isFinite(interior) || interior <= 0)
        return null;
    for (const alpha of corners) {
        if (!Number.isFinite(alpha))
            return null;
    }
    return !corners.some(alpha => alpha < interior - ALPHA_DROP_THRESHOLD);
}

/** Whether metadata alone cannot tell an opaque square surface from a self-rounded one. */
export function needsCornerAlphaProbe(reading) {
    if (!reading?.hasValidGeometry)
        return false;
    // Maximized and fullscreen answer allows_resize false, and neither is ever decorated.
    if (reading.isMaximized || reading.isFullscreen)
        return false;
    if (reading.hasSsd || reading.hasRing)
        return false;
    if (reading.bufferAlpha === false || reading.nativeLikeCorners)
        return false;
    return requiresCornerVerification({
        hasSsd: reading.hasSsd,
        sideW: 0,
        sideH: 0,
        bufferAlpha: reading.bufferAlpha,
        allowsResize: reading.allowsResize,
        windowType: reading.windowType,
    }) !== null;
}

export function cornerProbeKey(reading) {
    if (!reading?.hasValidGeometry || !reading.wmClass || reading.wmClass.startsWith('pid-'))
        return null;
    return buildRuleKey(reading.wmClass, {
        clientType: reading.clientTypeToken,
        windowType: reading.windowType,
        hasParent: Boolean(reading.hasParent),
        allowsResize: Boolean(reading.allowsResize),
        isAttachedDialog: Boolean(reading.isAttachedDialog),
        hasRing: Boolean(reading.hasRing),
        hasSsd: Boolean(reading.hasSsd),
        width: reading.frameWidth,
        height: reading.frameHeight,
    });
}
