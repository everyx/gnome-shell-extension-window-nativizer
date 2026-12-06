#!/usr/bin/env node
/** Tests for tools/check-prose.mjs: the lexical house rules, on prose only. */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {documentViolations, lineViolations, proseOf} from './check-prose.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('an em dash is a violation, a hyphen aside is not', () => {
    assert.deepEqual(lineViolations('a shadow - a cast — is wrong'), ['em dash: use " - " for an aside']);
    assert.deepEqual(lineViolations('a shadow - a cast - is one rule'), []);
});

test('an en dash is allowed only between numbers', () => {
    assert.deepEqual(lineViolations('GNOME 50–51'), []);
    assert.deepEqual(lineViolations('the edge–the shadow'), ['en dash: use it only between numbers, as in 50–51']);
});

test('an American spelling is reported with the British form', () => {
    assert.deepEqual(lineViolations('two apparent discrepancies were analyzed'), ['"analyzed": write "analysed"']);
});

test('code, links, URLs and HTML carry their own spelling', () => {
    const line = '`color-scheme` and `-st-accent-color`, see https://example.org/color, <span align="center">';
    assert.deepEqual(lineViolations(line), []);
    assert.equal(proseOf(line).includes('color'), false);
});

test('a prototype name is not a spelling in the table', () => {
    // `constructor` is the word that found this: a plain object lookup answers for it.
    assert.deepEqual(lineViolations('the constructor that is the order'), []);
});

test('fenced blocks and API-id headings are not prose', () => {
    const text = [
        '```',
        '# color and centered in a fence are not checked',
        '```',
        '~~~',
        'a gray centered behavior in a tilde fence',
        '~~~',
        '````',
        '```',
        'a color centered behavior in a nested fence',
        '```',
        '````',
        '## st_system_color_scheme',
        '### Normalization and safety',
    ].join('\n');
    assert.deepEqual(documentViolations(text), ["13: \"Normalization\": write \"normalisation\""]);
});

test('the documents in this repository pass their own check', () => {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'check-prose.mjs')], {encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
});
