<!-- audience: developer -->
# What each upstream call is for

Every row of the API table in [shell-compatibility.md](shell-compatibility.md) links here. The
version status in that table is derived from `tools/shell-api.json` and deliberately not repeated
below, with one exception: a section that explains a watershed has to say which line it happened on,
because "the signature changed" is not actionable on its own. Everything else - which versions share
which shape, what the declaration is - is the table's and the record's to state. A fact a machine
can extract should be extracted, because the four rows that used to state it by hand were wrong.

What is written here is the part nothing can derive - why the extension needs the call, and what to
watch for when a new GNOME line appears. Sections are named after the entry id in
`tools/shell-api.json`, and `tools/gen-shell-api.mjs --check` fails on a link to a section that
does not exist, so the two cannot drift apart silently.

## get_client_type

`win.get_client_type()` - returns `Meta.WindowClientType`. The only reliable way to tell a Wayland
client from an XWayland one, which decides whether an X11 frame is in the way.

## get_window_type

`win.get_window_type()` - returns `Meta.WindowType`. Gates the non-decoratable kinds (menus, popups,
docks) in the eligibility checks, the rule fingerprints and the inspector picker.

## is_maximized

`win.is_maximized()` - the canonical boolean query, read via optional chaining
`Boolean(win?.is_maximized?.())` so a host that lacks it answers false instead of throwing.

## is_fullscreen

`win.is_fullscreen()` - a fullscreen window has no frame to round, so this gates the decoration
decision before any geometry is computed.

## get_tile_match

`win.get_tile_match()` - the adjacent matching tile, or null. Two tiles that match each other are
not a maximize, and the decoration decision has to know the difference (it is transient state, so
it is deliberately not in the rule fingerprint).

## get_pid

`win.get_pid()` - the owning process id. Keys the per-process corner inference, and is the only
handle on the client when reading `/proc/<pid>/maps`.

## get_frame_rect

`win.get_frame_rect()` - the window body with the margin excluded; the rectangle the rounded clip
is derived from.

## get_buffer_rect

`win.get_buffer_rect()` - what the clip target is sized from. `buffer_rect - frame_rect` is the ring
the client drew its own shadow into, read per side and never invented where Mutter reports none.
The C prototype takes two parameters and carries no annotation, so a header read suggests GJS takes
two; it takes none and returns the rectangle.

## allows_resize

`win.allows_resize()` - whether the window offers a resize at all; gates the resize band.

## get_monitor

`win.get_monitor()` - the monitor the window is on. The clip scale and the band's bounds are
resolved per monitor, so this is read before either.

## begin_grab_op

`win.begin_grab_op()` - the 50-51 signature `(op, sprite, time, pos_hint)`. The extension calls it
behind a capability probe, so a line whose signature changes again gets no grab rather than a crash.

## get_compositor_private

`win.get_compositor_private()` - the window actor. The shadow actor and the resize band are
parented to `global.window_group` and pinned to this actor, while the clip is attached to it as an
effect, so this is the first thing a reconcile needs.

## is_hidden

`win.is_hidden()` - read together with `minimized` by the inspector picker, which skips windows the
user cannot see.

## is_attached_dialog

`win.is_attached_dialog()` - part of the picker's fingerprint: an attached dialog is not a window to
decorate on its own.

## get_transient_for

`win.get_transient_for()` - the same fingerprint: a window with a parent is treated as a dialog.

## located_on_workspace

`win.located_on_workspace()` - the picker lists only windows on the active workspace.

## is_on_all_workspaces

`win.is_on_all_workspaces()` - read before `located_on_workspace` in the picker's filter, so a
sticky window is not filtered out by the workspace it happens to report.

## decorated

`win.decorated` - the policy flag from `mwm_decorated` (default TRUE), not proof of a live frame.
The real frame test is `priv->frame != NULL` (`meta_window_x11_is_ssd`); consumed here as "has frame
decorations (SSD)".

## maximized_vertically

`win.maximized_vertically` - read as a pair with the horizontal flag by the tile check. Mutter gives
every tile mode except `META_TILE_MAXIMIZED` the `META_MAXIMIZE_VERTICAL` flag, so one flag alone is
a half tile.

