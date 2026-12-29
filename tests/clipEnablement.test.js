import {ClipEnablement, clipShouldRun} from '../src/effects/clipEnablement.js';
import {PendingSource} from '../src/effects/pendingSource.js';
import {rebuildTarget} from '../src/lib/targetRebuild.js';

/**
 * A fake GLib idle source: ids are handed out in order, `remove()` records what was taken
 * back, and `run(id)` fires one the way GLib would. Schedule and cancel share the port's
 * log, so their order against an apply is observable.
 */
function fakeSource(log) {
    const queued = new Map();
    const removed = [];
    let next = 0;

    return {
        removed,
        add: callback => {
            next += 1;
            queued.set(next, callback);
            log.push(`schedule:${next}`);
            return next;
        },
        remove: id => {
            removed.push(id);
            queued.delete(id);
            log.push(`cancel:${id}`);
        },
        run(id) {
            const callback = queued.get(id);
            if (!callback)
                throw new Error(`source ${id} is not queued`);
            queued.delete(id);
            const keep = callback();
            if (keep)
                queued.set(id, callback);
            return keep;
        },
        get live() {
            return [...queued.keys()];
        },
    };
}

/**
 * The effect's enablement wiring over the real machine and the real idle slot: the effect
 * itself needs Cogl, so this port carries the same glue `clipEffect.js` runs (lift, cancel
 * the idle, then apply; suspend queues the idle and applies from it). `suspended` reads the
 * machine the way `diagnosticsView` does.
 */
class ClipPort {
    constructor() {
        this.log = [];
        this.calls = [];
        this._glib = fakeSource(this.log);
        this._enablement = new ClipEnablement();
        this._disable = null;
        this.enabled = true;
    }

    get glib() {
        return this._glib;
    }

    get suspended() {
        return this._enablement.suspended;
    }

    set_enabled(value) {
        this.calls.push(value);
        this.log.push(`set_enabled:${value}`);
        this.enabled = value;
    }

    _applyEnabled() {
        this.log.push('_applyEnabled');
        const wanted = this._enablement.enabled;
        if (this.enabled !== wanted)
            this.set_enabled(wanted);
    }

    resume() {
        const effects = this._enablement.liftSuspension();
        if (effects.cancelIdle)
            this._disable?.cancel();
        this._applyEnabled();
    }

    cancelPendingDisable() {
        const effects = this._enablement.liftSuspension();
        if (effects.cancelIdle)
            this._disable?.cancel();
        this._applyEnabled();
    }

    _suspend() {
        const effects = this._enablement.suspend();
        if (!effects.scheduleIdle)
            return;
        this._disable ??= new PendingSource(this._glib.add, this._glib.remove);
        this._disable.queue(() => {
            this._applyEnabled();
            return false;
        });
    }

    setPaintedArea(hasArea) {
        this._enablement.setPaintedArea(hasArea);
        this._applyEnabled();
    }

    setWanted(wanted) {
        this._enablement.setWanted(wanted);
        this._applyEnabled();
    }

    fireIdle() {
        this._glib.run(this._glib.live[0]);
    }
}

describe('clipShouldRun (three clocks, one verdict)', () => {
    it('is on only when every clock agrees', () => {
        expect(clipShouldRun({wanted: true, hasArea: true, suspended: false})).toBe(true);
    });

    it('cannot be turned on by one clock against another', () => {
        // A pass that wants the clip must not override a zero area, and a re-allocation must not
        // override the paint's own suspension - both were reachable before this was one function.
        expect(clipShouldRun({wanted: true, hasArea: false, suspended: false})).toBe(false);
        expect(clipShouldRun({wanted: true, hasArea: true, suspended: true})).toBe(false);
        expect(clipShouldRun({wanted: false, hasArea: true, suspended: false})).toBe(false);
    });

    it('defaults to on when nothing has spoken', () => {
        expect(clipShouldRun()).toBe(true);
    });
});

