import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {classifyEdgeAlpha, isAllZeroSample, isClipSafe} from './cornerReading.js';
import {journal} from '../platform/journal.js';
import {readActorCornerAlpha} from '../platform/cornerAlpha.js';
import {defaultProbeCachePath, loadProbeCache, saveProbeCache} from '../platform/probeCache.js';
import {ReadLifecycle} from '../platform/readLifecycle.js';
import {sameSize} from '../platform/rect.js';

const RETRY_DELAYS_MS = [100, 200, 350, 600];
const TRANSITION_FALLBACK_MS = 400;
const SAVE_DEBOUNCE_MS = 500;

function sameInsets(a, b) {
    if (!a || !b)
        return a === b;
    return Math.abs((a.left ?? 0) - (b.left ?? 0)) < 1 &&
        Math.abs((a.top ?? 0) - (b.top ?? 0)) < 1 &&
        Math.abs((a.right ?? 0) - (b.right ?? 0)) < 1 &&
        Math.abs((a.bottom ?? 0) - (b.bottom ?? 0)) < 1;
}

function isActorSettled(actor) {
    if (!actor)
        return false;
    return (actor.opacity ?? 255) >= 255 &&
        Math.abs((actor.scale_x ?? 1) - 1) <= 1e-3 &&
        Math.abs((actor.scale_y ?? 1) - 1) <= 1e-3;
}

