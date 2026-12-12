<!-- audience: developer -->
# The resize band

How a decorated window's edge becomes draggable outside the handle its client draws, and what that
costs.

The decoration is not the only thing a non-Adwaita window gets wrong: its resize band is
narrower too. A native window answers a drag in the strip hugging its body - GTK4 floors its
input region at `RESIZE_HANDLE_SIZE 12` (`vendor/gtk/gtkwindow.c`, from which our copy of the
rule is generated), GTK3 takes its grip from the theme's decoration node - margin + border
+ padding, a number the theme sets and GTK does not fix (10px with adw-gtk3 as installed here) - so
that strip is the handle every native window offers.
A window whose own band is 4px wide, or absent, is resizable but awkward to grab.

So a window we decorate also gets a **resize band**: four transparent, reactive strips around
its body, exactly filling the 12px ring the frame grows. The top and bottom strips span the
full width, so the outward corners belong to them; the left and right fill the middle height.
The geometry is pure (`lib/resizeBand.js`); the actor that applies it lives in
`lib/resizeBandActor.js`. The strips only decide where an event lands - the direction is
resolved from the pointer, not from which strip was entered.

**A press on the band is a click on that window.** A native window's edge lies inside its own
input region, so the press that starts a resize reaches Mutter, whose click path focuses the window
and raises it unless `raise-on-click` is off (`meta_window_handle_ungrabbed_event()`). The band is a
sibling actor, so that press never reaches Mutter and both halves of the click have to be given
here. Without the focus, a resize of an unfocused window ran its first passes in the backdrop style,
and the window could visibly change shape before the grab caught up.

**Hovering the band focuses but does not raise.** In `sloppy` and `mouse` focus modes Mutter keeps
the pointer's window from the surface under the pointer, so a strip - an `St.Widget`, not a surface -
would lose that window's focus; the strip gives it back on `enter-event`. `auto-raise` cannot come
back with it: Mutter queues it inside its own focus bookkeeping through
`meta_display_queue_autoraise_callback()`, which is private (`display-private.h`), and no display
method replaces it (measured: no `raise`-matching method on `global.display`). The only route left is
a timer of our own with Mutter's two rules to reproduce and three cancellation points, for a feature
that needs a non-default focus mode *and* a non-default preference.

**The band is exactly GTK's input region.** `update_realized_window_properties`
(`vendor/gtk/gtkwindow.c`) builds a CSD window's input region as the border box grown by
`RESIZE_HANDLE_SIZE 12` on every side, and clicks outside it go through - so 12px out from
the body is as far as a band can reach, and as far as a pointer is delivered at all. Both it
and `RESIZE_HANDLE_CORNER_SIZE` are generated from `vendor/gtk/gtkwindow.c`
(`tools/gen-gtk.mjs`), so upstream drift fails `pnpm run check:style`; `research/gtk` is only
an uncommitted clone for reading.

**How a point becomes a direction.** The resolver follows GTK's own
`get_edge_for_coordinates()` order: the four side bands are tried west, east, north, south, and
inside each the corners come before that side's edge, first match wins. That order is what a
narrow window turns on - on a side shorter than two corner reaches, the earlier band takes the
overlap instead of the two halves meeting at the middle, exactly as GTK does. GTK's corner
reach extends 24px *along* each edge beside it, but the resolver only classifies the ring
outside the body: spending that reach *into the frame* would claim the client's own surface (the
titlebar drag, the window buttons, the tab strip), and the input region stops 12px out, so
there is no room outward either. The four strips tile that ring disjointly, so a point is
delivered to exactly one handler and resolved to exactly one direction.

**Two deliberate differences from GTK.**
1. GTK's resolver also reads a pointer inside the body, within a rounded corner's box, as that
corner. That surface is the client's, so our resolver answers nothing there and the ring is the
whole of its domain; on the ring itself the classification is GTK's, strict inequalities included.
2. Where an axis is constrained (a tile against the monitor edge), GTK drops grabs near the
corners along the divider. We extend straight-edge behaviour through those corner regions, so the
full divider stays grabbable. Suppressing the strips on a constrained edge is **not** a deviation -
GTK suppresses that edge too (*Which edges get one*, below); only the corner behaviour at the end
of the divider is ours.

Three things about the extent:

- **It hugs the body, not the shadow.** The band is `frame_rect` grown by 12px, so a window
  that declares no margin gets 12px of the desktop, and one with a 25px shadow gets the inner
  12px of that ring - exactly the strip its toolkit would have claimed. Making the *visible*
  shadow grabbable is a different proposal, and it was rejected: the gain over 12px is small,
  the swallowed clicks are not, and Mutter moved the other way on purpose
  ([decoration-alignment.md](decoration-alignment.md) has the measurements and the issues).
- **It is logical px at every scale.** `frame_rect` and actor coordinates are both stage
  (logical) units and GTK's 12 is logical too, so the monitor scale cancels out. It is passed
  into the geometry so a caller that cannot report a positive one gets no band, never as a
  multiplier.
- **It is clipped to the monitor.** A region that falls off the screen is dropped, so a window
  flush against the edge adds nothing there.

