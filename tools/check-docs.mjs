#!/usr/bin/env node
/**
 * What a document claims about this repository that a machine can settle:
 * a path it names exists, a script it tells you to run is a script, the tables that enumerate the
 * tree list every entry, and two READMEs that are one text in two languages carry the same URLs,
 * commands and assets.
 *
 * The first pair came out of the pre-release audit, where both were checked by hand for one release.
 * A second hand-check is the signal to make it mechanical, so this is that: the audit keeps the
 * sentences a machine cannot read, and this keeps the references honest.
 *
 * The other pair is the same argument one level down. A table of modules or documents is a list a
 * new file silently joins - `docs/architecture.md` had already lost two modules when this check was
 * written - and a translation is a copy nothing used to compare. Adding an entry is the decision;
 * this notices when the tree moved and the table did not.
 */

import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// A real Markdown parser and GitHub's own slugger. The hand-rolled fence and anchor rules were the
// source of four review findings in a row - nested fences, tilde fences, non-ASCII headings - and a
// parser that implements the format is cheaper than learning its edge cases one report at a time.
import MarkdownIt from 'markdown-it';
import GithubSlugger from 'github-slugger';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const markdown = new MarkdownIt();

/**
 * Paths the documents may name: the two trees this repository ships and reads, plus the mirror.
 *
 * `src/` is also how the prose writes a path inside Mutter's own tree (`src/x11/window-x11.c`), and
 * that one is a claim about upstream, not about this repository. The first segment decides: if
 * `src/<dir>` is not a directory here, the document is naming someone else's tree.
 */
const EXTENSIONS = 'js|mjs|sh|py|json|xml|c|h|md';
const FILE_PATTERN = new RegExp(
    `\`((?:src|tools|vendor)\\/[A-Za-z0-9_./-]+\\.(?:${EXTENSIONS}))\``, 'g');

/** Directories under `src/`: a bare `lib/x.js` in prose is a path in this tree, unprefixed. */
function srcDirectories(root) {
    const src = path.join(root, 'src');
    if (!existsSync(src))
        return [];
    return readdirSync(src).filter(entry => statSync(path.join(src, entry)).isDirectory());
}

const OUR_TREES = ['tools', 'vendor'];

function isOurs(relative, root) {
    const [first] = relative.split('/');
    if (OUR_TREES.includes(first))
        return true;
    const [top, second] = relative.split('/');
    return statSync(path.join(root, top, second), {throwIfNoEntry: false}) !== undefined;
}
const SCRIPT_PATTERN = /pnpm run ([a-z0-9:-]+)/g;

function* markdownFiles(dir) {
    for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory())
            yield* markdownFiles(full);
        else if (entry.endsWith('.md'))
            yield full;
    }
}

/** Every document this repository ships or works by, skipping anything vendored. */
export function documents(root = ROOT) {
    const found = [];
    for (const entry of readdirSync(root)) {
        if (entry.endsWith('.md'))
            found.push(path.join(root, entry));
    }
    for (const dir of ['docs']) {
        const full = path.join(root, dir);
        if (existsSync(full))
            found.push(...markdownFiles(full));
    }
    return found;
}

/** Paths a text names that are not there; `exists` is injected so a test can answer for it. */
export function missingPaths(text, {root = ROOT, exists} = {}) {
    const probe = exists ?? (relative => existsSync(path.join(root, relative)));
    const source = String(text ?? '');

    const named = [...source.matchAll(FILE_PATTERN)].map(match => match[1]);
    // A table row writes `lib/cornerProbe.js`, not `src/lib/cornerProbe.js`.
    const bare = new RegExp(`\`((?:${srcDirectories(root).join('|')})/[A-Za-z0-9_./-]+\\.(?:${EXTENSIONS}))\``, 'g');
    for (const match of source.matchAll(bare))
        named.push(`src/${match[1]}`);

    const missing = new Set();
    for (const relative of named) {
        if (!isOurs(relative, root))
            continue;
        if (!probe(relative))
            missing.add(relative);
    }
    return [...missing];
}

/** The text a heading renders to: text and inline code, an image's alt text. */
function inlineText(token) {
    const parts = [];
    for (const child of token?.children ?? []) {
        if (child.type === 'text' || child.type === 'code_inline')
            parts.push(child.content);
        else if (child.type === 'image')
            parts.push(child.alt ?? '');
    }
    return parts.join('');
}

/** GitHub's heading anchor, by the library GitHub's own tooling uses. */
export function anchorOf(heading) {
    const source = String(heading).trim().replace(/^#+\s*/, '');
    const inline = markdown.parseInline(source, {})[0];
    return new GithubSlugger().slug(inlineText(inline));
}

/** The anchors a document offers, in order; a repeated heading takes `-1`, `-2`, as GitHub does. */
export function anchorsOf(text) {
    const tokens = markdown.parse(String(text ?? ''), {});
    const slugger = new GithubSlugger();
    const anchors = new Set();
    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].type === 'heading_open' && tokens[i + 1]?.type === 'inline')
            anchors.add(slugger.slug(inlineText(tokens[i + 1])));
    }
    return anchors;
}

