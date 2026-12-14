#!/usr/bin/env python3
"""
check-decoration.py - Guards this extension's decoration fidelity against libadwaita's own, on one frame.

The claim is "a window we decorate is decorated the way libadwaita decorates one", so the reference is
a live libadwaita window - and it is measured in the *same screenshot* as the windows under test, with
all of them in the same focus state, on the same uniform backdrop. Nothing about the machine (colour
management, scale, backdrop colour, animation phase) has to be assumed stable, because none of it
differs between the two sides of the comparison, and no profile is stored for later: a stored copy of
our own earlier output can only ever say that we changed, and a stored copy of upstream's still has to
be trusted as a description of this machine.

Three windows are measured at once, because "we decorate it" is two different jobs with two different
paths through the code:

    native     an Adw.ApplicationWindow, decorated by libadwaita   - the reference
    declared   a GTK3 client whose own CSD declares a shadow margin ring, and the extension
               clears that ring and takes the shadow over. The subject stays GTK3, whose square
               opaque body fills its frame, so the takeover comparison does not rest on how a
               GTK4 theme paints its corners; a GTK4 ring window is now decided by the measured
               edge alpha, not by its toolkit
    bare       a GTK4 client with no decoration at all, so the extension draws corners and a shadow
               around a body that reserved nothing

Each window is read on its four straight edges and on three rays off each of its four corner arcs,
the arc centres at the libadwaita radius. The corners were added after a report that a flat window's
corner "looked soft, with a light band along the arc" - a defect this file could not have seen,
because a profile read from the middle of an edge never crosses a corner. The gate on them is
`light_band()`, a check of the profile's own shape rather than a comparison against the reference's
corner, because a 45-degree ray lands on a different sub-pixel phase at every corner of every
window and two symmetric corners of one window can differ by tens of gray levels on the phase alone.

Every subject paints one body colour, `#fafafa` (`SUBJECT_BODY`). It was tried with a saturated one,
so the G channel would separate body from cast unambiguously, and that breaks the rest of the file:
`shape()` cancels the edge row against the body, and the 0.07-alpha white outline this extension
draws there is invisible on a light body but reads 18 levels of green on a red one, which turns
every straight-edge comparison into a 18-level failure that has nothing to do with corners.

The backdrop is a maximized white window, and it also holds the focus: libadwaita has a focused shadow
and a backdrop one, and two windows cannot both be focused, so the only state three windows can share
is unfocused. The focused half of the claim needs a second run and is not what this measures.

Usage:
  python3 tools/check-decoration.py            # Measure and print all three profiles
  python3 tools/check-decoration.py --check    # Exit 1 unless both windows we decorate (the GTK3
                                                   # takeover subject and the bare one) match the reference
                                                   # within the tolerance below
  python3 tools/check-decoration.py --keep     # Leave the windows up afterwards, to look at
"""

import sys
import json
import os
import re
import time
import subprocess
import argparse

# The nested session is one shared resource; queue behind anyone already driving it instead of
# letting two runs corrupt each other's session. The helper re-execs this script with
# WN_SESSION_LOCK_HELD exported, so the guard is skipped on the way back in.
if not os.environ.get("WN_SESSION_LOCK_HELD"):
    _HELPER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "with-session-lock.sh")
    os.execv(_HELPER, [_HELPER, os.path.abspath(__file__), *sys.argv[1:]])

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import shell_eval
from shell_eval import wait_for
from session_env import KEEP_ENV, STATE_DIR, ensure_session, session, session_env
from shot_profile import (
    CORNERS,
    CORNER_RAYS,
    parse_reply,
    load_rgb,
    profile_from,
    body_from,
    corner_from,
    body_delta,
    shape,
    worst_delta,
    corner_keys,
    light_band,
)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOT_PATH = os.path.join(STATE_DIR, "shot_benchmark.png")