## maximized_horizontally

`win.maximized_horizontally` - the other half of that pair.

## minimized

`win.minimized` - the picker skips minimized windows.

## get_monitor_geometry

`global.display.get_monitor_geometry(i)` - the monitor rectangle the band is clipped to.

## get_monitor_scale

`global.display.get_monitor_scale(i)` - fractional, so it is not an integer. Called through optional
chaining, and the only place the extension asks for a scale.

## get_n_monitors

`global.display.get_n_monitors()` - bounds the monitor-index checks the extension makes before it resolves a monitor's scale or bounds.

## get_tab_list

`global.display.get_tab_list()` - the window list the manager reconciles against
(`Meta.TabList.NORMAL_ALL`), so a window that never emits a map signal is still picked up.

## get_monitor_manager

`global.backend.get_monitor_manager()` - read for the monitor layout, through optional chaining.

## set_cursor_type

`actor.set_cursor_type()` - the per-actor cursor the resize band sets for each edge. Resolved by
capability in `platform/actorCursor.js`, so an actor that lacks the method gets no cursor rather
than a throw.

## set_child_above_sibling

`global.window_group.set_child_above_sibling()` - re-pins the band above its window actor on the
`restacked` signal.

## set_child_below_sibling

`global.window_group.set_child_below_sibling()` - re-pins the shadow below its window actor, in the
same place.

## actor_get_paint_volume

`actor.get_paint_volume()` - the local paint-volume box Clutter enlarges for an offscreen effect.
The clip reads its extent per paint because the paint volume can carry a fractional edge the actor
allocation does not: a 1119x653 surface at 4/3 has a 653.25 logical px tall paint volume, and that
quarter px moves Clutter's `fbo_offset` by one logical pixel. The body frame still comes from the
actor allocation; only the shader box follows this box.

## paint_volume_get_width

`paintVolume.get_width()` - the local width of the actor's paint volume, used to lay out the clip
shader in the FBO Clutter allocated.

## paint_volume_get_height

`paintVolume.get_height()` - the local height of the actor's paint volume; its fractional value is
what shifts the enlarged box's near edge relative to the integer allocation.

## actor_get_transform

`actor.get_transform()` - reads back the transform Clutter cached on an actor. The extension calls
it in `platform/windowPhase.js` (`getAppliedSubpixelPhase`) as the subpixel phase source on the clip's
container path: the clip's target carries the phase in its own transform and the shadow reads the
same transform back, while the mirrored `getWindowSubpixelOffset` is the fallback. The pick reply
shows the applied phase beside the mirror, which `docs/decoration-painting.md` records. The C
prototype's out-parameter is a `Graphene.Matrix`, which GJS returns, so the call takes no argument;
the accessors used to read it (`get_x_translation`, `get_y_translation`, `get_x_scale`, `get_y_scale`)
are Graphene's, not Mutter's, and are deliberately not recorded in `tools/shell-api.json`.

## bind_constraint_new

`new Clutter.BindConstraint()` - binds the resize band to the window actor's position and size, so
its geometry follows a resize without a JS tick. The shadow binds all four coordinates, X and Y at
`-SHADOW_PAD` and width and height at twice it, and its position on top of that base has to account
for the actor's scale and pivot, which a fixed offset cannot (see `shadowLayoutPosition` in
`effects/shadowGeometry.js`).

## actor_meta_set_enabled

`effect.set_enabled()` - the offscreen-pass toggle a `Clutter.ActorMeta` effect exposes. A real
method (`clutter_actor_meta_set_enabled`), not something GJS derives from the property of the same
name; the effect inherits it from `Clutter.ActorMeta`. Inside the clip effect the write happens in one
place only, `_applyEnabled()`, which writes the verdict the enablement machine merges from three reasons -
the paint's own suspension, the allocation clock's area verdict, and whether the overview wants the clip
at all - and
`tools/check-effect-writers.mjs` fails on any other write in that file. `lib/targetRebuild.js` is the
second site and a different kind: it turns the flag off and back on to free an offscreen target's
allocated density, which is why those two writes are the mechanism, and then ends on the merge rather
than replaying the value it found.

