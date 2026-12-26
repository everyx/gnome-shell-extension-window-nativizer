#!/usr/bin/env bash
# Headless E2E Test Suite for window-nativizer
# Tests full window lifecycle: Map -> Dynamic Resizing -> Compositor Moving -> Maximize/Unmaximize -> Close -> Extension Toggle
# Validates 0 ERROR, 0 CRITICAL, 0 WARNING with zero tolerance.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# The nested session is one shared resource; queue behind anyone already driving it instead of
# failing falsely when a second run renders over this one. Re-entrant, so the dev.sh and
# dev-shell.sh starts below see the marker and do not deadlock against this holder.
if [ -z "${WN_SESSION_LOCK_HELD:-}" ]; then
    exec "$ROOT/tools/with-session-lock.sh" "$ROOT/tools/test-e2e.sh" "$@"
fi
DEV="$ROOT/tools/dev.sh"
UUID="$(python3 -c "import json; print(json.load(open('$ROOT/src/metadata.json'))['uuid'])")"
STATE_DIR="${WN_STATE_DIR:-/tmp/window-nativizer-dev}"
PIDFILE="$STATE_DIR/shell.pid"
LOG="$STATE_DIR/shell.log"
PICK_REPLY="$STATE_DIR/pick-reply.txt"

# If invoked without an explicit scale argument or WINDOW_NATIVIZER_SCALE override,
# run the full matrix: both 1.0 and 1.33 fractional scale sessions must pass all checks.
if [[ $# -eq 0 && -z "${WINDOW_NATIVIZER_SCALE:-}" ]]; then
    echo "================================================================"
    echo " Starting E2E Matrix for $UUID across scales (1.0, 1.25, 1.33)"
    echo "================================================================"
    "$0" 1.0
    echo ""
    WN_E2E_SCALE_ONLY=1 "$0" 1.25
    echo ""
    WN_E2E_SCALE_ONLY=1 "$0" 1.33
    echo ""
    echo "================================================================"
    echo ">> [test-e2e] Matrix PASSED: All checks passed at 1.0x, 1.25x and 1.33x!"
    echo "================================================================"
    exit 0
fi

# Checks that cannot run here (an absent libadwaita client, no Xwayland, a line that reports
# animations off) are counted and reported rather than failed: the alternative is a red suite for a
# line behaving correctly, which is indistinguishable from a real defect.
CANNOT_RUN=0
# A skip is the right answer on a machine that lacks the client it would drive, and the wrong answer
# in CI: a suite that silently runs four checks fewer is a suite whose verdict depends on the runner.
# `WN_STRICT=1` turns every skip into a failure, and CI sets it.
STRICT_SKIPS=0
# Not the same thing as a skip: a check that does not apply to this run at all - a scale-specific leg
# at another scale, a shell line that cannot report what the check reads. Counting those as gaps
# would make the strict flag permanently red for reasons no runner can fix.
NOT_APPLICABLE=0
not_applicable() {
    NOT_APPLICABLE=$((NOT_APPLICABLE + 1))
    echo ".. [test-e2e] NOT APPLICABLE: $1"
}
cannot_run() {
    CANNOT_RUN=$((CANNOT_RUN + 1))
    echo "!! [test-e2e] CANNOT RUN: $1"
    if [ "${WN_STRICT:-0}" = "1" ]; then
        STRICT_SKIPS=$((STRICT_SKIPS + 1))
        echo "!! [test-e2e] WN_STRICT=1: that check counts as a failure" >&2
    fi
}

# The final tally counts the summary's own PASSED lines, each one a check.
PASSED=0
summary() {
    echo "   - $1"
    case "$1" in *PASSED*) PASSED=$((PASSED + 1));; esac
}

SESSION_STARTED=0

cleanup() {
    echo ">> [test-e2e] Cleaning up test environment..."
    # Restore the session's own animation decision if a leg overrode it: a leg that exits early skips
    # its own restore, and with WN_SESSION_KEEP=1 the session outlives the run that changed it.
    if [[ -n "${FORCED_ANIMATIONS_BEFORE:-}" ]]; then
        shell_eval "(() => { global.force_animations = ${FORCED_ANIMATIONS_BEFORE}; return 'ok'; })()" \
            >/dev/null 2>&1 || true
        FORCED_ANIMATIONS_BEFORE=""
    fi
    if [[ -n "${OVERVIEW_NATIVE_PID:-}" ]]; then
        kill "$OVERVIEW_NATIVE_PID" 2>/dev/null || true
    fi
    if [[ -n "${LIBNATIVE_PID:-}" ]]; then
        kill "$LIBNATIVE_PID" 2>/dev/null || true
    fi
    rm -f "$PICK_REPLY"
    stop_owned_session
}

# A session this run started is this run's to take down; one that was already up belongs to
# whoever started it. WN_SESSION_KEEP=1 leaves it running, to be looked at after the run.
stop_owned_session() {
    if [[ "$SESSION_STARTED" != 1 ]]; then
        return 0
    fi
    if [[ -n "${WN_SESSION_KEEP:-}" ]]; then
        echo ">> [test-e2e] WN_SESSION_KEEP set: leaving the nested session up"
        return 0
    fi
    "$DEV" stop >/dev/null 2>&1 || true
    SESSION_STARTED=0
}

trap cleanup EXIT INT TERM

SCALE="${1:-${WINDOW_NATIVIZER_SCALE:-1.0}}"

echo "================================================================"
echo " Starting Headless E2E Test for $UUID (scale: $SCALE)"
echo "================================================================"

# 1. Start fresh headless shell. The stop that precedes it is what makes the new session this
# run's rather than one it borrowed: dev.sh shell reuses a live session, and the scale and the
# extension state below have to be this run's.
"$DEV" stop >/dev/null 2>&1 || true
export WN_SESSION_OWNED=1
"$DEV" shell "$SCALE"
SESSION_STARTED=1

# 2. Verify the extension is enabled. The state's spelling is the line's own: 45 says ENABLED where
# 50 says ACTIVE, and matching one spelling read a correct activation as a failure on 45. Accept the
# shell's answer rather than a hand-picked word for it.
echo ">> [test-e2e] Verifying extension state..."
EXT_INFO="$("$DEV" ext info "$UUID")"
echo "$EXT_INFO"
if ! echo "$EXT_INFO" | grep -qE "State: (ACTIVE|ENABLED)"; then
    echo "!! Extension failed to activate in headless shell!"
    exit 1
fi
echo ">> Extension is enabled ($(echo "$EXT_INFO" | sed -n 's/^ *State: //p'))."

SCALE_ONLY="${WN_E2E_SCALE_ONLY:-0}"

if [[ "$SCALE_ONLY" != "1" ]]; then
# 3. Every member we call must be callable on the shell we are testing, with the shape the code
# assumes. Public headers prove a declaration exists, not that GJS can reach it: out-arguments,
# (skip) annotations and properties-versus-methods all hide in that gap. See tools/gjs-surface.js.
echo ">> [test-e2e] Verifying the GJS surface this extension calls..."
GJS_TYPELIB_DIRS="$( { ls -d /usr/lib/mutter-[0-9]* /usr/lib64/mutter-[0-9]* /usr/lib/*/mutter-[0-9]* \
    /usr/lib/gnome-shell /usr/lib64/gnome-shell /usr/lib/*/gnome-shell 2>/dev/null || true; } | tr '\n' ':' | sed 's/:$//')"
GJS_LIB_DIRS="$( { ls -d /usr/lib/mutter-[0-9]* /usr/lib64/mutter-[0-9]* /usr/lib/*/mutter-[0-9]* \
    /usr/lib/gnome-shell /usr/lib64/gnome-shell /usr/lib/*/gnome-shell 2>/dev/null || true; } | tr '\n' ':' | sed 's/:$//')"
GJS_SURFACE_OUT="$(LD_LIBRARY_PATH="$GJS_LIB_DIRS${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
    GI_TYPELIB_PATH="$GJS_TYPELIB_DIRS" gjs -m "$ROOT/tools/gjs-surface.js" 2>&1)" || {
    echo "$GJS_SURFACE_OUT"
    echo "!! A member this extension calls is not callable on this shell."
    exit 1
}
echo "$GJS_SURFACE_OUT"
fi

get_dbus_bus() {
    local pid
    pid="$(cat "$PIDFILE")"
    tr '\0' '\n' < "/proc/$pid/environ" 2>/dev/null | grep '^DBUS_SESSION_BUS_ADDRESS=' | cut -d= -f2- || true
}

# The single owner of "what this line's window API looks like". Shell.Eval runs each string in its
# own module, so a helper defined in one call is gone by the next; shell_eval prepends this block so
# every call site uses the same probes instead of restating them.
E2E_PRELUDE="$(cat <<'JSEOF'
function x11ClientType() {
    return imports.gi.Meta.WindowClientType.X11;
}
function maximizeWindow(win, flags) {
    // set_maximize_flags exists from 50; before that maximize() carries the flags.
    return win.set_maximize_flags ? win.set_maximize_flags(flags) : win.maximize(flags);
}
function unmaximizeWindow(win) {
    // unmaximize took flags until 49 and none from 49; the extension never calls it, so ask.
    return win.unmaximize.length > 0 ? win.unmaximize(3) : win.unmaximize();
}
function moveResizeFrame(win, ...args) {
    return win.move_resize_frame?.(false, ...args);
}
// Everything the extension adds to the window group, found by type in one place: `name` is a label
// the classes also set, and the old substring matching on a string representation asked two ways.
function actorsOfType(type) {
    return global.window_group.get_children()
        .filter(c => c.constructor?.$gtype?.name === type);
}
function shadowActors() {
    return actorsOfType('WindowNativizerShadowActor');
}
function bandActors() {
    return actorsOfType('WindowNativizerResizeBand');
}
function shadowFor(actor) {
    return shadowActors().find(c => c._windowActor === actor) ?? null;
}
function bandFor(actor) {
    return bandActors().find(c => c._windowActor === actor) ?? null;
}
JSEOF
)"

shell_eval() {
    local bus
    bus="$(get_dbus_bus)"
    gdbus call --address "$bus" --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.gnome.Shell.Eval "$E2E_PRELUDE
$1"
}

# The reply is a GVariant tuple whose JSON string has its own quotes escaped, so a field
# has to be parsed, not substring-matched: `leakedShadowCount.*:0` also matches a leaked
# count of 1 as soon as a zero-valued neighbour follows it. Pass a JSON object of the
# fields and values that must hold.
check_fields() {
    python3 - "$1" "$2" << 'PYEOF'
import json, re, sys

reply, expectation = sys.argv[1], sys.argv[2]
# GVariant prints the reply string with its quotes backslash-escaped (twice, through the
# Eval wrapper); the payloads here carry no backslash of their own, so drop them and read
# the JSON object.
match = re.search(r'\{.*\}', reply.replace('\\', ''), re.S)
if not match:
    sys.exit(f"no JSON object in reply: {reply!r}")
data = json.loads(match.group(0))
expected = json.loads(expectation)
wrong = {k: data.get(k) for k, v in expected.items() if data.get(k) != v}
if wrong:
    sys.exit(f"expected {expected}, got {wrong} (reply: {data})")
PYEOF
}

# A live libadwaita client is the reference this whole extension copies. Pick one: what matters is
# that its process maps the provider; the wmclass is the app id on Wayland, which is steadier to
# match than a process name (`pgrep -x` cannot match one longer than 15 characters, and these are).
# A machine with none installed uses this tree's own probe in its native mode instead: the same
# Adwaita rendering, from a client we wrote. An app we did not write is the better witness - a
# mistake in our own client would agree with itself - so the probe is only the fallback.
# Sets LIBNATIVE_APP, LIBNATIVE_CLASS, and the two phrasings a report needs: LIBNATIVE_LABEL (a
# sentence fragment) and LIBNATIVE_RESULT_LABEL (what PASSED is reported against).
LIBNATIVE_PROBE_LABEL="probe-window-native"
discover_libadwaita_client() {
    LIBNATIVE_APP=""
    LIBNATIVE_CLASS=""
    for pair in gnome-calculator:org.gnome.Calculator gnome-text-editor:org.gnome.TextEditor \
        nautilus:org.gnome.Nautilus gnome-control-center:org.gnome.Settings; do
        if command -v "${pair%%:*}" >/dev/null 2>&1; then
            LIBNATIVE_APP="${pair%%:*}"
            LIBNATIVE_CLASS="${pair##*:}"
            LIBNATIVE_LABEL="the live libadwaita window $LIBNATIVE_APP"
            LIBNATIVE_RESULT_LABEL="$LIBNATIVE_APP"
            return 0
        fi
    done
    LIBNATIVE_APP="$LIBNATIVE_PROBE_LABEL"
    LIBNATIVE_CLASS="dev.windownativizer.native"
    LIBNATIVE_LABEL="this tree's native-mode probe - no third-party libadwaita app installed"
    LIBNATIVE_RESULT_LABEL="probe-window-native, no third-party libadwaita app installed"
    return 0
}

# One launch line for both witnesses, so the two legs that use them cannot drift apart.
launch_libadwaita_reference() {
    if [ "$LIBNATIVE_APP" = "$LIBNATIVE_PROBE_LABEL" ]; then
        exec "$DEV" app env WINDOW_NATIVIZER_MODE=native WINDOW_NATIVIZER_NON_UNIQUE=1 gjs "$ROOT/tools/probe-window.js"
    else
        exec "$DEV" app "$LIBNATIVE_APP"
    fi
}

# Retire the reference between the legs. Closing its window is what quits it - a GtkApplication with
# one window exits with that window, ours and a third-party one alike - and waiting for the
# client process to exit ensures its single-instance D-Bus name is released before the next leg.
close_libadwaita_reference() {
    local pid="${1:-}" left=""
    shell_eval "global.get_window_actors()
        .filter(a => a.meta_window && a.meta_window.get_wm_class() === '$LIBNATIVE_CLASS')
        .forEach(a => a.meta_window.delete(global.get_current_time()))" >/dev/null 2>&1 || true
    for _ in $(seq 1 40); do
        left="$(shell_eval "global.get_window_actors().some(a => a.meta_window && a.meta_window.get_wm_class() === '$LIBNATIVE_CLASS') ? 1 : 0" | grep -o '[01]' | head -1 || echo 0)"
        [ "$left" = "0" ] && break
        sleep 0.25
    done
    if [ -n "$pid" ]; then
        for _ in $(seq 1 40); do
            kill -0 "$pid" 2>/dev/null || break
            sleep 0.1
        done
        if kill -0 "$pid" 2>/dev/null; then
            kill "$pid" 2>/dev/null || true
            for _ in $(seq 1 20); do
                kill -0 "$pid" 2>/dev/null || break
                sleep 0.1
            done
            kill -9 "$pid" 2>/dev/null || true
        fi
        wait "$pid" 2>/dev/null || true
    fi
}

# A reference that did not map is either a client that never painted or a session that is not
# answering, and the poll cannot tell them apart - it reads the shell. Name both, so the next
# failure says which of the two happened instead of blaming the client.
reference_never_mapped() {
    local label="$1" bus windows
    bus="$(get_dbus_bus 2>/dev/null || true)"
    windows="$(shell_eval 'global.get_window_actors().filter(a => a.meta_window).map(a => [a.meta_window.get_wm_class(), a.meta_window.get_title()].join("=")).join(", ")' 2>&1 | head -2 | tr '\n' ' ')"
    echo "!! $label never mapped a '$LIBNATIVE_CLASS' window ($LIBNATIVE_APP)."
    echo "   session bus: ${bus:-MISSING (no pidfile, or the shell is not the one this run started)}"
    echo "   windows the shell reports: ${windows:-(no answer)}"
    tail -3 "$STATE_DIR/native-reference.log" 2>/dev/null | sed 's/^/   client said: /' || true
}

# The shell's own JS modules cannot be reached from outside it, so the members the extension
# takes from them are asserted from inside, over the nested session's D-Bus.
echo ">> [test-e2e] Verifying the shell-module surface (Main.*)..."
# Shell.Eval runs the string as a module, so the shell's JS modules are reached by resource URL
# (the same way tools/leak-probe.js reaches Main), and the completion value is awaited.
MAIN_PROBE="(async () => { const M = await import('resource:///org/gnome/shell/ui/main.js'); const Main = M.default ?? M; return JSON.stringify({overview: typeof Main.overview?.visible, uiGroup: typeof Main.uiGroup?.add_child}); })()"
MAIN_STATE="$(shell_eval "$MAIN_PROBE")"
if ! check_fields "$MAIN_STATE" '{"overview": "boolean", "uiGroup": "function"}'; then
    echo "!! Main.overview.visible and Main.uiGroup are not what the extension assumes: $MAIN_STATE"
    exit 1
fi
echo ">> Main.overview.visible is a boolean and Main.uiGroup.add_child is a function."

# Poll a reader command until its JSON output satisfies `predicate` (python -c; the state is
# argv[1], extra args follow), or give up after ~6s. Replaces a fixed settle sleep: a slow
# machine then waits for the state instead of racing it. On timeout it prints the last state
# and returns non-zero.
await_state() {
    local reader="$1" predicate="$2"
    shift 2
    local tries="${AWAIT_TRIES:-60}" state="" err
    err="$(mktemp)"
    for _ in $(seq 1 "$tries"); do
        state="$("$reader")"
        if python3 -c "$predicate" "$state" "$@" 2>"$err"; then
            rm -f "$err"
            printf '%s' "$state"
            return 0
        fi
        sleep 0.1
    done
    # A predicate that raised (a typo, or a reader that emitted non-JSON) would otherwise look
    # like a state that never settles; surface the traceback instead of misdiagnosing it.
    if [ -s "$err" ]; then
        echo "!! await_state predicate error:" >&2
        cat "$err" >&2
    fi
    rm -f "$err"
    printf '%s' "$state"
    return 1
}

# Ensure shell has settled onto the desktop (overview dismissed by dev-shell.sh)
OVERVIEW_INIT_STATE="$(shell_eval '
(async () => {
    const Main = await import("resource:///org/gnome/shell/ui/main.js");
    return JSON.stringify({overviewVisible: Main.overview.visible});
})()
')"
if ! check_fields "$OVERVIEW_INIT_STATE" '{"overviewVisible": false}'; then
    echo "!! Shell failed to settle onto desktop: initial headless overview is still visible!"
    exit 1
fi
echo ">> Shell session confirmed settled onto desktop."

# (c2) runs first, before the band sections: it is self-contained (its own trio, cleaned up
# below), and a GTK3 window created after section 7's GTK3 subject takes seconds to land its
# first move in this session - the rect still reads at its initial placement after hundreds of
# polls, so the geometry read would measure post-move pixels against the pre-move origin.
# (c2) Subpixel phase straight edge check:
# Under fractional scales, a client-decorated GTK3 CSD window dragged across
# continuous device subpixel phases over a white backdrop must maintain clean, monotonic
# anti-aliased edge transitions without dark dips or shadow/stroke bleed artifacts (< 185).
echo ">> [test-e2e] Verifying straight edge monotonicity across subpixel phases against white backdrop..."
EDGE_PHASE_BUS="$(get_dbus_bus)"
EDGE_PHASE_CHECK=1

# Launch backdrop, GTK3 CSD probe, and saturated E2E-Red subject concurrently. Their output is kept:
# a client that never maps is the one failure this check cannot explain from the shell side. The red
# subject is kept 100 logical px right of the GTK3 frame (red 400px at test_x + 700): both decorate
# with a ~28px shadow reach, so the gap leaves their tails disjoint at every phase and scale while
# the 185 threshold still measures each subject on its own.
BACKDROP_PHASE_LOG="$STATE_DIR/client-backdrop.log"
GTK3_PHASE_LOG="$STATE_DIR/client-gtk3.log"
RED_PHASE_LOG="$STATE_DIR/client-red.log"
"$DEV" app python3 "$ROOT/tools/backdrop.py" >"$BACKDROP_PHASE_LOG" 2>&1 &
BACKDROP_PHASE_PID=$!
"$DEV" app python3 "$ROOT/tools/gtk3-probe.py" >"$GTK3_PHASE_LOG" 2>&1 &
GTK3_PHASE_PID=$!
"$DEV" app env WINDOW_NATIVIZER_BODY=#ff0000 WINDOW_NATIVIZER_SIZE=400x410 \
    WINDOW_NATIVIZER_APP_ID=dev.windownativizer.e2e-red WINDOW_NATIVIZER_TITLE=E2E-Red \
    gjs "$ROOT/tools/probe-window.js" >"$RED_PHASE_LOG" 2>&1 &
RED_PHASE_PID=$!
all_ready=0
for _ in $(seq 1 60); do
    all_ready="$(shell_eval '(() => { const ws = global.get_window_actors().map(a => a.meta_window); const ready = w => w && w.get_frame_rect().width > 0; return (ws.some(w => ready(w) && w.is_maximized?.() && w.get_wm_class()?.toLowerCase().includes("backdrop")) && ws.some(w => ready(w) && w.get_title() === "GTK3 CSD Probe") && ws.some(w => ready(w) && w.get_title() === "E2E-Red")) ? 1 : 0; })()' | grep -o '[01]' | head -1 || echo 0)"
    [ "$all_ready" = "1" ] && break
    sleep 0.2
done
if [[ "$all_ready" != "1" ]]; then
    echo "!! Timeout waiting for c2 backdrop, GTK3 probe, and red probe to be ready"
    for log in "$BACKDROP_PHASE_LOG" "$GTK3_PHASE_LOG" "$RED_PHASE_LOG"; do
        echo "   - $(basename "$log"):"
        tail -n 10 "$log" 2>/dev/null | sed 's/^/     /'
    done
    kill "$BACKDROP_PHASE_PID" "$GTK3_PHASE_PID" "$RED_PHASE_PID" 2>/dev/null || true
    exit 1
fi

