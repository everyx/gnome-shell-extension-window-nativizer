/** The one verdict the effect's `enabled` follows: three clocks, none of which may override another. */
export function clipShouldRun({wanted = true, hasArea = true, suspended = false} = {}) {
    return Boolean(wanted) && Boolean(hasArea !== false) && !suspended;
}

const NO_IDLE_EFFECT = Object.freeze({scheduleIdle: false, cancelIdle: false});
const SCHEDULE_IDLE = Object.freeze({scheduleIdle: true, cancelIdle: false});
const CANCEL_IDLE = Object.freeze({scheduleIdle: false, cancelIdle: true});

/** The three latches behind `enabled`; each clock lifts only its own. */
export class ClipEnablement {
    constructor() {
        this._suspended = false;
        this._hasArea = true;
        this._wanted = true;
    }

    get suspended() {
        return this._suspended;
    }

    get enabled() {
        return clipShouldRun({
            wanted: this._wanted, hasArea: this._hasArea, suspended: this._suspended,
        });
    }

    suspend() {
        if (this._suspended)
            return NO_IDLE_EFFECT;
        this._suspended = true;
        return SCHEDULE_IDLE;
    }

    /** The latch goes with the idle, so a kept decoration cannot report the pair disagreeing. */
    liftSuspension() {
        this._suspended = false;
        return CANCEL_IDLE;
    }

    setPaintedArea(hasArea) {
        if (hasArea === null || hasArea === undefined || this._hasArea === hasArea)
            return NO_IDLE_EFFECT;
        this._hasArea = hasArea;
        return NO_IDLE_EFFECT;
    }

    setWanted(wanted) {
        const next = Boolean(wanted);
        if (this._wanted === next)
            return NO_IDLE_EFFECT;
        this._wanted = next;
        return NO_IDLE_EFFECT;
    }
}
