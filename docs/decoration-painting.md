<!-- audience: developer -->
# What a decorated window is painted with

What the clip and the shadow are made of, what they cost per window, and how their two cuts stay
on one body.

## What the decoration costs

One offscreen per decorated window, plus one baked buffer per shadow style for the whole
session:

| Part | Where | Size |
|---|---|---|
| clip | `clipEffect.js`, on the surface container; the window actor (or the X11 surface child on XWayland) when it cannot be resolved | window size + 3px, ~8.3 MB at 1920x1080 (also paints inner outline) |
| shadow | `shadowTexture.js`, baked once per style | 145x145 RGBA, ~82 KB, shared by every window (per-layer coverages in R, G, B with alpha 1; the runtime shader applies the body mask) |

The corner-clipping pass is skipped when there is nothing to round (radius 0 and no outline);
the effect is still attached at radius 0 when a client ring has to be cleared.
A window with no shadow never touches a baked buffer. It costs nothing while nothing
damages the window: it is one framebuffer, re-rendered whole whenever the window paints,
local damage included. Measured against one 500x350 target (`pnpm run test:perf`):
no idle CPU difference, about 0.59 ms of shell CPU per frame while dragging a resize (five
counterbalanced rounds of `pnpm run test:perf`, the shell's CPU read from schedstat
nanoseconds; the 0.9 ms recorded earlier came from a jiffy clock that cannot resolve it), and the
framebuffer's size in the shell's memory. The harness' budget for that is a ratio, 0.85 of the same
round's disabled baseline (`BUDGET_MAX_STRESS_CPU_RATIO`), not a flat time: the delta tracked its own
baseline and moved by ±13 ms between sessions, so a flat guard flaked instead of guarding. Six
sessions read 0.514-0.681, and a failure inside the 0.06 marginal band exits 2 so the hook measures
once more before it fails.

**A frame with no area is not redirected.** `ClutterOffscreenEffect` sizes its target from the actor's
paint volume - or its allocation when there is none - through `_clutter_actor_box_enlarge_for_effects()`,
which returns early on a box whose area is zero and pads every other one by 3px. So a zero on either
axis is the whole condition (a sub-pixel axis is padded, not lost): the texture is clamped to 1x1
(`MAX (size, 1)`) and the framebuffer's viewport is set to that 1x1 when it is allocated, so what fails
is the effect's own request for a 0x0 viewport - its `g_return_if_fail (width > 0 && height > 0)`,
logged as a CRITICAL from inside `pre_paint` while the frame is drawn through the 1x1 viewport, before
any effect's `paint_target()` runs. A mapped actor with a zero on one axis is still painted; with a
zero on both its paint volume is empty and an ordinary pass culls it out, but a clone or an off-stage
paint skips that culling and reaches the same place.

So the pass is declined from the allocation clock instead, which arrives before the paint and outside
it: `repaintCuts()` - the one place both allocation observers already call - reports the area of the
actor the effect is attached to, and the enablement machine merges that with the paint's own
suspension and with whether anything wants the clip at all (`clipShouldRun`, `clipEnablement.js`)
into the single `enabled` the effect writes. Each clock may lift only its own latch: the overview's
transition sets `wanted` and nothing else, while the suspension is re-armed by the paint that derived
a frame, by the pass that replaced the plan it was recorded against, and by `cancelPendingDisable()`
when a teardown drops the pending disable with it - a disabled effect never paints, so the pass is the
only thing that can give it another frame to decide on. A disabled clip paints the actor directly,
which is what a clip with nothing to cut wants.
Overriding `vfunc_pre_paint` was tried first and does not work here: `super.vfunc_pre_paint()` does not
chain through this GJS subclass, so the override returned false on every frame and the clip stopped
applying altogether.

**Why the offscreen is not paid down from here.** The framebuffer is filled by Clutter, not by this
extension: the offscreen effect sizes it from the actor's paint volume and paints the whole actor
into it, and the one hook we override, `paint_target`, draws the finished texture as a single quad.
The damage is readable - `Clutter.PaintContext.get_redraw_clip()` returns an `Mtk.Region` and Mtk is
introspected - but the fill is not ours to scope to it, and the number the guard watches is the
shell's CPU from schedstat, not the GPU's fill rate. So the per-window cost here has one lever on
our side, the identity case `nativeLikeCorners.js` takes, and the rest of it is the compositor's.

