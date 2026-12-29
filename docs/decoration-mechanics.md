<!-- audience: developer -->
# The frame the decoration takes over

How the clip, the ring takeover and the Adwaita-look probe treat the frame a window already has,
and in which units they read it.

## When a window's corners already look like ours

The process classifier in `nativeLikeCorners.js` answers this, and both the corner axis and the resize
band's eligibility consult it. The module answers a second question too, the separate `gtk4Client`
answer below. Nothing here claims a window is native: most of what it detects
reimplements the Adwaita look outside GNOME. Every provider is a library the process maps,
and all of them are visible in the same place:

| Provider | How it is visible |
|---|---|
| libadwaita, libhandy | the process maps `libadwaita-1.so` / `libhandy-1.so` |
| `libgtk-4.so` | the process maps `libgtk-4.so`: the `gtk4Client` answer, deliberately **not** an adwaitaLook provider. Its consumers are the resize band's native-handle gate (a real GTK4 ring at least 12 logical px wide on every side provides its own handle) and the pick reply's tri-state label; the detector's corners and shadow axes do not read it at all |

> **QAdwaitaDecorations** (`wayland-decoration-client/libqadwaitadecorations.so`, FedoraQt/QAdwaitaDecorations) is **not** a provider: its `qadwaitadecorations.cpp` rounds only the top two corners (`ceCornerRadius=12`, `arcTo` on `topLeft`/`topRight`), so it cannot supply four-corner Adwaita look. Such windows are now nativized like plain GTK3 - cleared ring + our shadow + 15px four corners - with the expected top 12px vs 15px delta and the other two corners unified by us. Not yet verified on real hardware (requires AUR `qadwaitadecorations`, not installed on Arch dev machine).

> **Qt 6 built-in Adwaita decoration** (`wayland-decoration-client/libadwaita.so`, `qt/qtwayland` `src/plugins/decorations/adwaita/qwaylandadwaitadecoration.cpp`) is **not** a provider: `QWaylandAdwaitaDecoration::paint` (`ceCornerRadius=12`, `arcTo` only on `topLeft`/`topRight`, bottom edge is `lineTo`) and `QWaylandAdwaitaDecoration::margins` (`ceShadowsWidth=10`) show it rounds only the top two corners - bottom two stay square - so it cannot supply four-corner Adwaita look and is nativized the same way (verified against `dev` and `6.8`; cached at `/tmp/qt_qwaylandadwaitadecoration.cpp`).

A GTK **theme** that copies libadwaita's stylesheet - adw-gtk3 and its variants - is
deliberately not a provider, and cannot be one. GTK3 draws a window's decoration in its
own `decoration` node, which does not cover the bottom of the window: the same block
carries the top-only `border-radius` and the `box-shadow` GTK3 reads as the shadow
width, so a plain GTK3 program keeps a square bottom contour no theme can round. The one
way a GTK3 program gets four rounded corners is libhandy's `window.csd.unified`, and such
a program maps `libhandy-1.so`, already caught above. A theme name could therefore only
ever have *skipped* the bottom two corners of a window that needs them - the bright wedge
with a square shadow shoulder at the bottom corners. The theme branch that used to read
`gtk-theme` was removed for exactly that reason.

