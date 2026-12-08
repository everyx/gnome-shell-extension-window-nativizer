#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

tools/gen-code.sh --check
node tools/check-shell-version.mjs --check
node tools/check-upstream-mirrors.mjs --check
node tools/check-platform-boundary.mjs --check
node tools/check-spec-coverage.mjs
node tools/check-e2e-audit.mjs
node tools/check-effect-writers.mjs

# One authority for what an import specifier means. The boundary checker walks files; every judgement
# about a namespace belongs to tools/importRules.mjs, and a second copy of a namespace literal is how
# `gi://St?version=18` was shell-only for one rule and unknown for the other.
if grep -n "gi://" tools/check-platform-boundary.mjs | grep -v '^\s*[0-9]*:\s*\*'; then
    echo "[check-style] The boundary checker names a namespace: ask tools/importRules.mjs instead." >&2
    exit 1
fi
node tools/check-docs.mjs

# The documents' own lexical rules: one aside marker, numeric ranges only, British spelling. The
# source-side half is eslint (`slop/no-em-dash`) and the five greps below; prose had no reader at all.
node tools/check-prose.mjs

# One signal rule that is a grep: every signal the extension connects is torn down through
# src/lib/subscriptions.js, which holds the [object, id] pair that makes teardown possible. A
# hand-written disconnect is the shape that module replaced - connect-only sites (a widget's own
# children, a clone that dies with its handler) do not match, and do not need to be forced into it.
if grep -rn '\.disconnect(' src --include='*.js' \
        | grep -v 'src/lib/subscriptions.js' \
        | grep -vE '\.disconnect(All|Object)\('; then
    echo "[check-style] A signal is disconnected by hand: connect and tear down through lib/subscriptions.js." >&2
    exit 1
fi

# One rule that is a grep and has no other reader: outside the picker, the only actor that takes
# input is the resize band's strips. A new `reactive: true` is a new thing swallowing clicks, and
# `docs/decisions.md` D15 says it may not exist.
if grep -rn 'reactive: *true' src --include='*.js' \
        | grep -v 'src/lib/resizeBandActor.js' \
        | grep -v 'src/lib/inspector.js'; then
    echo "[check-style] An actor other than the band's strips takes input: say why in decisions.md first." >&2
    exit 1
fi

# Two comment rules that are greps rather than lint rules:
# EGO's R-SLOP-01/02, because TypeScript-style JSDoc is unusual in a GNOME extension, and the rule
# that a comment describes what is beside it - a `docs/` pointer would put one fact in two places.
if grep -rnE '@(param|returns)[[:space:]]*\{' src --include='*.js' | grep -v '\.generated\.js'; then
    echo "[check-style] TypeScript-style JSDoc in src: write plain prose and let the code carry types." >&2
    exit 1
fi
if grep -rnE '^[[:space:]]*(//|\*|/\*)' src --include='*.js' \
        | grep -v '\.generated\.js' | grep -E 'docs/|\.md'; then
    echo "[check-style] A src comment points at documentation: a comment must stand on its own." >&2
    exit 1
fi

# A doc comment belongs to the declaration below it. Two in a row means a new declaration was
# inserted between one and its subject, which leaves the first describing the wrong thing. Made
# twice here before this rule existed.
if ! node tools/find-stacked-comments.mjs; then
    echo "[check-style] Two doc comments stacked: one of them describes the wrong declaration." >&2
    exit 1
fi

# The one prose-adjacent rule that is lexical enough to grep: a comment may not name the machinery
# that judges the code - a rule id, a lint tool, a script, a test runner. Those belong to the check
# that enforces them, and they rot the moment the tool is renamed. This is narrower than "watch the
# prose", which no grep can do; it only matches names, never style.
if grep -rnE '^[[:space:]]*(//|\*|/\*)' src --include='*.js' \
        | grep -v '\.generated\.js' \
        | grep -E '\bR[0-9]{1,2}\b|\bEGO(-[A-Z]-[0-9]{3})?\b'; then
    echo "[check-style] A src comment cites a rule id: write the fact the code acts on instead." >&2
    exit 1
fi
if grep -rniE '^[[:space:]]*(//|\*|/\*)' src --include='*.js' \
        | grep -v '\.generated\.js' \
        | grep -E '\b(reviewers?|linters?|eslint|shexli|ego-lint|check-style|check-package|lint-zip|pnpm|specs?)\b'; then
    echo "[check-style] A src comment names a checker, a script or a spec: that belongs beside the check." >&2
    exit 1
fi