export class CornerProbe {
    constructor(options = {}) {
        this._destroyed = false;
        this._cachePath = options.cachePath !== undefined
            ? options.cachePath
            : defaultProbeCachePath(options.uuid);
        this._kindCache = new Set();
        this._edgeKindCache = new Map();
        this._cacheLoading = false;
        this._cacheCancellable = null;
        this._winCache = new Map();
        this._zeroStreaks = new Map();
        this._lastSamples = new Map();
        this._pendingWaits = new Map();
        this._saveTimer = null;
        this._onCornerKnown = options.onCornerKnown ?? null;
        this._onCacheLoaded = options.onCacheLoaded ?? null;
        this._loadCache = options.loadCache ?? loadProbeCache;
        this._readCorners = options.readCorners ?? readActorCornerAlpha;
        this._isDecorated = options.isDecorated ?? (() => false);
        this._getGeometry = options.getGeometry ?? null;
        this._timeoutAdd = options.timeoutAdd ?? ((delayMs, cb) =>
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
                cb();
                return GLib.SOURCE_REMOVE;
            }));
        this._timeoutRemove = options.timeoutRemove ?? (id => GLib.Source.remove(id));
        this._reads = new ReadLifecycle({
            retryDelaysMs: RETRY_DELAYS_MS,
            hasAnswer: win => this._winCache.has(win),
            onForget: win => {
                this._clearWait(win);
                this._winCache.delete(win);
                this._zeroStreaks.delete(win);
                this._lastSamples.delete(win);
            },
            timeoutAdd: this._timeoutAdd,
            timeoutRemove: this._timeoutRemove,
        });
        if (this._cachePath) {
            this._cacheLoading = true;
            this._cacheCancellable = new Gio.Cancellable();
            let loading;
            try {
                loading = this._loadCache(this._cachePath, this._cacheCancellable);
            } catch {
                loading = Promise.resolve(new Set());
            }
            Promise.resolve(loading).then(
                stored => this._settleCacheLoad(stored),
                () => this._settleCacheLoad(new Set()));
        }
    }

    _mergeStoredKinds(stored) {
        if (!stored)
            return;
        for (const entry of stored) {
            const edgeMatch = /^edge:(opaque|self-rounded):([\s\S]+)$/.exec(entry);
            if (edgeMatch)
                this._edgeKindCache.set(edgeMatch[2], edgeMatch[1]);
            else if (entry.startsWith('clip:'))
                this._kindCache.add(entry.slice('clip:'.length));
        }
    }

    _settleCacheLoad(stored) {
        if (this._destroyed)
            return;
        this._cacheLoading = false;
        this._cacheCancellable = null;
        this._mergeStoredKinds(stored);
        try {
            this._onCacheLoaded?.();
        } catch (cbError) {
            journal.failure(cbError, 'Error in onCacheLoaded callback');
        }
    }

    get isDestroyed() {
        return this._destroyed;
    }

    get cacheLoading() {
        return this._cacheLoading;
    }

    /** Tri-state: true (our clip cuts solid pixels), false (it would cut content), null while unknown. */
    clipSafe(win, frameRect, kindKey = null) {
        if (!win || !frameRect)
            return null;
        const cached = this._winCache.get(win);
        if (cached && sameSize(cached, frameRect))
            return cached.value;
        if (kindKey && this._edgeKindCache.get(kindKey) === 'self-rounded')
            return false;
        if (kindKey && this._kindCache.has(kindKey))
            return true;
        return null;
    }

    edgeAlpha(win, frameRect, kindKey = null) {
        if (!win || !frameRect)
            return 'unknown';
        const cached = this._winCache.get(win);
        if (cached && sameSize(cached, frameRect))
            return cached.edge ?? 'unknown';
        if (kindKey && this._edgeKindCache.has(kindKey))
            return this._edgeKindCache.get(kindKey);
        return 'unknown';
    }

    probe(win, actor, frameRect, kindKey = null, deps = {}) {
        if (this._destroyed || this._cacheLoading || !win || !actor || !frameRect || frameRect.width < 32 || frameRect.height < 32)
            return;
        const insets = deps.insets === undefined
            ? {left: 0, top: 0, right: 0, bottom: 0}
            : deps.insets;
        if (!insets)
            return;
        if (this._isDecorated(win))
            return;

        const size = {width: frameRect.width, height: frameRect.height};
        const cached = this._winCache.get(win);
        if (cached && sameSize(cached, size) && sameInsets(cached.insets, insets))
            return;
        if (cached)
            this._winCache.delete(win);

        if (kindKey && (this._kindCache.has(kindKey) || this._edgeKindCache.has(kindKey)))
            return;

        const active = this._reads.pending(win);
        if (active && sameSize(active, size))
            return;
        if (active)
            this._reads.drop(win);

        const wait = this._pendingWaits.get(win);
        if (wait && sameSize(wait, size))
            return;
        if (wait)
            this._clearWait(win);

        this._reads.resetRetries(win);
        this._zeroStreaks.delete(win);
        const rect = {
            x: frameRect.x,
            y: frameRect.y,
            width: frameRect.width,
            height: frameRect.height,
        };
        const reader = deps.readCorners ?? this._readCorners;
        if (!isActorSettled(actor)) {
            this._waitForTransition(win, actor, rect, kindKey, reader, insets);
            return;
        }
        this._startRead(win, actor, rect, kindKey, reader, insets);
    }

    _waitForTransition(win, actor, frameRect, kindKey, reader, insets = null) {
        if (this._destroyed)
            return;
        let signalId = null;
        let timerId = null;
        const finish = () => {
            this._pendingWaits.delete(win);
            if (signalId !== null) {
                try {
                    actor.disconnect?.(signalId);
                } catch {
                    // Actor may already be disposed.
                }
                signalId = null;
            }
            if (timerId !== null) {
                this._timeoutRemove(timerId);
                timerId = null;
            }
            if (!this._destroyed)
                this._startRead(win, actor, frameRect, kindKey, reader, insets);
        };
        if (typeof actor.connect === 'function')
            signalId = actor.connect('transitions-completed', finish);
        // The transition can end between probe() and this connect, and the signal never fires again.
        if (isActorSettled(actor)) {
            finish();
            return;
        }
        timerId = this._timeoutAdd(TRANSITION_FALLBACK_MS, finish);
        this._pendingWaits.set(win, {
            width: frameRect.width,
            height: frameRect.height,
            cancel: () => {
                if (signalId !== null) {
                    try {
                        actor.disconnect?.(signalId);
                    } catch {
                        // Actor may already be disposed.
                    }
                    signalId = null;
                }
                if (timerId !== null) {
                    this._timeoutRemove(timerId);
                    timerId = null;
                }
            },
        });
    }

    _clearWait(win) {
        const wait = this._pendingWaits.get(win);
        if (!wait)
            return;
        this._pendingWaits.delete(win);
        wait.cancel();
    }

    _startRead(win, actor, frameRect, kindKey, reader, insets = null) {
        // The transition wait and the retries land frames later, by which time the pass may have drawn.
        if (this._isDecorated(win))
            return;
        const read = (done, cancellable) => {
            Promise.resolve()
                .then(() => reader(actor, frameRect, cancellable, insets))
                .then(sample => done(sample, null), error => done(null, error));
        };
        this._reads.start(win, read,
            (sample, error) => this._onSample(win, actor, frameRect, kindKey, reader, insets, sample, error),
            frameRect);
    }

    _onSample(win, actor, frameRect, kindKey, reader, insets, sample, error) {
        const verdict = error ? null : isClipSafe(sample);
        const edge = error ? 'unknown' : classifyEdgeAlpha(sample);
        // Kept for the inspector only.
        const discarded = verdict !== null && this._isDecorated(win);
        this._lastSamples.set(win, {
            sample: sample ?? null,
            verdict,
            error: error ? String(error) : null,
            discarded,
        });
        if (discarded)
            return;
        if (verdict === null) {
            if (!error && isAllZeroSample(sample)) {
                const streak = this._zeroStreaks.get(win);
                const count = (streak && sameSize(streak, frameRect) ? streak.count : 0) + 1;
                this._zeroStreaks.set(win, {width: frameRect.width, height: frameRect.height, count});
                if (count > RETRY_DELAYS_MS.length) {
                    this._zeroStreaks.delete(win);
                    this._reads.resetRetries(win);
                    this._publish(win, frameRect, kindKey, false, classifyEdgeAlpha(sample, {settled: true}), insets);
                    return;
                }
            } else {
                this._zeroStreaks.delete(win);
            }
            this._reads.retry(win, () => this._startRead(win, actor, frameRect, kindKey, reader, insets), frameRect);
            return;
        }
        this._zeroStreaks.delete(win);
        this._reads.resetRetries(win);
        this._publish(win, frameRect, kindKey, verdict, edge, insets);
    }

    _publish(win, frameRect, kindKey, verdict, edge = 'unknown', insets = null) {
        if (this._getGeometry) {
            const current = this._getGeometry(win);
            const fresh = current && sameSize(current, frameRect) && sameInsets(current.insets, insets);
            if (!fresh)
                return;
        }
        this._winCache.set(win, {width: frameRect.width, height: frameRect.height, value: verdict, edge, insets});
        let remembered = false;
        if (verdict === true && edge === 'opaque' && kindKey && !this._kindCache.has(kindKey)) {
            this._kindCache.add(kindKey);
            remembered = true;
        }
        if ((edge === 'opaque' || edge === 'self-rounded') && kindKey && !this._edgeKindCache.has(kindKey)) {
            this._edgeKindCache.set(kindKey, edge);
            remembered = true;
        }
        if (remembered)
            this._scheduleSave();
        try {
            this._onCornerKnown?.(win);
        } catch (cbError) {
            journal.failure(cbError, 'Error in onCornerKnown callback');
        }
    }

    _storedKinds() {
        const stored = new Set([...this._kindCache].map(kindKey => `clip:${kindKey}`));
        for (const [kindKey, edge] of this._edgeKindCache)
            stored.add(`edge:${edge}:${kindKey}`);
        return stored;
    }

    _scheduleSave() {
        if (this._destroyed || !this._cachePath || this._saveTimer !== null)
            return;
        this._saveTimer = this._timeoutAdd(SAVE_DEBOUNCE_MS, () => {
            this._saveTimer = null;
            if (!this._destroyed)
                saveProbeCache(this._cachePath, this._storedKinds());
        });
    }

    lastSampleText(win) {
        const entry = this._lastSamples.get(win);
        if (!entry)
            return 'none';
        if (entry.error)
            return `error:${entry.error}`;
        if (!entry.sample)
            return `null(verdict=${entry.verdict})`;
        const discarded = entry.discarded ? ' discarded=decorated' : '';
        const edges = Array.isArray(entry.sample.edges) ? entry.sample.edges.join(',') : 'none';
        const deep = Array.isArray(entry.sample.edgesDeep) ? ` edgesDeep=[${entry.sample.edgesDeep.join(',')}]` : '';
        return `corners=[${entry.sample.corners.join(',')}] edges=[${edges}]${deep} interior=${entry.sample.interior} ` +
            `verdict=${entry.verdict}${discarded}`;
    }

    forgetWindow(win) {
        this._reads?.forget(win);
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._cacheCancellable?.cancel();
        this._cacheCancellable = null;
        this._onCornerKnown = null;
        this._onCacheLoaded = null;
        if (this._saveTimer !== null) {
            this._timeoutRemove(this._saveTimer);
            this._saveTimer = null;
            saveProbeCache(this._cachePath, this._storedKinds());
        }
        const waits = [...this._pendingWaits.values()];
        this._pendingWaits.clear();
        this._reads.destroy();
        this._reads = null;
        for (const wait of waits)
            wait.cancel();
        this._winCache.clear();
        this._zeroStreaks.clear();
        this._lastSamples.clear();
    }
}