The same probe machinery also measures the frame edge, in `src/platform/cornerAlpha.js`:
`CornerProbe` samples the four corners, the four edge midpoints and the centre, each one
device pixel just inside the frame rect (offset by the declared ring insets, scaled to the
actor texture), plus a second point three device pixels inside each edge midpoint, and
`classifyEdgeAlpha` in `src/lib/cornerReading.js` reduces those alphas to `opaque`,
`transparent`, `self-rounded` or `unknown` against the interior at the same 32-level drop
`isClipSafe` uses for a corner; both depths must read opaque, so a one-pixel anti-aliased
rim alone cannot pass for a body. A dropped midpoint at either depth is `transparent`
(the body does not fill the frame); dropped corners under opaque midpoints are
`self-rounded` and keep the existing `clipSafe` meaning. The probe runs for every
decoratable alpha-buffer window the detector would otherwise decide (ring-declaring and
flat alike) that is at least the probe's minimum size, and never behind an SSD frame,
whose actor is the frame client's rather than the window's, nor for a native-like window
or a buffer with no alpha channel, whose texels cannot be transparent. Where a probe is
required the detector answers `pending-probe` until it lands, exactly as it does for an
unmeasured `clipSafe`; everywhere else an `unknown` edge is not applicable and the old
readings decide. A sample is remembered for its kind only when it is both clip-safe and
opaque-edged, and an opaque or self-rounded edge classification is remembered beside it
(in the same `$XDG_CACHE_HOME/corner-probe.json` list, prefixed by its classification), so
a resizable window of a known kind is decided at any size without a probe; a
transparent edge is never remembered. That list is loaded asynchronously at enable:
until the load lands, every kind answers unknown. The windows the probe governs - alpha-buffer,
non-SSD, non-native-like ones - pend (nothing of ours is drawn, so each keeps the decoration its
toolkit gave it), and no probe starts; windows the old readings already decide (SSD, native-like,
no-alpha) are unaffected. When the load settles, empty or not, every window is reconciled once, so
a cached kind decides that pass instead of being probed. Edge-kind verdicts are remembered per kind with no
theme invalidation, the same trade-off the clipSafe cache always made, and poisoning can
only flow toward decorating, never toward standing a window down forever. Sampling with
unknown insets never falls back to the buffer edge: it answers unknown instead. A sample
that is still all-zero after the probe's retries settles as transparent for that window
only, so an unpainted surface abstains instead of re-probing on every pass.

The pending and probe-required answers are one verdict in `lib/detector.js`
(`cornerEvidenceVerdict`). Its `pending` follows the baseline ordering above, transparent
edge first, then verification, then the unknown edge, then native-like corners, and its
`cause` names which of those applied (`transparent-edge`, `pending-probe`,
`native-like-corners`, or `null` when none did). Its
`probeRequired` follows the old probe gates, and is false while the cache load is in
flight, which never changes `pending`.

One legacy shape is preserved rather than fixed here. A reading with `clipSafe: true` and
`edgeAlpha: 'unknown'` skips verification, then pends on the unknown edge, so nothing is
drawn. The probe-required answer is still true for such a window, and the manager calls
the probe, but the cached answer makes that call a no-op. The window therefore stays
pending until the edge is measured by another path. We record the shape without building
on it: a future change should decide it on purpose, not inherit it from this ordering.

The probe reads the process, not the window, so a process that maps libadwaita and
also opens a window without client-side decoration - a splash, or one forced to SSD -
is skipped along with the rest. Both ways of being wrong are harmless: a window we skip
when we should not keeps the corners its toolkit drew, and a window we clip when we
need not costs one offscreen pass and comes out identical.

**The probe is asynchronous.** Reading `/proc` synchronously in shell code is what
EGO-X-004 flags, and it blocks the compositor, so the maps go through GIO's async API and
the answer lands a frame or two later. The reading reports the classification as unknown until
then, and a window whose classification is unknown is not decided at all: nothing of ours is drawn
for those frames, so the window keeps the decoration
its toolkit gave it, and the manager runs the decision again when the answer lands. Drawing first and taking it back would flash our corners and a second
shadow over a window that has its own, the direction this axis is built to avoid. What it
costs is a decoration arriving a frame or two late on the *first* window of a process; every
later window of the same process reads the cache. Queries strictly inspect in-memory
snapshots (a process cache and the set of reads in flight), while `/proc` I/O is driven
exclusively by lifecycle commands (the probe). Reading I/O lazily inside queries or predicates (violating Command-Query
Separation) is prohibited: it creates timing inversions where query evaluation order mutates state
and triggers transient visual flicker. The manager drives the probe from the window lifecycle and
the inspector from its hit-test and its pick request; a query handed an unprobed pid answers that it
does not know yet, and never starts the read itself.

