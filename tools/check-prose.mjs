#!/usr/bin/env node
/**
 * check-prose.mjs - the house prose rules that are lexical enough to hold, in the documents a
 * reader actually reads: one aside marker, ranges only between numbers, and British spelling.
 *
 * They used to be a table in `docs/development.md` and, when this check was written, the tree had
 * already drifted from it: one em dash in `README.md`, seven American spellings across `docs/`.
 * A rule with no reader rots exactly where nobody looks, which is the argument every other check in
 * this repository makes. What is left in the document is the part no grep decides - why one marker
 * rather than three, and which word names which layer.
 *
 * The code spans, URLs, HTML attributes and fenced blocks are stripped first: `color-scheme`,
 * `-st-accent-color`, `gnome-control-center` and `align="center"` are the upstream's spelling, not
 * this tree's, and a check that flagged them would teach the tree to work around it.
 *
 * Usage: node tools/check-prose.mjs
 */

import {readFileSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

// The code-block boundaries come from a real parser: a four-backtick fence may contain three-backtick
// lines, and a hand-rolled toggle read that as the end of the block.
import MarkdownIt from 'markdown-it';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const markdown = new MarkdownIt();

/** The 0-based lines a document spends on fenced or indented code. */
function codeLines(text) {
    const lines = new Set();
    for (const token of markdown.parse(String(text ?? ''), {})) {
        if ((token.type === 'fence' || token.type === 'code_block') && token.map) {
            const [start, end] = token.map;
            for (let index = start; index < end; index++)
                lines.add(index);
        }
    }
    return lines;
}

/** American spellings this tree does not use, and the British form that replaces each. */
const SPELLINGS = {
    color: 'colour',
    colors: 'colours',
    colored: 'coloured',
    behavior: 'behaviour',
    behaviors: 'behaviours',
    center: 'centre',
    centers: 'centres',
    centered: 'centred',
    centering: 'centring',
    canceled: 'cancelled',
    canceling: 'cancelling',
    normalize: 'normalise',
    normalized: 'normalised',
    normalization: 'normalisation',
    organize: 'organise',
    organized: 'organised',
    initialize: 'initialise',
    initialized: 'initialised',
    initialization: 'initialisation',
    optimize: 'optimise',
    optimized: 'optimised',
    analyze: 'analyse',
    analyzed: 'analysed',
    gray: 'grey',
    modeling: 'modelling',
};

/**
 * The line as a reader reads it: everything a machine or an upstream wrote is dropped, so only the
 * prose this tree owns can fail.
 */
export function proseOf(line) {
    return String(line ?? '')
        .replace(/`[^`]*`/g, '')
        .replace(/\]\([^)]*\)/g, ']')
        .replace(/https?:\/\/[^\s)<>"']+/g, '')
        .replace(/<[^>]+>/g, '');
}

/** Every violation on a prose line: an em dash, an en dash outside a range, an American spelling. */
export function lineViolations(line) {
    const prose = proseOf(line);
    const found = [];
    if (prose.includes('\u2014'))
        found.push('em dash: use " - " for an aside');
    for (const match of prose.matchAll(/\u2013/g)) {
        const before = prose[match.index - 1];
        const after = prose[match.index + 1];
        if (!/\d/.test(before ?? '') || !/\d/.test(after ?? ''))
            found.push('en dash: use it only between numbers, as in 50\u201351');
    }
    for (const match of prose.matchAll(/[A-Za-z]+/g)) {
        const word = match[0].toLowerCase();
        if (Object.hasOwn(SPELLINGS, word)) {
            const replacement = SPELLINGS[word];
            found.push(`"${match[0]}": write "${replacement}"`);
        }
    }
    return found;
}

/** Every violation in a document, skipping fenced blocks and the language that is not English. */
export function documentViolations(text) {
    const source = String(text ?? '');
    const code = codeLines(source);
    const found = [];
    source.split('\n').forEach((line, index) => {
        if (code.has(index))
            return;
        // A heading named after an API entry id (`## st_system_color_scheme`) is the id's spelling,
        // checked against tools/shell-api.json by gen-shell-api; only prose headings are ours.
        if (/^#+ /.test(line) && line.includes('_'))
            return;
        for (const problem of lineViolations(line))
            found.push(`${index + 1}: ${problem}`);
    });
    return found;
}

function englishDocuments(root) {
    const files = [path.join(root, 'README.md')];
    for (const entry of readdirSync(path.join(root, 'docs'))) {
        if (entry.endsWith('.md'))
            files.push(path.join(root, 'docs', entry));
    }
    return files;
}

function main() {
    const problems = [];
    for (const file of englishDocuments(ROOT)) {
        for (const problem of documentViolations(readFileSync(file, 'utf8')))
            problems.push(`${path.relative(ROOT, file)}:${problem}`);
    }
    for (const problem of problems)
        console.error(`[check-prose] ${problem}`);
    process.exitCode = problems.length > 0 ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    main();
