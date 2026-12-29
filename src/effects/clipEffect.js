import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Cogl from 'gi://Cogl';
import {ShaderEffect} from '../platform/shaderEffect.js';
import {rebuildTarget} from '../lib/targetRebuild.js';

import {ZERO_INSETS} from '../lib/frame.js';
import {resolveClipPhase} from '../lib/clipTarget.js';
import {ZERO_PHASE} from '../lib/snap.js';
import {getWindowActor} from '../platform/window.js';
import {findMetaWindowCached} from '../platform/windowActor.js';

import {clipShouldRun, clipGeometryChanges, clipParamChanges, paintPlan} from './clipParams.js';
import {readActorSize, readPaintVolumeBox, readWindowSize, resolvePaintBody} from './bodyPlan.js';
import {applyPassToClip} from './decorationPass.js';
import {PendingSource} from './pendingSource.js';
import {offscreenUniformsStale} from '../lib/offscreenBox.js';
import {ROUNDED_MASK_GLSL} from './roundedMaskShader.js';

const DECLARATIONS = `
uniform vec2 uQuadSize;   // Offscreen FBO extent in logical px: what cogl_tex_coord0_in spans
uniform vec2 uFboOffset;  // Actor origin inside that extent, in logical px
uniform vec4 uFrame;      // Body rect in actor coords: x, y, w, h (px)
uniform float uRadius;    // Corner radius in px
uniform vec4 uOutline;    // Inner outline r,g,b in [0,1], a in [0,1]; a=0 disables
uniform float uErase;       // 1 erases outer bounding rect and ring, 0 keeps ring
uniform float uClearStroke; // 1 pushes sampling coords inward to erase client CSD stroke, 0 samples 1:1
uniform float uScale;       // Device px per shader unit, not FBO px
${ROUNDED_MASK_GLSL}
`;

const CODE = `
    vec2 quadSize = uQuadSize;
    vec2 p = cogl_tex_coord0_in.xy * quadSize;

    vec2 frameCenter = uFrame.xy + uFrame.zw * 0.5 + uFboOffset;
    vec2 frameHalf = uFrame.zw * 0.5;
    vec2 fromCenter = p - frameCenter;

    float effR = min(uRadius, min(frameHalf.x, frameHalf.y));
    float d = sdRoundedBox(fromCenter, frameHalf, effR);
    vec2 q = roundedBoxCornerVector(fromCenter, frameHalf, effR);
    bool isCorner = roundedBoxIsCorner(fromCenter, frameHalf, effR);

    vec2 sampleP = p;
    if (uClearStroke > 0.5) {
        float maxInset = max(0.0, min(frameHalf.x, frameHalf.y) - 0.5);
        float inset = min(1.0 + 0.5 / uScale, maxInset);
        vec2 v = max(q, 0.0);
        float vLen = length(v);
        if (vLen > 0.0001) {
            vec2 normal = (v / vLen) * sign(fromCenter);
            sampleP = p - normal * max(0.0, d + inset);
        }
    }
    vec4 tex = texture2D(cogl_sampler0, sampleP / quadSize);
    cogl_color_out = cogl_color_in * tex;

    float inSquare = roundedBoxInSquare(fromCenter, frameHalf);

    if (uOutline.a > 0.0) {
        // A 1px outline at device resolution, centred half a device px inside the body:
        float m = clamp((d + 0.5) * uScale + 1.0, 0.0, 1.0) * inSquare * uOutline.a * cogl_color_in.a * tex.a;
        cogl_color_out.rgb = uOutline.rgb * m + cogl_color_out.rgb * (1.0 - m);
        cogl_color_out.a = m + cogl_color_out.a * (1.0 - m);
    }

    float corner = 1.0 - roundedBoxCoverage(d, uScale);
    float keep = min(corner + 1.0 - inSquare, 1.0);
    float straight = mix(1.0, inSquare, uErase);
    float edgeFactor = isCorner ? mix(keep, corner, uErase) : straight;
    cogl_color_out *= edgeFactor;
`;

const ROUNDED_CLIP_G_TYPE = 'WindowNativizerRoundedClipEffect';

