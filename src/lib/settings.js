import GLib from 'gi://GLib';
import {sanitizeRuleTitles, sanitizeWindowRules} from './rules.js';

export const SETTINGS_KEY_WINDOW_RULES = 'window-rules';

export function sanitizeEntries(raw) {
    const rawStates = {};
    const rawTitles = {};

    for (const [key, entry] of Object.entries(raw ?? {})) {
        if (entry && typeof entry === 'object') {
            rawStates[key] = entry.state;
            rawTitles[key] = entry.title;
        }
    }

    const states = sanitizeWindowRules(rawStates);
    const titles = sanitizeRuleTitles(rawTitles);

    const entries = {};
    for (const [key, state] of Object.entries(states)) {
        entries[key] = {
            state,
            title: titles[key] ?? '',
        };
    }
    return entries;
}

/** One entry per rule: stored state plus the display-only sample title. */
export function readEntries(settings) {
    return sanitizeEntries(readValue(settings, SETTINGS_KEY_WINDOW_RULES));
}

export function getWindowRules(settings) {
    return Object.fromEntries(
        Object.entries(readEntries(settings)).map(([key, entry]) => [key, entry.state]));
}

export function getRuleTitles(settings) {
    return Object.fromEntries(
        Object.entries(readEntries(settings))
            .filter(([, entry]) => entry.title)
            .map(([key, entry]) => [key, entry.title]));
}

export function setWindowRules(settings, rules) {
    writeEntries(settings, mergeEntries(readEntries(settings), {rules}));
}

export function setWindowRule(settings, key, state, title = '') {
    const entries = readEntries(settings);
    const nextEntries = {...entries};
    nextEntries[key] = {
        state,
        title: title ?? '',
    };
    setAllRuleEntries(settings, nextEntries);
}

export function setAllRuleEntries(settings, entries) {
    writeEntries(settings, entries);
}


/** Read-modify-write over the one key; a rule write keeps the titles of surviving keys. */
function mergeEntries(entries, {rules = null}) {
    const merged = {};
    const keys = new Set([...Object.keys(entries), ...Object.keys(rules ?? {})]);
    for (const key of keys) {
        const stored = entries[key];
        const state = rules ? rules[key] ?? '' : stored?.state ?? '';
        const title = stored?.title ?? '';

        if (!state)
            continue;

        merged[key] = {state, title};
    }
    return merged;
}

// Coalesce writes: each write notifies Shell and re-evaluates every window.
function writeEntries(settings, entries) {
    const clean = sanitizeEntries(entries);
    const value = new GLib.Variant('a{sa{ss}}', clean);
    try {
        if (settings?.get_value?.(SETTINGS_KEY_WINDOW_RULES)?.equal(value))
            return;
    } catch {
        // Unreadable key: writing restores a known state.
    }
    settings?.set_value?.(SETTINGS_KEY_WINDOW_RULES, value);
}

function readValue(settings, key) {
    try {
        return settings?.get_value?.(key)?.deep_unpack() ?? null;
    } catch {
        // Missing or incompatible schema key must not crash preferences or reconcile.
        return null;
    }
}
