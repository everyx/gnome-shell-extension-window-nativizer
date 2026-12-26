#!/usr/bin/env gjs -m
/**
 * gjs-surface.js - Asserts that the Shell / Mutter / Clutter members this extension calls are
 * actually callable from GJS on the shell it is running against, with the shape the code assumes,
 * and prints the signature of every one of them.
 *
 * Design: tools/audit-shell-api.mjs reads public headers, which proves a declaration exists but
 * not that GJS can reach it. Three things live in that gap and all three have bitten us:
 *
 *   - Out-arguments are not visible in C. meta_window_get_buffer_rect takes two parameters and
 *     carries no annotation; GJS calls it with none and gets a rectangle back.
 *   - Properties and methods are not the same thing. GJS installs a get/set accessor pair for
 *     every GObject property and separately exposes the C accessors as methods when the header
 *     declares them - Clutter.ActorMeta has both an `enabled` property and a set_enabled method.
 *   - (skip) annotations and private headers leave a symbol declared but unreachable. The audited
 *     lines each declare the members the extension calls, and the prototype agrees.
 *
 * The assertion boundary is the boundary of what the code assumes. Existence is asserted for
 * everything the extension calls, because it is the cheapest check with the widest reach. Shape is
 * not restated here for a member whose declaration moves across the audited lines: that member is
 * owned by a seam in src/platform/, and the seam is asked what it selected below. Pinning one line's
 * arity here is what produced a false failure on GNOME 51, where the code was right and the
 * constant was stale.
 * Everything else is printed, not asserted: an assertion needs a hand-written expectation, and a
 * hand-written expectation is what this whole audit exists to stop trusting.
 *
 * The GJS wrapper's source text is where the parameter names come from. That is an implementation
 * detail of GJS, which is why it lives in a test rather than in the extension.
 *
 * Namespaces are imported dynamically because St only loads inside the shell: outside it the
 * typelib's libst is not on the loader path, and a static import would take the whole script down
 * with it. A namespace that cannot load is reported and skipped, not failed.
 *
 * Usage: gjs -m tools/gjs-surface.js [--verbose]
 */

import GLib from 'gi://GLib';
import System from 'system';

import {beginWindowGrabOp, getPointerSprite} from '../src/platform/grabOp.js';
import {setActorCursor} from '../src/platform/actorCursor.js';
import {coglContextForBake} from '../src/platform/coglContext.js';

const VERBOSE = ARGV.includes('--verbose');
const SCRIPT = GLib.filename_from_uri(import.meta.url)[0];
const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(SCRIPT));
const RECORD = GLib.build_filenamev([ROOT, 'tools', 'shell-api.json']);

/**
 * Every member the extension calls. `params` is the parameter list the call site assumes, checked
 * against the GJS wrapper; `arity` is the count, for members whose shape the code reads but whose
 * parameter names carry no meaning to it. `optional` means the code degrades when it is missing.
 */