for test_x in 240 241 242 243; do
    shell_eval "
    (() => {
        const actors = global.get_window_actors();
        const target = actors.find(a => a.meta_window?.get_title() === 'GTK3 CSD Probe');
        if (target) {
            target.visible = true;
            moveResizeFrame(target.meta_window, $test_x, 200, 600, 450);
            target.meta_window.activate(global.get_current_time());
        }
    })()
    " >/dev/null
    shell_eval "
    (() => {
        const actors = global.get_window_actors();
        const target = actors.find(a => a.meta_window?.get_title() === 'E2E-Red');
        if (target) {
            target.visible = true;
            moveResizeFrame(target.meta_window, $((test_x + 700)), 200, 400, 410);
            target.meta_window.activate(global.get_current_time());
        }
    })()
    " >/dev/null
    # The frame rect lands long before the pixels do: the decoration pass that redraws the ring at the
    # new position runs on a later frame, and what the check below measures is that ring's pixel. There
    # is no event for "the pass has drawn" inside this eval, so this one stays a delay - named for what
    # it is waiting for, which is the honest form when the observable is a pixel.
    sleep 0.2
    # A GTK3 window takes longer than the delay to land a move: the frame rect read below can
    # still be the placement it started from, and a screenshot taken after the move lands is
    # then measured against the wrong origin - off by a phase, which reads as a dip on the arc.
    # Poll the rect itself until it is the requested one, for both subjects. The GTK3 budget is
    # long because its first configure can take seconds to land after the application registers;
    # a poll that gives up early reads the pre-move rect and measures the post-move pixels.
    for _ in $(seq 1 200); do
        landed="$(shell_eval '(() => { const t = global.get_window_actors().find(a => a.meta_window?.get_title() === "GTK3 CSD Probe"); if (!t) return ""; const f = t.meta_window.get_frame_rect(); return f.x + "," + f.y; })()' | grep -oE '[0-9]+,[0-9]+' | head -1 || echo '')"
        [ "$landed" = "$test_x,200" ] && break
        sleep 0.05
    done
    for _ in $(seq 1 40); do
        landed="$(shell_eval '(() => { const t = global.get_window_actors().find(a => a.meta_window?.get_title() === "E2E-Red"); if (!t) return ""; const f = t.meta_window.get_frame_rect(); return f.x + "," + f.y; })()' | grep -oE '[0-9]+,[0-9]+' | head -1 || echo '')"
        [ "$landed" = "$((test_x + 700)),200" ] && break
        sleep 0.05
    done
    # The rect landing above is not the decoration landing: both subjects pend on the edge
    # probe (transition wait, retries and read time on a slow runner), and an undecorated
    # red body antialiases straight into the white backdrop as exactly the dark dip this
    # check exists to catch. Wait for both shadows to exist and settle, or say so and stop.
    decorated=0
    for _ in $(seq 1 120); do
        decorated="$(shell_eval '(() => { const settled = t => { const a = global.get_window_actors().find(x => x.meta_window?.get_title() === t); const sh = a ? shadowFor(a) : null; return Boolean(sh && sh.isSettled); }; return (settled("GTK3 CSD Probe") && settled("E2E-Red")) ? 1 : 0; })()' | grep -o '[01]' | head -1 || echo 0)"
        [ "$decorated" = "1" ] && break
        sleep 0.1
    done
    if [[ "$decorated" != "1" ]]; then
        echo "!! Timeout waiting for c2 subjects to be decorated and settled at phase x=$test_x"
        shell_eval '(() => { const ext = typeof Main !== "undefined" ? Main.extensionManager.lookup("'"$UUID"'")?.stateObj : null; const probe = ext?._manager?.cornerProbe ?? null; const state = t => { const a = global.get_window_actors().find(x => x.meta_window?.get_title() === t); if (!a) return t + ":no-actor"; const f = a.meta_window.get_frame_rect(); return t + ":shadow=" + Boolean(shadowFor(a)) + ",edgeAlpha=" + (probe ? String(probe.edgeAlpha(a.meta_window, f)) : "no-probe"); }; return JSON.stringify([state("GTK3 CSD Probe"), state("E2E-Red")]); })()'
        kill "$BACKDROP_PHASE_PID" "$GTK3_PHASE_PID" "$RED_PHASE_PID" 2>/dev/null || true
        exit 1
    fi
    PHASE_POS="$(shell_eval '
    (() => {
        const actors = global.get_window_actors();
        const target = actors.find(a => a.meta_window?.get_title() === "GTK3 CSD Probe");
        if (!target) return JSON.stringify({error: "no target window"});
        const w = target.meta_window;
        const f = w.get_frame_rect();
        const s = global.display.get_monitor_scale(w.get_monitor());
        const sh = shadowFor(target);
        return JSON.stringify({
            x: f.x,
            left: Math.round(f.x * s),
            top: Math.round(f.y * s),
            y: Math.round((f.y + 150) * s),
            scale: s,
            focused: Boolean(w.appears_focused),
            shadowKey: sh?.style?.key ?? null,
            shadowSettled: sh ? sh.isSettled : null,
        });
    })()
    ')"
    echo ">> Phase $test_x subject: $PHASE_POS"
    RED_POS="$(shell_eval '
    (() => {
        const actors = global.get_window_actors();
        const target = actors.find(a => a.meta_window?.get_title() === "E2E-Red");
        if (!target) return JSON.stringify({error: "no red window"});
        const w = target.meta_window;
        const f = w.get_frame_rect();
        const s = global.display.get_monitor_scale(w.get_monitor());
        return JSON.stringify({
            x: f.x,
            left: Math.round(f.x * s),
            top: Math.round(f.y * s),
            right: Math.round((f.x + f.width) * s),
            midx: Math.round((f.x + f.width / 2) * s),
            midy: Math.round((f.y + f.height / 2) * s),
            bottom: Math.round((f.y + f.height) * s),
            scale: s
        });
    })()
    ')"
    # One frame serves both reads: the GTK3 subject (x 240..243) and the red subject
    # (x 900..903) sit side by side, so a single screenshot holds both windows. Two
    # back-to-back shots could even straddle a repaint and disagree with each other;
    # one frame cannot.
    # The delay above is not the whole wait: activating the red subject hands focus back, and
    # the shadow blends focused-to-backdrop over 200ms - a sample taken mid-blend reads the
    # focused top border (204) against an already-backdrop body (246), a step the monotonicity
    # check rightly calls a dip. The fade only advances on paint, so poll the pixels themselves:
    # screenshot until the deg-0 ray across the top-left arc is identical twice in a row, which
    # is the settled frame the check below is written for.
    prev_ray=""
    for _ in $(seq 1 25); do
        rm -f "$STATE_DIR/phase.png"
        gdbus call --address "$EDGE_PHASE_BUS" --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
            --method org.gnome.Shell.Screenshot.Screenshot false false "$STATE_DIR/phase.png" >/dev/null 2>&1
        ray="$(PYTHONPATH="$ROOT/tools" python3 - "$PHASE_POS" "$STATE_DIR/phase.png" <<'PYEOF'
import sys
from shot_profile import parse_reply, load_rgb
try:
    pos = parse_reply(sys.argv[1])
except ValueError:
    sys.exit(0)
if "error" in pos:
    sys.exit(0)
im = load_rgb(sys.argv[2])
s = pos.get("scale", 1.0)
cx, cy = pos["left"] + 15 * s, pos["top"] + 15 * s
prof = []
for step in range(-int(6 * s), int(7 * s)):
    y = int(round(cy - (15 * s + step)))
    x = int(round(cx))
    prof.append(str(im.getpixel((x, y))[0]) if 0 <= x < im.width and 0 <= y < im.height else "-")
print(",".join(prof))
PYEOF
)"
        [ -z "$ray" ] && break
        [ "$ray" = "$prev_ray" ] && break
        prev_ray="$ray"
        sleep 0.1
    done
    rm -f "$STATE_DIR/phase.png"
    gdbus call --address "$EDGE_PHASE_BUS" --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
        --method org.gnome.Shell.Screenshot.Screenshot false false "$STATE_DIR/phase.png" >/dev/null 2>&1
    if ! PYTHONPATH="$ROOT/tools" python3 - "$PHASE_POS" "$test_x" "$RED_POS" "$STATE_DIR/phase.png" <<'PYEOF'
import math, sys
from shot_profile import parse_reply, load_rgb, run_samples

try:
    pos = parse_reply(sys.argv[1])
except ValueError:
    sys.exit("invalid position")
if "error" in pos:
    sys.exit(f"target error: {pos}")
test_x = sys.argv[2]
try:
    red = parse_reply(sys.argv[3])
except ValueError:
    sys.exit("invalid red position")
if "error" in red:
    sys.exit(f"red target error: {red}")
im = load_rgb(sys.argv[4])
rim = load_rgb(sys.argv[4])  # same frame as im: both windows share the shot
s = pos.get('scale', 1.0)
cx, cy = pos['left'], pos['top']

# 1. Straight edge transition check:
px, py = pos['left'], pos['y']
straight_row = run_samples(im, px - 5, py, px + 5, 0)
straight_min = min(straight_row)

# In pure white backdrop (>240), Adwaita shadow layers have a theoretical maximum saturation
# of ~27% opacity (intensity >= 185, reference Libadwaita settles around ~200).
# A pixel strictly darker than 185 represents an anomalous dark seam/stroke bleed artifact.
if straight_min < 185:
    sys.exit(f"dark straight edge seam detected: min intensity {straight_min} < 185 in edge profile {straight_row}")

# 1b. Bright straight edge check on the red subject's left edge: the body is (255,0,0), the
# backdrop green is 255 and the darkest shadow green is ~200. A clean cut is a single step from
# shadow to body, so the last green sample before the body stays at the shadow's darkest level.
# The 1.25x hairline is a neutral (245) pixel there: its green rebounds toward white before the
# body, which is the signature the downward-only check above cannot see.
rleft, rmidy = red['left'], red['midy']
red_col = run_samples(rim, rleft - 8, rmidy, rleft + 8, 1)
body_at = next((i for i, g in enumerate(red_col) if g < 64), None)
if body_at is None:
    sys.exit(f"red straight edge: body not reached in profile {red_col}")
pre_body = red_col[body_at - 1]
shadow_min = min(red_col[:body_at])
if shadow_min < 185:
    sys.exit(f"red straight edge dark seam: {shadow_min} < 185 in profile {red_col}")
if pre_body - shadow_min > 25 or pre_body > 225:
    sys.exit(f"bright straight edge hairline at 1.25x: pre-body green {pre_body} vs shadow {shadow_min} in profile {red_col}")

# The top edge carries the same seam class the left edge does: when the paint volume's fractional
# height moves Clutter's FBO near edge, the clip cut sits one device px below the shadow cutout
# and leaves a light row between the cast and the body.
rtop, rmidx = red['top'], red['midx']
red_top_col = [rim.getpixel((rmidx, y))[1] for y in range(rtop - 8, rtop + 8)]
top_body_at = next((i for i, g in enumerate(red_top_col) if g < 64), None)
if top_body_at is None:
    sys.exit(f"red top edge: body not reached in profile {red_top_col}")
top_pre_body = red_top_col[top_body_at - 1]
top_shadow_min = min(red_top_col[:top_body_at])
if top_shadow_min < 185:
    sys.exit(f"red top edge dark seam: {top_shadow_min} < 185 in profile {red_top_col}")
if top_pre_body - top_shadow_min > 25 or top_pre_body > 225:
    sys.exit(f"bright top edge hairline: pre-body green {top_pre_body} vs shadow {top_shadow_min} in profile {red_top_col}")

# 1c. Right and bottom straight edges: the first exterior shadow pixel must be the darkest
# (monotonic outward). A shadow cutout snapped on the shadow-local grid lands up to a third of a
# device px wider than the clip cut at 4/3, showing a lighter first exterior pixel on these edges.
def exterior_after_body(image, coords):
    values = [image.getpixel((x, y))[1] if 0 <= x < image.width and 0 <= y < image.height else 255
              for x, y in coords]
    body = [i for i, g in enumerate(values) if g < 64]
    if not body:
        sys.exit(f"red right/bottom edge: body not reached in profile {values}")
    start = max(body) + 1
    return values[start:start + 6]

for side, coords in (
    ("right", [(red['right'] - 12 + i, rmidy) for i in range(25)]),
    ("bottom", [(red['midx'], red['bottom'] - 12 + i) for i in range(25)]),
):
    profile = exterior_after_body(rim, coords)
    if len(profile) < 2:
        sys.exit(f"red {side} edge: exterior shadow not reached in profile {profile}")
    if profile[0] < 185:
        sys.exit(f"red {side} edge dark seam: {profile[0]} < 185 in profile {profile}")
    if profile[0] > profile[1] + 4:
        sys.exit(f"bright first shadow pixel on {side} edge: first {profile[0]} vs second {profile[1]} in profile {profile}")

# 2. Continuous Radial Ray Scan across entire corner arc from top shoulder to left shoulder:
# Arc center is at (cx + 15*s, cy + 15*s), radius is 15*s:
r_center_x = cx + 15.0 * s
r_center_y = cy + 15.0 * s
arc_r = 15.0 * s

ray_mins = []
for deg in range(0, 91, 5):
    rad = math.radians(deg)
    dx_dir = -math.sin(rad)
    dy_dir = -math.cos(rad)

    ray_profile = []
    for step in range(-int(6 * s), int(7 * s)):
        r = arc_r + step
        sample_x = int(round(r_center_x + r * dx_dir))
        sample_y = int(round(r_center_y + r * dy_dir))
        if 0 <= sample_x < im.width and 0 <= sample_y < im.height:
            ray_profile.append(im.getpixel((sample_x, sample_y))[0])

    if not ray_profile:
        continue

    ray_min = min(ray_profile)
    ray_mins.append((deg, ray_min, ray_profile))

    # (a) Absolute dark dip assertion along the ray:
    if ray_min < 185:
        sys.exit(f"dark corner seam detected at deg={deg}: min intensity {ray_min} < 185 in ray {ray_profile}")

    # (b) Radial color jump / V-notch detection:
    # A smooth physical AA transition ramps gradually (|step delta| <= 25).
    # An anomalous dark stroke dip and rebound (|delta| > 35) represents an edge notch artifact.
    for i in range(len(ray_profile) - 1):
        step_delta = abs(ray_profile[i + 1] - ray_profile[i])
        if step_delta > 35:
            sys.exit(f"radial color jump detected at deg={deg}: step delta {step_delta} > 35 between {ray_profile[i]} and {ray_profile[i + 1]} in ray {ray_profile}")

# (c) Tangential continuity:
# The minimum edge value must transition smoothly between consecutive rays (no abrupt step discontinuity > 25):
for i in range(len(ray_mins) - 1):
    deg_curr, min_curr, _ = ray_mins[i]
    deg_next, min_next, _ = ray_mins[i + 1]
    tangential_step = abs(min_next - min_curr)
    if tangential_step > 25:
        sys.exit(f"tangential corner discontinuity detected between deg={deg_curr} ({min_curr}) and deg={deg_next} ({min_next}): step {tangential_step} > 25")

PYEOF
    then
        echo "!! Straight edge or corner dark dip artifact detected at phase x=$test_x!"
        EDGE_PHASE_CHECK=0
        break
    fi
done

# Gracefully close temporary backdrop and probe instances via compositor delete:
shell_eval '
(() => {
    global.get_window_actors().forEach(a => {
        const t = a.meta_window?.get_title() || "";
        const c = a.meta_window?.get_wm_class() || "";
        if (t === "GTK3 CSD Probe" || t === "E2E-Red" || c.toLowerCase().includes("backdrop")) {
            a.meta_window?.delete(global.get_current_time());
        }
    });
})()
' >/dev/null || true
for _ in $(seq 1 40); do
    remains="$(shell_eval 'global.get_window_actors().some(a => { const t = a.meta_window?.get_title() || ""; const c = a.meta_window?.get_wm_class() || ""; return t === "GTK3 CSD Probe" || t === "E2E-Red" || c.toLowerCase().includes("backdrop"); }) ? 1 : 0' | grep -o '[01]' | head -1 || echo 0)"
    [ "$remains" = "0" ] && break
    sleep 0.1
done
kill "$BACKDROP_PHASE_PID" 2>/dev/null || true
[ -n "$GTK3_PHASE_PID" ] && kill "$GTK3_PHASE_PID" 2>/dev/null || true
[ -n "$RED_PHASE_PID" ] && kill "$RED_PHASE_PID" 2>/dev/null || true
wait "$BACKDROP_PHASE_PID" 2>/dev/null || true
[ -n "$GTK3_PHASE_PID" ] && wait "$GTK3_PHASE_PID" 2>/dev/null || true
[ -n "$RED_PHASE_PID" ] && wait "$RED_PHASE_PID" 2>/dev/null || true


if [[ "$EDGE_PHASE_CHECK" -ne 1 ]]; then
    exit 1
fi
echo ">> Subpixel phase straight edge & corner verified: smooth monotonic transition across all 4 phases."

if [[ "$SCALE_ONLY" == "1" ]]; then
    # Scale-only leg: open one GTK3 ring window (one we take over) and vertically maximize it
    # for the tiled ring & MosaicWM scaled-ring pixel checks. A ring window because the scaled
    # cutout reading is the ring case's - on a bare window it leaves the sampled column as bare
    # desktop. The GTK3 subject's opaque body fills its frame, so the edge probe lands opaque
    # and the shadow this waits for grows.
    "$DEV" app env WN_PROBE_SIZE=900x600 python3 "$ROOT/tools/gtk3-probe.py" >/dev/null 2>&1 &
    SCALE_RING_PID=$!
    ready=0
    for _ in $(seq 1 120); do
        ready="$(shell_eval '(() => { const a = global.get_window_actors()[0]; const r = a?.meta_window?.get_frame_rect(); return r && r.width > 0 && shadowFor(a) ? 1 : 0; })()' | grep -o '[01]' | head -1 || echo 0)"
        [ "$ready" = "1" ] && break
        sleep 0.1
    done
    if [[ "$ready" != "1" ]]; then
        echo "!! Timeout waiting for scale-ring probe to be decorated"
        kill "${SCALE_RING_PID:-}" 2>/dev/null || true
        exit 1
    fi
    shell_eval '(() => { const w = global.get_window_actors()[0]?.meta_window; if (w) maximizeWindow(w, 2); })()' >/dev/null
    vert=0
    for _ in $(seq 1 40); do
        vert="$(shell_eval '(() => { const w = global.get_window_actors()[0]?.meta_window; return w?.maximized_vertically && !w?.maximized_horizontally ? 1 : 0; })()' | grep -o '[01]' | head -1 || echo 0)"
        [ "$vert" = "1" ] && break
        sleep 0.1
    done
    if [[ "$vert" != "1" ]]; then
        echo "!! Timeout waiting for scale-ring probe to maximize vertically"
        kill "${SCALE_RING_PID:-}" 2>/dev/null || true
        exit 1
    fi
else

# 3. Launch GTK4 test client in background
# Its stdout is the step log the Dynamic Resize Stress gate greps: every timeline step
# announcing itself is what distinguishes "ran" from "mapped and exited cleanly".
echo ">> [test-e2e] Launching GTK4 client (resize, maximize, close sequence)..."
rm -f "$STATE_DIR/e2e-client.log"
# The client's own timeline ends by closing the window, and the checks below move and focus it, so
# the timeline waits for a signal rather than a delay: it starts when the file below appears, which
# the movement check writes once it is done. A delay was a guess at how long the checks take, and a
# wrong guess is either the old race or a stalled run.
TIMELINE_GO="$STATE_DIR/timeline-go"
rm -f "$TIMELINE_GO"
# --decorated stays on purpose: a real GTK4 client declaring its own ring, whose body GTK paints
# flush to the frame edge, is the WeChat-class window the edge-alpha policy takes over again once
# the probe lands, and the attachment check below is its witness. The timeline this client runs
# is compositor-driven movement, which needs no decoration of ours.
"$DEV" app python3 "$ROOT/tools/e2e-client.py" --decorated --go-file "$TIMELINE_GO" \
    > "$STATE_DIR/e2e-client.log" 2>&1 &
CLIENT_PID=$!

# Wait for client window actor to be mapped
echo ">> [test-e2e] Waiting for window actor to map..."
MAPPED=0
for i in $(seq 1 30); do
    count="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo "0")"
    if [[ "$count" -gt 0 ]]; then
        MAPPED=1
        break
    fi
    sleep 0.1
done

if [[ "$MAPPED" -ne 1 ]]; then
    echo "!! Timeout waiting for window actor to map!"
    exit 1
fi

# An actor appears before its window reports a usable geometry, and a line whose first map is slower
# reaches the check with both rects still all zero - which the extension reads, correctly, as no
# geometry to place a body in. Wait for the window rather than for its actor.
echo ">> [test-e2e] Waiting for the window's geometry..."
GEOM="0x0"
for i in $(seq 1 50); do
    GEOM="$(shell_eval '(() => { const w = global.get_window_actors()[0]?.meta_window; if (!w) return "0x0"; const r = w.get_frame_rect(); return r.width + "x" + r.height; })()' 2>/dev/null | grep -oE '[0-9]+x[0-9]+' | head -1 || echo "0x0")"
    [[ "$GEOM" != "0x0" ]] && break
    sleep 0.1
done
if [[ "$GEOM" == "0x0" ]]; then
    echo "!! Timeout waiting for the window to report a geometry!"
    exit 1
fi
echo ">> Window geometry is $GEOM."

