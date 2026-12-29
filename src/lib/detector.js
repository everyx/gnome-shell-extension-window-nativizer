import {WindowType} from './mutterRules.generated.js';

import {
    CLIENT_TYPE_TOKEN_WAYLAND,
    CLIENT_TYPE_TOKEN_X11,
    RuleAxis,
    buildRuleState,
    resolveRule,
} from './rules.js';
import {styleForWindow} from './style.js';
import {ADWAITA_STYLE} from './adwaitaStyle.generated.js';
import {MIN_BAND_WINDOW, RESIZE_BAND} from './resizeBand.js';
import {INTEGRAL_EPSILON} from '../platform/numeric.js';

/** 2× the radius: below it the corner arcs overlap, so no rounded rect fits a 1×1 helper. */
export const MIN_DECORABLE_SIZE = 2 * ADWAITA_STYLE.window.radius;

export const CORNER_PROBE_MIN_SIZE = 32;

const SHADOW_REACH = Math.max(...ADWAITA_STYLE.window.shadows.map(({blur, spread}) => blur + spread));

/** Pill below 2.5× radius, shadow-dominated below 2× reach. */
export const VISUAL_MIN_DECORABLE_SIZE = Math.max(2.5 * ADWAITA_STYLE.window.radius, 2 * SHADOW_REACH);

export function computeInsets(bufferWidth, bufferHeight, frameWidth, frameHeight) {
    return {
        w: Math.max(0, bufferWidth - frameWidth),
        h: Math.max(0, bufferHeight - frameHeight),
    };
}

/** Transient menus, popups, tooltips, DND layers and docks have no independent form to decorate. */
export function isDecoratableWindowType(windowType = WindowType.NORMAL) {
    return windowType === WindowType.NORMAL ||
           windowType === WindowType.DIALOG ||
           windowType === WindowType.MODAL_DIALOG ||
           windowType === WindowType.UTILITY;
}

export function isDecoratableKind(properties) {
    return !!properties &&
        isDecoratableWindowType(Number(properties.window_type ?? WindowType.NORMAL));
}

export function checkDecorationEligibility({
    windowType = WindowType.NORMAL,
    isMaximized = false, isFullscreen = false,
    frameWidth = Number.POSITIVE_INFINITY,
    frameHeight = Number.POSITIVE_INFINITY,
    initialFrameWidth = null, initialFrameHeight = null,
} = {}) {
    if (!isDecoratableWindowType(windowType))
        return {eligible: false, reason: `window-type=${windowType}`};

    if (isMaximized || isFullscreen)
        return {eligible: false, reason: 'maximized/fullscreen'};

    if (frameWidth < MIN_DECORABLE_SIZE || frameHeight < MIN_DECORABLE_SIZE)
        return {eligible: false, reason: `too-small(${frameWidth}x${frameHeight})`};

    const initialSize = Number.isFinite(initialFrameWidth) && initialFrameWidth > 0 &&
        Number.isFinite(initialFrameHeight) && initialFrameHeight > 0
        ? {width: initialFrameWidth, height: initialFrameHeight} : null;
    // `reversible` is the rule exit: the gates above are capabilities, this floor a reading.
    if (initialSize &&
        (initialSize.width <= VISUAL_MIN_DECORABLE_SIZE || initialSize.height <= VISUAL_MIN_DECORABLE_SIZE))
        return {eligible: false, reason: `too-small-for-corners(${initialSize.width}x${initialSize.height})`, reversible: true};

    return {eligible: true, reason: ''};
}

/** Mutter's has_custom_frame_extents: any declared margin counts, an SSD frame's ring does not. */
export function declaresOwnShadow({hasSsd = false, sideW, sideH}) {
    return !hasSsd && (sideW > 0 || sideH > 0);
}

/** Mutter abstains on an ARGB32 buffer and paints an opaque one, so alpha means ours to paint. */
function bareX11ShadowOwner(bufferAlpha) {
    if (bufferAlpha === true)
        return 'ours';
    if (bufferAlpha === false)
        return 'mutter';
    return 'unknown';
}

/** The kinds that carry their own chrome: dialogs and utility windows, never a normal window. */
const UNVERIFIED_KINDS = [WindowType.DIALOG, WindowType.MODAL_DIALOG, WindowType.UTILITY];

export function isUnverifiedDialog({
    hasSsd = false, windowType = WindowType.NORMAL, sideW = 0, sideH = 0, hasAlpha = false,
} = {}) {
    if (hasSsd || sideW > 0 || sideH > 0 || !hasAlpha)
        return false;
    return UNVERIFIED_KINDS.includes(windowType);
}

