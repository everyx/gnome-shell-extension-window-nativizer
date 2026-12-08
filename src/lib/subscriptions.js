export class Subscriptions {
    constructor() {
        this._pairs = [];
    }

    /** Pushes one signal; `lenient` is for watchers of objects the caller does not own. */
    connect(obj, signal, handler, {lenient = false} = {}) {
        try {
            this._pairs.push([obj, obj.connect(signal, handler)]);
        } catch (e) {
            if (!lenient)
                throw e;
        }
    }

    forget(obj) {
        this._pairs = this._pairs.filter(([owner, id]) => {
            if (owner !== obj)
                return true;
            this._disconnect(owner, id);
            return false;
        });
    }

    get count() {
        return this._pairs.length;
    }

    disconnectAll() {
        for (const [obj, id] of this._pairs)
            this._disconnect(obj, id);
        this._pairs.length = 0;
    }

    _disconnect(obj, id) {
        try {
            obj.disconnect(id);
        } catch {
            // The object is already destroyed; its signals went with it.
        }
    }
}
