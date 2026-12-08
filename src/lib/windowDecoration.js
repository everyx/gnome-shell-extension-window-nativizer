import {resolveClipTarget} from './clipTarget.js';
import {MIN_DECORABLE_SIZE} from './detector.js';
import {BodyPlan, readActorSize, windowSizeFrom} from '../effects/bodyPlan.js';
import {cutsParted, cutParityWarning} from '../effects/clipParams.js';
import {decorationPass} from '../effects/decorationPass.js';
import {insetsMoved, rectEquals} from '../platform/rect.js';
import {flatSafeInsets} from './frame.js';
import {journal} from '../platform/journal.js';
import {Diagnostic} from './diagnosticInvariants.js';
import {normalizeConstrainedEdges} from './resizeBand.js';
import {OverviewDecoration} from './overviewDecoration.js';
import {resolveMonitorBounds} from '../platform/display.js';
import {safeRead} from '../platform/read.js';
import {getWindowGroup, getDisplay, setActorBelowSibling} from '../platform/display.js';
import {getWindowActor} from '../platform/window.js';

export class WindowDecoration {
    /** Every option is a seam: omit it and the real Shell object is used. */
    constructor(win, options = {}) {
        this._win = win;
        this._container = options.container ?? (getWindowGroup() ?? null);
        this._display = options.display ?? (getDisplay() ?? null);
        this._St = options.St ?? (globalThis.St ?? null);

        this._RoundedClipEffect = options.RoundedClipEffect ?? null;
        this._ShadowActor = options.ShadowActor ?? null;
        this._ResizeBand = options.ResizeBand ?? null;
        this._journal = options.journal ?? journal;
        this._requestPass = options.requestPass ?? null;

        // The overview's decoration owns its lifecycle; the desktop reads its mode, nothing more.
        this.overview = new OverviewDecoration(win, {
            OverviewMask: options.OverviewMask ?? null,
            OverviewShadow: options.OverviewShadow ?? null,
            journal: this._journal,
            // A card rebuild can settle on another mode; follow what installed, not what was asked.
            onModeChange: mode => this._syncOverviewClip(mode),
        });

        this.clip = null;
        this.clipTarget = null;
        // The resolved target's phase strategy; the clip effect reads it at attach/repin time.
        this.clipPhaseInTransform = true;

        // Not 1.0: it holds the last good scale for later passes, since unread means unknown.
        this._scale = null;
        // Reference points kept across passes; they advance only when a pass acts on a fresh body.
        this.bodyPlan = new BodyPlan();
        // Latched once, never moved: the visual floor reads it, so a drag cannot flip the corners.
        this._initialFrameSize = null;
        // One cut drawn from a body the other did not: reported on the pass, which is after both paints.
        this._cutParity = new Diagnostic(this._journal, 1);
        // The hold's witness: the ring is buffer - frame, so only a moved buffer makes a ring real.
        this._witness = null;
        // The last pass both cuts painted: the one record a mode change re-pushes outside a pass.
        this._pass = null;
        // The force-corners flag for this pass; the overview then picks the legacy offscreen clip.
        this._forceOverviewCorners = false;

        this.shadow = null;
        this.resizeBand = null;
    }

    get isActivelyClipped() {
        return Boolean(this.clip && this._pass?.drawClip);
    }

    get hasClip() {
        return Boolean(this.clip);
    }

    get hasShadow() {
        return Boolean(this.shadow);
    }

    get hasResizeBand() {
        return Boolean(this.resizeBand);
    }

    /** Both cuts read the window live at paint, so one geometry change repaints both of them. */
    repaintCuts() {
        this.clip?.queue_repaint();
        this.shadow?.queue_redraw();
    }

    /** The size the window was first decided at, or null while the latch is open. */
    get initialFrameSize() {
        return this._initialFrameSize;
    }