export function requiresCornerVerification({
    hasSsd = false,
    sideW = 0,
    sideH = 0,
    bufferAlpha = null,
    allowsResize = true,
    windowType = WindowType.NORMAL,
} = {}) {
    if (bufferAlpha !== false &&
        (!allowsResize || isUnverifiedDialog({hasSsd, windowType, sideW, sideH, hasAlpha: bufferAlpha === true})))
        return 'pending-probe';
    return null;
}

/** `pending` stands the corner axis down; `probeRequired` says a probe may start. Cache loading forces only the second false. */
export function cornerEvidenceVerdict({
    hasValidGeometry = true, windowType,
    frameWidth = Number.POSITIVE_INFINITY, frameHeight = Number.POSITIVE_INFINITY,
    isMaximized = false, isFullscreen = false, hasSsd = false, sideW = 0, sideH = 0,
    bufferAlpha = null, nativeLikeCorners = false, allowsResize = true, clipSafe = null,
    edgeAlpha = 'unknown', probeCacheLoading = false,
} = {}) {
    // Maximized and fullscreen answer allows_resize false, and neither is ever decorated.
    const probeRequired = Boolean(hasValidGeometry && isDecoratableWindowType(windowType) &&
        frameWidth >= CORNER_PROBE_MIN_SIZE && frameHeight >= CORNER_PROBE_MIN_SIZE &&
        !isMaximized && !isFullscreen && !hasSsd && bufferAlpha !== false &&
        !nativeLikeCorners && !probeCacheLoading);

    if (!hasSsd && edgeAlpha === 'transparent')
        return {pending: true, probeRequired};
    if (clipSafe !== true &&
        requiresCornerVerification({hasSsd, sideW, sideH, bufferAlpha, allowsResize, windowType}))
        return {pending: true, probeRequired};
    if (edgeAlpha === 'unknown' && !hasSsd && !nativeLikeCorners && bufferAlpha !== false &&
        isDecoratableWindowType(windowType) &&
        frameWidth >= CORNER_PROBE_MIN_SIZE && frameHeight >= CORNER_PROBE_MIN_SIZE)
        return {pending: true, probeRequired};
    return {pending: Boolean(nativeLikeCorners), probeRequired};
}

export function verdictFromReading(reading = {}) {
    const {declaringSides} = declaredSides({
        insets: reading.insets,
        bufferWidth: reading.bufferWidth, bufferHeight: reading.bufferHeight,
        frameWidth: reading.frameWidth, frameHeight: reading.frameHeight,
    });
    return cornerEvidenceVerdict({
        hasValidGeometry: reading.hasValidGeometry, windowType: reading.windowType,
        frameWidth: reading.frameWidth, frameHeight: reading.frameHeight,
        isMaximized: reading.isMaximized, isFullscreen: reading.isFullscreen, hasSsd: reading.hasSsd,
        sideW: declaringSides.sideW, sideH: declaringSides.sideH, bufferAlpha: reading.bufferAlpha,
        nativeLikeCorners: reading.nativeLikeCorners, allowsResize: reading.allowsResize,
        clipSafe: reading.clipSafe, edgeAlpha: reading.edgeAlpha, probeCacheLoading: reading.probeCacheLoading,
    });
}