That per-window cost is what `nativeLikeCorners.js` exists to avoid paying where the
clip would be an identity - a window already drawn with libadwaita's radius.

The shadow's buffer is small because a shadow is a blurred rounded rectangle: its pixels
depend on the window's size only through the length of its straight edges, so four corners
and a one-pixel strip from each edge describe the whole shape and the strips stretch. That
is Mutter's approach as well: `MetaShadow` (`src/x11/meta-shadow-factory.c`) is a
`CoglTexture` rendered once and painted as a nine-slice. The bake draws the GLSL the generator
takes from GTK4, adapted from upstream's single-node shader: the bake evaluates each shadow layer's
coverage and writes the layers into R, G and B with alpha 1, without applying the body clip or
pre-compositing them. The runtime shadow shader samples those channels, applies the body mask,
composites the three coverages with alpha-over (`a = 1 - Π(1 - layer_i * mask)`), applies the
style's single premultiplied colour and finally multiplies by the vertex alpha
(`cogl_color_in.a`) for the focus fade. The eight-slice geometry is unchanged: perimeter-only
quads, no full-cast quad, the same texture and FBO counts as before. `tools/gen-shader.mjs` records
this adaptation beside the extracted upstream Gaussian functions, and the generated shader is
checked against the vendored GTK commit by the style gate.

A corner slice draws a corner of the bake at 1:1, which is what fixes the position of
everything inside it: the body's cutout, the arc, the Gaussian falloff are all laid out in bake
px. Shrinking the corner quad into a cast narrower than two corners therefore has to show fewer
bake px, not the same ones scaled down, or the cutout stops landing on the frame and the shadow
pulls away from the window - measured on a 60x180 window (cast 116x236, corner 58 against a
corner of 71), the cutout came out 5px inside the frame, leaving a white gap where the shadow
should have met the window. That stays exact for every decorated window because the two limits
are one inequality: every decoration we draw has a frame of at least `2 * radius`
(`MIN_DECORABLE_SIZE`, `detector.js`; the visual floor is judged on the initial size, so it never
lowers that current-size bound), which puts the cast at `2 * radius + 2 * SHADOW_PAD` = `2 * (SHADOW_PAD +
radius)` - and `SHADOW_PAD + radius` is exactly how far the arc reaches in from the cast edge,
so the corner the crop keeps always covers it. The straight-edge cut, the inward margin snapping and the inward sampling are alignment mechanisms; their
decisions and measurements live in `decoration-alignment.md`.

The clip's cut and the shadow's cutout are the same line: both are the body's edge, and they have
to land on the same physical phase. This extension owns both ends of that line, so a gap opening
between them is a defect in us, not a rounding artefact to live with. The edge is derived twice
today - the clip effect computes it on every paint, the shadow actor on every relayout - but both
build it with `clipFrameFor` in `lib/snap.js`, which requires the phase of the frame it derives.
The clip targets the Wayland surface container, whose own transform carries the buffer's phase, so
its local frame is phase-free; the shadow actor passes zero and carries the same phase as its
translation. Both therefore meet on one physical position, and the phase stays out of the FBO's
box rounding that clipping the window actor used to disturb at 1.25x. `resolveClipTarget`
(`lib/clipTarget.js`) reports that container strategy together with the actor; when it cannot
identify the container it falls back to the window actor and the clip folds the phase into its
geometry instead, where the FBO's box rounding can still part the two cuts. `decoration-alignment.md`
owns that limitation and the model behind it.

**One mask formula, two shaders.** The rounded-box SDF and the corner/straight zone rule live in
`effects/roundedMaskShader.js`. Both the clip fragment shader and the runtime shadow fragment
shader include its GLSL, and the bake includes its SDF for the hollow outline layer; the pure
`roundedMaskAt` mirror exists for tests and diagnostics. For the erase case the clip's keep and the
shadow's mask are exact complements: at corners `outside = clamp(d * scale + 0.5)`, the clip keeps
`1 - outside` and the shadow masks with `outside`; on straight edges the clip keeps the hard
`inSquare` step and the shadow masks with `1 - inSquare`. The clip's own `uErase`, outline and
clear-stroke terms remain local to it. `uMaskScale` uses the pass's readable scale (the clip's
`uScale` source) and keeps its last valid value while the scale is unreadable. The shadow style
radius is the clip-enabled radius and becomes 0 for a tiled, shadow-only or prefer-crisp style, so
the runtime mask has no corner arc where the clip draws square corners.