    /** Closes the latch; below the floor is unreadable, not small. */
    latchInitialFrameSize({frameWidth, frameHeight} = {}) {
        if (!this._initialFrameSize && frameWidth >= MIN_DECORABLE_SIZE &&
            frameHeight >= MIN_DECORABLE_SIZE &&
            Number.isFinite(frameWidth) && Number.isFinite(frameHeight))
            this._initialFrameSize = {width: frameWidth, height: frameHeight};
        return this.initialFrameSize;
    }

    get stateView() {
        return {
            hasClip: Boolean(this.clip),
            drawClip: Boolean(this._pass?.drawClip),
            isActivelyClipped: this.isActivelyClipped,
            hasShadow: this.hasShadow,
            hasResizeBand: this.hasResizeBand,
            ring: this._pass?.ring ? {...this._pass.ring} : null,
            overview: this.overview.stateView,
        };
    }

    /** Live clip internals for the diagnostic reply; an unreadable value is null, not an error. */
    get diagnosticsView() {
        const clip = this.clip;
        const hasClip = Boolean(clip);
        const target = safeRead(() => clip?.get_actor?.() ?? this.clipTarget, null);
        const shadow = safeRead(() => this.shadow?.diagnosticsView ?? null, null);
        // The effect answers for its own fields; this view only composes the answers.
        const effect = hasClip ? safeRead(() => clip.diagnosticsView ?? null, null) : null;

        return {
            clipTargetType: hasClip
                ? safeRead(() => target?.constructor?.$gtype?.name ?? 'unavailable', null)
                : null,
            clipTargetName: hasClip ? safeRead(() => target?.name ?? 'unavailable', null) : null,
            phaseInTransform: hasClip
                ? safeRead(() => Boolean(effect?.phaseInTransform ?? this.clipPhaseInTransform), null)
                : null,
            clipFrame: effect?.frame ?? null,
            clipInsets: hasClip ? safeRead(() => this._pass?.ring?.insets ?? null, null) : null,
            clipScale: effect?.scale ?? null,
            clipEnabled: hasClip ? safeRead(() => Boolean(clip.enabled), null) : null,
            clipSuspended: hasClip ? safeRead(() => Boolean(effect?.suspended), null) : null,
            // The target's live box: one pick shows which side moved when shadow and clip disagree.
            containerBox: safeRead(() => target
                ? {x: target.x, y: target.y, width: target.width, height: target.height}
                : null, null),
            shadowWidth: shadow?.width ?? null,
            shadowHeight: shadow?.height ?? null,
            shadowCast: shadow?.cast ?? null,
            shadowRightBand: shadow?.rightBand ?? null,
        };
    }

    _getActor(actor = null) {
        if (actor)
            return actor;
        return getWindowActor(this._win);
    }

    /** Applies one pass's actions and readings; the target comes from the window when omitted. */
    apply(request) {
        const winActor = this._getActor(request.actor ?? null);
        if (!winActor)
            return;

        const read = this._readPass(request, winActor);
        this._drawPass(read, winActor);
        this._settlePass(read, winActor);
    }

