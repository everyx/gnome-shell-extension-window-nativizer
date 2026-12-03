/** The clip target and the phase strategy it implies: the surface container, else the actor. */

import {WindowClientType} from './mutterRules.generated.js';
import {getSurfaceContainer, isCompatibleSurfaceGeometry, isForeignWidget, isUnallocatedSurfaceBox} from '../platform/surfaceContainer.js';
import {getWindowClientType} from '../platform/window.js';
import {getAppliedSubpixelPhase, getWindowSubpixelOffset} from '../platform/windowPhase.js';
import {ZERO_PHASE} from './snap.js';

const CLIENT_TYPE_X11 = WindowClientType.X11;

/** The first child is not automatically the surface: an extension can inject an St.Widget ahead. */
export function getX11SurfaceChild(actor, St = null) {
    const children = actor?.get_children?.() ?? [];
    return children.find(child => !isForeignWidget(child, St)) ?? null;
}

/** The container comes from `getSurfaceContainer`, so clip and phase mirror name one actor. */
export function resolveClipTarget(win, actor, St = null, surfaceContainer = undefined) {
    if (!actor)
        return null;

    const container = surfaceContainer === undefined
        ? getSurfaceContainer(actor, win, St)
        : surfaceContainer;

    const isX11 = getWindowClientType(win) === CLIENT_TYPE_X11;
    const defaultTarget = isX11 ? getX11SurfaceChild(actor, St) ?? actor : actor;

    if (container) {
        // Unallocated box: defer and keep the last good target; notify::allocation re-runs this.
        if (isUnallocatedSurfaceBox(container))
            return {defer: true};
        if (isCompatibleSurfaceGeometry(container, win) &&
            isIntegerAlignedSurfaceBox(container))
            return {actor: container, phaseInTransform: true};
    }

    return {actor: defaultTarget, phaseInTransform: false};
}

/** Clutter offsets by the parent position, offscreenQuad does not, so only integer boxes agree. */
export function isIntegerAlignedSurfaceBox(candidate) {
    if (!candidate)
        return false;
    const {width, height} = candidate;
    return Number.isInteger(width) && Number.isInteger(height);
}

/**
 * The container transform carries the phase; the fallback folds the phase Mutter applied, and the
 * mirror stands in only when that read is unavailable. Null keeps the last good phase.
 */
export function resolveClipPhase(target, win, St = null) {
    if (target?.phaseInTransform)
        return ZERO_PHASE;
    return getAppliedSubpixelPhase(win, St) ?? getWindowSubpixelOffset(win, St);
}
