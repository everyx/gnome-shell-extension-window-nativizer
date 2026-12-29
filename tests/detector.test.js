/**
 * detector unit tests: decoration decisions (jasmine-gjs).
 * Run: pnpm test
 */

import {WindowType} from '../src/lib/mutterRules.generated.js';
import {ADWAITA_STYLE} from '../src/lib/adwaitaStyle.generated.js';
import {
    VISUAL_MIN_DECORABLE_SIZE,
    computeInsets, isFractionalScale, shouldClipWindow,
    isDecoratableWindowType, isDecoratableKind, checkDecorationEligibility, inferDecorationBaseline,
    cornerEvidenceVerdict, evaluateWindowActions,
    declaredSides, declaresOwnShadow,
} from '../src/lib/detector.js';
import {isWindowMaximized, isWindowTiled} from '../src/platform/window.js';
import {
    buildRuleKey,
} from '../src/lib/rules.js';



/** Per-side margins from a buffer/frame rectangle pair (matches runtime math). */
function marginsFromRects(bufferWidth, bufferHeight, frameWidth, frameHeight) {
    const {w, h} = computeInsets(bufferWidth, bufferHeight, frameWidth, frameHeight);
    return {sideW: w / 2, sideH: h / 2};
}

describe('computeInsets', () => {
    it('buffer == frame -> zero insets', () => {
        const {w, h} = computeInsets(400, 300, 400, 300);
        expect(w).toBe(0);
        expect(h).toBe(0);
    });

    it('buffer > frame -> positive insets', () => {
        const {w, h} = computeInsets(400, 300, 360, 260);
        expect(w).toBe(40);
        expect(h).toBe(40);
    });

    it('frame > buffer -> clamps to zero rather than going negative', () => {
        const {w, h} = computeInsets(400, 300, 440, 340);
        expect(w).toBe(0);
        expect(h).toBe(0);
    });
});

describe('isDecoratableWindowType', () => {
    const KNOWN_DECORATABLE = Object.freeze([
        WindowType.NORMAL,
        WindowType.DIALOG,
        WindowType.MODAL_DIALOG,
        WindowType.UTILITY,
    ]);

    const KNOWN_NON_DECORATABLE = Object.freeze([
        WindowType.DESKTOP,
        WindowType.DOCK,
        WindowType.TOOLBAR,
        WindowType.MENU,
        WindowType.SPLASHSCREEN,
        WindowType.DROPDOWN_MENU,
        WindowType.POPUP_MENU,
        WindowType.TOOLTIP,
        WindowType.NOTIFICATION,
        WindowType.COMBO,
        WindowType.DND,
        WindowType.OVERRIDE_OTHER,
    ]);

    it('partitions the entire WindowType enum with every member explicitly classified (canary test)', () => {
        const classifiedSet = new Set([...KNOWN_DECORATABLE, ...KNOWN_NON_DECORATABLE]);
        const upstreamValues = new Set(Object.values(WindowType));

        // The enum comes from the vendored generator output, so a member upstream adds fails
        // here until it is classified on purpose - and the test stays offline.
        expect(classifiedSet).toEqual(upstreamValues);
    });

    it('returns true for all decoratable window types', () => {
        for (const type of KNOWN_DECORATABLE)
            expect(isDecoratableWindowType(type)).toBeTrue();
    });

    it('returns false for transient menus, popups, tooltips, and auxiliary surfaces', () => {
        for (const type of KNOWN_NON_DECORATABLE)
            expect(isDecoratableWindowType(type)).toBeFalse();
    });

    it('defaults to WindowType.NORMAL when called without arguments', () => {
        expect(isDecoratableWindowType()).toBeTrue();
    });
});

describe('isDecoratableKind', () => {
    it('identifies decoratable normal windows and dialogs', () => {
        expect(isDecoratableKind({window_type: WindowType.NORMAL})).toBeTrue();
        expect(isDecoratableKind({window_type: WindowType.DIALOG})).toBeTrue();
        expect(isDecoratableKind({window_type: WindowType.MODAL_DIALOG})).toBeTrue();
    });

    it('identifies non-decoratable window types or null properties', () => {
        expect(isDecoratableKind(null)).toBeFalse();
        expect(isDecoratableKind(undefined)).toBeFalse();
        expect(isDecoratableKind({window_type: WindowType.DROPDOWN_MENU})).toBeFalse();
        expect(isDecoratableKind({window_type: WindowType.POPUP_MENU})).toBeFalse();
    });
});

describe('checkDecorationEligibility', () => {
    // The structural gates and the geometric floor are the facts a user rule must never be
    // able to override; the visual floor below is a reading, and carries the rule exit.
    const base = {
        windowType: WindowType.NORMAL,
        isMaximized: false,
        isFullscreen: false,
    };

    it('plain normal window -> eligible', () => {
        expect(checkDecorationEligibility(base)).toEqual({eligible: true, reason: ''});
    });

    it('every decoratable window type is eligible', () => {
        for (const windowType of [
            WindowType.NORMAL, WindowType.DIALOG,
            WindowType.MODAL_DIALOG, WindowType.UTILITY,
        ])
            expect(checkDecorationEligibility({...base, windowType}).eligible).toBeTrue();
    });

    it('maximized / fullscreen -> ineligible', () => {
        expect(checkDecorationEligibility({...base, isMaximized: true}))
            .toEqual({eligible: false, reason: 'maximized/fullscreen'});
        expect(checkDecorationEligibility({...base, isFullscreen: true}))
            .toEqual({eligible: false, reason: 'maximized/fullscreen'});
    });

    it('degenerate helper surfaces (e.g. wl-clipboard 1x1) -> ineligible', () => {
        const r = checkDecorationEligibility({...base, frameWidth: 1, frameHeight: 1});
        expect(r.eligible).toBeFalse();
        expect(r.reason).toBe('too-small(1x1)');
    });

    it('the visual floor reads the latched initial size: 38 is rejected, 39 is not', () => {
        // The two sizes are separate sources: the window was first decided at 38 and is 38
        // now, so both floors read 38 here. VISUAL_MIN_DECORABLE_SIZE is 38.
        expect(VISUAL_MIN_DECORABLE_SIZE).toBe(38);
        expect(checkDecorationEligibility({
            ...base, frameWidth: 38, frameHeight: 38,
            initialFrameWidth: 38, initialFrameHeight: 38,
        })).toEqual({eligible: false, reason: 'too-small-for-corners(38x38)', reversible: true});
        expect(checkDecorationEligibility({
            ...base, frameWidth: 39, frameHeight: 39,
            initialFrameWidth: 39, initialFrameHeight: 39,
        })).toEqual({eligible: true, reason: ''});
    });

    it('an unlatched initial size is not a size: the visual floor abstains', () => {
        // Null is "not read yet" and 0 is degenerate; neither is judged, so both passes are
        // eligible on the geometric floor alone and the caller keeps the latch open.
        expect(checkDecorationEligibility({...base, frameWidth: 38, frameHeight: 38}).eligible).toBeTrue();
        expect(checkDecorationEligibility({
            ...base, frameWidth: 38, frameHeight: 38,
            initialFrameWidth: 0, initialFrameHeight: 0,
        }).eligible).toBeTrue();
        expect(checkDecorationEligibility({
            ...base, frameWidth: 800, frameHeight: 600,
            initialFrameWidth: Number.NaN, initialFrameHeight: Number.NaN,
        }).eligible).toBeTrue();
    });

    it('the geometric floor is a capability reading the current size, not the initial one', () => {
        // The initial size is comfortable, but the frame is 29 right now: no rounded rect fits
        // at that size, and no rule reaches a capability.
        const r = checkDecorationEligibility({
            ...base, frameWidth: 29, frameHeight: 29,
            initialFrameWidth: 800, initialFrameHeight: 600,
        });
        expect(r).toEqual({eligible: false, reason: 'too-small(29x29)'});
    });

    it('the visual floor is derived from the style, not written down', () => {
        const reach = Math.max(...ADWAITA_STYLE.window.shadows.map(({blur, spread}) => blur + spread));
        expect(VISUAL_MIN_DECORABLE_SIZE)
            .toBe(Math.max(2.5 * ADWAITA_STYLE.window.radius, 2 * reach));
    });

    it('non-normal window type -> ineligible and names the offending type', () => {
        const r = checkDecorationEligibility({...base, windowType: WindowType.DOCK});
        expect(r.eligible).toBeFalse();
        expect(r.reason).toBe(`window-type=${WindowType.DOCK}`);
    });

    it('uses sane defaults when called without arguments', () => {
        expect(checkDecorationEligibility()).toEqual({eligible: true, reason: ''});
    });
});

