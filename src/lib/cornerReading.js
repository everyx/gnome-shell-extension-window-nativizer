const ALPHA_DROP_THRESHOLD = 32;
import {buildRuleKey} from './rules.js';
import {CORNER_PROBE_MIN_SIZE, isDecoratableWindowType} from './detector.js';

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

export function isAllZeroSample(sample) {
    if (!sample || !Array.isArray(sample.corners) || sample.corners.length < 4 ||
        !Array.isArray(sample.edges) || sample.edges.length < 4)
        return false;
    if (sample.interior !== 0)
        return false;
    const deep = sample.edgesDeep === undefined ? [] : sample.edgesDeep;
    if (!Array.isArray(deep) || (deep.length > 0 && deep.length < 4))
        return false;
    return [...sample.corners.slice(0, 4), ...sample.edges.slice(0, 4), ...deep.slice(0, 4)]
        .every(alpha => alpha === 0);
}

export function classifyEdgeAlpha(sample, {settled = false} = {}) {
    if (!sample || !Array.isArray(sample.corners) || sample.corners.length < 4 ||
        !Array.isArray(sample.edges) || sample.edges.length < 4)
        return 'unknown';
    const {corners, edges, interior, edgesDeep} = sample;
    const deep = edgesDeep === undefined ? [] : edgesDeep;
    if (!Array.isArray(deep) || (deep.length > 0 && deep.length < 4))
        return 'unknown';
    if (!Number.isFinite(interior))
        return 'unknown';
    for (const alpha of [...corners.slice(0, 4), ...edges.slice(0, 4), ...deep.slice(0, 4)]) {
        if (!Number.isFinite(alpha))
            return 'unknown';
    }
    if (interior <= 0)
        return settled && isAllZeroSample(sample) ? 'transparent' : 'unknown';
    if (edges.slice(0, 4).some(alpha => alpha < interior - ALPHA_DROP_THRESHOLD) ||
        deep.slice(0, 4).some(alpha => alpha < interior - ALPHA_DROP_THRESHOLD))
        return 'transparent';
    if (corners.slice(0, 4).some(alpha => alpha < interior - ALPHA_DROP_THRESHOLD))
        return 'self-rounded';
    return 'opaque';
}

/** Whether the frame edge needs measuring before the detector may decide it. */
export function needsCornerAlphaProbe(reading) {
    if (!reading?.hasValidGeometry)
        return false;
    if (!isDecoratableWindowType(reading.windowType))
        return false;
    if (!(reading.frameWidth >= CORNER_PROBE_MIN_SIZE) || !(reading.frameHeight >= CORNER_PROBE_MIN_SIZE))
        return false;
    // Maximized and fullscreen answer allows_resize false, and neither is ever decorated.
    if (reading.isMaximized || reading.isFullscreen)
        return false;
    if (reading.hasSsd)
        return false;
    if (reading.bufferAlpha === false || reading.nativeLikeCorners)
        return false;
    return true;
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
