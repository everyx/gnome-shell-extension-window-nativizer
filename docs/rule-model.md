<!-- audience: developer -->
# The rule model

A rule is keyed by a window *kind* and names the axes whose automatic decision the user reversed.
The key and state grammar - field order, rendering, parsing, sanitising, the exact-size lookup -
lives in `src/lib/rules.js` and is pinned by `tests/rules.test.js`. What follows is the part neither
carries: what the fields mean, which of them are judgement, and why the model has this shape.

    wechat:client_type=wayland,window_type=0,has_parent=false,allows_resize=false,attached_dialog=false,has_ring=false,has_ssd=false,size=280x380

## Fields the code cannot explain

- **`has_ring` is one reading.** A client declares a shadow ring when its buffer is larger than its
  frame on either side of either axis - a positive margin, measured from the two-sided totals. The
  picker and the runtime call the same function (`clientDeclaredRing`), because they used to read it
  separately: one refused to answer when the frame did not fit inside the buffer, the other fell back
  to the totals and answered anyway, so a rule was written under one key and looked up under the other.
  The field is what separates a standard CSD window from a compact one (a media player, Firefox
  Picture-in-Picture, a borderless utility window) that has no margin to clip.
- **`has_ssd` names a kind the compositor frames itself.** `Meta.Window.decorated` is a policy flag,
  the best reading GJS has, not proof of a live `mutter-x11-frames` frame. Where the compositor
  frames the window, that frame runs the resize grab, so the preferences window must not offer a
  resize axis there. An application that switches decoration mode becomes a different kind.
- **`attached_dialog` implies `has_parent`.** Mutter only attaches a transient whose parent exists
  (`meta_window_should_attach_to_parent()`), so the pair cannot vary independently; that is why the
  prefs sentence folds both into one phrase without losing a case.
- **`size` exists only on fixed-size windows.** Fixed dialogs of one application share every
  structural field, and only their dimensions tell them apart; a resizable window would invalidate
  the size by being dragged. Resolution prefers the exact-size key and falls back to a size-less
  rule for the same seven fields, which is what lets one rule cover every other fixed dialog of a
  kind while a picked one keeps its own.
- **The key splits at its last `:`.** The identity is verbatim - never escaped - so an application
  name with a colon survives, and the specifier cannot contain one because its vocabulary is ours;
  `rules.js` throws if a rendered specifier ever does, which is what makes the last colon the
  separator. `title` and `role` are deliberately absent: they change while a window lives, so they
  cannot define a stable kind.
- **No migration.** The key and state grammar are the current shape only; an older key or state is
  dropped rather than migrated, which an unreleased model may do.

## State grammar, and the one axis that reaches another

A rule exists because the automatic decision is wrong for a kind, so its state names the axes to
**reverse** - the runtime flips its own reading on each - in canonical order. An unnamed axis
follows the automatic decision, and an empty state is no rule, so it is never stored.

Why a reversal rather than an absolute value: the automatic decision is fixed for a kind, so a pin
could only restate it (a no-op that must be rechecked whenever the heuristic moves) or contradict it
(which is what a reversal already means). Only the disagreement carries information, and it stays
meaningful when the decision underneath changes.

Capability is not priority. Structural facts (window type, maximized/fullscreen, an unresizable
window, an SSD frame) decide what *can* be done; a reversal never overrides them, and an axis the
runtime could not act on is not offered in the first place.

Two couplings are judgement, not bookkeeping:

- **Corners can borrow the shadow.** Taking over the shadow of a client that declared a ring is
  allowed by the corners we round: clearing that ring is the clip's job. A `corners` reversal
  therefore retracts a taken shadow, while a `shadow` reversal leaves the corner decision alone -
  at the style radius, not radius 0. A radius-0 clip exists only where a ring must be cleared
  without our corners.
- **Resize carries the tiled ring.** A tiled window gets upstream's 1px ring only while
  `clip || shadow || drawResize`. Tiled, both axes are false, so the band is the only thing we draw;
  without the resize term that ring would never appear. Turning the band off deliberately leaves
  the client's ring unerased, because erasing one we do not replace would leave no edge.

