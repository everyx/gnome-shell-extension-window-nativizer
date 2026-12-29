import {resolveClipTarget} from './clipTarget.js';
import {MIN_DECORABLE_SIZE} from './detector.js';
import {BodyPlan, cutsParted, cutParityWarning, readActorSize, windowSizeFrom} from '../effects/bodyPlan.js';
import {hasOffscreenArea} from '../effects/clipParams.js';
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

        this.overview = new OverviewDecoration(win, {
            OverviewMask: options.OverviewMask ?? null,
            OverviewShadow: options.OverviewShadow ?? null,
            journal: this._journal,
            onModeChange: mode => this._syncOverviewClip(mode),
        });

        this.clip = null;
        this.clipTarget = null;
        this.clipPhaseInTransform = true;
        this._scale = null;
        this.bodyPlan = new BodyPlan();
        this._initialFrameSize = null;
        this._cutParity = new Diagnostic(this._journal, 1);
        this._witness = null;
        this._pass = null;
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

    repaintCuts() {
        // Not from the paint: a zero-area actor makes Clutter lay out a 0x0 target, and `pre_paint`
        // asserts before the effect runs. The box is the effect's own actor's; unreadable is unknown.
        const actor = safeRead(() => this.clip?.get_actor?.() ?? null, null);
        this.clip?.setPaintedArea(hasOffscreenArea(readActorSize(actor)));
        this.clip?.queue_repaint();
        this.shadow?.queue_redraw();
    }

    /** The size the window was first decided at, or null while the latch is open. */
    get initialFrameSize() {
        return this._initialFrameSize;
    }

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
            clipTargetSize: effect?.targetSize ?? null,
            clipPaintSize: effect?.paintSize ?? null,
            clipBoxExtent: effect?.boxExtent ?? null,
            clipBoxOffset: effect?.boxOffset ?? null,
            clipFboScale: effect?.fboScale ?? null,
            containerBox: safeRead(() => target
                ? {x: target.x, y: target.y, width: target.width, height: target.height}
                : null, null),
            shadowWidth: shadow?.width ?? null,
            shadowHeight: shadow?.height ?? null,
            shadowCast: shadow?.cast ?? null,
            shadowBodyRect: shadow?.bodyRect ?? null,
            shadowRightBand: shadow?.rightBand ?? null,
            shadowRadius: shadow?.radius ?? null,
            shadowMaskScale: shadow?.maskScale ?? null,
            shadowPhaseOffset: shadow?.phaseOffset ?? null,
        };
    }

    _getActor(actor = null) {
        if (actor)
            return actor;
        return getWindowActor(this._win);
    }

    apply(request) {
        const winActor = this._getActor(request.actor ?? null);
        if (!winActor)
            return;

        const read = this._readPass(request, winActor);
        this._drawPass(read, winActor);
        this._settlePass(read, winActor);
    }

    _readPass({
        actions, inputs, target = null, surfaceContainer = undefined,
        inOverview = false, forceOverviewCorners = false,
    }, winActor) {
        this._forceOverviewCorners = Boolean(forceOverviewCorners);

        const resolvedTarget = target ??
            resolveClipTarget(this._win, winActor, this._St, surfaceContainer);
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
        const readableScale = this._resolveScale(inputs);

        const windowSize = windowSizeFrom(inputs?.frameRect, inputs?.bufferRect);
        const bodySnapshot = this.bodyPlan.snapshot();

        const buffer = inputs?.bufferRect ?? null;
        const witness = this._witness;
        let ringNow = rawInsets;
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
            actions, inputs, inOverview, ring, ringNow, buffer, windowSize, bodySnapshot,
            scale, readableScale, scaleCandidates: inputs?.monitorScaleCandidates ?? null,
            clipTarget, phaseInTransform: this.clipPhaseInTransform,
        };
    }

    _drawPass(read, winActor) {
        const {actions, ring, inOverview} = read;

        this._syncClip(actions.drawClip || actions.ring.clear, read.clipTarget, ring.insets, inOverview);
        // A pass replaced the plan the suspension was judged against, and a disabled effect never
        // paints, so this is the one thing that can give it another frame. The overview's does not.
        this.clip?.resume?.();

        const deferToClientShadow = actions.ring.clear && !this.clip;
        this._syncShadow(actions.drawRing || (!deferToClientShadow && actions.drawShadow), winActor);

        this._syncResizeBand(actions.drawResize, read.inputs, ring.insets, winActor);

        this._scale = read.readableScale;
        const drawnClip = Boolean(this.clip && actions.drawClip && actions.style.radius > 0);
        const pass = decorationPass({
            style: actions.style,
            ring,
            drawClip: drawnClip,
            scale: read.scale,
            readableScale: read.readableScale,
            scaleCandidates: read.scaleCandidates,
            bodyPlan: read.bodySnapshot,
            clipTarget: read.clipTarget,
            phaseInTransform: read.phaseInTransform,
            inOverview: this.overview.inOverview,
        });
        this._pass = pass;
        this.clip?.applyPass(pass);
        this.shadow?.applyPass(pass);
        this.setOverviewMode(inOverview);
    }

    _settlePass(read, winActor) {
        const settled = this.bodyPlan.advance({
            targetSize: readActorSize(read.clipTarget),
            windowActorSize: readActorSize(winActor),
            windowSize: read.windowSize,
        });
        if (settled.unsettled)
            this._requestPass?.();
        this._reportCutParity();
        this._witness = {buffer: read.buffer, ring: read.ringNow};
    }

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

    _resolveScale(inputs) {
        const scale = inputs?.monitorScale;
        if (typeof scale === 'number' && scale > 0 && Number.isFinite(scale))
            return scale;
        return this._scale ?? null;
    }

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

    _pushPass() {
        if (!this.clip || !this._pass)
            return;
        this.clip.applyPass?.(decorationPass({...this._pass, inOverview: this.overview.inOverview}));
    }

    _syncOverviewClip(mode) {
        if (!this.clip)
            return;
        // One reason only: wanting the clip is not standing to lift the paint's suspension.
        const wanted = this.overview.inOverview ? mode === 'clip' : true;
        this.clip.setWanted?.(wanted);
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
            if (clipTarget !== (this.clip?.get_actor() ?? null)) {
                this._removeClipEffect();
                this.clipTarget = clipTarget;
                this.clipTarget?.add_effect?.(this.clip);
            }
        }
        // Seed the area from whatever actor the effect is on now: "nothing read yet" must not read as on.
        if (this.clip)
            this.repaintCuts();
        if (this.clip)
            this.clip.setPhaseInTransform?.(this.clipPhaseInTransform);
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

        this.clip.cancelPendingDisable?.();

        const actor = this.clip.get_actor?.() ?? this.clipTarget;
        if (!actor)
            return;

        try {
            actor.remove_effect?.(this.clip);
        } catch {
            // The effect went away with its actor.
        }
    }

    destroy({keepVisualsForClose = false} = {}) {
        try {
            this.resizeBand?.destroy();
        } catch (error) {
            this._journal.failure(error, 'Failed to destroy a resize band');
        }
        this.resizeBand = null;

        try {
            this.overview.destroy();
        } catch (error) {
            this._journal.failure(error, 'Failed to tear down a window overview decoration');
        }

        if (keepVisualsForClose)
            this.clip?.cancelPendingDisable();

        if (!keepVisualsForClose) {
            try {
                this._removeClipEffect();
            } catch (error) {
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
