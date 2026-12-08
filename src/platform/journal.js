export const PREFIX = '[window-nativizer]';

export class Journal {
    constructor(options = {}) {
        this._warn = options.warn ?? (message => console.warn(message));
        this._failure = options.failure ?? ((error, message) => logError(error, message));
    }

    warn(text) {
        this._warn(`${PREFIX} ${text}`);
    }

    failure(error, text) {
        this._failure(error, `${PREFIX} ${text}`);
    }
}

export const journal = new Journal();
