<!-- audience: developer -->
# How a window's decoration is decided

Background for `src/lib/detector.js`. The decisions live in the code; this records
the model they implement: what may be decorated at all, which evidence each axis
rests on, and why a rule is the layer that corrects the rest.

> `detector.js` is mostly policy, and policy wants reasons, so the rationale a call
> site does not need is written here rather than in the module. The comment share
> it may spend is `tools/comment-budget.txt`'s, not this file's.

## Where the rest of the decoration is written down

- [decoration-mechanics.md](decoration-mechanics.md) - what the clip, the ring takeover and the
  Adwaita-look probe do to the frame a window already has, and in which units they read it.
- [decoration-painting.md](decoration-painting.md) - what a decorated window is painted with, what
  that costs per window, and how the clip's cut and the shadow's cast stay on one body.
- [resize-band.md](resize-band.md) - how a window's edge becomes draggable outside the handle its
  client draws, and what that costs.
- [decoration-boundaries.md](decoration-boundaries.md) - the cases this model cannot read or
  classify, and which style a window state selects.
- [decoration-overview.md](decoration-overview.md) - how a preview is rounded, kept sharp and given a
  shadow while the overview is open.

## The principles these decisions are made under

Three rules decide the trade-offs in this file, and they are ordered: where two disagree, the earlier
one wins.

1. **No perceivable cost.** Nothing may add work to a path the compositor walks per frame: a paint, a
   `notify::` handler, a per-window loop. The evidence is a **counting spec** - a stub that counts the
   platform reads, or a spec that pins the reuse of a table - because it is deterministic and runs in
   the unit suite. The wall-clock budget (`pnpm run check:perf`) is a whole-extension release check, run
   by hand: its ratio swings between sessions by more than most changes cost, so it is never attributed
   to a single change and never gates a commit or a push.
2. **Display quality first.** A picture we know we would blur is not drawn that way. The path that
   degrades it stays behind a switch whose description carries the cost (`force-overview-corners`,
   `prefer-crisp-text`), never the answer to a case we cannot classify. Where the loss is only
   conditional - the softening a fractional-scale monitor may cost text - the default keeps the
   feature and records the risk as a known boundary.
3. **Cover what a rule can correct.** On a decoration axis, apply the decoration when the reading is
   right in most cases, because the user corrects the rest with a rule. That license has two conditions:
   the axis must be one a rule can express (the three axes are the whole vocabulary, each with an exit),
   and the correction must be reachable by picking the window while it shows the problem - a rule is a
   correction, captured for the state the window was in (`rule-model.md`).

**One reading is never a value.** A failed read answers `null`, and a default is substituted only where
its caller asks for one: "unknown" and "zero" are different answers, and a fabricated plausible value
propagates into geometry as a wrong cut - an unread phase read as `{x: 0, y: 0}`, an unread scale stored
as `1.0`. This is a precondition for the three above: covering on a fabricated value covers the wrong
thing.

## Four layers, applied in order

```
can we decorate it?        window type, maximized, fullscreen, tiny helper   ── no ──▶ leave it

shadow: who paints one?    declared margin, SSD frame, Mutter's X11 shadow   ── yes ─▶ skip
corners: do they
already look like ours?    the Adwaita look                                  ── yes ─▶ skip

a rule?                    per window kind: which axes the user reversed
any policy?                tiled neighbour, crisp text on fractional scaling
rounding them?             the client's own ring is cleared exactly when the ring we draw is ours
                           └───────────────────────────────▶ draw
```

