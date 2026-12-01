#!/usr/bin/env bash
# Nested session startup script (invoked by dev.sh; separate file to avoid shell quoting issues)
set -u

# This script is the session; when dev.sh starts us it already holds the lock and exports the
# marker, so we skip it (a nested start must not deadlock). A direct start queues instead.
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -z "${WN_SESSION_LOCK_HELD:-}" ]; then
    exec "$SCRIPT_DIR/with-session-lock.sh" "$SCRIPT_DIR/dev-shell.sh" "$@"
fi

# UUID passed from caller (dev.sh) via environment variable
UUID="${WINDOW_NATIVIZER_UUID:-window-nativizer@everyx.github.io}"
WL_DISPLAY="wayland-window-nativizer"
STATE_DIR="${WN_STATE_DIR:-/tmp/window-nativizer-dev}"
PIDFILE="$STATE_DIR/shell.pid"

# The extension's compiled schema is not in the system schema directories. GSETTINGS_SCHEMA_DIR is
# additive, so naming it keeps the system schemas visible too. This is what an Eval snippet's
# `Gio.Settings.new('org.gnome.shell.extensions.window-nativizer')` needs: Eval runs inside the
# shell process, and without the schema the lookup fails there instead of reading the settings.
export GSETTINGS_SCHEMA_DIR="$HOME/.local/share/gnome-shell/extensions/$UUID/schemas"

# Note: this script runs inside dbus-run-session bash (see dev.sh)
export G_MESSAGES_DEBUG='GNOME Shell'
export WINDOW_NATIVIZER_UUID="$UUID"
export XDG_CONFIG_HOME="$STATE_DIR/config"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-$STATE_DIR/runtime}"
mkdir -p "$XDG_CONFIG_HOME" "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"
case ":${XDG_DATA_DIRS:-}:" in
    *":$SCRIPT_DIR/e2e-data:"*) ;;
    *) export XDG_DATA_DIRS="$SCRIPT_DIR/e2e-data:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}" ;;
esac

# Pre-populate isolated dconf so only our extension is enabled (isolating from host extensions)
if ! gsettings set org.gnome.shell enabled-extensions "['$UUID']"; then
    echo "!! Failed to pre-populate isolated enabled-extensions in test sandbox!" >&2
    exit 1
fi

# The dash dereferences its first icon without checking it (`js/ui/dash.js`), and a running app with
# no desktop entry has none - the suite runs several. One favourite that always exists and always
# has an icon makes the first item a stable one, whatever this image or the host ships as favourites.
if ! gsettings set org.gnome.shell favorite-apps "['dev.windownativizer.native.desktop']"; then
    echo "!! Failed to pre-populate isolated favorite-apps in test sandbox!" >&2
    exit 1
fi

SCALE="${WINDOW_NATIVIZER_SCALE:-1.0}"
# Fractional scaling is asserted, not requested: the scale read back below is what every leg measures
# against, so a compositor that only scaled behind an experimental flag fails here instead of
# quietly running at 1.0.

# Virtual monitors are only creatable at shell start, so a test that needs a second one asks for
# it here. The id (`Meta-0`, `Meta-1`) follows the order, and each monitor exposes one mode.
VIRTUAL_MONITORS=(--virtual-monitor 1920x1080)
if [[ -n "${WINDOW_NATIVIZER_SECOND_MONITOR:-}" ]]; then
    VIRTUAL_MONITORS+=(--virtual-monitor "$WINDOW_NATIVIZER_SECOND_MONITOR")
fi

# Xwayland is the mainline default; a Wayland-only check can ask for none, which also sidesteps
# a mutter startup crash in the Xwayland path on some headless rigs.
X11_ARGS=()
if [[ -n "${WINDOW_NATIVIZER_NO_X11:-}" ]]; then
    X11_ARGS+=(--no-x11)
fi

gnome-shell --headless --wayland --wayland-display="$WL_DISPLAY" \
    "${VIRTUAL_MONITORS[@]}" "${X11_ARGS[@]}" --unsafe-mode 9>&- &
echo $! > "$PIDFILE"

# Workaround for headless mode: without GDM activation flow, window_group remains hidden,
# window actors are never mapped (visual testing distorts). Force show window_group and
# dismiss initial overview via Eval, polling until overview is genuinely hidden.
is_settled() {
    python3 - "$1" << 'PYEOF'
import json, re, sys
# GVariant prints the reply string with its quotes backslash-escaped (twice, through the
# Eval wrapper); strip backslashes before reading the JSON object.
match = re.search(r'\{.*\}', sys.argv[1].replace('\\', ''), re.S)
if match:
    try:
        if json.loads(match.group(0)).get("settled") is True:
            sys.exit(0)
    except Exception:
        pass
sys.exit(1)
PYEOF
}

