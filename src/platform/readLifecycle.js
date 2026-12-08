import Gio from 'gi://Gio';

export class ReadLifecycle {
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

    pending(key) {
        return this._inFlight.get(key) ?? this._pendingRetries.get(key);
    }

    drop(key) {
        const entry = this._inFlight.get(key);
        this._inFlight.delete(key);
        const retry = this._pendingRetries.get(key);
        this._pendingRetries.delete(key);
        entry?.cancellable.cancel();
        if (retry)
            this._timeoutRemove(retry.id);
    }

    start(key, read, onResult, extra = null) {
        // After destroy() nothing is left to cancel a read with, so there is nothing to start.
        if (this._destroyed)
            return;
        // Deletes before cancelling: `Cancellable.cancel()` runs its handlers synchronously.
        if (this._inFlight.has(key))
            this.drop(key);
        const entry = {...extra, cancellable: new Gio.Cancellable()};
        this._inFlight.set(key, entry);
        const done = (value, error) => {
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

    resetRetries(key) {
        this._retryCounts.delete(key);
    }

    retry(key, again, extra = null) {
        if (this._destroyed)
            return;
        const attempt = (this._retryCounts.get(key) ?? 0) + 1;
        if (attempt > this._retryDelaysMs.length)
            return;
        this._retryCounts.set(key, attempt);
        // One timer per key: a second would leave the first untracked.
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