Who gets one is a different question from what is drawn: the resize
axis is independent of the decoration or the tiling - a rule that reverses only the resize axis is valid, and a
tile match takes the shadow but never the resize band. A window gets one when it is a
decoratable kind, is resizable, is not maximized or fullscreen, is not already the client's
own to size (only a GTK4 client can be *shown* to own a native-width handle - a plain GTK4
client is told from a GTK3 one by `libgtk-4.so` in its maps, libadwaita or not - and then the
band is skipped when its ring reaches 12px), and is not an SSD window (mutter-x11-frames drew that frame and the client
that owns it runs the grab from the invisible border). Reversing the axis is the only lever,
and it is bidirectional: it adds a band where the reading left the window without one, and
retracts the one the reading drew. A bare window with no ring gets
the desktop around it by default; opting out is one reversal away.
**Which edges get one is Mutter's call, read from the window's state.** Mutter publishes a
per-edge constraint - Wayland's xdg-shell tiled states, X11's `_GTK_EDGE_CONSTRAINTS` - and an
edge fixed against the monitor is the one GTK refuses to resize, so it gets no strip. We read
the two maximize flags and nothing else - not the geometry: a window the user merely placed
flush against the work area is not tiled, and calling it tiled would both take away a band it
can still use and hand the style layer a tile look it never had. The one constraint the flags
cannot carry is the lateral edge of a half tile, which Mutter fixes out of the tile mode GJS
cannot read; it is left unconstrained, and safely so - that edge is the outer one, so its strip
falls off the monitor or under the panel or dock that pushed the work area in, and neither is
ours to pick. It also keeps the strip this whole change exists for: the central divider stays
grabbable to the end of the frame.

That last condition reads the client, because the declared ring does not mean the same thing
everywhere. It is a *shadow* for a CSD window and a *handle* only where Mutter's own frame draws
it: for X11 SSD it is the invisible border `mutter-x11-frames` grabs, but on the client side GTK3
computes `_GTK_FRAME_EXTENTS` as `max(box-shadow, decoration margin) + border + padding`
(`get_shadow_width`, gtk-3-24 `gtk/gtkwindow.c`) while the handle it actually offers is just
`margin + border + padding` (`update_realized_window_properties`, same file) - the margin being,
in GTK3's own words, *"the margin size, which we use for resize grips"*. Any theme's shadow inflates
that: adw-gtk3 as installed here declares a 24/21/24/27px ring around a 10px grip, and the numbers are
the theme's throughout - GTK fixes no constant on this side - so a rule that reads margins reads a
shadow as a handle and leaves a window like Firefox's alone with a 10px grip. Only GTK4 escapes this:
there the
handle is the constant, so the ring is sufficient evidence - and only there. A plain GTK4 client is
identifiable as one without libadwaita: `libgtk-4.so` in its maps is the evidence, so a ring of at
least 12px on the narrowest side of each axis is a native handle and the band is skipped; a flat
GTK4 window declares no ring and keeps the band as before. The ring is read per side, the
narrowest of the two, and not as the average of a two-sided total: a
0,24 ring averages 12 but has no margin on one side. The source is the same reading the shadow axis
uses (the margin over `buffer_rect - frame_rect`), not a second path; only the per-axis
aggregation differs (the band takes the narrowest side, the shadow axis the
widest, because the two ask different questions).
Below the minimum, at least 24 px on each axis (twice the 12px band; the frame's width and
height, not a per-side margin) - the bound that keeps the ring itself placeable, see below - and a
1×1 helper is not a window.

**What it costs.** Measured by reversing the resize axis against the heuristic on the same window
in a nested session
(`pnpm run test:perf`'s band phase; the shell's CPU read from schedstat nanoseconds): no idle
CPU at all, because a window that does not move neither re-allocates nor gets picked; 6.4 KB
resident per window; and about 34 us of shell CPU per resize step per window, measured over ten
windows at once since one window's share sits inside that comparison's noise. Pointer motion adds
a microsecond or two per window for the pick traversal. For the ten or so windows a desktop has,
that is tens of KB and well under one percent of a core while one of them is dragged.

What used to be a knowingly-not-1:1 case is settled for plain GTK4 and remains only where the
evidence genuinely runs out. A plain GTK4 client need not map libadwaita to be told from a GTK3
one: `libgtk-4.so` in `/proc/<pid>/maps` identifies it, so when it declares a ring at least 12px
wide on the narrowest side of each axis the band is skipped rather than drawn on top of the
native-width handle GTK4 already offers - and where it declares no ring (a flat window) the band
logic is unchanged and it keeps ours. Both halves are pinned: the main client in
`tools/test-e2e.sh` (`e2e-client.py --decorated`) asserts no band is attached, and §(e)'s GTK3
ring window asserts the opposite. A GTK3 client's ring still cannot prove its handle (its theme's
shadow inflates the extents), so it keeps our band - the same width and the same action, but ours
rather than the client's; the alternative would be to skip the band for every client whose toolkit
we cannot name, which is the Firefox PiP bug this rule exists to fix.

