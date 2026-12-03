# Development

## Setup

```sh
pnpm install
```

Unit tests need `jasmine` (from the `jasmine-gjs` project below) on `PATH`. It is not an npm package:

```sh
git clone --depth 1 https://github.com/ptomato/jasmine-gjs.git
meson setup jasmine-gjs/build jasmine-gjs && ninja -C jasmine-gjs/build install
```

## Checks

| Command | What it does |
|---|---|
| `pnpm run check` | full health check chain before commit: `lint`, `check:style`, `check:volume`, `lint:ego`, `test:tools`, `test`, and `check:decoration` |
| `pnpm run lint` | ESLint static syntax and style checks for `src/`, `tests/` and `tools/` |
| `pnpm test` | unit tests, run under gjs (automatically compiles locales via `pretest`) |
| `pnpm run test:tools` | Node unit tests for generator/audit scripts (`tools/*.test.mjs`) |
| `pnpm run test:e2e` | headless end-to-end run in a nested session: lifecycle, resize/move stress, overview/popup/pick guards, XWayland and multi-window cases, and a zero-warning audit of the log. Runs as the full three-scale matrix in CI with `WN_STRICT=1`; run it by hand before a change riskier than a pull request can catch |
| `pnpm run stats` | code size and EGO `quality/code-volume` budget; CI posts the base→head delta as a PR comment |
| `pnpm run check:volume` | exits 1 when EGO non-blank exceeds 8,000 plus whatever overage the baseline declares (`# accepted-overage: N`); `stats` itself only reports |
| `pnpm run test:decoration` | measures three windows across multiple frames with alternating focus (a live libadwaita reference, one with declared shadow margins, and a bare one) and prints their outward attenuation profiles |
| `pnpm run check:decoration` | fidelity guard: exits 1 unless shadows match live libadwaita (0 grey levels unfocused same-frame, 1 grey level focused alternating-frames), each is 4-way symmetric, and zero shadow bleeds inward |
| `pnpm run test:flat-border` | minimal repro for issue #129: two flat ringless subjects (clean + 1px client border) over the backdrop at a given session scale; prints raw pixel runs per edge. Append `-- --check` to gate: exits 1 unless the clip excised the stroke outright |
| `pnpm run test:perf` | CPU and memory footprint benchmark for undecorated windows (Disabled vs Enabled) |
| `pnpm run check:perf` | automated performance budget guard (exits 1 when a budget is exceeded; a lone stress-ratio miss inside the known swing exits 2, which is the tool saying one re-run is worth it) |
| `node tools/check-docs.mjs` | every document names paths that exist and `pnpm run` scripts that are defined; runs inside `check:style` and, on its own, before the hook that skips code checks for documentation-only commits |
| `node tools/check-spec-coverage.mjs` | every module under `src/` is imported by a spec or excused with a reason in `tools/spec-coverage-allow.txt`; a stale excuse and a new unexcused module both exit 1 |
| `pnpm run check:style` | re-derives generated styling, shader, padding, locale and Shell API-table artifacts and fails if they drifted; validates that all version-dependent APIs are owned by `src/platform/` or guarded by a call-site probe (via `check-platform-boundary.mjs`); and fails if `src/metadata.json` claims a Shell version `tools/shell-api.json` has not audited |
| `pnpm run lint:ego` | the EGO reviewer's linter, compared against `tools/ego-lint-baseline.txt`: a finding that is not in the baseline, one that now appears more often, or a baseline entry that no longer appears all exit 1. `-- --update` rewrites the baseline; `EGO_LINT_DIR` points at a prepared checkout |
| `pnpm run build` | builds `dist/<uuid>.shell-extension.zip` |
| `pnpm run install:ext` | builds and force-installs `dist/<uuid>.shell-extension.zip` via `gnome-extensions` |
| `pnpm run lint:zip` | analyses that zip with shexli |
| `pnpm run gen:code` | regenerates all transpiled shaders, styling constants, and upstream bindings |
| `pnpm run gen:preview` | regenerates `assets/preview.webp` before/after comparison image in a nested session |

**What the unit suite cannot load.** The suite runs on bare gjs - no `St`, `Cogl` or `Main`, and no
`resource:///` shell modules - so a module that imports those at module scope cannot be loaded at
all. `tools/spec-coverage-allow.txt` is the list, each row with its reason; `check:style` fails on a
module that is neither imported by a spec nor excused there.

`src/effects/clipEffect.js` and `src/lib/inspector.js` are the two that cost the most coverage: their
control flow is covered by the e2e checks above and by reading, not by `pnpm test`: the clip's paint sequence and the
picker's reply/teardown ordering live there. A spec for either would need those imports to become
lazy; until then, the safe move is to push the decision out into a pure function beside them -
`paintPlan()` in `clipParams.js` is that, which is why the gates it holds are spec'd while the
callback that calls it is not.

**Prose is audited by the checks, not by a reader.** The pipeline that used to be a pre-release skill is
what CI already does on every pull request: `check:docs` for a path a document names that is not there,
`check:volume` and `tools/ego-lint-baseline.txt` for the numbers, and the two end-to-end legs for the
claims a screenshot can settle. What remains a judgement - whether a sentence still describes the code -
is what review is for, and rot found twice becomes a mechanical check rather than a note. The rest of the
anti-rot rules are the numbers: `check:volume` holds the
code-size and comment-share ceilings from both sides, and `tools/ego-lint-baseline.txt` keeps every
accepted finding on one line with its reason.

**A check that reads code reads syntax, not text.** Matching a keyword with a pattern covers the
forms someone thought of, and every form it misses passes silently - which is how one import scanner
needed three rounds of review to learn about side-effect imports, dynamic ones, and versioned GI
URIs. `tools/importSpecifiers.mjs` parses with `espree` for that reason, and reports what it cannot
resolve (a template, a variable, a file that does not parse) instead of skipping it.

## What an extensions.gnome.org review rejects

