/**
 * check-commit-msg.mjs - the type/path rule, as the cases that decide it.
 * Run: pnpm run test:tools
 */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {verdict, isProductSource} from './check-commit-msg.mjs';

const CHECKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-commit-msg.mjs');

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

/** A throwaway repository, so `--amend` can be driven end to end rather than described. */
function tempRepo({files = {'src/clip.js': 'export const clip = 1;\n'}, message = 'feat(clip): start'} = {}) {
    const dir = mkdtempSync(path.join(tmpdir(), 'wn-commit-'));
    const git = (...args) => execFileSync('git', args, {
        cwd: dir, stdio: 'pipe', env: {...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b',
            GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b'},
    });
    git('init', '--quiet');
    for (const [name, body] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, name)), {recursive: true});
        writeFileSync(path.join(dir, name), body);
    }
    git('add', '-A');
    git('commit', '--quiet', '-m', message);
    return {dir, git};
}

/** Runs a test body against a throwaway repository and removes it, whatever the body does. */
function inRepo(body, options) {
    const repo = tempRepo(options);
    try {
        body(repo);
    } finally {
        rmSync(repo.dir, {recursive: true, force: true});
    }
}

/** Runs the checker the way the commit-msg hook does, with `amend` set as git sets it. */
function checkIn(dir, message, {amend = false} = {}) {
    const file = path.join(dir, 'MSG');
    writeFileSync(file, message);
    try {
        execFileSync('node', [CHECKER, file], {
            cwd: dir, stdio: 'pipe',
            env: {...process.env, GIT_REFLOG_ACTION: amend ? 'commit (amend)' : 'commit'},
        });
        return 0;
    } catch (error) {
        return error.status ?? 1;
    }
}

test('an amend is judged by the commit it produces, not by the delta it folds in', () => {
    inRepo(({dir, git}) => {
        mkdirSync(path.join(dir, 'docs'), {recursive: true});
        writeFileSync(path.join(dir, 'docs', 'note.md'), 'prose\n');
        git('add', '-A');

        // The staged delta is docs-only; the commit being amended carries src/. That is the blind spot
        // the old checker had, and it refused exactly this.
        assert.equal(checkIn(dir, 'feat(clip): start again\n', {amend: true}), 0);
        // A plain commit over the same index is still judged by its delta.
        assert.equal(checkIn(dir, 'fix(clip): start again\n'), 1);
    });
});

test('an amend whose produced commit has no product path is still refused', () => {
    inRepo(({dir, git}) => {
        git('checkout', '--quiet', '-b', 'docs', 'HEAD');
        writeFileSync(path.join(dir, 'README.md'), 'prose\n');
        git('add', '-A');
        git('commit', '--quiet', '-m', 'docs: readme');

        writeFileSync(path.join(dir, 'README.md'), 'more prose\n');
        git('add', '-A');
        assert.equal(checkIn(dir, 'fix(clip): readme typo\n', {amend: true}), 1);
    });
});

test('an amend of a root commit is read against the empty tree', () => {
    // The only case the empty tree is for: no parent is recorded. A root commit carrying src/ and
    // gaining documentation is still a behaviour commit.
    inRepo(({dir, git}) => {
        writeFileSync(path.join(dir, 'README.md'), 'prose\n');
        git('add', '-A');
        assert.equal(checkIn(dir, 'feat(clip): first commit\n', {amend: true}), 0);
    });
});

test('an amend of a root commit that carries only docs is refused', () => {
    inRepo(({dir, git}) => {
        writeFileSync(path.join(dir, 'README.md'), 'more prose\n');
        git('add', '-A');
        assert.equal(checkIn(dir, 'fix(clip): readme typo\n', {amend: true}), 1);
    }, {files: {'README.md': 'prose\n'}, message: 'docs: readme'});
});

test('a parent this clone cannot read is an error, not the empty tree', () => {
    // A commit whose parent object is absent: history walks fail or hide the parent, `cat-file` still
    // shows the `parent` line, and `HEAD^` cannot be diffed. Falling back to the empty tree would
    // count every tracked file as added - which is how a docs-only `fix` amend would pass.
    inRepo(({dir, git}) => {
        const parent = git('rev-parse', 'HEAD').toString().trim();
        writeFileSync(path.join(dir, 'README.md'), 'prose\n');
        git('add', '-A');
        git('commit', '--quiet', '-m', 'docs: two');
        rmSync(path.join(dir, '.git', 'objects', parent.slice(0, 2), parent.slice(2)));
        writeFileSync(path.join(dir, 'NOTE.md'), 'more prose\n');
        git('add', '-A');

        // Exit 2: the question is unanswerable here, so the commit must not be waved through.
        assert.equal(checkIn(dir, 'feat(clip): unreadable history\n', {amend: true}), 2);
    });
});