    /** Reads all pass inputs before any write, so no read can be reordered behind a mutating write. */
    _readPass({
        actions, inputs, target = null, surfaceContainer = undefined,
        inOverview = false, forceOverviewCorners = false,
    }, winActor) {
        this._forceOverviewCorners = Boolean(forceOverviewCorners);

        const resolvedTarget = target ??
            resolveClipTarget(this._win, winActor, this._St, surfaceContainer);
        // An unallocated container defers: never attach the clip to an unverified actor mid-pass.
        if (resolvedTarget?.defer) {
            if (!this.clipTarget) {
                this.clipTarget = winActor;
                this.clipPhaseInTransform = false;
            }
        } else {
            this.clipTarget = resolvedTarget?.actor ?? null;
            this.clipPhaseInTransform = resolvedTarget?.phaseInTransform ?? false;
        }
        const clipTarget = this.clipTarget;
        const rawInsets = inputs.insets;
        // An unreadable scale must not postpone the clip: an unclipped frame is worse than 1.0.
        const readableScale = this._resolveScale(inputs);

        // Hand it the plan, not a body: actors are read live at paint, so the cut tracks the frame.
        const windowSize = windowSizeFrom(inputs?.frameRect, inputs?.bufferRect);
        const passPlan = this.bodyPlan.settle;

        // Hold a ring that drifts while nothing else moves: the buffer witnesses it, not the frame.
        const buffer = inputs?.bufferRect ?? null;
        const witness = this._witness;
        let ringNow = rawInsets;
        // The hold is for a buffer that did not move: a null ring is frame-not-inside-buffer, not a
        // drifted one, and insetsMoved answers false for it.
        if (rectEquals(witness?.buffer, buffer) && insetsMoved(witness?.ring, rawInsets))
            ringNow = witness.ring;
        const scale = readableScale ?? 1.0;
        const ring = {
            insets: actions.ring.safeInset && (actions.drawClip || actions.drawShadow)
                ? flatSafeInsets(scale) : ringNow,
            clear: actions.ring.clear,
            erase: actions.ring.clear || actions.ring.safeInset,
        };

        return {
            actions, inputs, inOverview, ring, ringNow, buffer, windowSize, passPlan,
            scale, readableScale, scaleCandidates: inputs?.monitorScaleCandidates ?? null,
            clipTarget, phaseInTransform: this.clipPhaseInTransform,
        };
    }

    /** The writes, in the order the devices need them; the pass is recorded once they exist. */
    _drawPass(read, winActor) {
        const {actions, ring, inOverview} = read;

        this._syncClip(actions.drawClip || actions.ring.clear, read.clipTarget, ring.insets, inOverview);

        // A cleared ring defers to the client's shadow, but never while our clip is in place.
        const deferToClientShadow = actions.ring.clear && !this.clip;
        this._syncShadow(actions.drawRing || (!deferToClientShadow && actions.drawShadow), winActor);

        this._syncResizeBand(actions.drawResize, read.inputs, ring.insets, winActor);

        // Only a readable scale is stored: the substituted 1.0 lays out this pass and no more.
        this._scale = read.readableScale;
        // Record what is drawn, not asked: the overview must not mask a corner no clip ever cut.
        const drawnClip = Boolean(this.clip && actions.drawClip && actions.style.radius > 0);
        const pass = decorationPass({
            style: actions.style,
            ring,
            drawClip: drawnClip,
            scale: read.scale,
            readableScale: read.readableScale,
            scaleCandidates: read.scaleCandidates,
            bodyPlan: read.passPlan,
            clipTarget: read.clipTarget,
            phaseInTransform: read.phaseInTransform,
            // Not snapshotted: the overview owns this answer and setMode refuses while it is
            // destroyed, so the value is read from the owner rather than from the request.
            inOverview: this.overview.inOverview,
        });
        this._pass = pass;
        this.clip?.applyPass(pass);
        // Both cuts read one phase source and body: a transient disagreement cannot split them.
        this.shadow?.applyPass(pass);

        // Presence changes only in _syncClip, so this pass's style is pushed here, and can throw.
        this.setOverviewMode(inOverview);
    }

    /** Written last: a throw must not advance the episode, though an attached effect stays. */
    _settlePass(read, winActor) {
        const settled = this.bodyPlan.next({
            targetSize: readActorSize(read.clipTarget),
            windowActorSize: readActorSize(winActor),
            windowSize: read.windowSize,
        });
        // A settle that kept a body it does not believe needs another pass to give up on it, or the
        // body stays on the losing read until an unrelated signal - never, for a stopped window.
        if (settled.unsettled)
            this._requestPass?.();
        this._reportCutParity();
        this._witness = {buffer: read.buffer, ring: read.ringNow};
    }

