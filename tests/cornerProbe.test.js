import GLib from 'gi://GLib';

import {CornerProbe} from '../src/lib/cornerProbe.js';
import {
    classifyEdgeAlpha,
    isClipSafe,
    cornerProbeKey,
} from '../src/lib/cornerReading.js';
import {evaluateWindowActions, inferDecorationBaseline, verdictFromReading} from '../src/lib/detector.js';
import {readWindow} from '../src/lib/window.js';
import {buildRuleKey} from '../src/lib/rules.js';
import {WindowType} from '../src/lib/mutterRules.generated.js';

function flushAsync() {
    return new Promise(resolve => {
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

/** Awaitable for a probe's async cache load: pass `onCacheLoaded`, then await `loaded`. */
function cacheLoadWait() {
    let resolve;
    const loaded = new Promise(r => {
        resolve = r;
    });
    return {loaded, onCacheLoaded: () => resolve()};
}

describe('isClipSafe', () => {
    it('counts a clip as safe when every corner matches the interior alpha', () => {
        expect(isClipSafe({corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255})).toBeTrue();
        expect(isClipSafe({corners: [220, 220, 220, 220], interior: 220})).toBeTrue();
    });

    it('counts a clip as unsafe when a corner carries other content', () => {
        expect(isClipSafe({corners: [0, 0, 0, 0], edges: [255, 255, 255, 255], interior: 255})).toBeFalse();
        expect(isClipSafe({corners: [14, 14, 14, 14], interior: 255})).toBeFalse();
        expect(isClipSafe({corners: [0, 0, 255, 255], interior: 255})).toBeFalse();
    });

    it('returns null when the window has not painted its first frame yet or read failed', () => {
        expect(isClipSafe(null)).toBeNull();
        expect(isClipSafe({corners: [0, 0, 0, 0], edges: [0, 0, 0, 0], interior: 0})).toBeNull();
        expect(isClipSafe({corners: [null, 255, 255, 255], interior: 255})).toBeNull();
    });
});

describe('classifyEdgeAlpha', () => {
    const sample = over => ({
        corners: [255, 255, 255, 255],
        edges: [255, 255, 255, 255],
        interior: 255,
        ...over,
    });

    it('calls a body that fills the frame opaque', () => {
        expect(classifyEdgeAlpha(sample())).toBe('opaque');
        expect(classifyEdgeAlpha(sample({edges: [223, 255, 255, 255]}))).toBe('opaque');
    });

    it('calls a dropped mid-edge transparent, at any one of the four edges', () => {
        expect(classifyEdgeAlpha(sample({edges: [0, 255, 255, 255]}))).toBe('transparent');
        expect(classifyEdgeAlpha(sample({edges: [255, 255, 255, 222]}))).toBe('transparent');
        expect(classifyEdgeAlpha(sample({corners: [0, 0, 0, 0], edges: [0, 0, 0, 0]}))).toBe('transparent');
    });

    it('calls corners dropped under opaque mid-edges self-rounded', () => {
        expect(classifyEdgeAlpha(sample({corners: [0, 0, 0, 0]}))).toBe('self-rounded');
        expect(classifyEdgeAlpha(sample({corners: [255, 14, 255, 255]}))).toBe('self-rounded');
    });

    it('calls a dropped deep edge transparent even when the rim reads opaque', () => {
        expect(classifyEdgeAlpha(sample({edgesDeep: [0, 255, 255, 255]}))).toBe('transparent');
        expect(classifyEdgeAlpha(sample({edgesDeep: [255, 255, 255, 222]}))).toBe('transparent');
        expect(classifyEdgeAlpha(sample({edgesDeep: [255, 255, 255, 255]}))).toBe('opaque');
        expect(classifyEdgeAlpha(sample({edgesDeep: [255, null, 255, 255]}))).toBe('unknown');
    });

    it('calls an all-zero sample transparent only once settled', () => {
        const zero = {corners: [0, 0, 0, 0], edges: [0, 0, 0, 0], edgesDeep: [0, 0, 0, 0], interior: 0};
        expect(classifyEdgeAlpha(zero)).toBe('unknown');
        expect(classifyEdgeAlpha(zero, {settled: true})).toBe('transparent');
        expect(classifyEdgeAlpha({...zero, corners: [255, 0, 0, 0]}, {settled: true})).toBe('unknown');
    });

    it('answers unknown for an unreadable or unpainted sample', () => {
        expect(classifyEdgeAlpha(null)).toBe('unknown');
        expect(classifyEdgeAlpha(sample({interior: 0, edges: [0, 0, 0, 0]}))).toBe('unknown');
        expect(classifyEdgeAlpha(sample({interior: Number.NaN}))).toBe('unknown');
        expect(classifyEdgeAlpha({corners: [255, 255, 255, 255], interior: 255})).toBe('unknown');
        expect(classifyEdgeAlpha(sample({edges: [255, null, 255, 255]}))).toBe('unknown');
    });
});

describe('verdictFromReading', () => {
    const probeRequired = reading => verdictFromReading(reading).probeRequired;
    const baseReading = {
        hasValidGeometry: true,
        hasSsd: false,
        hasRing: false,
        bufferAlpha: true,
        nativeLikeCorners: false,
        allowsResize: true,
        windowType: WindowType.NORMAL,
        frameWidth: 400,
        frameHeight: 300,
        insets: null,
        bufferWidth: 400,
        bufferHeight: 300,
        clipSafe: null,
        edgeAlpha: 'unknown',
    };

    it('probes fixed-size and unverified alpha windows without SSD or ring', () => {
        expect(probeRequired({...baseReading, allowsResize: false})).toBeTrue();
        expect(probeRequired({...baseReading, windowType: WindowType.DIALOG})).toBeTrue();
        expect(probeRequired({...baseReading, windowType: WindowType.UTILITY})).toBeTrue();
    });

    it('skips a maximized window, which Mutter reports as not resizable', () => {
        // `meta_window_allows_resize()` answers false when maximized or fullscreen, so those read as
        // fixed-size; neither is ever decorated, and probing one only costs a read and a cache line.
        const fixed = {...baseReading, hasValidGeometry: true, hasSsd: false, hasRing: false, bufferAlpha: true,
            nativeLikeCorners: false, allowsResize: false, windowType: 0};
        expect(probeRequired(fixed)).toBeTrue();
        expect(probeRequired({...fixed, isMaximized: true})).toBeFalse();
        expect(probeRequired({...fixed, isFullscreen: true})).toBeFalse();
    });

    it('probes a resizable normal alpha window too, and skips native-like, SSD and opaque buffers', () => {
        expect(probeRequired(baseReading)).toBeTrue();
        expect(probeRequired({...baseReading, allowsResize: false, nativeLikeCorners: true})).toBeFalse();
        expect(probeRequired({...baseReading, allowsResize: false, hasSsd: true})).toBeFalse();
        expect(probeRequired({...baseReading, allowsResize: false, bufferAlpha: false})).toBeFalse();
    });

    it('skips window types that are never decorated and frames under the probe minimum', () => {
        expect(probeRequired({...baseReading, windowType: WindowType.DESKTOP})).toBeFalse();
        expect(probeRequired({...baseReading, windowType: WindowType.DOCK})).toBeFalse();
        expect(probeRequired({...baseReading, frameWidth: 31, frameHeight: 300})).toBeFalse();
        expect(probeRequired({...baseReading, frameWidth: 400, frameHeight: 31})).toBeFalse();
        expect(probeRequired({...baseReading, frameWidth: 32, frameHeight: 32})).toBeTrue();
    });

    it('probes a ring-declaring window, whose edge the baseline now waits on', () => {
        expect(probeRequired({...baseReading, hasRing: true})).toBeTrue();
        expect(probeRequired({...baseReading, hasRing: true, allowsResize: false})).toBeTrue();
        expect(probeRequired({...baseReading, hasRing: true, hasSsd: true})).toBeFalse();
        expect(probeRequired({...baseReading, hasRing: true, nativeLikeCorners: true})).toBeFalse();
        expect(probeRequired({...baseReading, hasRing: true, bufferAlpha: false})).toBeFalse();

        // The declared sides reach the verdict through declaredSides, so a flat dialog pends on
        // verification while the same dialog declaring its ring does not.
        const ringed = {...baseReading, insets: {left: 25, top: 25, right: 25, bottom: 25},
            bufferWidth: 850, bufferHeight: 650, windowType: WindowType.DIALOG, edgeAlpha: 'opaque'};
        const flat = {...ringed, insets: null, bufferWidth: 400, bufferHeight: 300};
        expect(verdictFromReading(flat).pending).toBeTrue();
        expect(verdictFromReading(flat).cause).toBe('pending-probe');
        expect(verdictFromReading(ringed).pending).toBeFalse();
        expect(verdictFromReading(ringed).cause).toBeNull();
        expect(verdictFromReading(ringed).probeRequired).toBeTrue();
    });

    it('applies the verdict defaults to an empty or partial reading', () => {
        expect(verdictFromReading()).toEqual({pending: true, probeRequired: true, cause: 'pending-probe'});
        expect(verdictFromReading({})).toEqual({pending: true, probeRequired: true, cause: 'pending-probe'});
        expect(verdictFromReading({frameWidth: 400, frameHeight: 300}))
            .toEqual({pending: true, probeRequired: true, cause: 'pending-probe'});
        expect(verdictFromReading({hasSsd: true})).toEqual({pending: false, probeRequired: false, cause: null});
    });
});

describe('cornerProbeKey', () => {
    it('names the kind the way a correction does, size and all', () => {
        const kind = {
            clientTypeToken: 'wayland',
            windowType: WindowType.NORMAL,
            hasParent: false,
            isAttachedDialog: false,
            hasRing: false,
            hasSsd: false,
            frameWidth: 280,
            frameHeight: 380,
        };
        const fixed = cornerProbeKey({...kind, hasValidGeometry: true, wmClass: 'wechat', allowsResize: false});
        expect(fixed).toContain('wechat:');
        expect(fixed).toContain('size=280x380');

        // A resizable window's size is not part of its kind: the same key a rule is written under, so a
        // verdict and a correction cannot describe different windows of one app.
        const resizable = cornerProbeKey({...kind, hasValidGeometry: true, wmClass: 'wechat',
            allowsResize: true});
        expect(resizable).not.toContain(',size=');
        expect(resizable).toBe(buildRuleKey('wechat', {
            ...kind,
            allowsResize: true,
            width: 280,
            height: 380,
        }));

        const pidKey = cornerProbeKey({...kind, hasValidGeometry: true, wmClass: 'pid-1234',
            allowsResize: false});
        expect(pidKey).toBeNull();
    });
});

describe('manager probe decision while the cache loads', () => {
    it('does not call probe while loading, and probes on the cache-loaded reconcile', async () => {
        const cachePath = GLib.build_filenamev([GLib.get_tmp_dir(), `wn-probe-manager-${GLib.get_monotonic_time()}.json`]);
        const win = {
            get_buffer_rect: () => ({x: 0, y: 0, width: 800, height: 600}),
            get_frame_rect: () => ({x: 0, y: 0, width: 800, height: 600}),
            get_client_type: () => 0,
            get_window_type: () => WindowType.NORMAL,
            get_wm_class: () => 'wechat',
            get_pid: () => 4242,
            decorated: false,
            maximized_horizontally: false,
            maximized_vertically: false,
            is_maximized: () => false,
            is_fullscreen: () => false,
            get_tile_match: () => null,
            get_transient_for: () => null,
            is_attached_dialog: () => false,
            allows_resize: () => true,
            appears_focused: false,
        };
        const actor = {};
        let settleLoad;
        let probeCalls = 0;
        let reads = 0;
        let probe = null;
        const reconcile = () => {
            const reading = readWindow(win, {cornerProbe: probe});
            const verdict = verdictFromReading(reading);
            if (verdict.probeRequired)
                probe.probe(win, actor, reading.frameRect, reading.cornerProbeKey, {insets: reading.insets});
            return {reading, verdict};
        };

        try {
            probe = new CornerProbe({
                cachePath,
                loadCache: () => new Promise(resolve => {
                    settleLoad = () => resolve(new Set());
                }),
                onCacheLoaded: () => reconcile(),
                readCorners: async () => {
                    reads++;
                    return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
                },
            });
            const originalProbe = probe.probe.bind(probe);
            probe.probe = (...args) => {
                probeCalls++;
                return originalProbe(...args);
            };

            expect(probe.cacheLoading).toBeTrue();
            const loading = reconcile();
            expect(loading.reading.probeCacheLoading).toBeTrue();
            expect(loading.verdict.pending).toBeTrue();
            expect(loading.verdict.probeRequired).toBeFalse();
            expect(probeCalls).toBe(0);
            await flushAsync();
            expect(reads).toBe(0);

            settleLoad();
            await flushAsync();
            await flushAsync();
            expect(probe.cacheLoading).toBeFalse();
            expect(probeCalls).toBe(1);
            expect(reads).toBe(1);
            probe.destroy();
        } finally {
            GLib.unlink(cachePath);
        }
    });
});

describe('CornerProbe', () => {
    it('caches verdict per window size and across windows via persistent XDG kind cache', async () => {
        const cachePath = GLib.build_filenamev([GLib.get_tmp_dir(), `wn-probe-test-${GLib.get_monotonic_time()}.json`]);
        const win1 = {};
        const win2 = {};
        const actor = {};
        const rect = {x: 10, y: 20, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';
        const notified = [];
        let reads = 0;

        try {
            const load1 = cacheLoadWait();
            const probe1 = new CornerProbe({
                cachePath,
                readCorners: async () => {
                    reads++;
                    return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
                },
                onCornerKnown: w => notified.push(w),
                onCacheLoaded: load1.onCacheLoaded,
            });
            await load1.loaded;

            expect(probe1.clipSafe(win1, rect, kindKey)).toBeNull();
            probe1.probe(win1, actor, rect, kindKey);
            await flushAsync();

            expect(reads).toBe(1);
            expect(notified).toEqual([win1]);
            expect(probe1.clipSafe(win1, rect, kindKey)).toBeTrue();
            // A brand-new window of the same kind hits synchronously without probing first.
            expect(probe1.clipSafe(win2, rect, kindKey)).toBeTrue();
            probe1.destroy();

            // Reloading from the XDG cache file hits synchronously once the async load has
            // landed, so a fresh session decides on its first reconciled frame, not after a probe.
            const load2 = cacheLoadWait();
            const probe2 = new CornerProbe({
                cachePath,
                readCorners: async () => {
                    reads++;
                    return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
                },
                onCacheLoaded: load2.onCacheLoaded,
            });
            await load2.loaded;
            expect(probe2.clipSafe(win2, rect, kindKey)).toBeTrue();
            probe2.destroy();
        } finally {
            GLib.unlink(cachePath);
        }
    });

    it('waits for transitions-completed when actor is mid-map-animation', async () => {
        const win = {};
        const listeners = new Map();
        const actor = {
            opacity: 180,
            scale_x: 0.92,
            scale_y: 0.92,
            connect: (sig, cb) => {
                listeners.set(sig, cb);
                return 1;
            },
            disconnect: id => {
                if (id === 1)
                    listeners.delete('transitions-completed');
            },
        };
        const rect = {x: 0, y: 0, width: 280, height: 380};
        let reads = 0;

        const probe = new CornerProbe({
            cachePath: null,
            readCorners: async () => {
                reads++;
                return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
            },
            timeoutAdd: () => 99,
            timeoutRemove: () => {},
        });

        probe.probe(win, actor, rect);
        await flushAsync();
        expect(reads).toBe(0);
        expect(listeners.has('transitions-completed')).toBeTrue();

        actor.opacity = 255;
        actor.scale_x = 1;
        actor.scale_y = 1;
        listeners.get('transitions-completed')();
        await flushAsync();

        expect(reads).toBe(1);
        expect(probe.clipSafe(win, rect)).toBeTrue();
        probe.destroy();
    });

    it('reads without the signal when the transition ends before the connect', async () => {
        const win = {};
        const actor = {
            opacity: 180,
            scale_x: 0.92,
            scale_y: 0.92,
            // The transition completes in the same frame the probe subscribes, so the signal it is
            // waiting for has already fired - which is what the fallback used to cover.
            connect: () => {
                actor.opacity = 255;
                actor.scale_x = 1;
                actor.scale_y = 1;
                return 1;
            },
            disconnect: () => {},
        };
        const rect = {x: 0, y: 0, width: 280, height: 380};
        let reads = 0;
        let timers = 0;

        const probe = new CornerProbe({
            cachePath: null,
            readCorners: async () => {
                reads++;
                return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
            },
            timeoutAdd: () => {
                timers++;
                return 99;
            },
            timeoutRemove: () => {},
        });

        probe.probe(win, actor, rect);
        await flushAsync();

        expect(reads).toBe(1);
        expect(timers).toBe(0);
        expect(probe.clipSafe(win, rect)).toBeTrue();
        probe.destroy();
    });

    it('retries when first frame is blank and stops cleanly on forgetWindow', async () => {
        const win = {};
        const actor = {};
        const rect = {x: 0, y: 0, width: 640, height: 560};
        const timers = [];
        let attempt = 0;

        const probe = new CornerProbe({
            cachePath: null,
            readCorners: async () => {
                attempt++;
                if (attempt === 1)
                    return {corners: [0, 0, 0, 0], edges: [0, 0, 0, 0], interior: 0};
                return {corners: [0, 0, 0, 0], edges: [255, 255, 255, 255], interior: 255};
            },
            timeoutAdd: (_ms, cb) => {
                const id = timers.length + 1;
                timers.push({id, cb});
                return id;
            },
            timeoutRemove: () => {},
        });

        probe.probe(win, actor, rect);
        await flushAsync();
        expect(probe.clipSafe(win, rect)).toBeNull();
        expect(timers.length).toBe(1);

        timers[0].cb();
        await flushAsync();
        expect(probe.clipSafe(win, rect)).toBeFalse();

        probe.forgetWindow(win);
        expect(probe.clipSafe(win, rect)).toBeNull();
        probe.destroy();
    });

    it('starts over when the window changes size mid-read and drops the answer in flight', async () => {
        const win = {};
        const pending = [];
        let reads = 0;
        const small = {x: 0, y: 0, width: 280, height: 380};
        const large = {x: 0, y: 0, width: 300, height: 400};

        const probe = new CornerProbe({
            cachePath: null,
            readCorners: () => {
                reads++;
                return new Promise(resolve => pending.push(resolve));
            },
        });

        probe.probe(win, {}, small);
        await flushAsync();
        expect(reads).toBe(1);

        // A new size is a new question: the read for the old one is cancelled with its answer.
        probe.probe(win, {}, large);
        await flushAsync();
        expect(reads).toBe(2);

        pending[0]({corners: [0, 0, 0, 0], edges: [255, 255, 255, 255], interior: 255});
        await flushAsync();
        expect(probe.clipSafe(win, large)).toBeNull();

        pending[1]({corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255});
        await flushAsync();
        expect(probe.clipSafe(win, large)).toBeTrue();
        probe.destroy();
    });

    it('never samples a window our own clip is on', async () => {
        const win = {};
        const actor = {};
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';
        let reads = 0;

        const probe = new CornerProbe({
            cachePath: null,
            isDecorated: () => true,
            readCorners: async () => {
                reads++;
                return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
            },
        });

        probe.probe(win, actor, rect, kindKey);
        await flushAsync();

        expect(reads).toBe(0);
        expect(probe.clipSafe(win, rect, kindKey)).toBeNull();
        probe.destroy();
    });

    it('discards a sample that lands after our clip went on', async () => {
        const win = {};
        const actor = {};
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';
        const notified = [];
        let decorated = false;
        let reads = 0;

        const probe = new CornerProbe({
            cachePath: null,
            isDecorated: () => decorated,
            readCorners: async () => {
                reads++;
                return {corners: [0, 0, 0, 0], edges: [255, 255, 255, 255], interior: 255};
            },
            onCornerKnown: w => notified.push(w),
        });

        probe.probe(win, actor, rect, kindKey);
        // The pass drew between the request and its answer, so the sample reads the corners we cut.
        decorated = true;
        await flushAsync();

        expect(reads).toBe(1);
        expect(notified).toEqual([]);
        expect(probe.clipSafe(win, rect, kindKey)).toBeNull();
        expect(probe.clipSafe({}, rect, kindKey)).toBeNull();
        expect(probe.lastSampleText(win)).toContain('discarded=decorated');
        probe.destroy();
    });

    it('remembers the kinds measured safe to clip, and never that one is unsafe', async () => {
        const win = {};
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';

        const opaque = new CornerProbe({
            cachePath: null,
            readCorners: async () => ({corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255}),
        });
        opaque.probe(win, {}, rect, kindKey);
        await flushAsync();
        expect(opaque.clipSafe(win, rect, kindKey)).toBeTrue();
        expect(opaque.clipSafe({}, rect, kindKey)).toBeTrue();
        opaque.destroy();

        const unsafe = new CornerProbe({
            cachePath: null,
            readCorners: async () => ({corners: [0, 0, 0, 0], edges: [255, 255, 255, 255], interior: 255}),
        });
        unsafe.probe(win, {}, rect, kindKey);
        await flushAsync();
        expect(unsafe.clipSafe(win, rect, kindKey)).toBeFalse();
        // No clip entry is remembered, but the opaque mid-edges are: the kind reads back as
        // self-rounded, which is definitionally not clip-safe.
        expect(unsafe.clipSafe({}, rect, kindKey)).toBeFalse();
        expect(unsafe.edgeAlpha({}, rect, kindKey)).toBe('self-rounded');
        unsafe.destroy();
    });

    it('decides every window whose kind cannot be shared, and stores nothing for it', async () => {
        const cachePath = GLib.build_filenamev([GLib.get_tmp_dir(), `wn-probe-null-${GLib.get_monotonic_time()}.json`]);
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const notified = [];
        const first = {};
        const second = {};

        try {
            const load = cacheLoadWait();
            const probe = new CornerProbe({
                cachePath,
                readCorners: async () => ({corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255}),
                onCornerKnown: w => notified.push(w),
                onCacheLoaded: load.onCacheLoaded,
            });
            await load.loaded;

            // A `pid-*` identity has no kind to share across windows, so each window is its own case.
            probe.probe(first, {}, rect, null);
            await flushAsync();
            probe.probe(second, {}, rect, null);
            await flushAsync();

            expect(notified).toEqual([first, second]);
            expect(probe.clipSafe(second, rect, null)).toBeTrue();
            probe.destroy();

            // Nothing was stored, so the file may never have been written at all.
            if (GLib.file_test(cachePath, GLib.FileTest.EXISTS)) {
                const [, bytes] = GLib.file_get_contents(cachePath);
                expect(Object.keys(JSON.parse(new TextDecoder().decode(bytes)))).toEqual([]);
            }
        } finally {
            GLib.unlink(cachePath);
        }
    });

    it('notifies every window of a kind, not only the probe that filled its entry', async () => {
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';
        const notified = [];
        const pending = [];
        const probe = new CornerProbe({
            cachePath: null,
            readCorners: () => new Promise(resolve => pending.push(() =>
                resolve({corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255}))),
            onCornerKnown: w => notified.push(w),
        });
        const first = {};
        const second = {};

        probe.probe(first, {}, rect, kindKey);
        probe.probe(second, {}, rect, kindKey);
        await flushAsync();
        expect(pending.length).toBe(2);

        // The first answer fills the kind entry and decides its own window...
        pending[0]();
        await flushAsync();
        expect(notified).toEqual([first]);

        // ...and the second window, reading that entry as already filled, still has to be decided:
        // its own pass ran before either read finished, so nothing else would come back for it.
        pending[1]();
        await flushAsync();
        expect(notified).toEqual([first, second]);
        expect(probe.clipSafe(second, rect, kindKey)).toBeTrue();
        probe.destroy();
    });

    it('reconciles the window on a self-rounded answer too, and remembers the edge kind', async () => {
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';
        const notified = [];
        const probe = new CornerProbe({
            cachePath: null,
            readCorners: async () => ({corners: [0, 0, 0, 0], edges: [255, 255, 255, 255], interior: 255}),
            onCornerKnown: w => notified.push(w),
        });
        const win = {};

        probe.probe(win, {}, rect, kindKey);
        await flushAsync();

        expect(probe.clipSafe(win, rect, kindKey)).toBeFalse();
        // The window was drawn under "unknown", so its answer - either answer - has to reach it.
        expect(notified).toEqual([win]);
        // An unprobed window of the kind reads not clip-safe from the remembered edge kind.
        expect(probe.clipSafe({}, rect, kindKey)).toBeFalse();
        expect(probe.edgeAlpha({}, rect, kindKey)).toBe('self-rounded');
        probe.destroy();
    });

    it('publishes the measured edge classification beside the clip verdict', async () => {
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=true,has_ssd=false,size=280x380';
        const probeFor = sample => new CornerProbe({
            cachePath: null,
            readCorners: async () => sample,
        });

        const opaque = probeFor({corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255});
        const opaqueWin = {};
        opaque.probe(opaqueWin, {}, rect, kindKey);
        await flushAsync();
        expect(opaque.edgeAlpha(opaqueWin, rect, kindKey)).toBe('opaque');
        expect(opaque.edgeAlpha({}, rect, kindKey)).toBe('opaque');
        opaque.destroy();

        const inset = probeFor({corners: [255, 255, 255, 255], edges: [0, 255, 255, 255], interior: 255});
        const insetWin = {};
        inset.probe(insetWin, {}, rect, kindKey);
        await flushAsync();
        expect(inset.edgeAlpha(insetWin, rect, kindKey)).toBe('transparent');
        expect(inset.clipSafe(insetWin, rect, kindKey)).toBeTrue();
        // A transparent edge is never remembered for the kind, however safe its corners are.
        expect(inset.edgeAlpha({}, rect, kindKey)).toBe('unknown');
        expect(inset.clipSafe({}, rect, kindKey)).toBeNull();
        inset.destroy();

        const rounded = probeFor({corners: [0, 0, 0, 0], edges: [255, 255, 255, 255], interior: 255});
        const roundedWin = {};
        rounded.probe(roundedWin, {}, rect, kindKey);
        await flushAsync();
        expect(rounded.edgeAlpha(roundedWin, rect, kindKey)).toBe('self-rounded');
        expect(rounded.clipSafe(roundedWin, rect, kindKey)).toBeFalse();
        // An opaque mid-edge is remembered for the kind even though its corners are not
        // clip-safe, so the next window of the kind reads its edge without re-probing.
        expect(rounded.edgeAlpha({}, rect, kindKey)).toBe('self-rounded');
        expect(rounded.clipSafe({}, rect, kindKey)).toBeFalse();
        rounded.destroy();
    });

    it('drops a legacy bare cache entry instead of synthesizing an opaque edge from it', async () => {
        const cachePath = GLib.build_filenamev([GLib.get_tmp_dir(), `wn-probe-legacy-${GLib.get_monotonic_time()}.json`]);
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';
        let reads = 0;

        try {
            GLib.file_set_contents(cachePath, JSON.stringify([kindKey]));
            const load = cacheLoadWait();
            const probe = new CornerProbe({
                cachePath,
                readCorners: async () => {
                    reads++;
                    return {corners: [255, 255, 255, 255], edges: [0, 255, 255, 255], interior: 255};
                },
                onCacheLoaded: load.onCacheLoaded,
            });
            const win = {};
            // While the load is in flight the kind answers unknown, exactly as unprobed.
            expect(probe.edgeAlpha(win, rect, kindKey)).toBe('unknown');
            expect(probe.clipSafe(win, rect, kindKey)).toBeNull();
            await load.loaded;
            expect(probe.edgeAlpha(win, rect, kindKey)).toBe('unknown');
            expect(probe.clipSafe(win, rect, kindKey)).toBeNull();
            probe.probe(win, {}, rect, kindKey);
            await flushAsync();
            // The legacy texture-corner verdict must not suppress the edge probe...
            expect(reads).toBe(1);
            // ...and the measured transparent edge replaces it wholesale.
            expect(probe.edgeAlpha(win, rect, kindKey)).toBe('transparent');
            probe.destroy();
        } finally {
            GLib.unlink(cachePath);
        }
    });

    it('honours a versioned clip entry from the persisted cache', async () => {
        const cachePath = GLib.build_filenamev([GLib.get_tmp_dir(), `wn-probe-v2-${GLib.get_monotonic_time()}.json`]);
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';

        try {
            GLib.file_set_contents(cachePath, JSON.stringify([`clip:${kindKey}`]));
            const load = cacheLoadWait();
            const probe = new CornerProbe({
                cachePath,
                readCorners: async () => null,
                onCacheLoaded: load.onCacheLoaded,
            });
            await load.loaded;
            expect(probe.clipSafe({}, rect, kindKey)).toBeTrue();
            expect(probe.edgeAlpha({}, rect, kindKey)).toBe('unknown');
            probe.destroy();
        } finally {
            GLib.unlink(cachePath);
        }
    });

    it('leaves a clip-cached unknown edge pending without sampling', async () => {
        const cachePath = GLib.build_filenamev([GLib.get_tmp_dir(), `wn-probe-legacy-${GLib.get_monotonic_time()}.json`]);
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';
        let reads = 0;

        try {
            GLib.file_set_contents(cachePath, JSON.stringify([`clip:${kindKey}`]));
            const load = cacheLoadWait();
            const probe = new CornerProbe({
                cachePath,
                readCorners: async () => {
                    reads++;
                    return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
                },
                onCacheLoaded: load.onCacheLoaded,
            });
            await load.loaded;
            const win = {};
            const verdict = verdictFromReading({
                hasValidGeometry: true,
                windowType: WindowType.NORMAL,
                frameWidth: rect.width, frameHeight: rect.height,
                hasSsd: false,
                bufferAlpha: true,
                nativeLikeCorners: false,
                allowsResize: false,
                clipSafe: probe.clipSafe(win, rect, kindKey),
                edgeAlpha: probe.edgeAlpha(win, rect, kindKey),
                insets: null, bufferWidth: rect.width, bufferHeight: rect.height,
            });
            expect(verdict.pending).toBeTrue();
            expect(verdict.probeRequired).toBeTrue();
            probe.probe(win, {}, rect, kindKey);
            await flushAsync();
            expect(reads).toBe(0);
            probe.destroy();
        } finally {
            GLib.unlink(cachePath);
        }
    });

    it('starts no probe while the cache load is in flight, and notifies once it settles', async () => {
        const cachePath = GLib.build_filenamev([GLib.get_tmp_dir(), `wn-probe-defer-${GLib.get_monotonic_time()}.json`]);
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';
        let settleLoad;
        let loads = 0;
        let reads = 0;

        try {
            const probe = new CornerProbe({
                cachePath,
                loadCache: () => new Promise(resolve => {
                    settleLoad = () => resolve(new Set());
                }),
                onCacheLoaded: () => {
                    loads++;
                },
                readCorners: async () => {
                    reads++;
                    return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
                },
            });
            const win = {};

            probe.probe(win, {}, rect, kindKey);
            await flushAsync();
            expect(reads).toBe(0);
            expect(loads).toBe(0);
            expect(probe.clipSafe(win, rect, kindKey)).toBeNull();
            expect(probe.edgeAlpha(win, rect, kindKey)).toBe('unknown');

            // An empty load still settles the probe: the manager reconciles on this callback,
            // and only then may probing start.
            settleLoad();
            await flushAsync();
            expect(loads).toBe(1);
            expect(reads).toBe(0);

            probe.probe(win, {}, rect, kindKey);
            await flushAsync();
            expect(reads).toBe(1);
            expect(probe.clipSafe(win, rect, kindKey)).toBeTrue();
            probe.destroy();
        } finally {
            GLib.unlink(cachePath);
        }
    });

    it('ignores a cache load that lands after destroy', async () => {
        const cachePath = GLib.build_filenamev([GLib.get_tmp_dir(), `wn-probe-destroy-${GLib.get_monotonic_time()}.json`]);
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';
        let settleLoad;
        let loads = 0;

        try {
            const probe = new CornerProbe({
                cachePath,
                loadCache: () => new Promise(resolve => {
                    settleLoad = () => resolve(new Set([`clip:${kindKey}`]));
                }),
                onCacheLoaded: () => {
                    loads++;
                },
                readCorners: async () => null,
            });
            probe.destroy();
            settleLoad();
            await flushAsync();
            await flushAsync();

            expect(loads).toBe(0);
            expect(probe.clipSafe({}, rect, kindKey)).toBeNull();
            expect(probe.edgeAlpha({}, rect, kindKey)).toBe('unknown');
        } finally {
            GLib.unlink(cachePath);
        }
    });

    it('settles and notifies when the cache loader rejects, so probing is never stuck', async () => {
        const cachePath = GLib.build_filenamev([GLib.get_tmp_dir(), `wn-probe-reject-${GLib.get_monotonic_time()}.json`]);
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';
        let loads = 0;
        let reads = 0;

        try {
            const load = cacheLoadWait();
            const probe = new CornerProbe({
                cachePath,
                loadCache: () => Promise.reject(new Error('unreadable')),
                onCacheLoaded: () => {
                    loads++;
                    load.onCacheLoaded();
                },
                readCorners: async () => {
                    reads++;
                    return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
                },
            });
            await load.loaded;
            expect(loads).toBe(1);

            const win = {};
            probe.probe(win, {}, rect, kindKey);
            await flushAsync();
            expect(reads).toBe(1);
            expect(probe.clipSafe(win, rect, kindKey)).toBeTrue();
            probe.destroy();
        } finally {
            GLib.unlink(cachePath);
        }
    });

    it('settles even when the cache-loaded callback throws, so probing is not stuck', async () => {
        const cachePath = GLib.build_filenamev([GLib.get_tmp_dir(), `wn-probe-callback-${GLib.get_monotonic_time()}.json`]);
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';
        let reads = 0;
        try {
            const probe = new CornerProbe({
                cachePath,
                loadCache: () => Promise.resolve(new Set()),
                onCacheLoaded: () => {
                    throw new Error('callback failed');
                },
                readCorners: async () => {
                    reads++;
                    return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
                },
            });
            await flushAsync();
            const win = {};
            probe.probe(win, {}, rect, kindKey);
            await flushAsync();
            expect(reads).toBe(1);
            expect(probe.clipSafe(win, rect, kindKey)).toBeTrue();
            probe.destroy();
        } finally {
            GLib.unlink(cachePath);
        }
    });

    it('never starts a cache load without a cache path', async () => {
        const rect = {x: 0, y: 0, width: 280, height: 380};
        let loads = 0;
        let reads = 0;
        const probe = new CornerProbe({
            cachePath: null,
            onCacheLoaded: () => {
                loads++;
            },
            readCorners: async () => {
                reads++;
                return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
            },
        });
        const win = {};
        probe.probe(win, {}, rect);
        await flushAsync();
        expect(loads).toBe(0);
        expect(reads).toBe(1);
        expect(probe.clipSafe(win, rect)).toBeTrue();
        probe.destroy();
    });

    it('publishes transparent terminally once an all-zero sample outlives the retries', async () => {
        const win = {};
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380';
        const timers = [];
        const notified = [];
        let reads = 0;
        const zero = {corners: [0, 0, 0, 0], edges: [0, 0, 0, 0], edgesDeep: [0, 0, 0, 0], interior: 0};

        const probe = new CornerProbe({
            cachePath: null,
            readCorners: async () => {
                reads++;
                return zero;
            },
            onCornerKnown: w => notified.push(w),
            timeoutAdd: (_ms, cb) => {
                timers.push(cb);
                return timers.length;
            },
            timeoutRemove: () => {},
        });

        probe.probe(win, {}, rect, kindKey);
        await flushAsync();
        // First frame unpainted: still unknown, retry armed, nothing published.
        expect(probe.edgeAlpha(win, rect, kindKey)).toBe('unknown');
        expect(probe.clipSafe(win, rect, kindKey)).toBeNull();
        expect(notified).toEqual([]);

        for (let i = 0; i < 3; i++) {
            timers[i]();
            await flushAsync();
            expect(probe.edgeAlpha(win, rect, kindKey)).toBe('unknown');
        }
        timers[3]();
        await flushAsync();

        expect(reads).toBe(5);
        expect(probe.edgeAlpha(win, rect, kindKey)).toBe('transparent');
        expect(probe.clipSafe(win, rect, kindKey)).toBeFalse();
        expect(notified).toEqual([win]);
        // Terminal for this window and size: a later reconcile must not sample again.
        probe.probe(win, {}, rect, kindKey);
        await flushAsync();
        expect(reads).toBe(5);
        // Transparent is never remembered for the kind.
        expect(probe.edgeAlpha({}, rect, kindKey)).toBe('unknown');
        probe.destroy();
    });

    it('does not sample at all when the insets are unknown', async () => {
        const rect = {x: 0, y: 0, width: 280, height: 380};
        let reads = 0;
        const probe = new CornerProbe({
            cachePath: null,
            readCorners: async () => {
                reads++;
                return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
            },
        });
        const win = {};
        probe.probe(win, {}, rect, null, {insets: null});
        await flushAsync();
        expect(reads).toBe(0);
        expect(probe.edgeAlpha(win, rect)).toBe('unknown');
        expect(probe.clipSafe(win, rect)).toBeNull();
        probe.destroy();
    });

    it('discards a sample whose frame size went stale during the read', async () => {
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const kindKey = 'wechat:client_type=wayland,window_type=0,has_parent=false,' +
            'allows_resize=true,attached_dialog=false,has_ring=false,has_ssd=false';
        const insets = {left: 0, top: 0, right: 0, bottom: 0};
        const probe = new CornerProbe({
            cachePath: null,
            getGeometry: () => ({width: 300, height: 400, insets}),
            readCorners: async () => ({corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255}),
        });
        const win = {};
        probe.probe(win, {}, rect, kindKey, {insets});
        await flushAsync();
        expect(probe.edgeAlpha(win, rect, kindKey)).toBe('unknown');
        expect(probe.clipSafe(win, rect, kindKey)).toBeNull();
        expect(probe.edgeAlpha({}, rect, kindKey)).toBe('unknown');
        probe.destroy();
    });

    it('discards a sample whose insets went stale during the read, size unchanged', async () => {
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const flat = {left: 0, top: 0, right: 0, bottom: 0};
        const ringed = {left: 26, top: 23, right: 26, bottom: 29};
        const probe = new CornerProbe({
            cachePath: null,
            getGeometry: () => ({width: 280, height: 380, insets: ringed}),
            readCorners: async () => ({corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255}),
        });
        const win = {};
        probe.probe(win, {}, rect, null, {insets: flat});
        await flushAsync();
        expect(probe.edgeAlpha(win, rect)).toBe('unknown');
        expect(probe.clipSafe(win, rect)).toBeNull();
        probe.destroy();
    });

    it('resamples when the insets change under a cached answer at the same size', async () => {
        const rect = {x: 0, y: 0, width: 280, height: 380};
        const flat = {left: 0, top: 0, right: 0, bottom: 0};
        const ringed = {left: 26, top: 23, right: 26, bottom: 29};
        let reads = 0;
        const probe = new CornerProbe({
            cachePath: null,
            readCorners: async () => {
                reads++;
                return {corners: [255, 255, 255, 255], edges: [255, 255, 255, 255], interior: 255};
            },
        });
        const win = {};
        probe.probe(win, {}, rect, null, {insets: flat});
        await flushAsync();
        expect(reads).toBe(1);
        probe.probe(win, {}, rect, null, {insets: flat});
        await flushAsync();
        expect(reads).toBe(1);
        probe.probe(win, {}, rect, null, {insets: ringed});
        await flushAsync();
        expect(reads).toBe(2);
        expect(probe.edgeAlpha(win, rect)).toBe('opaque');
        probe.destroy();
    });
});

describe('detector with a clip-safe reading', () => {
    it('decorates fixed-size and alpha dialog windows when corner probe proves corners opaque', () => {
        const wechatOpaque = inferDecorationBaseline({
            isX11: false,
            sideW: 0,
            sideH: 0,
            bufferAlpha: true,
            allowsResize: false,
            clipSafe: true,
            edgeAlpha: 'opaque',
        });
        expect(wechatOpaque.corners).toBeTrue();
        expect(wechatOpaque.shadow).toBeTrue();

        const wechatSelfRounded = inferDecorationBaseline({
            isX11: false,
            sideW: 0,
            sideH: 0,
            bufferAlpha: true,
            allowsResize: false,
            clipSafe: false,
        });
        expect(wechatSelfRounded.corners).toBeFalse();
        expect(wechatSelfRounded.shadow).toBeFalse();
        expect(wechatSelfRounded.reason).toContain('pending-probe');

        const opaqueDialog = evaluateWindowActions({
            bufferWidth: 400, bufferHeight: 300,
            frameWidth: 400, frameHeight: 300,
            windowType: WindowType.DIALOG,
            bufferAlpha: true,
            clipSafe: true,
            edgeAlpha: 'opaque',
            wmClass: 'wechat',
        });
        expect(opaqueDialog.drawClip).toBeTrue();
        expect(opaqueDialog.drawShadow).toBeTrue();
    });
});