## One rule per window kind

An application routinely opens kinds that need opposite answers. WeChat is the example: its main
and chat windows run on Wayland while its article/browser windows run on XWayland with a declared
ring, and some dialogs are self-decorated where others are not. An app-wide rule would be wrong for
one of them, so the picker writes exactly the kind it was pointed at.

A rule is captured for the state the window was in. Picking a window while it misbehaves records
that state, and the rule matches this window and any other that reaches it. That is why the key
carries the readings (`has_ring`, `allows_resize`) and not only the application: the symptom is
what is being corrected.

One kind has one row. Two keys that differ only in case are the exception, and
`sanitizeWindowRules` drops the second rather than guessing which the user meant. A reversal
overrides the inferred baseline on its axis and nothing else - never a structural fact, never
transient state (the rule outlives tiled/matched and applies again on restore), never a user
preference, never a policy. The override layers follow the same rule: we overrule the user only
where honouring the request would be meaningless - a structural disqualifier, a window state, or a
window the user cannot see - never where the request is merely imperfect.

## Identity

A rule is only as stable as the identity in its key. Resolution order, shared by the picker and the
runtime (`window.js`):

1. what the window declares - `get_wm_class()`, then `get_sandboxed_app_id()`, then
   `get_gtk_application_id()`;
2. a sibling of the same pid - a popup shares its parent application, so the main window's class
   describes both, which keeps identity stable across restarts without reading `/proc`;
3. `Shell.WindowTracker`'s app id, rejecting the `window:<n>` placeholders Shell invents for
   windows it cannot attribute - they embed a session-local sequence number;
4. `pid-<pid>`, which is session-scoped: a rule keyed on it stops matching after a restart.

The identity is stored lowercased, because one application can report `WeChat` from one window and
`wechat` from the next. Both sides must resolve through that one path, or a rule created for a
picked window could never match it at runtime.

## The pick heuristic

A pick says our judgement is wrong for this kind, so it corrects every axis at once: it turns the
automatic decisions off rather than retracting only what happens to be on screen. A window left
square because it looked native comes back rounded, because those corners were the judgement the
user disagreed with.

A pick never produces a rule that changes nothing. The suggestion names every axis this kind can be
corrected on and nothing else; an axis the runtime could not act on (the resize axis of an SSD
frame or a fixed-size window, any axis of a menu) is left out, because naming it could not take
effect. One capability check answers "can this kind be corrected on this axis" for the picker and
for the preferences switches alike.

Before storing, the extension re-evaluates the proposed state and refuses one with no physical
effect - a kind already corrected this way, or one whose remaining axes the runtime gates
(fractional scale with crisp text, for the corners). The suggestion and the pre-flight are pure and
unit-tested; the inspector passes both over D-Bus with the picked window's properties. A pick with
no answer at all - a shell that has not reloaded since an update - is refused rather than guessed.

### The title is a sample, not part of the key

The pick records the title of the window it was made on in the same entry as the rule
(`window-rules` maps to `{state, title}`), so a title cannot outlive its rule. It is a sample of
the kind, not its name: the rule matches every window with the same fingerprint, and that kind can
show a different title later. Matching never reads it; only the preferences row does, dimmed beside
the app name, folded to one line and ellipsized by width.

### Moving corrections between machines

There is no import/export UI. The rules are one GSettings key, so they move with `gsettings`:

```
gsettings get org.gnome.shell.extensions.window-nativizer window-rules > rules.txt
gsettings set org.gnome.shell.extensions.window-nativizer window-rules "$(cat rules.txt)"
```

The value is a GVariant dictionary from key to `{state, title}`. The sanitising that guards the UI
guards this door too: an unknown axis or malformed key is dropped when the rules are read, so a
hand-edited file cannot put the extension into a state it cannot render.

### Normalisation

The suggestion follows the window's kind: transient state (maximized, tiled, fullscreen, tile
matched) is normalised away, because a rule outlives it. The newly written row is focused and
expanded in preferences, each axis carries a switch that corrects it, and deleting the row restores
the automatic decision - which is what makes a wrong guess cheap to adjust.
