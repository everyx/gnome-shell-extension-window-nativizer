#!/usr/bin/env node
/**
 * check-effect-writers.mjs - The clip effect's `enabled` flag has three owners and one writer.
 *
 * The paint (`_suspended`), the allocation clock (`_hasArea`) and the overview (`_wanted`) each have a
 * reason to want the flag; each sets its own input, and `_applyEnabled()` merges them into the one write.
 * Anything else that writes it inside `clipEffect.js` is a clock bypassing the merge, which is exactly
 * how an adversarial pass on this change found a pass re-enabling a clip the allocation clock had just
 * taken out.
 *
 * This reads the tree with `espree`, not the text: the first version matched source lines, so a comment
 * or a log string mentioning `set_enabled` failed it while `this['enabled'] = true` and `Reflect.set`
 * slipped past - the cost `docs/development.md` § *A check that reads code reads syntax, not text*
 * predicts. A write is a member expression the code assigns to, calls, increments, or hands to
 * `Reflect.set`, and the merge is the only method whose body may contain one of those - the forms this
 * codebase writes in, not every form that could exist: an indirect call or an `Object.assign(this,
 * {enabled})` would slip past, and catching those is review's job rather than this parser's.
 *
 * `lib/targetRebuild.js` cycles the flag on purpose, to free an offscreen target's density, and its last
 * line merges again; this rule is about the effect, not about every caller of the Clutter method.
 *
 * Usage:
 *   node tools/check-effect-writers.mjs [file]     # default: src/effects/clipEffect.js
 */

import {readFileSync} from 'node:fs';
import {parse} from 'espree';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = '_applyEnabled';
const file = process.argv[2] ?? path.join(ROOT, 'src', 'effects', 'clipEffect.js');

const source = readFileSync(file, 'utf8');
const tree = parse(source, {ecmaVersion: 'latest', sourceType: 'module', loc: true, range: true});

/** The name a key or a member access carries, whether it was written `.x`, `['x']` or `["x"]`. */
function nameOf(node) {
    if (node.computed)
        return node.property?.type === 'Literal' ? String(node.property.value) : null;
    const target = node.property ?? node.key;
    return target?.type === 'Identifier' ? target.name : null;
}

/** @returns {string|null} what this node does to the flag, if anything */
function writeOf(node) {
    if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression')
        return nameOf(node.left) === 'enabled' ? 'assignment' : null;
    if (node.type === 'UpdateExpression' && node.argument.type === 'MemberExpression')
        return nameOf(node.argument) === 'enabled' ? 'update' : null;
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression')
        return null;
    const name = nameOf(node.callee);
    if (name === 'set_enabled')
        return 'set_enabled()';
    // `Reflect.set (this, 'enabled', value)` is the property setter wearing another name.
    if (name === 'set' && node.callee.object.type === 'Identifier' &&
        node.callee.object.name === 'Reflect' && node.arguments[1]?.type === 'Literal' &&
        String(node.arguments[1].value) === 'enabled')
        return 'Reflect.set()';
    return null;
}

/** Walks the tree without a dependency; every node carries `loc`, which is what a report needs. */
function* walk(node) {
    if (!node || typeof node !== 'object')
        return;
    if (Array.isArray(node)) {
        for (const child of node)
            yield* walk(child);
        return;
    }
    if (typeof node.type === 'string')
        yield node;
    for (const [key, value] of Object.entries(node)) {
        if (key === 'loc' || key === 'range')
            continue;
        yield* walk(value);
    }
}

const owner = [...walk(tree)].find(node =>
    node.type === 'MethodDefinition' && nameOf({computed: node.computed, key: node.key}) === OWNER);
if (!owner) {
    console.error(`check-effect-writers: ${file} has no ${OWNER}(); the flag has no single writer`);
    process.exit(1);
}

const [from, to] = owner.value.range;
const strays = [];
let inside = 0;
for (const node of walk(tree)) {
    const write = writeOf(node);
    if (!write)
        continue;
    if (node.range[0] >= from && node.range[1] <= to)
        inside++;
    else
        strays.push({write, line: node.loc.start.line});
}

if (strays.length) {
    for (const stray of strays)
        console.error(`check-effect-writers: ${file}:${stray.line} writes the flag outside ${OWNER()} ` +
            `(${stray.write})`);
    console.error('check-effect-writers: set an input (setWanted / setPaintedArea / resume / _suspend) ' +
        "and let the merge decide; a clock that writes the flag can override another clock's reason.");
    process.exit(1);
}
console.log(`[check-effect-writers] OK: ${inside} write(s) of the flag, all inside ${OWNER}().`);
