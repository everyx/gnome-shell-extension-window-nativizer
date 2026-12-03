/** Every diagnostic line: the predicates, the episode latch, and how a message is shaped. */

/** Violating passes before speaking: a geometry change and its allocation settle a pass apart. */
export const INVARIANT_STRIKES = 2;

export function freshInvariantState() {
    return {strikes: 0, warned: false};
}

/** A null warning re-arms; a warning speaks once per episode and stays silent until agreement. */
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

/** Latch plus journal, so a pass holds no state and cannot skip the call that re-arms it. */
export class Diagnostic {
    /** `strikes` is how many consecutive violating passes this instance waits for. */
    constructor(journal, strikes = INVARIANT_STRIKES) {
        this._journal = journal;
        this._strikes = strikes;
        this._state = freshInvariantState();
    }

    /** Agreeing re-arms the episode; a violation speaks once per episode. */
    check(warning) {
        const {state, message} = evaluateInvariant(this._state, warning, this._strikes);
        this._state = state;
        if (message)
            this._journal.warn(message);
    }

    /** For a teardown, which is not a pass: the object outlives what it described. */
    reset() {
        this._state = freshInvariantState();
    }
}

/** Class first, then title, then pid, so the journal line names a window a reader can find. */
export function windowIdentityLabel({wmClass, title, pid} = {}) {
    const name = `${wmClass ?? ''}`.trim() || `${title ?? ''}`.trim();
    if (name)
        return `"${name}"`;
    if (typeof pid === 'number' && pid > 0)
        return `pid ${pid}`;
    return 'an unidentified window';
}

/** The capability and geometry refusals only; the caller separates out the "not ready yet" ones. */
export function overviewMaskRefusalWarning(reason, label = windowIdentityLabel()) {
    return `Overview mask not installed for ${label} although the window was ready: ${reason}`;
}

/** The bake retries next paint, so a persistent shortage is one line per episode, not per frame. */
export function shadowBakeFailureWarning(buffer) {
    return `Could not allocate a ${buffer}x${buffer} shadow buffer`;
}

/** Two decimals, so a sub-pixel difference shows in the warning that carries it. */
export function twoDecimals(value) {
    return Number(value).toFixed(2);
}