    /** The two cuts read one window at paint, so one window size means one body; a pair that parted. */
    _reportCutParity() {
        const clip = this.clip?.lastCutBody ?? null;
        const shadow = this.shadow?.lastCutBody ?? null;
        const parted = cutsParted(clip, shadow);
        if (!parted) {
            this._cutParity.check(null);
            return;
        }
        this._cutParity.check(cutParityWarning(clip, shadow, parted.delta));
    }

    /** Falls back to the last good scale, so a transient miss cannot jump a fractional display. */
    _resolveScale(inputs) {
        const scale = inputs?.monitorScale;
        if (typeof scale === 'number' && scale > 0 && Number.isFinite(scale))
            return scale;
        return this._scale ?? null;
    }

    /** Hands the overview what it cannot read, then keeps the clip on the mode it chose. */
    setOverviewMode(inOverview, clipInsets = this.clip ? this._pass?.ring?.insets ?? null : null) {
        const pass = this._pass;
        const mode = this.overview.setMode(inOverview, {
            radius: pass?.style?.radius ?? 0,
            insets: clipInsets,
            erase: this.clip ? Boolean(pass?.ring?.erase) : false,
            scale: this._scale,
            drawClip: Boolean(pass?.drawClip),
            hasStyle: Boolean(pass?.style),
            forceOverviewCorners: this._forceOverviewCorners,
            shadow: this.shadow,
        });

        this._syncOverviewClip(mode);
    }

    /** Re-hands the pass: an overview mode change outside a pass must restate its parameters. */
    _pushPass() {
        if (!this.clip || !this._pass)
            return;
        this.clip.applyPass?.(decorationPass({...this._pass, inOverview: this.overview.inOverview}));
    }

    /** Keeps the clip on the mode that installed: a pass, or a card rebuild under a resize. */
    _syncOverviewClip(mode) {
        if (!this.clip)
            return;
        // The desktop just has the clip on; enabled is computed once, so resume and enable agree.
        const enabled = this.overview.inOverview ? mode === 'clip' : true;
        if (enabled)
            this.clip.resume?.();
        this.clip.set_enabled(enabled);
        this._pushPass();
    }

    _syncClip(wantEffect, clipTarget = null, insets = null, inOverview = false) {
        const wanted = wantEffect && Boolean(insets);
        const hasClip = Boolean(this.clip);

        if (wanted !== hasClip) {
            if (wanted) {
                const ClipClass = this._RoundedClipEffect;
                this.clip = ClipClass
                    ? new ClipClass(this._St)
                    : null;
                this.clipTarget = clipTarget;
                this.clipTarget?.add_effect?.(this.clip);
            } else {
                this._removeClipEffect();
                this.clip = null;
                this.clipTarget = null;
            }
        } else if (wanted) {
            // Re-pin against the effect's get_actor(): clipTarget already names the new one.
            if (clipTarget !== (this.clip?.get_actor() ?? null)) {
                this._removeClipEffect();
                this.clipTarget = clipTarget;
                this.clipTarget?.add_effect?.(this.clip);
            }
        }
        // A re-pin restates the phase strategy too; the setter is a no-op while unchanged.
        if (this.clip)
            this.clip.setPhaseInTransform?.(this.clipPhaseInTransform);
        // A clip that appears is suppressed at once, not at the end of the pass: the overview must
        // never hold an enabled clip, even between these two calls.
        if (wanted !== hasClip)
            this.setOverviewMode(inOverview, this.clip ? insets : null);
    }

    _syncShadow(wantShadow, actor = null) {
        const winActor = this._getActor(actor);
        if (!winActor)
            return;

        const hasShadow = Boolean(this.shadow);
        if (wantShadow !== hasShadow) {
            if (wantShadow) {
                const ShadowClass = this._ShadowActor;
                this.shadow = ShadowClass
                    ? new ShadowClass(winActor, this._container, this._St, {journal: this._journal})
                    : null;
            } else {
                this.shadow?.destroy();
                this.shadow = null;
            }
        }
    }