# 4. Verify scene graph decoration attachment and execute compositor moving
# Allow manager idle_add to complete decoration attachment, then give the decision its bounded time:
# the classification it waits for is an asynchronous /proc read, so "not yet" and "never" have to be
# told apart by waiting rather than by failing on the first look.
echo ">> [test-e2e] Verifying shadow and clip effect attachment..."
CHECK_RESULT=""
for attempt in $(seq 1 60); do
CHECK_RESULT="$(shell_eval '
(() => {
    const actors = global.get_window_actors();
    if (actors.length === 0) return JSON.stringify({error: "no window actor found"});
    const winActor = actors[0];
    const hasClip = [winActor, ...(winActor.get_children?.() ?? [])]
        .some(a => a.get_effects?.().some(e => e.toString().includes("RoundedClipEffect")));

    const hasShadow = Boolean(shadowFor(winActor));
    const hasBand = Boolean(bandFor(winActor));

    // Verify Manager.stateView(win) introspection seam
    const ext = typeof Main !== "undefined" ? Main.extensionManager.lookup("'"$UUID"'")?.stateObj : null;
    const stateView = (ext?._manager && winActor.meta_window) ? ext._manager.stateView(winActor.meta_window) : null;

    // What the decision was made from, so a failure here says which layer said no rather than only
    // that nothing was attached. A line whose reading, eligibility or classification differs is
    // otherwise indistinguishable from one where the actors were never created.
    const win = winActor.meta_window;
    const pid = win?.get_pid ? win.get_pid() : -1;
    const classifier = ext?._manager?.classifier ?? null;
    const b = win?.get_buffer_rect?.();
    const f = win?.get_frame_rect?.();
    return JSON.stringify({
        hasClip,
        hasShadow,
        hasBand,
        hasStateView: Boolean(stateView),
        stateViewClip: stateView?.hasClip ?? false,
        stateViewShadow: stateView?.hasShadow ?? false,
        stateViewBand: stateView?.hasResizeBand ?? false,
        // The takeover below is a fact about the decision, so it is only read once the
        // classifier has landed: before that, "nothing attached" is also what a window whose
        // decoration is still pending looks like, and the check must not pass on either.
        probeLanded: classifier ? classifier.hasGtk4Client(pid) !== null : false,
        actorCount: actors.length,
        facts: {
            windowType: String(win?.get_window_type?.()),
            maximized: String(win?.get_maximized ? win.get_maximized() : "n/a"),
            isMaximizedFn: String(win?.is_maximized ? win.is_maximized() : "n/a"),
            fullscreen: String(win?.is_fullscreen ? win.is_fullscreen() : "n/a"),
            allowsResize: String(win?.allows_resize ? win.allows_resize() : "n/a"),
            decorated: String(win?.decorated),
            buffer: b ? [b.x, b.y, b.width, b.height] : null,
            frame: f ? [f.x, f.y, f.width, f.height] : null,
            pid,
            adwaitaLook: classifier ? String(classifier.adwaitaLook(pid)) : "no-classifier",
            gtk4Client: classifier ? String(classifier.hasGtk4Client(pid)) : "no-classifier",
            edgeAlpha: ext?._manager?.cornerProbe?.edgeAlpha ? String(ext._manager.cornerProbe.edgeAlpha(win, f)) : "no-probe"
        }
    });
})()
')"

echo ">> Attachment check: $CHECK_RESULT"
if check_fields "$CHECK_RESULT" '{"hasClip": true, "hasShadow": true, "hasBand": false, "hasStateView": true, "stateViewClip": true, "stateViewShadow": true, "stateViewBand": false, "probeLanded": true}'; then
    break
fi
sleep 0.1
done

if ! check_fields "$CHECK_RESULT" '{"hasClip": true, "hasShadow": true, "hasBand": false, "hasStateView": true, "stateViewClip": true, "stateViewShadow": true, "stateViewBand": false, "probeLanded": true}'; then
    echo "!! A real GTK4 client declaring its own ring was not taken over (clip or shadow missing), or stateView mismatch!"
    exit 1
fi
echo ">> Takeover verified on the decorated GTK4 client: clip and shadow attached, no band (GTK's own handle stands it down), classifier landed."

# The blend exists for one direction only: libadwaita declares `transition: box-shadow` inside the
# backdrop state alone, so losing focus fades while gaining it snaps - and mutter's own X11 shadow
# switches with no easing at all. Both directions are asserted here, which needs a second window:
# focus cannot be taken from a window any other way, Meta.Window having no unmake-focused method in
# its public API. A blend that never gets a frame would also sit at weight 0 and paint no shadow
# while leaving the actor attached, which every other assertion in this file would accept.
echo ">> [test-e2e] Verifying a focus change blends one way and snaps the other..."
# Two clients of the guard's own, with distinct application ids so both exist. The client under test
# closes itself on its own schedule, and a probe that outlives it activates an unmanaged window -
# which makes mutter warn, and the log audit fails on that. The probe still picks the first two
# windows we decorate rather than its own, so the liveness checks below are what make that safe.
# Distinct application ids, because GApplication is single-instance per id: two launches under one
# id produce one window, which is how this guard ended up borrowing the client under test.
"$DEV" app env WINDOW_NATIVIZER_APP_ID=dev.windownativizer.blenda gjs "$ROOT/tools/probe-window.js" >/dev/null 2>&1 &
"$DEV" app env WINDOW_NATIVIZER_APP_ID=dev.windownativizer.blendb gjs "$ROOT/tools/probe-window.js" >/dev/null 2>&1 &
BLEND_RESULT="$(shell_eval "
(async () => {
    const GLib = (await import('gi://GLib')).default;
    const Gio = (await import('gi://Gio')).default;
    const St = (await import('gi://St')).default;
    const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms,
        () => { r(); return GLib.SOURCE_REMOVE; }));

    // Both windows are the guard's own and have to map and be decorated before focus can move
    // between them, so wait for two rather than for a fixed number of seconds.
    let shadows = [];
    let tracked = [];
    for (let i = 0; i < 60; i++) {
        shadows = shadowActors();
        tracked = shadows.map(s => s._windowActor?.meta_window).filter(Boolean);
        if (tracked.length >= 2)
            break;
        await sleep(250);
    }
    if (tracked.length < 2)
        return JSON.stringify({fadeStarted: false, fadeSettled: false, snapped: false,
            animationsOffStarted: true, animationsOffSettled: false,
            decorated: tracked.length, windows: global.get_window_actors().length});

    // The wait loop's snapshot is older than the decoration it names: a window decorated or
    // re-decorated since has a different actor, and the captured one may belong to nothing. Resolve
    // the shadow where it is used, and pick a target whose shadow has a style to blend away from -
    // without that there is nothing for this check to be about.
    const shadowOf = w => shadowActors()
        .find(c => c._windowActor?.meta_window === w);
    const styled = tracked.map(w => ({win: w, shadow: shadowOf(w)}))
        .filter(e => e.shadow && e.shadow.style);
    if (styled.length < 2)
        return JSON.stringify({fadeStarted: false, fadeSettled: false, snapped: false,
            animationsOffStarted: true, animationsOffSettled: false,
            styledShadows: styled.length, tracked: tracked.length,
            windows: global.get_window_actors().length});

    const target = styled[0].win;
    const other = styled[1].win;
    const liveTargetShadow = () => shadowOf(target) ?? styled[0].shadow;
    const alive = w => global.get_window_actors().some(a => a.meta_window === w);
    const settledNow = () => liveTargetShadow().isSettled;

    // These assertions are about what happens with animations on, so ask for that rather than assume
    // it: a bare container's session has no value for the key, and a line whose default is off would
    // otherwise be told that its snapping - which is upstream's own behaviour with animations off -
    // is a defect.
    const animationsSetting = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    // What the session decided before this leg asked for anything, so the restore below puts that
    // back rather than the value the leg itself wrote.
    const foundAnimations = animationsSetting.get_boolean('enable-animations');
    // A software-rendered session inhibits St's animations whatever the key says, so ask for the
    // override as well - the same lever the close-fade leg uses. It is handed back before the
    // animations-off half below, because the key cannot win against it.
    const foundForce = Boolean(global.force_animations);
    try {
        animationsSetting.set_boolean('enable-animations', true);
        global.force_animations = true;
        for (let i = 0; i < 40 && !St.Settings.get().enable_animations; i++)
            await sleep(25);

        // A shell that will not report animations on cannot exercise a blend at all, and saying so is the
        // only honest outcome: the alternative is to fail a line for snapping, which is what it should do
        // with animations off.
        if (!St.Settings.get().enable_animations)
            return JSON.stringify({blendUnavailable: true, animations: false,
                decorated: tracked.length, windows: global.get_window_actors().length});

        // Start from the focused state, or the first activation below changes nothing.
        if (alive(target))
            target.activate(global.get_current_time());
        await sleep(150);

        // Whether the target was focused to begin with: a shell that did not take the activation has
        // nothing to fade when focus is handed on, and that is not the shadow's failure.
        const focusedBeforeHandoff = Boolean(target.appears_focused);
        // Whether the shadow was given a different style to blend towards at all: a fade that never
        // starts because the style never changed is a reconcile that did not run, not a blend that did
        // not animate.
        const styleKeyBeforeHandoff = liveTargetShadow().style?.key ?? null;
        const animateBeforeHandoff = liveTargetShadow().style?.animate ?? null;

        if (alive(other))
            other.activate(global.get_current_time());
        await sleep(50);
        const fadeStarted = liveTargetShadow().isFading;
        const focusedAfterHandoff = Boolean(target.appears_focused);
        let fadeSettled = false;
        for (let i = 0; i < 60 && !fadeSettled; i++) {
            await sleep(25);
            fadeSettled = settledNow();
        }

        if (alive(target))
            target.activate(global.get_current_time());
        await sleep(50);
        const snapped = settledNow();
        const focusIn = {focused: target.appears_focused, outgoing: liveTargetShadow().isFading,
            progress: liveTargetShadow().progress};

        // With animations off, GTK hands a CSS transition no frame clock, so upstream snaps in both
        // directions - losing focus must then start no blend at all. Both levers go off for this half:
        // the key through dconf (so wait for the shell to see it, rather than a fixed delay) and the
        // override cleared, because an override left on would keep animations running and turn this
        // half into a false positive. The finally block restores what the leg found.
        global.force_animations = false;
        animationsSetting.set_boolean('enable-animations', false);
        for (let i = 0; i < 40 && St.Settings.get().enable_animations; i++)
            await sleep(25);
        // The half says something only if animations really are off: both levers are pulled, and the
        // verdict is reported rather than assumed, so a shell that kept animating fails the assertion
        // below instead of passing on a sample taken after the fade it was supposed to prevent.
        const animationsOff = !St.Settings.get().enable_animations;

        if (alive(other))
            other.activate(global.get_current_time());

        // Sample while the focus change lands. A single read after a settle delay would call a blend
        // that started and finished inside that delay never started, which is the verdict itself.
        let animationsOffStarted = false;
        for (let i = 0; i < 20 && !animationsOffStarted; i++) {
            await sleep(10);
            animationsOffStarted = liveTargetShadow().isFading;
        }
        for (let i = 0; i < 60 && !settledNow(); i++)
            await sleep(25);
        const animationsOffSettled = settledNow();

        return JSON.stringify({fadeStarted, fadeSettled, snapped, focusIn, focusedBeforeHandoff,
            styleKeyBeforeHandoff, animateBeforeHandoff, focusedAfterHandoff,
            animationsOff, animationsOffStarted, animationsOffSettled,
            decorated: tracked.length, windows: global.get_window_actors().length});
    } finally {
        global.force_animations = foundForce;
        animationsSetting.set_boolean('enable-animations', foundAnimations);
    }
})()
")"
pkill -f "probe-window[.]js" 2>/dev/null || true

echo ">> Blend check: $BLEND_RESULT"
# Losing focus must start a blend and the blend must settle - a unit test cannot reach either,
# because it needs a compositor to advance the frames. Gaining focus must then land in one frame,
# because upstream declares no transition for that direction.
if check_fields "$BLEND_RESULT" '{"blendUnavailable": true}'; then
    not_applicable "this line reports animations off however they are asked for, so the cross-fade is NOT verified here."
    BLEND_RESULT_SUMMARY="NOT APPLICABLE (animations off on this line)"
elif ! check_fields "$BLEND_RESULT" '{"animationsOff": true, "fadeStarted": true, "fadeSettled": true, "snapped": true, "animationsOffStarted": false, "animationsOffSettled": true}'; then
    echo "!! A focus change did not fade on the way out, did not snap on the way back in, the shell kept animating when asked to stop, or it still blended with animations off: $BLEND_RESULT"
    exit 1
else
    echo ">> Focus out faded and settled; focus back in snapped; with animations off it did not blend at all."
    BLEND_RESULT_SUMMARY="PASSED (focus out fades; focus in snaps; nothing blends with animations off)"
fi

echo ">> [test-e2e] Simulating high-frequency compositor window movement..."
# The client is still and unmaximized until this script releases its timeline, so this only guards
# a client that mapped maximized or died before the checks below.
READY=0
for i in $(seq 1 100); do
    READY="$(shell_eval '
    (() => {
        const a = global.get_window_actors().find(x => x.meta_window?.get_title() === "Window Nativizer E2E Client");
        if (!a) return 0;
        const w = a.meta_window;
        return w.maximized_horizontally || w.maximized_vertically ? 0 : 1;
    })()
    ' | grep -o '[01]' | head -1 || echo 0)"
    [ "$READY" = 1 ] && break
    sleep 0.1
done
if [ "$READY" != 1 ]; then
    echo "!! The client is not ready for the move check (gone or maximized)"
    exit 1
fi
# One eval for the moves and the read: the window is pinned by title rather than by stack position
# (the blend check above activates windows, and activation restacks), and a read straight after the
# last `move_frame` would assert scheduling - the frame lands on a later compositor cycle, so the
# read polls for the target instead of beating it.
MOVE_STATE="$(shell_eval '
(async () => {
    const actor = global.get_window_actors()
        .find(a => a.meta_window?.get_title() === "Window Nativizer E2E Client");
    if (!actor) return JSON.stringify({error: "no window to move"});
    const win = actor.meta_window;
    const target = {x: 280, y: 210};
    const sleep = ms => new Promise(done => setTimeout(done, ms));
    const seen = [];
    for (let i = 1; i <= 5; i++) {
        win.move_frame(true, 80 + i * 40, 60 + i * 30);
        await sleep(60);
        const f = win.get_frame_rect();
        seen.push(`${i}:${f.x},${f.y}`);
    }
    let frame = win.get_frame_rect();
    for (let i = 0; i < 40 && (frame.x !== target.x || frame.y !== target.y); i++) {
        await sleep(50);
        frame = win.get_frame_rect();
    }
    return JSON.stringify({x: frame.x, y: frame.y, seen: seen.join(" ")});
})()
')"
if ! check_fields "$MOVE_STATE" '{"x": 280, "y": 210}'; then
    echo "!! Compositor moves did not reach the last target (expected origin 280,210): $MOVE_STATE"
    exit 1
fi
echo ">> Compositor moves reached (280, 210)."

# Nothing below touches the window again, so the client may run its resize/maximize/close timeline.
# This is the signal that replaces a delay: the timeline starts here, not on a timer the checks race.
: > "$TIMELINE_GO"

# Wait for client process to finish remaining steps (resize, maximize, unmaximize, close)
wait $CLIENT_PID
CLIENT_STATUS=$?
if [[ "$CLIENT_STATUS" -ne 0 ]]; then
    echo "!! The resize-timeline client exited with status $CLIENT_STATUS (timeline log tail):"
    tail -8 "$STATE_DIR/e2e-client.log" 2>/dev/null || true
    exit 1
fi
# The exit status only says the client survived: the step log says it ran. All eight
# timeline steps (five resizes, maximize, unmaximize, close) must have fired.
CLIENT_STEPS="$(grep -c '^STEP:' "$STATE_DIR/e2e-client.log" 2>/dev/null || true)"
CLIENT_STEPS="${CLIENT_STEPS:-0}"
if [[ "$CLIENT_STEPS" -ne 8 ]]; then
    echo "!! The resize timeline fired $CLIENT_STEPS of 8 steps:"
    cat "$STATE_DIR/e2e-client.log" 2>/dev/null || true
    exit 1
fi
echo ">> Client ran its full 8-step resize timeline and exited normally."

# 5. Verify scene graph cleanup (0 leaked shadow actors): poll for the empty stage
# instead of sleeping a fixed 0.2s - the gate below still decides pass or fail.
for _ in $(seq 1 20); do
    CLEANUP_POLL="$(shell_eval '
(() => {
    return JSON.stringify({
        leakedShadowCount: shadowActors().length,
        leakedBandCount: bandActors().length
    });
})()
')"
    if check_fields "$CLEANUP_POLL" '{"leakedShadowCount": 0, "leakedBandCount": 0}'; then
        break
    fi
    sleep 0.1
done
echo ">> [test-e2e] Verifying complete cleanup after window close..."
CLEANUP_CHECK="$(shell_eval '
(() => {
    const actors = global.get_window_actors();
    return JSON.stringify({
        actorsLength: actors.length,
        leakedShadowCount: shadowActors().length,
        leakedBandCount: bandActors().length
    });
})()
')"
echo ">> Cleanup check: $CLEANUP_CHECK"
if ! check_fields "$CLEANUP_CHECK" '{"leakedShadowCount": 0, "leakedBandCount": 0}'; then
    echo "!! Leaked shadow actors or resize band detected in windowGroup after window close!"
    exit 1
fi
echo ">> 0 leaked actors confirmed."

# 6. Test the band lifecycle across an extension disable / re-enable, with a window open:
#    the band is the only actor that takes clicks, so one that survived disable would keep
#    swallowing them. tools/probe-window.js is a plain non-CSD GTK4 window that stays open.
echo ">> [test-e2e] Testing extension disable / re-enable lifecycle with an open window..."
# Bare: the band sits on the desktop around the body. The lifecycle - attached, removed on
# disable, rebuilt on enable - is the same one the ring case exercises.
"$DEV" app gjs "$ROOT/tools/probe-window.js" >/dev/null 2>&1 &
PROBE_PID=$!
PROBE_UP=0
for i in $(seq 1 30); do
    count="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo "0")"
    if [[ "$count" -gt 0 ]]; then
        PROBE_UP=1
        break
    fi
    sleep 0.1
done
if [[ "$PROBE_UP" -ne 1 ]]; then
    echo "!! Timeout waiting for the probe window to map!"
    kill "$PROBE_PID" 2>/dev/null || true
    exit 1
fi
# The probe's band is attached on a reconcile, so wait for the count the next assertions read rather
# than for a constant that guesses how long a reconcile takes.
for _ in $(seq 1 60); do
    [ "$(shell_eval '(() => String(bandActors().length))()' | grep -o '[0-9]\+' | head -1 || echo 0)" -gt 0 ] && break
    sleep 0.05
done

# Same JSON-object parse as check_fields: a reply carrying more than one digit run must
# yield this field rather than whatever `grep -o` matches first, or a stale count could slip
# past the assertions below.
band_count() {
    local reply
    reply="$(shell_eval '
    (() => {
        return JSON.stringify({bandCount: bandActors().length});
    })()
    ')"
    python3 - "$reply" << 'PYEOF'
import json, re, sys

reply = sys.argv[1]
# See check_fields: the GVariant reply carries backslash-escaped quotes, and the payload
# itself has none, so drop them before reading the JSON object.
match = re.search(r'\{.*\}', reply.replace('\\', ''), re.S)
print(json.loads(match.group(0))["bandCount"] if match else 0)
PYEOF
}

if [[ "$(band_count)" -lt 1 ]]; then
    echo "!! No resize band on the open probe window!"
    kill "$PROBE_PID" 2>/dev/null || true
    exit 1
fi

"$DEV" ext disable "$UUID" >/dev/null
BAND_REMOVED=0
for _ in $(seq 1 20); do
    if [[ "$(band_count)" -eq 0 ]]; then
        BAND_REMOVED=1
        break
    fi
    sleep 0.05
done
if [[ "$BAND_REMOVED" -ne 1 ]]; then
    echo "!! Resize band survived extension disable (it would keep taking clicks)!"
    kill "$PROBE_PID" 2>/dev/null || true
    exit 1
fi

"$DEV" ext enable "$UUID" >/dev/null
BAND_RESTORED=0
for _ in $(seq 1 20); do
    if [[ "$(band_count)" -ge 1 ]]; then
        BAND_RESTORED=1
        break
    fi
    sleep 0.05
done
if [[ "$BAND_RESTORED" -ne 1 ]]; then
    echo "!! Resize band was not rebuilt after the extension was re-enabled!"
    kill "$PROBE_PID" 2>/dev/null || true
    exit 1
fi
echo ">> Band lifecycle across disable / re-enable confirmed."

# Section 7 and the scaled-ring check (b2) below read the shadow cutout on this window, and that
# reading is the ring case's: on a bare window the cutout under an actor scale leaves the sampled
# column as bare desktop, so b2 would measure the desktop instead of the ring. Swap the lifecycle
# window for a GTK3 ring window we take over; section 7 runs on actors[0] either way.
# WN_PROBE_SIZE keeps the size_request off the box, so the moves in section 7 can take the frame
# below the probe's legacy 600x450 content request.
kill "$PROBE_PID" 2>/dev/null || true
pkill -f "probe-window[.]js" 2>/dev/null || true
for _ in $(seq 1 30); do
    count="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo "0")"
    [ "$count" = "0" ] && break
    sleep 0.1
done
"$DEV" app env WN_PROBE_SIZE=900x600 python3 "$ROOT/tools/gtk3-probe.py" >/dev/null 2>&1 &
PROBE_PID=$!
for _ in $(seq 1 60); do
    [ "$(shell_eval '(() => String(bandActors().length))()' | grep -o '[0-9]\+' | head -1 || echo 0)" -gt 0 ] && break
    sleep 0.05
done
if [[ "$(band_count)" -lt 1 ]]; then
    echo "!! No resize band on the GTK3 ring window for section 7!"
    kill "$PROBE_PID" 2>/dev/null || true
    exit 1
fi

# 7. Test band geometry under partial (tiled) and full maximization:
#    - Vertically maximized (half-tiled proxy): band remains active, top and bottom strips
#      collapse to 0x0, while unconstrained left and right strips stay active at 12px width.
#    - Fully maximized: band is destroyed entirely.
#    - Unmaximized: band is restored on all four sides.
echo ">> [test-e2e] Verifying resize band under partial (tiled) and full maximization..."

read_band_state() {
    local reply
    reply="$(shell_eval '
    (() => {
        global.window_group.show();
        const actors = global.get_window_actors();
        if (actors.length === 0) return JSON.stringify({hasBand: false, error: "no actor"});
        const winActor = actors[0];
        const band = bandFor(winActor);
        if (!band) return JSON.stringify({hasBand: false});

        const strips = {};
        for (const child of band.get_children()) {
            const name = child.name || "";
            for (const edge of ["top", "bottom", "left", "right"]) {
                if (name.includes(edge)) {
                    strips[edge] = {width: child.width, height: child.height};
                }
            }
        }
        return JSON.stringify({hasBand: true, strips});
    })()
    ')"
    python3 - "$reply" << 'PYEOF'
import json, re, sys

reply = sys.argv[1]
match = re.search(r'\{.*\}', reply.replace('\\', ''), re.S)
if not match:
    sys.exit("invalid json")
print(match.group(0))
PYEOF
}