The pid a classification is keyed on is read once and remembered. A later read during teardown can
come back empty, which would leave the process classified with no owner left to forget it by;
tracking happens on `window-created`, so an X11 client that sets `_NET_WM_PID` only after the window
exists has its pid learned on the next reconcile instead. A `/proc` read that fails is "unknown",
not a verdict: caching it as definitely not libadwaita would last the process's lifetime, so the
entry is left empty and a bounded retry is scheduled, rather than answering for a window that
recovered with our clip and band over its own handle. An invalid pid is the deliberate exception: with no
process to classify, the classifier answers `false` at once, because there is nothing in flight to wait
for. A valid pid whose read is in flight or has failed answers `null` instead, and the caller defers
rather than treating it as a verdict.

## Which rectangle the clip lands on

The actor a clip is attached to is not the rectangle to round: for a client-side
decorated window it is the buffer, which is the body plus the ring the client filled
with its own shadow. The clip effect takes the body (`frame_rect`, expressed inside
the actor) and removes only the four corner regions that fall inside the body's square
bounds; everything beyond those bounds survives exactly as the client painted it, unless
that ring holds the client's own shadow and we are replacing the corners it was painted
for (*Rounding a window takes its shadow over*). Without that distinction, rounding a
decorated window would cut the outer edge of its shadow and leave the body square.

Rounding a window that already rounds itself is therefore safe, and easy to reason
about: our radius is libadwaita's, so clipping a window libadwaita already drew is an
exact identity, while a toolkit that rounds less ends up at ours.

## Rounding a window takes its shadow over

A window that declares its own shadow margin painted that shadow for the corners it
had. Rounding those corners abandons the shape the shadow was cast by, and the shadow is
pixels inside the window's texture: it cannot be erased selectively, only wholesale. So
the shadow changes owner along with the shape, and the rule is one line:

**the ring is cleared exactly when the ring we draw is ours**. With no rule in play,
clipping a window that declared a ring
makes the shadow ours first, so an ordinary client-decorated window ends up with one
shadow matching the corners we drew. A rule decides each axis itself, by reversing it:
where the decision left the shadow with the client, reversing it clears the ring and draws
ours; where the decision drew ours, reversing it retracts. The clip follows the corners, not
the shadow: a shadow-only reversal leaves the clip at the style radius (the corners are still
ours), while a radius-0 clip is attached only where a ring has to be cleared without our
corners. Our shadow is then cast for the body the corners decision leaves:
square when a rule left the corners theirs.

| What the ring holds | Shadow ours? | What happens |
|---|---|---|
| the client's declared ring (`buffer_rect - frame_rect`, any positive margin on either axis) | yes | cleared, then our shadow is drawn: one shadow, for the corners we drew (for a square body, if a rule left the corners theirs) |
| the client's declared ring | no - it already looks like ours, or a rule left it theirs | untouched: its shadow still matches the shape it was painted for |
| server-side frame ring (a declared frame-extent ring) | yes | cleared, and our 15px rounded shadow is drawn around the body |
| zero client margins (no shadow margin declared by client) | n/a (no client shadow) | outer rectangular edges and sharp 90-degree corners are erased directly by the corner distance field, preventing outer corner fringe |
| Mutter's bare-X11 native shadow | either | out of reach: drawn by compositor outside the window square |

The ring is a **declaration, not content**: `_GTK_FRAME_EXTENTS` on X11 and
`set_window_geometry` on Wayland both say "this much of my buffer is decoration", and
the client drew its frame there. Measured: WeChat's CEF window (XWayland, Depth 32,
extents `4,4,4,4`) paints a 1px decorated edge inside its ring, which clearing removes
along with the square corner it was drawn for.

The reading is resolved once, in the detector, into a single plan: the ring decision it hands on
(`clear`, `safeInset`), whether the stroke is pushed, and from which `WindowDecoration` resolves the
insets the clip is attached with - the fresh ring, the previous one while a fresh read has drifted by
a whole pixel, or `flatSafeInsets(scale)` for a flat client. The clip, the shadow and the overview mask each read that plan instead of re-deriving it.