    _syncResizeBand(want, inputs, insets, actor = null) {
        if (!want) {
            this.resizeBand?.destroy();
            this.resizeBand = null;
            return;
        }

        const winActor = this._getActor(actor);
        if (!winActor)
            return;

        if (!this.resizeBand) {
            const BandClass = this._ResizeBand;
            this.resizeBand = BandClass ? new BandClass(winActor, this._container) : null;
        }

        let bounds = null;
        try {
            bounds = resolveMonitorBounds(this._display, this._win);
        } catch {
            // A window that is being deallocated, or a monitor that just went away.
        }

        const constrainedEdges = normalizeConstrainedEdges({
            maximizedHorizontally: inputs?.maximizedHorizontally,
            maximizedVertically: inputs?.maximizedVertically,
        });

        this.resizeBand?.setGeometry({
            insets: insets ?? null,
            bounds,
            // Null bounds is unknown, not unclipped: full strips swallow the next monitor's clicks.
            boundsUnknown: bounds === null,
            scale: this._resolveScale(inputs),
            constrainedEdges,
        });
    }


    restack(actor = null) {
        const winActor = this._getActor(actor);
        if (!winActor)
            return;

        if (this.shadow && this._container)
            setActorBelowSibling(this.shadow, winActor, this._container);

        this.resizeBand?.restack();
    }

    resetBandCursor() {
        this.resizeBand?.resetCursor();
    }

    undecorate() {
        this._pass = null;
        // The witness goes with the ring: a ring from before the gap must not be held across it.
        this._witness = null;
        this._cutParity.reset();
        this.bodyPlan.reset();
        this.overview.drop();
        this._syncClip(false);
        this._syncShadow(false);
        this._syncResizeBand(false, null, null);
    }

    _removeClipEffect() {
        if (!this.clip)
            return;

        // A queued disable must not reach an effect this pass is detaching or losing with its actor.
        this.clip.cancelPendingDisable?.();

        // Detach from the effect's real actor, not clipTarget, which may already name the next one.
        const actor = this.clip.get_actor?.() ?? this.clipTarget;
        if (!actor)
            return;

        try {
            actor.remove_effect?.(this.clip);
        } catch {
            // The effect went away with its actor.
        }
    }

    /** Phased teardown; a close animation may keep the visuals, the manager keeps the signals. */
    destroy({keepVisualsForClose = false} = {}) {
        try {
            this.resizeBand?.destroy();
        } catch (error) {
            // The band unparents itself before the calls that can throw, so this catch is for the rest:
            // journal it, and let the clip and the shadow below still go.
            this._journal.failure(error, 'Failed to destroy a resize band');
        }
        this.resizeBand = null;

        try {
            this.overview.destroy();
        } catch (error) {
            // The mask write is already guarded inside; what is left is reading the window's shaped
            // texture, which Mutter may have released. A throw here would skip the clip and the shadow
            // below and leave both on a window the manager has already stopped tracking.
            this._journal.failure(error, 'Failed to tear down a window overview decoration');
        }

        // Keeping the visuals keeps the effect, so _removeClipEffect does not run and would leave
        // its queued disable behind: an idle firing after the actor is gone reaches a disposed one.
        if (keepVisualsForClose)
            this.clip?.cancelPendingDisable();

        if (!keepVisualsForClose) {
            try {
                this._removeClipEffect();
            } catch (error) {
                // Its own guard covers `remove_effect`; the actor read above it can still throw when
                // Mutter is tearing that actor down, and this must not take the shadow with it.
                this._journal.failure(error, 'Failed to detach the clip effect');
            }
            this.clip = null;
            this.clipTarget = null;

            try {
                this.shadow?.destroy();
            } catch (error) {
                this._journal.failure(error, 'Failed to destroy a shadow actor');
            }
            this.shadow = null;
        }
    }
}
