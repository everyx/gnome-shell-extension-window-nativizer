<!-- audience: developer -->
# How a window is drawn in the overview

How a preview is rounded, kept sharp and given a shadow while the overview is open.

## Overview downscaling and offscreen effects

When GNOME Shell enters the Overview, window preview clones are rendered downscaled to
around ~0.25x scale.

Mutter's `MetaShapedTexture` (`src/compositor/meta-shaped-texture.c`) handles native window
scaling with high visual fidelity: when downscaled below 0.5x, if `create_mipmaps` is enabled,
it switches its minification filter to `COGL_PIPELINE_FILTER_LINEAR_MIPMAP_NEAREST` (bilinear
mipmapped filtering), ensuring sharp and alias-free thumbnails.

However, our clip effect subclasses a shader effect (which inherits `Clutter.ShaderEffect` on GNOME 51+ or `Shell.GLSLEffect` on 50, deriving from `Clutter.OffscreenEffect`).
When an effect redirects an actor's subtree to an offscreen FBO texture, the actor preview in the
overview clones this FBO texture instead of sampling directly from `MetaShapedTexture`.
In `Clutter.OffscreenEffect` (`ensure_pipeline_filter_for_scale()` in Mutter's
`clutter/clutter/clutter-offscreen-effect.c`):
- The pipeline min/mag filter decision is based strictly on actor / display `resource_scale`
  (integer vs fractional monitor scale), NOT the preview clone's ~0.25x downscaling factor.
- Crucially, `ClutterOffscreenEffect` creates an ordinary FBO target texture and does not generate
  a mipmap chain.