## actor_meta_enabled

`Clutter.ActorMeta:enabled` - the property behind that method. `clutter-effect.c` points the vfunc
`clutter_effect_set_enabled` at its setter, which is the symbol an earlier version of this table
cited as if it were the API. The extension calls the method, and reads the property back in the
diagnostics view (`clipEnabled`), where it is the clip's live state rather than what we last asked
for.

## actor_meta_get_actor

`effect.get_actor()` - the actor the effect is attached to. `Clutter.Effect` extends
`Clutter.ActorMeta`, which is where the accessor lives.

## offscreen_effect_paint_target

`Clutter.OffscreenEffect:vfunc_paint_target()` - the hook the clip effect reads the live actor
size in. It inherits the slot through `Shell.GLSLEffect` (50) or `Clutter.ShaderEffect` (51),
both offscreen effects. The shell's own `FadeEffect` (`messageList.js`) uses the same hook.

## clutter_set_uniform_float

`effect.set_uniform_float()` - the extension inherits
it rather than reimplementing it: going through `set_uniform_value` would drop vector components.

## cogl_pipeline_set_uniform_float

`pipeline.set_uniform_float()` - uploads the shadow's uniforms on the Cogl pipeline. GJS exposes two
signatures for it, so the extension probes which one the host provides.

## cogl_snippet_new

`Cogl.Snippet.new()` - creates the GLSL snippets the shadow bake and the runtime mask attach to
their Cogl pipelines. The runtime snippets are created once per session and shared by every shadow
pipeline, because creating one per pipeline triggers Cogl's program-count warning and a measurable
paint regression. The modern shader base class constructs its static snippet the same way.

## cogl_snippet_hook

`Cogl.SnippetHook` - the hook points a snippet can attach to. The shadow uses `VERTEX` for the
inverse-modelview varying and `FRAGMENT` for the body mask and colour composite; the clip effect and
the bake use `FRAGMENT` as well.

## cogl_pipeline_add_snippet

`pipeline.add_snippet()` - attaches a snippet to a Cogl pipeline, which is how the shadow adds its
vertex and fragment runtime stages to a copy of the baked texture pipeline.

## cogl_pipeline_get_uniform_location

`pipeline.get_uniform_location()` - resolves a uniform name to the integer location Cogl's uniform
setters take. The runtime shadow resolves its locations once when each pipeline is built, so the
paint path never looks a name up again.

## cogl_pipeline_set_uniform_matrix

`pipeline.set_uniform_matrix()` - uploads the inverse modelview matrix the shadow vertex snippet
uses to turn `cogl_position_in` back into actor-local coordinates. The value is the sixteen-float
array Graphene produces, column-major with transpose false. GJS wraps the call with and without
its `count` parameter across host builds, so the extension probes the signature once the way it
does for `set_uniform_float`.

## cogl_framebuffer_get_modelview_matrix

`framebuffer.get_modelview_matrix()` - reads the current modelview matrix while the shadow paints.
The vertex snippet receives modelview-space positions, so the inverse of this matrix maps them back
to the shadow actor's local coordinates. The C out-parameter becomes a `Graphene.Matrix` return in
GJS; its `inverse()` and `to_float()` methods are Graphene's rather than Mutter's, so they are
asserted in `tools/gjs-surface.js` and deliberately not recorded in `tools/shell-api.json`. A
singular matrix leaves the identity fallback in place.

## cogl_pixel_format

`Cogl.PixelFormat` - the mask builder's `A_8`, the single-channel layout Mutter's own mask slot
expects.

## clutter_cursor_type

`Clutter.CursorType` - the cursor `Clutter.Actor.set_cursor_type` takes, and the reason this row exists
is where it is read rather than what it does. It arrives in 50 with the method; the resize band's
directions are resolved by lookup behind a capability check in `platform/actorCursor.js`, so a line
without the enum gets no cursor instead of an exception while the extension is loading.

## shell_glsl_set_uniform_float

