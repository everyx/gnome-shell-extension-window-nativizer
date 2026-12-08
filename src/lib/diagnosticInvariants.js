export const INVARIANT_STRIKES = 2;

export function freshInvariantState() {
    return {strikes: 0, warned: false};
}

export function evaluateInvariant(state, warning, strikes = INVARIANT_STRIKES) {
    if (!warning)
        return {state: freshInvariantState(), message: null};

    const previous = state ?? freshInvariantState();
    const next = {strikes: previous.strikes + 1, warned: previous.warned};
    if (next.strikes < strikes || next.warned)
        return {state: next, message: null};

    next.warned = true;
    return {state: next, message: warning};
}

export class Diagnostic {
    constructor(journal, strikes = INVARIANT_STRIKES) {
        this._journal = journal;
        this._strikes = strikes;
        this._state = freshInvariantState();
    }

    check(warning) {
        const {state, message} = evaluateInvariant(this._state, warning, this._strikes);
        this._state = state;
        if (message)
            this._journal.warn(message);
    }

    reset() {
        this._state = freshInvariantState();
    }
}

/** Class first, then title, then pid. */
export function windowIdentityLabel({wmClass, title, pid} = {}) {
    const name = `${wmClass ?? ''}`.trim() || `${title ?? ''}`.trim();
    if (name)
        return `"${name}"`;
    if (typeof pid === 'number' && pid > 0)
        return `pid ${pid}`;
    return 'an unidentified window';
}

export function overviewMaskRefusalWarning(reason, label = windowIdentityLabel()) {
    return `Overview mask not installed for ${label} although the window was ready: ${reason}`;
}

export function shadowBakeFailureWarning(buffer) {
    return `Could not allocate a ${buffer}x${buffer} shadow buffer`;
}

export function twoDecimals(value) {
    return Number(value).toFixed(2);
}
