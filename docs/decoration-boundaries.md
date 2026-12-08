<!-- audience: developer -->
# Known boundaries, and which style applies

The cases this model cannot read or classify, and the style a window state selects from them.

## Known boundaries

**Message dialogs.** libadwaita gives `.dialog.message` and `.messagedialog` a lighter shadow than a
normal window - `0 0 14px 2px` at 3% and `0 0 5px 2px` at 10%, against `14px 5px` at 15% for
`window.csd` - and a larger corner: `$alert_radius` is 18px, where a window uses `--window-radius`,
which is 15px here. We cannot tell a message dialog from any other dialog: it is a GTK style class,
set inside the client, and the compositor sees only `Meta.WindowType`. The choice is therefore
between drawing the normal window shadow and radius for every dialog - what happens today - and
guessing from the window type, which would be wrong for the dialogs that are not message dialogs.
The guess is worse than the divergence, and the radius is what makes it so: a shadow at 3% instead
of 15% reads as a slightly softer edge, while 18px instead of 15px cuts three pixels off every
corner of a window that was not drawn for it. The dialogs such a rule would reach are not libadwaita
windows to begin with - they come from Qt, Electron or GTK3, which never used these values - so the
guess would trade a visible risk for an invisible gain. A dialog of a real libadwaita application is
not affected either way: the Adwaita-look probe exempts the process.

**Mutter's X11 shadow.** A bare XWayland window whose buffer is opaque (RGB) keeps the shadow
Mutter paints for it, which is what happens to a client that draws its own frame without declaring
`_GTK_FRAME_EXTENTS` (Electron under XWayland). That shadow is out of our reach: the compositor
draws it outside the window square, GJS cannot clear it, and adding ours would put two where there
is one. Its visible cost is the focus transition: Mutter holds a focused and an unfocused shadow
and swaps the two objects without easing, so such a window drops its halo in a single step where
every window we decorate fades. This is one of the three readings of a bare X11 window
(`decoration-mechanics.md` § Where we deliberately differ from Mutter): the other two are an RGBA
buffer, where Mutter abstained and the shadow is ours, and an unreadable one, where neither axis
is drawn. A rule still corrects the RGB case per window by reversing the shadow axis, which draws
ours on top - a double shadow, and what a user who wants the focus fade is asking for. The corners
remain ours in that case: a square shadow beside a rounded body is the mismatch this entry
records.

**That shadow also stays put through a resize, and the ring it leaves is what the user sees.** While an
interactive resize is in flight, Mutter **freezes** the X11 window actor, and both paths that would ask
for a repaint return before they queue one: `invalidate_shadow()` returns on
`meta_window_actor_is_frozen()` ahead of its `clutter_actor_queue_redraw()` and
`clutter_actor_invalidate_paint_volume()`, and `meta_window_actor_x11_update_shape()` returns there
too. With no queued redraw, Clutter never adds the previous and the current extent to the damage
(`add_actor_to_redraw_clip()`, `clutter-actor.c`, runs only `if (priv->needs_redraw)`), so the band
outside the new actor box keeps what it had: the edge and the halo of the size the drag started at.

Measured on the machine that reported it: the band stands at the pre-drag rectangle for the whole
drag, sits outside the body, reads as a pale outline over a light desktop, and vanishes on release,
when the thaw runs `handle_updates()` -> `invalidate_shadow()` and the old ∪ new extent is repainted
once. A screenshot or a screen recording cannot capture it: both paint the whole stage into their own
framebuffer, and `clutter_stage_paint_to_framebuffer()` sets the requested rectangle as the redraw
clip, so a full repaint is all they ever see. An on-screen photograph is the evidence.

The attribution was measured rather than assumed, on the two windows that reported it: both answer
`hasRing=false`, `bufferAlpha=false`, `hasSsd=false` with `clientType=x11`, which is the bare opaque
case `bareX11ShadowOwner()` puts on Mutter, and the pick reply then reads `shadowWidth: unavailable`
and `shadowCast: unavailable` - no shadow actor of ours is attached. So a wrong halo during a resize
on such a window is not this extension's to fix, and the convincing lever remains the one above
(reverse the shadow axis, at the cost of two halos). What the extension owns on those windows is the
clip - its cut, its radius and the ring band it erases - which are resolved on the geometry clock
(`decoration-painting.md`).

