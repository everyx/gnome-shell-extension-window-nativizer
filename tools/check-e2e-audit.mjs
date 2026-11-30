#!/usr/bin/env node
/**
 * check-e2e-audit.mjs - two mistakes the e2e harness kept making, as checks.
 *
 * Both were found by review once, fixed once, and made again somewhere else: a `shell_eval` body
 * inside double quotes that contains a double quote of its own (it ends the shell string early, and
 * what is left is run as shell), and a log exemption that is counted and printed but never bounded,
 * so its growth is reported only after it has happened. A rule that lives in a reviewer's attention
 * expires with the reviewer.
 *
 * Not checked: fixed sleeps. The distinction that matters is "inside a poll loop" (the right tool
 * when no event exists) against "a bare delay standing in for one", and a text scan cannot tell them
 * apart without re-implementing the shell's grammar.
 *
 * Usage: node tools/check-e2e-audit.mjs
 */

import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'tools', 'test-e2e.sh');
const text = readFileSync(FILE, 'utf8');
const violations = [];

/**
 * Every `shell_eval "` body, extracted the way the shell reads it: the string ends at the first
 * unescaped double quote, whatever the author meant. A body that ends too early is exactly the bug
 * this checks for, and it shows up as JavaScript the parser rejects.
 */
function evalBodies(text) {
    const bodies = [];
    let at = 0;
    while ((at = text.indexOf('shell_eval "', at)) >= 0) {
        const start = at + 'shell_eval "'.length;
        let cursor = start;
        while (cursor < text.length) {
            if (text[cursor] === '\\') {
                cursor += 2;
                continue;
            }
            if (text[cursor] === '"')
                break;
            cursor++;
        }
        const line = text.slice(0, at).split('\n').length;
        bodies.push({line, body: text.slice(start, cursor)});
        at = start;
    }
    return bodies;
}

const bodies = evalBodies(text);
for (const {line, body} of bodies) {
    // A variable is checked where it is defined, and `${…}` is interpolated by the shell before the
    // JavaScript ever runs - so neither is JavaScript yet.
    if (/^\$\w+$/u.test(body.trim()) || body.includes('${'))
        continue;
    try {
        new Function(body);
    } catch (error) {
        violations.push(`tools/test-e2e.sh:${line}: the shell_eval body does not parse (${error.message}); ` +
            'a double quote or backtick inside it ended the string early');
    }
}

// A counter that is only printed is not a ceiling: it reports growth after the fact.
const counters = [...text.matchAll(/^\s*exempted_(\w+)\s*=\s*0\s*$/gmu)].map(match => match[1]);
for (const name of counters) {
    const ceiling = new RegExp(`exempted_${name}\\s*[<>!=]=?\\s*\\d`, 'u').test(text);
    const declared = new RegExp(`\\("${name}",\\s*exempted_${name}`, 'u').test(text);
    if (!ceiling && !declared)
        violations.push(`tools/test-e2e.sh: exempted_${name} is counted and printed but never compared ` +
            'against a limit; give it a ceiling (or an entry in expected_faults)');
}

if (violations.length > 0) {
    for (const violation of violations)
        console.error(`[check-e2e-audit] ${violation}`);
    process.exit(1);
}

console.log(`[check-e2e-audit] OK: ${bodies.length} shell_eval bodies parse, ` +
    `${counters.length} log exemptions bounded.`);
