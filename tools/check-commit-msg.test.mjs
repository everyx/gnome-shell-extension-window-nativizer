/**
 * check-commit-msg.mjs - the type/path rule, as the cases that decide it.
 * Run: pnpm run test:tools
 */

import {test} from 'node:test';
import assert from 'node:assert/strict';

import {verdict, isProductSource} from './check-commit-msg.mjs';

const src = 'src/effects/clipEffect.js';
const spec = 'tests/clipEffect.test.js';
const doc = 'docs/decoration-painting.md';
const check = 'tools/check-decoration.py';
const flow = '.github/workflows/ci.yml';
const generated = 'src/lib/adwaitaStyle.generated.js';
const catalogue = 'src/locale/zh_CN/LC_MESSAGES/window-nativizer.po';

test('product source is src/ without the generated and translated trees', () => {
    assert.equal(isProductSource(src), true);
    assert.equal(isProductSource('src/schemas/org.gnome.shell.extensions.window-nativizer.gschema.xml'), true);
    assert.equal(isProductSource(generated), false);
    assert.equal(isProductSource(catalogue), false);
    assert.equal(isProductSource(check), false);
    assert.equal(isProductSource(doc), false);
});

test('a behaviour type with a product path passes, specs and docs alongside', () => {
    assert.equal(verdict('fix(clip): fold the phase Mutter applied\n', [src, spec, doc]).ok, true);
    assert.equal(verdict('feat(diagnostics): report a part body\n', [src]).ok, true);
    assert.equal(verdict('refactor(cuts): one clock\n', [src]).ok, true);
    assert.equal(verdict('perf(shadow): one fewer slice\n', [src]).ok, true);
});

test('a behaviour type over checks only is refused, and the message says what to use', () => {
    const result = verdict('fix(checks): compare the pixels the decoration owns\n', [check, flow]);
    assert.equal(result.ok, false);
    assert.equal(result.problems.length, 1);
    assert.match(result.problems[0], /claims the extension behaves differently/);
    assert.match(result.problems[0], /A check is test\(\.\.\.\)/);
    assert.match(result.problems[0], new RegExp(check));
});

test('generated and translated files are not product source', () => {
    assert.equal(verdict('fix(style): follow upstream\n', [generated, catalogue]).ok, false);
});

test('the types that make no behaviour claim pass over any paths', () => {
    for (const type of ['test', 'ci', 'build', 'chore', 'docs', 'style']) {
        assert.equal(verdict(`${type}(checks): tidy\n`, [check, flow, doc]).ok, true, type);
    }
});

test('a chore sweep of src/ is not a behaviour claim either', () => {
    assert.equal(verdict('chore(comments): read every comment against the line rule\n', [src]).ok, true);
});

test('an unknown type is refused by name', () => {
    const result = verdict('fx(clip): typo\n', [src]);
    assert.equal(result.ok, false);
    assert.match(result.problems[0], /unknown type "fx"/);
});

test('a subject with no type is refused; a merge, fixup or revert is not this rule', () => {
    assert.equal(verdict('compare the pixels the decoration owns\n', [src]).ok, false);
    assert.equal(verdict('Merge branch master into fix/x\n', [src]).skipped, 'no type of its own');
    assert.equal(verdict('fixup! feat(checks): read the cut\n', [check]).ok, true);
    assert.equal(verdict('Revert "fix(clip): fold the phase"\n', [check]).ok, true);
});

test('nothing staged is named rather than read as an empty commit', () => {
    const result = verdict('fix(clip): fold the phase\n', []);
    assert.equal(result.ok, false);
    assert.match(result.problems[0], /\(nothing staged\)/);
});
