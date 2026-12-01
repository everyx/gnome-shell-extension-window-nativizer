/**
 * An offscreen target keeps the density it was allocated at, and cycling `enabled` is the only lever
 * that frees it. Whoever set `enabled` keeps their answer: overview and suspend both disable the effect
 * and would otherwise be undone by a pass that happens to change the scale candidates.
 */
export function rebuildTarget(port) {
    const wasEnabled = Boolean(port?.enabled);
    port.set_enabled(false);
    port.set_enabled(true);
    if (!wasEnabled)
        port.set_enabled(false);
    return wasEnabled;
}
