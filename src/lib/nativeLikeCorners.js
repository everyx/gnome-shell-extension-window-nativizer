import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {journal} from '../platform/journal.js';
import {ReadLifecycle} from '../platform/readLifecycle.js';

const GTK4_LIBRARY = 'libgtk-4.so';
const ADWAITA_PROVIDERS = [
    'libadwaita-1.so',
    'libhandy-1.so', // GTK3 predecessor (window.csd.unified)
];

const EMPTY_CLASSIFICATION = Object.freeze({adwaitaLook: false, gtk4Client: false});

/** Bounded retries (three delays), whatever the error: a persistent failure stops instead of spinning. */
const RETRY_DELAYS_MS = [1000, 2000, 4000];

function readMaps(pid, done, cancellable) {
    Gio.File.new_for_path(`/proc/${pid}/maps`).load_contents_async(cancellable, (file, res) => {
        try {
            const [, bytes] = file.load_contents_finish(res);
            done(new TextDecoder().decode(bytes));
        } catch (error) {
            done(null, error);
        }
    });
}

function isValidPid(pid) {
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0;
}

export function classifyProcess(mapsText) {
    if (!mapsText || typeof mapsText !== 'string')
        return {...EMPTY_CLASSIFICATION};
    return {
        adwaitaLook: ADWAITA_PROVIDERS.some(name => mapsText.includes(name)),
        gtk4Client: mapsText.includes(GTK4_LIBRARY),
    };
}

export class ProcessClassifier {
    constructor(options = {}) {
        this._processCache = new Map();
        this._onProcessKnown = null;
        this._destroyed = false;
        this._readMaps = options.readMaps ?? readMaps;
        this._timeoutAdd = options.timeoutAdd ?? ((delayMs, cb) =>
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
                cb();
                return GLib.SOURCE_REMOVE;
            }));
        this._timeoutRemove = options.timeoutRemove ?? (id => GLib.Source.remove(id));
        this._reads = new ReadLifecycle({
            retryDelaysMs: RETRY_DELAYS_MS,
            hasAnswer: pid => this._processCache.has(pid),
            onForget: pid => this._processCache.delete(pid),
            timeoutAdd: this._timeoutAdd,
            timeoutRemove: this._timeoutRemove,
        });
    }

    get isDestroyed() {
        return this._destroyed;
    }

    probeAdwaitaLook(pid, deps = {}) {
        if (this._destroyed || !isValidPid(pid))
            return;
        if (this._processCache.has(pid) || this._reads.pending(pid))
            return;
        this._reads.resetRetries(pid);
        this._startRead(pid, deps.readMaps ?? this._readMaps);
    }

    _startRead(pid, reader) {
        this._reads.start(pid, (done, cancellable) => reader(pid, done, cancellable),
            (mapsText, error) => this._onMaps(pid, reader, mapsText, error));
    }

    _onMaps(pid, reader, mapsText, error) {
        if (error || typeof mapsText !== 'string') {
            this._reads.retry(pid, () => this._startRead(pid, reader));
            return;
        }
        this._reads.resetRetries(pid);
        this._processCache.set(pid, classifyProcess(mapsText));
        try {
            this._onProcessKnown?.(pid);
        } catch (cbError) {
            journal.failure(cbError, 'Error in onProcessKnown callback');
        }
    }

    adwaitaLook(pid) {
        if (!isValidPid(pid))
            return false;

        return this._processCache.get(pid)?.adwaitaLook ?? null;
    }

    hasGtk4Client(pid) {
        if (!isValidPid(pid))
            return false;

        return this._processCache.get(pid)?.gtk4Client ?? null;
    }

    forgetProcess(pid) {
        this._reads?.forget(pid);
    }

    setOnProcessKnown(cb) {
        this._onProcessKnown = cb;
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._onProcessKnown = null;
        this._reads.destroy();
        this._reads = null;
        this._processCache.clear();
    }
}
