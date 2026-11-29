# Architecture

One extension process that owns the windows, one preferences process that has none,
and a pure core shared by both. The decisions live in the core, so they can be
tested without a session; the processes only gather inputs and apply results.

## Modules

| Module | Responsibility |
|---|---|
| `extension.js` | entry point: builds/tears down `Manager` and `InspectorService` with idempotent enable guard |
| `lib/appInfo.js` | application identity helpers (`wmClass`, sandboxed/GTK app id, sibling lookup) |
| `lib/clipTarget.js` | clip target resolution: surface container vs window actor, skipping foreign widgets, geometry validation |
| `lib/cornerProbe.js` | async corner-alpha probe, `kindKey` cache, and map-transition wait for ambiguous windows |
| `lib/detector.js` | decoration eligibility and per-axis baseline + rule + policy decisions (pure) |
| `lib/diagnosticInvariants.js` | edge-triggered per-episode diagnostic latches and formatting helpers |
| `lib/frame.js` | body-inside-actor geometry and `flatSafeInsets` (pure) |
| `lib/inspector.js` | interactive window picker, highlight overlay, and D-Bus service (`InspectorService`) |
| `lib/manager.js` | session orchestrator: global signals, focus/overview transitions, decoration lifecycle, pick answers |
| `lib/nativeLikeCorners.js` | process classification: async `/proc/<pid>/maps` probe and cache for libadwaita/libhandy clients |
| `lib/offscreenBox.js` | FBO extent/origin reverse-derivation from actor size and real resource scale (pure) |
| `lib/overviewDecoration.js` | overview mask eligibility, opacity bypass state, and shadow clone plan (pure) |
| `lib/pickAnswer.js` | pick reply assembly: properties + suggestion + change check (pure) |
| `lib/pickDiagnostics.js` | debug pick reply: decoration fields, cached process classification, field-by-field guarding |
| `lib/pickHighlight.js` | picker highlight geometry: outset box, concentric corner, expected window radius (pure) |
| `lib/pickProperties.js` | window snapshot dictionary and two-source phase extraction for D-Bus |
| `lib/pickSuggestion.js` | pick correction suggestion and pre-flight would-change check (pure) |
| `lib/pickTarget.js` | pure window hit-test over candidate readings |
| `lib/pickWire.js` | picker D-Bus bus name, object path, interface XML, and `debug` flag parser |
| `lib/resizeBand.js` | resize band hit strips and GTK first-match direction order (pure) |
| `lib/resizeBandActor.js` | resize band actor: 4 reactive strips, pointer direction, hover cursor, resize grab |
| `lib/rulePresenter.js` | human-readable kind sentences and axis labels for preferences |
| `lib/rules.js` | window-kind rule model: `FINGERPRINT_FIELDS`, matching, sanitising, canonical state (pure) |
| `lib/settings.js` | GSettings IO adapter for rules and display toggles |
| `lib/shadowBake.js` | shared bake padding constants (`SHADOW_BAKE_ORIGIN`, `SHADOW_BAKE_EXTRA`) |
| `lib/snap.js` | physical grid snapping, `clipFrameFor`, and 8-slice layout math (pure) |
| `lib/style.js` | window state → decoration style parameters (pure) |
| `lib/subscriptions.js` | signal subscription bag with tracked disconnect on teardown |
| `lib/window.js` | `Meta.Window` snapshot reads, identity resolution, monitor scale, `reconcileOutcome` |
| `lib/windowDecoration.js` | single-window decoration lifecycle: tri-axis actors, phased teardown, `diagnosticsView` |
| `lib/windowTracking.js` | per-window signal coalescing, burst debounce, and first-frame gate |
| `effects/bodyPlan.js` | per-window body settle state: reference points and between-pass holds |
| `effects/clipEffect.js` | offscreen rounded-clip + 1px inner outline shader effect |
| `effects/clipParams.js` | clip paint plan, uniform dirty checks, and body settle math (pure) |
| `effects/decorationPass.js` | single-pass value object shared by clip and shadow |
| `effects/overviewMask.js` | installs/clears `Meta.ShapedTexture` A_8 corner mask in overview |
| `effects/overviewMaskBytes.js` | A_8 corner mask byte generator, decoupled from Cogl upload (pure) |
| `effects/overviewShadow.js` | `Clutter.Clone` of `ShadowActor` mounted on overview window previews |
| `effects/pendingSource.js` | borrowed GLib source id wrapper: auto-cancels previous, clears only current |
| `effects/shadowActor.js` | sibling actor below window drawing the baked 8-slice texture with focus cross-fade |
| `effects/shadowFade.js` | cubic-bezier transition curves and interrupted cross-fade state machine (pure) |
| `effects/shadowGeometry.js` | shadow cast rect, slice UV/box layout, phase offset, undecided-state check (pure) |
| `effects/shadowTexture.js` | baked GPU shadow texture cache and Cogl pipeline builder |
| `platform/actorCursor.js` | capability-checked `Clutter.Actor.set_cursor_type` cursor mapping |
| `platform/coglContext.js` | Cogl context lookup across Mutter/Shell versions |
| `platform/cornerAlpha.js` | lazy-loaded `paint_to_content` + `composite_to_stream` corner pixel alpha reader |
| `platform/display.js` | `global.display`, `global.stage`, `global.window_group`, active workspace queries |
| `platform/grabOp.js` | `Meta.GrabOp` resize direction mapping |
| `platform/journal.js` | single logging sink adding `[window-nativizer]` tag (zero-import leaf) |
| `platform/monitor.js` | monitor geometry/scale reads and `resolveHighestScaleMonitorIndex` |
| `platform/numeric.js` | GI-free upstream-numeric primitives (`roundHalfAwayFromZero`, GSK snap direction) |
| `platform/probeCache.js` | `$XDG_CACHE_HOME` JSON persistence for `cornerProbe` verdicts |
| `platform/read.js` | guarded platform accessor wrapper returning fallback on throw |
| `platform/readLifecycle.js` | in-flight, retry and cancel lifecycle shared by the two asynchronous reads |
| `platform/rect.js` | pure rectangle helpers (`rectEquals`, `sameSize`, `insetsFromRects`, etc.) |
| `platform/shaderEffect.js` | shader base class bridge (`Shell.GLSLEffect` on 50, `Clutter.ShaderEffect` on 51) |
| `platform/surfaceContainer.js` | structural `getSurfaceContainer`, foreign-widget filter, `countSurfaceActorsCoveringBox` |
| `platform/uniformLocation.js` | shader uniform location cache/lookup |
| `platform/window.js` | guarded `Meta.Window` getters (`frame_rect`, `buffer_rect`, `bufferAlpha`, etc.) |
| `platform/windowActor.js` | window actor lookup and allocation reads |
| `platform/windowPhase.js` | `getWindowSubpixelOffset` mirror and `getAppliedSubpixelPhase` read-back |
| `prefs.js` | preferences entry point (`ExtensionPreferences`), wires rule page and display switches |
| `prefs/clipboardActions.js` | clipboard import/export and validation for rules |
| `prefs/conflictDialog.js` | import-conflict resolution dialog |
| `prefs/rulePage.js` | `Adw.PreferencesPage` managing rule rows, pick button, and deferred rebuilds |
| `prefs/ruleUi.js` | `Adw.ExpanderRow` rule row builder with axis switches and bundled symbolic icons |
| `prefs/windowPicker.js` | D-Bus client calling `PickWindow(false)` with liveness guard |
| `*.generated.js` | build-checked upstream constants/shaders (`adwaitaStyle`, `gtkRules`, `mutterRules`, `inspectorStyle`, `shadowShader`) |