describe('inferDecorationBaseline', () => {
    // Geometric inference: who already paints a shadow, answered per axis.
    const normal = {...marginsFromRects(400, 300, 400, 300), edgeAlpha: 'opaque'};

    it('non-CSD normal window -> both axes on', () => {
        const r = inferDecorationBaseline(normal);
        expect(r.shadow).toBeTrue();
        expect(r.corners).toBeTrue();
        expect(r.reason).toContain('no-csd');
    });

    it('a dialog declaring no extents but carrying alpha is left unverified', () => {
        // WPS's PDF export dialog: 968x443, depth 32, WM_NORMAL_HINTS with min == max on the height
        // only, so Mutter still answers resizable. It paints its own corners inside the buffer.
        const r = inferDecorationBaseline({
            isX11: true,
            windowType: WindowType.MODAL_DIALOG,
            bufferAlpha: true,
            ...marginsFromRects(968, 443, 968, 443),
        });
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeFalse();
        expect(r.reason).toContain('pending-probe');
    });

    it('the same dialog with an opaque buffer keeps its decoration', () => {
        // The counterexample the reading has to survive: no extents, no frame, nothing painted with
        // transparency - a plain square body, which is exactly what our corners are for.
        const r = inferDecorationBaseline({
            isX11: true,
            windowType: WindowType.MODAL_DIALOG,
            bufferAlpha: false,
            ...marginsFromRects(968, 443, 968, 443),
        });
        expect(r.corners).toBeTrue();
        // Its shadow is Mutter's: an opaque bare X11 window is the one case we leave alone.
        expect(r.shadow).toBeFalse();
    });

    it('a utility window is one of the kinds a client paints for itself', () => {
        // Navicat's palette: X11, UTILITY, no extents, alpha, and its own rounded frame - the same
        // shape as the WPS dialog, which the dialog types alone would not reach.
        const r = inferDecorationBaseline({
            isX11: true,
            windowType: WindowType.UTILITY,
            bufferAlpha: true,
            ...marginsFromRects(424, 428, 424, 428),
        });
        expect(r.corners).toBeFalse();
        expect(r.reason).toContain('pending-probe');
    });

    it('the reading needs the dialog type, no declared extents and an alpha buffer', () => {
        // Alpha says the shadow is ours, which is what keeps a bare X11 window's corners on.
        const flat = {...marginsFromRects(968, 443, 968, 443), bufferAlpha: true, edgeAlpha: 'opaque'};
        const dialog = {...flat, windowType: WindowType.MODAL_DIALOG};

        expect(inferDecorationBaseline({isX11: true, ...dialog}).reason).toContain('pending-probe');
        // A normal window keeps its decoration: this says nothing about X11 windows as a class.
        expect(inferDecorationBaseline({isX11: true, ...flat, windowType: WindowType.NORMAL}).corners)
            .toBeTrue();
        // Declared extents mean the client asked for a ring, which the takeover handles.
        expect(inferDecorationBaseline({
            isX11: true, windowType: WindowType.MODAL_DIALOG,
            ...marginsFromRects(968, 443, 960, 435), bufferAlpha: true, edgeAlpha: 'opaque',
        }).corners).toBeTrue();
        // The protocol does not matter: what the client paints is not a protocol feature.
        expect(inferDecorationBaseline({isX11: false, ...dialog}).reason).toContain('pending-probe');
    });

    it('WeChat article / browser window (XWayland, CEF, extents 4,4,4,4) -> its ring is the client\'s, so the shadow is not ours', () => {
        // Captured real-world data: buf=[1156, 852], frame=[1148, 844], 4px per edge
        const r = inferDecorationBaseline({
            isX11: true, edgeAlpha: 'opaque',
            ...marginsFromRects(1156, 852, 1148, 844),
        });
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('has-csd(4.0x4.0)');
    });

    it('Wayland window declaring a 4px ring (Chromium/CEF) -> read the same way as on XWayland', () => {
        const r = inferDecorationBaseline({
            isX11: false, edgeAlpha: 'opaque',
            ...marginsFromRects(1156, 852, 1148, 844),
        });
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('has-csd(4.0x4.0)');
    });

    it('XWayland windows without frame extents (WPS Office, Dida) -> Mutter C core manages native shadow, clips corners', () => {
        const r = inferDecorationBaseline({isX11: true, bufferAlpha: false, ...marginsFromRects(800, 600, 800, 600)});
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('x11-mutter-native-shadow');
    });

    it('bare XWayland with an RGBA buffer -> Mutter abstains, so the shadow is ours', () => {
        const r = inferDecorationBaseline({isX11: true, bufferAlpha: true, edgeAlpha: 'opaque', ...marginsFromRects(800, 600, 800, 600)});
        expect(r.shadow).toBeTrue();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('x11-rgba-shadow-ours');
    });

    it('bare XWayland with an unreadable buffer -> abstain from both axes, never stacking or cutting', () => {
        const r = inferDecorationBaseline({isX11: true, bufferAlpha: null, edgeAlpha: 'opaque', ...marginsFromRects(800, 600, 800, 600)});
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeFalse();
        expect(r.reason).toBe('x11-shadow-unknown');
    });

    it('server-side decorations (SSD, traditional XWayland app with system titlebar) -> retains native shadow, clips corners', () => {
        const r = inferDecorationBaseline({hasSsd: true, ...marginsFromRects(800, 600, 800, 600)});
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('has-ssd-frame');
    });

    it('corners that already look like ours -> left alone, while the shadow follows its margins', () => {
        const bare = inferDecorationBaseline({nativeLikeCorners: true, ...marginsFromRects(800, 600, 800, 600)});
        expect(bare.corners).toBeFalse();
        expect(bare.shadow).toBeTrue(); // no margin declared: no shadow of its own to respect
        expect(bare.reason).toContain('native-like-corners');
        expect(bare.reason).toContain('no-csd'); // the shadow axis keeps the reason it decided by

        const declared = inferDecorationBaseline({nativeLikeCorners: true, ...marginsFromRects(850, 650, 800, 600)});
        expect(declared.corners).toBeFalse();
        expect(declared.shadow).toBeFalse(); // its own declared CSD shadow
    });

    it('fixed-size outranks native-like corners, so the shadow stands down with them', () => {
        // Both readings are true of a libadwaita dialog that cannot be resized. A client that rounds
        // its own corners is the one most likely to have painted its own shadow under them, so the
        // fixed-size answer has to win on the shadow axis as well as the corner axis.
        const both = inferDecorationBaseline({
            nativeLikeCorners: true, allowsResize: false,
            ...marginsFromRects(800, 600, 800, 600),
        });
        expect(both.corners).toBeFalse();
        expect(both.shadow).toBeFalse();
        expect(both.reason).toContain('pending-probe');

        // A resizable native-like window keeps the reading that lets the shadow follow its margins.
        const resizable = inferDecorationBaseline({
            nativeLikeCorners: true, allowsResize: true,
            ...marginsFromRects(800, 600, 800, 600),
        });
        expect(resizable.corners).toBeFalse();
        expect(resizable.shadow).toBeTrue();
        expect(resizable.reason).not.toContain('pending-probe');
    });

    it('a window that cannot be resized stands both axes down, and a rule reverses it', () => {
        // An application that fixes its own size usually draws its own frame inside the buffer, so
        // our arc would be a second arc and our square shadow would show at a rounded corner.
        const fixed = inferDecorationBaseline({allowsResize: false, ...marginsFromRects(800, 600, 800, 600)});
        expect(fixed.corners).toBeFalse();
        expect(fixed.shadow).toBeFalse();
        expect(fixed.reason).toContain('pending-probe');

        // Without alpha only the correlation stood it down, and that is not worth a decoration.
        const opaqueFixed = inferDecorationBaseline({
            allowsResize: false, bufferAlpha: false, ...marginsFromRects(800, 600, 800, 600),
        });
        expect(opaqueFixed.corners).toBeTrue();
        expect(opaqueFixed.shadow).toBeTrue();
        expect(opaqueFixed.reason).not.toContain('pending-probe');

        // Resizable is the default reading, and it still rounds.
        const resizable = inferDecorationBaseline({allowsResize: true, edgeAlpha: 'opaque', ...marginsFromRects(800, 600, 800, 600)});
        expect(resizable.corners).toBeTrue();
        expect(resizable.shadow).toBeTrue();
    });

    it('XWayland with a small declared margin -> the client owns that shadow, baseline still rounds', () => {
        const r = inferDecorationBaseline({isX11: true, edgeAlpha: 'opaque', ...marginsFromRects(808, 604, 800, 600)});
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('has-csd(4.0x2.0)');
    });

    it('genuine self-drawn CSD shadow (single side 20px) -> keeps its shadow, still rounds', () => {
        // Margins: 20px left/right (bufferWidth=440, frameWidth=400), 20px top/bottom
        const r = inferDecorationBaseline({edgeAlpha: 'opaque', ...marginsFromRects(440, 340, 400, 300)});
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('has-csd(20.0x20.0)');
    });

    it('a margin on one axis only is still a declaration (Mutter asks whether extents exist, not both axes)', () => {
        const r = inferDecorationBaseline({edgeAlpha: 'opaque', ...marginsFromRects(440, 300, 400, 300)});
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('has-csd(20.0x0.0)');
    });

    it('a GTK4 client declaring a 4px ring with an opaque edge still gets its corners taken over', () => {
        const r = inferDecorationBaseline({
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'opaque',
            ...marginsFromRects(1156, 852, 1148, 844),
        });
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('has-csd(4.0x4.0)');
    });

    it('a GTK4 client declaring a 25px ring with a transparent edge is left alone on both axes', () => {
        const r = inferDecorationBaseline({
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'transparent',
            ...marginsFromRects(850, 650, 800, 600),
        });
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeFalse();
        expect(r.reason).toBe('transparent-edge(25.0x25.0); shadow: has-csd(25.0x25.0)');
    });

    it('a ring-declaring client that is not a GTK4 client is left alone on a transparent edge too', () => {
        const r = inferDecorationBaseline({
            hasGtk4Client: false, clipSafe: true, edgeAlpha: 'transparent',
            ...marginsFromRects(850, 650, 800, 600),
        });
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeFalse();
        expect(r.reason).toBe('transparent-edge(25.0x25.0); shadow: has-csd(25.0x25.0)');
    });

    it('a flat client with a transparent edge is left alone on both axes', () => {
        const r = inferDecorationBaseline({
            clipSafe: true, edgeAlpha: 'transparent',
            ...marginsFromRects(800, 600, 800, 600),
        });
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeFalse();
        expect(r.reason).toBe('transparent-edge(0.0x0.0); shadow: no-csd(0.0x0.0)');
    });

    it('a flat client with an opaque edge keeps its decoration', () => {
        const r = inferDecorationBaseline({
            clipSafe: true, edgeAlpha: 'opaque',
            ...marginsFromRects(800, 600, 800, 600),
        });
        expect(r.shadow).toBeTrue();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('no-csd(0.0x0.0)');
    });

    it('an unknown edge reading pends where a probe is required, and is not applicable elsewhere', () => {
        const ringed = inferDecorationBaseline({
            clipSafe: null, edgeAlpha: 'unknown',
            ...marginsFromRects(850, 650, 800, 600),
        });
        expect(ringed.shadow).toBeFalse();
        expect(ringed.corners).toBeFalse();
        expect(ringed.reason).toBe('pending-probe; shadow: has-csd(25.0x25.0)');

        const flat = inferDecorationBaseline({
            clipSafe: null, edgeAlpha: 'unknown',
            ...marginsFromRects(800, 600, 800, 600),
        });
        expect(flat.corners).toBeFalse();
        expect(flat.shadow).toBeFalse();
        expect(flat.reason).toBe('pending-probe; shadow: no-csd(0.0x0.0)');
    });

    it('an omitted edge reading pends instead of decorating on a guess', () => {
        const r = inferDecorationBaseline({
            clipSafe: true,
            ...marginsFromRects(800, 600, 800, 600),
        });
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeFalse();
        expect(r.reason).toContain('pending-probe');
    });

    it('a frame under the probe minimum does not pend on an unknown edge', () => {
        const r = inferDecorationBaseline({
            clipSafe: null, edgeAlpha: 'unknown', frameWidth: 31, frameHeight: 31,
            ...marginsFromRects(800, 600, 800, 600),
        });
        expect(r.shadow).toBeTrue();
        expect(r.corners).toBeTrue();
        expect(r.reason).not.toContain('pending-probe');

        const actions = evaluateWindowActions({
            bufferWidth: 31, bufferHeight: 31, frameWidth: 31, frameHeight: 31,
            wmClass: 'tiny-tool', edgeAlpha: 'unknown',
        });
        expect(actions.drawClip).toBeTrue();
        expect(actions.drawShadow).toBeTrue();
    });

    it('a flat GTK4 client keeps the baseline unchanged', () => {
        const r = inferDecorationBaseline({
            hasGtk4Client: true, clipSafe: true, edgeAlpha: 'opaque',
            ...marginsFromRects(800, 600, 800, 600),
        });
        expect(r.shadow).toBeTrue();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('no-csd(0.0x0.0)');
    });

    it('a ring-declaring client that is not a GTK4 client still gets its corners taken over', () => {
        const r = inferDecorationBaseline({
            hasGtk4Client: false, clipSafe: true, edgeAlpha: 'opaque',
            ...marginsFromRects(850, 650, 800, 600),
        });
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('has-csd(25.0x25.0)');
    });

    it('hasGtk4Client does not gate the baseline: null reads the same as either answer', () => {
        // Null is deferred upstream (window.js reconcileOutcome, the pick suggestion), never
        // here: the baseline no longer reads the toolkit identity at all, so a ring-declaring
        // window is taken over on its measured edge whatever the classification says. Pinning
        // it makes that layering a decision, not an accident.
        const r = inferDecorationBaseline({
            hasGtk4Client: null, clipSafe: true, edgeAlpha: 'opaque',
            ...marginsFromRects(850, 650, 800, 600),
        });
        expect(r.shadow).toBeFalse();
        expect(r.corners).toBeTrue();
        expect(r.reason).toBe('has-csd(25.0x25.0)');
    });

    it('an X11 GTK4 window behind an SSD frame keeps its corners in the baseline', () => {
        const r = inferDecorationBaseline({
            isX11: true, hasSsd: true, hasGtk4Client: true, bufferAlpha: true, edgeAlpha: 'opaque',
            ...marginsFromRects(850, 650, 800, 600),
        });
        expect(r.corners).toBeTrue();
        expect(r.shadow).toBeFalse();
        expect(r.reason).toBe('has-ssd-frame');

        // The edge reading is not applicable behind an SSD frame: the probe never runs there,
        // and even a measured transparent edge leaves the old path to decide.
        const transparent = inferDecorationBaseline({
            isX11: true, hasSsd: true, hasGtk4Client: true, bufferAlpha: true, edgeAlpha: 'transparent',
            ...marginsFromRects(850, 650, 800, 600),
        });
        expect(transparent.corners).toBeTrue();
        expect(transparent.reason).toBe('has-ssd-frame');
    });

    it('a fixed-size GTK4 ring window with a transparent edge stands both axes down in the baseline', () => {
        const r = inferDecorationBaseline({
            hasGtk4Client: true, allowsResize: false, clipSafe: true, edgeAlpha: 'transparent',
            ...marginsFromRects(850, 650, 800, 600),
        });
        expect(r.corners).toBeFalse();
        expect(r.shadow).toBeFalse();
        expect(r.reason).toBe('transparent-edge(25.0x25.0); shadow: has-csd(25.0x25.0)');
    });

    it('a libadwaita client with an opaque edge is abstained from by native-like corners', () => {
        const r = inferDecorationBaseline({
            hasGtk4Client: true, nativeLikeCorners: true, clipSafe: true, edgeAlpha: 'opaque',
            ...marginsFromRects(850, 650, 800, 600),
        });
        expect(r.corners).toBeFalse();
        expect(r.shadow).toBeFalse();
        expect(r.reason).toBe('native-like-corners; shadow: has-csd(25.0x25.0)');
    });
});