`effect.set_uniform_float()` on `Shell.GLSLEffect` - the GNOME 50 uniform upload. The per-line
shader base class behind `platform/shaderEffect.js` is one seam of the unified platform library.

## backend_get_sprite

`backend.get_sprite()` - the primary method on GNOME 50+ to resolve the pointer sprite for a given
event via `backend.get_sprite(stage, event)`.

## backend_get_pointer_sprite

`backend.get_pointer_sprite()` - fallback method on GNOME 50+ when `get_sprite` is unavailable,
called via `backend.get_pointer_sprite(stage)`.

## shell_glsl_effect_h

`Shell.GLSLEffect` - the GNOME 50 shader base class. 51 removed it in favour of
`Clutter.ShaderEffect`, and with it `shell_glsl_effect_set_uniform_float`.

## mutter_api_version

`libmutter_api_version` in Mutter's `meson.build` - what the typelibs are called. It is 18 on 50 and
becomes 51 when Mutter aligns the number to the release. The extension never names a version:
`import gi://Meta` binds whatever the host ships, which is why this is recorded - to keep the typelib
names quoted in prose from drifting.

## window_tracker_get_default

`Shell.WindowTracker.get_default()` - resolves the app a window belongs to, which is the id the
identity fingerprint is built from. Guarded, because the tracker is unusable while the session is
tearing down.

## st_box_layout_vertical

`St.BoxLayout:vertical` - removed in 51. The migration guide attributes the removal to `St.Widget`;
upstream it is declared on `St.BoxLayout`. The extension does not use it either way, and the entry
is recorded so the attribution stays corrected.

## st_system_color_scheme

`St.SystemColorScheme` - the enum `St.Settings:color-scheme` reports. `PREFER_DARK` is the value the
tiled ring's colour follows, and the only one this extension reads.

## st_settings_enable_animations

`St.Settings:enable-animations` - the user's animation setting, watched for changes. GTK hands a CSS
transition no frame clock when it is off, so a native window changes its shadow in one frame and ours
has to stop blending for the same reason.

## st_settings_color_scheme

`St.Settings:color-scheme` - the system colour scheme, also watched. It is the closest honest signal
for the tiled ring's `currentColor`, which belongs to the client: the client's own foreground is not
readable from the compositor, and the GTK3 theme name is the user's separate choice for exactly the
clients this extension decorates.

## st_settings_get

`St.Settings.get()` - the shell's own settings, read for `high_contrast`, `enable_animations` and
`color_scheme` (each cached and refreshed on its `notify::` signal). The inspector's accent colour
is the `-st-accent-color` CSS term, resolved by St from `St.Settings:accent-color`, not read here.

## main_overview

`Main.overview` - the shell's overview object, exported from `js/ui/main.js`. The extension enables
after the shell has built it, so it is read directly: `visible` seeds the manager's overview
mode, and `showing`/`hidden` flip it.

## main_ui_group

`Main.uiGroup` - the stage-level container the inspector's overlay and highlight are added to.
The shadow and the band are parented to `global.window_group` instead, so they stack with the
window actor rather than inside the window's own actor tree.

## overview_visible

`Main.overview.visible` - seeds the manager's overview mode on `enable()`. `showing`/`hidden`
then hand every decoration its overview state: every Wayland window suspends the clip effect and
takes the shaped-texture mask, while XWayland windows show square previews (the mask slot is
Mutter's shape slot), keeping the clip only when the force-corners preference is on. Taking the
mask is not the same as rounding: the slot lives on one shaped texture, so a window whose visible
corners another surface of the same window paints keeps square previews while that preference is
off, and the preference is what routes it to the clip (`countSurfaceActorsCoveringBox`, the second
admitted square in `decoration-overview.md`). The preview reads are the window's own actors, not a
card. The
opacity bypass rides the window actor's surface container (`getWindowSurfaceContainer`) so one
actor covers every clone, and the shadow clone finds its previews by walking the stage for actors
carrying `metaWindow === win && window_container` (`getOverviewPreviews`), because
`metaWindow._delegate` is only the last-built `Shell.WindowPreview` and a window on all workspaces
has one preview per workspace.