## Directory contracts

What each directory may depend on. `tools/check-platform-boundary.mjs` enforces these and
nothing else: `prefs/` may not import `gi://Meta`, `gi://Shell`, `../platform/`, `../effects/`, the
manager or the inspector; `lib/` and `effects/` may not import `gi://Meta` or `gi://Shell`, touch
`global.display`, `global.stage`, `global.workspace_manager`, `globalThis.global` or `imports.gi`, or
call the `win.*` window members it lists; a version-dependent member from `tools/shell-api.json`
must be owned by `platform/` or guarded by a call-site probe; and `platform/` may not import
anything under `lib/` except `mutterRules.generated.js`, nor anything under `effects/`. The rest is
convention.

| Directory | May import | May not import | Owns |
|---|---|---|---|
| `lib/` | `../platform/*`, `./*`, `../effects/*`, the generated tables, and the GI namespaces it uses directly (`GLib`, `Gio`, `GObject`, `Clutter`, `St`, `Graphene`, `Atk`) plus the Shell's `Main` | `gi://Meta`, `gi://Shell`, the raw globals above | the session (`manager.js`) and one window's decoration (`windowDecoration.js`) |
| `platform/` | `./*`, `../lib/mutterRules.generated.js`, GI | `../lib/*` (that one table excepted), `../effects/*` | no decision state: read-through caches (`monitor.js`, `cornerAlpha.js`), the probe cache file (`probeCache.js`), caches its callers pass in (`uniformLocation.js`), and per-window in-flight reads (`readLifecycle.js`) |
| `effects/` | `../lib/*`, `../platform/*`, GI | `gi://Meta`, `gi://Shell`, the raw globals above; nothing here may be imported by `platform/` | the shared baked-shadow cache (`shadowTexture.js`) and the actors each module builds |
| `prefs/` | GI (`Adw`, `Gtk`, `Gdk`, `Gio`, `GLib`, `Pango`), the prefs resource, `../lib/*`, `./*` | `../platform/*`, `../effects/*`, `Main`, the manager and the inspector | its own widgets; the rule store and the display switches live in GSettings |
| `extension.js`, `prefs.js` | the extension or prefs resource, then `lib/`, then `prefs/` from `prefs.js` | `effects/` from `prefs.js`, `prefs/` from `extension.js` | the object its `enable()` builds: the manager and the inspector, or the prefs window |