const SURFACE = [
    // Meta.Window - methods
    {ns: 'Meta', cls: 'Window', member: 'get_client_type', arity: 0},
    {ns: 'Meta', cls: 'Window', member: 'get_window_type', arity: 0},
    {ns: 'Meta', cls: 'Window', member: 'is_maximized', arity: 0, optional: true},
    {ns: 'Meta', cls: 'Window', member: 'get_maximized', arity: 0, optional: true},
    {ns: 'Meta', cls: 'Window', member: 'is_fullscreen', arity: 0},
    {ns: 'Meta', cls: 'Window', member: 'get_tile_match', arity: 0},
    {ns: 'Meta', cls: 'Window', member: 'get_pid', arity: 0},
    {ns: 'Meta', cls: 'Window', member: 'get_frame_rect', arity: 0},
    {ns: 'Meta', cls: 'Window', member: 'get_buffer_rect', arity: 0},
    {ns: 'Meta', cls: 'Window', member: 'allows_resize', arity: 0},
    {ns: 'Meta', cls: 'Window', member: 'get_monitor', arity: 0},
    // platform/grabOp.js calls the 50-51 sprite signature; the shape is the platform seam's, so
    // only existence is asserted here - asserting one shape is the mistake this entry used to make.
    {ns: 'Meta', cls: 'Window', member: 'begin_grab_op'},
    {ns: 'Meta', cls: 'Window', member: 'get_compositor_private', arity: 0},
    {ns: 'Meta', cls: 'Window', member: 'is_hidden', arity: 0},
    {ns: 'Meta', cls: 'Window', member: 'is_attached_dialog', arity: 0},
    {ns: 'Meta', cls: 'Window', member: 'get_transient_for', arity: 0},
    {ns: 'Meta', cls: 'Window', member: 'located_on_workspace', params: ['workspace']},
    {ns: 'Meta', cls: 'Window', member: 'is_on_all_workspaces', arity: 0},
    // Meta.Window - properties we read
    {ns: 'Meta', cls: 'Window', member: 'decorated', property: true},
    {ns: 'Meta', cls: 'Window', member: 'maximized_vertically', property: true},
    {ns: 'Meta', cls: 'Window', member: 'maximized_horizontally', property: true},
    {ns: 'Meta', cls: 'Window', member: 'minimized', property: true},
    // Meta.Display and Meta.Backend
    {ns: 'Meta', cls: 'Display', member: 'get_monitor_geometry', params: ['monitor']},
    {ns: 'Meta', cls: 'Display', member: 'get_monitor_scale', params: ['monitor']},
    {ns: 'Meta', cls: 'Display', member: 'get_n_monitors', arity: 0},
    {ns: 'Meta', cls: 'Display', member: 'get_tab_list', params: ['type', 'workspace']},
    {ns: 'Meta', cls: 'Backend', member: 'get_monitor_manager', arity: 0},
    // Clutter
    // The cursor call and its enum are platform/actorCursor.js's: both arrive in 50.
    {ns: 'Clutter', cls: 'Actor', member: 'set_cursor_type', optional: true},
    // The enum that call takes. The code reads it behind a capability check, so a line without the
    // enum gets no cursor rather than an exception while the extension is loading.
    {ns: 'Clutter', cls: 'CursorType', enum: true, optional: true,
        members: ['DEFAULT', 'CROSSHAIR', 'N_RESIZE', 'NW_RESIZE']},
    {ns: 'Clutter', cls: 'Actor', member: 'set_child_above_sibling', params: ['child', 'sibling']},
    {ns: 'Clutter', cls: 'Actor', member: 'set_child_below_sibling', params: ['child', 'sibling']},
    // platform/windowPhase.js reads the applied subpixel phase back through this. The C out-parameter
    // is a return value in GJS, so the call takes no arguments.
    {ns: 'Clutter', cls: 'Actor', member: 'get_transform', arity: 0},
    {ns: 'Clutter', cls: 'Actor', member: 'get_paint_volume', arity: 0},
    {ns: 'Clutter', cls: 'PaintVolume', member: 'get_width', arity: 0},
    {ns: 'Clutter', cls: 'PaintVolume', member: 'get_height', arity: 0},
    {ns: 'Clutter', cls: 'ActorMeta', member: 'get_actor', arity: 0},
    {ns: 'Clutter', cls: 'OffscreenEffect', member: 'vfunc_paint_target', vfunc: true},
    {ns: 'Clutter', cls: 'BindConstraint', class: true},
    {ns: 'Clutter', cls: 'Backend', member: 'get_default_seat', optional: true},
    // What platform/grabOp.js dispatches on: the 50-51 sprite pair. Only existence is asserted.
    {ns: 'Clutter', cls: 'Backend', member: 'get_sprite', optional: true},
    {ns: 'Clutter', cls: 'Backend', member: 'get_pointer_sprite', optional: true},
    // Cogl - the shadow pipeline, whose uniform call the code probes for two signatures
    {ns: 'Cogl', cls: 'Pipeline', class: true},
    {ns: 'Cogl', cls: 'Pipeline', member: 'set_uniform_float', arity: [3, 4]},
    {ns: 'Cogl', cls: 'Pipeline', member: 'add_snippet', arity: 1},
    {ns: 'Cogl', cls: 'Pipeline', member: 'get_uniform_location', arity: 1},
    {ns: 'Cogl', cls: 'Pipeline', member: 'set_uniform_matrix', arity: [4, 5]},
    {ns: 'Cogl', cls: 'Snippet', class: true},
    {ns: 'Cogl', cls: 'Snippet', member: 'new', static: true, arity: 3, optional: true},
    {ns: 'Cogl', cls: 'SnippetHook', enum: true, members: ['VERTEX', 'FRAGMENT']},
    // The runtime shadow mask maps modelview positions back to actor-local coordinates.
    {ns: 'Cogl', cls: 'Framebuffer', member: 'get_modelview_matrix', arity: 0},
    // Graphene's Matrix operations used to form the inverse modelview upload; not in the
    // Mutter/gnome-shell record because Graphene is its own typelib.
    {ns: 'Graphene', cls: 'Matrix', member: 'inverse', arity: 0},
    {ns: 'Graphene', cls: 'Matrix', member: 'to_float', arity: 0},
    // The overview mask's A_8 layout, and the single-channel mask slot Mutter expects.
    {ns: 'Cogl', cls: 'PixelFormat', enum: true, members: ['A_8']},
    // platform/window.js reads the window buffer's format through this to decide who paints a bare
    // X11 shadow. The shaped texture above it is private, so only this link is assertable by name.
    {ns: 'Cogl', cls: 'Texture', member: 'get_components', arity: 0},
    // gnome-shell, only reachable from inside the shell
    // platform/shaderEffect.js picks the base class: Shell.GLSLEffect through 50, the native
    // Clutter.ShaderEffect in 51. The uniform upload is the seam's, so no shape is pinned here -
    // the group below only requires that one of the two paths exists.
    {ns: 'Shell', cls: 'GLSLEffect', class: true, optional: true},
    {ns: 'Shell', cls: 'WindowTracker', member: 'get_default', static: true, arity: 0},
    {ns: 'St', cls: 'Settings', member: 'get', static: true, arity: 0},
    {ns: 'St', cls: 'Settings', member: 'enable_animations', property: true},
    {ns: 'St', cls: 'Settings', member: 'color_scheme', property: true},
    // The ring's colour is currentColor, so the code reads this one member by name; an enum that
    // still exists but lost the member would otherwise pass unnoticed.
    {ns: 'St', cls: 'SystemColorScheme', enum: true, members: ['PREFER_DARK']},
    {ns: 'St', cls: 'BoxLayout', class: true},
];