describe('cornerEvidenceVerdict', () => {
    const base = {
        hasValidGeometry: true,
        windowType: WindowType.NORMAL,
        frameWidth: 400, frameHeight: 300,
        isMaximized: false, isFullscreen: false,
        hasSsd: false, sideW: 0, sideH: 0,
        bufferAlpha: true, nativeLikeCorners: false, allowsResize: true,
        clipSafe: true, edgeAlpha: 'opaque', probeCacheLoading: false,
    };

    it('answers exactly pending, probeRequired and cause across the evidence table', () => {
        const cases = [
            [{}, false, true, null],
            [{clipSafe: null, edgeAlpha: 'unknown'}, true, true, 'pending-probe'],
            [{edgeAlpha: 'unknown'}, true, true, 'pending-probe'],
            [{clipSafe: null, edgeAlpha: 'unknown', frameWidth: 31, frameHeight: 31}, false, false, null],
            [{clipSafe: null, edgeAlpha: 'unknown', bufferAlpha: false}, false, false, null],
            [{nativeLikeCorners: true}, true, false, 'native-like-corners'],
            [{windowType: WindowType.DESKTOP, edgeAlpha: 'unknown'}, false, false, null],
            [{allowsResize: false, windowType: WindowType.MODAL_DIALOG}, false, true, null],
            [{windowType: WindowType.MODAL_DIALOG, clipSafe: null}, true, true, 'pending-probe'],
            [{windowType: WindowType.MODAL_DIALOG, clipSafe: null, sideW: 4, sideH: 4}, false, true, null],
            [{edgeAlpha: 'transparent'}, true, true, 'transparent-edge'],
        ];
        for (const [over, pending, probeRequired, cause] of cases)
            expect(cornerEvidenceVerdict({...base, ...over})).toEqual({pending, probeRequired, cause});
    });

    it('puts the transparent abstain before verification', () => {
        const input = {...base, allowsResize: false, windowType: WindowType.MODAL_DIALOG,
            clipSafe: false, edgeAlpha: 'transparent', sideW: 25, sideH: 25};
        expect(cornerEvidenceVerdict(input)).toEqual({pending: true, probeRequired: true, cause: 'transparent-edge'});
        const baseline = inferDecorationBaseline({
            windowType: WindowType.MODAL_DIALOG, bufferAlpha: true, allowsResize: false,
            clipSafe: true, edgeAlpha: 'transparent', sideW: 25, sideH: 25,
        });
        expect(baseline.reason).toBe('transparent-edge(25.0x25.0); shadow: has-csd(25.0x25.0)');
        expect(cornerEvidenceVerdict({...base, hasSsd: true, edgeAlpha: 'transparent'}).pending).toBeFalse();
    });

    it('verifies a fixed dialog only until clip-safe is measured', () => {
        const fixed = {...base, allowsResize: false, windowType: WindowType.MODAL_DIALOG, edgeAlpha: 'opaque'};
        expect(cornerEvidenceVerdict({...fixed, clipSafe: false}))
            .toEqual({pending: true, probeRequired: true, cause: 'pending-probe'});
        expect(cornerEvidenceVerdict({...fixed, clipSafe: null}).pending).toBeTrue();
        expect(cornerEvidenceVerdict({...fixed, clipSafe: true}).pending).toBeFalse();
    });

    it('holds pending while the cache loads, without changing it', () => {
        const decided = {...base};
        const undecided = {...base, clipSafe: null, edgeAlpha: 'unknown'};
        expect(cornerEvidenceVerdict({...decided, probeCacheLoading: true}))
            .toEqual({pending: false, probeRequired: false, cause: null});
        expect(cornerEvidenceVerdict({...undecided, probeCacheLoading: true}))
            .toEqual({pending: true, probeRequired: false, cause: 'pending-probe'});
        expect(cornerEvidenceVerdict({...undecided, probeCacheLoading: false}).probeRequired).toBeTrue();
    });

    it('gates only probeRequired on geometry validity and maximised state', () => {
        const undecided = {...base, clipSafe: null, edgeAlpha: 'unknown'};
        for (const over of [{isMaximized: true}, {isFullscreen: true}, {hasValidGeometry: false}]) {
            expect(cornerEvidenceVerdict({...undecided, ...over}))
                .toEqual({pending: true, probeRequired: false, cause: 'pending-probe'});
        }
        const baseline = inferDecorationBaseline({
            sideW: 0, sideH: 0, edgeAlpha: 'unknown', clipSafe: null, isMaximized: true,
        });
        expect(baseline.corners).toBeFalse();
        expect(baseline.reason).toContain('pending-probe');
    });

    it('matches the inferDecorationBaseline adapter across the existing matrix', () => {
        const cases = [
            [{sideW: 0, sideH: 0, edgeAlpha: 'opaque'}, true, true, 'no-csd(0.0x0.0)'],
            [{sideW: 0, sideH: 0, nativeLikeCorners: true, allowsResize: false}, false, false, 'pending-probe; shadow: no-csd(0.0x0.0)'],
            [{sideW: 0, sideH: 0, nativeLikeCorners: true, allowsResize: true}, true, false, 'native-like-corners; shadow: no-csd(0.0x0.0)'],
            [{sideW: 4, sideH: 4, windowType: WindowType.MODAL_DIALOG, bufferAlpha: true, edgeAlpha: 'opaque'}, false, true, 'has-csd(4.0x4.0)'],
            [{sideW: 0, sideH: 0, windowType: WindowType.MODAL_DIALOG, bufferAlpha: true, edgeAlpha: 'opaque'}, false, false, 'pending-probe; shadow: no-csd(0.0x0.0)'],
            [{sideW: 25, sideH: 25, windowType: WindowType.MODAL_DIALOG, bufferAlpha: true, allowsResize: false, clipSafe: true, edgeAlpha: 'transparent'}, false, false, 'transparent-edge(25.0x25.0); shadow: has-csd(25.0x25.0)'],
            [{sideW: 0, sideH: 0, clipSafe: true}, false, false, 'pending-probe; shadow: no-csd(0.0x0.0)'],
            [{sideW: 0, sideH: 0, clipSafe: null, edgeAlpha: 'unknown', frameWidth: 31, frameHeight: 31}, true, true, 'no-csd(0.0x0.0)'],
            [{sideW: 25, sideH: 25, hasSsd: true, bufferAlpha: true, clipSafe: true, edgeAlpha: 'transparent'}, false, true, 'has-ssd-frame'],
            [{sideW: 0, sideH: 0, clipSafe: true, edgeAlpha: 'opaque', probeCacheLoading: true}, true, true, 'no-csd(0.0x0.0)'],
        ];
        for (const [params, shadow, corners, reason] of cases) {
            const baseline = inferDecorationBaseline(params);
            expect(baseline.shadow).toBe(shadow);
            expect(baseline.corners).toBe(corners);
            expect(baseline.reason).toBe(reason);
            const verdict = cornerEvidenceVerdict({windowType: WindowType.NORMAL, ...params});
            expect(verdict.pending).toBe(!corners);
        }
    });

    it('matches the evaluateWindowActions adapter across the existing matrix', () => {
        const at800x600 = over => ({
            bufferWidth: 800, bufferHeight: 600, frameWidth: 800, frameHeight: 600, wmClass: 'x', ...over,
        });
        const cases = [
            [at800x600({clipSafe: true, edgeAlpha: 'transparent'}), false, false, 'transparent-edge(0.0x0.0); shadow: no-csd(0.0x0.0)'],
            [at800x600({windowType: WindowType.MODAL_DIALOG, bufferAlpha: true, allowsResize: false, clipSafe: false, edgeAlpha: 'unknown'}), false, false, 'pending-probe; shadow: no-csd(0.0x0.0)'],
            [at800x600({nativeLikeCorners: true, clipSafe: true, edgeAlpha: 'opaque'}), true, false, 'native-like-corners; shadow: no-csd(0.0x0.0)'],
            [at800x600({clipSafe: true, edgeAlpha: 'opaque'}), true, true, 'no-csd(0.0x0.0)'],
            [at800x600({clipSafe: true, edgeAlpha: 'unknown'}), false, false, 'pending-probe; shadow: no-csd(0.0x0.0)'],
            [at800x600({clipSafe: true, edgeAlpha: 'opaque', probeCacheLoading: true}), true, true, 'no-csd(0.0x0.0)'],
            [at800x600({clipSafe: true, edgeAlpha: 'unknown', probeCacheLoading: true}), false, false, 'pending-probe; shadow: no-csd(0.0x0.0)'],
            [{bufferWidth: 31, bufferHeight: 31, frameWidth: 31, frameHeight: 31, clipSafe: null, edgeAlpha: 'unknown', wmClass: 'x'}, true, true, 'no-csd(0.0x0.0)'],
            [at800x600({hasSsd: true, clipSafe: true, edgeAlpha: 'transparent'}), false, true, 'has-ssd-frame'],
        ];
        for (const [params, drawShadow, drawClip, reason] of cases) {
            const actions = evaluateWindowActions(params);
            expect(actions.drawShadow).toBe(drawShadow);
            expect(actions.drawClip).toBe(drawClip);
            expect(actions.reason).toBe(reason);
        }
    });
});

