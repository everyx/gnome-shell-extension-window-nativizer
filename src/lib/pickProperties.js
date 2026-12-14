import {WindowClientType} from './mutterRules.generated.js';

import {boolString, fingerprintProperties} from './rules.js';

import {getWindowClientType} from '../platform/window.js';
import {getAppliedSubpixelPhase, getWindowSubpixelOffset} from '../platform/windowPhase.js';

/** `reading` is the snapshot `readWindow` returns; a raw window has none of these fields. */
export function extractWindowProperties(reading, wmClassOverride = null) {
    if (!reading)
        return {};

    const props = {
        wmClass: wmClassOverride || reading.declaredWmClass,
        ...fingerprintProperties(reading),
        isMaximized: boolString(reading.isMaximized),
        isFullscreen: boolString(reading.isFullscreen),
        hasTileMatch: boolString(reading.hasTileMatch),
        // Null means the read was skipped (a ring or an SSD frame), which is not "no alpha".
        bufferAlpha: reading.bufferAlpha === null || reading.bufferAlpha === undefined
            ? 'unknown'
            : boolString(reading.bufferAlpha),
        hasGtk4Client: reading.hasGtk4Client === null || reading.hasGtk4Client === undefined
            ? 'unknown'
            : boolString(reading.hasGtk4Client),
        edgeAlpha: ['opaque', 'transparent', 'self-rounded'].includes(reading.edgeAlpha)
            ? reading.edgeAlpha
            : 'unknown',
    };

    const f = reading.frameRect;
    if (f && Number.isFinite(f.width) && Number.isFinite(f.height) && f.width > 0 && f.height > 0) {
        props.width = String(Math.round(f.width));
        props.height = String(Math.round(f.height));
    }

    return props;
}

function themeName(dark) {
    if (typeof dark !== 'boolean')
        return 'unknown';
    return dark ? 'dark' : 'light';
}

export function environmentProperties({
    versionName = null, monitorScale = null, dark = null, highContrast = null, ruleState = null,
} = {}) {
    return {
        extensionVersion: typeof versionName === 'string' && versionName ? versionName : 'unknown',
        monitorScale: Number.isFinite(monitorScale) ? String(monitorScale) : 'unknown',
        theme: themeName(dark),
        highContrast: typeof highContrast === 'boolean' ? boolString(highContrast) : 'unknown',
        ruleState: typeof ruleState === 'string' && ruleState ? ruleState : 'none',
    };
}

export function extractPhaseProperties(win, St = null) {
    const mirror = getWindowSubpixelOffset(win, St);
    const properties = {
        mirrorPhaseX: mirror ? String(mirror.x) : 'unknown',
        mirrorPhaseY: mirror ? String(mirror.y) : 'unknown',
    };

    // The applied transform exists only on Wayland, so X11 says n/a rather than echo a zero.
    if (getWindowClientType(win) !== WindowClientType.WAYLAND) {
        properties.appliedPhaseX = 'n/a';
        properties.appliedPhaseY = 'n/a';
        return properties;
    }

    const applied = getAppliedSubpixelPhase(win, St);
    properties.appliedPhaseX = applied ? String(applied.x) : 'unavailable';
    properties.appliedPhaseY = applied ? String(applied.y) : 'unavailable';
    return properties;
}
