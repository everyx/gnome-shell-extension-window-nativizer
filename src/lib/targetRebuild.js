/** Cycling `enabled` is the only lever that frees an offscreen target's allocated density. */
export function rebuildTarget(port) {
    const wasEnabled = Boolean(port?.enabled);
    port.set_enabled(false);
    port.set_enabled(true);
    if (!wasEnabled)
        port.set_enabled(false);
    return wasEnabled;
}
