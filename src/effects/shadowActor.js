import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {ZERO_INSETS} from '../lib/frame.js';
import {pipelineOpacityFor} from '../lib/style.js';
import {clipTargetReadChanged, settleUndecidedState, shadowBodyWarning, shadowLayout, shadowLayoutPosition, shadowPhaseOffset, shadowTranslation, SHADOW_PAD} from './shadowGeometry.js';
import {readBodySizes, readActorSize, resolvePaintBody} from './bodyPlan.js';
import {Diagnostic} from '../lib/diagnosticInvariants.js';
import {journal} from '../platform/journal.js';
import {Subscriptions} from '../lib/subscriptions.js';
import {applyPassToShadow} from './decorationPass.js';
import {setPipelineFrame, setPipelineOpacity, shadowPipelineFor, styleKey} from './shadowTexture.js';
import {sliceBoxesInto} from '../lib/snap.js';
import {coglContextForBake} from '../platform/coglContext.js';
import {findMetaWindowCached} from '../platform/windowActor.js';
import {ShadowFadeStateMachine} from './shadowFade.js';

const SYNCED_PROPERTIES = [
    'opacity', 'visible', 'pivot-point', 'scale-x', 'scale-y',
];

const SHADOW_ACTOR_G_TYPE = 'WindowNativizerShadowActor';