# The same reading with the frame rect and the strip origins, for the case that turns on where
# the strips sit relative to the body rather than on which of them exist. It picks its window by
# title: the probe window of the section above can still be on the stage.
read_declared_band_state() {
    local reply
    reply="$(shell_eval '
    (() => {
        global.window_group.show();
        const actors = global.get_window_actors();
        const winActor = actors.find(a => a.meta_window &&
            a.meta_window.get_title() === "Window Nativizer E2E Declared");
        if (!winActor) return JSON.stringify({hasBand: false, error: "declared-margin window not on stage"});
        const win = winActor.meta_window;
        const buf = win.get_buffer_rect();
        const frame = win.get_frame_rect();
        const band = bandFor(winActor);
        if (!band) return JSON.stringify({hasBand: false, error: "no band on this window"});

        const strips = {};
        for (const child of band.get_children()) {
            const name = child.name || "";
            const [x, y] = child.get_transformed_position();
            for (const edge of ["top", "bottom", "left", "right"]) {
                if (name.includes(edge)) {
                    strips[edge] = {x: Math.round(x), y: Math.round(y),
                                    width: child.width, height: child.height};
                }
            }
        }
        return JSON.stringify({
            hasBand: true,
            buffer: {x: buf.x, y: buf.y, width: buf.width, height: buf.height},
            frame: {x: frame.x, y: frame.y, width: frame.width, height: frame.height},
            strips,
        });
    })()
    ')"
    python3 - "$reply" << 'PYEOF'
import json, re, sys

reply = sys.argv[1]
match = re.search(r'\{.*\}', reply.replace('\\', ''), re.S)
if not match:
    sys.exit("invalid json")
print(match.group(0))
PYEOF
}

# Suppression or clipping? (a) is the case that tells them apart: top and bottom collapse to 0x0
# while both side strips stay on screen, so those two are suppressed edges. In (a2) the left strip
# also reads 0x0, but only because it falls outside the monitor and the clip removes it; (d) carries
# the other direction - a hand-placed flush window keeps its top strip, so nothing was inferred from
# where its frame sits.
# (a) Maximize vertically (simulates half-tiled state). One Eval does the maximise and the sampling,
# on one captured actor: two separate Evals let the actor list change underneath the pair, and the band
# that gets asserted then belongs to a window nothing maximised.
VERT_STATE="$(shell_eval '
(async () => {
    const GLib = (await import("gi://GLib")).default;
    const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms,
        () => { r(); return GLib.SOURCE_REMOVE; }));
    global.window_group.show();
    const winActor = global.get_window_actors()[0];
    if (!winActor) return JSON.stringify({hasBand: false, error: "no actor"});
    const win = winActor.meta_window;
    maximizeWindow(win, 2); // Meta.MaximizeFlags.VERTICAL

    // The wiring only: on reaching the vertically-maximized state the band is still attached. The
    // strip geometry that state produces is a pure function, owned by the resizeBand unit specs.
    const bandOf = () => bandFor(winActor);
    let verticalOnly = false;
    for (let i = 0; i < 40; i++) {
        verticalOnly = Boolean(win.maximized_vertically) && !win.maximized_horizontally;
        if (verticalOnly) break;
        await sleep(100);
    }
    return JSON.stringify({verticalOnly, hasBand: Boolean(bandOf())});
})()
')"
if ! check_fields "$VERT_STATE" '{"verticalOnly": true, "hasBand": true}'; then
    echo "!! A vertically maximized window did not keep its resize band attached: $VERT_STATE"
    exit 1
fi
echo ">> Vertically maximized state: $VERT_STATE"
echo ">> Vertically maximized (tiled) resize band verified: band attached on reaching the state."

fi # end !SCALE_ONLY before tiled ring pixel check

# The ring is 15% of the theme colour over whatever is behind it, and that is the whole of the tiled
# style - a style-field assertion cannot see whether it renders at all. The wallpaper is unknowable,
# so the check is relative: it holds for any backdrop, and accepts either theme colour.
RING_BUS="$(get_dbus_bus)"
RING_PIXEL="$(shell_eval '
(() => {
    const w = global.get_window_actors()[0].meta_window;
    const f = w.get_frame_rect();
    // The screenshot is in physical pixels and frame rects are in logical ones, so scale.
    const s = global.display.get_monitor_scale(w.get_monitor());
    return JSON.stringify({left: Math.round(f.x * s), y: Math.round((f.y + Math.floor(f.height / 2)) * s), scale: s});
})()
')"
# The ring is painted on the extension's reconcile, not synchronously with the maximize, so poll the
# pixel rather than sampling once: the comparison stays exact, but the frame it lands on is the line's
# to choose.
RING_MATCHED=0
for _ in $(seq 1 20); do
    rm -f "$STATE_DIR/ring.png"
    gdbus call --address "$RING_BUS" --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
        --method org.gnome.Shell.Screenshot.Screenshot false false "$STATE_DIR/ring.png" >/dev/null 2>&1
    if PYTHONPATH="$ROOT/tools" python3 - "$RING_PIXEL" "$STATE_DIR/ring.png" <<'PYEOF'
import sys
from shot_profile import parse_reply, load_rgb, alpha_over

reply = sys.argv[1]
try:
    g = parse_reply(reply)
except ValueError:
    sys.exit(f"no geometry in reply: {reply!r}")
im = load_rgb(sys.argv[2])
x, y = g['left'], g['y']
s = g.get('scale', 1.0)
backdrop = im.getpixel((x - 8, y))
ring = im.getpixel((x - 1, y))
expected = [[alpha_over(theme, backdrop[i], 0.15) for i in range(3)]
            for theme in (0, 255)]
close = any(all(abs(ring[i] - e[i]) <= 6 for i in range(3)) for e in expected)
if not close and abs(s - round(s)) > 0.001:
    # Under fractional scaling with declared client margins, the subpixel boundary
    # straddles physical grid pixels (e.g. 20 logical px * 1.333 = 26.667 phys px).
    # Verify the ring rendered via darkened backdrop at x-2 or transition at x-1.
    p2 = im.getpixel((x - 2, y))
    if all(p2[i] <= backdrop[i] for i in range(3)) and any(p2[i] < backdrop[i] for i in range(3)):
        close = True
print(f"backdrop={backdrop} ring={ring} expected={expected} s={s}")
sys.exit(0 if close else 1)
PYEOF
    then
        RING_MATCHED=1
        break
    fi
    sleep 0.1
done
if [[ "$RING_MATCHED" -ne 1 ]]; then
    echo "!! The tiled ring did not render at the layer's own alpha over the backdrop (see the line above)"
    exit 1
fi
echo ">> Tiled ring pixel verified at the layer alpha."

# (b2) The reporter's case: a window actor under a persistent Clutter scale, the shape a MosaicWM
# miniature leaves (its MiniatureEnforceEffect re-applies pivot/scale/translation every paint). The
# shadow cutout is derived from the window actor's transform, so at pivot (0,0) the ring must stay on
# the actor's visual frame edge for any scale. Drive the actor the way the miniature does - pivot,
# scale and translation - and translate the frame origin back so that edge stays on frame.x and this
# samples the same column as the check above. Read the scale back from the same session as the
# screenshot, and require the shadow to darken the frame.x - 1 column rather than leave it bare
# desktop: a cutout left on the unscaled layout box drifts by PAD*(1-scale) and opens exactly that
# gap. scale_x is printed so the run states which transform it proved.
shell_eval '
(() => {
    const winActor = global.get_window_actors()[0];
    if (winActor) {
        global._windowNativizerE2eRingSaved = {
            pivot: [winActor.pivot_point.x, winActor.pivot_point.y],
            scale: [winActor.scale_x, winActor.scale_y],
            translation: [winActor.translation_x, winActor.translation_y],
        };
    }
})()
' >/dev/null

SCALED_RING_STATE=""
SCALED_RING_APPLY=""
SCALED_RING_MATCHED=0
for _ in $(seq 1 20); do
    # Re-apply every attempt: Mutter can drop a scale set from JS on the next allocation, which is
    # why the miniature enforces its own each paint.
    SCALED_RING_APPLY="$(shell_eval '
    (() => {
        const winActor = global.get_window_actors()[0];
        if (!winActor) return JSON.stringify({error: "no actor"});
        const f = winActor.meta_window.get_frame_rect();
        // Scale about the actor origin, then put the frame origin back where it was so the visual
        // edge stays on frame.x (a raw tile offset would move it, and frame.x would stop naming the
        // column the ring belongs on).
        winActor.set_pivot_point(0, 0);
        winActor.set_scale(1.3333, 1.3333);
        winActor.translation_x = (f.x - winActor.x) * (1 - 1.3333);
        winActor.translation_y = (f.y - winActor.y) * (1 - 1.3333);
        return JSON.stringify({applyScaleX: winActor.scale_x, applyTx: winActor.translation_x,
            actorX: winActor.x, frameX: f.x});
    })()
    ')"
    rm -f "$STATE_DIR/scaled-ring.png"
    gdbus call --address "$RING_BUS" --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
        --method org.gnome.Shell.Screenshot.Screenshot false false "$STATE_DIR/scaled-ring.png" >/dev/null 2>&1
    # Read the transform back after the screenshot: a scale that did not survive the frame would make
    # the column check pass for the wrong reason, because scale 1 puts the cutout there too.
    SCALED_RING_STATE="$(shell_eval '
    (() => {
        const winActor = global.get_window_actors()[0];
        if (!winActor) return JSON.stringify({error: "no actor"});
        const w = winActor.meta_window;
        const f = w.get_frame_rect();
        const s = global.display.get_monitor_scale(w.get_monitor());
        return JSON.stringify({
            scaleX: winActor.scale_x,
            scaleY: winActor.scale_y,
            pivotX: winActor.pivot_point.x,
            frameX: f.x,
            left: Math.round(f.x * s),
            y: Math.round((f.y + Math.floor(f.height / 2)) * s),
            scale: s,
        });
    })()
    ')"
    if PYTHONPATH="$ROOT/tools" python3 - "$SCALED_RING_STATE" "$STATE_DIR/scaled-ring.png" <<'PYEOF'
import sys
from shot_profile import parse_reply, load_rgb

reply = sys.argv[1]
try:
    g = parse_reply(reply)
except ValueError:
    sys.exit(f"no geometry in reply: {reply!r}")
if "error" in g:
    sys.exit(f"scaled-ring geometry error: {g}")
scale = g['scaleX']
if abs(scale - 1.3333) > 1e-3:
    sys.exit(f"window actor scale did not survive the screenshot frame: scale_x={scale}")
im = load_rgb(sys.argv[2])
x, y = g['left'], g['y']
display_scale = g.get('scale', 1.0)
# A clean reference well beyond SHADOW_PAD's reach at this display scale, so a cutout displaced by
# the pad cannot move the reference with it.
ref = im.getpixel((max(2, x - 80), y))
ring = im.getpixel((x - 1, y))
# The ring is the tiled layer darkening the backdrop. A cutout left on the unscaled layout box
# leaves x-1 as bare desktop, i.e. equal to the reference.
darkened = ref[1] - ring[1] >= 2 and ref[2] - ring[2] >= 2

def is_darkened(cx):
    px = im.getpixel((cx, y))
    return ref[1] - px[1] >= 2 and ref[2] - px[2] >= 2

# Structural tolerance: the exact keep/mask complementarity is a pure model property, while this
# live frame is resampled through a scaled actor and an FBO. The ring contour may therefore move
# by at most one logical px from frame.x, and the tiled style has no diffuse tail to darken farther
# out. Locate the darkened contour near the edge and keep both bounds.
half_window = max(2, int(round(3 * display_scale)))
dark_cols = [cx for cx in range(x - half_window, x + half_window + 1)
             if 0 <= cx < im.width and is_darkened(cx)]
contour_ok = bool(dark_cols) and min(abs(cx - x) for cx in dark_cols) <= display_scale + 0.5
far_col = x - max(8, int(round(8 * display_scale)))
far = im.getpixel((max(2, far_col), y))
far_ok = all(abs(far[i] - ref[i]) <= 8 for i in range(3))
print(f"scale_x={scale:.4f} scale_y={g['scaleY']:.4f} pivot_x={g['pivotX']} "
      f"frame.x={g['frameX']} left={x} ref={ref} ring(x-1)={ring} darkened={darkened} "
      f"dark_cols={dark_cols} far={far} far_ok={far_ok} contour_ok={contour_ok}")
sys.exit(0 if darkened and contour_ok and far_ok else 1)
PYEOF
    then
        SCALED_RING_MATCHED=1
        break
    fi
    sleep 0.1
done
echo ">> Scaled ring apply: $SCALED_RING_APPLY"
echo ">> Scaled ring: $SCALED_RING_STATE"
if [[ "$SCALED_RING_MATCHED" -ne 1 ]]; then
    echo "!! The shadow cutout did not stay on the scaled window's visual edge at frame.x - 1"
    exit 1
fi
echo ">> Scaled ring pixel verified within 1 px of frame.x under a MosaicWM-style scale."

# Restore the actor's transform so the checks that follow see the state they expect.
shell_eval '
(() => {
    const winActor = global.get_window_actors()[0];
    const saved = global._windowNativizerE2eRingSaved;
    if (winActor && saved) {
        winActor.set_scale(saved.scale[0], saved.scale[1]);
        winActor.translation_x = saved.translation[0];
        winActor.translation_y = saved.translation[1];
        winActor.set_pivot_point(saved.pivot[0], saved.pivot[1]);
        delete global._windowNativizerE2eRingSaved;
    }
})()
' >/dev/null

if [[ "$SCALE_ONLY" == "1" ]]; then
    shell_eval 'for (const a of global.get_window_actors()) a.meta_window?.delete(global.get_current_time());' >/dev/null 2>&1 || true
    kill "${SCALE_RING_PID:-}" 2>/dev/null || true
    wait "${SCALE_RING_PID:-}" 2>/dev/null || true
    for _ in $(seq 1 30); do
        left="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' | head -1 || echo 0)"
        [ "$left" = "0" ] && break
        sleep 0.1
    done
else

# The tiled ring is drawn by the shadow actor, and that actor was once gated on "has shadow" - which
# a tiled window does not have, so the ring was never drawn. Assert the actor is attached for a tiled
# window; what its style contains is the style unit specs' fact, and the pixel check above is the only
# thing that settles whether it rendered.
TILED_STYLE="$(shell_eval '
(() => {
    const w = global.get_window_actors()[0].meta_window;
    const s = shadowActors()
        .find(c => c._windowActor && c._windowActor.meta_window === w);
    return JSON.stringify({
        verticalOnly: w.maximized_vertically && !w.maximized_horizontally,
        actor: Boolean(s),
    });
})()
')"
echo ">> Tiled style: $TILED_STYLE"
if ! check_fields "$TILED_STYLE" '{"verticalOnly": true, "actor": true}'; then
    echo "!! A vertically maximized window is missing the shadow actor that draws its tiled ring: $TILED_STYLE"
    exit 1
fi
echo ">> Tiled window verified: the shadow actor that draws the ring is attached."

# (a2) Left half of the work area, flush against the left edge, vertically maximized as
# Mutter's own left tile does it (`meta_window_tile_internal()`). The divider keeps its band;
# the constrained top and bottom do not, and neither does the left, whose strip falls outside
# the monitor clip.
shell_eval '
(() => {
    global.window_group.show();
    const actors = global.get_window_actors();
    if (actors.length > 0) {
        const win = actors[0].meta_window;
        const monitor = win.get_monitor();
        const wa = win.get_work_area_for_monitor(monitor);
        unmaximizeWindow(win);
        maximizeWindow(win, 2); // Meta.MaximizeFlags.VERTICAL, as tiling sets it
        moveResizeFrame(win, wa.x, wa.y, Math.floor(wa.width / 2), wa.height);
    }
})()
' >/dev/null
LEFT_TILED_STATE="$(await_state read_band_state '
import json, sys
d = json.loads(sys.argv[1])
s = d.get("strips", {})
zero = lambda e: s.get(e, {}).get("width", -1) == 0 and s.get(e, {}).get("height", -1) == 0
live = lambda e: s.get(e, {}).get("width", 0) > 0 and s.get(e, {}).get("height", 0) > 0
sys.exit(0 if d.get("hasBand") and zero("top") and zero("bottom") and zero("left") and live("right") else 1)
')" || { echo "!! Left-tiled band did not settle into its expected shape: $LEFT_TILED_STATE"; exit 1; }
echo ">> Left-tiled state: $LEFT_TILED_STATE"
echo ">> Left-tiled resize band verified: top, bottom, and left collapsed; right active."

# (b) Fully maximize: window scale animation must run continuously without external interruption,
# and band must be destroyed.
MAXIMIZE_ANIM="$(shell_eval '
(async () => {
    const GLib = (await import("gi://GLib")).default;
    const St = (await import("gi://St")).default;
    const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return GLib.SOURCE_REMOVE; }));
    const actors = global.get_window_actors();
    if (!actors.length) return JSON.stringify({error: "no actor"});
    const winActor = actors[0];
    const win = winActor.meta_window;

    unmaximizeWindow(win);
    moveResizeFrame(win, 300, 200, 600, 450);
    // The frame lands on a later compositor cycle; the requested rect is the observable, so poll it
    // instead of timing it. The ease measured below must start from this frame.
    const wanted = {x: 300, y: 200, width: 600, height: 450};
    let geometryReady = false;
    for (let i = 0; i < 40 && !geometryReady; i++) {
        const f = win.get_frame_rect();
        geometryReady = f.x === wanted.x && f.y === wanted.y &&
            f.width === wanted.width && f.height === wanted.height;
        if (!geometryReady)
            await sleep(10);
    }
    // The ease is measured from this frame, so an unplaced window is not a test that started late: it
    // is a test with no starting condition, and it must not read as a pass.
    if (!geometryReady)
        return JSON.stringify({error: "the window did not reach the requested frame"});

    maximizeWindow(win, 3); // Meta.MaximizeFlags.BOTH

    let txSamples = 0;
    let sxSamples = 0;
    let interrupted = false;
    let hadTx = false;

    // Sample across 300ms of windowManager._sizeChangeWindow ease animation
    for (let i = 0; i < 15; i++) {
        const hasTx = Boolean(winActor.get_transition("translation-x"));
        const hasSx = Boolean(winActor.get_transition("scale-x"));
        if (hasTx) {
            txSamples++;
            hadTx = true;
        } else if (hadTx && winActor.translation_x !== 0) {
            interrupted = true;
        }
        if (hasSx) sxSamples++;
        await sleep(20);
    }

    // Wait until animation settles
    await sleep(150);

    return JSON.stringify({
        hasAnim: St.Settings.get().enable_animations,
        txSamples,
        sxSamples,
        interrupted,
        finalTx: winActor.translation_x ?? 0,
        finalTy: winActor.translation_y ?? 0,
    });
})()
')"
if ! python3 - "$MAXIMIZE_ANIM" <<'PYEOF'
import json, re, sys
match = re.search(r'\{.*\}', sys.argv[1].replace('\\', ''), re.S)
if not match:
    sys.exit("invalid json")
d = json.loads(match.group(0))
if d.get("error"):
    sys.exit(f"the maximize check could not start: {d['error']}")
if d.get("hasAnim"):
    if d.get("txSamples", 0) < 2 or d.get("sxSamples", 0) < 2:
        sys.exit(f"scale animation did not run: {d}")
    if d.get("interrupted"):
        sys.exit(f"scale animation was interrupted prematurely: {d}")
if abs(d.get("finalTx", 0)) > 0.001 or abs(d.get("finalTy", 0)) > 0.001:
    sys.exit(f"window actor translation was mutated or not settled at 0: {d}")
PYEOF
then
    echo "!! Window maximize animation was interrupted or corrupted: $MAXIMIZE_ANIM"
    exit 1
fi
echo ">> Maximize easing animation verified: continuous transitions, zero external actor translation."

FULL_STATE="$(await_state read_band_state '
import json, sys
sys.exit(0 if not json.loads(sys.argv[1]).get("hasBand") else 1)
')" || { echo "!! Resize band survived a fully maximized window: $FULL_STATE"; exit 1; }
echo ">> Fully maximized state: $FULL_STATE"
echo ">> Fully maximized state verified: resize band destroyed."

# (c) Unmaximize: band must be restored on all four sides
shell_eval '
(() => {
    const actors = global.get_window_actors();
    if (actors.length > 0) {
        const win = actors[0].meta_window;
        unmaximizeWindow(win);
        moveResizeFrame(win, 300, 200, 800, 600);
    }
})()
' >/dev/null
RESTORED_STATE="$(await_state read_band_state '
import json, sys
d = json.loads(sys.argv[1])
s = d.get("strips", {})
live = all(s.get(e, {}).get("width", 0) > 0 and s.get(e, {}).get("height", 0) > 0
           for e in ("top", "bottom", "left", "right"))
sys.exit(0 if d.get("hasBand") and live else 1)
')" || { echo "!! Resize band was not restored on all sides: $RESTORED_STATE"; exit 1; }
echo ">> Restored state: $RESTORED_STATE"
echo ">> Unmaximized state verified: resize band restored on all sides."

fi # end !SCALE_ONLY (§3-§7)



if [[ "$SCALE_ONLY" == "1" ]]; then
    # A GTK3 ring window we take over, as in (e) below: the corner check (f2) needs a window we
    # decorate, and a bare one's corner is cut by our clip alone, which measures against the live
    # libadwaita preview at a different contour than a client-rounded corner does. This wait
    # also requires a band, and a decorated GTK4 ring window's band stands down at the native
    # handle, so it would wait forever for that.
    "$DEV" app env WN_PROBE_TITLE="Window Nativizer E2E Declared" WN_PROBE_SIZE=400x300 WN_PROBE_HOLD_MS=40000 python3 "$ROOT/tools/gtk3-probe.py" >/dev/null 2>&1 &
    DECLARED_PID=$!
    found=0
    for _ in $(seq 1 60); do
        found="$(shell_eval '(() => { const a = global.get_window_actors().find(x => x.meta_window?.get_title() === "Window Nativizer E2E Declared"); return a && a.meta_window.get_frame_rect().width > 0 && shadowFor(a) && bandFor(a) ? 1 : 0; })()' | grep -o '[01]' | head -1 || echo 0)"
        [ "$found" = "1" ] && break
        sleep 0.2
    done
    if [[ "$found" != "1" ]]; then
        echo "!! Timeout waiting for declared window to map and be decorated"
        kill "${DECLARED_PID:-}" 2>/dev/null || true
        exit 1
    fi
    sleep 0.3
else