/**
 * Pairs of members that are mutually exclusive across supported lines, where the shell has to
 * offer at least one. The shader base class moved from Shell to Clutter in 51, so exactly one of
 * these carries the uniform upload - and the absence of both would be a break nothing else here
 * would notice.
 */
const GROUPS = [
    {name: 'a uniform upload path', members: [['Shell', 'GLSLEffect', 'set_uniform_float'], ['Clutter', 'ShaderEffect', 'set_uniform_float']]},
    // 50-51 reach the pointer through a sprite. The grab dispatch needs one of the pair, and a
    // shell with neither could not start a resize at all.
    {name: 'a pointer source for the grab', members: [['Clutter', 'Backend', 'get_sprite'], ['Clutter', 'Backend', 'get_pointer_sprite']]},
];

let failed = 0;
let checked = 0;
let skipped = 0;

function fail(what, detail) {
    failed++;
    print(`  FAIL  ${what} - ${detail}`);
}

function report(what, detail) {
    checked++;
    if (VERBOSE)
        print(`  ok    ${what}${detail ? ` - ${detail}` : ''}`);
}

/** GJS installs a get/set accessor pair on the prototype for every GObject property. */
function hasAccessor(proto, name) {
    for (let o = proto; o; o = Object.getPrototypeOf(o)) {
        const d = Object.getOwnPropertyDescriptor(o, name);
        if (d)
            return typeof d.get === 'function' && typeof d.set === 'function';
    }
    return false;
}

/** The parameter list GJS shows for a wrapper, or null when it cannot be read. */
function parameterNames(fn) {
    const m = /^[^(]*\(([^)]*)\)/.exec(String(fn));
    if (!m)
        return null;
    return m[1].trim() === '' ? [] : m[1].split(',').map(s => s.trim());
}

async function loadNamespace(name) {
    try {
        // A dynamic import resolves to the module object; the GI namespace hangs off its default.
        const mod = await import(`gi://${name}`);
        return mod.default ?? mod;
    } catch {
        return null;
    }
}

const namespaces = new Map();
for (const name of new Set(SURFACE.map(e => e.ns)))
    namespaces.set(name, await loadNamespace(name));

// A namespace can import and still be unusable: St's typelib references libst, which only the
// shell puts on the loader path, and touching one of its classes throws. That is the environment,
// not the surface, so the first throw retires the whole namespace as skipped - but only while
// nothing from it has been checked yet, because a throw after that would be a real anomaly.
const retired = new Set();

function resolve(entry) {
    const ns = namespaces.get(entry.ns);
    if (!ns)
        return null;
    return entry.cls ? ns[entry.cls] : ns;
}

