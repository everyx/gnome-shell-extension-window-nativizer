/**
 * check-effect-writers.mjs - the rule is machine-checked, so the checker is too.
 * Run: pnpm run test:tools
 */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, copyFileSync, writeFileSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CHECKER = path.join(ROOT, 'tools', 'check-effect-writers.mjs');
const EFFECT = path.join(ROOT, 'src', 'effects', 'clipEffect.js');

/** A copy of the real effect with one substitution applied, so the checker sees that shape. */
function withEdit(edit) {
    const dir = mkdtempSync(path.join(tmpdir(), 'wn-writers-'));
    const copy = path.join(dir, 'clipEffect.js');
    copyFileSync(EFFECT, copy);
    writeFileSync(copy, edit(readFileSync(copy, 'utf8')));
    return copy;
}

/** @returns {number} the checker's exit status */
function run(file) {
    try {
        execFileSync('node', [CHECKER, file], {stdio: 'pipe'});
        return 0;
    } catch (error) {
        return error.status ?? 1;
    }
}

const RESUME = 'const effects = this._enablement.liftSuspension();\n        if (effects.cancelIdle)\n            this._disable?.cancel();\n        this._applyEnabled();';
const stray = code => withEdit(source => source.replace(RESUME, code));

test('the effect as it stands writes the flag only in the merge', () => {
    assert.equal(run(EFFECT), 0);
});

test('a direct set_enabled outside the merge fails', () => {
    assert.equal(run(stray('this.set_enabled(true);')), 1);
});

test('a bracket call fails', () => {
    assert.equal(run(stray("this['set_enabled'](true);")), 1);
});

test('the property setter fails, and in both of its spellings', () => {
    assert.equal(run(stray('this.enabled = true;')), 1);
    assert.equal(run(stray("this['enabled'] = true;")), 1);
});

test('an increment fails, which the first version of this checker could not see at all', () => {
    assert.equal(run(stray('this.enabled++;')), 1);
});

test('Reflect.set fails, which no line pattern matched', () => {
    assert.equal(run(stray("Reflect.set(this, 'enabled', true);")), 1);
});

test('a call split across lines fails', () => {
    assert.equal(run(stray('this.set_enabled\n        (true);')), 1);
});

test('a stray write in another method is named, wherever it sits', () => {
    assert.equal(run(withEdit(source => source.replace('    cancelPendingDisable() {',
        "    cancelPendingDisable() {\n        this.set_enabled(false);"))), 1);
});

test('a comment or a log string that mentions the flag is not a write', () => {
    // The line-pattern version failed these: a doc comment and a journal string are text, not code.
    assert.equal(run(withEdit(source => source.replace(RESUME,
        '// this.set_enabled(false) belongs to the merge\n        this._applyEnabled();'))), 0);
    assert.equal(run(withEdit(source => source.replace(/^import GLib.*$/m, match => match +
        "\nconst MENTION = 'set_enabled(false) enabled = true';"))), 0);
});

test('no merge at all fails, because the flag would have no single writer', () => {
    assert.equal(run(withEdit(source => source.replace('_applyEnabled() {', 'applyEnabledRuleBroken() {'))), 1);
});