**Why that question is X11-only.** Every gate above comes from one function, `has_shadow()` in
`compositor/meta-window-actor-x11.c`: it refuses maximized and fullscreen windows, tile matches,
windows behind a frames client, **non-opaque (ARGB32) buffers** - "we can't easily generate shadows
for them" - windows that declare custom frame extents ("that likely means that it is drawing a shadow
itself"), and shaped windows, and answers yes for everything else. Two of those are this reading's
own: the alpha channel is how the ARGB32 gate is consulted, and the declared extent is how
`has_custom_frame_extents` is. The Wayland actor has no shadow machinery at all
(`compositor/meta-window-actor-wayland.c` mentions none), because a Wayland window's shadow is either
the client's own, painted inside its buffer, or absent. So "who paints this window's shadow" has no
answer to compare against off X11.

**An ARGB32 window that declares its whole surface opaque.** `_NET_WM_OPAQUE_REGION` is not
readable from GJS, so the buffer's alpha channel is as close as the reading gets: a window can
carry alpha and still declare every pixel opaque, and Mutter then passes its non-opaque gate and
paints a shadow for a window we have already given ours. The double shadow is narrow (the two
differ only outside the body), and the state is correctable - the reading says RGBA, so reversing
the shadow axis retracts ours and leaves Mutter's - which is what *Cover what a rule can correct*
is for (`decoration-model.md`). The X shape is the same kind of gap with no reading at all: a
shaped window can pass every gate we can see and still get a shadow from Mutter for pixels it does
not own.

**Solid CSD.** `window.solid-csd` gets an inset border rather than a shadow, and the reason is
stronger than "the class belongs to the client": the class is not reachable in this session at all.
GTK4 adds it in `gtk_window_enable_csd()` (`vendor/gtk/gtkwindow.c`), in the branch opposite `.csd`,
gated on `gtk_window_is_composited()` - which is `gdk_display_is_rgba() &&
gdk_display_is_composited()`. A display fails that gate by having no alpha, or by having no
compositing manager owning `_NET_WM_CM_S0` on the root window, and neither can happen under Mutter:
Wayland is always alpha and always composited, and on X11 Mutter itself owns that selection, while
alpha is a property of the display rather than of a window. The solid branch is dead code for every
window this extension manages, so there is nothing to detect and nothing to approximate.

**Flat windows lose their outermost pixel.** A window that declares no margin is clipped, and its
shadow's cutout placed, one pixel inside every edge (`flatSafeInsets`). The clip and the shadow's
cutout move together: insetting the clip alone would leave the shadow's hole a pixel wider than the
body it frames, a transparent hairline around the window. The crop buys the 1px stroke a client may
paint along its buffer edge, which would otherwise show outside our corners (issue #129), and costs
the outer pixel of the window's own content - invisible at that magnitude on ordinary themes, and if
it ever is not, the way out is a switch rather than a different default.


What this model cannot do, stated rather than papered over. Most of these follow from
the reading being one-sided; the last is simply not verified yet.

- **A client that draws its own decoration inside its surface without declaring a
  margin** cannot be told apart from one that draws none. Nothing in the window's
  geometry or in Mutter distinguishes them, so the baseline adds our decoration next
  to theirs. Reversing the shadow axis is the only remedy.
- **A declared ring that is padding rather than a shadow** reads as a ring, and a
  shadow-on reversal - or the automatic takeover - clears it along with the corners. If the client painted
  something in there, that something goes too. The client's own declaration is the only
  evidence there is, and it says the ring is decoration.
- **Extents of all zeros read as a bare window.** Mutter sets `has_custom_frame_extents`
  for the property alone, zeros included (GTK4 writes `0,0,0,0` whenever the surface has
  a client shadow but no extents to declare, e.g. while maximized), and our margin is
  then 0x0. On XWayland that lands in the bare case, where the buffer's alpha decides the
  three outcomes: an opaque RGB buffer leaves Mutter's own shadow in place (our corners, no
  shadow of ours), an RGBA buffer takes ours, and an unreadable one declines both axes.
- **A client whose own corners are larger than ours** keeps a sliver of its shadow
  just inside our arc, where clearing cannot reach: erasing it would need its measured
  corner radius, which we do not have.