The runtime shadow shader needs actor-local positions while Cogl hands its vertex stage
`cogl_position_in` in modelview space. `ShadowActor.vfunc_paint_node` reads the paint framebuffer's
modelview matrix once per paint, inverts it, and uploads the inverse as `uInvModelview`; outgoing
and incoming fade pipelines share that one inverse. A singular inverse falls back to the identity
matrix. Each pipeline resolves its uniform locations once when it is built and the frame setters
upload only when their values change, so the paint path performs no uniform-name lookups. The two
runtime `Cogl.Snippet` objects are module-level and immutable, reused by every pipeline; creating
snippets per pipeline triggers Cogl's more-than-50-programs warning and a measurable paint
regression. `destroy()` resets them with the bake cache.

**One colour per style.** The runtime shader outputs a single premultiplied `uColor`, taken from
the style's shadow layers. Every layer of a resolved style currently shares that colour (or carries
none, which means black), which is what makes the single uniform exact. Per-layer colour would need
per-channel or extra data beyond the three coverage channels and is unsupported today.

**How the container is identified.** The container's type (`MetaSurfaceContainerActorWayland`) is
private and unreachable from GJS, so `getSurfaceContainer` (`src/platform/surfaceContainer.js`)
infers it from the window actor's children: a sole non-foreign child is the container, an
unallocated one is returned so the resolver defers on it, and otherwise the unique non-foreign
child whose box passes `isCompatibleSurfaceGeometry` - origin at (0,0), dimensions equal to the
buffer, and a box that covers the window's frame rect, the same predicate the clip re-checks before
attaching - is the container. A geometry that cannot be verified is not accepted: an unreadable
buffer or an unallocated candidate once failed open, so an offset or letterboxed container could be
attached on a failed read and the clip then cut the wrong body. The four branches, with what each
does about an ambiguous tree, are in *Identifying the surface container* below. The geometric filter is what
separates Mutter's black full-monitor backing (`do_sync_geometry`'s plain `Clutter.Actor`, not an
`St.Widget`, so it counts as non-foreign) from the buffer-sized container for an acked-fullscreen
window that does not cover the monitor opaquely; when both are monitor-sized - the opaque-fullscreen
shape - two children pass and the tree is ambiguous, so the rule falls back exactly as a tie does.
Every actor the rule offers has passed the same `isCompatibleSurfaceGeometry` predicate the container
path trusts, so the new branch can never select something the container path would have rejected.

**Why the frame, and not the buffer alone.** The buffer rect is not independent evidence: a
just-mapped surface container and `get_buffer_rect()` answered the same 29x69 box while the frame
rect already read 900x639, so a check against the buffer confirmed two wrong reads. The frame is the
read that disagrees, and a box that cannot cover it is not this window's surface. The comparison is
one-sided - the box only has to reach the frame - because a client-decorated container can be
larger than its frame, carrying the shadow margins it paints. The other side is the cost: a container that
trails a frame the user is growing is rejected for that pass, which leaves the clip on the window
actor - the worse-phase fallback an ambiguous tree already takes, bounded to the resize. The
comparison is deliberately not applied again at the body settle: there a read below the frame is the
trailing container the hold exists for, and discarding it would move the shadow's cast off a cut
that held.

**The residual, and its consequence.** If the real container has not allocated yet while another
non-foreign child is already buffer-compatible, the unique-compatible branch could take that
backing for one reconcile. The private type would distinguish them and is unreachable, but an
unallocated non-foreign child is the tell that the tree is not settled: the rule returns that
unallocated child, the resolver's existing defer path fires, and it keeps its last good target
(`{defer: true}`) rather than attaching to the backing. If the real container is allocated but its
own box is off the buffer origin while a sibling is buffer-sized and at the origin, the two cannot
be told apart from geometry alone; there the rule takes the tie fallback and the clip stays on the
window actor for that reconcile. That residual's consequence is bounded to appearance: the two
cuts can part by the fractional-scale hairline the container path exists to avoid, for the one
reconcile, and the clip never attaches to an actor the container path would reject and never
deforms the window.

