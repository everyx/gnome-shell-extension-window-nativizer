/** The look comes from a mapped provider, not the theme; the same read says whether it is GTK4. */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {journal} from '../platform/journal.js';
import {ReadLifecycle} from '../platform/readLifecycle.js';

// The first is the only GTK4 one: the band can prove its own resize handle from a window's ring.
const GTK4_PROVIDER = 'libadwaita-1.so';
const ADWAITA_PROVIDERS = [
    GTK4_PROVIDER,
    'libhandy-1.so', // GTK3 predecessor (window.csd.unified)
];

const NO_PROVIDER = Object.freeze({adwaitaLook: false, gtk4: false});

/** Bounded so a transient EIO is retried and a persistent EACCES is not hammered. */
const RETRY_DELAYS_MS = [1000, 2000, 4000];

/** Async so the read runs off the main loop: a synchronous /proc read stalls the shell. */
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

/** @returns whether an Adwaita provider is mapped, and whether that provider is the GTK4 one */
export function classifyProcess(mapsText) {
    if (!mapsText || typeof mapsText !== 'string')
        return {...NO_PROVIDER};
    return {
        adwaitaLook: ADWAITA_PROVIDERS.some(name => mapsText.includes(name)),
        gtk4: mapsText.includes(GTK4_PROVIDER),
    };
}

/** Classification and probe lifecycle, held by Manager so no module-level state leaks. */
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
        // An explicit probe starts a fresh failure episode; let its bounded retries run again.
        this._reads.resetRetries(pid);
        this._startRead(pid, deps.readMaps ?? this._readMaps);
    }

    _startRead(pid, reader) {
        this._reads.start(pid, (done, cancellable) => reader(pid, done, cancellable),
            (mapsText, error) => this._onMaps(pid, reader, mapsText, error));
    }

    _onMaps(pid, reader, mapsText, error) {
        // A failed read is unknown, not a verdict: caching it would outlive the failure.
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

    /** Tri-state: true, false, or null while the read is in flight. */
    adwaitaLook(pid) {
        if (!isValidPid(pid))
            return false;

        return this._processCache.get(pid)?.adwaitaLook ?? null;
    }

    /** Same tri-state: null until the read lands; only a landed answer may take a band away. */
    hasGtk4Client(pid) {
        if (!isValidPid(pid))
            return false;

        return this._processCache.get(pid)?.gtk4 ?? null;
    }

    forgetProcess(pid) {
        this._reads?.forget(pid);
    }

    /** Fires when an answer lands, so the caller re-decides what it left alone; null clears it. */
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
