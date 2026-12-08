export class PendingSource {
    constructor(add, remove) {
        this._add = add;
        this._remove = remove;
        this._id = 0;
    }

    queue(callback) {
        this.cancel();
        const id = this._add(() => {
            let keep = false;
            try {
                // A kept source keeps its id, so cancel() must still be able to reach it.
                keep = callback();
                return keep;
            } finally {
                if (!keep && this._id === id)
                    this._id = 0;
            }
        });
        this._id = id;
    }

    cancel() {
        if (!this._id)
            return;
        this._remove(this._id);
        this._id = 0;
    }
}