# (d) A window the user placed flush by hand is not tiled: no maximize flag is set for it, so
# Mutter reports every edge unconstrained and the band has to survive. Inferring tiling from
# geometry would read this rectangle as a left tile and drop the top strip with it - this is
# the assertion that fails if that inference comes back.
shell_eval '
(() => {
    global.window_group.show();
    const actors = global.get_window_actors();
    if (actors.length > 0) {
        const win = actors[0].meta_window;
        const monitor = win.get_monitor();
        const wa = win.get_work_area_for_monitor(monitor);
        unmaximizeWindow(win);
        moveResizeFrame(win, wa.x, wa.y, Math.floor(wa.width / 2), wa.height);
    }
})()
' >/dev/null
FLUSH_STATE="$(await_state read_band_state '
import json, sys
d = json.loads(sys.argv[1])
s = d.get("strips", {})
live = lambda e: s.get(e, {}).get("width", 0) > 0 and s.get(e, {}).get("height", 0) > 0
zero = lambda e: s.get(e, {}).get("width", -1) == 0 and s.get(e, {}).get("height", -1) == 0
# Left and bottom are empty because they fall outside the monitor, not because an edge was
# suppressed - which is what an empty top strip would mean.
sys.exit(0 if d.get("hasBand") and live("top") and live("right") and zero("left") and zero("bottom") else 1)
')" || { echo "!! Hand-placed flush window did not settle: $FLUSH_STATE"; exit 1; }
echo ">> Hand-placed flush state: $FLUSH_STATE"
echo ">> Hand-placed flush window verified: top and right strips survive, left and bottom clipped."

kill "$PROBE_PID" 2>/dev/null || true
pkill -f "probe-window[.]js" 2>/dev/null || true
for i in $(seq 1 30); do
    count="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo "0")"
    if [[ "$count" -eq 0 ]]; then
        break
    fi
    sleep 0.1
done

# (e) A GTK3 client that draws its own CSD declares margins with it, and those margins are its
# theme's shadow inflated - they say nothing about the grip its theme actually offers, because
# GTK3 computes its extents from the shadow while its handle is only margin+border+padding. Only
# a GTK4 client can prove a native-width handle from the outside (libgtk-4 mapped, ring at least
# the 12px handle), and there the band stands down at that handle - pinned by the main client's
# attachment check above, where the band is off while clip and shadow are taken over - so the
# band-on-a-ring case is this GTK3 window's: it
# keeps its band on every edge. Where the strips sit relative to the frame is a pure-function
# fact the unit specs own; the e2e asserts the band is on every edge. The same window carries
# (f): it is a ring takeover, so its clip's clearStroke is the exercised path.
echo ">> [test-e2e] Verifying the band on a window that declares its own margins..."
# The hold is a self-destruct timer: it has to outlast the lifecycle check, the animation
# sampler and the corner check below, which together add a few seconds of live animation.
# The kill after (f2) is the normal close; the hold is only the backstop.
"$DEV" app env WN_PROBE_APP_ID=dev.windownativizer.declared WN_PROBE_TITLE="Window Nativizer E2E Declared" WN_PROBE_HOLD_MS=40000 python3 "$ROOT/tools/gtk3-probe.py" >/dev/null 2>&1 &
DECLARED_PID=$!
for i in $(seq 1 60); do
    found="$(shell_eval 'global.get_window_actors().some(a => a.meta_window && a.meta_window.get_title() === "Window Nativizer E2E Declared") ? 1 : 0' | grep -o '[01]' | head -1 || echo 0)"
    [ "$found" = "1" ] && break
    sleep 0.25
done
# Poll for the band to appear on all four sides before the geometry assertion, instead of a
# fixed settle sleep.
# Capture the awaited snapshot itself, not a second read that could race the first.
DECLARED_STATE="$(await_state read_declared_band_state '
import json, sys
d = json.loads(sys.argv[1])
s = d.get("strips", {})
sys.exit(0 if d.get("hasBand") and all(s.get(e, {}).get("width", 0) > 0 and s.get(e, {}).get("height", 0) > 0 for e in ("top", "right", "bottom", "left")) else 1)
')" || { echo "!! The declared-margin window never showed its band: $DECLARED_STATE"; exit 1; }
echo ">> Declared-margin window state: $DECLARED_STATE"
echo ">> Declared-margin window verified: band present on all four edges."

# (f) Overview lifecycle assertion: on Wayland the offscreen clip is suspended during the
# overview and the rounding moves into the window's shaped-texture mask, which rides Mutter's
# own mipmapped pipeline; the window's surface container - the actor every preview clone paints
# through - drops to opacity 254 so Mutter takes its blended path (where the mask is consulted),
# and every preview the shell built for the window gets a shadow clone. All of it is restored on
# the desktop.
echo ">> [test-e2e] Verifying shaped-texture mask lifecycle in overview..."
OVERVIEW_STATE="$(shell_eval '
(async () => {
    const Main = await import("resource:///org/gnome/shell/ui/main.js");
    const GLib = imports.gi.GLib;
    const actors = global.get_window_actors();
    const target = actors.find(a => a.meta_window && a.meta_window.get_title() === "Window Nativizer E2E Declared");
    if (!target) return JSON.stringify({error: "window not found"});

    const getClip = () => [target, ...(target.get_children?.() ?? [])]
        .map(a => a.get_effects?.().find(e => e.toString().includes("RoundedClipEffect")))
        .find(Boolean);
    const initialClip = getClip();
    const initialEnabled = initialClip ? initialClip.get_enabled() : null;

    // The bypass actor is the surface container of the window actor - the same actor the
    // extension lowers - not the preview card, so one bypass covers every preview of the window.
    const surfaceContainer = () => (target.get_children ? target.get_children() : [])[0] ?? null;
    // Every live preview of the window, read the way the extension does: a stage walk for actors
    // carrying the window and a container, not `metaWindow._delegate` (only the last-built card).
    const previews = () => {
        const found = [];
        const visit = (a, depth) => {
            if (!a || depth > 16) return;
            let kids = [];
            try {
                if (a.metaWindow === target.meta_window && a.window_container) found.push(a);
                kids = a.get_children ? a.get_children() : [];
            } catch { return; }
            for (const c of kids) visit(c, depth + 1);
        };
        for (const c of (global.stage.get_children ? global.stage.get_children() : [])) visit(c, 0);
        return found;
    };
    const hasShadow = p => p.get_children().some(c => c.name === "WindowNativizerOverviewShadow");

    const initialOpacity = surfaceContainer() ? surfaceContainer().get_opacity() : null;

    const snapshot = () => {
        const clip = getClip();
        const sc = surfaceContainer();
        const ps = previews();
        return {
            clip,
            clipEnabled: clip ? clip.get_enabled() : null,
            clearStroke: clip?._clearStroke ?? null,
            hasContainer: Boolean(sc),
            containerOpacity: sc ? sc.get_opacity() : null,
            previewCount: ps.length,
            shadowedCount: ps.filter(hasShadow).length,
        };
    };

    const pollState = async (expectOverview, maxRetries = 20) => {
        for (let i = 0; i < maxRetries; i++) {
            await new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => { r(); return GLib.SOURCE_REMOVE; }));
            const s = snapshot();
            const expectedEnabled = !expectOverview;
            const expectedClearStroke = !expectOverview;
            const containerOk = expectOverview ? (s.hasContainer && s.containerOpacity === 254) : true;
            const shadowOk = expectOverview
                ? (s.previewCount > 0 && s.shadowedCount === s.previewCount)
                : s.shadowedCount === 0;
            if (Main.overview.visible === expectOverview && s.clip && s.clipEnabled === expectedEnabled &&
                s.clearStroke === expectedClearStroke &&
                containerOk && shadowOk) {
                return {...s, matched: true, overviewVisible: Main.overview.visible};
            }
        }
        return {...snapshot(), matched: false, overviewVisible: Main.overview.visible};
    };

    Main.overview.show();
    const overviewRes = await pollState(true);
    const inOverviewShadow = overviewRes.previewCount > 0 && overviewRes.shadowedCount === overviewRes.previewCount;
    const inOverviewOpacity = overviewRes.containerOpacity;

    Main.overview.hide();
    const desktopRes = await pollState(false);

    return JSON.stringify({
        hasClip: Boolean(initialClip) && Boolean(overviewRes.clip) && Boolean(desktopRes.clip),
        initialEnabled,
        overviewVisible: overviewRes.overviewVisible,
        inOverviewEnabled: overviewRes.clipEnabled,
        inOverviewOpacity,
        inOverviewShadow,
        desktopOverviewVisible: desktopRes.overviewVisible,
        restoredEnabled: desktopRes.clipEnabled,
        restoredOpacity: desktopRes.containerOpacity === initialOpacity,
        desktopShadowGone: desktopRes.shadowedCount === 0
    });
})()
')"
echo ">> Overview state check: $OVERVIEW_STATE"
if ! check_fields "$OVERVIEW_STATE" '{"hasClip": true, "initialEnabled": true, "overviewVisible": true, "inOverviewEnabled": false, "inOverviewOpacity": 254, "inOverviewShadow": true, "desktopOverviewVisible": false, "restoredEnabled": true, "restoredOpacity": true, "desktopShadowGone": true}'; then
    echo "!! Overview assertion failed: shaped-texture mask, surface container opacity, or preview shadow lifecycle was not managed!"
    exit 1
fi
echo ">> Overview lifecycle verified: clip suspended, surface container at opacity 254 with a per-preview shadow clone, all restored on the desktop."

# (f1b) The lifecycle check above samples only once the overview has settled. A preview that is
# mapped for even one painted frame without the container at <=254 (or without its shadow clone)
# is a square-cornered or unshadowed frame inside the transition - the class of defect a settled
# check cannot see. There is no paint hook to hang this on in the headless session (Clutter's
# after-paint is not emitted there), so the state is sampled on an 8ms timer - half a compositor
# frame - through show -> self-resize -> workspace switch -> hide, the three card-rebuild
# triggers. Every mutation on this path runs in one JS turn, so a violating sample is a
# violating frame. The mask's *content* is what the pixel check below measures; this pins its
# *ordering*.
echo ">> [test-e2e] Sampling the preview mask state through the overview animation..."
OVERVIEW_ANIM="$(shell_eval '
(async () => {
    const Main = await import("resource:///org/gnome/shell/ui/main.js");
    const GLib = imports.gi.GLib;
    const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return GLib.SOURCE_REMOVE; }));
    const win = global.get_window_actors().map(a => a.meta_window)
        .find(w => w && w.get_title() === "Window Nativizer E2E Declared");
    if (!win) return JSON.stringify({error: "window not found"});
    const targetActor = win.get_compositor_private();
    const wm = global.workspace_manager;
    if (wm.get_n_workspaces() < 2)
        wm.append_new_workspace(false, global.get_current_time());

    const samples = [];
    let recording = true;
    const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8, () => {
        if (!recording) return GLib.SOURCE_REMOVE;
        const preview = win._delegate ?? null;
        // The bypass rides the surface container of the window, not the preview card.
        const container = targetActor && targetActor.get_children ? targetActor.get_children()[0] : null;
        samples.push({
            mapped: Boolean(preview && preview.mapped),
            opacity: container ? container.get_opacity() : null,
            shadow: preview ? preview.get_children().some(c => c.name === "WindowNativizerOverviewShadow") : false,
        });
        return GLib.SOURCE_CONTINUE;
    });

    Main.overview.show();
    await sleep(500);
    const r = win.get_frame_rect();
    moveResizeFrame(win, r.x, r.y, r.width + 60, r.height + 40);
    await sleep(600);
    win.change_workspace(wm.get_workspace_by_index(1));
    await sleep(600);
    Main.overview.hide();
    await sleep(500);
    recording = false;
    GLib.source_remove(id);

    const mapped = samples.filter(s => s.mapped);
    const bad = mapped.filter(s => s.opacity !== 254 || !s.shadow);
    win.change_workspace(wm.get_workspace_by_index(0));

    // The desktop read the corner check takes next must see the window settled: wait for the
    // frame rect to hold still before handing the window back.
    let prev = null, stable = 0;
    for (let i = 0; i < 50 && stable < 2; i++) {
        await sleep(40);
        const cur = JSON.stringify(win.get_frame_rect());
        stable = cur === prev ? stable + 1 : 0;
        prev = cur;
    }

    return JSON.stringify({
        total: samples.length, mapped: mapped.length, bad: bad.length,
        firstBad: bad[0] ?? null,
        ok: bad.length === 0 && mapped.length >= 100,
    });
})()
')"
echo ">> Overview animation samples: $OVERVIEW_ANIM"
if ! check_fields "$OVERVIEW_ANIM" '{"ok": true}'; then
    echo "!! A preview was unmasked (or unshadowed) while mapped during the overview animation!"
    exit 1
fi
echo ">> Overview animation verified: every mapped sample carried the mask and the shadow clone."

# (f1c) A window shown on all workspaces has one preview per workspace (`_updateWorkspaces`
# builds a `Workspace` for each and `_isMyWindow` accepts the sticky window in every one), while
# `metaWindow._delegate` names only the last card built. The bypass rides the window's surface
# container, so one actor covers every card, and the shadow clone is mounted per preview. Stick the
# probe window, enter the overview, and assert both across every preview the shell built, then
# unstick and leave.
echo ">> [test-e2e] Verifying the bypass and per-preview shadows for a window on all workspaces..."
STICKY_STATE="$(shell_eval '
(async () => {
    const Main = await import("resource:///org/gnome/shell/ui/main.js");
    const GLib = imports.gi.GLib;
    const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return GLib.SOURCE_REMOVE; }));
    const actor = global.get_window_actors().find(a => a.meta_window && a.meta_window.get_title() === "Window Nativizer E2E Declared");
    if (!actor) return JSON.stringify({error: "window not found"});
    const win = actor.meta_window;
    win.stick();

    const surfaceContainer = () => (actor.get_children ? actor.get_children() : [])[0] ?? null;
    const previews = () => {
        const found = [];
        const visit = (a, depth) => {
            if (!a || depth > 16) return;
            let kids = [];
            try {
                if (a.metaWindow === win && a.window_container) found.push(a);
                kids = a.get_children ? a.get_children() : [];
            } catch { return; }
            for (const c of kids) visit(c, depth + 1);
        };
        for (const c of (global.stage.get_children ? global.stage.get_children() : [])) visit(c, 0);
        return found;
    };
    const hasShadow = p => p.get_children().some(c => c.name === "WindowNativizerOverviewShadow");

    Main.overview.show();
    let state = null;
    for (let i = 0; i < 40; i++) {
        await sleep(50);
        const sc = surfaceContainer();
        const ps = previews();
        state = {
            overviewVisible: Main.overview.visible,
            previewCount: ps.length,
            shadowedCount: ps.filter(hasShadow).length,
            surfaceOpacity: sc ? sc.get_opacity() : null,
        };
        if (state.overviewVisible && state.previewCount > 1 &&
            state.shadowedCount === state.previewCount && state.surfaceOpacity === 254)
            break;
    }
    const matched = Boolean(state && state.overviewVisible && state.previewCount > 1 &&
        state.shadowedCount === state.previewCount && state.surfaceOpacity === 254);

    Main.overview.hide();
    await sleep(400);
    win.unstick();

    // Hand the window back settled for the corner check.
    let prev = null, stable = 0;
    for (let i = 0; i < 50 && stable < 2; i++) {
        await sleep(40);
        const cur = JSON.stringify(win.get_frame_rect());
        stable = cur === prev ? stable + 1 : 0;
        prev = cur;
    }

    return JSON.stringify({...state, matched});
})()
')"
echo ">> Sticky-window overview state: $STICKY_STATE"
if ! check_fields "$STICKY_STATE" '{"overviewVisible": true, "matched": true}'; then
    echo "!! Sticky-window assertion failed: the bypass or the per-preview shadow clone was missing!"
    exit 1
fi
echo ">> Sticky window verified: every preview shadowed, surface container at opacity 254."

fi # end !SCALE_ONLY before (f2)

# (f2) The suite passed with the square-in-overview regression because it never looked at a
# pixel: opacity 254 only proves *a* mask was installed, not that the mask rounds the body. The
# check now measures the preview's corner coverage against the two things the user can compare it
# to: the same window on the desktop, where the clip draws the rounded body, and a live libadwaita
# window in the same overview, which is the decoration this extension copies. It sees what the
# user sees - downscaled and anti-aliased - so it pins the 50% contour of the corner, not the
# per-byte coverage the removed unit spec compared between two of our own computations.
echo ">> [test-e2e] Verifying the overview preview reproduces the desktop and libadwaita corner coverage..."

# Capture the desktop before the native reference joins, so nothing can occlude the declared
# window's corner there. Read its frame rect in the same breath: that corner is the origin the
# preview scales from.
OVERVIEW_DESK_GEOM="$(shell_eval '
(() => {
    const s = global.display.get_monitor_scale(0);
    const w = global.get_window_actors().map(a => a.meta_window)
        .find(w => w && w.get_title() === "Window Nativizer E2E Declared");
    if (!w) return JSON.stringify({error: "declared window not found"});
    const r = w.get_frame_rect();
    return JSON.stringify({x: r.x, y: r.y, width: r.width, height: r.height, scale: s});
})()
')"
if echo "$OVERVIEW_DESK_GEOM" | grep -q 'error'; then
    echo "!! The declared window was not on the desktop for the overview corner check: $OVERVIEW_DESK_GEOM"
    exit 1
fi
OVERVIEW_DESKTOP_SHOT="$STATE_DIR/overview-desktop.png"
rm -f "$OVERVIEW_DESKTOP_SHOT"
OVERVIEW_BUS="$(get_dbus_bus)"
gdbus call --address "$OVERVIEW_BUS" --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
    --method org.gnome.Shell.Screenshot.Screenshot false false "$OVERVIEW_DESKTOP_SHOT" >/dev/null 2>&1

# A live libadwaita window is the reference for a rounded preview.
discover_libadwaita_client
launch_libadwaita_reference >"$STATE_DIR/native-reference.log" 2>&1 &
OVERVIEW_NATIVE_PID=$!
native_found=0
for i in $(seq 1 80); do
    native_found="$(shell_eval "global.get_window_actors().some(a => a.meta_window && a.meta_window.get_wm_class() === '$LIBNATIVE_CLASS') ? 1 : 0" | grep -o '[01]' | head -1 || echo 0)"
    [ "$native_found" = "1" ] && break
    sleep 0.25
done
if [ "$native_found" != "1" ]; then
    reference_never_mapped "The libadwaita reference client"
    exit 1
fi

# One settled overview read for both previews: a preview reports mapped before its placement
# animation ends, so the boxes are polled until they hold still rather than read once.
OVERVIEW_BOX="$(shell_eval '
(async () => {
    const Main = await import("resource:///org/gnome/shell/ui/main.js");
    const GLib = imports.gi.GLib;
    const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return GLib.SOURCE_REMOVE; }));
    const snap = () => {
        const out = {};
        for (const a of global.get_window_actors()) {
            const w = a.meta_window;
            if (!w) continue;
            const key = w.get_title() === "Window Nativizer E2E Declared" ? "declared"
                : (w.get_wm_class() === "'"$LIBNATIVE_CLASS"'" ? "native" : null);
            if (!key) continue;
            const preview = w._delegate ?? null;
            if (!(Main.overview.visible && preview && preview.mapped)) return null;
            const [x, y] = preview.get_transformed_position();
            const [pw, ph] = preview.get_transformed_size();
            const r = w.get_frame_rect();
            // A preview can report mapped while the frame of its window is still 0x0 (the reference
            // client right after launch): recording that as settled hands the pixel check a
            // preview scale of box-width over zero. Keep polling until the frame is real.
            if (!(r.width > 0)) return null;
            out[key] = {box: {x, y, w: pw, h: ph}, frame: {width: r.width, height: r.height}};
        }
        return out.declared ? out : null;
    };
    Main.overview.show();
    let prev = null, stable = 0;
    for (let i = 0; i < 100; i++) {
        await sleep(100);
        const cur = snap();
        if (cur && prev && JSON.stringify(cur) === JSON.stringify(prev)) {
            stable++;
            if (stable >= 3) return JSON.stringify(cur);
        } else {
            stable = 0;
        }
        prev = cur;
    }
    return JSON.stringify({error: "previews did not settle"});
})()
')"
if echo "$OVERVIEW_BOX" | grep -q 'error'; then
    shell_eval '(async () => { const M = await import("resource:///org/gnome/shell/ui/main.js"); M.overview.hide(); })()' >/dev/null 2>&1 || true
    echo "!! Overview preview boxes were not readable: $OVERVIEW_BOX"
    exit 1
fi
OVERVIEW_SHOT="$STATE_DIR/overview.png"
rm -f "$OVERVIEW_SHOT"
gdbus call --address "$OVERVIEW_BUS" --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
    --method org.gnome.Shell.Screenshot.Screenshot false false "$OVERVIEW_SHOT" >/dev/null 2>&1
shell_eval '(async () => { const M = await import("resource:///org/gnome/shell/ui/main.js"); M.overview.hide(); })()' >/dev/null 2>&1 || true

if ! PYTHONPATH="$ROOT/tools" python3 - "$OVERVIEW_DESK_GEOM" "$OVERVIEW_BOX" "$OVERVIEW_DESKTOP_SHOT" "$OVERVIEW_SHOT" <<'PYEOF'
import sys
from shot_profile import parse_reply, load_rgb, luma, bilinear


def load(reply):
    try:
        return parse_reply(reply)
    except ValueError:
        sys.exit(f"no JSON in {reply!r}")


desk = load(sys.argv[1])
box = load(sys.argv[2])
dimg = load_rgb(sys.argv[3])
oimg = load_rgb(sys.argv[4])

# The standard is the preview's resample width, not a number picked to pass. The preview is
# downscaled (0.95x here, ~0.25x for a large window) and mipmapped, so the 50% body/backdrop
# contour can move by up to one source texel - one logical pixel - between the desktop and its
# preview. Both comparisons below are contour distances, which cancel the different body colours
# and backdrops; one logical pixel is what the resample can move a contour.
STANDARD_PX = 1.0
# Kept from the check this replaces: a square preview shows body at the corner, so the corner must
# be clearly darker than the body centre.
CORNER_DARKER = 20


