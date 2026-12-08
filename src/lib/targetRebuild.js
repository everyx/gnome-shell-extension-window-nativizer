/** Cycling `enabled` is the only lever that frees an offscreen target's allocated density. */
export function rebuildTarget(port) {
    const wasEnabled = Boolean(port?.enabled);
    port.set_enabled(false);
    port.set_enabled(true);
    // The cycle has to end on the effect's own verdict: replaying `wasEnabled` would re-enable a clip
    // the paint had suspended or an actor with no area, and the next frame would be a blank one.
    port._applyEnabled?.();
    return wasEnabled;
}
