import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CursorShape, setActorCursor} from '../platform/actorCursor.js';
import {journal} from '../platform/journal.js';
import {
    getWindowActors,
    getActiveWorkspace,
    getStage,
    getStageDimensions,
} from '../platform/display.js';
import {
    getWindowFrameRect,
    getWindowType,
    getWindowPid,
    getWindowDisplayTitle,
    isWindowMinimized,
    isWindowHidden,
    isWindowOnAllWorkspaces,
    isWindowLocatedOnWorkspace,
} from '../platform/window.js';

import {INSPECTOR_DBUS_NAME, INSPECTOR_DBUS_PATH, INSPECTOR_DBUS_IFACE_XML, parseDebugFlag} from './pickWire.js';
import {extractDiagnosticProperties, cachedNativeLikeCorners} from './pickDiagnostics.js';
import {pickTarget} from './pickTarget.js';
import {ADWAITA_STYLE} from './adwaitaStyle.generated.js';
import {HIGHLIGHT_BG_TRANSPARENTIZE, HIGHLIGHT_BORDER_WIDTH} from './inspectorStyle.generated.js';
import {isDecoratableWindowType} from './detector.js';
import {
    expectedWindowRadius,
    highlightBoundingBox,
    highlightOuterRadius,
} from './pickHighlight.js';
import {readWindow} from './window.js';
import {getWindowFromActor} from '../platform/windowActor.js';

function highlightStyle(outerRadius) {
    return `border: ${HIGHLIGHT_BORDER_WIDTH}px solid -st-accent-color; ` +
        `background-color: st-transparentize(-st-accent-color, ${HIGHLIGHT_BG_TRANSPARENTIZE}); ` +
        `border-radius: ${outerRadius}px;`;
}

export class InspectorService {
    constructor(manager) {
        this._manager = manager;
        this._activeGrab = null;
        this._overlay = null;
        this._highlight = null;
        this._pendingInvocation = null;
        this._pendingDiagnostics = false;
        try {
            this._dbusImpl = Gio.DBusExportedObject.wrapJSObject(INSPECTOR_DBUS_IFACE_XML, this);
            this._dbusImpl.export(Gio.DBus.session, INSPECTOR_DBUS_PATH);
            this._ownerId = Gio.DBus.session.own_name(
                INSPECTOR_DBUS_NAME,
                Gio.BusNameOwnerFlags.REPLACE,
                null,
                null
            );
        } catch (e) {
            this.destroy();
            throw e;
        }
    }

    destroy() {
        // Guarded: `_cleanupPickUI` touches actors that may already be gone at shell shutdown.
        try {
            this._finishInteractivePick(null);
        } catch (e) {
            journal.failure(e, 'Failed to tear down the window picker');
        }

        if (this._ownerId) {
            Gio.DBus.session.unown_name(this._ownerId);
            this._ownerId = null;
        }

        if (this._dbusImpl) {
            try {
                this._dbusImpl.unexport();
            } finally {
                GObject.signal_handlers_destroy(this._dbusImpl);
                this._dbusImpl = null;
            }
        }
    }

    /** `true` adds read-only diagnostics to the same gesture. */
    PickWindowAsync(params, invocation) {
        const {valid, diagnostics} = parseDebugFlag(params);
        if (!valid) {
            invocation.return_error_literal(
                Gio.IOErrorEnum,
                Gio.IOErrorEnum.INVALID_ARGUMENT,
                'PickWindow requires a boolean debug argument; pass false for the interactive pick'
            );
            return;
        }

        if (this._pendingInvocation) {
            invocation.return_error_literal(
                Gio.IOErrorEnum,
                Gio.IOErrorEnum.BUSY,
                'Window inspection is already in progress'
            );
            return;
        }

        this._pendingInvocation = invocation;
        this._pendingDiagnostics = diagnostics;
        try {
            this._startInteractivePick();
        } catch (e) {
            // Answer even on failure, or the invocation stays pending and every later pick is BUSY.
            journal.failure(e, 'Failed to start the window picker');
            this._finishInteractivePick(null);
        }
    }

    _findTargetWindow(stageX, stageY) {
        const actors = getWindowActors();
        const activeWorkspace = getActiveWorkspace();
        const candidates = [];
        for (const winActor of actors) {
            try {
                const win = getWindowFromActor(winActor);
                let onAllWorkspaces = false;
                let onWorkspace = false;
                if (activeWorkspace && win) {
                    onAllWorkspaces = isWindowOnAllWorkspaces(win);
                    if (!onAllWorkspaces)
                        onWorkspace = isWindowLocatedOnWorkspace(win, activeWorkspace);
                }
                candidates.push({
                    window: win,
                    minimized: isWindowMinimized(win),
                    hidden: isWindowHidden(win),
                    // `is_mapped` may be absent; a present one that returns false is the skip.
                    mapped: !(winActor?.is_mapped && !winActor.is_mapped()),
                    onAllWorkspaces,
                    onWorkspace,
                    decoratable: isDecoratableWindowType(getWindowType(win)),
                    frame: getWindowFrameRect(win),
                });
            } catch {
                candidates.push(null);
            }
        }
        return pickTarget(candidates, activeWorkspace, stageX, stageY);
    }

