/** Retention across passes: only commit() writes the readable scale; resolve() returns candidates raw. */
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
