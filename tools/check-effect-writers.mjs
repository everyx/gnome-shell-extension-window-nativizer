#!/usr/bin/env node
/**
 * check-effect-writers.mjs - The clip effect's `enabled` flag has three owners and one writer.
 *
 * The paint (`_suspended`), the allocation clock (`_hasArea`) and the overview (`_wanted`) each have a
 * reason to want the flag; each sets its own input and `_applyEnabled()` merges them. A second
 * `set_enabled` call inside `clipEffect.js` is a clock writing the flag directly, and that is exactly
 * how an adversarial pass on this change found a pass re-enabling a clip the allocation clock had just
 * taken out - the merge held, the writer bypassed it.
 *
 * `lib/targetRebuild.js` cycles the flag on purpose (freeing an offscreen target's density) and ends
 * on `_applyEnabled()`, so it is out of scope here: the rule is about the effect, not about every
 * caller of `Clutter.ActorMeta.set_enabled`.
 *
 * Usage: node tools/check-effect-writers.mjs
 */

import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EFFECT = 'src/effects/clipEffect.js';
const OWNER = '_applyEnabled';

const lines = readFileSync(path.join(ROOT, EFFECT), 'utf8').split('\n');
const ownerStart = lines.findIndex(line => line.includes(`${OWNER}() {`));
if (ownerStart < 0) {
    console.error(`check-effect-writers: ${EFFECT} has no ${OWNER}(); the flag has no single writer`);
    process.exit(1);
}
// The method body ends at the next line that closes it at the same indentation.
const indent = lines[ownerStart].match(/^\s*/)[0];
const ownerEnd = lines.findIndex((line, index) =>
    index > ownerStart && line === `${indent}}`);
if (ownerEnd < 0) {
    console.error(`check-effect-writers: ${EFFECT}: could not find the end of ${OWNER}()`);
    process.exit(1);
}

const writes = [];
lines.forEach((line, index) => {
    if (!/set_enabled\s*\(/.test(line) || line.trimStart().startsWith('*'))
        return;
    writes.push({line: index + 1, inside: index > ownerStart && index < ownerEnd, text: line.trim()});
});

const strays = writes.filter(write => !write.inside);
if (strays.length) {
    for (const stray of strays) {
        console.error(`check-effect-writers: ${EFFECT}:${stray.line} writes the flag outside ${OWNER}(): ` +
            `${stray.text}`);
    }
    console.error('check-effect-writers: set the input (setWanted / setPaintedArea / resume / _suspend) ' +
        'and let the merge decide; a clock that writes the flag can override another clock\'s reason.');
    process.exit(1);
}
console.log(`[check-effect-writers] OK: ${writes.length} write(s) of the flag, all inside ${OWNER}().`);