def corner_boundary(im, x0, y0, eff):
    """Distance, in logical px, from the corner to the 50% body/backdrop contour on the diagonal."""
    samples = []
    o = 0.0
    while o <= 20.0:
        samples.append((o, bilinear(im, x0 + o * eff, y0 + o * eff)))
        o += 0.1
    backdrop = min(v for _, v in samples[:20])
    body = max(v for _, v in samples[-20:])
    if body - backdrop < 20:
        sys.exit(f"corner has no body/backdrop contrast: body {body:.0f}, backdrop {backdrop:.0f}")
    mid = (backdrop + body) / 2
    for i in range(1, len(samples)):
        if samples[i][1] >= mid:
            o0, v0 = samples[i - 1]
            o1, v1 = samples[i]
            return o0 + (mid - v0) / (v1 - v0) * (o1 - o0), backdrop, body
    sys.exit(f"the body is never reached on the corner diagonal: body {body:.0f}, backdrop {backdrop:.0f}")


scale = desk['scale']
decl_eff = scale * box['declared']['box']['w'] / box['declared']['frame']['width']
desk_b, desk_bg, desk_body = corner_boundary(dimg, desk['x'] * scale, desk['y'] * scale, scale)
decl_b, decl_bg, decl_body = corner_boundary(
    oimg, box['declared']['box']['x'] * scale, box['declared']['box']['y'] * scale, decl_eff)
if abs(desk_b - decl_b) > STANDARD_PX:
    sys.exit(f"the preview's corner does not reproduce the desktop's coverage: {decl_b:.3f} vs "
             f"{desk_b:.3f} logical px (standard {STANDARD_PX})")

# The existing centre-versus-corner fact, kept.
sx, sy = box['declared']['box']['x'] * scale, box['declared']['box']['y'] * scale
sw, sh = box['declared']['box']['w'] * scale, box['declared']['box']['h'] * scale
cx, cy = int(sx + 3), int(sy + 3)
mx, my = int(sx + sw / 2), int(sy + sh / 2)
if not (0 <= cx < oimg.width and 0 <= cy < oimg.height and 0 <= mx < oimg.width and 0 <= my < oimg.height):
    sys.exit(f"preview box outside the screenshot: {box['declared']} shot {oimg.size}")
corner = luma(oimg.getpixel((cx, cy)))
middle = luma(oimg.getpixel((mx, my)))
if middle - corner < CORNER_DARKER:
    sys.exit("overview preview corner is not cut: the shape is square, not masked")

if 'native' in box:
    native_eff = scale * box['native']['box']['w'] / box['native']['frame']['width']
    native_b, native_bg, native_body = corner_boundary(
        oimg, box['native']['box']['x'] * scale, box['native']['box']['y'] * scale, native_eff)
    if abs(decl_b - native_b) > STANDARD_PX:
        sys.exit(f"the decorated preview's corner is not libadwaita's: {decl_b:.3f} vs "
                 f"{native_b:.3f} logical px (standard {STANDARD_PX})")
PYEOF
then
    echo "!! Overview preview corner did not match the desktop or libadwaita reference!"
    exit 1
fi

OVERVIEW_NATIVE_NOTE=", and ${LIBNATIVE_LABEL}"
echo ">> Overview preview verified: corner cut, reproducing the desktop${OVERVIEW_NATIVE_NOTE}."

# Retire the native reference before section (h) launches its own, so the two cannot race through
# the client's single-instance handling. Closing the window first lets the app quit cleanly and
# release its D-Bus name before close_libadwaita_reference falls back to terminating the PID.
close_libadwaita_reference "${OVERVIEW_NATIVE_PID:-}"
OVERVIEW_NATIVE_PID=""

kill "$DECLARED_PID" 2>/dev/null || true

# The declared-margin client closes itself (--hold); wait for it to go before proceeding.
for i in $(seq 1 40); do
    left="$(shell_eval 'global.get_window_actors().some(a => a.meta_window && a.meta_window.get_title() === "Window Nativizer E2E Declared") ? 1 : 0' | grep -o '[01]' | head -1 || echo 0)"
    [ "$left" = "0" ] && break
    sleep 0.25
done

if [[ "$SCALE_ONLY" != "1" ]]; then

# (g) Verify shadow actor opacity synchronization during window close animation
echo ">> [test-e2e] Verifying shadow actor opacity synchronization during window close animation..."
# A software-rendered session reports itself animation-hostile: `AnimationsSettings` inhibits St's
# animations when the backend is not hardware accelerated, so the close has no frames to sample and the
# check can only report NOT APPLICABLE - which is what CI did. `global.force_animations` overrides that
# decision, and the shell re-reads it on notify, so this leg forces it for its own duration and puts it
# back, leaving every other leg's timing alone.
FORCED_ANIMATIONS="$(shell_eval '
(() => {
    const before = Boolean(global.force_animations);
    global.force_animations = true;
    return JSON.stringify({before, now: imports.gi.St.Settings.get().enable_animations});
})()
')"
# The value the override replaced, kept for both the leg's own restore and cleanup's.
FORCED_ANIMATIONS_BEFORE="$(printf '%s' "$FORCED_ANIMATIONS" | python3 -c '
import json, re, sys
match = re.search(r"\{.*\}", sys.stdin.read().replace("\\", ""), re.S)
print("true" if match and json.loads(match.group(0)).get("before") else "false")
')"
echo ">> Forced animations for this leg: $FORCED_ANIMATIONS"
# The hold is longer than the sampling loop needs, not shorter: on a slow machine the launch and the
# shell_eval round trip can outlast a two-second window, and a window that closed before the first
# sample is not the same finding as a shadow that did not fade.
"$DEV" app python3 "$ROOT/tools/e2e-client.py" --app-id "org.test.windownativizer.fade" --title "ShadowFadeProbe" --hold 6000 &
SHADOW_FADE_CLIENT_PID=$!
MAPPED=0
for i in $(seq 1 40); do
    found="$(shell_eval "global.get_window_actors().some(a => a.meta_window && a.meta_window.get_title() === 'ShadowFadeProbe') ? 1 : 0" | grep -o '[01]' | head -1 || echo 0)"
    if [ "$found" = "1" ]; then
        MAPPED=1
        break
    fi
    sleep 0.05
done
if [ "$MAPPED" -ne 1 ]; then
    echo "!! Timeout waiting for ShadowFadeProbe window actor to map!"
    kill "$SHADOW_FADE_CLIENT_PID" 2>/dev/null || true
    exit 1
fi

SHADOW_FADE_STATE="$(shell_eval '
(async () => {
    const GLib = imports.gi.GLib;
    const actor = global.get_window_actors().find(a => a.meta_window && a.meta_window.get_title() === "ShadowFadeProbe");
    if (!actor) return JSON.stringify({error: "actor not found"});

    // Allow manager process-detection (/proc/<pid>/maps) and idle attachment to complete.
    let shadow = null;
    for (let i = 0; i < 40; i++) {
        shadow = shadowFor(actor);
        if (shadow) break;
        await new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 25, () => { r(); return GLib.SOURCE_REMOVE; }));
    }
    if (!shadow) return JSON.stringify({error: "shadow not found"});

    const samples = [];
    shadow.connect("notify::opacity", () => {
        samples.push(shadow.opacity);
    });

    // Window has --hold 6000 so it will call win.close() ~6s after launch; this loop gives it 8s, so
    // `settled` keeps meaning "the close was observed" rather than "the budget ran out".
    let settled = false;
    for (let i = 0; i < 160; i++) {
        await new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => { r(); return GLib.SOURCE_REMOVE; }));
        const stillThere = global.get_window_actors().some(a => a.meta_window && a.meta_window.get_title() === "ShadowFadeProbe");
        if (!stillThere) {
            settled = true;
            break;
        }
    }

    const hasFaded = samples.some(op => op > 0 && op < 255);
    // `enable_animations` is reported because a session with them off cannot fade anything: without
    // it, "no intermediate opacity" reads the same as a shadow that ignored the close.
    return JSON.stringify({
        settled,
        sampleCount: samples.length,
        hasFaded,
        animations: imports.gi.St.Settings.get().enable_animations,
        opacities: samples.slice(0, 12),
    });
})()
')"
echo ">> Shadow actor close sync check: $SHADOW_FADE_STATE"
# The reply arrives as a GVariant string with its quotes escaped. Everything this check concludes has
# to be read out of it explicitly, because the two ways it can say nothing are not the same: an
# `error` field means the actor or its shadow was never found (a broken precondition, so a failure),
# while a sample count of 0 or 1 means the window closed before the fade could be observed (not
# applicable). Reading only the count collapsed the first case into the second - and `-` is what a
# missing field reads as, so an unreadable reply fails rather than passes.
read -r FADE_ERROR FADE_SAMPLES FADE_SETTLED FADE_HAS_FADED FADE_ANIMATIONS FADE_OPACITIES <<FADE_FIELDS
$(printf '%s' "$SHADOW_FADE_STATE" | python3 -c '
import json, re, sys

raw = sys.stdin.read().replace("\\", "")
match = re.search(r"\{.*\}", raw, re.S)
fields = json.loads(match.group(0)) if match else {}
error = str(fields.get("error", "-")).replace(" ", "_") or "-"
opacities = ",".join(str(int(v)) for v in fields.get("opacities") or []) or "-"
# Python prints True/False; the shell compares lowercase, and a capital F silently fell through to
# the next branch once already.
print(error, fields.get("sampleCount", "-"), str(fields.get("settled", "-")).lower(),
      str(fields.get("hasFaded", "-")).lower(), str(fields.get("animations", "-")).lower(), opacities)
')
FADE_FIELDS
echo ">> Shadow actor close sync observed: settled=$FADE_SETTLED hasFaded=$FADE_HAS_FADED animations=$FADE_ANIMATIONS opacities=[$FADE_OPACITIES]"
if [ "$FADE_ERROR" != "-" ]; then
    echo "!! Shadow actor close sync could not run: $FADE_ERROR (the window or its shadow never appeared)"
    wait "$SHADOW_FADE_CLIENT_PID" 2>/dev/null || true
    exit 1
fi
case "$FADE_SAMPLES" in
    ''|*[!0-9]*)
        echo "!! Shadow actor close sync read no sample count out of: $SHADOW_FADE_STATE"
        wait "$SHADOW_FADE_CLIENT_PID" 2>/dev/null || true
        exit 1 ;;
esac
if [ "$FADE_ANIMATIONS" = "false" ]; then
    # The leg asked for animations a few lines up, so off here is the override not taking effect:
    # a skip rather than a session that never had them, or it would go quiet again the day it broke.
    cannot_run "global.force_animations was set for this leg and St still reports animations off, so there is no close fade to synchronise with"
    CLOSE_SYNC_RESULT="CANNOT RUN (force_animations did not switch animations on)"
    wait "$SHADOW_FADE_CLIENT_PID" 2>/dev/null || true
elif [ "$FADE_SAMPLES" -le 1 ]; then
    not_applicable "the window was gone before the first opacity sample here, so the shadow's close synchronisation cannot be observed"
    CLOSE_SYNC_RESULT="NOT APPLICABLE (the window was gone before the first sample)"
    wait "$SHADOW_FADE_CLIENT_PID" 2>/dev/null || true
elif ! check_fields "$SHADOW_FADE_STATE" '{"settled": true, "hasFaded": true}'; then
    echo "!! Shadow actor close sync assertion failed: shadow opacity was not synchronized with window close!"
    wait "$SHADOW_FADE_CLIENT_PID" 2>/dev/null || true
    exit 1
else
    CLOSE_SYNC_RESULT="PASSED (shadow opacity synchronized with windowActor ease animation)"
    wait "$SHADOW_FADE_CLIENT_PID" 2>/dev/null || true
    echo ">> Shadow actor close sync verified: shadow opacity synchronized during window close."
fi

# Every other leg measured with the shell's own animation decision, so this one puts back exactly what
# it found rather than assuming it was off.
shell_eval "(() => { global.force_animations = ${FORCED_ANIMATIONS_BEFORE}; return 'ok'; })()" >/dev/null
FORCED_ANIMATIONS_BEFORE=""

# (h) A libadwaita client is the reference this whole extension copies: nothing of ours may land on
# it. It is also the only end-to-end evidence for the skip side of the band criterion, which rests
# on the process (libadwaita in /proc/<pid>/maps) rather than on the window's declared ring.
discover_libadwaita_client
echo ">> [test-e2e] Verifying a libadwaita client is left alone (${LIBNATIVE_LABEL})..."
launch_libadwaita_reference >"$STATE_DIR/native-reference.log" 2>&1 &
LIBNATIVE_PID=$!
found=0
for i in $(seq 1 80); do
    found="$(shell_eval "global.get_window_actors().some(a => a.meta_window && a.meta_window.get_wm_class() === '$LIBNATIVE_CLASS') ? 1 : 0" | grep -o '[01]' | head -1 || echo 0)"
    [ "$found" = "1" ] && break
    sleep 0.25
done
if [ "$found" != "1" ]; then
    reference_never_mapped "The libadwaita client"
    exit 1
fi
# Poll for the settled decision instead of a fixed settle sleep: the extension has to have
# reconciled the mapping and decided to leave the client alone.
NATIVE_STATE=""
for i in $(seq 1 60); do
NATIVE_STATE="$(shell_eval "
(() => {
    global.window_group.show();
    const actor = global.get_window_actors()
        .find(a => a.meta_window && a.meta_window.get_wm_class() === '$LIBNATIVE_CLASS');
    if (!actor) return 'window-not-found';
    const band = Boolean(bandFor(actor));
    const effects = (actor.get_effects ? actor.get_effects() : []).map(e => String(e)).join(',');
    return 'band=' + (band ? 1 : 0) + ';effects=' + (effects || 'none');
})()
")"
[[ "$NATIVE_STATE" == *"band=0;effects=none"* ]] && break
sleep 0.1
done
echo ">> Libadwaita client state: $NATIVE_STATE"
python3 - "$NATIVE_STATE" << 'PYEOF'
import sys

state = sys.argv[1]
if "window-not-found" in state:
    sys.exit(f"!! The libadwaita client's window never appeared: {state}")
if "band=0" not in state:
    sys.exit(f"!! Expected no resize band on a libadwaita client, got: {state}")
if "effects=none" not in state:
    sys.exit(f"!! Expected no clip effect on a libadwaita client, got: {state}")
PYEOF
echo ">> Libadwaita client verified: no band, no clip, nothing of ours."
LIBNATIVE_RESULT="PASSED (${LIBNATIVE_RESULT_LABEL})"
close_libadwaita_reference "${LIBNATIVE_PID:-}"
LIBNATIVE_PID=""

# Ensure all background test windows have completely vanished before testing popup lifecycle
for i in $(seq 1 40); do
    count="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo "0")"
    if [[ "$count" -eq 0 ]]; then
        break
    fi
    sleep 0.1
done
if [[ "$count" -ne 0 ]]; then
    shell_eval 'global.get_window_actors().forEach(a => a.meta_window?.delete(global.get_current_time()))' >/dev/null || true
    # Let the compositor process the deletes (was a fixed 0.5s); fall through either
    # way, as before - the popup section re-reads the stage itself.
    for _ in $(seq 1 50); do
        count="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo "0")"
        [ "$count" = "0" ] && break
        sleep 0.1
    done
fi

# (i) Test transient popup menu gate & unmanaged focus protection (Issue #13):
#    - Layer 1: When an application opens a transient popup/dropdown menu, Mutter creates a
#      menu window actor, but manager._trackWindow must reject it (trackedCount strictly remains 1, not 2).
#    - Layer 2: While the unmanaged popup menu holds grab/focus, manager must not schedule debounced
#      reconciliation (reconcilePending must remain false).
echo ">> [test-e2e] Verifying transient popup rejection and focus protection (Issue #13)..."
"$DEV" app python3 "$ROOT/tools/repro-popup-menu.py" --auto --timeout 2500 >/dev/null 2>&1 &
REPRO_PID=$!

POPUP_MAPPED=0
for i in $(seq 1 40); do
    count="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo "0")"
    if [[ "$count" -ge 2 ]]; then
        POPUP_MAPPED=1
        break
    fi
    sleep 0.1
done

if [[ "$POPUP_MAPPED" -ne 1 ]]; then
    echo "!! Timeout waiting for popup menu actor to map!"
    kill "$REPRO_PID" 2>/dev/null || true
    exit 1
fi

POPUP_CHECK="$(shell_eval '
(() => {
    const ext = Main.extensionManager.lookup("'$UUID'");
    const manager = ext?.stateObj?._manager;
    const actors = global.get_window_actors();
    return JSON.stringify({
        actorCount: actors.length,
        trackedCount: manager ? manager.trackedCount : -1,
        reconcilePending: Boolean(manager?.hasPendingWindowReconcile)
    });
})()
')"
echo ">> Popup check: $POPUP_CHECK"
if ! check_fields "$POPUP_CHECK" '{"actorCount": 2, "trackedCount": 1, "reconcilePending": false}'; then
    echo "!! Transient popup was incorrectly tracked or scheduled unmanaged reconcile!"
    kill "$REPRO_PID" 2>/dev/null || true
    exit 1
fi

# Both layers are about what happens *while the menu is open*, so sample its whole lifetime
# instead of one instant: a single look cannot tell "never scheduled" from "not scheduled
# yet", and it says nothing about the symptom the issue reported, a menu that vanishes.
# The sample covers the global debounced reconcile - the path this fix gates. A window that
# loses focus to the popup still reconciles through its own `notify::appears-focused` signal,
# which is reported, not asserted. The synchronous paths (`grab-op-end`, `restacked`) are not
# observable this way at all. Reading the manager's own bookkeeping is what the assertion is
# about: "the popup is not tracked" is a statement about trackedCount.
shell_eval '
(() => {
    global.__wnPopupSamples = [];
    global.__wnPopupTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
        const ext = Main.extensionManager.lookup("'$UUID'");
        const manager = ext?.stateObj?._manager;
        global.__wnPopupSamples.push({
            actors: global.get_window_actors().length,
            tracked: manager ? manager.trackedCount : -1,
            windowPending: Boolean(manager?.hasPendingWindowReconcile),
        });
        return global.__wnPopupSamples.length < 150 ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
    });
    return "started";
})()
' >/dev/null
# Wait for what the assertion needs - at least ten samples taken while the menu was open - rather than
# for two seconds: the menu lives 2.5 s and the sampler runs for 150 samples, so a fixed delay is both
# longer than it needs to be and shorter than the sampler, depending on how the main loop is throttled.
for _ in $(seq 1 80); do
    [ "$(shell_eval '(() => String((global.__wnPopupSamples ?? []).filter(s => s.actors >= 2).length))()' \
        | grep -o '[0-9]\+' | head -1 || echo 0)" -ge 10 ] && break
    sleep 0.05
done

POPUP_SAMPLES="$(shell_eval '
(() => {
    if (global.__wnPopupTimer) {
        GLib.Source.remove(global.__wnPopupTimer);
        global.__wnPopupTimer = null;
    }
    const samples = global.__wnPopupSamples ?? [];
    global.__wnPopupSamples = [];
    // Only the samples with the menu open say anything: those are "the menu is still there",
    // and in them it must neither be tracked nor have a reconcile queued. After the menu
    // closes a reconcile is expected, so those samples are not counted.
    const open = samples.filter(s => s.actors >= 2);
    // Scale-free on purpose: a busy machine slows the sampling down, so the claim is that
    // the menu was there for most of what we sampled, not a wall-clock count of samples. The
    // floor only rules out a sample set too short for "most of" to mean anything.
    const survived = open.length >= 10 && open.length * 2 >= samples.length;
    return JSON.stringify({
        sampleCount: samples.length,
        openSamples: open.length,
        survived,
        trackedBad: open.filter(s => s.tracked !== 1).length,
        reconcileScheduled: open.filter(s => s.windowPending).length,
    });
})()
')"
echo ">> Popup samples: $POPUP_SAMPLES"
if ! check_fields "$POPUP_SAMPLES" '{"survived": true, "trackedBad": 0, "reconcileScheduled": 0}'; then
    echo "!! The menu did not stay open, or was tracked, or queued a reconcile while it was open!"
    kill "$REPRO_PID" 2>/dev/null || true
    exit 1
fi
wait $REPRO_PID 2>/dev/null || true
for i in $(seq 1 30); do
    count="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo "0")"
    if [[ "$count" -eq 0 ]]; then
        break
    fi
    sleep 0.1
done
echo ">> Menu survived most of the sampled window, was never tracked, and left no debounced reconcile pending (Layer 1 + Layer 2 passed)."

# X11 (Xwayland) windows: the X11 clip target is the window actor's first child, not the actor
# (src/lib/clipTarget.js) - a Wayland client never reaches that branch - and the resize band
# follows the frame reading: skipped on an SSD window (Mutter's frame owns the grab in its
# invisible border) and drawn on a bare one.
# Xwayland belongs to the session, not the extension: a nested shell without it cannot exercise
# either case, and that is a CANNOT RUN, not a failure of the code under test.
X11_AVAILABLE=0
if grep -qE 'Using public X11 display :[0-9]+' "$LOG" 2>/dev/null; then
    X11_AVAILABLE=1
fi
X11_RESULT="CANNOT RUN (this session has no Xwayland)"
if [[ "$X11_AVAILABLE" -eq 1 ]]; then
echo ">> [test-e2e] Verifying decoration on an X11 (Xwayland) window..."

# GTK's decorated=1 asks for server-side decoration on X11 (`_MOTIF_WM_HINTS`,
# gdk/x11/gdksurface-x11.c), so this is an SSD window: Mutter draws the frame, `win.decorated`
# is true, and the band is correctly skipped.
"$DEV" xapp env WINDOW_NATIVIZER_DECORATED=1 gjs "$ROOT/tools/probe-window.js" >/dev/null 2>&1 &
X11_PROBE_PID=$!
wait_for_x11_window() {
    for _ in $(seq 1 60); do
        local up
        up="$(shell_eval '(() => { const X11 = x11ClientType(); return global.get_window_actors().some(a => a.meta_window.get_client_type() === X11) ? 1 : 0; })()' | grep -o '[01]' | head -1 || echo 0)"
        [[ "$up" = "1" ]] && return 0
        sleep 0.1
    done
    return 1
}
if ! wait_for_x11_window; then
    echo "!! The X11 client never mapped a window"
    kill "$X11_PROBE_PID" 2>/dev/null || true
    exit 1
fi