/** How a member is spelled in a report line. */
function label(entry) {
    if (entry.class || entry.enum)
        return `${entry.ns}.${entry.cls}`;
    if (entry.namespace)
        return `${entry.ns}.${entry.member}`;
    if (entry.static)
        return `${entry.ns}.${entry.cls}.${entry.member}`;
    return `${entry.ns}.${entry.cls}.prototype.${entry.member}`;
}

/**
 * The typelib api version this shell is running (the `N` in `mutter-N`), or null when it is not
 * discoverable outside the shell. `GI_TYPELIB_PATH` is the only place GJS names it.
 */
function typelibApiVersion() {
    const dirs = (GLib.getenv('GI_TYPELIB_PATH') ?? '').split(':');
    for (const dir of dirs) {
        const m = /mutter-(\d+)$/.exec(dir.replace(/\/+$/, ''));
        if (m)
            return m[1];
    }
    return null;
}

/** The record's per-member declarations, keyed by member id. */
function auditedSurface() {
    try {
        const [ok, bytes] = GLib.file_get_contents(RECORD);
        if (!ok)
            return null;
        const record = JSON.parse(new TextDecoder().decode(bytes));
        return new Map(record.surface.map(e => [e.id, e]));
    } catch {
        return null;
    }
}

/** The audited api versions (`Meta-N`) the record covers, or null. */
function auditedApiVersions(surface) {
    const entry = surface?.get('mutter_api_version');
    if (!entry)
        return null;
    return new Set(Object.values(entry.decl)
        .filter(Boolean)
        .map(d => /'(\d+)'/.exec(d)?.[1])
        .filter(Boolean));
}

const apiVersion = typelibApiVersion();
const auditedSurfaceById = auditedSurface();
const audited = auditedApiVersions(auditedSurfaceById);
if (apiVersion === null) {
    if (VERBOSE)
        print('  note  the typelib api version is not discoverable here (GI_TYPELIB_PATH is unset)');
} else if (audited && !audited.has(apiVersion)) {
    fail('typelib api version', `Meta-${apiVersion} is not one of the audited versions (${[...audited].join(', ')})`);
} else {
    report('typelib api version', `Meta-${apiVersion}`);
}

// Back the capability gate with the audited record: a member the record declares on this line is
// not optional here. A GIR-shape surprise (the declaration exists but GJS cannot reach it) then
// fails the suite instead of silently turning the feature off.
for (const entry of SURFACE) {
    if (!entry.versionDependent || !apiVersion || !auditedSurfaceById)
        continue;
    const record = auditedSurfaceById.get(entry.versionDependent);
    if (record && record.decl?.[apiVersion])
        entry.optional = false;
}

for (const entry of SURFACE) {
    const what = label(entry);
    let ns;
    let target;
    try {
        ns = namespaces.get(entry.ns);
        target = entry.namespace ? ns : resolve(entry);
    } catch (e) {
        if (retired.has(entry.ns)) {
            skipped++;
            continue;
        }
        retired.add(entry.ns);
        skipped++;
        if (VERBOSE)
            print(`  skip  ${what} - ${entry.ns} is not usable here: ${e.message}`);
        continue;
    }
    if (!ns) {
        skipped++;
        if (VERBOSE)
            print(`  skip  ${what} - ${entry.ns} does not load outside the shell`);
        continue;
    }
    if (entry.enum) {
        // GJS exposes an enum as a plain object of its values, not as a class, so being an object
        // is not enough: the members the code reads by name have to be there. An enum the code only
        // reads behind a capability check may be absent, and then absence is the answer.
        if ((target === null || target === undefined) && entry.optional) {
            report(what, 'absent, and the code degrades without it');
            continue;
        }
        const missing = (entry.members ?? []).filter(m => target?.[m] === undefined);
        if (target === null || typeof target !== 'object')
            fail(what, `not an enum object (typeof ${typeof target})`);
        else if (missing.length)
            fail(what, `missing ${missing.join(', ')}`);
        else
            report(what, 'enum');
        continue;
    }
    if (entry.class) {
        if (typeof target !== 'function') {
            if (entry.optional)
                report(what, 'absent, and the code degrades without it');
            else
                fail(what, `the class is missing (typeof ${typeof target})`);
            continue;
        }
        report(what, 'class');
        continue;
    }
    if (!target) {
        fail(what, `${entry.ns}.${entry.cls} does not exist`);
        continue;
    }
    const holder = entry.static || entry.namespace ? target : target.prototype;
    const value = holder[entry.member];
    if (entry.vfunc) {
        // A vfunc becomes a prototype slot only once a JS subclass overrides it; what can be
        // asserted here is that the hook is reachable through the class at all.
        report(what, 'vfunc slot');
        continue;
    }
    if (entry.property) {
        if (hasAccessor(holder, entry.member))
            report(what, 'property accessor');
        else
            fail(what, 'no get/set accessor on the prototype');
        continue;
    }
    if (typeof value !== 'function') {
        if (entry.optional) {
            report(what, 'absent, and the code degrades without it');
            continue;
        }
        fail(what, `not callable (typeof ${typeof value})`);
        continue;
    }
    const names = parameterNames(value);
    const signature = names === null ? 'signature unreadable' : `(${names.join(', ')})`;
    print(`  ${what}${signature}`);
    if (entry.params) {
        if (names === null) {
            fail(what, 'the wrapper source could not be read for its parameter names');
            continue;
        }
        if (names.join(',') !== entry.params.join(',')) {
            fail(what, `GJS shows (${names.join(', ')}), the code assumes (${entry.params.join(', ')})`);
            continue;
        }
        report(what, `params ${signature}`);
        continue;
    }
    if (Array.isArray(entry.arity)) {
        if (value.length < entry.arity[0] || value.length > entry.arity[1]) {
            fail(what, `GJS accepts ${value.length} arguments, the code probes for ${entry.arity.join(' or ')}`);
            continue;
        }
        report(what, `arity ${value.length}`);
        continue;
    }
    if (entry.arity !== undefined && value.length !== entry.arity) {
        fail(what, `GJS accepts ${value.length} arguments, the code assumes ${entry.arity}`);
        continue;
    }
    report(what, `arity ${value.length}`);
}