# The standard is what this measurement supports, in gray levels, and not a number carried over from
# the tool it replaced - that one compared against a stored profile and needed a tolerance wide enough
# to absorb two measurements' worth of rounding, which is not what this compares.
#
# Measured here: on one frame the two decorations are identical, both on the bare path and on the
# taken-over one, so the same-frame standard is zero.
#
# The focused reading is one level wide, and it is one level for a reason rather than by observation:
# libadwaita paints the shadow into the window's own buffer, while this extension bakes it into a
# texture first and slices that, so the same curve - the bake runs the GLSL generated from GTK4's own
# gskgpuboxshadow.glsl - passes through one more 8-bit quantisation. It shows on the focused set,
# whose three layers accumulate to about 0.30 near the edge, and not on the backdrop set, whose
# largest layer is transparent; and it is not a fade that had not settled, because that would lighten
# the whole curve instead of moving one step up and two steps down, and because reading the same
# window focused twice gives the same profile (see the focused witness).
SAME_FRAME_TOLERANCE = 0
ALTERNATING_FRAME_TOLERANCE = 1
# The witness is a control, not a claim: the same window in the same state, read from two frames. Any
# difference at all means the two frames are not describing the same machine, and every alternating
# comparison built on them is void.
WITNESS_TOLERANCE = 0

# Where the three subjects sit, in logical px. 400 wide and 80 apart, so that neither the shadows
# (which reach ~28px) nor the windows themselves touch a neighbour's.
SUBJECT_WIDTH = 400
SUBJECT_HEIGHT = 300
SUBJECT_Y = 320
SUBJECT_X = {"native": 80, "declared": 560, "bare": 1040}

# A body is one colour next to the edge; the cast must not be painting a gradient there.
BODY_FLAT_TOLERANCE = 0

# One body colour for every subject, from Adwaita's `window_bg_color` rather than from the theme: a
# GTK4 window resolves `theme_bg_color` (#f6f5f4, 246) where an Adwaita one resolves `window_bg_color`
# (#fafafa, 250). Nothing the comparison reads is body any more (`shape()` keeps only the cast), but the
# corner rays are anchored on the body's own colour and the flat gate reads the rows inside the edge, so
# both want one known body rather than whichever the image's theme happens to have.
SUBJECT_BODY = "#fafafa"



def eval_js(code, env):
    # Shared bus access (tools/shell_eval.py); the shim keeps this file's call
    # sites untouched while the implementation lives in one place.
    return shell_eval.eval_js(code, env["DBUS_SESSION_BUS_ADDRESS"])