export const RoundedClipEffect = GObject.registerClass({
    GTypeName: ROUNDED_CLIP_G_TYPE,
}, class RoundedClipEffect extends ShaderEffect {
    static getShaderSource() {
        return {
            hook: Cogl.SnippetHook.FRAGMENT,
            declarations: DECLARATIONS,
            code: CODE,
            replace: false,
        };
    }

    _init(St = null) {
        super._init();

        this._St = St;
        this._insets = ZERO_INSETS;
        // The three inputs `_applyEnabled()` merges, and the only writer of `enabled`: the paint's own
        // latch, the allocation clock's verdict, and whether anything wants the clip.
        this._suspended = false;
        this._hasArea = true;
        this._wanted = true;
        this._disable = null;
        this._phaseInTransform = true;
        this._radius = undefined;
        this._paintedRadius = null;
        this._outlineVec = [0, 0, 0, 0];
        this._erase = undefined;
        this._clearStroke = undefined;

        this._paint = {
            scale: -1,
            width: 0,
            height: 0,
            frame: {x: -1, y: -1, width: -1, height: -1},
        };
        this._scale = 1.0;
        this._scaleCandidates = null;
        this._fboScale = null;
        this._lastPhase = ZERO_PHASE;
        this._bodyPlan = null;
        this._lastCut = {windowSize: null, body: null};

        this._quadVec = [0, 0];
        this._offsetVec = [0, 0];
        this._frameVec = [0, 0, 0, 0];
        this._diagTargetSize = null;
        this._diagPaintSize = null;
        this._diagBoxExtent = null;
        this._diagBoxOffset = null;
        this._diagFboScale = null;
        this._scaleVec = [1.0];
        this._radiusVec = [0];
        this._eraseVec = [0];
        this._clearStrokeVec = [0];
    }

    setParams({insets, radius, outline, erase = false, clearStroke = false, scale = 1.0, scaleCandidates = null}) {
        const changes = clipParamChanges({
            insets: this._insets,
            radius: this._radius,
            outline: this._outlineVec,
            erase: this._erase,
            clearStroke: this._clearStroke,
            scale: this._scale,
            candidates: this._scaleCandidates,
        }, {insets, radius, outline, erase, clearStroke, scale, candidates: scaleCandidates});
        if (!changes.changed)
            return;

        this._insets = {left: insets.left, top: insets.top, right: insets.right, bottom: insets.bottom};
        this._radius = radius;
        this._erase = Boolean(erase);
        this._clearStroke = Boolean(clearStroke);
        if (changes.scale !== undefined)
            this._scale = changes.scale;
        if (changes.candidates !== undefined) {
            this._scaleCandidates = changes.candidates;
            this._fboScale = null;
            rebuildTarget(this);
        }

        if (changes.radius !== undefined)
            this._radius = changes.radius;

        if (changes.outline !== undefined) {
            this._outlineVec = changes.outline;
            this.set_uniform_float('uOutline', 4, this._outlineVec);
        }

        if (changes.erase !== undefined) {
            this._eraseVec[0] = changes.erase ? 1 : 0;
            this.set_uniform_float('uErase', 1, this._eraseVec);
        }

        if (changes.clearStroke !== undefined) {
            this._clearStrokeVec[0] = changes.clearStroke ? 1 : 0;
            this.set_uniform_float('uClearStroke', 1, this._clearStrokeVec);
        }

        // Insets moved the body: the -1 width sentinel forces the next paint to re-derive uFrame.
        if (changes.frame)
            this._paint.frame.width = -1;

        this.queue_repaint();
    }

    setPhaseInTransform(phaseInTransform) {
        const next = Boolean(phaseInTransform);
        if (this._phaseInTransform === next)
            return;
        this._phaseInTransform = next;
        this._paint.frame.width = -1;
        this.queue_repaint();
    }

    setBodyPlan(plan) {
        const next = plan ?? null;
        if (this._bodyPlan === next)
            return;
        this._bodyPlan = next;
        this.queue_repaint();
    }

    get lastCutBody() {
        const {windowSize, body} = this._lastCut;
        if (!windowSize || !body)
            return null;
        return {windowSize: {...windowSize}, body: {...body}};
    }

    get diagnosticsView() {
        return {
            phaseInTransform: this._phaseInTransform,
            frame: [...this._frameVec],
            scale: this._scale,
            suspended: this._suspended,
            targetSize: this._diagTargetSize,
            paintSize: this._diagPaintSize,
            boxExtent: this._diagBoxExtent
                ? {width: this._diagBoxExtent[0], height: this._diagBoxExtent[1]}
                : null,
            boxOffset: this._diagBoxOffset
                ? {x: this._diagBoxOffset[0], y: this._diagBoxOffset[1]}
                : null,
            fboScale: this._diagFboScale,
        };
    }

    applyPass(pass) {
        applyPassToClip(this, pass);
    }

    vfunc_paint_target(node, paintContext) {
        const actor = this.get_actor();
        const win = findMetaWindowCached(actor);
        const phaseWin = this._phaseInTransform ? null : win;
        const resolvedPhase = resolveClipPhase({phaseInTransform: this._phaseInTransform}, phaseWin, this._St);

        const scale = this._scale ?? 1.0;
        const fbo = this._readTargetSize();
        const windowSize = readWindowSize(win);
        const targetSize = readActorSize(actor);
        const paintBox = readPaintVolumeBox(actor);
        this._diagTargetSize = targetSize;
        this._diagPaintSize = paintBox;
        const reads = {targetSize, windowActorSize: readActorSize(getWindowActor(win)), windowSize};
        const settled = this._bodyPlan ? this._bodyPlan.resolve(reads) : resolvePaintBody(reads);
        const plan = paintPlan({
            targetSize,
            windowActorSize: reads.windowActorSize,
            paintBox,
            fbo,
            scale,
            candidates: this._scaleCandidates,
            insets: this._insets,
            phase: resolvedPhase ?? this._lastPhase,
            settled,
            fboScale: this._fboScale,
            radius: this._radius,
        });
        if (plan.suspend) {
            this._suspend();
            return;
        }
        if (resolvedPhase)
            this._lastPhase = resolvedPhase;
        this.resume();

        const {size, frame, box} = plan;
        this._diagBoxExtent = [box.extent.width, box.extent.height];
        this._diagBoxOffset = [box.offsetX, box.offsetY];
        this._diagFboScale = box.fboScale;
        // The frame is only known here, so this is where the radius becomes the one the body holds.
        if (plan.radius !== this._paintedRadius) {
            this._radiusVec[0] = plan.radius;
            this.set_uniform_float('uRadius', 1, this._radiusVec);
            this._paintedRadius = plan.radius;
        }
        this._lastCut.windowSize = windowSize;
        this._lastCut.body = plan.body ?? null;
        this._fboScale = box.fboScale;
        const changes = clipGeometryChanges(this._paint, {scale, width: size.width, height: size.height, frame});

        if (changes.scale !== undefined) {
            this._scaleVec[0] = changes.scale;
            this.set_uniform_float('uScale', 1, this._scaleVec);
            this._paint.scale = changes.scale;
        }

        const extent = box.extent;
        if (changes.size !== undefined || changes.scale !== undefined ||
            offscreenUniformsStale(this._quadVec, this._offsetVec, box)) {
            this._quadVec[0] = extent.width;
            this._quadVec[1] = extent.height;
            this.set_uniform_float('uQuadSize', 2, this._quadVec);
            this._offsetVec[0] = box.offsetX;
            this._offsetVec[1] = box.offsetY;
            this.set_uniform_float('uFboOffset', 2, this._offsetVec);
        }

        if (changes.size !== undefined) {
            this._paint.width = changes.size[0];
            this._paint.height = changes.size[1];
        }

        if (changes.frame !== undefined) {
            this._frameVec[0] = changes.frame[0];
            this._frameVec[1] = changes.frame[1];
            this._frameVec[2] = changes.frame[2];
            this._frameVec[3] = changes.frame[3];
            this.set_uniform_float('uFrame', 4, this._frameVec);
            this._paint.frame.x = changes.frame[0];
            this._paint.frame.y = changes.frame[1];
            this._paint.frame.width = changes.frame[2];
            this._paint.frame.height = changes.frame[3];
        }

        super.vfunc_paint_target(node, paintContext);
    }

    _readTargetSize() {
        const read = this.get_target_size?.();
        if (!read?.[0])
            return null;
        const width = read[1];
        const height = read[2];
        if (!(width > 0) || !(height > 0))
            return null;
        return {width, height};
    }

    resume() {
        this._disable?.cancel();
        this._suspended = false;
        this._applyEnabled();
    }

    _suspend() {
        if (this._suspended)
            return;
        this._suspended = true;
        // Disabling during the actor's own paint trips a Clutter check, so it lands on an idle.
        this._disable ??= new PendingSource(
            callback => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, callback),
            id => GLib.Source.remove(id));
        this._disable.queue(() => {
            this._applyEnabled();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** The allocation clock's verdict; `null` is an unreadable actor, not "no area". */
    setPaintedArea(hasArea) {
        if (hasArea === null || hasArea === undefined || this._hasArea === hasArea)
            return;
        this._hasArea = hasArea;
        this._applyEnabled();
    }

    /** Whether anything wants the clip: the overview turns it out, a pass turns it back in. */
    setWanted(wanted) {
        const next = Boolean(wanted);
        if (this._wanted === next)
            return;
        this._wanted = next;
        this._applyEnabled();
    }

    /** The single writer of `enabled`, so no clock can override another's reason. */
    _applyEnabled() {
        const wanted = clipShouldRun({
            wanted: this._wanted, hasArea: this._hasArea, suspended: this._suspended,
        });
        if (this.enabled !== wanted)
            this.set_enabled(wanted);
    }

    cancelPendingDisable() {
        this._disable?.cancel();
        // The latch goes with the idle, so a kept decoration cannot report the pair disagreeing.
        this._suspended = false;
        this._applyEnabled();
    }
});