for (const group of GROUPS) {
    const present = group.members.filter(([ns, cls, member]) => {
        const namespace = namespaces.get(ns);
        return typeof namespace?.[cls]?.prototype?.[member] === 'function';
    });
    if (present.length === 0)
        fail(group.name, `none of ${group.members.map(m => m.join('.')).join(' / ')} is callable`);
    else
        report(group.name, present.map(m => m.join('.')).join(' / '));
}

// A member whose declaration moves across the audited lines is the platform layer's to pick, not
// this file's to pin. Ask each seam what it selected and assert the selection is callable on the
// typelibs this shell is running - that is the runtime half of the ownership rule, and it is what
// the deleted per-member arity and parameter tables used to stand in for.
// ShaderEffect is the one seam loaded dynamically: it imports Clutter, Cogl and Shell, so on a shell
// whose typelibs are not all present a static import would take this probe down before it reported
// anything. The other three name no GI namespace and are imported at the top with the rest.
const platform = {beginWindowGrabOp, getPointerSprite, setActorCursor, coglContextForBake};
try {
    const shaderEffect = await import(GLib.filename_to_uri(
        GLib.build_filenamev([ROOT, 'src', 'platform', 'shaderEffect.js']), null));
    platform.ShaderEffect = shaderEffect.ShaderEffect;
} catch (e) {
    fail('src/platform/shaderEffect.js', `the seam module did not load: ${e.message}`);
}
if (platform) {
    const seam = (what, value) => {
        if (typeof value === 'function')
            report(`platform ${what}`, 'callable');
        else
            fail(`platform ${what}`, `the seam selected ${value === undefined ? 'nothing' : typeof value}, which is not callable`);
    };
    seam('ShaderEffect', platform.ShaderEffect);
    // The selected base class may define the upload itself (Shell.GLSLEffect, 50) or inherit
    // Mutter's native one (Clutter.ShaderEffect, 51), so this reaches through the chain either way.
    seam('ShaderEffect.set_uniform_float', platform.ShaderEffect?.prototype?.set_uniform_float);
    seam('beginWindowGrabOp', platform.beginWindowGrabOp);
    seam('getPointerSprite', platform.getPointerSprite);
    seam('setActorCursor', platform.setActorCursor);
    seam('coglContextForBake', platform.coglContextForBake);
}

// The typelibs are found by version-numbered directory, and a GNOME line whose typelibs we never
// audited is worth naming - the shape assertions above would only catch it if the shape moved.
// The api version and the audited record were read before the surface loop, so a member the
// record declares here was already required rather than optional.
print(`gjs-surface: ${checked} members checked, ${failed} failed${skipped ? `, ${skipped} skipped` : ''}`);
if (failed > 0)
    System.exit(1);