For `prefs/` the checker does not stop at the first edge: it follows the tree's own relative
imports and fails when anything the prefs process loads imports `gi://Meta`, `gi://Shell`, `gi://St`,
`gi://Clutter` or a `resource:///org/gnome/shell` module. A page may import a `lib/` helper; importing
one that imports the session manager is the same failure one edge later, and the check reports the
chain. A pure `lib/` or `platform/` helper reached that way is fine - it is the shell process a
module needs, not the directory it sits in.

Four notes on the table:

- **`lib/` is not pure.** `manager.js` and `inspector.js` import GI and `Main` directly, because they
  are the two modules that own Shell objects rather than derive values. The checker's business rule
  is about the namespaces and members above, not about GI as such.
- **`platform/` reads a `lib/` file.** `window.js` and `windowPhase.js` import
  `../lib/mutterRules.generated.js`: the generated enum tables are data, so that arrow points at a
  build artifact rather than at business logic.
- **`lib/` imports `effects/` on purpose.** `manager.js`, `windowDecoration.js` and
  `overviewDecoration.js` do, because a decoration decision and the effect that applies it are one
  lifecycle. `effects/` imports `lib/` far more often; both arrows exist and neither is a layering
  violation.
- **`prefs/` has no window objects.** It talks to the extension over D-Bus (`windowPicker.js`) and
  reads the rule store through `../lib/settings.js`.

## The two processes

- The **extension process** owns the windows. The manager reconciles effects against
  window state; the inspector serves the picker.
- The **preferences process** has no window objects at all. It reads and writes the
  rule store, and asks the extension over D-Bus which window the user clicked.

The picker is the only conversation between them: the extension exposes a `PickWindow`
method (a required boolean; `false` for the quiet interactive pick), the prefs window calls it, and
it refuses to create a rule the extension reports as ineffective. Both sides share one property
wire format, so a change to it is a change to both; the diagnostics-only fields are in
`development.md`.