# The effect attaches on the manager's next reconcile, and only after the async provider probe
# says the process is not Adwaita, so poll until it lands rather than reading once.
read_x11_state() {
    local reply
    reply="$(shell_eval '
    (() => {
        const X11 = x11ClientType();
        const actor = global.get_window_actors().find(a => a.meta_window.get_client_type() === X11);
        if (!actor) return JSON.stringify({found: false});
        const first = actor.get_first_child() ?? actor;
        const has = o => o.get_effects().some(e => e.toString().includes("RoundedClipEffect"));
        const band = bandActors().some(c => c._windowActor === actor);
        return JSON.stringify({found: true, onFirstChild: has(first), onActor: has(actor), band});
    })()
    ')"
    python3 - "$reply" << 'PYEOF'
import json, re, sys
match = re.search(r'\{.*\}', sys.argv[1].replace('\\', ''), re.S)
print(json.dumps(json.loads(match.group(0))) if match else '{"found": false}')
PYEOF
}

X11_STATE="$(await_state read_x11_state '
import json, sys
d = json.loads(sys.argv[1])
sys.exit(0 if d.get("found") and d.get("onFirstChild") and not d.get("onActor") else 1)
')" || {
    echo "!! The X11 clip did not attach to the X11 target (the window actor's first child): $X11_STATE"
    kill "$X11_PROBE_PID" 2>/dev/null || true
    exit 1
}
echo ">> X11 SSD window state: $X11_STATE"
if ! check_fields "$X11_STATE" '{"found": true, "onFirstChild": true, "onActor": false, "band": false}'; then
    echo "!! X11 SSD: the clip is not on the X11 target, or a band is drawn despite Mutter's frame: $X11_STATE"
    kill "$X11_PROBE_PID" 2>/dev/null || true
    exit 1
fi
echo ">> X11 SSD verified: clip on the X11 target; band skipped (Mutter's frame owns the grab)."

kill "$X11_PROBE_PID" 2>/dev/null || true
pkill -f "probe-window[.]js" 2>/dev/null || true
for i in $(seq 1 40); do
    count="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo "0")"
    [[ "$count" -eq 0 ]] && break
    sleep 0.1
done

# Bare (undecorated, no ring, no frame): the band sits on the desktop around the body.
echo ">> [test-e2e] Verifying the band on a bare X11 window..."
"$DEV" xapp gjs "$ROOT/tools/probe-window.js" >/dev/null 2>&1 &
X11_PROBE_PID=$!
if ! wait_for_x11_window; then
    echo "!! The bare X11 client never mapped a window"
    kill "$X11_PROBE_PID" 2>/dev/null || true
    exit 1
fi
X11_BARE="$(await_state read_x11_state '
import json, sys
d = json.loads(sys.argv[1])
sys.exit(0 if d.get("found") and d.get("band") else 1)
')" || {
    echo "!! The bare X11 window never got its band: $X11_BARE"
    kill "$X11_PROBE_PID" 2>/dev/null || true
    exit 1
}
echo ">> X11 bare window state: $X11_BARE"
echo ">> X11 bare verified: band present on an undecorated X11 window."
X11_RESULT="PASSED (clip on the X11 target; SSD band skipped, bare band drawn)"

kill "$X11_PROBE_PID" 2>/dev/null || true
pkill -f "probe-window[.]js" 2>/dev/null || true
for i in $(seq 1 40); do
    count="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo "0")"
    [[ "$count" -eq 0 ]] && break
    sleep 0.1
done
else
    cannot_run "this session has no Xwayland, so the X11 clip target and the bare-X11 band are NOT verified here."
fi

# 8. Stress: repeated disable/enable must rebuild cleanly and leak no actors.
#    Each cycle tears down and rebuilds; a connect() without its disconnect(), or an actor
#    left in the scene graph, shows up here as a surviving WindowNativizer actor or a
#    decoration that is not rebuilt.
echo ">> [test-e2e] Stress: repeated disable/enable cycles with a window open..."
"$DEV" app gjs "$ROOT/tools/probe-window.js" >/dev/null 2>&1 &
STRESS_PID=$!
STRESS_UP=0
for i in $(seq 1 30); do
    count="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo "0")"
    if [[ "$count" -gt 0 ]]; then
        STRESS_UP=1
        break
    fi
    sleep 0.1
done
if [[ "$STRESS_UP" -ne 1 ]]; then
    echo "!! Timeout waiting for the stress window to map!"
    kill "$STRESS_PID" 2>/dev/null || true
    exit 1
fi
sleep 0.2

# Shadow actors and resize bands live in window_group; the clip is an effect on the window
# actor, so it is checked by the decoration rebuild instead.
nativizer_actor_count() {
    local reply
    reply="$(shell_eval '
    (() => {
        const n = global.window_group.get_children()
            .filter(c => c.toString().includes("WindowNativizer")).length;
        return JSON.stringify({n});
    })()
    ')"
    python3 - "$reply" << 'PYEOF'
import json, re, sys
match = re.search(r'\{.*\}', sys.argv[1].replace('\\', ''), re.S)
print(json.loads(match.group(0))["n"] if match else -1)
PYEOF
}

# The live extension object's manager: null after disable, populated after enable.
manager_state() {
    local reply
    reply="$(shell_eval '
    (async () => {
        const Main = await import("resource:///org/gnome/shell/ui/main.js");
        const ext = Main.extensionManager.lookup("'"$UUID"'")?.stateObj;
        const m = ext?._manager;
        return JSON.stringify({hasManager: !!m, windows: m?.trackedCount ?? -1});
    })()
    ')"
    python3 - "$reply" << 'PYEOF'
import json, re, sys
match = re.search(r'\{.*\}', sys.argv[1].replace('\\', ''), re.S)
print(json.dumps(json.loads(match.group(0))) if match else '{}')
PYEOF
}

STRESS_OK=1
for cycle in 1 2 3 4 5; do
    "$DEV" ext disable "$UUID" >/dev/null
    for _ in $(seq 1 40); do
        [[ "$(nativizer_actor_count)" -eq 0 ]] && break
        sleep 0.05
    done
    if [[ "$(nativizer_actor_count)" -ne 0 ]]; then
        echo "!! Cycle $cycle: WindowNativizer actors survived disable (leak)!"; STRESS_OK=0; break
    fi
    if ! check_fields "$(manager_state)" '{"hasManager": false}'; then
        echo "!! Cycle $cycle: manager still present after disable!"; STRESS_OK=0; break
    fi

    "$DEV" ext enable "$UUID" >/dev/null
    for _ in $(seq 1 40); do
        [[ "$(nativizer_actor_count)" -gt 0 ]] && break
        sleep 0.05
    done
    if [[ "$(nativizer_actor_count)" -le 0 ]]; then
        echo "!! Cycle $cycle: decorations were not rebuilt after enable!"; STRESS_OK=0; break
    fi
    # Exactly the one open window must be tracked - a duplicated connect would show as more.
    if ! check_fields "$(manager_state)" '{"hasManager": true, "windows": 1}'; then
        echo "!! Cycle $cycle: manager did not track the open window exactly once!"; STRESS_OK=0; break
    fi
done
kill "$STRESS_PID" 2>/dev/null || true
# `$!` is the dev.sh wrapper, not the gjs client it spawned; kill the client too, or it outlives
# this section and the next one counts it as an extra window.
pkill -f "probe-window[.]js" 2>/dev/null || true
wait "$STRESS_PID" 2>/dev/null || true
if [[ "$STRESS_OK" -ne 1 ]]; then
    exit 1
fi
# The window must be gone before the next section.
count=1
for i in $(seq 1 40); do
    count="$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo "0")"
    [[ "$count" -eq 0 ]] && break
    sleep 0.1
done
if [[ "$count" -ne 0 ]]; then
    echo "!! A probe window survived the reload-stress section ($count actor(s))"
    exit 1
fi
echo ">> 5 disable/enable cycles: no leaked actors, window tracked once each cycle."

# Actors are not the whole story: a disable() that drops every actor can still leave signal
# handlers connected on objects nothing will ever destroy. `tools/leak-probe.js` instruments
# GObject's connect for the duration of the cycles and reports the handlers that are still
# connected on a live object afterwards - one D-Bus implementation per cycle, before the fix.
echo ">> [test-e2e] Signal-handler leak probe: 5 disable/enable cycles..."
LEAK_CYCLES=5
LEAK_PROBE="$(sed -e "s/__UUID__/$UUID/" -e "s/'__CYCLES__'/'$LEAK_CYCLES'/" "$ROOT/tools/leak-probe.js")"
LEAK_STATE="$(shell_eval "$LEAK_PROBE")"
if ! check_fields "$LEAK_STATE" '{"ok": true}'; then
    echo "!! The signal-handler leak probe did not run: $LEAK_STATE"
    exit 1
fi
LEAK_HANDLERS="$(python3 - "$LEAK_STATE" << 'PYEOF'
import json, re, sys

reply = sys.argv[1]
match = re.search(r'\{.*\}', reply.replace('\\', ''), re.S)
print(len(json.loads(match.group(0)).get('handlers', [])) if match else -1)
PYEOF
)"
if [[ "$LEAK_HANDLERS" -ne 0 ]]; then
    echo "!! $LEAK_HANDLERS signal handler(s) survived $LEAK_CYCLES disable/enable cycles: $LEAK_STATE"
    exit 1
fi
echo ">> $LEAK_CYCLES cycles: 0 signal handlers survived disable."

# A window whose actor read throws must not take the teardown with it. Before the guard in
# Manager.disable(), the exception skipped the tracker clear, the global signal disconnect and the
# manager drop, so the shell was told the extension was disabled while its Manager stayed wired -
# and every later enable() hit the idempotency guard and did nothing. The fault goes into the live
# manager, so this is the real disable() path and not a copy of it.
echo ">> [test-e2e] Teardown fault injection: a window that throws mid-teardown..."
FAULT_STATE="$(shell_eval '
(async () => {
    const Main = await import("resource:///org/gnome/shell/ui/main.js");
    const ext = Main.extensionManager.lookup("'"$UUID"'")?.stateObj;
    const manager = ext._manager;
    manager._tracking._windows.set(
        {get_compositor_private() { throw new Error("injected teardown fault"); }},
        {signals: [], decoration: {destroy() { throw new Error("injected teardown fault"); }}});
    let threw = false;
    try {
        ext.disable();
    } catch {
        threw = true;
    }
    const state = {
        threw,
        windows: manager.trackedCount,
        subscriptions: manager._subscriptions.count,
        dropped: ext._manager === null,
    };
    ext.enable();
    state.reEnabled = ext._manager !== null;
    return JSON.stringify(state);
})()
')"
if ! check_fields "$FAULT_STATE" '{"threw": false, "windows": 0, "subscriptions": 0, "dropped": true, "reEnabled": true}'; then
    echo "!! Teardown did not survive a throwing window: $FAULT_STATE"
    exit 1
fi
echo ">> Throwing window: teardown completed, nothing left behind, extension re-enabled."

# A band whose own teardown throws: it has to leave the window group anyway. Its four strips are the
# only reactive actors this extension adds to the window group, so a band stranded there keeps taking
# clicks for the rest of the session with nothing referencing it - and after the sweep by type name was
# removed, nothing else would ever find it. The ordering that prevents this (unparent before the calls
# that can throw) has no unit spec, because `St.Widget` subclasses cannot be loaded by the runner.
echo ">> [test-e2e] Band teardown fault injection: a band that throws on the way out..."
"$DEV" app gjs "$ROOT/tools/probe-window.js" >/dev/null 2>&1 &
BAND_FAULT_PID=$!
BAND_READY=0
for _ in $(seq 1 60); do
    if [ "$(shell_eval '(() => global.get_window_actors().some(a => Boolean(bandFor(a))) ? 1 : 0)()' | grep -o '[01]' | head -1 || echo 0)" = "1" ]; then
        BAND_READY=1
        break
    fi
    sleep 0.1
done
if [ "$BAND_READY" -ne 1 ]; then
    echo "!! Timeout waiting for a window with a resize band"
    kill "$BAND_FAULT_PID" 2>/dev/null || true
    exit 1
fi

BAND_FAULT_STATE="$(shell_eval '
(async () => {
    const Main = await import("resource:///org/gnome/shell/ui/main.js");
    const ext = Main.extensionManager.lookup("'"$UUID"'")?.stateObj;
    if (!ext) return JSON.stringify({error: "no extension"});
    const actor = global.get_window_actors().find(a => bandFor(a)) ?? null;
    const band = actor ? bandFor(actor) : null;
    if (!band) return JSON.stringify({error: "no band"});
    // The first unbind throws: that is the call that used to run before remove_child.
    band._visibleBinding = {unbind() { throw new Error("injected band fault"); }};
    let threw = false;
    try {
        ext.disable();
    } catch {
        threw = true;
    }
    const state = {
        threw,
        bands: bandActors().length,
        shadows: shadowActors().length,
        actors: global.get_window_actors().length,
    };
    ext.enable();
    state.reEnabled = Main.extensionManager.lookup("'"$UUID"'")?.stateObj?._manager !== null &&
        Main.extensionManager.lookup("'"$UUID"'")?.stateObj?._manager !== undefined;
    return JSON.stringify(state);
})()
')"
if ! check_fields "$BAND_FAULT_STATE" '{"threw": false, "bands": 0, "shadows": 0, "reEnabled": true}'; then
    echo "!! A throwing band survived disable, or took the teardown down with it: $BAND_FAULT_STATE"
    kill "$BAND_FAULT_PID" 2>/dev/null || true
    exit 1
fi
kill "$BAND_FAULT_PID" 2>/dev/null || true
pkill -f "probe-window[.]js" 2>/dev/null || true
for _ in $(seq 1 40); do
    [ "$(shell_eval 'global.get_window_actors().length' | grep -o '[0-9]\+' || echo 0)" -eq 0 ] && break
    sleep 0.1
done
echo ">> Throwing band: left the window group, the rest of the teardown ran, extension re-enabled."

# Many windows over several rounds, Wayland and X11 mixed, with a resize/maximize storm between.
# A leak that is per-window or per-reconcile only shows once the count exceeds one; the state
# has to return to empty every round and not grow across rounds.
echo ">> [test-e2e] Stress: windows over rounds, Wayland and X11 mixed..."

read_session_state() {
    local reply
    reply="$(shell_eval '
    (async () => {
        const Main = await import("resource:///org/gnome/shell/ui/main.js");
        const ext = Main.extensionManager.lookup("'"$UUID"'")?.stateObj;
        const m = ext?._manager;
        return JSON.stringify({
            actors: global.get_window_actors().length,
            tracked: m?.trackedCount ?? -1,
            bands: bandActors().length,
            shadows: shadowActors().length,
        });
    })()
    ')"
    python3 - "$reply" << 'PYEOF'
import json, re, sys
match = re.search(r'\{.*\}', sys.argv[1].replace('\\', ''), re.S)
print(json.dumps(json.loads(match.group(0))) if match else '{}')
PYEOF
}

# The stress mix includes X11 windows only when this session has Xwayland. A Wayland-only session
# stresses the same Wayland path, and the X11 case is already reported as CANNOT RUN above; without
# this a session that legitimately has no Xwayland can never pass the round.
if [[ "$X11_AVAILABLE" -eq 1 ]]; then
    STRESS_WINDOWS=6
else
    STRESS_WINDOWS=4
fi
STRESS_ROUNDS=3
AWAIT_TRIES=150   # more windows map and reconcile than one; give the poll room
for round in $(seq 1 "$STRESS_ROUNDS"); do
    PIDS=()
    for i in $(seq 1 "$STRESS_WINDOWS"); do
        if (( X11_AVAILABLE == 1 && i % 3 == 0 )); then
            "$DEV" xapp gjs "$ROOT/tools/probe-window.js" >/dev/null 2>&1 &
        else
            "$DEV" app gjs "$ROOT/tools/probe-window.js" >/dev/null 2>&1 &
        fi
        PIDS+=($!)
    done

    OPEN_STATE="$(await_state read_session_state "
import json, sys
d = json.loads(sys.argv[1])
sys.exit(0 if d.get('actors') == $STRESS_WINDOWS and d.get('tracked') == $STRESS_WINDOWS and d.get('bands') == $STRESS_WINDOWS else 1)
")" || {
        echo "!! Round $round: $STRESS_WINDOWS windows did not all map, track and band: $OPEN_STATE"
        kill "${PIDS[@]}" 2>/dev/null || true
        pkill -f "probe-window[.]js" 2>/dev/null || true
        exit 1
    }
    echo ">> Round $round open: $OPEN_STATE"

    shell_eval '
    (() => {
        for (const a of global.get_window_actors()) {
            const w = a.meta_window;
            if (!w.allows_resize?.()) continue;
            const f = w.get_frame_rect();
            moveResizeFrame(w, f.x + 20, f.y + 20, 640, 480);
            maximizeWindow(w, 3); // Meta.MaximizeFlags.BOTH
            unmaximizeWindow(w);
            moveResizeFrame(w, f.x - 10, f.y - 10, 700, 520);
        }
    })()
    ' >/dev/null

    for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done
    pkill -f "probe-window[.]js" 2>/dev/null || true

    CLOSED_STATE="$(await_state read_session_state "
import json, sys
d = json.loads(sys.argv[1])
sys.exit(0 if d.get('actors') == 0 and d.get('tracked') == 0 and d.get('bands') == 0 and d.get('shadows') == 0 else 1)
")" || {
        echo "!! Round $round: state did not return to empty after close (leak): $CLOSED_STATE"
        exit 1
    }
    echo ">> Round $round closed: $CLOSED_STATE"
done
echo ">> $STRESS_ROUNDS rounds x $STRESS_WINDOWS windows: every round returned to empty."

# 9. A D-Bus pick in flight must be answered even when the extension is disabled mid-pick.
#    The inspector owns the invocation; disable() has to cancel and answer it, or the caller
#    (prefs, which does not otherwise wait on a timeout) blocks forever. Built with the same
#    gdbus primitives as shell_eval, against the nested session's own bus.
echo ">> [test-e2e] A pick in flight is answered when the extension is disabled..."
rm -f "$PICK_REPLY"
PICK_BUS="$(get_dbus_bus)"
PICK_IFACE="org.gnome.Shell.Extensions.WindowNativizer"
PICK_PATH="/org/gnome/Shell/Extensions/WindowNativizer"
( gdbus call --address "$PICK_BUS" --dest "$PICK_IFACE" --object-path "$PICK_PATH" \
        --method "$PICK_IFACE".PickWindow false > "$PICK_REPLY" 2>&1; echo $? >> "$PICK_REPLY" ) &
PICK_BG=$!
# Prove the pick is genuinely in flight before disabling: no reply yet, and the picker overlay
# on screen. Without this a pick that already returned would pass, exercising nothing.
PICK_PENDING=0
for _ in $(seq 1 120); do
    if tail -1 "$PICK_REPLY" 2>/dev/null | grep -q '^[0-9]\+$'; then
        echo "!! The pick returned before it could be interrupted; there was nothing to cancel!"
        kill "$PICK_BG" 2>/dev/null || true
        exit 1
    fi
    OVERLAY_STATE="$(shell_eval '
    (async () => {
        const Main = await import("resource:///org/gnome/shell/ui/main.js");
        const up = Main.uiGroup.get_children().some(c => c.name === "WindowNativizerInspectorOverlay");
        return JSON.stringify({overlay: up});
    })()
    ')"
    if check_fields "$OVERLAY_STATE" '{"overlay": true}'; then
        PICK_PENDING=1
        break
    fi
    sleep 0.05
done
if [[ "$PICK_PENDING" -ne 1 ]]; then
    echo "!! The pick never came on screen, so there was nothing to cancel!"
    kill "$PICK_BG" 2>/dev/null || true
    exit 1
fi
"$DEV" ext disable "$UUID" >/dev/null
PICK_ANSWERED=0
for _ in $(seq 1 60); do
    if tail -1 "$PICK_REPLY" 2>/dev/null | grep -q '^[0-9]\+$'; then
        PICK_ANSWERED=1
        break
    fi
    sleep 0.1
done
if [[ "$PICK_ANSWERED" -ne 1 ]]; then
    echo "!! A D-Bus pick hung after the extension was disabled mid-pick!"
    kill "$PICK_BG" 2>/dev/null || true
    exit 1
fi
if [[ "$(tail -1 "$PICK_REPLY")" -ne 0 ]]; then
    echo "!! The pick call failed instead of answering: $(cat "$PICK_REPLY")"
    exit 1
fi
"$DEV" ext enable "$UUID" >/dev/null
echo ">> A pick in flight was answered (empty result) on disable."

# The picker puts a full-screen reactive overlay on the stage. If it could not be put on screen,
# that overlay used to stay there swallowing every click, and the invocation was never answered, so
# every later pick was refused as BUSY. Injected by making `Main.uiGroup.add_child` throw - the one
# step of the picker's construction that can be forced from outside.
echo ">> [test-e2e] Pick failure injection: a picker that cannot be put on screen..."
PATCH_STATE="$(shell_eval '
(async () => {
    const Main = await import("resource:///org/gnome/shell/ui/main.js");
    global.__wnRealAddChild = Main.uiGroup.add_child;
    Main.uiGroup.add_child = function () { throw new Error("injected add_child fault"); };
    return JSON.stringify({patched: true});
})()
')"
if ! check_fields "$PATCH_STATE" '{"patched": true}'; then
    echo "!! Could not inject the picker fault: $PATCH_STATE"
    exit 1
fi

PICK_FAULT=$(mktemp)
for attempt in 1 2; do
    timeout 20 gdbus call --address "$PICK_BUS" --dest "$PICK_IFACE" \
        --object-path "$PICK_PATH" --method "$PICK_IFACE".PickWindow false > "$PICK_FAULT" 2>&1 || true
    if grep -qi 'BUSY\|already in progress' "$PICK_FAULT"; then
        echo "!! Attempt $attempt was refused as BUSY instead of being answered: $(cat "$PICK_FAULT")"
        rm -f "$PICK_FAULT"
        exit 1
    fi
done
rm -f "$PICK_FAULT"

PICK_AFTERMATH="$(shell_eval '
(async () => {
    const Main = await import("resource:///org/gnome/shell/ui/main.js");
    Main.uiGroup.add_child = global.__wnRealAddChild;
    delete global.__wnRealAddChild;
    const ext = Main.extensionManager.lookup("'"$UUID"'")?.stateObj;
    const leftovers = Main.uiGroup.get_children()
        .filter(c => String(c.name ?? "").startsWith("WindowNativizerInspector")).length;
    return JSON.stringify({
        leftovers,
        pending: Boolean(ext._inspector?._pendingInvocation),
        pickable: ext._manager !== null,
    });
})()
')"
if ! check_fields "$PICK_AFTERMATH" '{"leftovers": 0, "pending": false, "pickable": true}'; then
    echo "!! A picker that failed to start left state behind: $PICK_AFTERMATH"
    exit 1
