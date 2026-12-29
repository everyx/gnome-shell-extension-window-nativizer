/** Immutable by convention: readable stays null until a scale is read, and only commit() retains it. */
export class ScaleState {
    constructor() {
        this._readable = null;
    }

    get readable() {
        return this._readable;
    }

    get resolved() {
        return this._readable ?? 1.0;
    }

    resolve(inputs) {
        const scale = inputs?.monitorScale;
        const readable = typeof scale === 'number' && scale > 0 && Number.isFinite(scale)
            ? scale : this._readable;
        return {
            readable,
            resolved: readable ?? 1.0,
            candidates: inputs?.monitorScaleCandidates ?? null,
        };
    }

    commit(record) {
        this._readable = record?.readable ?? null;
    }
}