SETTLED=0
for i in $(seq 1 40); do
    BUS_ADDR="$(tr '\0' '\n' < /proc/$!/environ 2>/dev/null | grep '^DBUS_SESSION_BUS_ADDRESS=' | cut -d= -f2-)"
    if [[ -n "$BUS_ADDR" ]]; then
        eval_reply="$(gdbus call --address "$BUS_ADDR" --dest org.gnome.Shell \
            --object-path /org/gnome/Shell \
            --method org.gnome.Shell.Eval \
            '(async () => {
                const Main = await import("resource:///org/gnome/shell/ui/main.js");
                const GLib = imports.gi.GLib;
                if (Main.layoutManager?._startingUp)
                    return JSON.stringify({settled: false});
                global.window_group.show();
                if (Main.overview.visible) Main.overview.hide();
                for (let j = 0; j < 30; j++) {
                    if (!Main.overview.visible) return JSON.stringify({settled: true});
                    await new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => { r(); return GLib.SOURCE_REMOVE; }));
                }
                return JSON.stringify({settled: !Main.overview.visible});
            })()' 2>/dev/null || true)"
        if is_settled "$eval_reply"; then
            echo "window_group.show() & overview.hide() OK (attempt $i)"
            SETTLED=1
            break
        fi
    fi
    sleep 0.25
done
if [[ "$SETTLED" -ne 1 ]]; then
    echo "!! Failed to initialize window_group and dismiss overview after 40 attempts!"
    exit 1
fi

# Enable extension and verify active status (via nested session's own D-Bus)
# The state's spelling is the line's own (45 says ENABLED, 50 says ACTIVE); accept the shell's
# answer instead of matching one word for it.
ENABLED=0
for _ in $(seq 1 20); do
    gnome-extensions enable "$UUID" >/dev/null 2>&1 || true
    if gnome-extensions info "$UUID" 2>/dev/null | grep -qE "State: (ACTIVE|ENABLED)"; then
        ENABLED=1
        break
    fi
    sleep 0.2
done
if [[ "$ENABLED" -ne 1 ]]; then
    echo "!! Extension failed to activate after 20 attempts!"
    exit 1
fi
gnome-extensions info "$UUID" || true

if [[ "$SCALE" != "1.0" && "$SCALE" != "1" ]]; then
    BUS_ADDR="$(tr '\0' '\n' < /proc/$!/environ 2>/dev/null | grep '^DBUS_SESSION_BUS_ADDRESS=' | cut -d= -f2-)"
    if [[ -z "$BUS_ADDR" ]]; then
        echo "!! No session bus to set scale $SCALE; refusing to publish readiness." >&2
        exit 1
    fi
    python3 - "$BUS_ADDR" "$SCALE" << 'PYEOF'
import json, re, sys, subprocess, time
bus_addr, scale_str = sys.argv[1], sys.argv[2]
scale = float(scale_str)
if abs(scale - 1.33) < 0.01:
    scale = 4.0 / 3.0
cmd_state = ["gdbus", "call", "--address", bus_addr, "--dest", "org.gnome.Mutter.DisplayConfig",
             "--object-path", "/org/gnome/Mutter/DisplayConfig",
             "--method", "org.gnome.Mutter.DisplayConfig.GetCurrentState"]
res = subprocess.check_output(cmd_state).decode()
serial = res.split("(", 1)[1].split(",", 1)[0].replace("uint32", "").strip()
cmd_apply = [
    "gdbus", "call", "--address", bus_addr, "--dest", "org.gnome.Mutter.DisplayConfig",
    "--object-path", "/org/gnome/Mutter/DisplayConfig",
    "--method", "org.gnome.Mutter.DisplayConfig.ApplyMonitorsConfig",
    str(serial), "1", f'[(0, 0, {scale}, uint32 0, true, [("Meta-0", "1920x1080@60.000", @a{{sv}} {{}})])]', "@a{sv} {}"
]
subprocess.check_call(cmd_apply)

# The scale is the thing every later leg measures against, so readiness waits for it rather than for a
# constant: `ApplyMonitorsConfig` returns when the request is accepted, not when the monitors have been
# rearranged, and this marker is what `dev.sh` hands the session over on.
cmd_eval = ["gdbus", "call", "--address", bus_addr, "--dest", "org.gnome.Shell",
            "--object-path", "/org/gnome/Shell", "--method", "org.gnome.Shell.Eval",
            'JSON.stringify({scale: global.display.get_monitor_scale(0)})']
for _ in range(200):
    try:
        reply = subprocess.check_output(cmd_eval, stderr=subprocess.DEVNULL).decode()
    except subprocess.CalledProcessError:
        time.sleep(0.05)
        continue
    # Shell.Eval returns the completion value JSON-encoded, so the reply carries escaped quotes; read
    # the object it encodes rather than the first number anywhere in the line, which an error message
    # would also provide.
    match = re.search(r"\{.*\}", reply.replace("\\", ""), re.S)
    try:
        reported = json.loads(match.group(0))["scale"] if match else None
    except (ValueError, KeyError, TypeError):
        reported = None
    if reported is not None and abs(float(reported) - scale) < 0.01:
        break
    time.sleep(0.05)
else:
    sys.exit("Monitors did not reach scale %s" % scale)
PYEOF
    if [[ $? -ne 0 ]]; then
        echo "!! The session did not reach scale $SCALE; refusing to publish readiness." >&2
        exit 1
    fi
fi

touch "$STATE_DIR/ready"

# The session is the shared resource; the lock only serializes starting it. A direct start (this
# script run without dev.sh) holds the lock itself, so drop the copy this shell inherited now that
# the session is up, or every later `dev.sh app` would queue behind a session that drives nothing.
if { true >&9; } 2>/dev/null; then
    exec 9>&-
fi

wait