    _buildReply(win, diagnostics) {
        const answer = this._manager.pickAnswer(win);
        const properties = {...answer?.properties ?? {}};

        if (diagnostics) {
            Object.assign(properties, extractDiagnosticProperties(
                win, this._manager.decorationFor(win), null, St));
            // Cache only: a diagnostic must not start the probe it observes; `unknown` = uncached.
            properties.nativeLikeCorners = cachedNativeLikeCorners(
                this._manager.classifier, getWindowPid(win));
            properties.cornerAlpha = this._manager.cornerProbe?.lastSampleText(win) ?? 'unavailable';
        }

        if (answer?.environment)
            Object.assign(properties, answer.environment);

        // Display only, not used in rule identity matching.
        const title = getWindowDisplayTitle(win);
        if (title)
            properties.windowTitle = title;

        if (typeof answer?.suggestedState === 'string')
            properties.suggestedState = answer.suggestedState;
        if (typeof answer?.suggestedStateWouldChange === 'boolean')
            properties.suggestedStateWouldChange = String(answer.suggestedStateWouldChange);
        return properties;
    }

    _getExpectedWindowRadius(win) {
        const reading = readWindow(win, {classifier: this._manager.classifier});
        if (!reading)
            return 0;

        return expectedWindowRadius({
            isFullscreen: reading.isFullscreen,
            isMaximized: reading.isMaximized,
            isTiled: reading.tiled,
            isActivelyClipped: Boolean(this._manager.isWindowActivelyClipped(win)),
            // An unlanded read keeps the old default.
            hasNativeLikeCorners: reading.nativeLikeCorners ?? true,
            hasSsd: reading.hasSsd,
            baseRadius: ADWAITA_STYLE.window.radius,
        });
    }

    _startInteractivePick() {
        // Publish both refs before `add_child`, or a throw leaves the overlay eating every click.
        const dims = getStageDimensions();
        this._overlay = new St.Widget({
            name: 'WindowNativizerInspectorOverlay',
            reactive: true,
            x: 0,
            y: 0,
            width: dims.width,
            height: dims.height,
        });

        this._currentRadius = null;
        // `-st-accent-color` re-resolves when St.Settings changes, so no signal of our own.
        this._highlight = new St.Widget({
            name: 'WindowNativizerInspectorHighlight',
            style: highlightStyle(0),
            visible: false,
        });

        Main.uiGroup.add_child(this._overlay);
        Main.uiGroup.add_child(this._highlight);

        this._overlay.connect('motion-event', (_actor, event) => {
            const [x, y] = event.get_coords();
            this._updateHighlightAt(x, y);
            return Clutter.EVENT_STOP;
        });

        this._overlay.connect('button-press-event', (_actor, event) => {
            let targetWin = null;
            try {
                if (event.get_button() === Clutter.BUTTON_PRIMARY) {
                    const [x, y] = event.get_coords();
                    targetWin = this._findTargetWindow(x, y);
                }
            } catch {
            }
            this._finishInteractivePick(targetWin);
            return Clutter.EVENT_STOP;
        });

        this._overlay.connect('key-press-event', (_actor, event) => {
            const symbol = event.get_key_symbol();
            if (symbol === Clutter.KEY_Escape)
                this._finishInteractivePick(null);
            return Clutter.EVENT_STOP;
        });

        try {
            this._activeGrab = Main.pushModal(this._overlay);
        } catch (e) {
            // Must answer the D-Bus call, or the prefs window hangs waiting.
            journal.failure(e, 'Could not grab the window picker');
            this._finishInteractivePick(null);
            return;
        }
        try {
            setActorCursor(getStage(), CursorShape.CROSSHAIR);
        } catch {
            // The cursor is cosmetic; a stage that refused the call must not stop a pick.
        }
    }

    _updateHighlightAt(x, y) {
        try {
            const targetWin = this._findTargetWindow(x, y);
            if (!targetWin) {
                this._highlight.visible = false;
                return;
            }
            const frame = getWindowFrameRect(targetWin);
            if (!frame)
                return;
            const box = highlightBoundingBox(frame, HIGHLIGHT_BORDER_WIDTH);
            const outerRadius = highlightOuterRadius(
                this._getExpectedWindowRadius(targetWin),
                HIGHLIGHT_BORDER_WIDTH
            );

            this._highlight.set_position(box.x, box.y);
            this._highlight.set_size(box.width, box.height);
            if (this._currentRadius !== outerRadius) {
                this._currentRadius = outerRadius;
                this._highlight.style = highlightStyle(outerRadius);
            }
            this._highlight.visible = true;
        } catch {
            this._highlight.visible = false;
        }
    }

    _finishInteractivePick(win) {
        const invocation = this._pendingInvocation;
        const diagnostics = this._pendingDiagnostics;
        this._pendingInvocation = null;
        this._pendingDiagnostics = false;

        try {
            if (invocation)
                this._answerPick(invocation, win, diagnostics);
        } finally {
            // A reply that failed must not strand a reactive overlay holding the modal grab.
            this._cleanupPickUI();
        }
    }

    _answerPick(invocation, win, diagnostics) {
        const encode = properties => new GLib.Variant('(a{ss})', [properties]);
        let variant;
        try {
            variant = encode(win ? this._buildReply(win, diagnostics) : {});
        } catch (e) {
            journal.failure(e, 'Failed to answer the pick');
            variant = encode({});
        }
        try {
            invocation.return_value(variant);
        } catch {
        }
    }

    _cleanupPickUI() {
        // popModal can throw "incorrect pop"; cursor and overlay must be restored either way.
        try {
            if (this._activeGrab)
                Main.popModal(this._activeGrab);
        } catch (e) {
            journal.failure(e, 'Failed to release the window picker grab');
        } finally {
            this._activeGrab = null;
        }

        try {
            setActorCursor(getStage(), CursorShape.DEFAULT);
        } catch {
        }

        this._currentRadius = null;
        try {
            this._highlight?.destroy();
        } catch {
        }
        this._highlight = null;

        try {
            this._overlay?.destroy();
        } catch {
        }
        this._overlay = null;
    }
}