/** Widest declared margin per axis, logical px. */
export function inferDecorationBaseline({
    isX11 = false,
    sideW, sideH,
    hasSsd = false,
    bufferAlpha = null,
    nativeLikeCorners = false,
    edgeAlpha = 'unknown',
    clipSafe = null,
    allowsResize = true,
    windowType = WindowType.NORMAL,
    frameWidth = Number.POSITIVE_INFINITY,
    frameHeight = Number.POSITIVE_INFINITY,
    hasValidGeometry = true,
    isMaximized = false,
    isFullscreen = false,
    probeCacheLoading = false,
}) {
    const insets = `${sideW.toFixed(1)}x${sideH.toFixed(1)}`;

    let shadow = true;
    let corners = true;
    let reason = `no-csd(${insets})`;

    if (!hasSsd && isX11 && !(sideW > 0 || sideH > 0)) {
        const owner = bareX11ShadowOwner(bufferAlpha);
        if (owner === 'mutter') {
            shadow = false;
            reason = 'x11-mutter-native-shadow';
        } else if (owner === 'ours') {
            reason = 'x11-rgba-shadow-ours';
        } else {
            shadow = false;
            corners = false;
            reason = 'x11-shadow-unknown';
        }
    } else if (hasSsd) {
        shadow = false;
        reason = 'has-ssd-frame';
    } else if (declaresOwnShadow({hasSsd, sideW, sideH})) {
        shadow = false;
        reason = `has-csd(${insets})`;
    }

    const verdict = cornerEvidenceVerdict({
        hasValidGeometry, windowType, frameWidth, frameHeight,
        isMaximized, isFullscreen, hasSsd, sideW, sideH, bufferAlpha, nativeLikeCorners,
        allowsResize, clipSafe, edgeAlpha, probeCacheLoading,
    });
    if (!verdict.pending)
        return {shadow, corners, reason};

    if (!hasSsd && edgeAlpha === 'transparent')
        return {shadow: false, corners: false, reason: `transparent-edge(${insets}); shadow: ${reason}`};

    const verifyReason = clipSafe === true
        ? null
        : requiresCornerVerification({hasSsd, sideW, sideH, bufferAlpha, allowsResize, windowType});
    if (verifyReason)
        return {shadow: false, corners: false, reason: `${verifyReason}; shadow: ${reason}`};

    const edgePending = edgeAlpha === 'unknown' && !hasSsd && !nativeLikeCorners &&
        bufferAlpha !== false && isDecoratableWindowType(windowType) &&
        frameWidth >= CORNER_PROBE_MIN_SIZE && frameHeight >= CORNER_PROBE_MIN_SIZE;
    if (edgePending)
        return {shadow: false, corners: false, reason: `pending-probe; shadow: ${reason}`};

    return {shadow, corners: false, reason: `native-like-corners; shadow: ${reason}`};
}

export function clientDeclaredRing({
    hasSsd = false,
    insets = null,
    bufferWidth = 0, bufferHeight = 0,
    frameWidth = 0, frameHeight = 0,
} = {}) {
    const {declaringSides} = declaredSides({insets, bufferWidth, bufferHeight, frameWidth, frameHeight});
    return declaresOwnShadow({hasSsd, sideW: declaringSides.sideW, sideH: declaringSides.sideH});
}

export function isFractionalScale(scale) {
    if (scale === null || scale === undefined || !Number.isFinite(scale) || scale <= 0)
        return false;
    return Math.abs(scale - Math.round(scale)) > INTEGRAL_EPSILON;
}

export function shouldClipWindow({preferCrispText = false, scale = 1}) {
    if (!preferCrispText)
        return true;
    if (scale === null || scale === undefined)
        return false;
    return !isFractionalScale(scale);
}


/** The ring question reads the widest margin per axis, the band the narrowest: 0,24 is not 12. */
export function declaredSides({insets, bufferWidth, bufferHeight, frameWidth, frameHeight}) {
    if (!insets) {
        const {w, h} = computeInsets(bufferWidth, bufferHeight, frameWidth, frameHeight);
        const totals = {sideW: w / 2, sideH: h / 2};
        return {declaringSides: totals, narrowestSides: totals};
    }
    return {
        declaringSides: {
            sideW: Math.max(insets.left, insets.right),
            sideH: Math.max(insets.top, insets.bottom),
        },
        narrowestSides: {
            sideW: Math.min(insets.left, insets.right),
            sideH: Math.min(insets.top, insets.bottom),
        },
    };
}

export function decideResizeBand({
    reversed = false,
    allowsResize = true,
    isMaximized = false, isFullscreen = false,
    hasGtk4Client = false,
    hasSsd = false,
    insets = null,
    bufferWidth = 0, bufferHeight = 0,
    frameWidth = 0, frameHeight = 0,
} = {}) {
    if (!allowsResize || isMaximized || isFullscreen)
        return false;
    // Mutter's frame owns the handles; `win.decorated` is a policy flag and GJS has no frame check.
    if (hasSsd)
        return false;
    // Below twice the band the ring is larger than the window: a 1x1 helper would take clicks 12px out.
    if (!(frameWidth >= MIN_BAND_WINDOW) || !(frameHeight >= MIN_BAND_WINDOW))
        return false;

    const {narrowestSides} =
        declaredSides({insets, bufferWidth, bufferHeight, frameWidth, frameHeight});
    const hasNativeHandle = hasGtk4Client &&
        narrowestSides.sideW >= RESIZE_BAND && narrowestSides.sideH >= RESIZE_BAND;

    const automatic = !hasNativeHandle;
    return reversed ? !automatic : automatic;
}

function resolveAxisValue(reversedAxes, axis, baseline) {
    return reversedAxes?.has(axis) ? !baseline : baseline;
}

