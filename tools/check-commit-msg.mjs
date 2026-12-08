#!/usr/bin/env node
/**
 * check-commit-msg.mjs - A subject's type is a claim about what changed, and the paths are what
 * settle it.
 *
 * `fix`, `feat`, `refactor` and `perf` all say the extension behaves differently, and release-please
 * turns exactly those into a user-facing changelog entry. A check repaired under `tools/` is not that
 * claim, and it has landed in a release's Bug Fixes list twice - `**checks:** wait for the subjects to
 * be above the backdrop` (fee7e79) and `**checks:** compare the pixels the decoration owns` (77178fc),
 * both in 0.14.0's changelog, neither of them anything a user of the extension can observe.
 *
 * So this reads the staged paths against the subject:
 *
 *   fix / feat / refactor / perf   at least one product path under `src/`, which is `src/**` except
 *                                  `src/locale/**` (generated catalogues) and `*.generated.js|mjs`
 *                                  (code generated from a vendored upstream). Mixed commits pass -
 *                                  src plus its specs and docs is the normal shape here.
 *   test / ci / build / chore / docs / style
 *                                  no claim about behaviour, nothing to check. A change that is only
 *                                  a check, a workflow, packaging, prose or formatting belongs here.
 *
 * The rule is one-directional on purpose: a `chore` sweep of comments inside `src/` and a `docs` line
 * that happens to sit in a JS file are both legitimate, so it constrains the types that claim
 * behaviour rather than the paths that carry the others.
 *
 * An `--amend` is judged by the commit it would produce, not by the delta it stages: `git diff
 * --cached` holds only the edits being folded in, so a `fix(clip)` commit that gains a paragraph of
 * documentation would look like a docs-only commit and be refused. `GIT_REFLOG_ACTION` carries
 * `"commit (amend)"` for exactly that case, and the produced commit is the index against the parent
 * HEAD records - against the empty tree only when there is no parent at all, and an unreadable parent
 * is an error rather than a root commit.
 *
 * Usage:
 *   node tools/check-commit-msg.mjs <message-file>   # the commit-msg hook: staged paths against it
 *   node tools/check-commit-msg.mjs --last           # by hand, against HEAD
 */

import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export const BEHAVIOUR_TYPES = ['feat', 'fix', 'refactor', 'perf'];
export const KNOWN_TYPES = ['feat', 'fix', 'docs', 'test', 'refactor', 'perf', 'ci', 'build', 'chore', 'style'];

/** `type`, `type(scope)`, `type!:` and `type(scope)!:` - the shapes release-please reads. */
const SUBJECT = /^([a-z]+)(?:\(([^)]+)\))?!?: /;
/** No type in front of it: a merge, a fixup during a rebase, or a revert nothing can re-derive. */
const UNTYPED = /^(Merge |Revert "|fixup! |squash! |amend! )/;

/** A path whose change a user of the extension can observe. */
export function isProductSource(path) {
    if (!path.startsWith('src/'))
        return false;
    if (path.startsWith('src/locale/'))
        return false;
    return !/\.generated\.(js|mjs)$/.test(path);
}

/**
 * What one message claims against the paths it carries.
 * @param {string} message - the whole commit message, subject first.
 * @param {string[]} paths - the paths the commit changes.
 * @returns {{ok: boolean, problems?: string[], skipped?: string}}
 */
export function verdict(message, paths) {
    const subject = (message.split('\n').find(line => line.trim()) ?? '').trim();
    if (UNTYPED.test(subject))
        return {ok: true, skipped: 'no type of its own'};
    const match = SUBJECT.exec(subject);
    if (!match)
        return {ok: false, problems: [`the subject does not start with a type: ${JSON.stringify(subject)}`]};
    const [, type, scope] = match;
    if (!KNOWN_TYPES.includes(type)) {
        return {ok: false, problems: [`unknown type ${JSON.stringify(type)}; known: ${KNOWN_TYPES.join(', ')}`]};
    }
    if (!BEHAVIOUR_TYPES.includes(type))
        return {ok: true};
    if (paths.some(isProductSource))
        return {ok: true};
    const named = paths.length ? paths.join(', ') : '(nothing staged)';
    return {
        ok: false,
        problems: [
            `${type}${scope ? `(${scope})` : ''} claims the extension behaves differently, and no product `
            + `path under src/ changed - staged: ${named}. A check is test(...), a workflow or hook is `
            + `ci(...), generated or packaging output is build(...)/chore(...), prose is docs(...).`,
        ],
    };
}

function stagedPaths() {
    try {
        return execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'],
            {encoding: 'utf8'}).split('\n').filter(Boolean);
    } catch (error) {
        return {error: String(error.message ?? error)};
    }
}

