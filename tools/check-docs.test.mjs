#!/usr/bin/env node
/** Tests for tools/check-docs.mjs: the two claims a document can be held to. */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {anchorOf, anchorsOf, audienceProblems, documents, expectedAudience, linkedDocuments, listedModules, missingLinks, missingPaths, translationDrift, undocumentedDocs, undocumentedModules, unknownScripts} from './check-docs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = path.join(ROOT, 'tools', 'check-docs.mjs');

test('reports a path in this tree that is not there', () => {
    const text = 'See `src/lib/nowhere.js` and `tools/also-nowhere.mjs`.';
    assert.deepEqual(missingPaths(text, {exists: () => false}).sort(),
        ['src/lib/nowhere.js', 'tools/also-nowhere.mjs']);
});

test('leaves a path alone when it names a directory this tree does not have', () => {
    // `src/x11/window-x11.c` is Mutter's tree written the way Mutter writes it: a claim about
    // upstream, whose evidence is the pointer, not a file here.
    assert.deepEqual(missingPaths('`src/x11/window-x11.c`', {exists: () => false}), []);
    // The same absence one level down *is* ours, and is reported.
    assert.deepEqual(missingPaths('`src/lib/nowhere.js`', {exists: () => false}), ['src/lib/nowhere.js']);
});

test('reports a script the package does not define', () => {
    const scripts = new Set(['lint', 'test:e2e']);
    assert.deepEqual(unknownScripts('run `pnpm run lint` then `pnpm run lint:ego`', scripts),
        ['lint:ego']);
});

test('the documents in this repository pass their own check', () => {
    const result = spawnSync(process.execPath, [CHECK], {encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    assert.ok(documents().length > 5, 'it should find the documents to check');
});

test('the Modules table must name every module, and each name must exist', () => {
    const listed = listedModules('## Modules\n| `lib/a.js` | x |\n| `*.generated.js` | y |\n## Next\n');
    assert.deepEqual(undocumentedModules(['lib/a.js', 'lib/b.js', 'lib/c.generated.js'], listed),
        ['lib/b.js: no row in the Modules table of docs/architecture.md']);
    assert.deepEqual(undocumentedModules(['lib/a.js'], ['lib/a.js', 'lib/gone.js']),
        ['lib/gone.js: listed in the Modules table, but no such module under src/']);
    // A slashless row is a file name at any depth, not only the first directory.
    assert.deepEqual(undocumentedModules(['lib/deep/a.generated.js'], ['*.generated.js']), []);
});

test('the Documents table must link every document, and each link must resolve', () => {
    const linked = linkedDocuments('## Documents\n| [a](a.md) | x |\n## Next\n');
    assert.deepEqual(undocumentedDocs(['a.md', 'b.md'], linked),
        ['b.md: no row in the Documents table of docs/development.md']);
    assert.deepEqual(undocumentedDocs(['a.md'], ['a.md', 'gone.md']),
        ['gone.md: linked by the Documents table, but not in docs/']);
    assert.deepEqual(undocumentedDocs(['a.md', 'development.md'], linked, {except: ['development.md']}), []);
});

test('a translation must carry the same URLs, commands, code spans and assets', () => {
    const english = 'See [x](https://a.example/b) and `pnpm run check`.\n```sh\npnpm install\n```\n<img src="assets/a.svg">\n![p](assets/p.webp)';
    const translated = '见 [x](https://a.example/b) 和 `pnpm run check`。\n```sh\npnpm install\n```\n<img src="assets/a.svg">\n![p](assets/p.webp)';
    assert.deepEqual(translationDrift(english, translated), []);
    // A tilde fence is a code block too, and its body is compared like a backtick one.
    assert.deepEqual(translationDrift('~~~sh\nx\n~~~', '~~~sh\ny\n~~~'),
        ['fences: README.zh-CN.md is missing "x"', 'fences: README.md is missing "y"']);
    assert.deepEqual(translationDrift(english, '见 `pnpm run check`。'), [
        'urls: README.zh-CN.md is missing "https://a.example/b"',
        'fences: README.zh-CN.md is missing "pnpm install"',
        'assets: README.zh-CN.md is missing "assets/p.webp"',
        'assets: README.zh-CN.md is missing "assets/a.svg"',
    ]);
});

test('an anchor is the heading GitHub makes', () => {
    assert.equal(anchorOf('## Effects: the rounded clip'), 'effects-the-rounded-clip');
    assert.deepEqual([...anchorsOf('## A\n## A\n')], ['a', 'a-1']);
    // Any script, not only ASCII: a Chinese heading must still anchor.
    assert.equal(anchorOf('## 中文标题'), '中文标题');
    assert.equal(anchorOf('## 中文标题 v2'), '中文标题-v2');
    assert.equal(anchorOf('## 中文，标题'), '中文标题');
    // GitHub's slugger leaves one hyphen per space, so the retired em dash leaves two.
    assert.equal(anchorOf('## 混合 heading — 标题'), '混合-heading--标题');
});

test('a heading inside a fenced block is not an anchor', () => {
    const text = '```markdown\n## Internal example\n```\n~~~\n## Not either\n~~~\n## Real\n';
    assert.deepEqual([...anchorsOf(text)], ['real']);
    // Four backticks open a fence that a three-backtick line does not close.
    const nested = '````markdown\n```js\n## Still code\n```\n````\n## Real\n';
    assert.deepEqual([...anchorsOf(nested)], ['real']);
});

test('a same-document anchor must name one of its own headings', () => {
    const text = '## Keep\n[x](#keep)\n[y](#gone)\n';
    assert.deepEqual(missingLinks(text, {file: 'docs/a.md', root: '/repo', exists: () => true, read: () => ''}),
        ['#gone: no heading in docs/a.md has that anchor']);

    const chinese = '## 中文标题\n[跳转](#中文标题)\n[坏](#不存在)\n';
    assert.deepEqual(missingLinks(chinese, {file: 'README.zh-CN.md', root: '/repo'}),
        ['#不存在: no heading in README.zh-CN.md has that anchor']);
});

test('a relative Markdown link must reach a file, and its anchor a heading', () => {
    const text = '[a](a.md) [b](missing.md) [c](a.md#gone) [d](https://example.org/x)';
    assert.deepEqual(missingLinks(text, {
        file: 'docs/development.md',
        root: '/repo',
        exists: relative => relative === 'docs/a.md',
        read: () => '## There\n',
    }), ['missing.md: docs/missing.md is not there', 'a.md#gone: no heading in docs/a.md has that anchor']);
});

test('a document declares the reader it is written for', () => {
    assert.equal(expectedAudience('docs/architecture.md'), 'developer');
    assert.equal(expectedAudience('README.zh-CN.md'), 'user');
    assert.equal(expectedAudience('CHANGELOG.md'), null);
    assert.equal(audienceProblems('docs/a.md', '# A').length, 1);
    assert.deepEqual(audienceProblems('docs/a.md', '<!-- audience: developer -->\n# A'), []);
    assert.match(audienceProblems('README.md', '<!-- audience: developer -->\n')[0], /marked developer/);
});