For the selection mechanics we followed KDE's KWin
(`InputRedirection::startInteractiveWindowSelection` with its `clientToVariantMap`)
and GNOME's own equivalent: `Main.pushModal`, a stage cursor and a Clutter event grab.

### Interactive pick & highlight geometry

When hovering over windows during a pick, the picker highlights the target:

- **Target bounding box**: the window's frame rect, outset by the border stroke width, rather
  than the actor's allocation. A Wayland CSD actor's allocation includes the invisible client
  shadow margins, which would leave the highlight floating in empty space (as Looking Glass
  does); the outset also stops St's inward border drawing from eroding into client content.
- **Concentric corner radius**: a rounded window's highlight keeps $R_{outer} = R_{inner} + W$ so
  the stroke stays uniform around the corners. Tiled, maximized and fullscreen windows strictly
  keep square corners; an SSD window keeps the radius of the clip it is actually wearing.
- **Active clip vs. ring clearing**: a window may carry a clip effect purely to erase a
  client-painted frame ring at radius 0, which must not be read as active corner rounding.
- **Styling**: the highlight's 2px border and fill come from the Shell's own pickers - the
  Looking Glass picker and the screenshot window selector - and `vendor/gnome-shell/README.md`
  records which is which and why the border does not follow the selector's 6px.

## The extension lifecycle

`extension.js` is the entry point. Enabling builds the manager and the inspector; disabling
tears both down. The manager field doubles as the idempotency guard - a second enable returns
early while it is set - and is dropped in a `finally`, so a teardown that throws midway still
lets a later enable run rather than wedging on a stale manager.

The manager itself connects only the session signals a decoration input can change on, plus the
overview's show/hide transitions (which hand every decoration its overview state), and
deliberately no workspace signal at the manager: no decoration input depends on the workspace.
Each window's own signals - which of them wake a pass, how a burst coalesces into one, and the
first-frame gate - are `windowTracking.js`, so a pass reads and applies and nothing else.
What a decoration does with that state is `decoration-model.md`; the workspace move that rebuilds a
preview, which the decoration hooks itself, is in `decoration-overview.md`.

The guard is set before the manager starts, so a failure after that point would otherwise wedge
every later enable; the catch rolls the half-enabled state back through the normal teardown.

A reconcile routes on one pure answer (`reconcileOutcome`, `lib/window.js`): keep the display while
the reading could not be taken or the process classification is in flight, drop it when the rects
were read but have no extent, apply otherwise. A null reading is "could not read this pass", not
"window gone" - a window is torn down through the actor's `unmanaging`/`destroy` path, so a
reconcile must never destroy a correct display over an unknown geometry.

The inspector's D-Bus service is torn down explicitly. `Gio.DBusExportedObject.wrapJSObject`
connects three handlers whose closures capture the service, forming a reference cycle GJS cannot
collect: `unexport()` alone leaves the implementation, the service and the manager alive one set
per enable/disable cycle, so teardown calls `GObject.signal_handlers_destroy` on the implementation
to break it.

### Lifecycle ownership and invariants

Lifecycles strictly govern session boundaries and per-window teardown:

- **Session enable** re-arms the sub-modules, resetting the baked shadow caches and the process
  classification state.
- **Session disable** guarantees zero resource leaks (it is also the rollback if enable fails
  midway): each window's decoration destroys the band and the shadow it created and detaches its clip,
  in-flight process probes are cancelled, and the baked shadow resources are destroyed. Every step is
  guarded, so a throw in one does not skip the rest, and the step that throws is journalled rather than
  swallowed. The band and the shadow also take themselves off the window group before the calls that
  can throw, because nothing references them after that point and the group keeps what it holds: a band
  left behind keeps its four reactive strips taking clicks, a shadow a stale cast. That is what a sweep
  by type name used to collect, and why ours was removed.
- **Window close** is a phased teardown: interactive decorators (the resize band) are destroyed
  immediately so they cannot keep taking clicks, while the visual decorators (shadow and clip)
  stay attached to fade with the closing actor and release themselves when it is destroyed.