**Where the phase comes from.** On the container path the phase is read back from the transform
Mutter cached on the surface container (`getAppliedSubpixelPhase`, `src/platform/windowPhase.js`),
because the clip's local frame is phase-free and the shadow actor is a sibling that must translate
by that same value explicitly. Both cuts then follow one source. Both phase readers
(`getAppliedSubpixelPhase` and the mirror `getWindowSubpixelOffset`) identify the container through
`getSurfaceContainer` with the same `St` the clip resolved its target with, threaded from the
manager through the decoration into the effect and the shadow actor, so the foreign-widget rule is
one rule everywhere and never falls back to `globalThis.St` or the constructor-name heuristic. The
rule itself is read **once per pass**: `WindowTracking.observe()` resolves the container because it
is the module that decides which actor's allocation wakes a pass, and the decoration consumes that
answer (`apply({surfaceContainer})`) instead of asking again - so the clip's target and the phase
pair's actor are the same read rather than two reads that agree. The read only reflects a move once
Mutter has invalidated the cached transform, which it does on the window actor's allocation change,
so `ShadowActor` syncs on `notify::allocation` as well as position, translation, scale and pivot -
on position alone the read held the previous position's phase indefinitely (measured at 1.25x: the
shadow stayed one x behind while the clip painted the new phase, and the straight-edge probe caught
the hairline it opened). The mirror (`getWindowSubpixelOffset`) is the fallback for every case the read
cannot answer - a non-Wayland client, an ambiguous container, a non-unit matrix scale, a
non-finite transform - and remains the primary source on the fallback path, where the clip folds it
into its frame. Reading the same transform the clip paints with is also what keeps the two cuts
together on a monitor change, where the mirror's reconstructed highest-scale monitor can name a
different monitor than Mutter's cached pointer. `shadowPhaseOffset`
(`src/effects/shadowGeometry.js`) is the one place that choice lives.

**The fallback takes Mutter's applied phase.** On the fallback path the phase the clip folds and
the shadow translates by is the read-back of the container's transform - the same number the
container path lets the transform carry - and the mirror (`getWindowSubpixelOffset`) stands in only
when that read is unavailable: no container, a non-Wayland client, a NaN transform, or a value past
the bound below. A mirror computed independently is the wrong primary, because it derives the phase
from the actor's live layout position: a drag leaves that position off the device grid, and the
phase it then predicts is one Mutter never applied - measured at 0.25 logical px, a third of a
device pixel, while dragging at 4/3. With the read first, the two cuts move together by
construction, which is why the disagreement line this section used to describe is gone.

A read whose magnitude exceeds `PHASE_MAGNITUDE_BOUND` (2 logical px, far above the sub-one-pixel
range of a real phase) is rejected: the reader answers null and the mirror stands in. The bound is
generous: Mutter's `surface_container_apply_transform` shifts a layout coordinate to the nearest
physical grid line, so a real phase is smaller than half a device px - below `1 / scale` logical px,
strictly under one logical px at any monitor scale - while a layout position or a transform read
from the wrong actor is hundreds of pixels. That wrong-actor read is the field false positive this
section used to compare against: a window actor's layout position `(-960,-600)` reported as a
phase.

**The ordering that keeps the read fresh is an assumption, not something we own.**
`ShadowActor`'s own `notify::allocation` handler sees a fresh transform only because Mutter
connected the invalidation (`clutter_actor_notify_transform_invalid`) to the window actor's
allocation in the actor's init, before the extension connects; the vendored
`meta-window-actor-wayland.c` shows that order, and `tools/check-upstream-mirrors.mjs` asserts the
wiring so a bump that moves it fails the style gate. It is a recorded boundary: if the wiring
moves, or we connect earlier, the shadow's cutout trails the clip's cut by one frame - up to one
device px, the hairline the straight-edge probe caught at 1.25x when the read lagged a
position. The fix, if it ever fires, is a settled-transform trigger on the surface container plus
a `ShadowActor` harness that exercises the ordering; neither is built while the assertion holds.