describe('declaresOwnShadow', () => {
    // `_GTK_FRAME_EXTENTS` is a per-side ring (left, right, top, bottom), so the two
    // readings below start from real extents and not from a symmetric total.
    const ring = (left, right, top, bottom) => declaredSides({insets: {left, right, top, bottom}});

    it('reads a ring from either side of an axis, not from both (TLBR)', () => {
        // Mutter sets has_custom_frame_extents for the property alone, so any positive
        // margin declares - 1px on one side is as much a ring as 40px on every side.
        expect(declaresOwnShadow(ring(0, 0, 24, 24).declaringSides)).toBeTrue();
        expect(declaresOwnShadow(ring(24, 0, 24, 0).declaringSides)).toBeTrue();
        expect(declaresOwnShadow(ring(0, 0, 12, 12).declaringSides)).toBeTrue();
        expect(declaresOwnShadow(ring(0, 0, 0, 0).declaringSides)).toBeFalse();
    });

    it('the shadow axis reads the per-axis maximum, the band the minimum', () => {
        // The regression this pair exists for: (0,24,0,24) has a zero on each axis's
        // narrow reading, so feeding `narrowestSides` to the shadow axis turned a declared
        // ring into a bare window and left the client's shadow under ours (double shadow).
        expect(declaresOwnShadow(ring(0, 24, 0, 24).narrowestSides)).toBeFalse();
        expect(declaresOwnShadow(ring(0, 24, 0, 24).declaringSides)).toBeTrue();
        expect(declaresOwnShadow(ring(24, 0, 24, 0).narrowestSides)).toBeFalse();
        expect(declaresOwnShadow(ring(24, 0, 24, 0).declaringSides)).toBeTrue();
    });

    it('SSD frame ring is not a client declaration (semantics), even when margins are positive', () => {
        expect(declaresOwnShadow({hasSsd: true, sideW: 20, sideH: 20})).toBeFalse();
        expect(declaresOwnShadow({hasSsd: true, sideW: 0, sideH: 0})).toBeFalse();
        expect(declaresOwnShadow({hasSsd: false, sideW: 20, sideH: 20})).toBeTrue();
    });

    it('SSD ring is still taken over by strategy: declaresOwnShadow false yet evaluate clears it', () => {
        // Semantic predicate says SSD ring is not client-declared.
        expect(declaresOwnShadow({hasSsd: true, sideW: 20, sideH: 20})).toBeFalse();
        // Strategy layer (inferDecorationBaseline + evaluateWindowActions) still takes it over.
        const res = evaluateWindowActions({
            bufferWidth: 400, bufferHeight: 300,
            frameWidth: 400, frameHeight: 300,
            hasSsd: true,
            isX11: true,
            insets: {left: 25, top: 25, right: 25, bottom: 25},
            wmClass: 'navicat',
        });
        expect(res.drawShadow).toBeTrue();
        expect(res.ring.clear).toBeTrue();
        expect(res.drawClip).toBeTrue();
        expect(res.reason).toBe('ring-cleared(has-ssd-frame)');
    });
});

describe('isFractionalScale', () => {
    it('integer scales (1, 2, 3) -> not fractional', () => {
        expect(isFractionalScale(1.0)).toBeFalse();
        expect(isFractionalScale(2.0)).toBeFalse();
        expect(isFractionalScale(3.0)).toBeFalse();
    });

    it('common fractional scales (1.25, 1.333333, 1.5, 1.75) -> fractional', () => {
        expect(isFractionalScale(1.25)).toBeTrue();
        expect(isFractionalScale(1.333333)).toBeTrue();
        expect(isFractionalScale(1.5)).toBeTrue();
        expect(isFractionalScale(1.75)).toBeTrue();
        expect(isFractionalScale(2.25)).toBeTrue();
    });

    it('non-number or abnormal scale -> conservatively not fractional', () => {
        expect(isFractionalScale(null)).toBeFalse();
        expect(isFractionalScale(undefined)).toBeFalse();
        expect(isFractionalScale(0)).toBeFalse();
        expect(isFractionalScale(-1)).toBeFalse();
        expect(isFractionalScale(NaN)).toBeFalse();
    });
});

describe('shouldClipWindow', () => {
    it('preferCrispText=false (default) always enables rounded corner clipping', () => {
        expect(shouldClipWindow({preferCrispText: false, scale: 1.0})).toBeTrue();
        expect(shouldClipWindow({preferCrispText: false, scale: 1.333333})).toBeTrue();
        expect(shouldClipWindow({preferCrispText: false, scale: 2.0})).toBeTrue();
    });

    it('preferCrispText=true skips corner clipping on fractional scale displays, retains on integer scale displays', () => {
        // Integer scale displays retain
        expect(shouldClipWindow({preferCrispText: true, scale: 1.0})).toBeTrue();
        expect(shouldClipWindow({preferCrispText: true, scale: 2.0})).toBeTrue();
        // Fractional scale displays skip
        expect(shouldClipWindow({preferCrispText: true, scale: 1.25})).toBeFalse();
        expect(shouldClipWindow({preferCrispText: true, scale: 1.333333})).toBeFalse();
        expect(shouldClipWindow({preferCrispText: true, scale: 1.5})).toBeFalse();
        expect(shouldClipWindow({preferCrispText: true, scale: 1.75})).toBeFalse();
    });

    it('skips clipping under prefer-crisp-text when the scale is unknown', () => {
        // The unreadable scale is its own state, not an integer: clipping a fractional window
        // on a transient read would blur the text this setting protects. Skipping leaves an
        // already-correct unclipped display alone until the next reconcile retries the read.
        expect(shouldClipWindow({preferCrispText: true, scale: null})).toBeFalse();
        // The setting is the only thing that asks the question; without it, clip as before.
        expect(shouldClipWindow({preferCrispText: false, scale: null})).toBeTrue();
    });
});