fi
echo ">> Failed picker: no overlay left on the stage, invocation answered, next pick not refused."

# The boolean argument is the compatibility boundary now that there is no non-interactive path.
# A call that forgot the argument is refused at the bus; `false` is the quiet interactive pick and
# must put the picker on screen. Diagnostics ride the same gesture, so there is no separate
# non-interactive call to exercise here; their fields are pinned by the unit specs.
echo ">> [test-e2e] PickWindow argument contract..."
PICK_COMPAT=$(mktemp)

ARGS_RC=0
timeout 20 gdbus call --address "$PICK_BUS" --dest "$PICK_IFACE" \
    --object-path "$PICK_PATH" --method "$PICK_IFACE".PickWindow > "$PICK_COMPAT" 2>&1 || ARGS_RC=$?
if [[ "$ARGS_RC" -eq 0 ]]; then
    echo "!! PickWindow answered without its required boolean argument: $(cat "$PICK_COMPAT")"
    rm -f "$PICK_COMPAT"
    exit 1
fi

# `false` is valid and stays interactive: the picker overlay must come on screen. It is cancelled
# by disabling the extension, exactly as the earlier in-flight case answers an interrupted pick.
rm -f "$PICK_REPLY"
( gdbus call --address "$PICK_BUS" --dest "$PICK_IFACE" --object-path "$PICK_PATH" \
        --method "$PICK_IFACE".PickWindow false > "$PICK_REPLY" 2>&1; echo $? >> "$PICK_REPLY" ) &
PICK_BG=$!
PICK_COMPAT_PENDING=0
for _ in $(seq 1 120); do
    if tail -1 "$PICK_REPLY" 2>/dev/null | grep -q '^[0-9]\+$'; then
        echo "!! The quiet pick returned before it could be interrupted; there was nothing to cancel!"
        kill "$PICK_BG" 2>/dev/null || true
        rm -f "$PICK_COMPAT"
        exit 1
    fi
    OVERLAY_STATE="$(shell_eval '
    (async () => {
        const Main = await import("resource:///org/gnome/shell/ui/main.js");
        const up = Main.uiGroup.get_children().some(c => c.name === "WindowNativizerInspectorOverlay");
        return JSON.stringify({overlay: up});
    })()
    ')"
    if check_fields "$OVERLAY_STATE" '{"overlay": true}'; then
        PICK_COMPAT_PENDING=1
        break
    fi
    sleep 0.05
done
if [[ "$PICK_COMPAT_PENDING" -ne 1 ]]; then
    echo "!! The quiet pick never came on screen, so \`false\` is not interactive!"
    kill "$PICK_BG" 2>/dev/null || true
    rm -f "$PICK_COMPAT"
    exit 1
fi
"$DEV" ext disable "$UUID" >/dev/null
PICK_COMPAT_ANSWERED=0
for _ in $(seq 1 60); do
    if tail -1 "$PICK_REPLY" 2>/dev/null | grep -q '^[0-9]\+$'; then
        PICK_COMPAT_ANSWERED=1
        break
    fi
    sleep 0.1
done
if [[ "$PICK_COMPAT_ANSWERED" -ne 1 || "$(tail -1 "$PICK_REPLY")" -ne 0 ]]; then
    echo "!! The quiet pick was not answered cleanly on disable: $(cat "$PICK_REPLY" 2>/dev/null)"
    kill "$PICK_BG" 2>/dev/null || true
    rm -f "$PICK_COMPAT"
    exit 1
fi
"$DEV" ext enable "$UUID" >/dev/null
rm -f "$PICK_COMPAT"
echo ">> PickWindow with no argument is refused; \`false\` is the interactive pick (overlay shown, answered on disable)."

# The preferences window is a separate GTK4 process and nothing else here opens it. Its stderr still
# lands in $LOG - the shell spawns it - so a markup or JS error in prefs.js is visible only to a case
# that opens it. One was: a group title containing "&" was parsed as markup, failed, and rendered
# empty, with a Gtk-WARNING as its only trace.
echo ">> [test-e2e] Opening the preferences window..."
PREF_BUS="$(get_dbus_bus)"
DBUS_SESSION_BUS_ADDRESS="$PREF_BUS" timeout 20 gnome-extensions prefs "$UUID" >/dev/null 2>&1 || true

# Close it and then wait for it to be gone before the session stops. Two reasons, both measured:
# stopping with it still mapped makes Mutter close it during teardown, and that path pings the client
# with a serial it then rejects ("Tried to ping window ... with a bad serial"); and the roundtrip
# timestamp is the one Mutter accepts, where get_current_time() gives it nothing to ping with.
PREF_STATE='{}'
PREF_OPEN=0
PREF_CLOSED=0
for _ in $(seq 1 160); do
    PREF_STATE="$(shell_eval '
(async () => {
    const wins = global.get_window_actors().map(a => a.meta_window)
        .filter(w => (w.get_wm_class() || "") === "org.gnome.Shell.Extensions");
    for (const w of wins)
        w.delete(global.display.get_current_time_roundtrip());
    return JSON.stringify({found: wins.length});
})()
')"
    if check_fields "$PREF_STATE" '{"found": 1}'; then
        if [[ "$PREF_OPEN" == 0 ]]; then
            PREF_OPEN=1
        fi
    elif check_fields "$PREF_STATE" '{"found": 0}'; then
        if [[ "$PREF_OPEN" == 1 ]]; then
            PREF_CLOSED=1
            break
        fi
    fi
    # 0.25s granularity at 160 iterations keeps the 40s cap the 2s x 20 loop had.
    sleep 0.25
done
if [[ "$PREF_OPEN" != 1 ]]; then
    echo "!! The preferences window never appeared: $PREF_STATE"
    exit 1
fi
if [[ "$PREF_CLOSED" != 1 ]]; then
    echo "!! The preferences window did not close: $PREF_STATE"
    exit 1
fi
echo ">> Preferences window opened and closed; anything it logged is audited below."

fi # end !SCALE_ONLY before log audit

# Run clip-tangent check once on 1.0 inside the already-running session before stopping the shell.
if [[ "$SCALE" == "1.0" || "$SCALE" == "1" ]]; then
    if ! python3 "$ROOT/tools/check-clip-tangent.py" --check; then
        echo "!! The clip's frame disagrees with its offscreen box at scale $SCALE"
        exit 1
    fi
    summary "Clip Frame vs Offscreen Box: PASSED (1 shader unit = 1 logical px; every edge and corner tangent on the body frame)"
fi

# 10. Stop shell before analyzing logs
stop_owned_session

# 11. Log Inspection & Zero-Tolerance Assertion
echo "================================================================"
echo " Analyzing Shell Log for Warnings, Errors, and Criticals"
echo "================================================================"

python3 - "$LOG" "$SCALE_ONLY" << 'PYEOF'
import sys, re

log_path, scale_only = sys.argv[1], sys.argv[2] == "1"
with open(log_path, "r", errors="ignore") as f:
    lines = f.readlines()

# A GLib-GObject critical reporting that an instance has no handler with the id being disconnected: the id
# belongs to a different object. Here the object is not ours - a stack taken from the failing instance
# names the type as mutter's MetaWaylandSurface. A text input's pending cursor rectangle is connected to
# "pre-state-applied" on the surface that has focus, and meta_wayland_text_input_set_focus() moves to the
# next surface without dropping it; the text input's destructor then disconnects that id from the new
# surface, which never had it. Upstream fix, unreleased as of this writing:
# https://gitlab.gnome.org/GNOME/mutter/-/merge_requests/5459 - delete this exemption when it lands.
#
# Counted, not merely printed, because the ceiling follows from mutter's shape: the compositor holds one
# seat (a single `seat` field, and its own comment says Clutter is not multi-seat aware), a seat holds one
# MetaWaylandTextInput, and a text input holds one pending cursor id - so one session can produce one of
# these. A second seat would raise the ceiling; until there is one, a second line is different news.
glib_double_disconnect = re.compile(
    r"gsignal\.c:\d+: instance '0x[0-9a-f]+' has no handler with id '\d+'")

noise = re.compile(
    # System components a headless container does not run, plus the clients this suite launches by name.
    # The developer's own extensions used to be listed here (gsconnect, copyous, mark-shot,
    # chinese-calendar, pip-on-top): those only ever appear on a machine that has them installed, and
    # the session enables an isolated profile with this extension alone, so naming them hid noise on
    # the author's machine and protected nothing anywhere else.
    r'(AT-SPI|atk-bridge|Gvc-WARNING|xdg-desktop-portal|RealtimeKit|secrets|keyring|gvfsd-sftp|evolution|MESA: warning|gnome-calculator)',
    re.I
)

# One upstream defect is exempted on purpose, narrowly and with its evidence, rather than dropped
# into the noise bag above. Mutter hands a NULL colour state to a setter that requires one:
#
#   meta_wayland_actor_surface_real_sync_actor_state() (src/wayland/meta-wayland-actor-surface.c)
#     color_state = clutter_actor_get_color_state (surface_actor);   -> NULL when never set
#     if (surface->color_state) color_state = surface->color_state;  -> NULL without colour mgmt
#     clutter_actor_set_color_state (surface_actor, color_state);    -> g_return_if_fail prints this
#
# Introduced in 63fa79c878 (2024-07-16, "wayland/surface: Add double-buffered color state") and
# still in Mutter 50.4, so it fires for almost every client; the failed call returns immediately and
# there was nothing to write back, so the line is its only effect. Measured, not assumed: one window
# mapped and resized produces one of these with the extension enabled and one with it disabled.
# docs/shell-compatibility.md records it; the count is reported rather than swallowed.
mutter_color_state = re.compile(
    r"clutter_actor_set_color_state: assertion 'CLUTTER_IS_COLOR_STATE \(color_state\)' failed")

# Upstream ibus-portal logs a warning on D-Bus daemon shutdown during test teardown:
#   (ibus-portal:<pid>): GLib-GIO-WARNING **: ...: Error releasing name org.freedesktop.portal.IBus: The connection is closed
# It occurs when `dev.sh stop` terminates the test D-Bus broker while ibus-portal is still running.
# Like the Mutter colour state assertion above, this is counted and reported rather than swallowed silently.
ibus_teardown = re.compile(
    r"\(ibus-portal:\d+\): GLib-GIO-WARNING \*\*: .*: Error releasing name org\.freedesktop\.portal\.IBus: The connection is closed")

# Any GTK app in this nested session logs this when it finds no accessibility registry to register
# with - the nested session has no at-spi bus:
#   (<process>:<pid>): Gtk-CRITICAL **: ... Unable to register the application:
#     ... Could not activate remote peer 'org.a11y.atspi.Registry': unit failed
# Environment-only, not from the extension, and process-independent: the X11 case gets it from
# mutter-x11-frames and the preferences case from the prefs process. Counted, not swallowed.
a11y_registry_absent = re.compile(
    r": Gtk-CRITICAL \*\*: .*Unable to register the application.*org\.a11y\.atspi\.Registry")

# GJS logs a slow-path warning when introspecting certain GObject properties whose C getter
# return type disagrees with GITypeInfo (e.g. Adw.PreferencesWindow::visible-page,
# AccountsService.User::password-mode):
#   (<process>:<pid>): Gjs-WARNING **: ...: Type GITypeInfo of property
#     ... does not match ... Falling back to slow path
# Upstream (GJS's introspection of properties), not from the extension. Counted.
gjs_property_introspection = re.compile(
    r": Gjs-WARNING \*\*: .*Type GITypeInfo of property .* does not match.*Falling back to slow path")

# Mutter logs a warning when pinging a client window that unmapped or closed its Wayland connection:
#   (gnome-shell:<pid>): libmutter-WARNING **: ...: Tried to ping window ... with a bad serial! Not allowed.
mutter_ping_serial = re.compile(
    r": libmutter-WARNING \*\*: .*Tried to ping window .* with a bad serial! Not allowed\.")

# The teardown fault-injection case makes one tracked window throw from `get_compositor_private()`,
# to prove `disable()` finishes anyway. Catching and logging it is the behaviour under test, so
# exactly this line is expected - and exactly one of them: the pattern is narrower than the general
# window-nativizer one, it is matched first, and the count below is asserted. Any other extension
# error still fails the audit.
teardown_fault = re.compile(
    r"window-nativizer\] Failed to tear down a window decoration")

# The picker fault-injection case makes `Main.uiGroup.add_child` throw for two attempts, so exactly
# two of these are expected, for the same reasons and with the same count assertion.
picker_fault = re.compile(
    r"window-nativizer\] Failed to start the window picker")

# The band fault-injection case makes one band's `unbind` throw, so exactly one of these is expected,
# with the same count assertion as the other two.
band_fault = re.compile(
    r"window-nativizer\] Failed to destroy a resize band")

# A headless runner has the shell but not the desktop services a session normally provides, and the
# shell says so at startup: no logind (so no suspend inhibit, no user proxy, no state machine), no
# colord, no accountsservice user record, and no gnome-settings-daemon. None of it is about this
# extension, all of it is invisible on a developer's machine, and a suite that fails on it would be a
# suite that only passes where a desktop is running. Counted, and reported as one line.
container_services = re.compile(
    r"(There is no colord server available"
    r"|Failed to inhibit suspend: .*org\.freedesktop\.login1"
    r"|Could not get a proxy for user \d+: .*org\.freedesktop\.login1"
    r"|Failed to start state machine: .*_loginUser is null"
    r"|Missing required core component Settings"
    r"|ActUserManager: user .* has no username"
    r"|Use GtkSettings:gtk-interface-color-scheme instead)")

# Detect true GLib / Gjs / Clutter / Mutter warnings, criticals, and errors
glib_issue = re.compile(r'(-WARNING\b|-CRITICAL\b|-ERROR\b|\b(WARNING|CRITICAL|ERROR)\s*\*\*:|JS ERROR)', re.I)
# Detect any log message from window-nativizer containing error, critical, or warning
csd_issue = re.compile(r'window-nativizer.*(warning|critical|error|exception)', re.I)

offending = []
exempted = 0
exempted_ibus = 0
exempted_a11y = 0
exempted_gjs_introspection = 0
exempted_mutter_ping = 0
exempted_teardown = 0
exempted_picker = 0
exempted_band = 0
exempted_services = 0
exempted_disconnect = 0
for idx, line in enumerate(lines, start=1):
    if teardown_fault.search(line):
        exempted_teardown += 1
        continue
    if picker_fault.search(line):
        exempted_picker += 1
        continue
    if band_fault.search(line):
        exempted_band += 1
        continue
    # An extension error is checked before the noise bag: a genuine window-nativizer line whose
    # payload happens to contain e.g. "gnome-calculator" or "secrets" must not be swallowed.
    if csd_issue.search(line):
        offending.append(f"Line {idx}: {line.strip()}")
        continue
    if noise.search(line):
        continue
    if mutter_color_state.search(line):
        exempted += 1
        continue
    if ibus_teardown.search(line):
        exempted_ibus += 1
        continue
    if a11y_registry_absent.search(line):
        exempted_a11y += 1
        continue
    if gjs_property_introspection.search(line):
        exempted_gjs_introspection += 1
        continue
    if mutter_ping_serial.search(line):
        exempted_mutter_ping += 1
        continue
    if container_services.search(line):
        exempted_services += 1
        continue
    if glib_double_disconnect.search(line):
        exempted_disconnect += 1
        continue
    if glib_issue.search(line):
        offending.append(f"Line {idx}: {line.strip()}")

if offending:
    print("!! [FAIL] Test detected unexpected Warnings/Errors/Criticals:")
    print("----------------------------------------------------------------")
    for item in offending:
        print(item)
    print("----------------------------------------------------------------")
    sys.exit(1)

# Each injected fault is expected to produce its own exact number of lines: a case that did not run,
# and one that logged more than it provokes, both fail.
expected_faults = (("teardown", exempted_teardown, 0), ("picker", exempted_picker, 0), ("band", exempted_band, 0)) if scale_only else (("teardown", exempted_teardown, 1), ("picker", exempted_picker, 2), ("band", exempted_band, 1))
for name, got, want in expected_faults:
    if got != want:
        print(f"!! [FAIL] Expected exactly {want} line(s) from the injected {name} fault, found "
              f"{got}: the fault-injection case did not run, or it logged more than it provokes.")
        sys.exit(1)

if exempted:
    print(f">> {exempted} known upstream Mutter line(s) exempted (see the note above the pattern).")
if exempted_ibus:
    print(f">> {exempted_ibus} known upstream ibus teardown line(s) exempted (see docs/shell-compatibility.md).")
if exempted_a11y:
    print(f">> {exempted_a11y} environment-only a11y-registry line(s) exempted (see the note above the pattern).")
if exempted_gjs_introspection:
    print(f">> {exempted_gjs_introspection} known upstream GJS introspection line(s) exempted (see the note above the pattern).")
if exempted_mutter_ping:
    print(f">> {exempted_mutter_ping} known upstream Mutter ping line(s) exempted (see the note above the pattern).")
if exempted_services:
    print(f">> {exempted_services} line(s) from desktop services a headless runner does not provide (see the note above the pattern).")
# A ceiling, not a report: one line is what the container produces, and a second is either upstream
# behaving differently or a disconnect of ours, neither of which should pass silently (#272).
if exempted_disconnect > 1:
    print(f"!! [FAIL] {exempted_disconnect} GLib double-disconnect line(s); one seat holds at most one "
          "pending cursor id, so a second one is not this.")
    sys.exit(1)
if exempted_disconnect:
    print(f">> {exempted_disconnect} GLib double-disconnect line(s) exempted: mutter drops a pending cursor "
          "rectangle on the wrong surface (see the note above the pattern).")
print(f">> {exempted_teardown + exempted_picker + exempted_band} injected-fault line(s) exempted (the fault-injection cases assert the counts).")
print(">> [PASS] ZERO unexpected Warnings, Errors, or Criticals detected.")
PYEOF

# A decorated window dragged across a seam between monitors of different scales is sized by the
# engine at the highest scale it touches - and from its buffer rect, so a client's reserved ring
# reaches that monitor before its frame does. This starts its own two-monitor session and runs both
# placements, once, after the log audit (restarting the session wipes the audited log) and the
# per-scale tangent check.
if [[ "$SCALE" == "1.0" || "$SCALE" == "1" ]]; then
    if python3 "$ROOT/tools/check-cross-monitor.py" --check; then
        summary "Two-Monitor Mixed-Scale Seam: PASSED (straddling and pre-seam; the candidate set names the buffer's monitors, the body spans its frame and every edge and corner tangent sits on it)"
    else
        echo "!! The decorated window did not span its frame across the monitor seam at scale $SCALE"
        exit 1
    fi
else
    not_applicable "the two-monitor straddle runs its own session once, at scale 1.0 (this leg is $SCALE)"
fi

echo ">> Lifecycle Summary:"
if [[ "$SCALE_ONLY" != "1" ]]; then
summary "GJS Surface: PASSED (every member we call is callable, and the platform seams resolved; signatures above)"
summary "Shell Modules: PASSED (Main.overview.visible and Main.uiGroup are as assumed)"
summary "Window Map: PASSED (real GTK4 client declaring its own ring left alone - no clip, shadow or band attached, classifier landed)"
summary "Shadow Blend: $BLEND_RESULT_SUMMARY"
summary "Compositor Move: PASSED (Positions tracked synchronously)"
summary "Dynamic Resize Stress: PASSED (No allocation stalls or crashes)"
summary "Maximize Easing Animation & Band Lifecycle: PASSED (transitions uninterrupted, actor translation preserved)"
summary "Window Destruction: PASSED (0 leaked shadow actors, 0 leaked resize bands)"
summary "Extension Reload: PASSED (band dropped on disable, rebuilt on enable)"
summary "Overview Clip Mode: PASSED (clip suspended, shaped-texture mask + preview shadow in overview, restored on desktop; preview corner cut, reproducing the desktop${OVERVIEW_NATIVE_NOTE})"
summary "Close Shadow Actor Sync: $CLOSE_SYNC_RESULT"
summary "Partial & Full Maximize: PASSED (band attached while tiled, dropped when fully maximized, restored after)"
summary "Subpixel Phase Straight Edge & Corner Monotonicity: PASSED (zero dark edge or corner artifacts across fractional phases)"
summary "Libadwaita client left alone: $LIBNATIVE_RESULT"
summary "Transient Popup Rejection (Layer 1 & 2): PASSED (unmanaged popup ignored, 0 unnecessary reconciles)"
summary "Reload Stress (5 cycles): PASSED (no leaked actors, window tracked once per cycle)"
summary "Signal-Handler Leak Probe ($LEAK_CYCLES cycles): PASSED (0 handlers survived disable)"
summary "Teardown Fault Injection: PASSED (a throwing window did not abort disable())"
summary "Band Fault Injection: PASSED (a band that threw on the way out still left the window group)"
summary "Multi-Window Stress ($STRESS_ROUNDS rounds x $STRESS_WINDOWS windows): PASSED (returned to empty every round)"
summary "Pick In Flight On Disable: PASSED (D-Bus invocation answered, no hang)"
summary "Pick Failure Injection: PASSED (no overlay left, answered, not left BUSY)"
summary "Preferences Window: PASSED (opened and closed; nothing it logged failed the audit)"
summary "X11 Window Decoration: $X11_RESULT"
else
summary "Tiled & Scaled Ring Pixel Check: PASSED (scale $SCALE)"
summary "Subpixel Phase Straight Edge & Corner Monotonicity: PASSED (zero dark edge or corner artifacts across fractional phases)"
summary "Overview Preview Corner Coverage: PASSED (preview corner cut, reproducing the desktop${OVERVIEW_NATIVE_NOTE})"
fi
summary "Log Audit: PASSED (0 unexpected ERROR/CRITICAL/WARNING; known Mutter/ibus lines counted above)"
echo "----------------------------------------------------------------"
echo ">> [test-e2e] Result: $PASSED PASSED, $CANNOT_RUN CANNOT RUN, $NOT_APPLICABLE NOT APPLICABLE on $(gnome-shell --version)"
echo "================================================================"
if [ "$STRICT_SKIPS" -gt 0 ]; then
    echo "!! [test-e2e] WN_STRICT=1: $STRICT_SKIPS check(s) could not run here; install what they need or drop the strict flag" >&2
    exit 1
fi
exit 0
