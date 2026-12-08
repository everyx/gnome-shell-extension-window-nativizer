
export function getDisplay(customDisplay = null) {
    return customDisplay ?? globalThis.global?.display ?? null;
}

export function getFocusWindow(display = null) {
    try {
        return (display ?? getDisplay())?.focus_window ?? null;
    } catch {
        return null;
    }
}

export function getWindowGroup(customGroup = null) {
    return customGroup ?? globalThis.global?.window_group ?? null;
}

export function getMonitorManager() {
    try {
        return globalThis.global?.backend?.get_monitor_manager?.() ??
            globalThis.global?.display?.get_monitor_manager?.() ?? null;
    } catch {
        return null;
    }
}

/** 0 unless `strict`; `strict` returns null to tell "no monitors" from "could not read". */
export function getMonitorCount({strict = false} = {}) {
    const display = getDisplay();
    try {
        if (typeof display?.get_n_monitors === 'function') {
            const count = display.get_n_monitors();
            if (Number.isFinite(count) && count >= 0)
                return count;
        }
    } catch {
        // No monitor manager on this shell; the caller decides what to do without a count.
    }
    return strict ? null : 0;
}

function isValidMonitorIndex(display, monitorIndex) {
    const nMonitors = typeof display?.get_n_monitors === 'function' ? display.get_n_monitors() : Infinity;
    return monitorIndex >= 0 && monitorIndex < nMonitors;
}

function readMonitorGeometry(display, monitorIndex) {
    if (!isValidMonitorIndex(display, monitorIndex) || typeof display?.get_monitor_geometry !== 'function')
        return null;
    return display.get_monitor_geometry(monitorIndex);
}

/** 1.0 unless `strict`; `strict` returns null, since a guessed scale is worse than none. */
export function getMonitorScale(monitorIndex, {strict = false} = {}) {
    const display = getDisplay();
    try {
        if (isValidMonitorIndex(display, monitorIndex) && typeof display?.get_monitor_scale === 'function') {
            const scale = display.get_monitor_scale(monitorIndex);
            if (scale > 0 && Number.isFinite(scale))
                return scale;
        }
    } catch {
        // Scale is unreadable here, and a guessed scale is worse than none.
    }
    return strict ? null : 1.0;
}

export function getMonitorGeometry(monitorIndex) {
    try {
        return readMonitorGeometry(getDisplay(), monitorIndex);
    } catch {
        return null;
    }
}

/** Bounds `win.get_monitor()` against the count: a stale index outruns the list after an unplug. */
export function resolveMonitorBounds(display, win) {
    const disp = display ?? getDisplay();
    try {
        const monitor = typeof win?.get_monitor === 'function' ? win.get_monitor() : -1;
        return readMonitorGeometry(disp, monitor);
    } catch {
        // Geometry is unreadable here; the caller falls back to the frame rect.
    }
    return null;
}

/** 3 is `Meta.TabList.NORMAL_ALL`, the enum's value rather than an arbitrary pick. */
export function getTabList(type = 3, workspace = null) {
    const display = getDisplay();
    try {
        return display?.get_tab_list?.(type, workspace) ?? [];
    } catch {
        return [];
    }
}

function restackSibling(method, child, sibling, customGroup = null) {
    if (!child || !sibling)
        return;
    try {
        getWindowGroup(customGroup)?.[method]?.(child, sibling);
    } catch {
        // Restacking is best effort; a missing sibling is not worth a failed pass.
    }
}

export function setActorAboveSibling(child, sibling, customGroup = null) {
    restackSibling('set_child_above_sibling', child, sibling, customGroup);
}

export function setActorBelowSibling(child, sibling, customGroup = null) {
    restackSibling('set_child_below_sibling', child, sibling, customGroup);
}

export function getWindowActors() {
    try {
        return globalThis.global?.get_window_actors?.() ?? [];
    } catch {
        return [];
    }
}

/** A floor of 1: the count sizes how many overview cards a window gets. */
export function getWorkspaceCount() {
    try {
        const count = globalThis.global?.workspace_manager?.n_workspaces ?? 1;
        return count > 0 ? count : 1;
    } catch {
        return 1;
    }
}

export function getActiveWorkspace() {
    try {
        return globalThis.global?.workspace_manager?.get_active_workspace?.() ?? null;
    } catch {
        return null;
    }
}

export function getStage() {
    return globalThis.global?.stage ?? null;
}

export function getStageDimensions() {
    try {
        const stage = getStage();
        return {
            width: stage?.width ?? 0,
            height: stage?.height ?? 0,
        };
    } catch {
        return {width: 0, height: 0};
    }
}