- **A window whose body cannot be placed inside its buffer is rounded as a flat one.** The
  margin reading answers null when the frame does not fit inside the buffer at all, and a null
  reading is read as *flat*: the clip is attached at `flatSafeInsets(scale)` instead of at a ring
  the window never declared, so the ring is never cut where it cannot be placed and the corners
  are still ours, one logical px inside. The guess is deliberate rather than a leftover: in the
  desktop state a wrong one is recoverable, because a rule can correct the axes it names for that
  kind, so the choice is to read the margin as the case that is most often behind an unreadable
  one - a client that painted to the actor edge - and keep the corners, rather than leave the
  window square. While the ring itself is unreadable, the rule that corrects it is the one
  captured in that state (`decoration-mechanics.md` § Rounding a window takes its shadow over). A
  rect read that throws is caught where the inputs are gathered and the window is skipped instead
  - a different outcome. A framed XWayland window is not that case: Mutter sets
  `buffer_rect = frame->rect`, and `frame->rect` is the frame grown by the frame's **invisible
  borders**
  (`window-x11.c`, `meta-x11-frame.c`), so the insets are that border width (≥ 0) and the body
  lands exactly on `frame_rect`. Measured in the nested session on a GTK3 SSD window: frame
  500×437, buffer 550×487, insets 25 on each side, and the surface child the clip attaches to is
  buffer-sized (550×487) - the clip cuts the frame rect, not the client surface, so it is not new
  harm. It no longer consults any actor size: the body is placed against the actor's live size at
  paint time, so a resize cannot turn this into "no body" for a frame. A window that *declared* a
  ring gets no shadow in a pass without a clip (clearing a ring with no clip defers it). Tiled
  windows reach a square-corner-with-shadow look on purpose (the tiled style has radius 0 and no
  outline, *Which style applies*), as does `prefer-crisp-text` on a fractional monitor and a
  reversed shadow axis.
- **A tiled window whose client keeps its own shadow keeps it.** Tiling only ever
  drops the shadow we would draw. The tiled style is the case that is not a shadow: it draws the 1px
  ring itself, so the client's ring is cleared for ours to replace rather than stack on top - and only
  when we are in fact drawing one, so an SSD frame or a window that does not allow resizing keeps its
  own.
- **XWayland with HiDPI: the units of the margin reading are unverified.** On Wayland the
  margin is already in logical px and answers "declared or not" directly
  (`decoration-mechanics.md` § The margins, and the scale question); whether an XWayland window on
  a scaled monitor reads the same way has not been checked.

## What is not introspectable at all

`has_shadow()` also gates on ARGB32 windows, shaped windows, and `has_custom_frame_extents`. Two
of the three are read here in their own terms: `has_custom_frame_extents` is the declared ring
(`decoration-mechanics.md` § Rounding a window takes its shadow over), and ARGB32 shows as the
compositing buffer's alpha channel (`decoration-mechanics.md` § Where we deliberately differ from
Mutter), which is what splits a bare X11 window's shadow between Mutter and us. What stays
unreachable is the opaque region that can make an ARGB32 window opaque again, and the X shape, a
window that is not the rectangle it appears to be; both are recorded under *Known boundaries*.

`_KDE_NET_WM_WINDOW_TYPE_OVERRIDE` is the same kind of gap on the type axis. A KDE client uses it to
ask for a popup that is still a managed toplevel, and the shell never sees it: Mutter's X11 property
reader keeps only the **first atom it recognises** from `_NET_WM_WINDOW_TYPE`
(`src/x11/window-props.c:285`) and the KDE atom is not on that list, so a window carrying it beside
`_NET_WM_WINDOW_TYPE_NORMAL` arrives as `NORMAL` (`recalc_window_type`, `src/x11/window-x11.c`).
Supporting it would mean exposing the raw atom list; mapping the one atom onto
`META_WINDOW_OVERRIDE_OTHER` is not, because that would hide the other atoms and hand every window
that names it a type it did not ask for.

## Which style applies

`style.js` turns a window state into the parameters we draw, tracking libadwaita's
`window.csd` so a decorated window looks like a native one. The precedence mirrors
libadwaita's own CSS selectors:

    fullscreen > maximized > tiled > focused | backdrop