describe('ClipEnablement (the latches behind enabled)', () => {
    it('starts enabled, with every latch at its spoken-for default', () => {
        const enablement = new ClipEnablement();

        // Enabled at rest is the conjunction, so wanted and hasArea both start true;
        // each latch then proves itself by turning the verdict off when it moves.
        expect(enablement.suspended).toBeFalse();
        expect(enablement.enabled).toBeTrue();

        enablement.setPaintedArea(false);
        expect(enablement.enabled).toBeFalse();
        enablement.setPaintedArea(true);
        expect(enablement.enabled).toBeTrue();

        enablement.setWanted(false);
        expect(enablement.enabled).toBeFalse();
        enablement.setWanted(true);
        expect(enablement.enabled).toBeTrue();
    });

    it('reads an unknown area as no change, never as a lost area', () => {
        const enablement = new ClipEnablement();

        expect(enablement.setPaintedArea(null)).toEqual({scheduleIdle: false, cancelIdle: false});
        expect(enablement.setPaintedArea(undefined)).toEqual({scheduleIdle: false, cancelIdle: false});
        expect(enablement.enabled).toBeTrue();

        enablement.setPaintedArea(false);
        expect(enablement.setPaintedArea(null)).toEqual({scheduleIdle: false, cancelIdle: false});
        expect(enablement.enabled).toBeFalse();
    });

    it('applies a lost area at once and a regained one when the other latches permit', () => {
        const enablement = new ClipEnablement();

        enablement.setPaintedArea(false);
        expect(enablement.enabled).toBeFalse();

        enablement.setPaintedArea(true);
        expect(enablement.enabled).toBeTrue();

        enablement.setWanted(false);
        enablement.setPaintedArea(false);
        enablement.setPaintedArea(true);
        expect(enablement.enabled).toBeFalse();

        enablement.setWanted(true);
        expect(enablement.enabled).toBeTrue();
    });

    it('asks for one idle on suspend and none on a second suspend', () => {
        const enablement = new ClipEnablement();

        expect(enablement.suspend()).toEqual({scheduleIdle: true, cancelIdle: false});
        expect(enablement.suspended).toBeTrue();
        expect(enablement.enabled).toBeFalse();

        expect(enablement.suspend()).toEqual({scheduleIdle: false, cancelIdle: false});
        expect(enablement.suspended).toBeTrue();
    });

    it('keeps the clip off through wanted and area changes while suspended, until the lift', () => {
        const enablement = new ClipEnablement();
        enablement.suspend();

        enablement.setWanted(false);
        expect(enablement.enabled).toBeFalse();
        enablement.setWanted(true);
        expect(enablement.enabled).toBeFalse();

        enablement.setPaintedArea(false);
        expect(enablement.enabled).toBeFalse();
        enablement.setPaintedArea(true);
        expect(enablement.enabled).toBeFalse();

        expect(enablement.liftSuspension()).toEqual({scheduleIdle: false, cancelIdle: true});
        expect(enablement.suspended).toBeFalse();
        expect(enablement.enabled).toBeTrue();
    });

    it('exposes the suspension latch the diagnostics view reports', () => {
        const enablement = new ClipEnablement();
        expect(enablement.suspended).toBeFalse();

        enablement.suspend();
        expect(enablement.suspended).toBeTrue();

        enablement.liftSuspension();
        expect(enablement.suspended).toBeFalse();
    });
});

describe('clip enablement wiring through the port contract', () => {
    it('stays enabled until the suspend idle fires, then applies the current latches', () => {
        const port = new ClipPort();

        port._suspend();
        expect(port.enabled).toBeTrue();
        expect(port.calls).toEqual([]);
        expect(port.glib.live.length).toBe(1);
        expect(port.suspended).toBeTrue();

        port.fireIdle();
        expect(port.enabled).toBeFalse();
        expect(port.calls).toEqual([false]);
    });

    it('cancels the pending idle before applying, on suspend, resume and suspend again', () => {
        const port = new ClipPort();

        port._suspend();
        const first = port.glib.live[0];
        port.resume();

        expect(port.glib.live).toEqual([]);
        expect(port.glib.removed).toEqual([first]);
        expect(port.suspended).toBeFalse();
        expect(port.enabled).toBeTrue();
        expect(port.calls).toEqual([]);
        // The cancel lands before the apply that follows the lift.
        const cancelAt = port.log.indexOf(`cancel:${first}`);
        const applyAt = port.log.indexOf('_applyEnabled', cancelAt);
        expect(cancelAt).toBeGreaterThan(-1);
        expect(applyAt).toBeGreaterThan(cancelAt);

        port._suspend();
        expect(port.glib.live.length).toBe(1);
        expect(port.glib.live[0]).not.toBe(first);

        port.fireIdle();
        expect(port.enabled).toBeFalse();
        expect(port.calls).toEqual([false]);
    });

    it('cancels the pending idle and re-enables through cancelPendingDisable too', () => {
        const port = new ClipPort();

        port._suspend();
        port.cancelPendingDisable();

        expect(port.glib.live).toEqual([]);
        expect(port.suspended).toBeFalse();
        expect(port.enabled).toBeTrue();
        expect(port.calls).toEqual([]);
    });

    it('holds the sequence suspend, unwanted, idle, wanted again, lift', () => {
        const port = new ClipPort();

        port._suspend();
        port.setWanted(false);
        // The wanted latch applies at once, ahead of the idle.
        expect(port.enabled).toBeFalse();
        expect(port.calls).toEqual([false]);

        // The idle re-derives from the current latches: already off, so it writes nothing.
        port.fireIdle();
        expect(port.enabled).toBeFalse();
        expect(port.calls).toEqual([false]);

        port.setWanted(true);
        expect(port.enabled).toBeFalse();
        expect(port.suspended).toBeTrue();

        port.resume();
        expect(port.enabled).toBeTrue();
        expect(port.calls).toEqual([false, true]);
    });

    it('ends a target rebuild still off while suspended, with the idle still pending', () => {
        const port = new ClipPort();

        port._suspend();
        rebuildTarget(port);

        // The cycle turns the flag off and on, and the verdict turns it off again.
        expect(port.calls).toEqual([false, true, false]);
        expect(port.enabled).toBeFalse();
        expect(port.glib.live.length).toBe(1);

        port.fireIdle();
        expect(port.enabled).toBeFalse();
        expect(port.calls).toEqual([false, true, false]);
    });

    it('applies a lost area through the port at once', () => {
        const port = new ClipPort();

        port.setPaintedArea(false);
        expect(port.enabled).toBeFalse();
        expect(port.calls).toEqual([false]);

        port.setPaintedArea(null);
        expect(port.enabled).toBeFalse();
        expect(port.calls).toEqual([false]);

        port.setPaintedArea(true);
        expect(port.enabled).toBeTrue();
        expect(port.calls).toEqual([false, true]);
    });
});
