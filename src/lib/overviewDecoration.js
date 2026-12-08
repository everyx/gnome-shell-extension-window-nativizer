const NO_READINGS = Object.freeze({
    radius: 0, insets: null, erase: false, scale: 1,
    shadow: null, forceOverviewCorners: false,
});

import {
    Diagnostic,
    overviewMaskRefusalWarning,
    windowIdentityLabel,
} from './diagnosticInvariants.js';
import {ZERO_INSETS} from './frame.js';
import {readDeclaredIdentity} from './window.js';
import {journal} from '../platform/journal.js';
import {Subscriptions} from './subscriptions.js';
import {WindowClientType} from './mutterRules.generated.js';
import {isPaintableFrame} from '../effects/clipParams.js';
import {getWorkspaceCount} from '../platform/display.js';
import {countSurfaceActorsCoveringBox, getWindowSurfaceContainer} from '../platform/surfaceContainer.js';
import {getOverviewPreviews, getWindowActor, getWindowClientType, getWindowFrameRect, isWindowOnAllWorkspaces} from '../platform/window.js';

/** 255 takes Mutter's opaque fast path, which skips the mask; one below it keeps the mask in play. */
const BYPASS_OPACITY = 254;

/** A zero scale builds a texture with no pixels; the floor keeps the mask allocatable. */
const MIN_MASK_SCALE = 0.05;

/** Thumbnails never scale past this fraction, which bounds the resolution the mask needs. */
const OVERVIEW_PREVIEW_MAX_SCALE = 0.95;

const OVERVIEW_MASK_MAX_DIMENSION = 2560;

export class OverviewDecoration {
    /** @param options.OverviewShadow - a Clutter.Clone subclass, carrying one parent only. */
    constructor(win, options = {}) {
        this._win = win;
        this._OverviewMask = options.OverviewMask ?? null;
        this._OverviewShadowClass = options.OverviewShadow ?? null;
        this._onModeChange = options.onModeChange ?? null;

        this._inOverview = false;
        this._destroyed = false;
        this._stex = null;
        this._maskKey = null;
        this._bypassContainer = null;
        this._savedBypassOpacity = 255;
        this._hooks = new Subscriptions();
        this._hooksInstalled = false;
        this._shadows = [];

        this._canMask = false;
        this._readings = NO_READINGS;
        this._mountedShadowSource = null;
        this._maskRefusalDiagnostic = new Diagnostic(options.journal ?? journal);
    }

    get inOverview() {
        return this._inOverview;
    }

    get stateView() {
        return {
            inOverview: this._inOverview,
            hasMask: Boolean(this._stex),
            hasShadow: this._shadows.length > 0,
            hasBypass: Boolean(this._bypassContainer),
        };
    }

    canApplyMask({drawClip, hasStyle}) {
        if (!drawClip || !hasStyle)
            return false;
        const clientType = getWindowClientType(this._win);
        // Unreadable is unknown, not "not X11": a wrong guess overwrites an unrestorable shape.
        if (clientType === null || clientType === undefined)
            return false;
        return clientType !== WindowClientType.X11;
    }

    setMode(inOverview, readings = {}) {
        this._inOverview = Boolean(inOverview) && !this._destroyed;

        this._canMask = this.canApplyMask({
            drawClip: readings.drawClip ?? false,
            hasStyle: readings.hasStyle ?? false,
        });
        this._readings = {
            radius: readings.radius ?? 0,
            insets: readings.insets ?? null,
            erase: readings.erase ?? false,
            scale: readings.scale ?? 1,
            shadow: readings.shadow ?? null,
            forceOverviewCorners: Boolean(readings.forceOverviewCorners),
        };

        return this._settleMode();
    }

    _maskReachesCorners() {
        return countSurfaceActorsCoveringBox(getWindowSurfaceContainer(this._win)) < 2;
    }