Two consequences worth knowing. The shadow is cast by the **body**, not by the actor
(the shadow layout in `shadowActor.js`), or ours would be laid out around the ring the
client reserved - the same distinction the clip makes with the body rectangle. Both rectangles are
therefore derived once, in one pass, and the assumption that lets one rect serve both is
that a window we draw a shadow for does not have Mutter's own shadow padding its actor:
either the client declared extents (so Mutter drops its shadow) or the window reserved no
ring at all.

**An unreadable ring is covered like a flat one.** `insetsFromRects` answers null when the
frame does not fit inside the buffer, and the detector reads that null as the flat case:
`clear` stays false, so the client's ring is not erased and only `flatSafeInsets(scale)` of
it is covered. The client's own shadow therefore stays painted under ours, and a window that
declared a ring can show two shadows for as long as the reading lasts. Keeping the takeover
is deliberate: the margin is read as the case that is most often behind an unreadable one, a
client that painted to the actor edge, and the state is correctable because a rule is
captured for the state the window was in when it was picked. The key carries `has_ring`, this
pass reads it false, so picking the window while the double shadow shows records the flat
state - and that is the state the rule then corrects, here and on any other window that
reaches it (`rule-model.md`).

### Why the shadow is a separate actor

Folding it into the clip's effect would cost one framebuffer per window instead of two. Clutter
does grow the offscreen to the widened paint volume, but it paints that target as the actor's
square: `clutter-offscreen-effect.c` places the quad from `fbo_offset`, and
`real_paint_target` says as much ("overlay where the actor would have drawn if it hadn't been
redirected offscreen"). The room outside the window is only real if the effect maps the target
back to it itself, which is what `rounded-window-corners` does by deriving a `fboMap` from
`get_paint_volume().get_origin()` on every paint.

Measured here, with the volume widened by the shadow's 28 px pad: the FBO for a 400x300 actor
did grow to 459x359, and the body was then drawn a pad *inside* the window instead of the
shadow landing a pad *outside* it. Nothing about that is impossible - the target's placement
has to be recomputed rather than predicted by `offscreenPaintBox`, which only knows Clutter's
own 2 px enlarge. The shadow keeps its own actor instead: it is free to paint outside the
window's square, its placement is Clutter's problem, and the corner cut stays one concern.

## Where we deliberately differ from Mutter

- **XWayland without custom frame extents & Server-Side Decorations (SSD).**
  Upstream libadwaita/GTK stylesheet explicitly sets
  `window.csd.ssd-frame { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }`,
  so the frame client (`mutter-x11-frames`) bakes a shadow with square bottom corners. When
  the clip effect clips the body to a 15px radius, the square shadow leaves a transparent
  wedge between the rounded body and the square shadow shoulder.
  For a floating SSD window the invisible border ring exists and is within reach: measured
  `frame 500×474 / buffer 550×524` (`_GTK_FRAME_EXTENTS=25,25,25,25` on the frame window,
  `actor 550×524`, first child `550×524`) - `mutter-x11-frames` draws its shadow into that
  ring, clipping the window takes it over (the ring is ours, so it is cleared, and our shadow
  replaces it), and the shadow actor casts our 15px four-corner rounded shadow around the body.
  When Mutter reports zero insets the ring does not exist: maximized SSD reports
  `buffer 1920×1051 == frame 1920×1051`, `_GTK_FRAME_EXTENTS=0,0,0,0`, `actor 1920×1051`,
  first child `1920×1051` - actor and child are equal to the frame, no ring to clear, so
  no fallback assumption is made (the surface is the frame). Such windows are also
  structurally ineligible (`maximized/fullscreen`). For a bare XWayland window (no SSD, no
  extents), who paints the shadow is the next bullet.
- **Who paints a bare X11 window's shadow.** Mutter paints shadows on the X11 side only, and
  `has_shadow()` (`src/compositor/meta-window-actor-x11.c:373-428`) declines in six cases:
  maximized or fullscreen, a tile match, an SSD frame (`meta_window_x11_get_frame`), a non-opaque
  (ARGB32) window, declared `_GTK_FRAME_EXTENTS`, or an X shape. Where it does paint, the shadow
  lands outside the window square in the beneath-region, where the window's own actor cannot cover
  it. The one switch that used to turn it off, `actor.shadow_mode`, was removed upstream in 2024
  (mutter commit `0104fbe`), so a native X11 shadow is permanent once Mutter decides to draw one:
  the choice is never "remove it", only "add ours or not". Five of the six gates have a reading
  here: maximized/fullscreen, the tile match and the SSD frame are window state,
  `has_custom_frame_extents` is the declared ring, and the non-opaque test shows as the
  compositing buffer's own format - four components is RGBA, three is RGB
  (`getWindowBufferAlpha` in `src/platform/window.js`). Only the X shape is out of reach.
  A **bare** X11 window (no SSD frame, no declared ring) is therefore split by that reading, and
  the buffer is read only there: a depth-24 client wrapped in a depth-32 SSD frame reports the
  frame's alpha, not its own. RGB means Mutter's shadow is already on the window, so ours stays off
  (adding one would double it); RGBA means Mutter abstained, so the shadow is ours; an unreadable
  buffer is undecided, and both of our axes abstain rather than risk a second shadow or a clip with
  nothing under it.
- **Whoever paints the shadow paints the shape it was cast for.** Rounding a window's body
  abandons the shape its shadow was cast by, so the two change owner together: an RGBA bare X11
  window gets our shadow and our corners, an unreadable one gets neither, and a window whose own
  declared ring we take over gets both by the takeover rule. The one case that cannot be made
  consistent is the opaque RGB window: Mutter's square shadow cannot be cleared, our corners can
  still be drawn, and the mismatch is a known boundary (`decoration-boundaries.md` § Known boundaries)
  rather than a reason to drop the corners for every window that has one.
- **A snap-tiled window loses the shadow it would get from us** when it has an
  adjacent match, following Mutter's own reasoning that the shadow would obstruct the
  neighbour (`meta-window-actor-x11.c`). A lone half-tiled window keeps the shadow on
  its outer edge. This only ever drops *our* shadow decision; it does not suppress the 1px
  tiled ring on the shared edge, and whether the client's own ring is cleared follows the
  ring we draw, not the tile match. Tiled windows are flat-cornered either way
  (`decoration-boundaries.md` § Which style applies).
- **Corner clipping is skipped under fractional scaling** when the user prefers
  crisp text: the offscreen pass is what blurs text at non-integer scales.

## The margins, and the scale question

The margin reading takes `buffer_rect - frame_rect` per side (with the
two-sided totals as a fallback). MetaWindow scales both
rectangles by the same window geometry scale, so their difference is the margin the
client declared. That scale is 1 whenever the logical monitor layout is LOGICAL,
and the native backend always reports that
(`meta-window-wayland.c`, `get_window_geometry_scale_for_logical_monitor`) - so on
Wayland the margin is already in logical px, and the predicate only asks whether
either axis is positive.

A backend that lays monitors out physically scales the margin by the integer
monitor scale instead. GJS cannot read that scale:
`meta_backend_is_stage_views_scaled()` is private, and the layout mode is not in
the GIR. The margin is therefore left as it comes, which on such a backend reads
larger than it is - never smaller.

On the shadow axis that cannot change an answer: the reading only asks whether a
side is positive, and inflating a non-negative reading keeps a declared margin declared and a
zero zero. The resize band is not so lucky: its gate is a magnitude comparison,
the narrowest side being at least 12px (only in the GTK4-client gate - the default
path bands bare windows regardless), so a reading inflated past 12 on a backend
like this can skip the band for a window whose real margin is narrower than a native one. That
is the one place the unreadable scale can change what we do.