The mirror is still spec-pinned: the `getWindowSubpixelOffset` guard in
`tools/check-upstream-mirrors.mjs` and the e2e subpixel-phase guard keep it matching the upstream
arithmetic it mirrors, and `getAppliedSubpixelPhase` is read back against it. One part of the
mirror is not machine-guarded - the monitor scan in `resolveHighestScaleMonitorIndex`, because
`meta_monitor_manager_get_highest_scale_monitor_from_rect` lives in an unvendored file - so it is
also re-checked by hand on a Mutter bump: re-read
`meta_window_find_highest_scale_monitor_from_frame_rect` (`window.c`) and that manager function and
confirm the scan still matches, as `docs/shell-compatibility.md` records.

**What the mirror's monitor scan answers, and why.** `resolveHighestScaleMonitorIndex` answers null
for a degenerate frame - unreadable, or a width or height that is not positive - so the caller keeps
its last good phase instead of reading a fabricated zero. A readable frame that overlaps no monitor
is the one decided `-1`, which the caller maps to a zero offset. It used to return
`win.get_monitor()`, the main monitor, as a third rule on top of upstream's
two, but Mutter's own two writers of the cached pointer disagree: `meta_window_constructed` stores
the current logical monitor (`window.c:1250-1260`) while `meta_window_update_monitor` stores
`window->monitor`, the last resolved main monitor (`window.c:4195-4199`).
`surface_container_apply_transform` (`meta-window-actor-wayland.c:130`) applies no phase at all while
that pointer is NULL, so mirroring either path buys nothing once a decoration is live - and a
degenerate frame means exactly that it is not. An unreadable monitor geometry, count or intersecting
scale is answered as null rather than skipped or defaulted: "unknown" and "no overlap" are different
answers, and `getMonitorCount` would fold a failed read into 0 (an empty scan, read as no overlap)
and `getMonitorScale` into 1.0 (an integer scale, read as a zero offset). Those strict reads are
scoped to this resolver; the helpers keep their defaults for every other caller.

**The mirror's snap is `roundf`, not `Math.round`.** `Math.round` sends an exact half toward
+Infinity while `roundf` sends it away from zero, so on a negative half they differ by one snapped
integer: at 1.25, `relX = -2` gives `-2.5`, where `roundf` snaps to `-3` and `Math.round` stays at
`-2` - 0.8 logical px, one device px of offset. An earlier revision claimed this could not
happen; that holds on the 4/3 path, where an integer times 4/3 never ends in .5, but not in general:
on a 1.25 monitor the negative halves are reachable whenever `relX ≡ 2 (mod 4)`, and likewise at 1.5.
`roundHalfAwayFromZero` (`platform/numeric.js`) encodes `roundf`'s rule and leaves the 4/3 path
unchanged. The window's `translation_x`/`translation_y` is deliberately not a term of the mirror:
Mutter computes the phase from layout coordinates and carries the translation in the base transform,
so folding it in would move our cut while the buffer was somewhere else.

Mutter never needs the clip pass, and Shell 50/51 ships no rounded-clip effect (the
typelib has `BlurEffect` and nothing else): a window that decorates itself also rounds
itself and arrives with alpha, so the compositor has nothing left to clip. Decorating
windows that do not round themselves is what makes an offscreen pass inherent here.

## One body, one authority