export const ShadowActor = GObject.registerClass({
    GTypeName: SHADOW_ACTOR_G_TYPE,
}, class ShadowActor extends Clutter.Actor {
    _init(windowActor, container, St = null, options = {}) {
        super._init({name: 'WindowNativizerShadowActor', reactive: false, opacity: 255});

        this._windowActor = windowActor;
        this._container = container;
        this._St = St;
        this._subscriptions = new Subscriptions();
        this._clipTarget = null;
        this._clipTargetSize = null;
        this._bodyPlan = null;
        this._bodyDiagnostic = new Diagnostic(options.journal ?? journal, 1);
        this._insets = null;
        this._scale = 1.0;
        this._maskScale = 1.0;
        this._phaseInTransform = false;
        this._lastOffset = {x: 0, y: 0};
        this._fade = new ShadowFadeStateMachine({
            now: () => GLib.get_monotonic_time() / 1000,
        });
        this._derived = new WeakMap();
        this._lastCut = {windowSize: null, body: null};

        // Bind pins window - PAD; x/y on an unallocated actor warns, so translate instead.
        for (const [coordinate, offset] of [
            [Clutter.BindCoordinate.X, -SHADOW_PAD],
            [Clutter.BindCoordinate.Y, -SHADOW_PAD],
            [Clutter.BindCoordinate.WIDTH, SHADOW_PAD * 2],
            [Clutter.BindCoordinate.HEIGHT, SHADOW_PAD * 2],
        ])
            this.add_constraint(new Clutter.BindConstraint({source: windowActor, coordinate, offset}));

        this._bindings = SYNCED_PROPERTIES.map(property => windowActor.bind_property(
            property, this, property, GObject.BindingFlags.SYNC_CREATE));

        for (const prop of ['x', 'y', 'translation-x', 'translation-y', 'scale-x', 'scale-y',
            'pivot-point', 'allocation'])
            this._subscriptions.connect(windowActor, `notify::${prop}`, () => this._syncGeometry());
        this._syncGeometry();

        this._subscriptions.connect(windowActor, 'destroy', () => this.destroy());

        container.insert_child_below(this, windowActor);
    }

    _syncGeometry() {
        if (!this._windowActor)
            return;
        const offset = shadowPhaseOffset(findMetaWindowCached(this._windowActor), this._St);
        // Null is an unreadable monitor, not zero: keep the last phase instead of hopping to 0.
        if (offset)
            this._lastOffset = offset;
        const position = shadowLayoutPosition(this._windowActor);
        const baseX = (this._windowActor.x ?? 0) - SHADOW_PAD;
        const baseY = (this._windowActor.y ?? 0) - SHADOW_PAD;
        const {x, y} = shadowTranslation(this._windowActor, this._lastOffset);
        const nextX = x + position.x - baseX;
        const nextY = y + position.y - baseY;
        if (this.translation_x !== nextX)
            this.translation_x = nextX;
        if (this.translation_y !== nextY)
            this.translation_y = nextY;
    }

    setPhaseInTransform(phaseInTransform) {
        const next = Boolean(phaseInTransform);
        if (this._phaseInTransform === next)
            return;
        this._phaseInTransform = next;
        this._syncGeometry();
    }

    get isFading() {
        return this._fade.isFading;
    }

    get isSettled() {
        return this._fade.isSettled;
    }

    get progress() {
        return this._fade.progress;
    }

    get style() {
        return this._fade.style;
    }

    setClipTarget(clipTarget) {
        const next = clipTarget ?? null;
        const nextSize = readActorSize(next);
        if (!clipTargetReadChanged(this._clipTarget, next, this._clipTargetSize, nextSize))
            return;
        this._clipTarget = next;
        this._clipTargetSize = nextSize;
        this.queue_redraw();
    }

    setBodyPlan(plan) {
        this._bodyPlan = plan ?? null;
    }

    get lastCutBody() {
        const {windowSize, body} = this._lastCut;
        if (!windowSize || !body)
            return null;
        return {windowSize: {...windowSize}, body: {...body}};
    }

    get diagnosticsView() {
        const style = this._fade?.style ?? null;
        const derived = this._derived.get(style) ?? null;
        const cast = derived?.cast ?? null;
        const box = derived?.boxes?.[7] ?? null;
        return {
            width: this.width,
            height: this.height,
            cast: cast
                ? {x: cast.x, y: cast.y, width: cast.width, height: cast.height}
                : null,
            bodyRect: cast
                ? {
                    x: cast.x + SHADOW_PAD,
                    y: cast.y + SHADOW_PAD,
                    width: cast.width - SHADOW_PAD * 2,
                    height: cast.height - SHADOW_PAD * 2,
                }
                : null,
            rightBand: box
                ? {x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2}
                : null,
            radius: style?.radius ?? null,
            maskScale: this._maskScale,
            phaseOffset: {x: this._lastOffset.x, y: this._lastOffset.y},
        };
    }

    setScale(scale, maskScale = null) {
        if (typeof scale === 'number' && scale > 0 && Number.isFinite(scale) && this._scale !== scale) {
            this._scale = scale;
            this._syncGeometry();
            this.queue_relayout();
        }
        if (typeof maskScale === 'number' && maskScale > 0 && Number.isFinite(maskScale) &&
            this._maskScale !== maskScale) {
            this._maskScale = maskScale;
            this.queue_redraw();
        }
    }

    setShadowInsets(insets) {
        const next = insets
            ? {left: insets.left, top: insets.top, right: insets.right, bottom: insets.bottom}
            : null;
        const current = this._insets;
        if (current === next || (current && next &&
            current.left === next.left && current.top === next.top &&
            current.right === next.right && current.bottom === next.bottom))
            return;

        this._insets = next;
        this.queue_redraw();
    }

    setShadowStyle(style) {
        const {radius, shadows, animate = false} = style;
        const key = styleKey(radius, shadows);
        if (this._fade.style && this._fade.style.key === key)
            return;

        const nextStyle = {...style, key};
        this._fade.setStyle(nextStyle, {animate});
        this.queue_redraw();
    }

    applyPass(pass) {
        applyPassToShadow(this, pass);
    }

    vfunc_paint_node(node, paintContext) {
        const currentStyle = this._fade.style;
        if (this.width <= 0 || this.height <= 0 || !currentStyle) {
            this._nothingDrawn();
            return;
        }

        if (this._fade.advance())
            this.queue_redraw();

        const paintOpacity = this.get_paint_opacity() / 255;
        if (paintOpacity <= 0) {
            this._nothingDrawn();
            return;
        }

        const context = coglContextForBake(paintContext);
        if (!context) {
            this._nothingDrawn();
            return;
        }

        const derived = this._derivedFor(currentStyle);
        const pipeline = this._pipelineFor(context, derived);
        if (!pipeline) {
            this._nothingDrawn();
            return;
        }

        const fb = paintContext.get_framebuffer?.();
        const mv = fb?.get_modelview_matrix?.();
        const inverted = mv?.inverse?.();
        const inverse = inverted?.[0] ? inverted[1].to_float() : null;
        const outgoing = this._fade.outgoing;
        if (outgoing && this._fade.progress < 1) {
            const outgoingDerived = this._derivedFor(outgoing.style);
            const outgoingPipeline = this._pipelineFor(context, outgoingDerived);
            if (outgoingPipeline) {
                setPipelineOpacity(outgoingPipeline, pipelineOpacityFor(this._fade.outgoingWeight, paintOpacity));
                this._addRects(node, outgoingPipeline, outgoingDerived, inverse);
            }
        }

        setPipelineOpacity(pipeline, pipelineOpacityFor(this._fade.incomingWeight, paintOpacity));
        this._addRects(node, pipeline, derived, inverse);
    }

    _derivedFor(style) {
        let derived = this._derived.get(style);
        if (!derived) {
            derived = {
                radius: style.radius,
                shadows: style.shadows,
                slices: null,
                corner: null,
                cast: null,
                bodyRect: null,
                boxes: null,
                pipeline: null,
            };
            this._derived.set(style, derived);
        }
        return derived;
    }

    _addRects(node, pipeline, derived, inverse) {
        const scale = this._scale ?? 1.0;
        const boxes = this._relayout(derived, scale);
        setPipelineFrame(pipeline, inverse, derived.bodyRect, this._maskScale ?? 1.0);

        const pipelineNode = new Clutter.PipelineNode(pipeline);
        node.add_child(pipelineNode);

        for (let i = 0; i < derived.slices.length; i++) {
            const slice = derived.slices[i];
            const box = boxes[i];
            pipelineNode.add_texture_rectangle(box, slice.s1, slice.t1, slice.s2, slice.t2);
        }
    }

    _pipelineFor(context, derived) {
        if (!derived.pipeline)
            derived.pipeline = shadowPipelineFor(context, derived.radius, derived.shadows);
        return derived.pipeline;
    }

    _relayout(derived, scale) {
        const reads = readBodySizes(this._clipTarget, this._windowActor,
            findMetaWindowCached(this._windowActor));
        const settled = this._bodyPlan ? this._bodyPlan.resolve(reads) : resolvePaintBody(reads);
        const layout = shadowLayout(derived, {width: this.width, height: this.height},
            this._insets ?? ZERO_INSETS, scale, settled);
        this._lastCut.windowSize = reads.windowSize ?? null;
        this._lastCut.body = layout.body ?? null;
        // Called on every pass, decided or not: a decided pass re-arms the one-strike latch.
        this._reportBodyDisagreement(layout);

        const slicesChanged = layout.castChanged || !derived.slices;
        if (slicesChanged) {
            derived.slices = layout.slices;
            derived.corner = layout.corner;
            derived.cast = layout.cast;
            derived.bodyRect = [
                derived.cast.x + SHADOW_PAD,
                derived.cast.y + SHADOW_PAD,
                derived.cast.width - SHADOW_PAD * 2,
                derived.cast.height - SHADOW_PAD * 2,
            ];
            if (!derived.boxes || derived.boxes.length !== derived.slices.length)
                derived.boxes = derived.slices.map(() => new Clutter.ActorBox());
            sliceBoxesInto(derived.boxes, derived.cast, derived.corner);
        }

        return derived.boxes;
    }

    /** A paint that draws nothing has no cut to be misaligned, and it must still re-arm the latch. */
    _nothingDrawn() {
        this._bodyDiagnostic.check(null);
    }

    _reportBodyDisagreement(layout) {
        const state = settleUndecidedState(layout);
        if (!state) {
            this._bodyDiagnostic.check(null);
            return;
        }
        this._bodyDiagnostic.check(shadowBodyWarning(layout.authority,
            {width: this.width, height: this.height},
            readActorSize(this._windowActor), state));
    }

    destroy() {
        try {
            this._container?.remove_child(this);
        } catch {
            // remove_child failed because the container is already gone.
        }
        this._fade.reset();
        for (const binding of this._bindings)
            binding.unbind();
        this._bindings = [];
        this._subscriptions?.disconnectAll();
        this.clear_constraints();
        this._container = null;
        super.destroy();
    }
});
