/** The offscreen-target rebuild: a cycle of `enabled` that ends on the effect's own verdict. */

import {rebuildTarget} from '../src/lib/targetRebuild.js';
import {clipShouldRun} from '../src/effects/clipEnablement.js';

/** A port that merges its inputs like the real effect, so the cycle's end is observable. */
function port(enabled, {wanted = enabled, area = true, suspended = false} = {}) {
    const calls = [];
    const state = {enabled, wanted, area, suspended};
    return {
        calls,
        get enabled() {
            return state.enabled;
        },
        set_enabled(value) {
            calls.push(value);
            state.enabled = value;
        },
        // The production merge, not a copy of it: a spec that retypes the conjunction cannot disagree
        // with the code about what it means.
        _applyEnabled() {
            const next = clipShouldRun({wanted: state.wanted, hasArea: state.area, suspended: state.suspended});
            if (state.enabled !== next)
                this.set_enabled(next);
        },
    };
}

describe('rebuildTarget', () => {
    it('cycles an enabled effect and leaves it enabled', () => {
        const p = port(true);
        expect(rebuildTarget(p)).toBeTrue();
        expect(p.calls).toEqual([false, true]);
        expect(p.enabled).toBeTrue();
    });

    it('leaves a disabled effect disabled, which is what overview and suspend set', () => {
        const p = port(false);
        expect(rebuildTarget(p)).toBeFalse();
        // The cycle turns it on, and the verdict turns it off again: three calls, not a replay.
        expect(p.calls).toEqual([false, true, false]);
        expect(p.enabled).toBeFalse();
    });

    it('ends on the verdict, not on a replayed flag: a suspended clip stays off', () => {
        // The cycle drops the FBO, so the restore has to ask the effect again; replaying `enabled`
        // would turn on a clip the paint had suspended (a blank frame until the next pass).
        const p = port(true, {suspended: true});
        rebuildTarget(p);
        expect(p.enabled).toBeFalse();
    });

    it('ends on the verdict for an actor with no area too', () => {
        const p = port(true, {area: false});
        rebuildTarget(p);
        expect(p.enabled).toBeFalse();
    });
});