**A strip is an ordinary pick, and the window in front of it keeps the press.** The band is inserted
immediately above its own window actor and re-pinned there whenever Mutter restacks, so a window in
front of it draws - and picks - above it: a strip can only be pressed where its own window is the
topmost surface. Measured in a nested session with one client in front of another,
`global.window_group` runs `WIN(lower)`, `BAND(lower)`, `WIN(upper)`, `BAND(upper)`.

That is what keeps the press unambiguous. The topmost surface under a strip is the strip's own window,
so the Wayland pointer focus reaches that window's own client - which may answer with its own handle
where its input region covers the point, since a GTK4 client's grip is the same 12px ring - and the
compositor only then delivers the event to the shell actor whose strip it is:
`meta_wayland_compositor_handle_event()` runs inside `meta_display_handle_event()`, which Clutter
calls as an event *filter* (`research/mutter/src/core/events.c`), before the event reaches any actor.
Both paths resolve the edge the pointer is on, so whichever one ends up driving Mutter's grab, the user
gets the resize they aimed at, and a click can never reach a window they are not looking at. An earlier
build held the pointer with `clutter_stage_grab()` while it was on a strip; that existed to keep a
press from reaching a window *under* the ring, which was only possible while the band could reach past
its own window's surface.

**A bare window gets the desktop around it, by default.** The band is the inner edge of the
margin a client declares for its own shadow where one exists - that strip is inside the window's
own surface, so a press there lands on ground the client itself would use. A window that declares
no margin (an undecorated toplevel, a video popup) gets the 12px of the desktop around its body
instead: that is the tradeoff the default accepts, because a resizable window with no grabbable
edge is the worse outcome, and opting out is one rule reversal away. A strip can still
only be pressed where its own window is topmost (above), so the neighbour's clicks are safe
wherever the neighbour covers; the exposed cost is desktop pixels answering a resize.

The known imprecise case is the fixed-ratio client: measured on the Firefox video popup,
`move_resize_frame(true, ...)` at 403/443/493/553 logical px leaves it at 373x280 (4:3) every time.
A client that keeps an aspect ratio cannot be tracked by a compositor-driven drag - the
compositor proposes the size the pointer implies for the dragged edge, the client re-derives the
other dimension, and the two drift apart. Wayland offers no ratio to read (`xdg_toplevel` carries
minimum and maximum sizes, not an aspect), so no amount of care in the drag path fixes it, while the
client's own handle has the ratio and tracks the pointer exactly. That kind reverses the resize axis.

**Why the size floor is 24, and why it says nothing native.** The floor is not a tiling limit: the
strips are half-open and the top and bottom take the full width, so they tile at
10×10 as well as at 400×400 (34×12, 12×10, 34×12, 12×10). It is a decision about size: below twice
the band's thickness the ring is larger than the window it surrounds, so a 1×1 helper surface - the
clipboard target this extension does meet - would take clicks twelve pixels out in every direction.
GTK's region costs it nothing because GTK framed the window itself; we do not know who did. The
floor also sits below the decoration's (`MIN_DECORABLE_SIZE`, twice the radius), so a window too
small to decorate can still be resized. It is **not** a native boundary. GTK's input region is the
body grown by `RESIZE_HANDLE_SIZE 12` on every side whatever the window size is
(`update_realized_window_properties`, `vendor/gtk/gtkwindow.c`), so a native window of 24×24 - or
10×8 - still has a full grab ring, and ours draws one from 24×24 up. The earlier floor of 48px -
twice the GTK corner reach of 24px - existed only because the symmetric partition could not
reproduce GTK's first-match order on a short side; the direction resolver does, so that floor is
gone.

## It is the persistent thing that takes clicks

Outside the window picker, everything else is `reactive: false`: the shadow is painted,
never picked, and until now "we never participate in hit testing" was true of the whole
extension. It is not true of the band. Its four children are reactive, and it is inserted
above its own window actor but below every other window and below shell chrome, because it
lives in `global.window_group`, which `Main.layoutManager.uiGroup` keeps under the panel and
the overview. The picker's full-stage overlay (`lib/inspector.js`) is the other exception: it
is `reactive: true`, takes `button-press-event` under a `pushModal` grab and sets a crosshair
cursor, but only while a pick is running; the band takes clicks for as long as it exists.

The cost is the ring the client does not cover. Inside the window's own surface those clicks
were the client's to begin with, so a band as wide as the toolkit's changes nothing there;
outside it, in the pixels that were **click-through on purpose**, a press now starts a resize
and never reaches what is under the cursor - typically a click on a desktop icon or on the
window behind, a few pixels outside the body. That is the trade the default accepts; reversing
the resize axis on the kind opts out of it.

## What the band cannot fix

The band is ours only from the frame outward. Inside the frame body the client's own hit
region and cursor still win, so where the client draws a different cursor family at its own
edge - WeChat's diagonal double-arrow is the measured example - crossing the frame boundary
still changes the cursor, from the client's inward region to our 12px outward one. Owning that
inner boundary would mean taking the client's whole border band over, and that band is also its
titlebar drag surface and, on Chromium and GTK, its tab strip and window buttons; taking it
breaks them. The mismatch is left where it is.
