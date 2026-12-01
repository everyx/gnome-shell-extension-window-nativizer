/** The offscreen-target rebuild: a cycle of `enabled` that leaves the owner's state as it was. */

import {rebuildTarget} from '../src/lib/targetRebuild.js';

function port(enabled) {
    const calls = [];
    const state = {enabled};
    return {
        calls,
        get enabled() {
            return state.enabled;
        },
        set_enabled(value) {
            calls.push(value);
            state.enabled = value;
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
        expect(p.calls).toEqual([false, true, false]);
        expect(p.enabled).toBeFalse();
    });
});