1. **Structural eligibility**. Window type,
   maximized/fullscreen, and a degenerate size (helper surfaces such as
   wl-clipboard's 1x1 transparent toplevel). These are facts about the window,
   and a user rule must never override them.
2. **Inferred baseline**. The two axes do not rest on
   the same kind of evidence, and each is answered only from its own. One reading stands
   both axes down together and belongs to neither axis alone: the measured frame edge.
   Our geometry is anchored to the frame rect, so it is safe only where the client's
   painted body fills the frame, with texels just inside the edge matching the interior
   alpha. A measured transparent edge (`transparent-edge(<ring>)`, a mid-edge sample more
   than 32 levels below the interior) means the body is inset from the frame or genuinely
   transparent, and frame-anchored decoration would detach from it, so both axes abstain.
   Toolkit identity is not evidence either way, and neither is the ring width: a
   Chromium-based client mapping `libgtk-4.so` with a 4px ring paints an opaque body flush
   to the frame and is taken over, while a self-drawn canvas with a transparent root is
   left alone at any ring width. Where a probe is required (every alpha-buffer window
   not behind an SSD frame and not native-like; an opaque buffer's texels cannot be
   transparent, so it needs none) an unmeasured edge pends like `clipSafe` does, never
   reading as opaque. A GTK4 ring window whose narrowest inset
   side is under 12 logical px still gets the resize band (and ring-clear when drawRing),
   matching the libadwaita precedent: the GTK4 answer keeps that one job.
   - **Shadows** are a *reading*, not an observation: the window declares a margin
     (`buffer_rect - frame_rect`), Mutter says whether it drew the frame instead (SSD),
     and Mutter paints the shadow of a bare XWayland window unless one of `has_shadow()`'s
     gates excludes it - for a bare window the gate this reading consults is the buffer's own
     alpha channel (`decoration-mechanics.md` § Where we deliberately differ from Mutter). A declared margin
     is read the way Mutter reads it, as the boolean `has_custom_frame_extents`: **any**
     declared margin is a ring, on one axis or both, 1px as much as 40px. That is why
     the reading is a pure positivity check - any declared margin on either axis, no SSD
     frame - carrying the measured margin but no threshold: a 4.0×4.0 margin
     reads as a ring exactly as a 40px one does. A radius cannot
     answer this question: GTK4 floors a CSD window's margin at 12 logical px
     (`vendor/gtk/gtkwindow.c`: `shadow_width = MAX(css_extents, RESIZE_HANDLE_SIZE)`), so no
     radius separates a 12px resize handle from a 12px shadow. The axis is then
     **one-sided**: "something else already paints one" is reliable, while "nobody
     does, so we add one" misses a client that draws its
     own shadow *without declaring a margin* (measured: `bradient` declares none). The
     error only ever points at a double shadow, never at a missing one, and the remedy is
     the ring (`decoration-mechanics.md` § Rounding a window takes its shadow over) or a rule.
   - **Rounded corners** are *not* observable: a surface never reports whether it is
     already rounded, and Mutter has no concept of it at all. This axis therefore rests
     on an inference - the Adwaita look implies the Adwaita radius
     (`decoration-mechanics.md` § When a window's corners already look like ours) - and it is the
     only axis with nothing but
     inference to go on: the shadow axis at least has the window's own declaration.
     Everything else is rounded to our radius, whether the client rounded itself or not
     (`decoration-mechanics.md` § Which rectangle the clip lands on).
3. **User rules** - `src/lib/rules.js`. One state per window kind names the axes
   (corners, shadow, resize) whose decision the user reversed. The only layer that may
   overturn an inference. Stored rules are baseline-relative: a state names the axes to
   reverse, not the outcome to force, so a baseline flip inverts a stored rule's effect
   for that kind. A `corners` rule stored against one baseline draws our corners after a
   flip to the other, and the ring takeover brings our shadow with them. Nothing migrates
   a stored rule across such a flip: re-pick or rebuild the rule against the new baseline.
   The re-pick dialog's Automatic subtitle reads the live measured edge when the pick
   carries it, but a stored rule's fingerprint carries no edge field (the published pick
   properties do, as a tri-state string), so for a kind whose stored key has no edge it
   rests on the remaining approximation and can say corners are drawn while the automatic
   decision abstains on a transparent edge; the window itself is decided by the live
   reading.
4. **State modifiers**. Applied last, on top of
   both of the above, because they are visual policies rather than inferences about
   who already paints what.

A rule overrides layer 2 and nothing else: it exists to correct a wrong reading or
inference, not to overrule a structural fact (layer 1) or a policy (layer 4). See
[rule-model.md](rule-model.md) for the three axes and what reversing each one does to the ring.

## What the edge has to carry

`checkDecorationEligibility()` holds two floors, and they read two different sizes. Layer 1 is not
only window type and window state: an edge that cannot hold the decoration is disqualified whatever
the window is.

The geometric floor is `2 * radius` (`MIN_DECORABLE_SIZE`, `detector.js`), the size at which the
two corner arcs of a side would meet: below it no rounded rectangle fits inside the window, so
there is nothing to draw. It is a physical fact about the frame as it is *right now*, and it holds
for every window: dragging a window under it drops the decoration, and dragging it back restores
it, because at that size the shape genuinely stops existing. No rule reaches it - it is a
capability, like the window type.

The visual floor is `max(2.5 * radius, 2 * shadowReach)`, where `shadowReach` is the farthest a
shadow layer reaches (`blur + spread`): at or below it the 15px corners read as a pill and the
shadow dominates the body it is meant to sit behind. It is judged on the **initial stable size** -
the frame size the window had on the first pass its classification had landed on (the manager
closes a per-window latch there, and a pass that still defers or read no extent leaves the latch
open). That is a size the user never chose, so a drag cannot flip the judgment, and a window that
lives most of its life at 1200x800 is not re-judged because the pointer is at 300x200 on the way
there. Unreadable is not a size: `0`, `NaN` and infinity leave the latch open and the pass is
judged without the visual floor, per the no-fabricated-value rule above. Neither does a frame
below the geometric floor close it, because an apply pass only proves the rect is readable and
non-zero: a 1x1 or 20x20 placeholder is not a picture a size can be read from, and latching it
would let the visual floor suppress the decoration of a window that is perfectly large.

The two rejections carry distinct reasons (`too-small(...)` geometric, `too-small-for-corners(...)`
visual). Unlike the geometric floor, the visual one is a *reading* of the decoration rather than a
capability, so it enters as the corner and shadow axes' automatic answer (off) and a rule naming an
axis reverses it, exactly like the readings in layer 2. Its known boundary is the mirror of why it
reads a latch: an application that maps a window at or just above the geometric floor - a 32x32
splash, a collapsed panel - and grows it afterwards is judged on that tiny frame, and loses the
decoration it should have had. The exit is a rule on that window kind, which is why the floor is
reversible.

A third reading stands both axes down until pixels answer it: `pending-probe`. Shapes enter it -
a window that cannot be resized, a dialog or utility window whose type and buffer leave the same
question open (below), and any window whose frame edge has not been measured yet, which the same
probe answers in the same pass. Both are windows that may draw their own frame *inside the buffer* - a rounded
corner painted in pixels, not declared as an extent. Two failures follow if we decorate one: our clip
cuts a second arc over the client's own, which shows as two arcs, and our square shadow's corners
peek out around a rounded client. So both axes answer off, and `CornerProbe` lifts that answer as
soon as the corner pixels show the cut is safe (`clipSafe`). A rule naming an axis reverses it,
exactly like the visual floor.

The first shape is the larger population, and the correlation behind it is a heuristic: an
application that fixes its own size is usually one that paints its own frame, but not always. A
fixed-size window that does not round itself loses a decoration it could have carried, and
re-decorating it is what the reversal is for. The correlation is strong in practice - every
fixed-size window that needed a correction here was a non-native application painting its own frame
- and the cost of being wrong is a square corner on a dialog, against two arcs on every such
window.

A buffer without alpha settles the question without a probe, and decorates. What the probe would
have read is missing, not the corner: the client can still have painted its own frame in opaque
pixels - a border, an inner shadow, corners filled with a background colour it assumes. Our arc then
cuts through that painting and the client's edge ends at a hard line. That is the trade this rule
makes, in one direction only: every well-behaved fixed-size window decorates, and the rare client
that paints its own frame without declaring extents is what a rule on its kind is for. The reading
still needs pixels to be worth standing down for - it is the measurement fixed-size windows wait for,
not the size.

**How WeChat's identical fixed-size windows are separated.** Nine of WeChat's windows are the same
client, the same toolkit, Wayland, `NORMAL`, fixed size, declaring no extents, and carrying alpha:
two of them - `280x380` and `640x560` - have no corners and no shadow of their own, and want ours;
the other seven, `330x194` through `770x610`, paint their own rounded corners and shadow, and must
not get a second pair. Every metadata attribute is identical across all nine except size (`size=WxH`).
While direct `Cogl.Texture.get_data()` and `Cogl.Framebuffer.read_pixels()` do not fill caller
buffers in GJS, `Meta.WindowActor.paint_to_content(null)` combined with
`Shell.Screenshot.composite_to_stream` reads 1x1 RGBA samples 1px inside the four corners, the
four edge midpoints and the centre after the map transition settles (inside the frame rect,
so a ring-declaring window is sampled at its body, not at its buffer edge). The question the sample answers is whether **our** cut is
safe, not what the client intended: at radius 15 the point 1px in from a corner already lies inside
the arc we remove. Opaque corners (`alpha` matches interior) mean the clip cuts solid content and the
window decorates; a corner that drops below `interior - 32` means something was painted there and we
stand down. The entry is keyed by the kind the correction model uses, so a verdict and a rule always
name the same window - the size joins that key only where it is stable, on a fixed-size window.

Only the safe clip answer is remembered, in `$XDG_CACHE_HOME` (`corner-probe.json`) as a list of kinds,
so a familiar window applies on frame 1 without a visible undecorated flash. The edge classification
is remembered separately beside it: an opaque or self-rounded edge kind is stored, so a self-rounded
kind reads back as not clip-safe for its next window, while a transparent edge is never remembered.
Entries written before the stored format carried its prefixes are dropped on load and measured again.
Rules still reverse either answer.

The sample is never taken on a window our own clip is on: `paint_to_content()` paints the actor with
its effects, so those corners are the ones we cut, and reading them back would report our work as the
client's. A probe request therefore returns unanswered once the pass has drawn, and a sample that
lands after it is kept only for the inspector (`discarded=decorated`), never cached nor acted on.

The second shape is a **dialog or utility window with no declared extents that carries alpha**. A
buffer's format is not its pixels: an alpha channel is what a corner the client rounded itself *may*
look like from here, and it says nothing at all about a body that is opaque throughout. Until
`CornerProbe` proves the corners opaque, the reading abstains conservatively (`pending-probe`) so
decorating never paints a ring outside a ring someone else drew; once probed, it decorates.

Two measured cases fix its shape. WPS's PDF export dialog, `968x443` at depth 32, declares no
extents and paints its own corners, which our arc landed outside. Navicat's palette is the utility
case, `424x428` at depth 32, declaring no extents and carrying the same self-drawn frame. Both are
the kinds that carry their own chrome in practice.

Three of its inputs look removable and none is. Without the **kind** the same rule strips the
decoration from every bare window with an alpha buffer, which is the population this extension
exists for - the suite says so, in the bare-XWayland cases; a normal window is deliberately outside
it. Without the **alpha** requirement it strips it from every dialog that declares nothing, plain
square ones included. Without the **extent** requirement it reaches windows that declared a ring,
where the client has already said which shadow it paints. The protocol is not one of those inputs:
what a client paints inside its buffer is not a protocol feature, and a Qt client-side dialog on
Wayland is the same case as an X11 one.

The shadow can be the reason to abstain too, and there a *reading* decides. Where a bare X11
window's buffer cannot be read, the compositor's own shadow and ours cannot be told apart, and a
second shadow is worse than none, so both axes abstain (`x11-shadow-unknown`). Where the same
read says the shadow is ours (`x11-rgba-shadow-ours`), the ring is drawn, because a shadow known
to be ours is one we can take over.

Both floors are derived from the generated style rather than written down, so a change to the
radius or the shadows moves them. Neither carries the monitor scale. The radius is logical all the
way to the shader, which is where the device conversion happens (`d * uScale`), so the visual floor
is a ratio of the radius and not a device-pixel size; the fractional-scale cases that would need a
scale-aware decision are the crisp-text clip gate's, not this one's.

## Where the problems actually are

Every entry in `decoration-boundaries.md` § Known boundaries, and every case that has needed a per-window rule, has one
thing in common: the window does not follow the Adwaita conventions. GTK4 and libadwaita do follow
them. The measured edge in layer 2 is the one reading measured from the client's own
paint: a body flush to the frame is taken over whatever toolkit drew it, and a body inset
from the frame (or a genuinely transparent one, Mica over a transparent root) is left
alone, because there is nothing at the frame edge for our geometry to sit on. A rule can
still overturn that reading, as it can any inference in layer 2. GTK3 with a theme that copies them comes close - it declares
a normal margin, draws
its shadow where Adwaita draws one, and rounds its top corners the same way, so taking such a
window over amounts to finishing its bottom two corners. Non-GTK toolkits are the other case: they declare
margins ranging from none to twenty-odd pixels, and they paint borders, grips and shadows
*inside* their own surface, where no reading of the geometry can see them.

That is why a rule, rather than a better predicate, is the answer for those windows: what they
draw inside their surface is invisible to us. The corner probe samples the four corner pixels the
clip would cut, which settles whether a corner is solid, and the four edge midpoints, which
settle whether the body fills the frame at all; it does not find a stroke drawn inside the
surface, so it does not become a predicate for these windows.