    _settleMode() {
        if (this._destroyed || !this._inOverview) {
            this._release();
            return 'square';
        }

        // Mask, forced clip or square: forcing also needs the mask to reach every painted corner.
        const forcedToClip = this._readings.forceOverviewCorners && !this._maskReachesCorners();
        const maskable = this._canMask && this._maskReady() && !forcedToClip;
        this._syncHooks();
        let installed = false;
        if (maskable)
            installed = this._applyMask();
        else
            this._clearMask();
        this._applyShadow();
        if (installed)
            return 'mask';
        return this._readings.forceOverviewCorners ? 'clip' : 'square';
    }

    /** Re-entrant release; destroy() is terminal. */
    drop() {
        this._inOverview = false;
        this._release();
    }

    destroy() {
        this._destroyed = true;
        this.drop();
    }

    _release() {
        this._maskRefusalDiagnostic.reset();
        this._clearMask();
        this._clearShadow();
        this._syncHooks();
    }

    _syncHooks() {
        if (!this._inOverview) {
            this._hooks.disconnectAll();
            this._hooksInstalled = false;
            return;
        }
        if (this._hooksInstalled)
            return;
        this._hooks.disconnectAll();
        this._hooks.connect(this._win, 'size-changed', () => this._refresh());
        this._hooks.connect(this._win, 'workspace-changed', () => this._refresh());
        this._hooksInstalled = true;
    }

    _textureBufferKey(stex) {
        const multi = stex?.get_texture?.() ?? null;
        if (!multi)
            return null;
        const width = multi.get_width?.() ?? 0;
        const height = multi.get_height?.() ?? 0;
        if (!(width > 0) || !(height > 0))
            return null;
        return `${width}x${height}`;
    }

    _maskReady() {
        const actor = getWindowActor(this._win);
        const stex = actor?.get_texture?.() ?? null;
        return this._textureBufferKey(stex) !== null && isPaintableFrame(actor);
    }

    _applyMask() {
        const buildRoundedMask = this._OverviewMask?.buildRoundedMask;
        if (!buildRoundedMask)
            return this._refuseMask('no mask builder is available');

        const actor = getWindowActor(this._win);
        const stex = actor?.get_texture?.() ?? null;
        const multi = stex?.get_texture?.() ?? null;
        const context = multi?.get_plane?.(0)?.get_context?.() ?? null;
        if (!stex || !context)
            return this._refuseMask('the shaped texture or its context is unavailable');

        const actorWidth = actor?.width ?? 0;
        const actorHeight = actor?.height ?? 0;
        const textureWidth = multi.get_width?.() ?? 0;
        const textureHeight = multi.get_height?.() ?? 0;
        if (!(actorWidth > 0) || !(actorHeight > 0) || !(textureWidth > 0) || !(textureHeight > 0))
            return this._refuseMask('the actor or texture has no positive size');

        // Insets and radius are logical; the texture carries the client's buffer.
        const bufferScale = textureWidth / actorWidth;
        const insets = this._readings.insets ?? ZERO_INSETS;
        const key = this._maskKeyFor(textureWidth, textureHeight, bufferScale);

        if (this._stex === stex && this._maskKey === key) {
            this._applyOpacityBypass();
            return true;
        }

        const maskScale = this._overviewMaskScale(textureWidth, textureHeight, bufferScale, this._readings.scale || 1);
        const mask = buildRoundedMask(context, {
            width: textureWidth * maskScale,
            height: textureHeight * maskScale,
            frameX: insets.left * bufferScale * maskScale,
            frameY: insets.top * bufferScale * maskScale,
            frameW: (actorWidth - insets.left - insets.right) * bufferScale * maskScale,
            frameH: (actorHeight - insets.top - insets.bottom) * bufferScale * maskScale,
            radius: this._readings.radius * bufferScale * maskScale,
            erase: this._readings.erase,
        });
        if (!mask)
            return this._refuseMask('the mask builder returned nothing');

        stex.set_mask_texture(mask);

        this._stex = stex;
        this._maskKey = key;
        this._maskRefusalDiagnostic.check(null);
        this._applyOpacityBypass();
        return true;
    }

    _maskKeyFor(textureWidth, textureHeight, bufferScale) {
        const {left = 0, top = 0, right = 0, bottom = 0} = this._readings.insets ?? {};
        return [textureWidth, textureHeight, bufferScale, this._readings.scale, this._readings.radius,
            this._readings.erase, left, top, right, bottom].join(':');
    }