export function evaluateWindowActions({
    bufferWidth, bufferHeight, frameWidth, frameHeight,
    initialFrameWidth = null, initialFrameHeight = null,
    insets = null,
    monitorScale = 1,
    isMaximized = false, isFullscreen = false,
    hasSsd = false,
    isX11 = false,
    bufferAlpha = null,
    nativeLikeCorners = false,
    clipSafe = null,
    edgeAlpha = 'unknown',
    hasGtk4Client = false,
    windowType = WindowType.NORMAL,
    hasParent = false,
    isAttachedDialog = false,
    allowsResize = true,
    hasTileMatch = false,
    focused = false,
    tiled = false,
    highContrast = false,
    animationsEnabled = true,
    dark = false,
    wmClass,
    rules = {},
    preferCrispText = false,
    hasValidGeometry = true,
    probeCacheLoading = false,
}) {
    const style = styleForWindow({focused, maximized: isMaximized, fullscreen: isFullscreen, tiled, highContrast, animationsEnabled, dark});

    const eligibility = checkDecorationEligibility({
        windowType, isMaximized, isFullscreen,
        frameWidth, frameHeight,
        initialFrameWidth, initialFrameHeight,
    });

    const {declaringSides} = declaredSides({insets, bufferWidth, bufferHeight, frameWidth, frameHeight});
    const {sideW, sideH} = declaringSides;

    const visuallyFloored = eligibility.reversible === true;
    const baseline = visuallyFloored
        ? {corners: false, shadow: false, reason: eligibility.reason}
        : inferDecorationBaseline({
            isX11, sideW, sideH, hasSsd, bufferAlpha, nativeLikeCorners, edgeAlpha, clipSafe, allowsResize, windowType, frameWidth, frameHeight,
            hasValidGeometry, isMaximized, isFullscreen, probeCacheLoading,
        });

    const clientOwnRing = clientDeclaredRing({hasSsd, insets, bufferWidth, bufferHeight, frameWidth, frameHeight});

    const rule = resolveRule(wmClass, rules, {
        clientType: isX11 ? CLIENT_TYPE_TOKEN_X11 : CLIENT_TYPE_TOKEN_WAYLAND,
        windowType,
        hasParent: Boolean(hasParent),
        allowsResize,
        isAttachedDialog,
        hasRing: clientOwnRing,
        hasSsd,
        frameWidth,
        frameHeight,
    });

    const corners = resolveAxisValue(rule, RuleAxis.CORNERS, baseline.corners);

    const clip = corners && shouldClipWindow({preferCrispText, scale: monitorScale}) &&
        (style.radius > 0 || Boolean(style.outline));

    const ssdRing = hasSsd && (sideW > 0 || sideH > 0);
    const ownRing = clientOwnRing || ssdRing;

    let shadow = baseline.shadow;
    if (clip && ownRing)
        shadow = true;
    shadow = resolveAxisValue(rule, RuleAxis.SHADOW, shadow);

    const shadowBeforeTiling = shadow;
    shadow = shadow && !hasTileMatch;

    const drawResize = decideResizeBand({
        reversed: Boolean(rule?.has(RuleAxis.RESIZE)),
        allowsResize,
        isMaximized, isFullscreen,
        hasGtk4Client, hasSsd,
        insets, bufferWidth, bufferHeight, frameWidth, frameHeight,
    });

    const drawRing = Boolean(style.border) && (clip || shadow || drawResize);

    // Clear only the ring drawn by us: erasing one we do not replace would leave no edge.
    const clear = ownRing && (shadow || drawRing);

    const flat = !insets ||
        (insets.left <= 0 && insets.top <= 0 && insets.right <= 0 && insets.bottom <= 0);
    const ring = {
        clear,
        safeInset: flat && (clip || shadow),
    };

    let reason = rule
        ? `rule-applied(${wmClass}:${buildRuleState(rule)})`
        : baseline.reason;
    if (clear)
        reason = `ring-cleared(${reason})`;
    if (shadowBeforeTiling && !shadow)
        reason = `tile-match(shadow-off,${reason})`;

    if (!eligibility.eligible && !visuallyFloored) {
        return {
            drawShadow: false, drawClip: false, drawRing: false,
            drawResize: isDecoratableWindowType(windowType) && drawResize,
            ring: {...ring, clear: false, safeInset: false},
            style, reason: eligibility.reason,
        };
    }

    return {drawShadow: shadow, drawClip: clip, drawRing, drawResize, ring, style, reason};
}