The result is the resolved style: the corner radius, up to three shadow layers, and the outline
libadwaita paints around a decorated window - plus, since a style change is not always a shadow
change, whether that change animates and whether the window is drawing the tiled ring. The style
resolver in `src/lib/style.js` is what returns it and `tools/gen-style.mjs` is where its fields come from. Fullscreen and maximized windows get neither outline nor
shadows - they are flush with the screen edge, where a shadow would be a line on it.
Tiled windows drop the outline and rounded corners (radius 0); while anything of ours is drawn
there - the clip that carries the outline, the shadow, or the band - the 1px tiled ring is drawn on
every edge, so the client's own ring is cleared for ours to replace. A tile match only drops the
shadow decision, never the ring we draw; a rule that reverses the corners (and a tile match that
takes the shadow) can leave nothing to draw, and then the client's ring is left alone.
High contrast - upstream's `@media (prefers-contrast: more)` - replaces the shadow set
and deepens the outline from 7% to 30%.
Flat ringless windows (`hasRing=false`, `ring.clear=false`, such as WeChat) apply a device-derived safe inward inset (`flatSafeInsets`: `ceil(scale)` device px for the 1px client border plus one spare device px on fractional scales, exactly `FLAT_SAFE_INSET` at integer scales) to excise client-drawn rectangular borders outside the clip body. With the client's rigid rectangular stroke excised, the window receives the native Adwaita inner white outline and box shadow across its entire perimeter, eliminating double-line stroke artifacts, corner seam gaps, and cut-point white fringes.

## How a style change is drawn

Only the backdrop state animates, because that is the only state where libadwaita declares a
transition; whether a change animates is generated from that declaration by `tools/gen-style.mjs`, and
`tests/style.test.js` asserts the asymmetry. It is also gated on `org.gnome.desktop.interface
enable-animations`: GTK hands a CSS transition no frame clock when animations are off, so a native
window changes its shadow in one frame there, and a blend of ours would be the only thing still
moving.


A change is cross-faded over 200ms with CSS `ease-out`, which is what the source of these
numbers does: libadwaita's backdrop rule declares `transition: box-shadow
$backdrop_transition`, and `$backdrop_transition` is `200ms ease-out`.

Upstream also makes the *biggest* shadow layer **transparent** in the backdrop state, with
the comment "to enforce that the shadow extents don't change when we go to backdrop, to
prevent jumping windows". That is why the backdrop set looks like it loses its shadow:
the visible one becomes the smaller remaining layer, and the reserved space stays put. Our
padding is fixed for the same reason, so a change never resizes the shadow.

Mutter's own window shadows behave differently, and the difference is worth knowing
because it is not the model we follow: `default_shadow_classes[]`
(`src/x11/meta-shadow-factory.c`) gives a normal window `{radius 10, opacity 128}` focused
and `{radius 8, opacity 64}` unfocused, so its unfocused shadow only weakens and tightens.
It keeps both cached and swaps between them with no transition, and recomputes lazily when
the window shape or focus changes.

Two things that look like shortcuts are not, and it saves time to know why:

- **St's CSS transitions animate a widget's theme node, not a window's shadow.** The shell's
  CSS engine parses `transition-duration` and cross-fades an St widget's old and new node paint
  through `StThemeNodeTransition`, but our shadow is a Cogl actor with no St theme node to
  animate, so the fade has to be driven from our own code.
- **St's `box-shadow` is a different blur, and no cheaper.** It is pre-rendered into a
  cached pipeline the way ours is (`_st_create_shadow_pipeline` in
  `st-theme-node-drawing.c`, painted through a `ClutterPipelineNode` in the same file), but
  the blurring is St's own, not GTK4's, and the shell's own theme uses it only on its own
  widgets, never for a window shadow.
  Drawing through it would give up the reason the shader was transpiled from GSK. It would
  not be faster either: both approaches blit a baked texture, and ours is baked once per
  *style* rather than per node, so a resize costs nothing at all.

The shader earns its place as a *bake* and not as a per-frame cost. The first version ran
it over the padded rectangle every frame, with an offscreen that size per window (8.6 MiB
at 1920x1080), which is what fidelity cost. Baking reduced it to one 145x145 buffer per
style for the whole session; what runs per frame is eight textured rectangles.
