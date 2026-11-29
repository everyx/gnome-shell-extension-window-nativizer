/**
 * The read lifecycle both probes run: one read in flight per key, a bounded backoff for reads that
 * come back unknown, and a teardown that cancels what is still running. The key is opaque here and
 * what an answer means stays with the caller, so a window and a pid share this and nothing else.
 */

import Gio from 'gi://Gio';

export class ReadLifecycle {
    /** `hasAnswer` judges a pending retry; `onForget` drops the caller's state for the key. */
    constructor(options = {}) {
        this._destroyed = false;
        this._inFlight = new Map();
        this._pendingRetries = new Map();
        this._retryCounts = new Map();
        this._retryDelaysMs = options.retryDelaysMs;
        this._hasAnswer = options.hasAnswer;
        this._onForget = options.onForget;
        this._timeoutAdd = options.timeoutAdd;
        this._timeoutRemove = options.timeoutRemove;
    }

    /** What the key holds, in flight or waiting to retry, so a caller can tell what it was started for. */
    pending(key) {
        return this._inFlight.get(key) ?? this._pendingRetries.get(key);
    }

    /** Drops what the key holds - a read cancelled, a retry disarmed - and leaves the caller's state alone. */
    drop(key) {
        const entry = this._inFlight.get(key);
        this._inFlight.delete(key);
        const retry = this._pendingRetries.get(key);
        this._pendingRetries.delete(key);
        entry?.cancellable.cancel();
        if (retry)
            this._timeoutRemove(retry.id);
    }

    /** `read(done, cancellable)` starts one read and reports through `done(value, error)`; `extra` rides along in the entry. */
    start(key, read, onResult, extra = null) {
        // After destroy() nothing is left to cancel a read with, so there is nothing to start.
        if (this._destroyed)
            return;
        // One read in flight per key. `drop` deletes the entry before it cancels, because
        // `Cancellable.cancel()` runs handlers synchronously: a reader that reports from its cancelled
        // handler must find its entry already gone, or its answer is taken as the current one.
        if (this._inFlight.has(key))
            this.drop(key);
        const entry = {...extra, cancellable: new Gio.Cancellable()};
        this._inFlight.set(key, entry);
        const done = (value, error) => {
            // No longer the current entry means superseded or forgotten: the answer is stale.
            if (this._inFlight.get(key) !== entry)
                return;
            this._inFlight.delete(key);
            onResult(value, error);
        };
        try {
            read(done, entry.cancellable);
        } catch (error) {
            done(null, error);
        }
    }

    /** An answer landed, so a later failure opens a fresh episode of bounded retries. */
    resetRetries(key) {
        this._retryCounts.delete(key);
    }

    /** One backoff step; `again` re-issues the same read through the caller's own start path. */
    retry(key, again, extra = null) {
        if (this._destroyed)
            return;
        const attempt = (this._retryCounts.get(key) ?? 0) + 1;
        if (attempt > this._retryDelaysMs.length)
            return;
        this._retryCounts.set(key, attempt);
        // One timer per key: arming a second would leave the first untracked, and `destroy` would only
        // remove the one the map holds.
        const armed = this._pendingRetries.get(key);
        if (armed)
            this._timeoutRemove(armed.id);
        const id = this._timeoutAdd(this._retryDelaysMs[attempt - 1], () => {
            this._pendingRetries.delete(key);
            if (this._destroyed || this._hasAnswer?.(key))
                return;
            again();
        });
        this._pendingRetries.set(key, {id, ...extra});
    }

    forget(key) {
        this.drop(key);
        this._retryCounts.delete(key);
        // The caller's hook runs last: it is caller code, and a throw there must not leave the read
        // running or its timer armed.
        this._onForget?.(key);
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        const entries = [...this._inFlight.values()];
        const retries = [...this._pendingRetries.values()];
        this._inFlight.clear();
        this._pendingRetries.clear();
        this._retryCounts.clear();
        for (const entry of entries)
            entry.cancellable.cancel();
        for (const retry of retries)
            this._timeoutRemove(retry.id);
    }
}