const decoded = target => {
    try {
        return decodeURIComponent(target);
    } catch {
        return target;
    }
};

/** Every link and image destination a document names, as the parser reads them. */
export function linkTargets(text) {
    const targets = [];
    const walk = tokens => {
        for (const token of tokens) {
            if (token.type === 'link_open')
                targets.push(token.attrGet('href'));
            else if (token.type === 'image')
                targets.push(token.attrGet('src'));
            if (token.children)
                walk(token.children);
        }
    };
    walk(markdown.parse(String(text ?? ''), {}));
    return targets.filter(Boolean);
}

/**
 * Relative Markdown links that lead nowhere: a target file that is gone, or an `#anchor` no heading
 * in it carries. A reader navigates by them, and no other check read them.
 */
export function missingLinks(text, {file, root = ROOT, exists, read} = {}) {
    const source = String(text ?? '');
    const probe = exists ?? (relative => existsSync(path.join(root, relative)));
    const reader = read ?? (relative => readFileSync(path.join(root, relative), 'utf8'));
    const missing = [];
    for (const raw of linkTargets(source)) {
        // The parser percent-encodes a non-ASCII destination; anchors and paths are compared decoded.
        const target = decoded(raw);
        if (/^[a-z][a-z0-9+.-]*:/i.test(target))
            continue;
        // A same-document anchor is a claim about this document's own headings.
        if (target.startsWith('#')) {
            const anchor = target.slice(1);
            if (anchor && !anchorsOf(source).has(anchor))
                missing.push(`${target}: no heading in ${file} has that anchor`);
            continue;
        }
        const [relative, anchor] = target.split('#');
        if (!relative)
            continue;
        const joined = path.join(path.dirname(file), relative);
        if (!probe(joined)) {
            missing.push(`${target}: ${joined} is not there`);
            continue;
        }
        if (anchor && relative.endsWith('.md')) {
            const anchors = anchorsOf(reader(joined));
            if (!anchors.has(anchor))
                missing.push(`${target}: no heading in ${joined} has that anchor`);
        }
    }
    return missing;
}

/** Which reader a document is written for: `docs/` is developer documentation, the READMEs are user. */
export function expectedAudience(relative) {
    const name = relative.split(path.sep).join('/');
    if (name === 'README.md' || name === 'README.zh-CN.md')
        return 'user';
    if (name.startsWith('docs/'))
        return 'developer';
    return null;
}

/** A document must open with the audience it is written for, so the split is a fact, not a habit. */
export function audienceProblems(relative, text) {
    const expected = expectedAudience(relative);
    if (!expected)
        return [];
    const found = /^\s*<!--\s*audience:\s*(user|developer)\s*-->/.exec(String(text ?? ''));
    if (!found)
        return [`${relative}: no audience marker; start with "<!-- audience: ${expected} -->"`];
    if (found[1] !== expected)
        return [`${relative}: marked ${found[1]}, but ${expected === 'user' ? 'READMEs' : 'docs/'} are ${expected}`];
    return [];
}

/** Scripts a text tells you to run that `package.json` does not define. */
export function unknownScripts(text, scripts) {
    const unknown = new Set();
    for (const match of String(text ?? '').matchAll(SCRIPT_PATTERN)) {
        if (!scripts.has(match[1]))
            unknown.add(match[1]);
    }
    return [...unknown];
}