The [guidelines](https://gjs.guide/extensions/review-guidelines/review-guidelines.html) allow AI as a
development tool, and reject submissions that look unreviewed: unnecessary code, inconsistent style,
imaginary API usage, and comments that read as prompts. Three of those are mechanical, and the check
chain above is what answers them - `tools/shell-api.json` and `tools/gjs-surface.js` are what catch a
call the shell does not have before a reviewer does. The fourth is a judgement the code has to earn:
a comment here explains the line it sits on, and the reasoning goes in `docs/`.

**What a stub may stand for, and what only pixels settle.** A stub may only stand for something the
type declares. `tests/platform.test.js` used to stub `display.get_default_seat`, a method
`Meta.Display` has never declared, so the test passed while the code path resolved nothing and the
resize band stayed silently inert. The names the code may rely on are in
`tools/shell-api.json`, `tools/gjs-surface.js` proves them against a real shell, and a stub for a
name neither has is a test for a shell that does not exist. The same honesty applies one level up: a
resolved style is what was asked for, not what was drawn, so whether anything renders is settled by
pixels and nothing else - which is what the ring check in `tools/test-e2e.sh` samples.

## Upstream API audit

The extension claims a range of GNOME versions, and the facts behind that claim live in
`tools/shell-api.json`: one declaration per symbol in the audited surface (the extension's calls
and the negatives recorded to pin an absence), extracted from a clone at a pinned tag rather than
typed. Extracted because the hand-written version of the same facts had
four wrong rows, and two more were wrong in the negative entries nobody re-checks.

`research/` holds uncommitted clones (see `.gitignore`) kept for exactly this reading, and
`tools/audit-shell-api.mjs` is what reads them:

| Command | What it does |
|---|---|
| `node tools/audit-shell-api.mjs --update` | re-extracts every declaration and rewrites `tools/shell-api.json` |
| `node tools/audit-shell-api.mjs --check` | re-derives and fails on any difference (needs `research/`, so it is not in CI) |
| `node tools/audit-shell-api.mjs --diff 51.0 52.0` | prints what changed for our surface between two tags |

Adding a GNOME line: fetch the tag, `--diff` it against the newest line already recorded, decide
whether what changed matters, then `--update`. That stays a human act - it needs the migration guide
and a judgement about what a change means - so it is not a CI job. What CI enforces is that the docs
agree with the record: `tools/gen-shell-api.mjs --check` runs inside `check:style` and fails if the
table in `docs/shell-compatibility.md` does not match `tools/shell-api.json`, or if a row links to
prose that does not exist.

Prose is hand-written, one section per entry id, in `docs/shell-api.md`. A fact a machine can
extract belongs in the record and not in a sentence: the version ranges used to be typed into the
table, and that is where the four wrong rows came from. The rule of thumb - if the sentence contains
a version number or a signature, it belongs in the record.

Two things stay outside both files. `tools/gjs-surface.js` asserts at runtime that the members the
extension calls are callable with the shape the code assumes (a header proves a declaration exists,
not that GJS can reach it) and runs inside `test:e2e`. Behavioural changes that upstream documents
in prose - "`disable()` cannot be async in 51" - cannot be extracted from a declaration at all, and
are what reading the migration guide during an audit is for.

**Where the mechanical part stops.** Declaration compatibility is checked across every recorded line,
and the manifest may only claim a line the record holds: `tools/check-shell-version.mjs`, inside
`check:style`, fails if `src/metadata.json` claims a major `tools/shell-api.json` has not audited.
Behaviour is not checked that way - it is verified by hand, through `test:e2e` and the eye, on the one
line the maintainer runs. There is deliberately no per-version build or runtime matrix: the extension
branches on what the shell offers at runtime (backend capability checks, arity dispatch,
optional-method probes) rather than on a version number, so a matrix would buy "does this shell
start" at seven builds per push, while the failure it would catch - a declaration we rely on and a
line no longer has - is what the record answers already.

The lower bound stays a decision nothing derives: the record covers 50-51, `shell-version` claims a
subset of it, and which subset is a choice made by hand while auditing a new line. release-please
owns only the manifest's `$.version-name` (`release-please-config.json`).

## Git hooks

`pnpm install` points git at `.githooks/`, and each check has exactly one hook: a check that ran in
both would only make the second run slow, so the split follows what a check guards.

- **every commit** runs `lint`, `check:style`, `lint:ego`, `test` and `check:decoration`, unless every staged path is inert - documentation or assets, the list lives in `run-checks` - because none of them can see such a commit. Each guards
  something the commit itself can break, so the commit that breaks one is the commit that fixes it,
  and every commit stays valid on its own. The rendering is one of those things: the unit tests see
  the decisions, not the pixels, so a shadow or a clip change that misses libadwaita by a level is
  exactly what they cannot catch. That check needs a GNOME session to render in, so a machine without
  one skips it and says so rather than blocking every commit there - on a machine that has one it
  runs, and it took the place of a stored baseline that was found to have been failing unnoticed for
  a week;
- **no hook runs on push.** `test:e2e` used to - it is the check that guards a lifecycle or a resize
  band - but CI runs the same three-scale matrix with `WN_STRICT=1` on every pull request, on an image
  whose shell version matches `src/metadata.json`, so a second local run bought the same verdict twice
  and held the session lock while it did. With nothing left to put in it, the pre-push hook is gone
  rather than empty. Run `pnpm run test:e2e` by hand before a change you expect to be riskier than a
  pull request can catch. `check:perf` never runs in a hook - its swing across sessions (0.70-0.90
  against a 0.85 budget) is wider than its guard band, so as a per-push gate it flipped coins; run it
  by hand after a change that touches the frame paths. It needs no quiet machine either way: the
  budget is a ratio against the same round's disabled baseline, so a busy machine moves both arms and
  the guard reads it the same.

master requires the eight CI contexts, so the checks a push no longer runs are the checks a merge
cannot skip.

A commit made with `--no-verify` therefore reaches CI unchecked; that is the trade for not running
the same checks twice on every push. Either hook can be skipped the same way.

A check's output goes to a file rather than straight to the terminal, so that the one that fails can
be printed whole. A failure or an interrupt keeps that file and names its path, because a hook that
deletes the output of its own failure costs a re-run to learn what it already knew; a green run's
file is removed. The path is `<tmpdir>/window-nativizer-<hook>.<pid>.log`, one per run.

## What an agent must not do

Four actions reach outside this tree, and no check can catch them, so they are written down instead of
being left to judgement. Ask first, every time, however small the change looks - and say in the PR
which of the four the change touched, or that none did.

| Action | Why it is not ours to take |
|---|---|
| Driving the real desktop session instead of the nested one | `tools/dev.sh` exists because a test driving the developer's own shell can log them out of it; its first safety rule is that the desktop's `gnome-shell` is never signalled, evaluated against, or joined over its bus |
| Publishing: a tag, the AUR package, extensions.gnome.org | A release is a promise to users that outlives the branch it was cut from |
| Force-pushing a shared branch | Rewriting history someone has pulled destroys their work without telling them |
| Deleting the installed extension or the user's dconf | The extension runs inside the developer's session; that install directory and those settings are their desktop, not our test fixture |

Everything else - editing files, running the check chain, opening or rebasing your own branch, using
the tools in `tools/` - proceed without asking, then report what you observed.

## Commit messages

Conventional Commits, matching the history: `type(scope): verb …`, no trailing
period, body in the imperative explaining why. release-please derives the next
version and the CHANGELOG from them.

A `BREAKING CHANGE:` footer must be **one paragraph**. release-please reads the
footer only up to the first blank line, so a second paragraph - typically the
migration commands - is silently dropped from the CHANGELOG. Keep the whole
explanation in one paragraph and put commands inline in `backticks`, not in a
fenced block.

## What a log line is for

A line in the journal has exactly two legitimate readers. The first is a developer or a tester, and
the question they are asking is one of two: which design invariant did the code violate, or which
exception did a `catch` swallow. The second is the user, whose question is "did I configure this
wrong".

That decides where a message goes. A problem the user can act on belongs on screen - a dialog, a
row, a toast - because the journal is not a place a user looks, and a line there is at most the
developer-side trace of the same event. What the user does on purpose is not logged at all: turning
a setting on, importing a rule file or picking a window is not an event, and a message that narrates
it is noise for both readers. A log line earns its place only when a user could report the fault
and the line is what tells us where it happened; a normal intermediate state - a resize in flight,
a window being re-managed - is not one. The end state is an empty journal.

The warnings that stay on have two shapes. A persistent violation of a design invariant goes
through a `Diagnostic` (`diagnosticInvariants.js`), which owns the edge-triggered latch: it speaks
once per episode and re-arms when the violation clears, so a condition that lasts many frames is
one line rather than one per frame. Its `check()` is called every pass with null when there is
nothing to say, because a pass that skips the call leaves the latch armed and the next episode
silent. An exception a `catch` would otherwise swallow goes through `journal.failure`, which keeps the stack
and the context the catch would have discarded - unless the catch is the reconcile pass's, whose
`apply()` touches actors Mutter is destroying and legitimately throws once per closed window. The
rule there is positional rather than about the exception: reads and the decision run outside the
`try`, so a bug in them escapes as a `JS ERROR`, and only the decoration's own calls are absorbed.
A guard that fires has to be visible; a teardown that throws is not news.

Every line is written by `src/platform/journal.js`, which owns the `[window-nativizer]` prefix and the
sink. Nothing else in `src/` writes to the console: the predicate returns content, the journal adds
the tag, and a lint rule keeps the two roles apart. Everything else is either the user's business
(on screen) or nobody's (not written).

## The two e2e legs, and when each runs

The suite runs against two shells, and the pair is what `src/metadata.json` promises:

| leg | image | shell | why |
|---|---|---|---|
| newest | `.github/docker/Dockerfile` (Arch, rolling) | whatever the shell will be next | the version users run; it also carries the unit-test toolchain |
| pinned | `.github/docker/Dockerfile.e2e` (`ubuntu:26.04`) | 50 | a distribution release keeps its shell's major version for its whole life, so this leg is a fixed version and not whatever a mirror served today |

Nothing rebuilds these images on a timer. The mainline advances when its Dockerfile changes or when a
maintainer dispatches `.github/workflows/ci-image.yml` by hand - the build cache reuses the package
layers of an unchanged file, so a scheduled rebuild would not have updated anything anyway, and the
shell version the mainline tests is a decision rather than a drift.

When a new shell is released the rolling leg follows by itself. The pinned leg has to be rotated by
hand: point it at a distribution release that carries the shell version that just stopped being the
newest one. If no release carries it yet, do not declare that version - a version the suite does not
run is a version nothing has tested.

Neither leg runs after a merge (the same reasoning as every other tree-reading job), and both are
gated on the change being able to alter what a session does: `src/`, `tools/` or `.github/`. A pull
request that only touches documentation, unit specs or a dependency builds no image and starts no
session.

Every job that reads a tree is gated the same way, from one classification in
`.github/workflows/changed-paths.yml` - one list of patterns, because a second copy would drift from
the first the moment a path moved:

| job | runs when |
|---|---|
| Code Quality & Style | always: it is also the documentation check |
| EGO Reviewer Compliance | `src/` or `tools/` |
| Unit Tests | `src/`, `tests/`, `tools/` or a dependency |
| Extension Package Build | `src/`, `tools/` or a dependency, and always on a release pull request |
| Code size delta | `src/`, `tests/` or `tools/` |
| lint-pr-title | every pull request, including a release one |

A release pull request carries a version bump, so almost nothing applies to it: what runs is the image
the packaging needs and the packaging itself, which checks the new version against the metadata. The
classification is skipped with it, which is why `pack` carries `always()` - a skipped `needs` entry skips
the job whatever its own condition says, and that rule once dropped the packaging from a release pull
request silently.

The title check is skipped there: release-please writes that title from the commits the check already
enforced, so validating it can only restate the bot's own output. It lives in `ci.yml` rather than in a
`pull_request_target` workflow of its own, because a release branch made by a token never triggered that
workflow, so the required check went unreported and the release could not merge.
| E2E (both legs) | `src/`, `tools/` or `.github/` |

That gate is a job-level `if` and never a `paths` filter - a workflow a path filter skips never reports
its required checks, which leaves them "Expected" and the pull request unmergeable, while a skipped job
reports `skipped` and branch protection accepts it.

Do not narrow the gate to "version-specific files". The two shell-50 defects in this file's history were
in `src/effects/`, nowhere near a version seam, and `tools/` is where the suite and its reference
witnesses live - a pull request that changes them is exactly one the suite has to run.

## Measuring in the nested session

`tools/dev.sh shell` starts the headless shell with `--unsafe-mode`, which exposes
`org.gnome.Shell.Eval`. Together with the session bus address in the shell's
`/proc/<pid>/environ` (the way `tools/test-e2e.sh` reads it), that
is enough to measure the effects from outside, with no probe code added to the
extension:

```sh
PID=$(cat /tmp/window-nativizer-dev/shell.pid)
BUS=$(tr '\0' '\n' < /proc/$PID/environ | grep '^DBUS_SESSION_BUS_ADDRESS=' | cut -d= -f2-)
gdbus call --address "$BUS" --dest org.gnome.Shell --object-path /org/gnome/Shell \
    --method org.gnome.Shell.Eval 'global.get_window_actors().length + " windows"'
```

**A run leaves the session as it found it.** A session this run started is stopped when the run
ends, in the same teardown path whatever its exit status; a session that was already up is
borrowed and left alone. `WN_SESSION_KEEP=1` keeps even the run's own session up, to be looked at
afterwards. A pid file left by a session that died without a stop is detected and cleared, so the
tool starts a fresh session instead of failing on it - and `tools/dev.sh id` decides what that file
names by its command line rather than by liveness, because a recycled pid can belong to anything,
the desktop's own shell included. `WN_STATE_DIR` relocates the state directory, which is how that
answer is tested without starting a session. Only a run that starts the session pays for its boot, so a commit
that runs `check:decoration` pays one unless a session is already up.

**Runs queue instead of colliding.** The nested shell, the installed extension path and
`/tmp/window-nativizer-dev` are one shared resource, and two runs that overlap corrupt each
other's session: a fidelity check can read a neighbour's frame (`environment witness ... 28 gray
level(s)`) and the e2e can fail purely because a second session is up, and both pass again on a
quiet re-run. Every tool that drives the session - `tools/devkit.sh`, `tools/dev.sh`,
`tools/dev-shell.sh`, `tools/test-e2e.sh`, `tools/benchmark-perf.py`,
`tools/check-decoration.py`, `tools/flat-border-runs.py` and `tools/generate-preview.py` - queues
on an exclusive `flock` at `${XDG_RUNTIME_DIR:-/tmp}/window-nativizer-session.lock` for the part
that drives the session only; lint, the unit tests and the style checks never take it. A second
run prints `[session-lock] waiting for the nested session (held by PID ...)` and waits instead of
driving the session underneath the first. The lock is re-entrant within one process tree: the
helper exports `WN_SESSION_LOCK_HELD`, so a holder that starts another tool (`test-e2e.sh` starts
`dev.sh`, which starts `dev-shell.sh`) skips it instead of deadlocking against itself.
`WN_SESSION_LOCK_TIMEOUT` is the wait in whole seconds; `0` fails immediately with a clear message
instead of queueing and the default is 1800. The lock is released when the command exits,
whatever its status, so a failing run does not wedge the machine.

Things about it that cost time to find:

- **Session readiness contract (`$STATE_DIR/ready`).** Starting the nested shell
  asynchronously is prone to races if callers probe before actors and the extension settle.
  `tools/dev-shell.sh` guarantees readiness by forcing `global.window_group.show()`,
  polling until the initial overview is genuinely dismissed (`Main.overview.hide()`),
  and verifying that the extension reports `State: ACTIVE`. Only when all conditions hold
  does it touch `/tmp/window-nativizer-dev/ready`. `tools/dev.sh` gates on this marker
  alongside the pidfile, ensuring that every downstream caller (`tools/test-e2e.sh`,
  the benchmark tools) reaches readiness through `dev.sh shell`.
- **The requested scale is asserted, not enabled by a feature flag.** `tools/dev-shell.sh` asks
  `DisplayConfig` for the scale and withholds readiness until `global.display.get_monitor_scale(0)`
  reports it; nothing writes `org.gnome.mutter experimental-features`. The old
  `scale-monitor-framebuffer` request had stopped meaning anything: mutter 50 still lists the nick in
  the schema's flags enum while the handler that reads it no longer names it, so the set succeeded
  and only logged `Unknown experimental feature`, and mutter 51 removed the key, so the same set
  failed into `2>/dev/null`. Fractional scaling needs neither - a shell-50 session reports a monitor
  scale of 1.25 with no feature set - and a mutter old enough to want the flag fails earlier, at
  extension activation, because `metadata.json` claims 50 and 51.
- **A lost pidfile adopts the shell it named.** `dev.sh` trusts the pidfile only while it names this
  harness's shell, and a start that died between removing the pidfile and writing the next one leaves
  the shell running with nothing naming it. `cmd_shell` then adopts that shell rather than starting a
  second: mutter binds `--wayland-display` exclusively and aborts with `Failed to create_socket` when
  another shell opens it, which takes the running session down mid-run. Measured as `gnome-shell`
  SIGABRT cores, and as an e2e leg reporting that a reference client "never mapped" while the
  session it polls had already gone - the poll reads the shell, so a dead session and a client that
  never painted look alike unless the failure says which (`reference_never_mapped`).
- **The libadwaita reference is a third-party app, or this tree's own probe.**
  `discover_libadwaita_client` prefers `gnome-calculator`, `gnome-text-editor`, `nautilus` or
  `gnome-control-center`, and falls back to `tools/probe-window.js` in its native mode when the
  machine has none - an app we did not write is the better witness, because a mistake in our own
  client would agree with itself. That probe needs a desktop entry
  (`tools/e2e-data/applications/dev.windownativizer.native.desktop`, which `dev.sh` puts on
  `XDG_DATA_DIRS`), and `dev-shell.sh` pins it as the session's only favourite: the dash dereferences
  its first icon without a null check (`js/ui/dash.js`), and a running app with no desktop entry has
  none - measured on an image with no reference app installed, where the dash's first row was
  `["window:38", true, false, null]` and the run logged `can't access property "ensure_style",
  firstIcon.icon is null`. The entry's `Exec` must name a program that exists, or GIO hides the app
  and the dash is back to the window-backed, iconless one.
- **The stage has to be shown, all of it.** `tools/dev-shell.sh` calls
  `global.window_group.show()`, which is not enough: without the GDM activation flow
  nothing below the stage is painted, so an offscreen effect never allocates its
  framebuffer (`get_texture()` comes back null) and actors report a stale allocation
  instead of their geometry. In a manual `Eval`, walking the stage and calling `show()` on every
  actor fixes it for that session.
- **`Eval` escaping rules.** GVariant decodes a `\n` escape sequence into a real
  newline before the shell evals the string, so an unescaped `\n` inside a JS string
  literal fails with `SyntaxError: "" string literal contains an unescaped line break`
  (literal newlines in the script body itself are permitted). The same decoding eats a
  single backslash, so a regular expression has to be written as `[0-9]` rather than
  `\d`. Where compact, join statements with semicolons and split the answer afterwards;
  a heredoc or multi-line script can be passed if internal strings avoid raw `\n` escapes.
- **This session does not reproduce the rendering.** Compiling, allocating and painting
  all succeed, and the offscreen sizes are right, but what reaches the screen is not
  what a real session shows: a shadow can be missing here and correct in the developer's
  session. Use it for geometry, state and framebuffer sizes, and use
  `gnome-shell --devkit --wayland --unsafe-mode` (a nested shell with a real GL path,
  where `Eval` and `Screenshot` both work) for anything visual.
- **Screenshots are in device px, rects are logical.**
  `Meta.Window.get_frame_rect()` answers in logical px while the screenshot is
  `logical x global.display.get_monitor_scale(monitor)`. On a fractional-scale display
  that is a 4/3 difference here, enough to sample the wrong place entirely and conclude
  that nothing is drawn.
- **Its caches are its own.** `XDG_CACHE_HOME` is pointed at `/tmp/window-nativizer-dev/cache`
  alongside the settings, so anything the session writes to `$XDG_CACHE_HOME` - the corner probe's
  verdicts, for one - is thrown away with the session instead of outliving it in the developer's
  `~/.cache`.

- **`dconf` writes go to the session, not to `XDG_CONFIG_HOME`.** The nested session keeps
  its settings in `$XDG_CONFIG_HOME/dconf/user` (`/tmp/window-nativizer-dev/config`, wiped by
  `dev.sh shell`), but a plain `dconf write` performs the write through the *current* session's
  dconf service and lands in the developer's real desktop settings however
  `XDG_CONFIG_HOME` is set. `./tools/dev.sh dconf <args>` points both the bus and
  `XDG_CONFIG_HOME` at the nested session, so reads and writes hit the same isolated database
  the nested shell reads.
- **Per-frame cost is measurable without a profiler.** `ClutterStage` emits
  `before-paint` and `after-paint`; a `GLib.timeout_add(..., 16, ...)` that calls
  `global.stage.queue_redraw()` keeps frames coming, and enabling or disabling the
  extension within one session gives the share that belongs to the decoration.

Timings from this rig do not transfer. It is a headless virtual monitor on whatever
driver the developer happens to run, so only the difference between two runs in the
same session means anything, and that is all the comparison needs.

The subject for visual work is any window the detector decorates. `tools/probe-window.js`
is one: a GTK4 window with its own decoration turned off, fixed size, theme background,
so two screenshots of one session are comparable.

```sh
./tools/dev.sh app gjs tools/probe-window.js
```

`./tools/dev.sh xapp <cmd>` runs the same client as an XWayland window instead, which is
what exercises the XWayland clip target; it resolves the nested XWayland's display and authority.

With `WINDOW_NATIVIZER_BACKDROP=1` the same script becomes a uniform white surface to measure a
shadow against, under a separate application id so it can run beside the subject, and
meant to be maximized: a maximized window is one the detector never decorates, so it is
background rather than subject. That beats changing the desktop background, which alters
something outside the session under test.

`WINDOW_NATIVIZER_BODY=#rrggbb` paints the window body a known colour. Against the white backdrop
and a black shadow the three channels then separate the body, the 1px outline and the shadow
in one profile, and a missing corner clip becomes visible - none of which can be seen when
the window and the background are both white.

Prototype actors must be destroyed and any `GLib` sources removed before
`tools/dev.sh stop`, otherwise the next run inherits them. `tools/dev.sh stop` is also how a
session is taken down by hand; a tool that started one stops it itself when it exits.

## Inspecting a window over D-Bus

The inspector exposes one method, `PickWindow`, on the extension's own bus name
(`org.gnome.Shell.Extensions.WindowNativizer`, object path
`/org/gnome/Shell/Extensions/WindowNativizer`):

```
PickWindow(b debug) -> a{ss}
```

It exists for the live question that needs shell-side state on a real session without the shell's
unsafe mode: why a window briefly shrinks in width when a popup closes. **The boolean is required.**
`false` is exactly the old pick: an interactive crosshair pick that returns the public fields only
and touches no extra state. `true` is the same interactive pick with the diagnostics-only fields
added to the reply. There is no non-interactive path - the diagnostics still require the click, and
that gesture is the user's authorisation to read the state. There is one knob, so a map would add
parsing rules without adding meaning.

**Who may call it: any local process.** The click is the gate, not the caller's identity. The
method takes a modal grab and answers with the picked window's title, so a caller can freeze input
until the user clicks or presses Escape, and then learn that one title. That is the whole of what an
unwanted caller gets, and it is worth being explicit about why nothing narrower is in place.

A session bus cannot tell two processes of one user apart: unique names change per connection,
`GetConnectionUnixProcessID` proves a pid and nothing about what the process is, and the file it
could be asked to read is readable by the caller too. The candidates left are worse than the
problem. A well-known name the preferences window owns is a capability rather than an identity -
whoever claims it first is trusted, and claiming it costs one call - so it filters out exactly the
callers that would never have called. An allowlist of names baked in at build time has nothing
stable to name.

The model the platform already uses is installation, not invocation: an extension is JavaScript
running inside the shell process, so anything that could get past a check here can call
`Meta.Window.get_title()` directly. Installing an extension, or running a program, is the user's
trust decision; a method that needs a click on a window is not the place to re-take it.

The reply is a **read-only** observation of the live window, its actor and its decoration: it does
not mutate the window or its decoration, does not start a probe, and prints nothing to the journal.
Even the process classification is read from the cache (`nativeLikeCorners`); the reply never
triggers the async `/proc/<pid>/maps` read.

```sh
PID=$(cat /tmp/window-nativizer-dev/shell.pid)
BUS=$(tr '\0' '\n' < /proc/$PID/environ | grep '^DBUS_SESSION_BUS_ADDRESS=' | cut -d= -f2-)
IFACE=org.gnome.Shell.Extensions.WindowNativizer
OBJ=/org/gnome/Shell/Extensions/WindowNativizer

# Quiet interactive pick (needs a click; public fields only)
gdbus call --address "$BUS" --dest "$IFACE" --object-path "$OBJ" \
    --method "$IFACE".PickWindow false

# Same pick with diagnostics: also needs a click, then the reply carries the fields below
gdbus call --address "$BUS" --dest "$IFACE" --object-path "$OBJ" \
    --method "$IFACE".PickWindow true
```

A call with no argument is rejected with `InvalidArgs` rather than read as `false`: D-Bus has no
default arguments, and a stale caller must fail loudly. Nothing else is required - no unsafe mode,
no name to claim - because the click already gates it.

### Field split

The reply is one `a{ss}` map, so every value is a string. Fields that cannot be read from the
live objects say `unavailable` explicitly rather than being omitted.

**Public - present in both modes**, so a script that passes `false` keeps working unchanged:

`wmClass`, `windowTitle`, `width`, `height`, `clientType`, `hasRing`, `hasSsd`, `isMaximized`,
`isFullscreen`, `hasTileMatch`, `allowsResize`, `isAttachedDialog`, `hasParent`, `windowType`,
`bufferAlpha`, `suggestedState`, `suggestedStateWouldChange`, and the environment a report would
otherwise have to ask for: `extensionVersion`, `monitorScale`, `theme`, `highContrast`, `ruleState`.

**Diagnostics-only - present only when `debug` is `true`**:

| Group | Fields |
|---|---|
| subpixel phase | `mirrorPhaseX`, `mirrorPhaseY`, `appliedPhaseX`, `appliedPhaseY` |
| window geometry | `frameRect`, `bufferRect`, `windowActorAllocation` |
| process | `nativeLikeCorners` |
| clip | `clipTargetType`, `clipTargetName`, `phaseInTransform`, `clipFrame`, `clipInsets`, `clipScale`, `clipEnabled`, `clipSuspended` |
| clip body authority | `containerBox`, `shadowWidth`, `shadowHeight`, `shadowCast`, `shadowRightBand` |

`frameRect`, `bufferRect` and `windowActorAllocation` are JSON `{"x":…,"y":…,"width":…,"height":…}`;
`clipFrame` is the clip shader's live `uFrame` as `[x,y,width,height]`; `clipInsets` is JSON
`{"left":…,"top":…,"right":…,"bottom":…}`. `containerBox` is the resolved clip target's live box
in that same JSON - the surface container on the container path, the window actor on the fallback -
so it pairs with `windowActorAllocation` to show which side moved. `shadowCast` is the shadow's
derived body cast in the same JSON, `shadowRightBand` is the snapped right-edge slice
`{x1,y1,x2,y2}`, and `shadowWidth`/`shadowHeight` are bare numbers. Booleans are `"true"`/`"false"`.

**No-answer vocabulary**, kept distinct so a consumer cannot read a missing answer as a negative
one: `unavailable` is a read that was reachable but did not return; `unknown` is `mirrorPhaseX/Y`
when the monitor scan cannot complete, and `nativeLikeCorners` when the process classification has
not landed; `n/a` is `appliedPhaseX/Y` on a non-Wayland client, where no applied phase exists;
`cannotTell` is `nativeLikeCorners` when there is no classifier to ask.

## When it looks wrong

A symptom names a decision, and each decision is made in one place. This map is for getting from the
first to the second without re-reading the tree; the pick reply in the section above is the evidence
for all of it.

| What you see | Decision | Evidence in the pick reply | Reasoning |
|---|---|---|---|
| square corners on a window that should be round | `inferDecorationBaseline` in `lib/detector.js` | `hasRing`, `hasSsd`, `bufferAlpha`, `windowType`, `allowsResize` | `decoration-model.md`, the four layers |
| a window left alone that should have been decorated | `requiresCornerVerification`, then `isClipSafe` in `lib/cornerReading.js` | `cornerAlpha` (diagnostics), `nativeLikeCorners` | `decoration-mechanics.md`, when a window's corners already look like ours |
| no shadow under a window | `declaresOwnShadow` and `bareX11ShadowOwner` in `lib/detector.js` | `hasRing`, `hasSsd`, `bufferAlpha` | `decoration-boundaries.md`, why that question is X11-only |
| two shadows | a rule naming the shadow axis on a bare X11 window, or a client shadow nobody declared | `hasRing`, `ruleState` | `decoration-boundaries.md`, the shadow Mutter draws |
| the edge does not drag, or drags in the wrong direction | `decideResizeBand` in `lib/detector.js`, then `pressIntent` in `lib/resizeBand.js` | `allowsResize`, `clipFrame`, `containerBox` | `resize-band.md` |
| the correction list in preferences is empty | the rule store in `lib/settings.js`, read by `prefs/rulePage.js` | `ruleState` | `rule-model.md` |
| corners that are round but the wrong radius, or a shadow that is not Adwaita's | `adwaitaStyle.generated.js`, then `effects/shadowGeometry.js` and `effects/clipParams.js` | - (`check:decoration` compares against a live libadwaita window) | `decoration-alignment.md` |

Two shortcuts worth remembering. `ruleState` is the correction the runtime acted on, not the one the
exact key would name - a fixed-size window may inherit a generic rule. And the decision's `reason`
string is not in the reply at all: it goes to the journal, in the form *What a log line is for*
describes.

## Which document a change touches

| Change | Document |
|---|---|
| which windows are decorated, or a floor on the edge (`lib/detector.js`) | `decoration-model.md` |
| the clip's cut, a ring takeover, the Adwaita-look probe (`effects/clipParams.js`, `lib/cornerReading.js`, `lib/nativeLikeCorners.js`) | `decoration-mechanics.md` |
| the shadow bake, how the two cuts settle on one body, the surface container (`effects/shadowGeometry.js`, `effects/bodyPlan.js`, `platform/surfaceContainer.js`) | `decoration-painting.md` |
| the band's strips, its direction resolver or its cost (`lib/resizeBand.js`, `lib/resizeBandActor.js`) | `resize-band.md` |
| a style value, the state precedence or a transition (`lib/style.js`) | `decoration-boundaries.md` |
| the overview mask, or a preview's shadow (`effects/overviewMask.js`, `effects/overviewShadow.js`) | `decoration-overview.md` |
| the rule key, its axes or its identity (`lib/rules.js`) | `rule-model.md` |
| an upstream call we now make, or one that moved under `src/platform/` | `shell-api.md`, `shell-compatibility.md` |
| a decision that binds other modules | `decisions.md` |

`README.zh-CN.md` follows `README.md` - it is a translation, and nothing checks that the two agree, so a change to one is a change to both.

## Documents

| Document | Contents |
|---|---|
| [decoration-model.md](decoration-model.md) | how a window's decoration is decided: what may be decorated, the four layers, and the two floors on the edge |
| [decoration-mechanics.md](decoration-mechanics.md) | the clip's target, the ring takeover, the Adwaita-look probe, where we differ from Mutter, and the units the margins are read in |
| [decoration-painting.md](decoration-painting.md) | what the clip and the shadow are made of, what they cost, and the one body both cuts settle on |
| [resize-band.md](resize-band.md) | the 12px strips that make an edge draggable: geometry, input, direction, cost |
| [decoration-boundaries.md](decoration-boundaries.md) | what the model cannot read or classify, the style a state selects, and how a style change animates |
| [decoration-overview.md](decoration-overview.md) | the shaped-texture mask, the admitted squares, and the preview shadow clone |
| [decoration-alignment.md](decoration-alignment.md) | how the decoration is measured against libadwaita, what is verified, and what is still open |
| [rule-model.md](rule-model.md) | the rule key and state format, the reversed axes, identity resolution |
| [architecture.md](architecture.md) | modules, the two processes, the actors |
| [decisions.md](decisions.md) | the load-bearing decisions, each pointing at the section that argues it |
| [shell-compatibility.md](shell-compatibility.md) | the Shell/Mutter API surface and the rules we work by |
| [shell-api.md](shell-api.md) | what each upstream Shell/Mutter call is for, and why the extension needs it |

**Comments are for the line they sit on.** Keep one when deleting it would make the next
line unreadable or easy to misread: what an otherwise arbitrary condition selects (a
window-type test), which entry of a literal array means
what (the slice table in the shadow texture), a unit, an endpoint. Anything that needs
another file, the history of a decision, or an upstream source to make sense belongs in
`docs/` - measured numbers and their evidence, trade-offs, rejected alternatives, case
tables. A pointer at the model is worth one line, and only where the code cannot be read
without it.

**A comment explains the code, not the tooling.** Anything about a linter, a check, a rule id, a
test runner or CI belongs to the check that enforces it and finds its own way to complain; in the
source it is noise the next reader has to skip, and it rots the moment the tool changes. Write the
fact the code acts on instead: "pure, so the arithmetic can be read as data", not "so a spec can
assert it". If a comment only makes sense to someone reading the pipeline, it belongs in this file,
not beside the code. The two halves of that a grep can hold - a rule id, and the name of a checker
or a script - are in `check-style.sh`; the rest is left to the reader.

Moving is not deleting: before dropping a comment, the fact it carries has to be readable
from the names and structure around it, or already in `docs/` - compress while moving, never
drop. JSDoc on an export keeps types, what it returns, and when it throws; the reasoning
goes to `docs/`. The concern is that comment density rots: `comment-density` in ego-lint
(over 50% of a file, ignoring its first ten lines) is a signal, not the goal.

**Prefer durable domain contracts over volatile micro-implementation metrics.** When writing or
updating documentation and user-facing explanations, avoid hardcoding transient pixel values
(such as specific corner radii or margin depths) unless citing an upstream literal. Refer instead
to domain concepts (e.g. Libadwaita continuous curvature, GTK standard input regions, GPU-baked
meshes) to prevent documentation drift as upstream styling and rendering heuristics evolve.

### Anti-drift documentation hierarchy (抗漂移文档分层)

Spatial distance from code governs the probability of documentation rot: the farther documentation
lives from the point of change, the higher the risk of drift. Furthermore, **never duplicate what can
be introspected from code** (exports, function signatures, syntax expressions, AST structures, or caller
rosters). Anything discoverable via types, tests, or grep belongs to the machine, not to prose.
An introspectable fact written in markdown is merely an unverified, rotting cache.

1. **Machine-verified layer (`tests/`)**: High churn, zero drift. All concrete parameters, edge cases,
   and geometric formulas live in executable unit tests (`pnpm test`). If code shifts, tests fail immediately.
   When a function's contract is "equals upstream function F", the spec names F and pins the boundary
   cases that distinguish the rule - negatives and exact halves. `tests/snap.test.js`'s direction
   boundary values are the model: they are what a `Math.round` stand-in would fail. The companion
   case: if we deliberately deviate from F, the spec must name the deviation, the upstream behaviour
   it departs from, and the property the deviation buys - a deviation asserted only in prose is a
   silent "fix" waiting to happen. `tests/snap.test.js`'s origin-odd ROUND is the model there.
2. **In-code comments layer (JSDoc & inline)**: Co-located with code, high locality. Carries local "Why",
   counter-intuitive workarounds, and non-obvious traps. Omits restatements of code syntax or trivial types.
   Kept in the same file and reviewed in the same git diff as the code change.
3. **Architecture & decision layer (`docs/*.md`)**: Low churn, macro scope. Records cross-module
   interactions, rationale for chosen designs over rejected alternatives, and alignment with GNOME/Mutter.
   Never duplicates volatile micro-implementation details (variable names, parameter lists, or internal thresholds).

### House style (行文风格)

The rules below are the ones the doctrine above does not decide. They exist because one fact
written two ways reads as two facts; each line here had a majority form already, and the rest were
the minority that got aligned to it.

**Terminology.** One concept, one noun. The code's vocabulary wins over prose's:

| Term | Means | Not |
|---|---|---|
| `logical px` | Clutter's unit, what an actor's allocation is in | logical pixel |
| `device px` | a pixel of the composited output, which is what a screenshot holds - as opposed to an FBO's own grid | physical px, physical pixel, screen px, device pixel |
| `physical` | an adjective for device space: `physical grid`, `physical phase`, `physical scale` | never a unit on its own |
| pass | one decoration recompute, the unit a signal wakes | frame |
| frame | one rendered output of the stage | pass |
| `FBO` | the offscreen allocation Clutter gives an effect | offscreen buffer |
| `quad` | the four-vertex geometry a paint writes | rect |
| `extent` | a box's size in one space, the thing a read is compared against | size |

`physical` survives as an adjective because `physical grid` and `physical phase` name device space
rather than a unit - a distinction `device px` cannot carry on its own.

The domain nouns are layered rather than competing, which is why they survived: each row below names
one layer, and reading a doc means knowing which layer a sentence is about.

| Canonical | In code | That layer | Not |
|---|---|---|---|
| `ring` | `hasRing` | the reading: a client reserved a margin for its own shadow | declared margin |
| `insets` | `sideW`, `sideH` | the numbers that margin has, per axis | padding, border |
| `frame extents` | - | GTK's own property carrying those numbers; the name is kept only when quoting GTK | - |
| `native-like` | `nativeLikeCorners` | the reading: the client's own decoration already matches Adwaita | - |
| `rule` | `window-rules`, `RuleAxis` | the stored decision: which axes to reverse | override |
| `correction` | the preferences page | the same entries as the user meets them; stays where the UI is described | - |
| `resize band` | `RESIZE_BAND`, `resizeBand.js` | the 12px strips that make an edge draggable | grab band |
| `kind` | `buildRuleKey` | the identity a rule is keyed on | window kind, when it means the next row |
| `window type` | `Meta.WindowType` | one reading of the window | kind |

`README.md` is the exception this table does not police: it is written for users, so it says "resize
edges" where the code says resize band, and that is the same reason it keeps its second person.

**Absence.** Three ways of saying nothing, each with one meaning, and the difference is load-bearing
rather than stylistic:

| Value | Means | Where it is decided |
|---|---|---|
| `null` | the read did not happen; a caller keeps its last good value instead of moving to a default | `platform/read.js`, and the comment on `monitor.js:39` |
| `-1` | a search ran and found nothing: a real answer, not a failed read | `resolveHighestScaleMonitorIndex` |
| `0`, `{x: 0, y: 0}` | a measured zero - the phase really is zero, the margin really is empty | `snap.js`'s `ZERO_PHASE` |

`windowPhase.js` is where the first two meet, and it says so at the branch: *"null is 'no reading', not
-1's 'no overlap': the caller then keeps its last good phase."* A function that returns a tri-state uses
`null` for the third one; a boolean that is unknown is `null` for the same reason, never `false`.

**Vocabularies.** A closed set of values that crosses a module boundary is a frozen object
(`RuleAxis`, `SnapDirection`, the generated `WindowType`), so a typo is `undefined` rather than a silent
new string. A string that only ever reaches a person - a `reason`, a diagnostic label - stays a plain
string, because nothing matches on it.

**Typography.** English prose uses one aside marker, in `docs/` and in comments alike:

| Mark | Use | Count before this rule |
|---|---|---|
| ` - ` | an aside inside a sentence, a label followed by its gloss | 300 |
| `–` | a numeric or version range only: `50–51`, `9–16` | 55 |
| `—` | retired | 106 |
| `:` | a heading's subtitle: `## Effects: the rounded clip` | - |

The em dash is retired rather than allowed in `docs/` and banned in `src/`: `slop/no-em-dash`
already rejects it in a comment, so keeping it in prose would make the same author punctuate the
same sentence differently depending on the file. `README.zh-CN.md` follows Chinese punctuation
(`——`, `、`) and is not covered by this row.

Spelling is British throughout - `colour`, `behaviour`, `centre`, `cancelled`, `normalise` - which
is what the tree already used; `color` only ever appears inside a code identifier such as
`color-scheme`. Scale factors are written `1.25x`, not `1.25×`; `×` stays for multiplication and
dimensions (`440 × 1.333333`, `550×524`, `4.0×4.0`).

**Voice.** `we` is the maintainers, and it is the default for a decision or a measurement: *we hold
the derivation*. `the extension` is the running process: *the extension connects once*. A document
describing runtime behaviour does not say "we" for it, and `docs/` does not address a `you` - the
reader is whoever maintains the file. `README.md` is the exception: it is read by users, so it keeps
its second person.

**Length.** A sentence carries one claim and stays under about 40 words; a paragraph carries one
argument and stays under about 120. The tree before this rule sat at a median of 27 words per
sentence and a 90th percentile of 52, with paragraphs at 66 and 176 - the long tail is where a
claim and its evidence got fused into one sentence and became hard to check.

**Code.** Formatting is `eslint-config-gnome`'s, not this document's: 4 spaces, single quotes,
semicolons. Private members are `_method` and `_field`, which is what the GJS tree around this
extension does: 77 `_method` declarations, and not one `#field`. Lines aim at 100 characters, and
an `import` or a call chain may run past it - a width forced there would be won back by an alias
nobody wants to read. Formatting is not machine-checked here on purpose, but five lexical rules
are, in `check-style.sh`: a `docs/` pointer, `@param {type}`, a hand-written `.disconnect(`, a
comment naming a rule id, and a comment naming a checker. Those five are names, not prose - a grep
for how a comment reads would only teach the tree to write around it. A sixth grep in that script
belongs to a different rule: the platform-boundary checker may not name a GI namespace itself, so
every judgement about a specifier stays in `tools/importRules.mjs`.

## Code conventions (代码约定)

The lint config fixes formatting - braces, quotes, indentation. What it cannot see is what this
section records: the decisions the tree already makes consistently, which a newcomer would otherwise
make by taste. The ratios below were counted when this was written; they are evidence, not totals.

**Shape.** A module exports names, not a default. The only two defaults are the entry classes GNOME
requires (`extension.js`, `prefs.js`). A named function is a `function` declaration; an arrow is a
callback and nothing else. A single-statement `if` takes no braces, which is every one of them.

**Absence.** `null` means there is no value: a read that could not answer. `undefined` means the
caller passed nothing, or the property does not exist. Nothing returns `undefined` - a function that
cannot answer says so with `null`. Code crossing a boundary (parsed JSON, a D-Bus reply, a GObject
property) tests both, because either can arrive there. A fallback is `??`, not `||`, except where
swallowing `0`, `''` or `false` is the intent: a divisor guard (`bufferScale || 1`), an empty title
(`title || existing?.title`), a boolean turned into `null`.

**Vocabulary.** The verb is the contract:

| Verb | Contract |
|---|---|
| `get*` | the platform value, with the fallback its caller chose: `strict` asks for `null`, otherwise a safe default |
| `read*` | a value built from one or more reads; never throws, and its failure answer cannot be mistaken for data |
| `resolve*` | several inputs in, one decided value out |
| `is*` | a predicate on a value it is handed |
| a domain prefix (`offscreen*`, `shadow*`, `clip*`, `snap*`) | pure arithmetic in that domain |

**Parameters.** Positional, including past three, while the arguments are of different kinds and
read at the call site. A record appears for one of two reasons: several optional values travelling
together (`{preferCrispText, scale}`, `{animate, nowMs}`, `{strict}`), or a call site that
would otherwise be a row of same-shaped values (`declaredSides`'s five numbers,
`chooseWindowIdentity`'s four strings). One optional argument does not earn a record; it stays a
trailing `= null`. A per-frame path is positional without exception, because a record is an
allocation.

**Allocation.** A writer on a per-frame path takes its output container as the first argument and
returns nothing (`bandParamsInto`, `snapSliceBoxesInto`, `clipValuesInto`). Everything else returns
a new record. Both forms exist on purpose, and the pair is deliberate, not an unfinished refactor.

**Lifetime.** A class when something owns a lifetime, a signal or a resource; a function in `lib/`
when it is a derivation. Five classes are `GObject.registerClass`, where the Shell supplies the
lifetime; the rest are the extension's own state holders.

**Control flow.** A guard at the top returns, and `else` is the exception - under a tenth of the
`if`s in the tree have one. An exception is thrown only where the caller cannot go on; everything
else answers `null`. A `catch` that swallows says why in a comment beside it.

**Specs.** A spec name states the behaviour in the third person - `prefers the frame rect over the
buffer rect` - and never opens with `should`. The name is the claim; the expectations beneath it are
its evidence.

Deliberately not regulated, because a rule would cost more than it returns:

| Left alone | Why |
|---|---|
| file length | a file ends where its responsibility does, whatever line that lands on |
| short local names | `const s = usableScale(scale)` reads better than `scale` twice in twenty lines |
| export comments | most exports carry one; the rest are upstream constants and self-evident predicates |
| comment density | `comment-density` in ego-lint is already a signal, and a second opinion would not be |

## What looks simplifiable, and is not

Each of these has already survived a review that proposed deleting it. The reason is recorded here
so the next review spends its attention somewhere else.

**The reading's thirty-three fields.** `readWindow` returns them, eight modules read them, and a review
proposed grouping them into geometry, identity, kind and session records. The audit that followed found
no field without a reader: the twelve that `evaluateWindowActions` never sees are consumed by the band,
the clip, the overview and the pick reply, and `declaredWmClass` is read only there - the reply shows
what the window declares while a rule keys on the class it resolves to. Grouping changes no branch,
because the field list lives in three places (the producer, `_inputsFrom`, the consumer) and only
deleting a field shortens it. There is none to delete.

**Mirrors of upstream arithmetic.** `platform/windowPhase.js` holds two independent mirrors: the
arithmetic of Mutter's `surface_container_apply_transform`, and the read-back of the transform
Mutter actually applied. The read-back is preferred and the mirror is the fallback, so deleting
either removes the disagreement diagnostic that `windowDecoration` reports. `tools/check-upstream-mirrors.mjs`
pins the read-back against the C it mirrors.

**Constants with more than one reader.** `lib/shadowBake.js` is six lines and three users:
`effects/shadowGeometry.js` at runtime, and both generators. Inlined into the geometry module, the
generated shader's bake offsets and the runtime's would be free to disagree - which is the drift
that file exists to prevent.

**A flag that exists to be answered differently.** `getMonitorScale(i, {strict})` and
`getMonitorCount({strict})` look like a parameter with one caller. `platform/monitor.js` is the
second, and it needs "unreadable" (`null`) to stay distinct from "integer scale" and "no monitors".
Folding the two answers together is the bug the flag prevents.

**A table where the copies look alike.** `FINGERPRINT_FIELDS` is read by eight functions - key
building, parsing, wire kinds, fingerprints, specifier matching - and it is the single statement of
the seven field names and their grammars. Inlining any one of them is how a key format drifts.

**A seam that looks like over-injection.** `cursorTypeFor(shape, types)` and `setActorCursor`'s
`types` pass-through take the enum from the caller because the lookup has to be testable without a
display and the namespace is not always there. The test seam and the runtime seam are one seam.

**Duplication with a drift test.** `snapSliceRects` and `snapSliceBoxesInto` are the same eight
slices in two shapes: rects for reading, boxes for a caller's container. `snapSliceRects` has no
`src/` caller; it survives because `tests/shadowGeometry.test.js` asserts the shadow layout against
it and `decoration-alignment.md` quotes it as the readable statement of the arithmetic. If it is
ever deleted, that arithmetic moves into the spec that needs it, not out of the tree.

**A constructor that is the order.** `decorationPass()` looks like an identity builder. It is the
declared order of a pass's fields, and `applyPassToShadow`'s setter order is an invariant that
depends on it; collapsing it puts that order in two places.

**Getters only the harness reads.** `ShadowActor`'s `style`, `isFading` and `isSettled` have no
`src/` caller - `tools/test-e2e.sh` reads them off the live actor as the only observation point for
the cross-fade. A dead-code sweep that trusts `grep src/` deletes the test suite's eyes.

**A grab flag that looks missing.** `getResizeGrabOp()` returns a plain `RESIZING_*` where
`meta_window_handle_ungrabbed_event()` adds `META_GRAB_OP_WINDOW_FLAG_UNCONSTRAINED` to the same op
before starting the grab. Mutter is not consistent about it: a press in the client area carries the
flag (`core/window.c`) and a press on a server-side frame does not (`x11/window-x11.c` calls
`meta_window_begin_grab_op()` with the bare op), so the two paths differ upstream. The flag relaxes
the titlebar-visible constraint (`core/constraints.c`), and a band standing in for a window's edge
has no single answer to copy. Code reading only: this session offers no injected pointer device, so
a grab cannot be driven far enough to compare frame rects.

**Comments whose subject is a fact.** Each of these names something a reader cannot infer, and each
has been proposed for deletion: where the arcs meet, and the two false leads that look like
decoration (`detector.js`); the opposite boundary inclusivities in `settleClipBody`; `roundf`
against `Math.round` on negative halves in the phase mirror; why `get_resource_scale()` is never
read (`lib/offscreenBox.js`); what Clutter does when an unallocated actor is translated; why a `':'`
in a rule key throws rather than splitting; why `BYPASS_OPACITY` is 254 rather than 255.
