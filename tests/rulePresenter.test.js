/**
 * rulePresenter unit tests (jasmine-gjs).
 * Verifies rule key property formatting, natural language generation, and axis presentation.
 * Run: pnpm test
 */

import {WindowType} from '../src/lib/mutterRules.generated.js';
import {RuleAxis} from '../src/lib/rules.js';
import {
    axisName,
    keyAxisCapabilities,
    neverDecorated,
    axisAutomaticState,
    axisUnavailableReason,
    ruleSummaryText,
    windowTypeNoun,
    windowKindSentence,
    asMarkup,
} from '../src/lib/rulePresenter.js';

describe('rulePresenter', () => {
    describe('axisName', () => {
        it('returns human-readable names for known axes', () => {
            expect(axisName(RuleAxis.CORNERS)).toBe('Corners');
            expect(axisName(RuleAxis.SHADOW)).toBe('Shadow');
            expect(axisName(RuleAxis.RESIZE)).toBe('Resize');
        });

        it('falls back to the axis identifier for unknown axes', () => {
            expect(axisName('unknown-axis')).toBe('unknown-axis');
        });
    });

    describe('keyAxisCapabilities', () => {
        it('computes default capabilities for resizable normal windows', () => {
            const caps = keyAxisCapabilities({
                window_type: WindowType.NORMAL,
                allows_resize: true,
                has_ssd: false,
            });
            expect(caps).toEqual({
                [RuleAxis.CORNERS]: true,
                [RuleAxis.SHADOW]: true,
                [RuleAxis.RESIZE]: true,
            });
        });

        it('disables resize capability for fixed-size windows or SSD frames', () => {
            const fixedCaps = keyAxisCapabilities({
                window_type: WindowType.NORMAL,
                allows_resize: false,
                has_ssd: false,
            });
            expect(fixedCaps[RuleAxis.RESIZE]).toBeFalse();

            const ssdCaps = keyAxisCapabilities({
                window_type: WindowType.NORMAL,
                allows_resize: true,
                has_ssd: true,
            });
            expect(ssdCaps[RuleAxis.RESIZE]).toBeFalse();
        });
    });

    describe('axisAutomaticState', () => {
        // The switch reverses the automatic decision, so the row says what off means.
        const props = extra => ({window_type: String(WindowType.NORMAL), ...extra});

        it('reads all three axes off a fixed size, which turns both decorations off', () => {
            const fixed = props({allows_resize: false, has_ring: false, has_ssd: false});
            expect(axisAutomaticState(RuleAxis.CORNERS, fixed)).toBe('Automatic: no corners');
            expect(axisAutomaticState(RuleAxis.SHADOW, fixed)).toBe('Automatic: no shadow');
            expect(axisAutomaticState(RuleAxis.RESIZE, fixed)).toBe('Automatic: edges fixed');
        });

        it('turns the shadow off behind a system frame or a declared ring', () => {
            expect(axisAutomaticState(RuleAxis.SHADOW, props({has_ssd: true})))
                .toBe('Automatic: no shadow');
            expect(axisAutomaticState(RuleAxis.SHADOW, props({has_ring: true})))
                .toBe('Automatic: no shadow');
            expect(axisAutomaticState(RuleAxis.CORNERS, props({allows_resize: true})))
                .toBe('Automatic: corners drawn');
            expect(axisAutomaticState(RuleAxis.RESIZE, props({allows_resize: true})))
                .toBe('Automatic: edges draggable');
        });

        it('lists neither corners nor shadow behind a transparent edge', () => {
            // The measured edge decides, not the toolkit: both spellings are accepted, the
            // pick reply's edgeAlpha and a parsed key's edge_alpha.
            for (const flag of [{edgeAlpha: 'transparent'}, {edge_alpha: 'transparent'}]) {
                const inset = props({has_ring: false, ...flag});
                expect(axisAutomaticState(RuleAxis.CORNERS, inset)).toBe('Automatic: no corners');
                expect(axisAutomaticState(RuleAxis.SHADOW, inset)).toBe('Automatic: no shadow');
            }
            // A GTK4 client with a declared ring but no transparent edge keeps its corners
            // drawn: the WeChat-class takeover, which a toolkit key would have mislabelled.
            for (const flag of [{hasGtk4Client: true}, {hasGtk4Client: 'true'}, {has_gtk4_client: true}]) {
                const gtk4 = props({has_ring: true, ...flag});
                expect(axisAutomaticState(RuleAxis.CORNERS, gtk4)).toBe('Automatic: corners drawn');
                expect(axisAutomaticState(RuleAxis.SHADOW, gtk4)).toBe('Automatic: no shadow');
            }
            // An opaque edge on a flat window changes nothing either.
            expect(axisAutomaticState(RuleAxis.CORNERS, props({has_ring: false, edgeAlpha: 'opaque'})))
                .toBe('Automatic: corners drawn');
            expect(axisAutomaticState(RuleAxis.SHADOW, props({has_ring: false, edge_alpha: 'opaque'})))
                .toBe('Automatic: shadow drawn');
        });

        it('answers nothing for a key that cannot say, or an unknown axis', () => {
            expect(axisAutomaticState(RuleAxis.CORNERS, null)).toBeNull();
            expect(axisAutomaticState('nope', props({}))).toBeNull();
        });
    });

    describe('axisUnavailableReason', () => {
        it('returns neverDecorated when window kind cannot be decorated', () => {
            expect(axisUnavailableReason(RuleAxis.CORNERS, {decoratable: false})).toBe(neverDecorated());
            expect(axisUnavailableReason(RuleAxis.RESIZE, {decoratable: false})).toBe(neverDecorated());
        });

        it('explains resize unavailability for SSD frames', () => {
            const reason = axisUnavailableReason(RuleAxis.RESIZE, {decoratable: true, properties: {has_ssd: true}});
            expect(reason).toBe('The window frame can already be resized');
        });

        it('explains resize unavailability for fixed-size windows', () => {
            const reason = axisUnavailableReason(RuleAxis.RESIZE, {decoratable: true, properties: {allows_resize: false}});
            expect(reason).toBe('Fixed-size windows have no resize handle');
        });
    });

    describe('ruleSummaryText', () => {
        it('formats active axis states into clean text', () => {
            expect(ruleSummaryText('corners')).toBe('Corners');
            expect(ruleSummaryText('shadow')).toBe('Shadow');
            expect(ruleSummaryText('corners,shadow')).toBe('Corners, Shadow');
            expect(ruleSummaryText('corners,resize')).toBe('Corners, Resize');
        });

        it('returns Automatic when no axis is corrected', () => {
            expect(ruleSummaryText('')).toBe('Automatic');
        });

        it('returns raw state if parsing fails', () => {
            expect(ruleSummaryText('not-a-state')).toBe('not-a-state');
        });
    });

    describe('windowTypeNoun', () => {
        it('maps window types to English nouns', () => {
            expect(windowTypeNoun(WindowType.NORMAL)).toBe('window');
            expect(windowTypeNoun(WindowType.DIALOG)).toBe('dialog');
            expect(windowTypeNoun(WindowType.MODAL_DIALOG)).toBe('modal dialog');
            expect(windowTypeNoun(WindowType.UTILITY)).toBe('utility window');
        });
    });

    describe('windowKindSentence', () => {
        it('returns empty string for null/undefined properties', () => {
            expect(windowKindSentence(null)).toBe('');
            expect(windowKindSentence(undefined)).toBe('');
        });

        it('formats Wayland top-level resizable window without parent', () => {
            const sentence = windowKindSentence({
                client_type: 'wayland',
                window_type: WindowType.NORMAL,
                has_parent: false,
                allows_resize: true,
            });
            expect(sentence).toBe('Wayland window, with no parent, resizable');
        });

        it('formats XWayland dialog attached to parent with fixed dimensions', () => {
            const sentence = windowKindSentence({
                client_type: 'x11',
                window_type: WindowType.DIALOG,
                has_parent: true,
                attached_dialog: true,
                allows_resize: false,
                size: '480x320',
            });
            expect(sentence).toBe('XWayland dialog, attached to its parent, fixed-size (480×320)');
        });

        it('formats window with system-drawn frame', () => {
            const sentence = windowKindSentence({
                client_type: 'wayland',
                window_type: WindowType.NORMAL,
                has_parent: false,
                has_ssd: true,
                allows_resize: false,
            });
            expect(sentence).toBe('Wayland window, with no parent, frame drawn by the system, fixed-size');
        });

        it('formats window with declared zero shadow margins', () => {
            const sentence = windowKindSentence({
                client_type: 'wayland',
                window_type: WindowType.NORMAL,
                has_parent: false,
                has_ring: false,
                allows_resize: true,
            });
            expect(sentence).toBe('Wayland window, with no parent, no shadow margins, resizable');
        });
    });

    describe('asMarkup', () => {
        it('escapes XML/Pango markup special characters', () => {
            expect(asMarkup('A & B <C> "D" \'E\'')).toBe('A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos;');
        });
    });
});