- **Process cache eviction**: when a closing window was the last active window of its process,
  its classification entry is dropped, keeping memory bounded across long sessions without
  disturbing live siblings.

## Actors

A window we draw a shadow or the tiled ring for gets a shadow actor inserted below the window
actor in `global.window_group`, drawing an 8-slice baked texture under Clutter constraints. It
is cast by the window body, not by the actor - for a client-decorated window the actor also
carries the ring the client reserved for its own shadow. Both the shadow's cast rect and the
clip's body are computed from the actor's live size at paint time, so a resize never shows a
geometry the actor has already left.

To prevent fractional-scaling subpixel seams and blurring, both the shadow tiles and the clip
boundary align to GTK 4.24's device-pixel grid:

- **Physical scale resolution**: two rects decide two scales, and the decoration reads both. The
  engine sizes an actor's offscreen FBO by `clutter_actor_get_real_resource_scale`, which scans the
  stage views over the actor's own *buffer* rect - the ring a client reserved for its own shadow
  included - while Mutter scans the *frame* rect for the subpixel phase it applies to a surface
  container. The clip's FBO-scale candidates therefore come from the buffer and its display scale
  from the frame, so a ring that reaches the next monitor before the body cannot cut the body short.
- **Actor-local snapping**: snapping is deliberately confined to the actor-local coordinate
  space. Cutlines stay geometrically invariant while the window moves, leaving stage translation
  entirely to the GPU transform. The trade-off is a subpixel phase offset on stage, in exchange
  for eliminating subpixel shimmering/crawling and hot-path allocations during drags; the clip's
  container target carries the offset in its own transform and the shadow actor pays it back by
  folding the same phase into its translation (`shadowPhaseOffset`).
- **Multi-monitor cache isolation**: a window can be rendered across displays of differing DPI,
  so snapped shadow boxes are cached per physical scale to prevent cache thrashing.
- **Device-grid clip boundary**: the clip's body snaps to the same grid the shadow cutlines use,
  so the two share one grid and no subpixel seam appears between them. When a foreign extension
  injects an intermediate widget into the window hierarchy, the target resolver bypasses it to
  attach directly to the compatible surface.

A resizable window the band decision draws for also gets a resize band - the only actor outside
the window picker that takes input: a transparent container with four reactive strips, one per
side of the 12px ring (the top and bottom span the full width, so the outward corners belong to
them). A strip only says where an event landed; the direction is resolved from the pointer in
GTK's first-match order. The container is inserted above its window actor so it never covers
another window or shell chrome, is re-pinned on restack (the same signal the shadow is pinned
below its window on), is bound to the window actor and grown by the band's depth, and derives
its regions from the actor's live size, so a resize cannot leave it behind. It follows the
window actor's visibility so a minimized window leaves no strip behind, and it is dropped before
the close animation - a band that outlived its window would go on taking clicks. See
`resize-band.md` for why it exists and what it costs.

## Effects: the rounded clip

**Clip the body, not the actor.** A CSD actor is the body plus the shadow ring the client
painted, so the effect stores that ring as per-side insets and computes the body at paint time
from the actor's live size, removing only the four corner caps that lie inside the body's square
bounds. Reading the geometry in the paint that uses it - after Clutter has sized the offscreen -
is what lets a resize never show a geometry the actor has already left; the effect's own
decisions may stay debounced. A degenerate actor (no width or height) skips the pass, because
the shadow comes from the same actor and there is no visible body to leave square. A degenerate
*body*, though - insets that outrun the actor for the frame a resize passes through - does not:
the body falls back to the whole actor, so window content is never dropped. The client-painted
ring is kept unless the ring we draw is ours.

The corner is a distance field; the anti-alias ramp is confined strictly to the corner arcs and
the straight edge is cut hard, with the model and the measurements in `decoration-alignment.md`. A 1px inner outline is drawn half a physical
pixel inside the body, and a zero alpha disables it - which is how overview suppresses it. For flat ringless windows (such as WeChat) that paint client-side rectangular borders right up to the actor boundary, a device-derived safe inward inset (`flatSafeInsets`, 1px at integer scales) excises the client-drawn rectangular border outside the body, allowing the native Adwaita inner outline and box shadow to decorate the entire perimeter consistently without double lines or corner seam artifacts.