    _applyOpacityBypass() {
        const container = getWindowSurfaceContainer(this._win);
        if (!container)
            return;
        if (container === this._bypassContainer)
            return;
        this._restoreOpacityBypass();
        try {
            this._savedBypassOpacity = container.get_opacity();
            container.set_opacity(Math.min(BYPASS_OPACITY, this._savedBypassOpacity));
            this._bypassContainer = container;
        } catch {
            this._bypassContainer = null;
        }
    }

    _restoreOpacityBypass() {
        if (!this._bypassContainer)
            return;
        try {
            this._bypassContainer.set_opacity(this._savedBypassOpacity);
        } catch {
            // Container already destroyed; nothing left to restore.
        }
        this._bypassContainer = null;
    }

    _refuseMask(reason) {
        if (this._readings.forceOverviewCorners) {
            this._maskRefusalDiagnostic.check(null);
            return false;
        }
        // Identity, never the title: a title can carry a document name or chat partner into the journal.
        const label = windowIdentityLabel({wmClass: readDeclaredIdentity(this._win)});
        this._maskRefusalDiagnostic.check(overviewMaskRefusalWarning(reason, label));
        return false;
    }

    _overviewMaskScale(textureWidth, textureHeight, bufferScale, monitorScale) {
        const longest = Math.max(textureWidth, textureHeight);
        const previewScale = OVERVIEW_PREVIEW_MAX_SCALE * monitorScale / (bufferScale || 1);
        const scale = Math.min(previewScale, OVERVIEW_MASK_MAX_DIMENSION / longest);
        return Math.min(1, Math.max(scale, MIN_MASK_SCALE));
    }

    _refresh() {
        if (!this._inOverview)
            return;
        this._clearMask();
        this._clearShadow();
        this._onModeChange?.(this._settleMode());
    }

    _clearMask() {
        this._restoreOpacityBypass();

        if (this._stex) {
            const opaqueMask = this._OverviewMask?.opaqueMask;
            const context = this._stex.get_texture?.()?.get_plane?.(0)?.get_context?.() ?? null;
            if (opaqueMask && context) {
                try {
                    this._stex.set_mask_texture(opaqueMask(context));
                } catch {
                    // Shaped texture already gone.
                }
            }
            this._stex = null;
        }
        this._maskKey = null;
    }

    _expectedPreviewCount() {
        if (!isWindowOnAllWorkspaces(this._win))
            return 1;
        return Math.max(1, getWorkspaceCount());
    }

    _applyShadow() {
        const OverviewShadow = this._OverviewShadowClass;
        if (!this._readings.shadow || !OverviewShadow)
            return;
        if (this._mountedShadowSource !== this._readings.shadow) {
            this._clearShadow();
            this._mountedShadowSource = this._readings.shadow;
        }
        if (this._shadows.length >= this._expectedPreviewCount())
            return;

        // No throwOnError: a raise would escape the Clutter signal handler instead of skipping this pass.
        const width = getWindowFrameRect(this._win)?.width ?? 0;
        if (!(width > 0))
            return;

        for (const preview of getOverviewPreviews(this._win)) {
            if (this._shadows.some(entry => entry.preview === preview))
                continue;
            const container = preview?.window_container ?? null;
            if (!container)
                continue;
            try {
                const shadow = new OverviewShadow(this._readings.shadow, preview, container, width);
                const entry = {preview, shadow};
                this._shadows.push(entry);
                shadow.connect('destroy', () => {
                    const index = this._shadows.indexOf(entry);
                    if (index >= 0)
                        this._shadows.splice(index, 1);
                });
            } catch {
                // A half-built preview: the next settle tops the missing clones up.
            }
        }
    }

    _clearShadow() {
        const shadows = this._shadows;
        this._shadows = [];
        this._mountedShadowSource = null;
        for (const {shadow} of shadows) {
            try {
                shadow.destroy();
            } catch {
                // Preview already destroyed.
            }
        }
    }
}