/** The body of a `## <name>` section, up to the next `##` heading. Empty when absent. */
function sectionOf(text, name) {
    const heading = new RegExp(`^## ${name}$`, 'm');
    const start = String(text ?? '').search(heading);
    if (start < 0)
        return '';
    const rest = String(text).slice(start).replace(heading, '');
    const end = rest.search(/^## /m);
    return end < 0 ? rest : rest.slice(0, end);
}

/** Modules `docs/architecture.md`'s Modules table lists, `src/`-relative. `*` is a file-name glob. */
export function listedModules(text) {
    return [...sectionOf(text, 'Modules').matchAll(/^\| `([^`]+)` \|/gm)].map(match => match[1].trim());
}

/** Module paths under `src/`, generated ones included: the Modules table covers them by a wildcard. */
export function moduleFiles(root = ROOT) {
    const src = path.join(root, 'src');
    if (!existsSync(src))
        return [];
    const found = [];
    for (const entry of readdirSync(src, {recursive: true, withFileTypes: true})) {
        if (!entry.isFile() || !entry.name.endsWith('.js'))
            continue;
        found.push(path.relative(src, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
    }
    return found;
}

/**
 * A table entry as a matcher: `lib/x.js` is that path, and `*.generated.js` is that file name in any
 * directory - the row the build artifacts share.
 */
const globToRegExp = pattern => {
    const literal = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*');
    // A row without a slash is a file name at any depth: `*.generated.js` covers where a generator
    // puts its output, not only the first directory under src/.
    return new RegExp(`^${pattern.includes('/') ? literal : `(?:.+/)?${literal}`}$`);
};

/** Modules of `src/` the table does not name, in either direction. */
export function undocumentedModules(modules, listed) {
    const exact = new Set(listed.filter(entry => !entry.includes('*')));
    const globs = listed.filter(entry => entry.includes('*')).map(globToRegExp);
    const problems = [];
    for (const module of modules) {
        if (!exact.has(module) && !globs.some(glob => glob.test(module)))
            problems.push(`${module}: no row in the Modules table of docs/architecture.md`);
    }
    for (const entry of exact) {
        if (!modules.includes(entry))
            problems.push(`${entry}: listed in the Modules table, but no such module under src/`);
    }
    return problems;
}

/** Documents the `## Documents` table of `docs/development.md` links, as bare file names. */
export function linkedDocuments(text) {
    return [...sectionOf(text, 'Documents').matchAll(/\]\(([A-Za-z0-9_./-]+\.md)\)/g)]
        .map(match => match[1].replace(/^\.\//, ''));
}

/** Documents under docs/ the table does not link; `except` is the file the table lives in. */
export function undocumentedDocs(present, linked, {except = []} = {}) {
    const problems = [];
    for (const file of present) {
        if (!except.includes(file) && !linked.includes(file))
            problems.push(`${file}: no row in the Documents table of docs/development.md`);
    }
    for (const file of linked) {
        if (!present.includes(file))
            problems.push(`${file}: linked by the Documents table, but not in docs/`);
    }
    return problems;
}

/**
 * What one of a pair of READMEs carries and the other does not: URLs, fenced commands, inline code
 * and local assets. The prose is each language's; these are the parts that are the same text.
 */
export function translationDrift(english, translated) {
    const parts = source => {
        const text = String(source ?? '');
        const tokens = markdown.parse(text, {});
        const fences = new Set();
        const inline = new Set();
        const images = new Set();
        const urls = new Set([...text.matchAll(/https?:\/\/[^\s)\]"'<>]+/g)]
            .map(match => match[0].replace(/[.,:]+$/, '')));
        for (const token of tokens) {
            if (token.type === 'fence' || token.type === 'code_block')
                fences.add(token.content.trim());
            for (const child of token.children ?? []) {
                if (child.type === 'code_inline')
                    inline.add(child.content);
                else if (child.type === 'link_open' && /^https?:/.test(child.attrGet('href') ?? ''))
                    urls.add(child.attrGet('href'));
                else if (child.type === 'image')
                    images.add(child.attrGet('src'));
            }
        }
        // HTML named the local assets before the markdown did; both forms count.
        const html = [...text.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1]);
        const assets = new Set([...images, ...html].filter(target => !/^https?:/.test(target)));
        return {urls, fences, inline, assets};
    };
    const a = parts(english);
    const b = parts(translated);
    const drift = [];
    for (const kind of ['urls', 'fences', 'inline', 'assets']) {
        for (const value of a[kind]) {
            if (!b[kind].has(value))
                drift.push(`${kind}: README.zh-CN.md is missing ${JSON.stringify(value)}`);
        }
        for (const value of b[kind]) {
            if (!a[kind].has(value))
                drift.push(`${kind}: README.md is missing ${JSON.stringify(value)}`);
        }
    }
    return drift;
}

/** A document's text, or null when this tree does not ship it. */
function readDocument(relative) {
    const file = path.join(ROOT, relative);
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

function main() {
    const scripts = new Set(Object.keys(JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts));
    const problems = [];
    for (const file of documents()) {
        const text = readFileSync(file, 'utf8');
        const where = path.relative(ROOT, file);
        for (const missing of missingPaths(text))
            problems.push(`${where}: names ${missing}, which does not exist`);
        for (const unknown of unknownScripts(text, scripts))
            problems.push(`${where}: says "pnpm run ${unknown}", which is not a script`);
        for (const missing of missingLinks(text, {file: path.relative(ROOT, file)}))
            problems.push(`${where}: link ${missing}`);
        for (const problem of audienceProblems(where, text))
            problems.push(problem);
    }

    const architecture = readDocument('docs/architecture.md');
    if (architecture !== null) {
        for (const problem of undocumentedModules(moduleFiles(), listedModules(architecture)))
            problems.push(`docs/architecture.md: ${problem}`);
    }

    const development = readDocument('docs/development.md');
    if (development !== null) {
        const present = readdirSync(path.join(ROOT, 'docs')).filter(entry => entry.endsWith('.md'));
        for (const problem of undocumentedDocs(present, linkedDocuments(development), {except: ['development.md']}))
            problems.push(`docs/development.md: ${problem}`);
    }

    const english = readDocument('README.md');
    const chinese = readDocument('README.zh-CN.md');
    if (english !== null && chinese !== null) {
        for (const problem of translationDrift(english, chinese))
            problems.push(`README: ${problem}`);
    }

    for (const problem of problems)
        console.error(`[check-docs] ${problem}`);
    process.exitCode = problems.length > 0 ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    main();