describe('evaluateWindowActions', () => {
    const baseWin = {
        bufferWidth: 400, bufferHeight: 300,
        frameWidth: 400, frameHeight: 300,
        monitorScale: 1,
        isX11: false,
        windowType: WindowType.NORMAL,
        wmClass: 'test-app',
        edgeAlpha: 'opaque',
    };
    // A client that declared a ring: the baseline reads the shadow as the client's,
    // and the automatic corner takeover makes it ours again.
    const ringedWindow = {...baseWin, bufferWidth: 460, bufferHeight: 360};

    it('an unverified dialog loses the decoration but keeps the band, and a rule restores it', () => {
        const dialog = {
            ...baseWin, isX11: true, windowType: WindowType.MODAL_DIALOG, bufferAlpha: true,
        };
        const off = evaluateWindowActions(dialog);
        expect(off.drawClip).toBeFalse();
        expect(off.drawShadow).toBeFalse();
        // The band stays: it is a working affordance on a window that has no edge of its own.
        expect(off.drawResize).toBeTrue();
        expect(off.reason).toContain('pending-probe');

        // Readings are reversible: every axis this turned off can be asked for again, and the key
        // carries the same fingerprint the resolver will rebuild.
        const key = buildRuleKey('test-app', {
            clientType: 'x11', windowType: WindowType.MODAL_DIALOG,
            hasParent: false, allowsResize: true, isAttachedDialog: false, hasRing: false, hasSsd: false,
        });
        const back = evaluateWindowActions({...dialog, rules: {[key]: 'corners,shadow'}});
        expect(back.drawClip).toBeTrue();
        expect(back.drawShadow).toBeTrue();
        // The band was never part of this reading, so reversing the decoration leaves it alone.
        expect(back.drawResize).toBeTrue();

        const noBand = evaluateWindowActions({...dialog, rules: {[key]: 'resize'}});
        expect(noBand.drawResize).toBeFalse();
    });

    it('degenerate helper surface (wl-clipboard 1x1): no decoration and no band', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            bufferWidth: 1, bufferHeight: 1, frameWidth: 1, frameHeight: 1,
        });
        expect(res.drawShadow).toBeFalse();
        expect(res.drawClip).toBeFalse();
        // A ring around a 1x1 surface would take clicks twelve pixels out in every direction.
        expect(res.drawResize).toBeFalse();
        expect(res.reason).toBe('too-small(1x1)');
    });

    it('a window too small for corners keeps its band: the axes are independent', () => {
        // 25px sits below the geometric floor MIN_DECORABLE_SIZE (30) but above
        // MIN_BAND_WINDOW (24), so decoration is off while the band still fits - the resize
        // axis must not inherit the decoration gate, and no latch was read here either.
        const res = evaluateWindowActions({
            ...baseWin,
            bufferWidth: 25, bufferHeight: 300, frameWidth: 25, frameHeight: 300,
        });
        expect(res.drawShadow).toBeFalse();
        expect(res.drawClip).toBeFalse();
        expect(res.drawResize).toBeTrue();
        expect(res.reason).toBe('too-small(25x300)');
    });

    it('the visual floor reads the initial size, the geometric floor the size right now', () => {
        // The pair this design turns on. First decided at 40, then dragged to 38: still above
        // the geometric floor, and the visual judgment was made on a size the user never chose,
        // so the decoration stays through the whole drag.
        const dragged = evaluateWindowActions({
            ...baseWin,
            bufferWidth: 38, bufferHeight: 38, frameWidth: 38, frameHeight: 38,
            initialFrameWidth: 40, initialFrameHeight: 40,
        });
        expect(dragged.drawClip).toBeTrue();
        expect(dragged.drawShadow).toBeTrue();

        // Dragged one more pixel past the geometric floor: no rounded rect fits at 29, and that
        // is a fact about the frame right now, so the decoration goes for as long as it is there.
        const under = evaluateWindowActions({
            ...baseWin,
            bufferWidth: 29, bufferHeight: 29, frameWidth: 29, frameHeight: 29,
            initialFrameWidth: 40, initialFrameHeight: 40,
        });
        expect(under.drawClip).toBeFalse();
        expect(under.reason).toBe('too-small(29x29)');

        // And the floor no longer asks whether the user may resize the window: a resizable one
        // first decided at 38 is abstained from exactly like a fixed-size one.
        const resizable = evaluateWindowActions({
            ...baseWin, allowsResize: true,
            bufferWidth: 38, bufferHeight: 38, frameWidth: 38, frameHeight: 38,
            initialFrameWidth: 38, initialFrameHeight: 38,
        });
        expect(resizable.drawClip).toBeFalse();
        expect(resizable.reason).toBe('too-small-for-corners(38x38)');
    });

    it('a corners rule recovers a window the visual floor abstained from', () => {
        // The floor is a reading of the decoration, not a capability, so it is the corner axis's
        // automatic answer (off) and naming that axis reverses it. The shadow is not named, so it
        // follows the same floor: a bare 38px window gets corners without the shadow.
        const res = evaluateWindowActions({
            ...baseWin, wmClass: 'tiny-tool',
            bufferWidth: 38, bufferHeight: 38, frameWidth: 38, frameHeight: 38,
            initialFrameWidth: 38, initialFrameHeight: 38,
            rules: {[buildRuleKey('tiny-tool')]: 'corners'},
        });
        expect(res.drawClip).toBeTrue();
        expect(res.drawShadow).toBeFalse();
        expect(res.reason).toBe('rule-applied(tiny-tool:corners)');

        // The same window the other way: the shadow alone, with the corners left off.
        const shadow = evaluateWindowActions({
            ...baseWin, wmClass: 'tiny-tool',
            bufferWidth: 38, bufferHeight: 38, frameWidth: 38, frameHeight: 38,
            initialFrameWidth: 38, initialFrameHeight: 38,
            rules: {[buildRuleKey('tiny-tool')]: 'shadow'},
        });
        expect(shadow.drawShadow).toBeTrue();
        expect(shadow.drawClip).toBeFalse();
    });

    it('the visual floor is a logical ratio: the monitor scale does not enter it', () => {
        const fixed = (side, monitorScale) => evaluateWindowActions({
            ...baseWin, monitorScale,
            bufferWidth: side, bufferHeight: side, frameWidth: side, frameHeight: side,
            initialFrameWidth: side, initialFrameHeight: side,
        });
        for (const side of [38, 39])
            expect(fixed(side, 1.3333)).toEqual(fixed(side, 1.0));
    });

    it('a kind that is never decorated gets no band either', () => {
        const res = evaluateWindowActions({...baseWin, windowType: WindowType.DESKTOP});
        expect(res.drawResize).toBeFalse();
    });

    it('tiled window: flat corners, so no clip is drawn', () => {
        // The clip axis is on, but the tiled style is radius 0 with no outline, so
        // there is nothing to draw - the decision now lives in evaluateWindowActions().
        const lone = evaluateWindowActions({...baseWin, tiled: true});
        expect(lone.drawClip).toBeFalse();
        expect(lone.drawShadow).toBeTrue();

        const matched = evaluateWindowActions({...baseWin, tiled: true, hasTileMatch: true});
        expect(matched.drawClip).toBeFalse();
        expect(matched.drawShadow).toBeFalse();
    });

    it('returns the style the decision was made with, so a caller cannot re-derive it', () => {
        const res = evaluateWindowActions({...baseWin, tiled: true});
        expect(res.style.radius).toBe(0);
        expect(res.style.outline).toBeNull();
    });

    it('default normal non-CSD window: both shadow and clip enabled', () => {
        const res = evaluateWindowActions(baseWin);
        expect(res.drawShadow).toBeTrue();
        expect(res.drawClip).toBeTrue();
        expect(res.reason).toContain('no-csd');
    });

    it('XWayland window without frame extents (WPS, dida): skips shadow due to native Mutter shadow, clips corners', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            isX11: true,
            bufferAlpha: false,
            wmClass: 'wps',
        });
        expect(res.drawShadow).toBeFalse();
        expect(res.drawClip).toBeTrue();
        expect(res.reason).toBe('x11-mutter-native-shadow');
    });

    it('bare XWayland with an RGBA buffer: our shadow and our corners together', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            isX11: true,
            bufferAlpha: true,
            wmClass: 'wps',
        });
        expect(res.drawShadow).toBeTrue();
        expect(res.drawClip).toBeTrue();
        expect(res.reason).toBe('x11-rgba-shadow-ours');
    });

    it('bare XWayland with no readable buffer: neither axis, so nothing of ours is drawn', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            isX11: true,
            bufferAlpha: null,
            wmClass: 'wps',
        });
        expect(res.drawShadow).toBeFalse();
        expect(res.drawClip).toBeFalse();
        expect(res.drawRing).toBeFalse();
        expect(res.reason).toBe('x11-shadow-unknown');
    });

    it('the buffer alpha decides a bare X11 window only: Wayland reads the same either way', () => {
        const rgba = evaluateWindowActions({...baseWin, bufferAlpha: true});
        const rgb = evaluateWindowActions({...baseWin, bufferAlpha: false});
        expect([rgba.drawShadow, rgba.drawClip, rgba.reason])
            .toEqual([rgb.drawShadow, rgb.drawClip, rgb.reason]);
        expect(rgba.drawShadow).toBeTrue();
        expect(rgba.drawClip).toBeTrue();
    });

    it('a declared ring keeps the client\'s shadow label whatever the buffer alpha says', () => {
        const ringed = alpha => evaluateWindowActions({
            ...baseWin,
            isX11: true,
            bufferAlpha: alpha,
            wmClass: 'wechat',
            bufferWidth: 1156, bufferHeight: 852,
            frameWidth: 1148, frameHeight: 844,
        });
        expect(ringed(true).reason).toBe('ring-cleared(has-csd(4.0x4.0))');
        expect(ringed(true)).toEqual(ringed(false));
    });

    it('SSD window: retains native shadow and clips corners', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            hasSsd: true,
            wmClass: 'xclock',
        });
        expect(res.drawShadow).toBeFalse();
        expect(res.drawClip).toBeTrue();
        expect(res.reason).toBe('has-ssd-frame');
    });

    it('corners that already look like ours: clip skipped, shadow still read from the margins', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            nativeLikeCorners: true,
            wmClass: 'org.gnome.Nautilus',
        });
        expect(res.drawShadow).toBeTrue(); // baseWin declares no margin
        expect(res.drawClip).toBeFalse();
        expect(res.reason).toContain('native-like-corners');
        expect(res.reason).toContain('no-csd');
    });

    it('a fixed-size native-like window draws nothing once the decisions are composed', () => {
        // The baseline is not the last word: the ring takeover can put a shadow back when the clip
        // is on. With both readings standing the axes down there is no clip, so nothing to take
        // over, and the window is left entirely alone.
        const res = evaluateWindowActions({
            ...baseWin, allowsResize: false, nativeLikeCorners: true,
        });
        expect(res.drawClip).toBeFalse();
        expect(res.drawShadow).toBeFalse();
        expect(res.drawResize).toBeFalse();
        expect(res.reason).toContain('pending-probe');
    });

    it('a GTK4 client with a 4px ring and an opaque edge gets the takeover back', () => {
        const res = evaluateWindowActions({
            bufferWidth: 408, bufferHeight: 308,
            frameWidth: 400, frameHeight: 300,
            monitorScale: 1, windowType: WindowType.NORMAL, wmClass: 'wechat-class',
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'opaque',
        });
        expect(res.drawClip).toBeTrue();
        expect(res.drawShadow).toBeTrue();
        expect(res.ring.clear).toBeTrue();
        expect(res.reason).toBe('ring-cleared(has-csd(4.0x4.0))');
    });

    it('a GTK4 client with a 25px ring and a transparent edge is left alone even when probe-safe', () => {
        const res = evaluateWindowActions({
            ...ringedWindow,
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'transparent',
        });
        // ringedWindow declares 30px a side.
        expect(res.drawClip).toBeFalse();
        expect(res.drawShadow).toBeFalse();
        expect(res.drawRing).toBeFalse();
        expect(res.ring.clear).toBeFalse();
        expect(res.reason).toBe('transparent-edge(30.0x30.0); shadow: has-csd(30.0x30.0)');
    });

    it('a non-GTK4 client with a transparent edge is left alone on both axes', () => {
        const res = evaluateWindowActions({
            ...ringedWindow,
            hasGtk4Client: false, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'transparent',
        });
        expect(res.drawClip).toBeFalse();
        expect(res.drawShadow).toBeFalse();
        expect(res.ring.clear).toBeFalse();
        expect(res.reason).toBe('transparent-edge(30.0x30.0); shadow: has-csd(30.0x30.0)');
    });

    it('a flat client with an opaque edge is decorated, and with a transparent edge is not', () => {
        const opaque = evaluateWindowActions({
            ...baseWin,
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'opaque',
        });
        expect(opaque.drawClip).toBeTrue();
        expect(opaque.drawShadow).toBeTrue();
        expect(opaque.reason).toBe('no-csd(0.0x0.0)');

        const transparent = evaluateWindowActions({
            ...baseWin,
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'transparent',
        });
        expect(transparent.drawClip).toBeFalse();
        expect(transparent.drawShadow).toBeFalse();
        expect(transparent.reason).toBe('transparent-edge(0.0x0.0); shadow: no-csd(0.0x0.0)');
    });

    it('an unknown edge reading pends until the probe lands, on a ring window and on a flat one', () => {
        const ringed = evaluateWindowActions({
            ...ringedWindow,
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: null, edgeAlpha: 'unknown',
        });
        expect(ringed.drawClip).toBeFalse();
        expect(ringed.drawShadow).toBeFalse();
        expect(ringed.ring.clear).toBeFalse();
        expect(ringed.reason).toBe('pending-probe; shadow: has-csd(30.0x30.0)');

        const flat = evaluateWindowActions({
            ...baseWin,
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: null, edgeAlpha: 'unknown',
        });
        expect(flat.drawClip).toBeFalse();
        expect(flat.drawShadow).toBeFalse();
        expect(flat.reason).toBe('pending-probe; shadow: no-csd(0.0x0.0)');

        // An opaque buffer needs no probe: its texels cannot be transparent.
        const opaqueBuffer = evaluateWindowActions({
            ...baseWin,
            bufferAlpha: false, nativeLikeCorners: false, clipSafe: null, edgeAlpha: 'unknown',
        });
        expect(opaqueBuffer.drawClip).toBeTrue();
        expect(opaqueBuffer.drawShadow).toBeTrue();
    });

    it('a flat GTK4 client keeps the composed baseline', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'opaque',
        });
        expect(res.drawClip).toBeTrue();
        expect(res.drawShadow).toBeTrue();
        expect(res.reason).toBe('no-csd(0.0x0.0)');
    });

    it('an X11 GTK4 ring window with a transparent edge is left alone on both axes', () => {
        const res = evaluateWindowActions({
            ...ringedWindow,
            isX11: true, bufferAlpha: true,
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'transparent',
        });
        expect(res.drawClip).toBeFalse();
        expect(res.drawShadow).toBeFalse();
        expect(res.drawResize).toBeFalse();
        expect(res.ring.clear).toBeFalse();
        expect(res.reason).toBe('transparent-edge(30.0x30.0); shadow: has-csd(30.0x30.0)');
    });

    it('an X11 GTK4 window behind an SSD frame still gets the takeover', () => {
        // The baseline keeps the corners (see the has-ssd-frame row above); composed, our
        // corners round the frame's ring, so the ring takeover puts our shadow on it exactly
        // as it does for any SSD window. The edge reading is not applicable behind an SSD
        // frame, so it never fires here, whatever it measured.
        for (const edgeAlpha of ['opaque', 'transparent', 'unknown']) {
            const res = evaluateWindowActions({
                ...ringedWindow,
                isX11: true, hasSsd: true, bufferAlpha: true,
                hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha,
            });
            expect(res.drawClip).toBeTrue();
            expect(res.drawShadow).toBeTrue();
            expect(res.ring.clear).toBeTrue();
            expect(res.reason).toBe('ring-cleared(has-ssd-frame)');
        }
    });

    it('a fixed-size GTK4 ring window with a transparent edge draws nothing, band included', () => {
        const res = evaluateWindowActions({
            ...ringedWindow,
            allowsResize: false,
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'transparent',
        });
        expect(res.drawClip).toBeFalse();
        expect(res.drawShadow).toBeFalse();
        expect(res.drawResize).toBeFalse();
        expect(res.reason).toBe('transparent-edge(30.0x30.0); shadow: has-csd(30.0x30.0)');
    });

    it('structural eligibility wins over the edge reading on a maximized GTK4 ring window', () => {
        const res = evaluateWindowActions({
            ...ringedWindow, isMaximized: true,
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'opaque',
        });
        expect(res.drawClip).toBeFalse();
        expect(res.drawShadow).toBeFalse();
        expect(res.drawResize).toBeFalse();
        expect(res.reason).toBe('maximized/fullscreen');
    });

    it('a libadwaita production window (native-like and GTK4, ring declared, opaque edge) is left alone', () => {
        const res = evaluateWindowActions({
            ...ringedWindow,
            hasGtk4Client: true, nativeLikeCorners: true, clipSafe: true, edgeAlpha: 'opaque',
        });
        expect(res.drawClip).toBeFalse();
        expect(res.drawShadow).toBeFalse();
        expect(res.drawResize).toBeFalse();
        expect(res.ring.clear).toBeFalse();
        expect(res.reason).toBe('native-like-corners; shadow: has-csd(30.0x30.0)');
    });

    it('a GTK4 ring window under the band width still gets the band on a transparent edge, and no ring is cleared', () => {
        // Narrowest side 6px < RESIZE_BAND: GTK's own handle reading needs 12px on every
        // side, so the band apparatus stays even though both decoration axes abstain.
        const res = evaluateWindowActions({
            bufferWidth: 412, bufferHeight: 350,
            frameWidth: 400, frameHeight: 300,
            monitorScale: 1, windowType: WindowType.NORMAL, wmClass: 'gtk4-app',
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'transparent',
        });
        expect(res.drawClip).toBeFalse();
        expect(res.drawShadow).toBeFalse();
        expect(res.drawResize).toBeTrue();
        expect(res.ring.clear).toBeFalse();
        expect(res.reason).toBe('transparent-edge(6.0x25.0); shadow: has-csd(6.0x25.0)');
    });

    it('rules reverse against the transparent-edge baseline, couplings included', () => {
        // A 25px ring: wide enough that the automatic band stands down for a GTK4 client.
        const gtk4Ring = {
            bufferWidth: 450, bufferHeight: 350,
            frameWidth: 400, frameHeight: 300,
            monitorScale: 1, windowType: WindowType.NORMAL, wmClass: 'gtk4-app',
            hasGtk4Client: true, nativeLikeCorners: false, clipSafe: true, edgeAlpha: 'transparent',
        };
        const key = buildRuleKey('gtk4-app', {hasRing: true});
        const withState = state => evaluateWindowActions({...gtk4Ring, rules: {[key]: state}});

        const baseline = evaluateWindowActions(gtk4Ring);
        expect([baseline.drawClip, baseline.drawShadow, baseline.drawResize]).toEqual([false, false, false]);
        expect(baseline.reason).toBe('transparent-edge(25.0x25.0); shadow: has-csd(25.0x25.0)');

        // (a) Corners reversed: our corners come back, and clip && ownRing forces our shadow
        // with them, clearing the client's ring - the takeover coupling, not the shadow axis.
        const corners = withState('corners');
        expect(corners.drawClip).toBeTrue();
        expect(corners.drawShadow).toBeTrue();
        expect(corners.ring.clear).toBeTrue();
        expect(corners.reason).toBe('ring-cleared(rule-applied(gtk4-app:corners))');

        // (b) Corners and shadow both reversed: the corners come back, the shadow axis now
        // retracts the takeover shadow, and with no shadow of ours and no ring drawn the
        // client's ring is left painted (clear is false, not cleared via drawRing).
        const both = withState('corners,shadow');
        expect(both.drawClip).toBeTrue();
        expect(both.drawShadow).toBeFalse();
        expect(both.drawRing).toBeFalse();
        expect(both.ring.clear).toBeFalse();
        expect(both.reason).toBe('rule-applied(gtk4-app:corners,shadow)');

        // (c) Resize reversed: the band the native handle stood down is drawn instead.
        const resize = withState('resize');
        expect(resize.drawResize).toBeTrue();
        expect(resize.drawClip).toBeFalse();
        expect(resize.drawShadow).toBeFalse();
        expect(resize.reason).toBe('rule-applied(gtk4-app:resize)');
    });

    it('corners that already look like ours, with a declared margin: both axes left alone', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            bufferWidth: 440, bufferHeight: 340,
            nativeLikeCorners: true,
            wmClass: 'org.gnome.Nautilus',
        });
        expect(res.drawShadow).toBeFalse();
        expect(res.drawClip).toBeFalse();
    });

    it('a 4px declared ring (WeChat/CEF: XWayland, extents 4,4,4,4) -> corners ours, ring cleared, our shadow', () => {
        // Captured real-world data: buf=[1156, 852], frame=[1148, 844], 4px per edge
        const res = evaluateWindowActions({
            ...baseWin,
            isX11: true,
            wmClass: 'wechat',
            bufferWidth: 1156, bufferHeight: 852,
            frameWidth: 1148, frameHeight: 844,
        });
        expect(res.drawClip).toBeTrue();
        expect(res.ring.clear).toBeTrue();
        expect(res.drawShadow).toBeTrue();
        expect(res.reason).toBe('ring-cleared(has-csd(4.0x4.0))');
    });

    it('a bare window (no declared extents) is still not client-decorated: zero is not a ring', () => {
        // A `>= 0` reading would make every bare window "declared", and on XWayland that
        // would put our shadow on top of Mutter's native one.
        const x11 = evaluateWindowActions({...baseWin, isX11: true, bufferAlpha: false, wmClass: 'wps'});
        expect(x11.ring.clear).toBeFalse();
        expect(x11.drawShadow).toBeFalse();
        expect(x11.reason).toBe('x11-mutter-native-shadow');

        const wayland = evaluateWindowActions({...baseWin, wmClass: 'bare-app'});
        expect(wayland.ring.clear).toBeFalse();
        expect(wayland.drawShadow).toBeTrue();
        expect(wayland.reason).toBe('no-csd(0.0x0.0)');
    });

    it('an unreadable ring is covered like a flat one, so the client ring stays painted', () => {
        // `insetsFromRects` refuses when the frame overshoots the buffer, so `insets` is null and
        // the pass reads flat. The takeover is kept: our shadow is still drawn while `ring.clear`
        // is false, so the client's own shadow stays painted under ours and the clip covers only
        // `flatSafeInsets` of its ring - a double shadow for as long as the reading lasts. That is
        // deliberate; the owner corrects the takeover per window with a rule.
        const ringed = evaluateWindowActions({
            ...baseWin,
            bufferWidth: 408, bufferHeight: 304,
            insets: {left: 4, top: 4, right: 4, bottom: 4},
            wmClass: 'intermittent-ring',
        });
        expect(ringed.drawShadow).toBeTrue();
        expect(ringed.drawClip).toBeTrue();
        expect(ringed.ring.clear).toBeTrue();

        const unreadable = evaluateWindowActions({
            ...baseWin,
            insets: null,
            wmClass: 'intermittent-ring',
        });
        expect(unreadable.drawShadow).toBeTrue();
        expect(unreadable.ring.clear).toBeFalse();
        expect(unreadable.ring.safeInset).toBeTrue();
    });

    it('a margin on one axis only is a declared ring too (asymmetric extents, e.g. TLBR 0,0,12,12)', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            wmClass: 'asymmetric-app',
            // Real per-side extents: left, right, top, bottom = 0, 0, 12, 12.
            insets: {left: 0, right: 0, top: 12, bottom: 12},
        });
        expect(res.drawClip).toBeTrue();
        expect(res.ring.clear).toBeTrue();
        expect(res.drawShadow).toBeTrue();
        expect(res.reason).toBe('ring-cleared(has-csd(0.0x12.0))');
    });

    it('clears a ring that is positive only on one side of each axis (TLBR 0,24,0,24)', () => {
        // The case a per-axis minimum reads as no ring at all, and so leaves the client's
        // own shadow on screen next to ours.
        const res = evaluateWindowActions({
            ...baseWin,
            wmClass: 'staggered-ring-app',
            insets: {left: 0, right: 24, top: 0, bottom: 24},
        });
        expect(res.drawClip).toBeTrue();
        expect(res.ring.clear).toBeTrue();
        expect(res.drawShadow).toBeTrue();
        expect(res.reason).toBe('ring-cleared(has-csd(24.0x24.0))');
    });

    // ---- user rules: a state names the axes whose automatic decision is reversed ----

    it('a rule naming both decoration axes reverses both the heuristic drew', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            wmClass: 'custom-tool',
            rules: {[buildRuleKey('custom-tool')]: 'corners,shadow'},
        });
        expect(res.drawShadow).toBeFalse();
        expect(res.drawClip).toBeFalse();
        expect(res.ring.clear).toBeFalse();
        expect(res.drawResize).toBeTrue();
        expect(res.reason).toBe('rule-applied(custom-tool:corners,shadow)');
    });

    it('a rule naming all three axes leaves nothing of ours', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            wmClass: 'overlay-app',
            rules: {[buildRuleKey('overlay-app')]: 'corners,shadow,resize'},
        });
        expect(res.drawShadow).toBeFalse();
        expect(res.drawClip).toBeFalse();
        expect(res.ring.clear).toBeFalse();
        expect(res.drawResize).toBeFalse();
        expect(res.reason).toBe('rule-applied(overlay-app:corners,shadow,resize)');
    });

    it('reversing the shadow leaves the heuristic\'s corners: a rounded window without our shadow', () => {
        // The baseline draws both axes, so naming the shadow turns ours off while the
        // corners follow the heuristic and stay ours.
        const res = evaluateWindowActions({
            ...baseWin,
            wmClass: 'wechat',
            rules: {[buildRuleKey('wechat')]: 'shadow'},
        });
        expect(res.drawShadow).toBeFalse();
        expect(res.drawClip).toBeTrue();
        expect(res.reason).toBe('rule-applied(wechat:shadow)');
    });

    it('reversing the corners leaves the heuristic\'s shadow', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            wmClass: 'custom-tool',
            rules: {[buildRuleKey('custom-tool')]: 'corners'},
        });
        expect(res.drawShadow).toBeTrue();
        expect(res.drawClip).toBeFalse();
        expect(res.reason).toBe('rule-applied(custom-tool:corners)');
    });

    it('a rule reverses the named axes against the ringed window\'s baseline', () => {
        // The ring makes the automatic decision corners on / shadow on: drawing our corners
        // takes the client's shadow over. A rule reverses that decision, takeover included.
        const actionsFor = state => evaluateWindowActions({
            ...ringedWindow,
            wmClass: 'gtk4-app',
            rules: {[buildRuleKey('gtk4-app', {hasRing: true})]: state},
        });

        // Corners reversed off: neither our corners nor the takeover shadow are ours.
        const corners = actionsFor('corners');
        expect([corners.drawShadow, corners.drawClip]).toEqual([false, false]);

        // Shadow reversed: the takeover made it ours, so reversing retracts ours while
        // the corners still follow the decision.
        const shadow = actionsFor('shadow');
        expect([shadow.drawShadow, shadow.drawClip]).toEqual([false, true]);

        // Both reversed: our shadow without our corners.
        const both = actionsFor('corners,shadow');
        expect([both.drawShadow, both.drawClip]).toEqual([true, false]);
    });

    it('reversing the shadow re-enables it on an x11-mutter-native-shadow baseline', () => {
        // The baseline keeps Mutter's uncleatable X11 shadow off; naming the shadow
        // reverses that reading and draws ours, with the heuristic's corners untouched.
        const res = evaluateWindowActions({
            ...baseWin,
            isX11: true,
            bufferAlpha: false,
            wmClass: 'wps',
            rules: {[buildRuleKey('wps', {clientType: 'x11'})]: 'shadow'},
        });
        expect(res.drawShadow).toBeTrue();
        expect(res.drawClip).toBeTrue();
        expect(res.reason).toBe('rule-applied(wps:shadow)');
    });

    it('rules cannot override structural ineligibility: maximized', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            isMaximized: true,
            wmClass: 'wechat',
            rules: {[buildRuleKey('wechat')]: 'corners,shadow,resize'},
        });
        expect(res.drawShadow).toBeFalse();
        expect(res.drawClip).toBeFalse();
        expect(res.reason).toBe('maximized/fullscreen');
    });

    it('rules cannot override structural ineligibility: fullscreen', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            isFullscreen: true,
            wmClass: 'wechat',
            rules: {[buildRuleKey('wechat')]: 'corners,shadow,resize'},
        });
        expect(res.drawShadow).toBeFalse();
        expect(res.drawClip).toBeFalse();
        expect(res.reason).toBe('maximized/fullscreen');
    });

    it('rules cannot override structural ineligibility: non-normal window type', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            windowType: WindowType.DOCK,
            wmClass: 'dock-app',
            rules: {[buildRuleKey('dock-app', {windowType: WindowType.DOCK})]: 'corners,shadow,resize'},
        });
        expect(res.drawShadow).toBeFalse();
        expect(res.drawClip).toBeFalse();
        expect(res.reason).toBe(`window-type=${WindowType.DOCK}`);
    });

    it('has_ssd is part of the kind: an SSD window matches only its own key', () => {
        const ssd = {...baseWin, hasSsd: true, wmClass: 'legacy-x11'};
        // A rule written for the bare kind does not apply to the SSD kind...
        const bare = evaluateWindowActions({
            ...ssd,
            rules: {[buildRuleKey('legacy-x11')]: 'corners'},
        });
        expect(bare.reason).not.toContain('rule-applied');
        // ...and the SSD kind's own key does.
        const own = evaluateWindowActions({
            ...ssd,
            rules: {[buildRuleKey('legacy-x11', {hasSsd: true})]: 'corners'},
        });
        expect(own.reason).toBe('rule-applied(legacy-x11:corners)');
    });

    it('rule for one window kind leaves other kinds of the same app decorated', () => {
        const rules = {
            [buildRuleKey('wechat', {hasParent: true, allowsResize: true})]: 'corners,shadow',
        };

        // Main window (top-level) is a different kind -> untouched
        const mainWin = evaluateWindowActions({
            ...baseWin,
            wmClass: 'wechat',
            hasParent: false,
            allowsResize: true,
            rules,
        });
        expect(mainWin.drawShadow).toBeTrue();
        expect(mainWin.drawClip).toBeTrue();
        expect(mainWin.reason).not.toContain('rule-applied');

        // Child dialog matches the rule
        const dialogWin = evaluateWindowActions({
            ...baseWin,
            wmClass: 'wechat',
            hasParent: true,
            allowsResize: true,
            rules,
        });
        expect(dialogWin.drawShadow).toBeFalse();
        expect(dialogWin.drawClip).toBeFalse();
        expect(dialogWin.reason).toContain('rule-applied');

        // A fixed-size child is a different kind again: the rule does not reach it, and its own
        // default already stands both axes down.
        const fixedChild = evaluateWindowActions({
            ...baseWin,
            wmClass: 'wechat',
            hasParent: true,
            allowsResize: false,
            rules,
        });
        expect(fixedChild.drawClip).toBeFalse();
        expect(fixedChild.reason).not.toContain('rule-applied');
        expect(fixedChild.reason).toContain('pending-probe');
    });

    it('client type is part of the window kind: an XWayland window does not match a Wayland rule', () => {
        const rules = {
            [buildRuleKey('wechat', {clientType: 'wayland', hasParent: true, allowsResize: true})]: 'corners,shadow',
        };

        const waylandChild = evaluateWindowActions({
            ...baseWin,
            wmClass: 'wechat',
            isX11: false,
            hasParent: true,
            allowsResize: true,
            rules,
        });
        expect(waylandChild.drawShadow).toBeFalse();

        // XWayland variant with 4px frame extents: decorated, because the stored
        // rule targets the Wayland kind only.
        const x11Child = evaluateWindowActions({
            ...baseWin,
            wmClass: 'wechat',
            isX11: true,
            bufferWidth: 408,
            bufferHeight: 304,
            hasParent: true,
            allowsResize: true,
            rules,
        });
        expect(x11Child.drawShadow).toBeTrue();
        expect(x11Child.drawClip).toBeTrue();
    });

    // ---- the client's own shadow ring ----

    it('CSD window (GTK4): with no rule, rounding its corners takes its own shadow over', () => {
        const res = evaluateWindowActions({...ringedWindow, wmClass: 'gtk4-app'});
        expect(res.drawShadow).toBeTrue();
        expect(res.drawClip).toBeTrue();
        expect(res.ring.clear).toBeTrue();
        expect(res.reason).toMatch(/^ring-cleared\(has-csd\(/);
    });

    it('the ring is cleared exactly when the shadow is ours', () => {
        const clearRingFor = state => evaluateWindowActions({
            ...ringedWindow,
            wmClass: 'gtk4-app',
            rules: {[buildRuleKey('gtk4-app', {hasRing: true})]: state},
        }).ring.clear;

        // The takeover makes the shadow ours, so reversing the shadow retracts it and the
        // ring stays the client's. Reversing both drops the takeover and then reverses the
        // client's own shadow instead, which is ours again.
        expect(clearRingFor('shadow')).toBeFalse();
        expect(clearRingFor('corners,shadow')).toBeTrue();
        // Reversing the corners off leaves the client's shadow (and its ring) theirs.
        expect(clearRingFor('corners')).toBeFalse();
    });

    it('reversing the corners leaves the client\'s own shadow and its ring alone', () => {
        // Corners off means the ring takeover does not fire, so the client keeps both
        // its shadow and the ring it was drawn with.
        const res = evaluateWindowActions({
            ...ringedWindow,
            wmClass: 'gtk4-app',
            rules: {[buildRuleKey('gtk4-app', {hasRing: true})]: 'corners'},
        });
        expect(res.drawClip).toBeFalse();
        expect(res.drawShadow).toBeFalse();
        expect(res.ring.clear).toBeFalse();
        expect(res.reason).toBe('rule-applied(gtk4-app:corners)');
    });

    it('reversing both axes takes the ring over without our corners', () => {
        // Corners reversed off + shadow reversed on: the ring becomes ours without
        // rounding the window with our corners.
        const res = evaluateWindowActions({
            ...ringedWindow,
            wmClass: 'gtk4-app',
            rules: {[buildRuleKey('gtk4-app', {hasRing: true})]: 'corners,shadow'},
        });
        expect(res.drawShadow).toBeTrue();
        expect(res.drawClip).toBeFalse();
        expect(res.ring.clear).toBeTrue();
        expect(res.reason).toBe('ring-cleared(rule-applied(gtk4-app:corners,shadow))');
    });

    it('applies exact size rule for fixed-size windows to differentiate dialogs', () => {
        const qrKey = buildRuleKey('multi-dlg-app', {hasRing: true, allowsResize: false, width: 360, height: 420});
        const toolbarKey = buildRuleKey('multi-dlg-app', {hasRing: true, allowsResize: false, width: 240, height: 48});

        const rules = {
            [qrKey]: 'shadow',
            [toolbarKey]: 'corners',
        };

        const qrWin = evaluateWindowActions({
            ...ringedWindow,
            allowsResize: false,
            frameWidth: 360,
            frameHeight: 420,
            wmClass: 'multi-dlg-app',
            rules,
        });
        // Both kinds are fixed-size, so both start with no corners and no shadow; the rule is what
        // puts one axis back, and the size specifier is what keeps the two apart.
        expect(qrWin.drawClip).toBeFalse();
        expect(qrWin.drawShadow).toBeTrue();

        const toolbarWin = evaluateWindowActions({
            ...ringedWindow,
            allowsResize: false,
            frameWidth: 240,
            frameHeight: 48,
            wmClass: 'multi-dlg-app',
            rules,
        });
        // Rounding its corners takes its ring over, which is where its shadow comes back from.
        expect(toolbarWin.drawClip).toBeTrue();
        expect(toolbarWin.drawShadow).toBeTrue();
    });

    it('erases a client\'s ring only when the tiled style draws one', () => {
        // The two decisions were once made separately: clearRing said the ring was ours to erase and
        // the manager decided separately whether to create the actor. A tiled SSD window, or one that
        // does not allow resizing, drew no ring and still had the client\'s erased - no edge at all.
        for (const [extra, expected] of [[{}, true], [{hasSsd: true}, false], [{allowsResize: false}, false]]) {
            const res = evaluateWindowActions({
                ...ringedWindow,
                wmClass: 'gtk4-app',
                tiled: true,
                ...extra,
            });
            expect(res.drawRing).toBe(expected);
            expect(res.ring.clear).toBe(expected);
        }
    });

    it('a tile match draws the tiled ring, so the client\'s own ring is ours to clear', () => {
        // Tiled means flat corners, so the clip draws nothing - but the tiled style draws the 1px
        // ring itself, and the client's ring has to go for ours to replace it rather than stack on
        // top of it. Measured before this: the client's ~12% and our 15% composited to 25%.
        const res = evaluateWindowActions({
            ...ringedWindow,
            wmClass: 'gtk4-app',
            hasTileMatch: true,
            tiled: true,
        });
        expect(res.drawClip).toBeFalse();
        expect(res.drawShadow).toBeFalse();
        expect(res.ring.clear).toBeTrue();
    });

    it('crisp text on a has-csd window leaves it entirely alone', () => {
        // The clip is what resamples text, so the preference drops it. With no new corner
        // shape, the client's shadow still fits its window, so the ring stays its own.
        const res = evaluateWindowActions({
            ...ringedWindow,
            wmClass: 'gtk4-app',
            preferCrispText: true,
            monitorScale: 1.25,
        });
        expect(res.drawClip).toBeFalse();
        expect(res.drawShadow).toBeFalse();
        expect(res.ring.clear).toBeFalse();
    });

    it('GNOME tiling alignment: hasTileMatch suppresses shadow to prevent adjacent window obstruction', () => {
        // Aligns with Mutter's has_shadow() snap-tile gate (meta-window-actor-x11.c)
        const snapTiledWin = evaluateWindowActions({
            ...baseWin,
            isMaximized: false,
            hasTileMatch: true,
        });
        expect(snapTiledWin.drawShadow).toBeFalse();
        expect(snapTiledWin.drawClip).toBeTrue();
        expect(snapTiledWin.reason).toContain('tile-match(shadow-off');
    });

    it('preferCrispText retains rounded corners on integer scale displays (1.0x, 2.0x)', () => {
        const res1 = evaluateWindowActions({
            ...baseWin,
            monitorScale: 1.0,
            preferCrispText: true,
        });
        expect(res1.drawShadow).toBeTrue();
        expect(res1.drawClip).toBeTrue();

        const res2 = evaluateWindowActions({
            ...baseWin,
            monitorScale: 2.0,
            preferCrispText: true,
        });
        expect(res2.drawShadow).toBeTrue();
        expect(res2.drawClip).toBeTrue();
    });

    it('preferCrispText skips corner clipping on fractional scale displays (1.25x, 1.333x, 1.5x) while retaining shadow', () => {
        for (const fracScale of [1.25, 1.333333, 1.5, 1.75]) {
            const res = evaluateWindowActions({
                ...baseWin,
                monitorScale: fracScale, // monitor physical scale
                preferCrispText: true,
            });
            expect(res.drawShadow).toBeTrue();
            expect(res.drawClip).toBeFalse();
        }
    });

    it('preferCrispText disabled retains rounded corners on fractional scale displays', () => {
        const res = evaluateWindowActions({
            ...baseWin,
            monitorScale: 1.333333,
            preferCrispText: false,
        });
        expect(res.drawShadow).toBeTrue();
        expect(res.drawClip).toBeTrue();
    });
});