def hide_overview(env):
    cmd = ["gdbus", "call", "--session", "--dest", "org.gnome.Shell",
           "--object-path", "/org/gnome/Shell", "--method", "org.freedesktop.DBus.Properties.Set",
           "org.gnome.Shell", "OverviewActive", "<false>"]
    subprocess.call(cmd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def shoot(target_path, env):
    if os.path.exists(target_path):
        os.remove(target_path)
    hide_overview(env)
    time.sleep(0.4)
    js = f"""
    const Shell = imports.gi.Shell;
    const Gio = imports.gi.Gio;
    const s = new Shell.Screenshot();
    const file = Gio.File.new_for_path("{target_path}");
    const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
    s.screenshot(false, stream).then(() => {{ stream.close(null); }});
    "shot";
    """
    eval_js(js, env)
    # Same bound as the loop this replaces (25 x 0.2s): proceed either way, like before.
    wait_for(lambda: os.path.exists(target_path) and os.path.getsize(target_path) > 1000,
             timeout=5.0, interval=0.2)
    time.sleep(0.4)


def launch(env, name, extra_env, size=(SUBJECT_WIDTH, SUBJECT_HEIGHT)):
    """One window, with its own application id so several can run at once."""
    command = [os.path.join(ROOT, "tools", "dev.sh"), "app", "env",
               f"WINDOW_NATIVIZER_APP_ID=dev.windownativizer.{name}",
               f"WINDOW_NATIVIZER_SIZE={size[0]}x{size[1]}"]
    command += extra_env + ["gjs", os.path.join(ROOT, "tools", "probe-window.js")]
    subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def launch_declared(env):
    """The takeover subject: a GTK3 ring client with an opaque body filling its frame, so the
    extension clears its ring and takes the shadow over measured against libadwaita's."""
    command = [os.path.join(ROOT, "tools", "dev.sh"), "app", "env",
               "WN_PROBE_APP_ID=dev.windownativizer.declared",
               f"WN_PROBE_SIZE={SUBJECT_WIDTH}x{SUBJECT_HEIGHT}",
               f"WN_PROBE_BODY={SUBJECT_BODY}",
               "python3", os.path.join(ROOT, "tools", "gtk3-probe.py")]
    subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def kill_subjects():
    for pattern in ("probe-window.js", "gtk3-probe[.]py"):
        subprocess.call(["pkill", "-9", "-f", pattern], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


FOCUS_HOLDER = {"x": 20, "y": 20, "width": 120, "height": 80}


def wait_for_launch(env, timeout=8.0):
    """The five clients have to be mapped, and the backdrop maximized, before anything is placed.

    Polled rather than slept: a mapped actor is not a painted window, but the backdrop's own maximize is
    the last thing the layout waits for, and it is the observable the profile depends on - the subjects
    are measured against that backdrop, so placing them before it covers the screen measures the next
    frame, not this one.
    """
    js = """
    (() => {
        const ids = ["dev.windownativizer.backdrop", "dev.windownativizer.focus",
            "dev.windownativizer.native", "dev.windownativizer.declared", "dev.windownativizer.bare"];
        const windows = global.get_window_actors().map(a => a.meta_window);
        // An actor with no frame is a client that has not laid itself out yet, and placing it writes a
        // 0x0 rect that the profile then anchors on - which is one of the ways this check drifted.
        const placed = w => (w?.get_frame_rect?.().width ?? 0) > 0;
        const mapped = ids.filter(id => windows.some(w => w?.get_gtk_application_id?.() === id && placed(w))).length;
        const backdrop = windows.find(w => w?.get_gtk_application_id?.() === "dev.windownativizer.backdrop");
        return JSON.stringify({mapped, maximized: Boolean(backdrop?.is_maximized?.())});
    })()
    """
    seen = {}

    def ready():
        match = re.search(r"mapped[\\\"':]+\s*(\d+)", eval_js(js, env))
        seen["mapped"] = int(match.group(1)) if match else None
        seen["maximized"] = '"maximized":true' in eval_js(js, env).replace("\\", "")
        return seen["mapped"] == 5 and seen["maximized"]

    if not wait_for(ready, timeout=timeout, interval=0.05):
        raise RuntimeError(f"expected five clients and a maximized backdrop, the shell reports {seen}")


def wait_for_still_frames(env, timeout=5.0):
    """The subjects' frames have to stop changing before a frame is captured.

    The profiles are anchored to the rects `place_subjects` reports, and the failure this replaces was a
    window that moved between two captures - "the same window reads 28 gray levels apart between two
    frames, so the machine moved". Two consecutive identical reads are that claim, and they do not need
    to know what the geometry should be.
    """
    js = """
    (() => {
        const ids = ["dev.windownativizer.native", "dev.windownativizer.declared",
            "dev.windownativizer.bare"];
        const out = {};
        for (const id of ids) {
            const w = global.get_window_actors().map(a => a.meta_window)
                .find(x => x?.get_gtk_application_id?.() === id);
            const f = w?.get_frame_rect?.();
            out[id] = f ? [f.x, f.y, f.width, f.height] : null;
        }
        return JSON.stringify(out);
    })()
    """
    seen = {"previous": None, "stable": 0}

    def still():
        match = re.search(r"\{.*\}", eval_js(js, env).replace("\\", ""), re.S)
        frames = json.loads(match.group(0)) if match else {}
        if frames and all(frames.values()):
            seen["stable"] = seen["stable"] + 1 if frames == seen["previous"] else 1
            seen["previous"] = frames
        return seen["stable"] >= 2

    if not wait_for(still, timeout=timeout, interval=0.1):
        raise RuntimeError(f"the subjects kept moving: {seen.get('previous')}")


def place_subjects(env):
    """Puts the subjects where the layout says, leaves the focus on the holder, and reports where each
    subject's frame rect ended up - that rectangle is what the profiles are anchored to.

    The backdrop cannot hold the focus: activating a window raises it, and a raised backdrop is in
    front of the windows whose shadows it is supposed to be behind. A small window in a corner takes
    the focus instead - above the backdrop, and too far from the subjects to be in any profile.
    """
    entries = [{"name": name, "x": SUBJECT_X[name], "y": SUBJECT_Y,
                "width": SUBJECT_WIDTH, "height": SUBJECT_HEIGHT}
               for name in SUBJECT_X]
    entries.append({**FOCUS_HOLDER, "name": "focus"})
    placement = ", ".join(
        '{{id: "dev.windownativizer.{name}", x: {x}, y: {y}, w: {width}, h: {height}}}'.format(**e)
        for e in entries
    )
    js = f"""
    (() => {{
        const layout = [{placement}];
        const windows = global.get_window_actors().map(a => a.meta_window).filter(Boolean);
        const byId = id => windows.find(x => (x.get_gtk_application_id?.() ?? "") === id);
        for (const entry of layout) {{
            const w = byId(entry.id);
            if (w)
                w.move_resize_frame(false, entry.x, entry.y, entry.w, entry.h);
        }}
        const holder = byId("dev.windownativizer.focus");
        if (holder)
            holder.activate(global.get_current_time());
        const rects = {{}};
        for (const name of ["native", "declared", "bare"]) {{
            const w = byId("dev.windownativizer." + name);
            if (w) {{
                const f = w.get_frame_rect();
                const inset = name === "bare" ? 1 : 0;
                rects[name] = {{ x: f.x + inset, y: f.y + inset,
                                 width: f.width - inset * 2, height: f.height - inset * 2,
                                 scale: global.display.get_monitor_scale(w.get_monitor()) }};
            }}
        }}
        return JSON.stringify(rects);
    }})()
    """
    return eval_js(js, env)


def wait_for_decoration(env):
    """Our two subjects have to be decorated before the frame means anything.

    Counted by application id, not by a total: the focus holder is a small bare window too, and the
    extension decorates it as well.
    """
    js = """
    (() => {
        const ours = ["dev.windownativizer.declared", "dev.windownativizer.bare"];
        const ext = Main.extensionManager.lookup("window-nativizer@everyx.github.io");
        const manager = ext?.stateObj?._manager ?? null;
        const decorated = global.get_window_actors()
            .map(a => a.meta_window)
            .filter(w => w && ours.includes(w.get_gtk_application_id?.() ?? ""))
            .filter(w => manager?.stateView(w)?.hasShadow === true);
        // A shadow actor that exists is not a shadow that is drawn: it is added before its fade and
        // before the first bake, so a frame taken now reads a window whose edge has nothing behind it.
        const actors = global.get_window_actors().filter(a =>
            ours.includes(a.meta_window?.get_gtk_application_id?.() ?? ""));
        const fading = actors.flatMap(a => a.get_children())
            .flatMap(c => c.get_children ? [c, ...c.get_children()] : [c])
            .filter(c => typeof c.isSettled === "boolean" && !c.isSettled).length;
        return JSON.stringify({ decorated: decorated.length, fading });
    })()
    """
    seen = {"count": None, "fading": None, "stable": 0}

    def decorated_two():
        # The reply is a GVariant string with its own quotes escaped, so the numbers are read out of it
        # rather than matched against JSON text.
        reply = eval_js(js, env)
        count = re.search(r"decorated[\\\"':]+\s*(\d+)", reply)
        fading = re.search(r"fading[\\\"':]+\s*(\d+)", reply)
        seen["count"] = int(count.group(1)) if count else None
        seen["fading"] = int(fading.group(1)) if fading else None
        settled = seen["count"] == 2 and seen["fading"] == 0
        seen["stable"] = seen["stable"] + 1 if settled else 0
        return seen["stable"] >= 2

    if not wait_for(decorated_two, timeout=10.0, interval=0.25):
        raise RuntimeError(f"expected both subjects decorated and at rest, the shell reports "
                           f"{seen.get('count')} of 2 decorated, {seen.get('fading')} fading")


SIDES = ("top", "bottom", "left", "right")

# The corners, which SIDES has never covered. Every profile above is read from the *middle* of an
# edge, which is exactly where a straight edge and its neighbours are indistinguishable - so the
# whole arc, and the tangent points where an arc meets a straight edge, were unmeasured. A report
# of "the corner looks soft, there is a light band along the arc" is therefore the class of defect
# this file was structurally unable to see. The same shadow under a rounded rect really is weaker
# along the arc than along the flat of an edge (a Gaussian sees less material behind a convex
# curve), which is why the corner cannot simply be held to the straight-edge profile either: both
# libadwaita and this extension run the same kernel and produce the same falloff, and comparing a
# corner against a straight edge would report that shared geometry as a fault.
#
# So the corners are measured the way everything else here is - against libadwaita's own corner, in
# the same screenshot - rather than against our own straight edge. Rays leave each arc centre, with
# CORNER_RAYS[0] (the apex) being the worst case and the other two straddling the tangent points.
# CORNER_RADIUS is ADWAITA_STYLE.window.radius in logical px (src/lib/adwaitaStyle.generated.js);
# it is stated here rather than imported because that file is generated for GJS and is not a Python
# module. All three subjects draw the same radius, so a drift in it moves both sides of every
# comparison together and cannot masquerade as a difference. The constants live in
# tools/shot_profile.py; CORNER_HEADLINE stays here because it is this report's label.
# Screen coordinates, y downward, so the angle is measured the way atan2(dy, dx) would give it.
# Each apex points *away* from the window's interior: the top-left arc is entered on its upper-left
# diagonal, not its lower-right. Getting this backwards is not a subtle error - every ray runs
# inward from the arc centre and reads flat body for its whole length, so the profile degenerates
# to a constant and the gate passes without ever having looked at a corner.
# The one ray printed in the report: the apex of the top-left arc, which is the worst case and the
# place a "light band along the corner" would be widest.
CORNER_HEADLINE = "tl@+0.0"
# The frames, and which subject each one focuses: one frame cannot hold two focused windows, so the
# focused half of the claim is measured by alternating which window has the focus. `D` repeats `B`, so
# the same window can be read focused twice and the difference between them is what says whether a
# focused reading is a fact about the decoration or about the frame it was taken in.
FRAMES = (("A", "native"), ("B", "declared"), ("C", "bare"), ("D", "declared"))
FOCUS_ORDER = ("native", "declared", "bare")


def focus_subject(env, name):
    """Focus one subject, and report every subject's frame rect in that moment.

    Every subject has to be above the backdrop before the frame is taken. The backdrop's own
    maximize raises it, and that raise can land after the subjects mapped - the frame then holds the
    backdrop where a subject should be, and a bare reading of pure backdrop came out 29 gray levels
    from the reference with nothing in the decoration to explain it. A subject found below the
    backdrop is raised here, and the frame waits for the next pass.
    """
    js = f"""
    (() => {{
        const windows = global.get_window_actors().map(a => a.meta_window).filter(Boolean);
        const byId = id => windows.find(x => (x.get_gtk_application_id?.() ?? "") === id);
        const target = byId("dev.windownativizer.{name}");
        if (target)
            target.activate(global.get_current_time());
        const siblings = global.window_group.get_children();
        const backdrop = byId("dev.windownativizer.backdrop");
        const backdropActor = backdrop ? backdrop.get_compositor_private() : null;
        const backdropIndex = backdropActor ? siblings.indexOf(backdropActor) : -1;
        // No usable backdrop is a wait, not a pass: every comparison below is anchored on it, and a
        // missing one would let the stacking test answer "above" with nothing to be above.
        if (!backdropActor || !backdropActor.mapped || backdropIndex < 0)
            return JSON.stringify({{wait: true, below: ["backdrop"]}});
        const below = ["native", "declared", "bare"].filter(n => {{
            const w = byId("dev.windownativizer." + n);
            const actor = w ? w.get_compositor_private() : null;
            return !actor || !actor.mapped || siblings.indexOf(actor) < backdropIndex;
        }});
        if (below.length) {{
            for (const n of below) {{
                const w = byId("dev.windownativizer." + n);
                if (w) w.raise();
            }}
            return JSON.stringify({{wait: true, below}});
        }}
        const rects = {{}};
        for (const n of ["native", "declared", "bare"]) {{
            const w = byId("dev.windownativizer." + n);
            const f = w.get_frame_rect();
            const inset = n === "bare" ? 1 : 0;
            rects[n] = {{ x: f.x + inset, y: f.y + inset,
                          width: f.width - inset * 2, height: f.height - inset * 2,
                          scale: global.display.get_monitor_scale(w.get_monitor()) }};
        }}
        return JSON.stringify(rects);
    }})()
    """
    deadline = time.monotonic() + 5.0
    while True:
        rects = parse_reply(eval_js(js, env))
        if "wait" not in rects:
            break
        if time.monotonic() > deadline:
            raise RuntimeError(f"a subject stayed out of the frame: {rects['below']}")
        time.sleep(0.2)
    if len(rects) != 3:
        raise RuntimeError(f"expected three subjects on screen, the shell reports {sorted(rects)}")
    return rects


def measure(env):
    kill_subjects()
    time.sleep(0.5)

    launch(env, "backdrop", ["WINDOW_NATIVIZER_BACKDROP=1"])
    launch(env, "focus", [], size=(FOCUS_HOLDER["width"], FOCUS_HOLDER["height"]))
    launch(env, "native", ["WINDOW_NATIVIZER_MODE=native", f"WINDOW_NATIVIZER_BODY={SUBJECT_BODY}"])
    launch_declared(env)
    launch(env, "bare", [f"WINDOW_NATIVIZER_BODY={SUBJECT_BODY}"])
    wait_for_launch(env)

    print(">> Placing the subjects:", place_subjects(env).strip())
    wait_for_still_frames(env)
    wait_for_decoration(env)

    # One frame per focus, because a frame cannot hold two focused windows. The backdrop transition is
    # libadwaita's 200ms, so each frame is taken well after the focus has settled.
    shots = {}
    for frame, focused in FRAMES:
        rects = focus_subject(env, focused)
        time.sleep(0.8)
        path = f"{SHOT_PATH}.{frame}"
        shoot(path, env)
        image = load_rgb(path)
        shots[frame] = {}
        for subject in FOCUS_ORDER:
            sides = {side: {"profile": profile_from(image, rects[subject], side),
                            "body": body_from(image, rects[subject], side)}
                     for side in SIDES}
            # The corner rays are told where the body begins by looking for its own colour. Taken from
            # the bottom side: a self-decorated subject's first rows inward from the *top* edge are its
            # own titlebar, whose colour follows the focus state, and the bottom's are the body.
            body_g = sides["bottom"]["body"][0]
            # Keyed by (corner, ray) rather than corner alone: the three rays of one corner are
            # three separate readings, and a dict keyed only by corner would keep the last.
            shots[frame][subject] = dict(sides, **{
                f"{corner}@{ray:+.1f}": corner_from(image, rects[subject], corner, ray, body_g=body_g)
                for corner in CORNERS
                for ray in CORNER_RAYS
            })
    return shots


# How far a corner profile may break the monotone shape of a shadow edge before it is called a
# light band. Two gray levels is one 8-bit quantisation step of the bake: this extension bakes the
# cast into a texture and libadwaita paints it straight into the window's buffer, so one extra step
# of rounding is the whole difference between the two, and it is the same reason
# ALTERNATING_FRAME_TOLERANCE is 1 on the straight edges. The reported defect was a visible pale
# ring, which measures in the tens, so nothing a person can see hides inside this.
BAND_TOLERANCE = 2


# state, subject, the frame it is read from, the reference, the frame the reference is read from, and
# the standard that comparison is held to.
COMPARISONS = (
    ("unfocused (same frame)", "bare", "B", "native", "B", SAME_FRAME_TOLERANCE),
    ("unfocused (same frame)", "declared", "C", "native", "C", SAME_FRAME_TOLERANCE),
    ("focused (alternating frames)", "declared", "B", "native", "A", ALTERNATING_FRAME_TOLERANCE),
    ("focused (alternating frames)", "bare", "C", "native", "A", ALTERNATING_FRAME_TOLERANCE),
)


def main():
    parser = argparse.ArgumentParser(description="Window Nativizer decoration fidelity")
    parser.add_argument("--check", action="store_true",
                        help="Exit 1 unless both windows we decorate (the GTK3 takeover subject "
                             "and the bare one) match the live libadwaita one, "
                             "straight edges and corners, focused and unfocused")
    parser.add_argument("--keep", action="store_true", help="Leave the windows up, to look at")
    args = parser.parse_args()
    if args.keep:
        # The windows live in the session, so leaving them up means leaving the session up.
        os.environ[KEEP_ENV] = "1"

    env = session_env(ensure_session())
    try:
        print(">> Measuring three windows, one frame per focus state...")
        shots = measure(env)

        print()
        print("=" * 84)
        print("        WINDOW NATIVIZER DECORATION FIDELITY (alternating focus, shared backdrop)")
        print("=" * 84)
        for frame, focused in FRAMES:
            states = ", ".join(f"{s} {'focused' if s == focused else 'backdrop'}" for s in FOCUS_ORDER)
            print(f"frame {frame} focused on {focused:<9} {states}")
        print("-" * 84)

        for state, subject, frame, reference, reference_frame, tolerance in COMPARISONS:
            worst = worst_delta(shots, frame, subject, reference_frame, reference)
            print(f"{state:<28} {subject:<9} vs native: {worst} gray level(s), standard {tolerance}")
            # Where the difference sits, so a number that is not zero can be explained rather than
            # tolerated: the top side of each reading, with the reference's, and the body rows on
            # both. The edge row's raw values differ because the clients paint different bodies;
            # the shape delta is what cancels that and compares the edge and the cast.
            ref_top = shots[reference_frame][reference]["top"]
            sub_top = shots[frame][subject]["top"]
            print(f"  top reference {ref_top['profile']}")
            print(f"  top {subject:<9} {sub_top['profile']}")
            print(f"  top delta     {[a - b for a, b in zip(shape(sub_top), shape(ref_top))]}")
            print(f"  top body      {sub_top['body']}  (reference {ref_top['body']})")
            # The corner the report was about: the apex ray of the top-left arc, with the reference's
            # beside it. These are printed for a human to read, not compared - see light_band()
            # for why a corner cannot be held to the reference across windows. Both are lighter
            # than the straight edge's first cast pixel (a Gaussian sees less shadow material behind
            # a convex curve), and libadwaita's is just as light, which is the whole finding.
            corner = shots[frame][subject][CORNER_HEADLINE]
            ref_corner = shots[reference_frame][reference][CORNER_HEADLINE]
            note = "no cast below the body - nothing to gate" if corner.get("unreadable") else \
                f"band {light_band(corner)} (standard {BAND_TOLERANCE})"
            print(f"  corner tl apex  reference {ref_corner['profile'][:8]}")
            print(f"  corner tl apex  {subject:<9} {corner['profile'][:8]}  {note}")
        print("-" * 84)

        # Same window, same state, two frames: if the machine moved between them, this is where it
        # shows - and it needs no stored profile to say so.
        witnesses = [
            ("native unfocused", "native", "B", "native", "C"),
            ("declared unfocused", "declared", "A", "declared", "C"),
            ("bare unfocused", "bare", "A", "bare", "B"),
            ("declared focused", "declared", "B", "declared", "D"),
        ]
        for label, subject, frame_a, _, frame_b in witnesses:
            worst = worst_delta(shots, frame_a, subject, frame_b, subject)
            print(f"environment witness         {label:<19} between two frames: {worst} gray level(s), "
                  f"standard {WITNESS_TOLERANCE}")
        print("-" * 84)

        failures = []
        for frame, focused in FRAMES:
            for subject in FOCUS_ORDER:
                sides = shots[frame][subject]
                for side in ("bottom", "left", "right"):
                    if not shape(sides[side]) == shape(sides["top"]):
                        failures.append(f"the {subject} window's four sides diverge in frame {frame} "
                                        f"(focused on {focused})")
                # No light band on any corner. See light_band(): this is a shape check, not a
                # comparison against the reference's corner, because a 45-degree ray lands on a
                # different sub-pixel phase at every corner of every window and would report the
                # phase as decoration.
                for key in corner_keys():
                    band = light_band(sides[key])
                    if band > BAND_TOLERANCE:
                        failures.append(f"the {subject} window's {key} corner carries a light band: "
                                        f"{sides[key]['profile'][:8]} breaks the shadow shape by "
                                        f"{band} gray level(s) (standard {BAND_TOLERANCE}) in frame "
                                        f"{frame} (focused on {focused})")
                # A clean edge steps to a flat body; a cast leaking past the clip boundary keeps
                # the rows next to the edge dark and the spread is what catches it.
                for side in SIDES:
                    body = sides[side]["body"]
                    # A self-decorated subject draws GTK's titlebar inside its *top* edge, and that is
                    # chrome: its colour follows the focus state, so that one side is not a body to gate.
                    # Its other three edges paint the body like any other window, and they keep the gate.
                    exempt = subject == "declared" and side == "top"
                    spread = 0 if exempt else body_delta(body)
                    if spread > BODY_FLAT_TOLERANCE:
                        failures.append(f"the {subject} window's {side} body ramps inward "
                                        f"{body} (spread {spread} gray level(s), "
                                        f"standard {BODY_FLAT_TOLERANCE}) in frame {frame} "
                                        f"(focused on {focused})")

        for state, subject, frame, reference, reference_frame, tolerance in COMPARISONS:
            worst = worst_delta(shots, frame, subject, reference_frame, reference)
            if worst > tolerance:
                failures.append(f"the {subject} window {state} is {worst} gray levels from libadwaita's "
                                f"(standard {tolerance})")

        witness_worst = max(worst_delta(shots, a, s, b, s) for _, s, a, _, b in witnesses)
        if witness_worst > WITNESS_TOLERANCE:
            failures.append(f"the same window reads {witness_worst} gray levels apart between two frames, "
                            f"so the machine moved and the focused comparison above means nothing")

        if args.check:
            if failures:
                print()
                for failure in failures:
                    print(f"[FAIL] {failure}")
                sys.exit(1)
            print("\n[OK] Both windows we decorate (GTK3 ring takeover and bare GTK4) wear "
                  "libadwaita's decoration - straight edges and corners alike, focused and unfocused.")
    finally:
        if not args.keep:
            kill_subjects()


if __name__ == "__main__":
    with session():
        main()