Clutter enlarges the offscreen and offsets the actor by fixed amounts, derived from Mutter's
`_clutter_actor_box_enlarge_for_effects` (`vendor/mutter/clutter-actor-box.c`) rather than typed
by hand. The clip body is snapped to the physical grid with the same rule the shadow cutlines
use, so the two stay in phase across fractional scales. The clip's cut and the shadow's cutout are the same body edge, and this extension owns both, so a gap between them is a defect rather than a rounding artefact. The edge is derived twice - here per paint, in the shadow actor per relayout - but both go through `clipFrameFor` in `lib/snap.js`, which requires the phase of the frame it derives. The clip targets the Wayland surface container (see `lib/clipTarget.js`), whose own transform carries the buffer's subpixel phase, so its local frame is phase-free; the shadow actor passes zero and carries the same phase as its translation. That keeps the phase out of the offscreen FBO's box rounding, where clipping the window actor used to leave the hard straight-edge cut a device px inside the frame at 1.25x. The target and its phase strategy are one report (`resolveClipTarget`, `lib/clipTarget.js`); its window-actor fallback folds the phase back into the clip's geometry, where the FBO's box rounding can still part the two cuts. `decoration-alignment.md` owns the model, that residual limitation and the measurements, plus § Five rules this work generalised. Under fractional scaling, the fragment
shader pushes texture sampling coordinates inward along the boundary normal
(`max(0.0, d + inset)`), preventing hardware bilinear filtering from
sampling external stroke bleed on both straight edges and corner arcs.

Upload cost: the effect deduplicates its decisions and repaints only on change, and the paint
guards its uniform uploads with dirty checks, so a static repaint uploads nothing and a resize
changes only the pipeline state that actually moved.

In overview the clip is suspended and the corner comes from an A_8 mask on Mutter's shaped
texture: every Wayland window takes the mask, while XWayland, a window whose corners another
surface paints, and the fallback cases are the admitted squares, all in `decoration-overview.md`.
During a window's close transition, Clutter property bindings keep the shadow actor in step with
the window actor until it is destroyed.

## Effects: shadow baking and slicing

Why eight slices describe a shadow, and why the middle stays empty, is the model in
`decoration-painting.md`. One baked texture per style is shared by every window of that style, and
the bake runs the GLSL generated from GTK4's `gskgpuboxshadow.glsl`, so it stays the upstream
shadow rather than a second rendering.

The canonical bake window is a square with a straight middle that exceeds the blur reach, so a
strip from the middle is a settled profile. The baked pad is the farthest Gaussian reach over
every shadow set (`3σ` plus the spread) plus the Cogl offscreen offset - derived, not typed. The
corner slice is made to reach into the straight edge beyond the geometric arc so that its cutline
sits where the Gaussian decay has fully settled to the 1D edge profile; that matches Mutter's own
`inner_border = shape_border + spread` (`meta-shadow-factory.c`) and guarantees $C^0$ continuity
across the corner and edge slices. A window smaller than the two corners crops the slices
instead, keeping the 1:1 mapping (`decoration-painting.md` has the reasoning). All sizes are
logical px.

The bake quad's extra size and top/left offset come from the same Cogl padding Mutter uses. Only
the per-axis total is an upstream literal; the top/left split is derived from it for an
integer-aligned box, so the split holds only there while the total always does. The runtime
geometry and the clip import that one generated source, and the generators read it at generation
time to bake the shader and style constants, instead of each writing the numbers by hand.

Pipelines are cached by a style key that joins every layer's parameters - including its colour,
so a light and a dark bake are different textures. Each window gets its own pipeline sharing the
baked texture, so a cross-fade can animate per-window opacity without re-baking; scaling the
pipeline alpha is enough because the pipeline colour stays opaque white under Cogl's
premultiplied blend. A bake that fails to allocate is not cached, so the next paint retries; the
cache is sealed on disable and re-armed for a new session.