describe('isWindowMaximized', () => {
    it('uses win.is_maximized() canonical method', () => {
        const winTrue = {
            is_maximized: () => true,
        };
        expect(isWindowMaximized(winTrue)).toBeTrue();

        const winFalse = {
            is_maximized: () => false,
        };
        expect(isWindowMaximized(winFalse)).toBeFalse();
    });

    it('handles null/undefined gracefully', () => {
        expect(isWindowMaximized(null)).toBeFalse();
        expect(isWindowMaximized(undefined)).toBeFalse();
        expect(isWindowMaximized({})).toBeFalse();
    });
});

describe('isWindowTiled', () => {
    it('returns false for fully maximized window', () => {
        const win = {
            is_maximized: () => true,
            maximized_horizontally: true,
            maximized_vertically: true,
            get_tile_match: () => ({}),
        };
        expect(isWindowTiled(win)).toBeFalse();
        expect(isWindowTiled(win, {isMaximized: true})).toBeFalse();
    });

    it('returns true for single-axis half-tiled window (hMax !== vMax)', () => {
        const winSnapLeft = {
            is_maximized: () => false,
            maximized_horizontally: false,
            maximized_vertically: true,
        };
        expect(isWindowTiled(winSnapLeft)).toBeTrue();

        const winSnapTop = {
            is_maximized: () => false,
            maximized_horizontally: true,
            maximized_vertically: false,
        };
        expect(isWindowTiled(winSnapTop)).toBeTrue();
    });

    it('returns true when get_tile_match() returns an adjacent window', () => {
        const winWithMatch = {
            is_maximized: () => false,
            maximized_horizontally: false,
            maximized_vertically: false,
            get_tile_match: () => ({title: 'Adjacent Window'}),
        };
        expect(isWindowTiled(winWithMatch)).toBeTrue();
    });

    it('returns false for normal non-tiled floating window', () => {
        const floatingWin = {
            is_maximized: () => false,
            maximized_horizontally: false,
            maximized_vertically: false,
            get_tile_match: () => null,
        };
        expect(isWindowTiled(floatingWin)).toBeFalse();
    });

    it('does not call a window tiled just because its frame sits flush', () => {
        const win = {
            is_maximized: () => false,
            maximized_horizontally: false,
            maximized_vertically: false,
            get_tile_match: () => null,
            // The same rectangle a left tile would occupy, placed by hand: Mutter reports no
            // tiling state for it, so the frame is not evidence and must not be read as any.
            get_frame_rect: () => ({x: 0, y: 29, width: 960, height: 1051}),
            get_monitor: () => 0,
            get_work_area_for_monitor: () => ({x: 0, y: 29, width: 1920, height: 1051}),
        };
        expect(isWindowTiled(win)).toBeFalse();
    });

    it('handles null/undefined gracefully', () => {
        expect(isWindowTiled(null)).toBeFalse();
        expect(isWindowTiled(undefined)).toBeFalse();
    });
});
