/**
 * settings layer unit tests (jasmine-gjs).
 * Run: pnpm test
 */

import {
    buildRuleKey,
} from '../src/lib/rules.js';
import {
    getWindowRules, setWindowRule,
    SETTINGS_KEY_WINDOW_RULES,
} from '../src/lib/settings.js';

describe('getWindowRules', () => {
    const validKey = buildRuleKey('wechat', {hasParent: true, allowsResize: false});

    it('unpacks and sanitizes the rule map from mock settings', () => {
        const mockSettings = {
            get_value: (key) => {
                if (key === SETTINGS_KEY_WINDOW_RULES) {
                    return {
                        deep_unpack: () => ({
                            [validKey]: {state: 'corners', title: 'Chat'},
                            'bad:foo=bar': {state: 'corners'},
                            [buildRuleKey('legacy-shape')]: {state: 'shadow,corners'},
                        }),
                    };
                }
                return null;
            },
        };
        expect(getWindowRules(mockSettings)).toEqual({[validKey]: 'corners'});
    });

    it('returns an empty map on null or throwing settings', () => {
        expect(getWindowRules(null)).toEqual({});
        expect(getWindowRules({})).toEqual({});
        expect(getWindowRules({
            get_value: () => {
                throw new Error('boom');
            },
        })).toEqual({});
    });
});

describe('setWindowRule writes', () => {
    const key = buildRuleKey('wechat');

    it('skips writing when the stored value already matches', () => {
        let writes = 0;
        const mockSettings = {
            get_value: () => ({equal: () => true}),
            set_value: () => { writes++; },
        };
        setWindowRule(mockSettings, key, 'corners');
        expect(writes).toBe(0);
    });

    it('writes when the stored value differs', () => {
        let writes = 0;
        const mockSettings = {
            get_value: () => ({equal: () => false}),
            set_value: () => { writes++; },
        };
        setWindowRule(mockSettings, key, 'corners');
        expect(writes).toBe(1);
    });
});

describe('rule titles', () => {
    const validKey = buildRuleKey('wechat');
    const reading = entries => ({
        get_value: () => ({deep_unpack: () => entries, equal: () => false}),
    });

    it('never lets a title reach the state, so matching cannot see it', () => {
        expect(JSON.stringify(getWindowRules(reading({
            [validKey]: {state: 'corners', title: 'Login'},
        })))).not.toContain('Login');
    });

    it('writes a title into the same entry, keeping the state', () => {
        const saved = new Map();
        const mockSettings = {
            get_value: () => ({
                deep_unpack: () => ({[validKey]: {state: 'corners', title: ''}}),
                equal: () => false,
            }),
            set_value: (key, val) => saved.set(key, val),
        };
        setWindowRule(mockSettings, validKey, 'corners', 'Login');
        expect(saved.get(SETTINGS_KEY_WINDOW_RULES).deep_unpack())
            .toEqual({[validKey]: {state: 'corners', title: 'Login'}});
    });
});

describe('setWindowRule storage purity', () => {
    const key = buildRuleKey('wechat');

    function createMockSettings(initialEntries = {}) {
        let stored = initialEntries;
        return {
            get_value() {
                return {
                    deep_unpack() {
                        const out = {};
                        for (const [k, v] of Object.entries(stored)) {
                            out[k] = {...v};
                        }
                        return out;
                    },
                    equal() {
                        return false;
                    },
                };
            },
            set_value(_k, val) {
                stored = val.deep_unpack();
            },
            getStored() {
                return stored;
            },
        };
    }

    it('stores a rule strictly with state and title (100% clean schema)', () => {
        const settings = createMockSettings();
        setWindowRule(settings, key, 'corners', 'Local WeChat');
        const stored = settings.getStored();
        expect(stored[key]).toEqual({
            state: 'corners',
            title: 'Local WeChat',
        });
    });

    it('updates rule cleanly without extra metadata fields', () => {
        const settings = createMockSettings({
            [key]: {state: 'corners', title: 'Old WeChat'},
        });
        setWindowRule(settings, key, 'corners,shadow', 'New WeChat');
        const stored = settings.getStored();
        expect(stored[key]).toEqual({
            state: 'corners,shadow',
            title: 'New WeChat',
        });
    });
});