The clip and the shadow describe the same body, so they read it from the same call. The authority is chosen by `resolveBodyAuthority(targetRead, windowActorRead, resizeInFlight)`: the clip target's own read - the surface container - in steady state, and the window actor's read while a resize is in flight, because the actor takes its new size a frame or two before the container's allocation follows, so the actor is the fresh one and the cut must track the frame the user is dragging rather than the older, smaller box. The other read stays the fallback when the preferred one has no extent, exactly as `resolveClipSize` had it. The two body reads and the window's own size are taken live at paint. `WindowDecoration` owns one `BodyPlan` (`src/effects/bodyPlan.js`, which also holds `settleClipBody`, `resolveBodyAuthority` and the parity comparator) and hands both cuts the same frozen snapshot, taken in `_readPass` before `_settlePass` advances the owner: the reference points the hold compares against (`previousBody`, `previousAuthority`, `previousWindowSize`), the consecutive pair-disagreement count that bounds the hold, and the tolerance. The insets, scale and phase strategy travel through the setters as before. Each cut calls the snapshot's `resolve(reads)` once per paint or relayout (the shadow's fade resolves once for the outgoing style and once for the incoming one), and `resolve` is pure, so no number of paints moves the strike count; only `BodyPlan.advance`, called from `_settlePass` after the pass has drawn, writes the settled body, authority and window size back and updates the strike count exactly once. `paintPlan` and `shadowLayout` receive that already settled result and do not settle again, so the cast and its eight slices derive from the same body the cut is drawing that frame. The snapshot decides no body on its own: it is the pass's frozen data, and the geometry clock is the frame the compositor paints. Reading the window's own size live (`bufferRect`, else `frameRect`) matters because it is what separates a resize from a body that moved on its own, and a resize must be seen on the frame it starts rather than 50 ms later; only its previous value stays on the pass clock. It is the buffer box because that is the box both reads are in: Mutter sizes the window actor from `buffer_rect` (`meta-window-actor.c`, `clutter_actor_set_size (actor, buffer_rect.width, buffer_rect.height)`), and `frame_rect` is that minus the client's own `custom_frame_extents`. Reading the frame there left a window that declares a ring unable to confirm either read, so it held its body and warned on a healthy resize. Healthy agreement (`bufferRect == windowActorAllocation`) produces a byte-identical cast, so nothing changes in the ordinary case; `frameRect` differs there legitimately whenever the client declares `custom_frame_extents`, and that difference is the ring the cut is already insetting by.

A disagreement the settle *decided* is not a defect and is not reported. When the two reads disagree, the window's own size usually confirms one of them (`resolveBodyAuthority` above), and the authority being the other one is the settle doing its job: comparing that rejected read with the shadow's bound box would flag every resize that ends with a container a frame behind, which is exactly the state the settle exists to absorb. So the WARNING speaks only while the settle is **undecided** - holding its previous body, or out of strikes with no confirmation - which is `settleUndecidedState({unsettled, pairDisagreementStrikes, windowKnown})` (`src/effects/shadowGeometry.js`) and needs the signals the settle already returns. Then one WARNING per episode names the authority, the shadow's own body and the window actor with the signed delta, each with two decimals (agreement re-arms it). The tolerance is one logical px rather than the old half: at a fractional monitor scale the container's logical body is `buffer / scale` while the window actor's allocation is an integer, so the two differ by a sub-pixel residue by construction, and half a pixel sat below that and false-positived on ordinary windows. Health means it never fires - the e2e log audit treats an unexpected WARNING as a failure - and on a real machine it is what leaves the evidence when nothing the settle knows can explain a disagreement.

**An unsettled body is not acted on.** The paint-time resolve runs on the paint clock against the pass snapshot, but it holds the previous settled body while the pair is uncertain. When the container's read and the window actor disagree by more than `BODY_SETTLE_TOLERANCE` (1.0) logical px and no resize is in flight, at least one of the two reads is stale. The window's own size (`bufferRect`, else `frameRect`) is the independent reading that resolves it: whichever of the two reads matches it within the tolerance is the fresh one and is acted on, if exactly one does. When neither or both match, the disagreement is held, but not indefinitely: `BodyPlan.advance` carries the consecutive-pass count, and after `INVARIANT_STRIKES` (2) the window actor, the documented fallback for an unusable read, is preferred over holding forever. When the pair agrees but the body moved by `BODY_SETTLE_TOLERANCE` or more since the previous pass while the window's own size did not, the pair is stale together - a focus hand-off can leave both trailing by the same whole pixel, which the pair comparison reads as agreement - and the window's own size separates a moving body from a resizing window; when the window resized too, the body is genuinely new and is used. A resize in flight is the case the pair disagreement is already resolved: the window actor is the fresh read by construction, so the lagging container is expected and the actor is acted on instead of held. A decoration episode boundary drops the reference points (`BodyPlan.reset()`): the reads a hold compares against belonged to the episode that ended, so a hold that outlived the gap would draw the clip and the cast at the body they had before it - the same reason the ring hold drops its buffer witness. While a body is held the geometry path keeps the previous settled body: the clip's cut and the shadow's cast both keep the geometry they had, and the visible decoration does not shift. The fresh authority is still returned, and a hold is one of the two states the body-authority warning above speaks for, so a hold that outlives its episode still leaves a record; the between-pass hold re-reads the live quantities, so once the body stops moving the fresh body is acted on. A degenerate target read is the documented window-actor fallback, not a disagreement, and does not defer.