As a consequence, downscaling the full-resolution offscreen FBO texture to ~0.25x in overview
thumbnails suffers from severe aliasing, moiré patterns, and text blur (GNOME Shell upstream
issue #7903).

### Retaining rounded corners through the shaped-texture mask

The FBO has no mipmaps, so the fix is to not use one in the overview at all. Mutter exposes
`Meta.ShapedTexture.set_mask_texture()` - the A_8 alpha mask it already uses for shaped X11
windows - and its paint path samples that mask as a second layer of the *same* Cogl pipeline
as the window colour (`get_masked_pipeline()` in `src/compositor/meta-shaped-texture.c`),
under the same `LINEAR_MIPMAP_NEAREST` minification the mipmap tower gets. Rounding therefore
rides Mutter's native hardware mipmapping: the thumbnail is rounded and exactly as sharp as an
undecorated window, with no offscreen pass.

Entering the overview, the manager tells every decoration, which:

- Suspends the desktop clip effect, unless the window falls back to it (see below). It is the FBO
  that blurs, so it must not stay attached while the mask or the square path is in use.
- Builds a rounded A_8 mask matching the clip's body geometry - insets and radius scaled from
  logical px into the client's buffer pixels - and installs it with `set_mask_texture()`.
  Alpha is 255 over the body, carries the corner coverage in the four corner squares, and is
  255 outside the body unless the ring is cleared (flat windows): the same coverage the desktop
  shader computes. `tools/test-e2e.sh` checks the preview corner's 50% contour against the same
  corner on the desktop and against a live libadwaita window's preview; at preview resolution it
  cannot pin the per-byte coverage. `set_auto_mipmap(true)` keeps it valid under the mipmap filter.
- Drops the window's **surface container** - the window actor's child that every preview clone
  paints through - to 254. Mutter consults the mask only on its blended path
  (`use_opaque_region = stex->opaque_region && opacity == 255`,
  `vendor/mutter/meta-shaped-texture.c`, asserted by `tools/check-upstream-mirrors.mjs`), and an
  opaque client declares a full-surface opaque region, so the fast path would paint square
  corners. One step below 255 forces the blended path; the cost is 1/255 of alpha, a single level
  of difference on a 0-255 channel, measured and imperceptible. The actor is the window's own
  container rather than a preview card: its opacity multiplies into every surface the clone
  paints, so one handle covers every preview of the window. The card used before was
  `metaWindow._delegate`, which `WindowPreview._init` overwrites on every build and which is
  therefore only the *last-built* card. A window shown on all workspaces has one preview per
  workspace (`WorkspacesView._updateWorkspaces` builds a `Workspace` for each and
  `Workspace._isMyWindow` accepts the window in every one), so the delegate can name an off-screen
  card, and a card built after the pass gets no bypass at all; a preview left at 255 then takes
  Mutter's opaque fast path and paints square although the mask could round it. A card's own
  opacity is also what the shell animates, so it was never ours to hold.

The mask is keyed on the readings it was built from: buffer size, buffer scale, insets, radius,
erase and monitor scale. Mutter clears the `mask_texture` slot itself on any destination-size
change (`update_size()` in `meta-shaped-texture.c` calls
`meta_shaped_texture_set_mask_texture (stex, NULL)`), and a buffer-scale or viewport move reaches
the extension through no signal it listens to, so "already wearing the mask" is only true while
that key is unchanged; a moved key re-installs. Comparing the key turns the install into a reading
of this pass instead of a memory of an earlier one.

Leaving the overview, the mask is replaced by a 1x1 fully opaque texture (`set_mask_texture`
rejects `null`) and the surface container's opacity is restored; the clip effect is re-enabled.

**The acceptance standard is the user's screen.** A refusal to round a preview is admissible only
when the user can perceive the problem it avoids. A screenshot or a window-level capture is not
part of that test: our decoration already changes what a capture of a window shows, and that is
simply what the decoration is. So the criterion for every branch below is a user-visible effect -
a deformed window, or a missing rounded preview - never a capture-level difference.

**XWayland is one refusal; the mask's own reach is the other.** An XWayland window keeps the
window's shape in that same `mask_texture` slot, and Mutter rewrites it from the shape on every
surface sync. `set_mask_texture` cannot be undone from GJS (it rejects `null`, and nothing else
reaches the slot), so an overwritten slot would deform a shaped window once the overview ends.
That is a perceptible deformation, so the exclusion stays.

**A Wayland window takes the mask - but taking it is not the same as rounding the window.** The
mask lives on one shaped texture: `mask_texture` is a per-texture slot (`meta-shaped-texture.c`),
and `meta_window_actor_get_texture()` returns only the main surface's texture
(`meta_surface_actor_get_texture (priv->surface)`, `meta-window-actor.c`), while
`meta_window_actor_wayland_rebuild_surface_tree()` makes the whole surface tree - the toplevel and
every subsurface - children of the surface container the clone paints. A window whose visible
corners another surface of the same window paints therefore keeps square previews although the
mask installs and the container drops to 254. Measured on Firefox's Picture-in-Picture window,
which holds two live `560x315` surfaces at `(0,0)`: the mask installed, the container dropped to
254, and re-installing the mask changed nothing. The other surfaces' *textures* are unreachable
from GJS (`MetaSurfaceActor.content` is a private `MetaSurfaceContent`, and
`Meta.SurfaceActor.get_texture()` and `Meta.WindowActor.get_image()` are not in the introspection
data), but the surface actors are not: `meta_window_actor_wayland_rebuild_surface_tree()` hangs
them on the container, and `countSurfaceActorsCoveringBox` (`src/platform/surfaceContainer.js`) counts the
ones whose box covers the container's own. Two covering actors is the reading that the corners are
not the mask's to round - the criterion behind the `force-overview-corners` routing below. Measured
in a nested session: a single-surface window reads 1, a small subsurface reads 1, a full-box
subsurface reads 2. With the setting off this is the same kind of admitted square as XWayland's,
and it keeps the same policy: display quality first, the sharp mask as the primary path, and the
legacy offscreen clip only behind the `force-overview-corners` setting. It is tracked upstream in
issue #27 (`Track upstream limits on overview corner fidelity: offscreen-effect blur and
per-shaped-texture masks`), whose body records this analysis and a third re-enable criterion.

**Not ready yet is not a refusal.** A window whose preview is built before the client's first
buffer arrives has no shape to mask, and one whose window actor has no positive allocation has no
draw target to mask into. Both mean "do not mask this pass, cache nothing": the next reconcile,
after the buffer or the allocation arrives, installs it. Those are the only gates, and they read
`_textureBufferKey` (a real texture size) and `isPaintableFrame` (the authority the clip uses).

**A refusal after those gates is the "square in the overview" defect, and it is loud.** Once the
buffer and the actor are ready, a pass that still cannot install the mask - no mask builder, no
shaped-texture context, a non-positive size, or a builder that returned nothing - leaves a preview
square that should have been rounded. It emits one `[window-nativizer]` WARNING per overview
episode, naming the gate and the window; an install or leaving the overview re-arms it. As with
the geometry invariants, the warning speaks on the second consecutive violating pass
(`INVARIANT_STRIKES`), so a single transient miss does not journal.

**Why the Wayland refusal was removed.** An earlier version refused the mask for a Wayland window
whose shaped texture was still on Mutter's direct-read screenshot path, and showed it square. That
protected a capture-level behaviour no user can perceive, at the cost of a rounded preview the user
can see, so it failed the standard: the probe and its `shaped_texture_paint_to_bitmap` capability
record were removed. Attaching the mask does force Mutter off that path for the rest of the
session, and GJS cannot detach it (`set_mask_texture` rejects `null`), so a window-level capture or
share of a masked window carries the transparent corners; under this standard that is not a cost,
because it is the same kind of capture-level difference the decoration already makes. The
`force-overview-corners` setting (off by default) still keeps the legacy offscreen clip for
XWayland, for the window whose corners another surface paints, and for the fallback cases where the
mask cannot be built: rounded, and blurrier. The clip never touches the mask slot, so the desktop
is left exactly as Mutter had it either way.

Upstream has no native window rounded-clip to fall back on:
`Meta.BackgroundContent.set_rounded_clip_radius` is a deliberately non-generic background-only
implementation (MR !1717) and the Clutter rounded-corner-clipping roadmap item (issue #2087) is
still open.

**Cost.** The mask is one byte per texel, generated once per window per overview entry and rebuilt
when the mask key moves - the buffer, its scale, the resolved insets, radius, erase or monitor
scale (only the four corner squares are computed; the body is a memset) - and released on exit. Its
resolution is the largest preview the overview can draw - Shell's `WINDOW_PREVIEW_MAXIMUM_SCALE`
(0.95, js/ui/workspace.js) applied to the window at the monitor's scale, expressed in buffer
texels as `0.95 * monitorScale / bufferScale` - with a hard ceiling of 2560 texels on the
longest side. The ceiling is calibrated against rendered corners: the arc turns visibly
polygonal below roughly 0.7 mask texels per screen pixel and is indistinguishable from a
full-resolution mask at 1.0, so 2560 keeps a 4K window's arc above that threshold and degrades
it gradually beyond. No per-frame work, no offscreen pass, no mipmap regeneration.

### Why the desktop keeps the offscreen clip

One policy, two mechanisms. Drawing the radius the window would have natively, instead of a blurred
approximation of it, is the same decision in both contexts (`decoration-model.md` § The principles
these decisions are made under, rule 2). The mechanism each context can use is not, and the split
is deliberate rather than
an unfinished merge.

On the desktop the radius is drawn by the offscreen effect: the shader cuts the body out of the
window's FBO. That path costs two things, both known. It has to know which scale Mutter allocated
that FBO for - the texture is not the actor's box - so the clip reverse-solves the allocation from
the FBO's own extent and picks between candidate scales. And the window's content is resampled once
through the offscreen target, which at fractional scales can soften text: the cost
`prefer-crisp-text` names.

In the overview the radius is drawn by the mask on the window's own shaped texture instead. There is
no intermediate FBO and the mask is sampled by Mutter's own minification alongside the window
colour, so the preview is rounded and exactly as sharp as an undecorated one, and the path needs no
allocation scale to work.

The desktop cannot be moved onto it whole, for three reasons: an XWayland window cannot reach the
mask path at all; a window whose visible corners another surface paints - a picture-in-picture
window, for instance - would need a mask per surface, while the mask is a per-shaped-texture slot
and those surfaces do not share coordinates; and the 1px ring is drawn inside the offscreen shader,
with no equivalent on the mask path. The offscreen path therefore stays for the visible future, and
the scale inference bound to it stays with it.

That is not a duplicated implementation. The desktop layer answers "should this window be decorated
at all" - type, size floor, SSD ring, maximized, tiling - while the overview layer answers "can a
mask reach this window's corners". Those are different questions, and folding them into one decision
would be worse than the split: the eligibility layer would be answering a reachability question it
has no evidence for.

Revisit this if the mask path learns to cover XWayland and multi-surface windows, if the ring can be
drawn equivalently under it, or if the two layers are caught fixing the same defect in two places.

### Overview shadows via a preview shadow clone

The desktop shadow is a sibling of the window actor in `global.window_group`, so a preview's
`Clutter.Clone` of the window actor never carries it. A `Clutter.Clone` has one parent, so one
preview's clone of the shadow cannot be mounted under another: `overviewShadow.js` adds one
`Clutter.Clone` of the shadow actor per preview, as a child of that preview below
`window_container`, and overrides `vfunc_allocate()` to expand the thumbnail box by `SHADOW_PAD`
scaled to the preview. The box `vfunc_allocate()` is handed is not the thumbnail's: `Shell.WindowPreview`
clamps every child to its own preferred size, and a clone's preferred size is its source's - the desktop
shadow actor, already a window plus two pads. So the scale comes from `window_container`'s own allocation,
and a container that has not been allocated yet (it answers -Infinity) falls back per axis to the incoming box. The extension mounts them by walking the stage for every actor carrying
`metaWindow === win && window_container` (`getOverviewPreviews`), so a window shown on all
workspaces - one preview per workspace - gets one clone each. The walk visits the scene down to a
depth of 16 (2189 actors with five windows open on the machine this was measured on, 3.6ms a call), so
it runs only while the mounted set is smaller than the window's preview set can be (one, or the
workspace count for a window on all workspaces): a complete set costs no walk, and a preview built
after the pass is topped up on the next reconcile while the set is short. Beyond that the entry
that follows re-resolves it.
The clone paints the shadow's baked 8-slice mesh, so scaling it is a texture sample, not a
re-blur. It monkey-patches nothing: the allocation is a Clutter vfunc, not a GJS signal handler
recomputing matrices per frame, and the clone is a plain scene-graph child of the preview.