/** The empty tree, asked of git rather than hardcoded, so a SHA-256 repository works too. */
function emptyTree() {
    return execFileSync('git', ['hash-object', '-t', 'tree', '/dev/null'], {encoding: 'utf8'}).trim();
}

/**
 * The parent HEAD records, or null for a commit that really is a root.
 *
 * Read from the commit object, because every revision walk honours the shallow boundary and reports a
 * shallow HEAD as a root: `rev-list --parents` prints no parent there, while `cat-file` shows the line
 * the object carries. That is the difference between "this commit is the root" and "this clone cannot
 * read its parent" - and diffing the index against the empty tree in the second case counts every
 * tracked file as added, which would pass a docs-only `fix` amend.
 */
function headParent() {
    const object = execFileSync('git', ['cat-file', '-p', 'HEAD'], {encoding: 'utf8'});
    const line = object.split('\n').find(entry => entry.startsWith('parent '));
    return line ? line.slice('parent '.length).trim() : null;
}

/** The paths this amend would commit: the index against the parent of the commit it replaces. */
function amendedPaths() {
    try {
        const base = headParent() ?? emptyTree();
        return execFileSync('git', ['diff', '--cached', base, '--name-only', '--diff-filter=ACMR'],
            {encoding: 'utf8'}).split('\n').filter(Boolean);
    } catch (error) {
        // No fallback: a parent this clone cannot read is unanswerable, not a root commit.
        return {error: String(error.message ?? error)};
    }
}

function lastCommit() {
    try {
        const message = execFileSync('git', ['log', '-1', '--format=%B'], {encoding: 'utf8'});
        const paths = execFileSync('git', ['show', '--pretty=format:', '--name-only', 'HEAD'],
            {encoding: 'utf8'}).split('\n').filter(Boolean);
        return {message, paths};
    } catch (error) {
        return {error: String(error.message ?? error)};
    }
}

/** Runs only when this file is the executable, so a spec can import the two functions above. */
function main() {
const args = process.argv.slice(2);
let subject = null;
let paths = [];
if (args[0] === '--last') {
    const last = lastCommit();
    if (last.error) {
        console.error(`check-commit-msg: cannot read HEAD: ${last.error}`);
        process.exit(2);
    }
    subject = last.message;
    paths = last.paths;
} else if (args[0]) {
    try {
        subject = readFileSync(args[0], 'utf8');
    } catch (error) {
        console.error(`check-commit-msg: cannot read ${args[0]}: ${error.message}`);
        process.exit(2);
    }
    const amending = /\bamend\b/i.test(process.env.GIT_REFLOG_ACTION ?? '');
    const staged = amending ? amendedPaths() : stagedPaths();
    if (staged.error) {
        console.error(`check-commit-msg: cannot read the index: ${staged.error}`);
        process.exit(2);
    }
    paths = staged;
} else {
    console.error('usage: check-commit-msg.mjs <message-file> | --last');
    process.exit(2);
}

const result = verdict(subject, paths);
if (!result.ok) {
    for (const problem of result.problems)
        console.error(`check-commit-msg: ${problem}`);
}
process.exit(result.ok ? 0 : 1);
}

const executed = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (executed)
    main();