The bake allocates a texture and an offscreen, compiles the generated shader as a fragment-stage
tail (the same non-replacing form the shell's own GLSL effect uses), clears to transparent - the
driver texture is not zeroed, and the hollow mask skips interior writes, so uncleared pixels
would show through the rounded corners - draws and flushes, then wraps the texture in a drawing
pipeline. The GJS uniform setter is probed once per session for the two signatures it ships.

## Effects: the shadow actor

One shadow actor per drawn shadow, a sibling below the window actor in the window group. Clutter
bindings carry the map/close/minimize animations and a bind constraint keeps its padded size on the
window; its position is derived from the window's transform (position, scale, pivot) so the cutout
lands on the window's visual box at any scale, rather than a layout offset that ignores the actor's
own scale. The sync is signal-driven and runs no JS per frame.

The shadow is cast by the body, not the actor: the ring between buffer and frame is stored per
side (null meaning the whole actor), and the cast rect is computed from the actor's live size on
every paint, so it tracks a resize frame by frame. The slice destination boxes are snapped to the
physical grid, guaranteeing that adjacent cutlines share identical physical grid lines under
fractional scaling with no gap or overlap; the layout reuses pre-allocated boxes per physical
scale, so the hot path allocates nothing.

On paint the actor draws its eight textured rectangles and sets the pipeline opacity, modulating
the style-transition weights and culling early at zero alpha for no overdraw, so close/minimize
animations fade the shadow with no per-frame timers. The baked style changes only on a decision:
the style key ignores window size, so a resize never re-bakes and the actor is not rebuilt.

A style change cross-fades (the transition and why nothing resizes are the model in
`decoration-boundaries.md` § How a style change is drawn). The fade advances from the paint pass, not
from a timer: progress is a cubic-bezier curve solved over monotonic time, and a blend still
running asks for the next frame from inside the paint, so its duration is real time at whatever
rate the display runs. A mid-fade arrival keeps whichever side is more visible as outgoing and
carries its weight, so a burst of focus changes reads as one continuous motion rather than a pop.
The transition parameters come from libadwaita's `$backdrop_transition` (`200ms ease-out`).

## Preferences

The preferences process has no window actors. It reads and writes the rule store through the
settings adapter and calls the extension over the picker D-Bus method; matching never reads the
sample title the pick recorded beside a rule. Axis names and type nouns are thunks
(`() => _('...')`) because the module loads before the prefs process binds the gettext domain, so
a plain `_()` would capture the untranslated string.

Each rule is an `Adw.ExpanderRow`: the header names the app and, for a picked rule, the dimmed
sample title; the subtitle is the kind sentence; the suffix is one bundled icon per **corrected**
axis (drawn on the GNOME symbolic grid, registered on a bare icon-theme search path so
recolouring works without an `index.theme`, in the row's own foreground). The delete button sits
left of the expander arrow, spaced from the icon group. The expanded body carries one switch per
axis, titled with the axis itself - the same word an unavailable axis uses for its reason row -
and the switch's tooltip says what turning it on does.

The kind sentence names all seven structural attributes of a rule key, folding the parent
attributes into one phrase and the two ring attributes into the frame clause;
`docs/rule-model.md` has the full grammar. Text for markup-aware widgets is escaped, while
toasts, alerts and plain labels take plain text.

The pick button and the import/export menu are the group's header suffix (Adwaita's
group-with-a-suffix pattern): a pick is the primary way a rule comes into being, and importing
from the clipboard is the other. Rows destroy themselves from inside their own signal handlers,
so the rebuild is deferred to an idle - one pending idle is enough because it reads the rules
when it runs. The prefs window may be hidden for the modal picker and still be closed, so a
liveness guard backs the D-Bus reply; a reply with no rule key is a cancelled pick or a window
that could not be read at that instant - silent when it is empty, and refused with its own toast
when the title made it non-empty - while a missing suggestion (a shell that has not reloaded since
an update) is refused with its own toast because there is no correction to apply. Writes are verified before success is claimed.