**The ring is held on the buffer's witness.** The ring is read in one pass, and its two inputs - the
buffer and the frame rect - can be updated a step apart, which leaves a ring that is a mixture of both
and shows as the window edge stepping in and back. A ring that moved while its witness stood still is
therefore held; any move at all re-opens the decision, so nothing latches. The witness has to be the
**buffer**: the ring is `buffer - frame`, so the buffer is the only quantity the ring's own pixels come
from. A rebuild moves it on every one of its steps - measured on an unmaximize, the frame stayed at
400x300 through nine ring changes (20 -> 25) while the buffer grew 440 -> 450 - whereas the frame can
stand still while the ring legitimately changes, so asking the frame whether the ring may move would
hold a correct ring indefinitely. A decoration dropped for a reading it could not take drops the
witness with it: the buffer it was compared against is gone, so a later hold cannot compare against a
subject this decoration never saw.

**What an episode boundary clears.** A decoration outlives the geometry that built it: it is kept while
the window is minimized or between a resize's passes, and it is what the next usable reading rebuilds
from. So each field has an owner, and only three owners survive a gap. The extension's own
(`_journal`, the injected effect classes) and the window's (`_win`, the overview child) were never in
question. The interesting line is between *pass* state, which the next `apply()` rewrites by
construction, and *episode* state, which is what a hold or a latch reads back - the settle's reference
points and the ring hold's buffer witness - and that is what `undecorate()` clears, field by field;
the diagnostic latches live on the effects, so they go with the actor that owns them. Two fields are deliberately kept across a gap: the scale state's retained readable scale (`_scaleState`), because an unread
scale is *unknown* rather than 1.0 and a rebuilt decoration must not read it as "no scaling", and
`_initialFrameSize`, because the visual floor judges the size the window was first decided at and
latching it again would move the floor under a drag. The spec
(`tests/windowDecoration.test.js`, `LIFETIMES`) is the source of truth for which field is which; it
also fails when a field is added without a declared lifetime, so this is a rule the code enforces
rather than one a reader has to remember.

**A pass writes its history only once it has drawn.** `apply()` runs in three phases - `_readPass`,
`_drawPass`, `_settlePass` - and everything the first one reads travels in one record: the resolved
target, the phase strategy, the scale record, the witness, and the frozen body snapshot the paints resolve against before the settle advances. The draws
come next, and only then does the pass write the state the next one reads back. The split is what
enforces that order now: the reads and the writes cannot be interleaved by editing a line, because
they are in different methods with a value between them. It used to hold because every part of that
walk calls into GObject - a lock, an unmanage or a teardown mid-pass throws, and so can the clip's
resume early in `_drawPass` and the overview sync that closes it. The manager swallows that throw, so a half-applied pass used to leave the
settle's reference points and the ring witness advanced while nothing had been drawn, and the next
pass compared against a pass that never happened.

That is a bound on the history, not a transaction. An effect the pass attached before a later stage
threw stays attached, and unwinding a half-attached effect during a teardown would be the worse risk.
What the next pass is promised is that it reads the history of the last pass that *finished*, and
builds what that one could not. The diagnostic invariants run before any of it for the reason they
exist at all: they judge the readings, not the drawing, so a pass that throws still spoke or re-armed.
A line from them means an invariant was violated, never that the decoration was applied.

**The shadow is not resized to match; only its cast follows the authority.** That is deliberate, and it was verified rather than assumed: driving the authority larger than the shadow actor's own allocation in a nested session at 1.3333 (control 700×500; +28 ⇒ +28.5 logical px of visible shadow; +120 ⇒ +120) showed the added area is painted. `ShadowActor` overrides no paint volume, so a custom paint node is not clipped by the allocation, and the extra slices appear.

