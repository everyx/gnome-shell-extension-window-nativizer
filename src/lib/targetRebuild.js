/** Cycling `enabled` is the only lever that frees an offscreen target's allocated density. */
export function rebuildTarget(port) {
    const wasEnabled = Boolean(port?.enabled);
    port.set_enabled(false);
    port.set_enabled(true);
    // Ends on the verdict, not on a replay: `wasEnabled` would re-enable a suspended clip, blank frame.
    port._applyEnabled?.();
    return wasEnabled;
}