**One clock repaints both cuts.** Clutter damages an actor only where something queues a redraw:
`clutter_actor_allocate()` ends with *"Caller should call clutter_actor_queue_redraw() if needed"*
(`clutter-actor.c`), and only the transform setters queue one themselves. Our shadow is the window's
**sibling** in the window group, so none of the damage the window's own surface queues reaches it; the
clip, being inside that subtree, is repainted every frame by it. Without one owner for the other half,
the cast trailed the cut by up to a pass - the manager's passes are debounced to 50ms - and on a shrink
the previous body's cutout stood over the smaller window.

The owner is the decoration, not either effect: `WindowTracking` already observes the window actor and
its surface container - the container's allocation can move while the actor's does not, which is why it is
watched separately - and both observers call `WindowDecoration.repaintCuts()`, which repaints the clip and
the cast in one place (`windowDecoration.js`). The two answers a geometry signal gives are deliberately different - "must
the cuts be redrawn" is now, "is there a decision to make" waits for the burst to end through the
debounce - and the repaint is one call so a third consumer joins it rather than subscribing to the actor
again. Clutter invalidates the shadow's paint volume in the same layout pass, so it damages the previous
and the current extent (`add_actor_to_redraw_clip()`) and the vacated band is repainted too.

**Two cuts that settled on different bodies are reported.** Each cut keeps what it last *derived* at
paint - the window size it read and the body it settled on - and the decoration compares the two records
in `_reportCutParity` on the pass, which runs after both have painted. One window size must yield one body, so a pair that
parted is one cut drawing from a body the other never saw: the defect class this model exists to
prevent, and one a change can make by giving a single cut the pass's body instead of the live reads.
The comparison is skipped while the two records name different window sizes, because between the two
paints the window can legitimately move and then the bodies are *supposed* to differ - so the line
means a fault and not a frame boundary. It rides the same diagnostic net as the body-authority warning
(`cutsParted` and `cutParityWarning`, `bodyPlan.js`), speaks once per episode, and the e2e log audit reads it.

**A target read that changes in place must schedule a relayout.** `setClipTarget()` compares not only the target reference but the read it was given: the same container resized is a change, and an unknown↔known read is a change too. Without that comparison the shadow kept a stale cast while the clip - which re-reads its size at paint - moved its cut, which is exactly the "shadow edge shifts" symptom on a window whose target resized without the window actor following.

**Reusing a reading is only sound where the consumers accept the same inputs.** Two resolvers in
one pass can name the same actor and still answer different questions: the clip's target resolution
refuses a surface container the *clip* cannot use (unallocated, off the buffer origin, below the
window's frame, not integer-aligned) and falls back to the window actor, while the overview's opacity
bypass lowers that same container because the shaped texture still paints through it. "The same actor
was already resolved this pass" is therefore not by itself a reason to hand the answer over: where
the acceptance conditions differ, the second resolution is not duplication but a different question.

## Identifying the surface container

The container is not introspectable, so it is identified structurally, by one rule shared by the clip resolver and both phase readers (they take the same `St`, so `isForeignWidget` uses the live `instanceof St.Widget` branch everywhere instead of a global or a constructor-name guess):

1. exactly one non-foreign child of the window actor - that child, unchanged;
2. any non-foreign child without an allocation - return it, and the resolver defers, keeping the last good target (it may be the container waiting for its first buffer);
3. otherwise exactly one non-foreign child whose box passes `isCompatibleSurfaceGeometry` - that child, the container path;
4. none, more than one, or another child that is buffer-sized but off the buffer origin - null, and the clip falls back to the window actor.

Branch 3 is what separates Mutter's own fullscreen backing actor (a plain `Clutter.Actor`, non-foreign by type, monitor-sized, inserted by `do_sync_geometry` for a letterboxed fullscreen window) from the buffer-sized container. In the opaque-fullscreen shape both are monitor-sized, so two candidates pass and branch 4 falls back rather than guess. The residual, recorded rather than hidden: when a container is buffer-sized but off the buffer origin and another child is compatible, geometry cannot separate them, so that reconcile stays on the window-actor fallback - the known-worse phase path, where the two cuts can briefly part by the fractional-scale hairline. That is an appearance difference, never a deformation, and the next reconcile re-resolves.
