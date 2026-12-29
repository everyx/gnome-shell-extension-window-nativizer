/**
 * RoundedClipEffect upload-decision unit tests (jasmine-gjs).
 * Run: pnpm test
 */

import {clipShouldRun, clipGeometryChanges, clipParamChanges, effectiveCornerRadius, hasOffscreenArea, outlineVector, paintPlan, resolveClipSize} from '../src/effects/clipParams.js';

const insets = (left, top, right, bottom) => ({left, top, right, bottom});
const MONITOR_SCALE_4_3 = 4 / 3;

/** @returns {object} A cached params state built from raw setParams arguments */
function state({inset = insets(0, 0, 0, 0), radius = 8, outline = null,
    erase = false, clearStroke = false, scale = 1.0} = {}) {
    return {
        insets: inset,
        radius,
        outline: outlineVector(outline),
        erase,
        clearStroke,
        scale,
    };
}

/** @returns {object} A setParams call payload */
function params({inset = insets(0, 0, 0, 0), radius = 8, outline = null,
    erase = false, clearStroke = false, scale = 1.0} = {}) {
    return {insets: inset, radius, outline, erase, clearStroke, scale};
}

describe('clipParamChanges', () => {
    it('changes nothing for an identical call, so setParams does not repaint', () => {
        const changes = clipParamChanges(state(), params());
        expect(changes.changed).toBe(false);
        expect(changes.scale).toBeUndefined();
        expect(changes.radius).toBeUndefined();
        expect(changes.outline).toBeUndefined();
        expect(changes.erase).toBeUndefined();
        expect(changes.clearStroke).toBeUndefined();
        expect(changes.frame).toBeUndefined();
    });

    it('reports only the radius when the radius moves', () => {
        const changes = clipParamChanges(state({radius: 8}), params({radius: 12}));
        expect(changes.changed).toBe(true);
        expect(changes.radius).toBe(12);
        expect(changes.scale).toBeUndefined();
        expect(changes.outline).toBeUndefined();
        expect(changes.erase).toBeUndefined();
        expect(changes.clearStroke).toBeUndefined();
        expect(changes.frame).toBeUndefined();
    });

    it('invalidates the cached frame when the insets move', () => {
        const changes = clipParamChanges(state(), params({inset: insets(1, 2, 3, 4)}));
        expect(changes.changed).toBe(true);
        expect(changes.frame).toBe(true);
        expect(changes.radius).toBeUndefined();
        expect(changes.scale).toBeUndefined();
    });

    it('reports every decision from a null previous', () => {
        const changes = clipParamChanges(null, params({
            inset: insets(1, 2, 3, 4), radius: 14, outline: {color: [255, 0, 0], alpha: 0.5},
            erase: true, clearStroke: true, scale: 2,
        }));
        expect(changes.changed).toBe(true);
        expect(changes.scale).toBe(2);
        expect(changes.radius).toBe(14);
        expect(changes.outline).toEqual([1, 0, 0, 0.5]);
        expect(changes.erase).toBe(true);
        expect(changes.clearStroke).toBe(true);
        expect(changes.frame).toBe(true);
    });

    it('normalizes an outline against the cached vec4, not the raw object', () => {
        const cached = state({outline: {color: [255, 128, 0], alpha: 0.25}});
        expect(cached.outline).toEqual([1, 128 / 255, 0, 0.25]);
        expect(clipParamChanges(cached, params({outline: {color: [1, 128 / 255, 0], alpha: 0.25}})).outline)
            .toBeUndefined();
        expect(clipParamChanges(cached, params({outline: {color: [1, 0.5, 0], alpha: 0.25}})).outline)
            .toEqual([1, 0.5, 0, 0.25]);
    });

    it('leaves an invalid scale out of the decisions', () => {
        expect(clipParamChanges(state({scale: 1}), params({scale: 0})).changed).toBe(false);
        expect(clipParamChanges(state({scale: 1}), params({scale: Number.NaN})).changed).toBe(false);
    });

    it('reports the scale alone when the monitors the buffer reaches do not change', () => {
        // The target is allocated at the highest scale the buffer reaches, not at the frame's, so a
        // frame that moves onto another monitor with the same set in reach moves the body's scale
        // and leaves the FBO's allocation alone - which is why only the candidate set rebuilds it.
        const reached = [1, MONITOR_SCALE_4_3, 2];
        const changes = clipParamChanges(
            {...state({scale: 1}), candidates: reached},
            {...params({scale: MONITOR_SCALE_4_3}), candidates: reached});
        expect(changes.scale).toBe(MONITOR_SCALE_4_3);
        expect(changes.candidates).toBeUndefined();
    });
});

describe('resolveClipSize', () => {
    it('prefers the target read while it is usable', () => {
        expect(resolveClipSize({width: 825, height: 960}, {width: 825, height: 960}))
            .toEqual({width: 825, height: 960});
        expect(resolveClipSize({width: 800, height: 600}, {width: 825, height: 960}))
            .toEqual({width: 800, height: 600});
    });

    it('falls back to the window actor when the target read is not usable', () => {
        // The Wayland surface container at 0x0 while the window actor is healthy: the container's
        // surface child still paints at full size, so the window actor is the authority.
        expect(resolveClipSize({width: 0, height: 0}, {width: 825, height: 960}))
            .toEqual({width: 825, height: 960});
        expect(resolveClipSize({width: 0, height: 960}, {width: 825, height: 960}))
            .toEqual({width: 825, height: 960});
        expect(resolveClipSize({width: 825, height: -1}, {width: 825, height: 960}))
            .toEqual({width: 825, height: 960});
    });

    it('is degenerate only when neither the target nor the window actor has an extent', () => {
        expect(resolveClipSize({width: 0, height: 0}, {width: 0, height: 0})).toBeNull();
        expect(resolveClipSize(null, null)).toBeNull();
        expect(resolveClipSize({width: 0, height: 0}, undefined)).toBeNull();
    });

    it('holds one verdict across successive paints for a healthy window, whatever the target reads', () => {
        const windowActor = {width: 825, height: 960};
        // The container's allocation read flaps 0 -> real -> 0 across paints (a buffer swap while
        // opening, a lagging layout during a drag). The resolved size must not follow the unusable
        // reads, so the clip neither suspends nor re-enables per paint.
        for (const targetRead of [0, 825, 0, 0, 825]) {
            const size = resolveClipSize(
                {width: targetRead, height: targetRead ? 960 : 0}, windowActor);
            expect(size).withContext(`target read ${targetRead}`).toEqual({width: 825, height: 960});
        }
    });
});

describe('clipGeometryChanges', () => {
    const frame = (x, y, width, height) => ({x, y, width, height});

    it('reports nothing when the size and frame are unchanged', () => {
        const prev = {scale: 1, width: 800, height: 600, frame: frame(0, 0, 800, 600)};
        expect(clipGeometryChanges(prev, {scale: 1, width: 800, height: 600, frame: frame(0, 0, 800, 600)}))
            .toEqual({});
    });

    it('reports the frame alone when an inset invalidation changed its width', () => {
        const prev = {scale: 1, width: 800, height: 600, frame: frame(0, 0, -1, 600)};
        const changes = clipGeometryChanges(prev, {scale: 1, width: 800, height: 600, frame: frame(0, 0, 780, 600)});
        expect(changes.frame).toEqual([0, 0, 780, 600]);
        expect(changes.scale).toBeUndefined();
        expect(changes.size).toBeUndefined();
    });

    it('reports scale and size independently of the frame', () => {
        const prev = {scale: 1, width: 800, height: 600, frame: frame(0, 0, 800, 600)};
        const changes = clipGeometryChanges(prev, {scale: 2, width: 810, height: 600, frame: frame(0, 0, 800, 600)});
        expect(changes.scale).toBe(2);
        expect(changes.size).toEqual([810, 600]);
        expect(changes.frame).toBeUndefined();
    });
});

describe('paintPlan (what one paint acts on, decided as values)', () => {
    const box = (width, height) => ({width, height});
    const PHASE = {x: 0, y: 0};
    const pane = {left: 8, top: 8, right: 8, bottom: 8};
    const reads = (over = {}) => ({
        targetSize: box(400, 300), windowActorSize: box(400, 300),
        fbo: box(403, 303), scale: 1, candidates: [1], insets: pane, phase: PHASE,
        settled: null, ...over,
    });

    it('suspends when neither the target nor the window actor can be measured', () => {
        expect(paintPlan(reads({targetSize: null, windowActorSize: null})))
            .toEqual({suspend: 'no-size'});
        // A zero-extent target is unmeasured, not an empty window.
        expect(paintPlan(reads({targetSize: box(0, 300), windowActorSize: null})))
            .toEqual({suspend: 'no-size'});
    });

    it('stands the window actor in for a target that reads 0, as Clutter paints it', () => {
        const plan = paintPlan(reads({targetSize: box(0, 0)}));
        expect(plan.suspend).toBeNull();
        expect(plan.size).toEqual({width: 400, height: 300});
    });

    it('suspends rather than erasing the window when there is no phase to cut with', () => {
        // Insets larger than the body clamp to it rather than degenerating the frame, so a missing
        // phase is the only way to reach this gate in practice.
        expect(paintPlan(reads({phase: null}))).toEqual({suspend: 'no-frame'});
        expect(paintPlan(reads({insets: {left: 300, top: 300, right: 300, bottom: 300}}))
            .frame.width).toBeGreaterThan(0);
    });

    it('folds the phase into the frame, so a half-pixel lands on the physical grid', () => {
        // The one property that ties the plan to the shader: 8px of inset at 1.25 plus the 0.3
        // logical px Mutter snapped to is 8.3, and that is what uFrame must carry.
        const wide = {targetSize: box(500, 400), windowActorSize: box(500, 400),
            fbo: box(504, 404), scale: 1.25, candidates: [1.25]};
        expect(paintPlan(reads({...wide, phase: {x: 0.3, y: 0}})).frame)
            .toEqual({x: 8.3, y: 8, width: 484, height: 384});
        expect(paintPlan(reads({...wide, phase: {x: 0, y: 0}})).frame)
            .toEqual({x: 8, y: 8, width: 484, height: 384});
    });

    it('hands back the size, the frame and the box when everything is readable', () => {
        const plan = paintPlan(reads());
        expect(plan.suspend).toBeNull();
        expect(plan.size).toEqual({width: 400, height: 300});
        expect(plan.frame).toEqual(jasmine.objectContaining({x: 8, y: 8, width: 384, height: 284}));
        expect(plan.box.extent).toEqual({width: 403, height: 303});
    });

    it('lays the shader box out from the paint volume while the frame keeps the actor size', () => {
        const plan = paintPlan(reads({
            targetSize: box(1119, 653), windowActorSize: box(1119, 653), paintBox: {x: 0, y: 0, width: 1119, height: 653.2500610351562},
            fbo: box(1497, 876), scale: 1.3333333730697632,
            candidates: [1.3333333730697632],
            insets: {left: 2.25, top: 2.25, right: 2.25, bottom: 2.25},
            phase: {x: 0, y: 0},
        }));
        expect(plan.size).toEqual(box(1119, 653));
        expect(plan.frame.x).toBeCloseTo(2.25, 4);
        expect(plan.frame.y).toBeCloseTo(2.25, 4);
        expect(plan.frame.width).toBeCloseTo(1114.5, 4);
        expect(plan.frame.height).toBeCloseTo(648, 4);
        expect(plan.box.extent.height).toBeCloseTo(657, 4);
        expect(plan.box.offsetY).toBeCloseTo(1.5, 4);
    });

    it('passes a non-zero paint-volume origin through to the shader box', () => {
        // xtty at 4/3: the 1278x812 container's paint volume is rooted at (-23,-23.007), so
        // the FBO origin sits 25.5/24 logical from the actor, not 2.25/1.5. The frame stays
        // on the actor allocation.
        const plan = paintPlan(reads({
            targetSize: box(1278, 812), windowActorSize: box(1278, 812), paintBox: {x: -23, y: -23.007081985473633, width: 1324, height: 858.2642211914062},
            fbo: box(1770, 1148), scale: 1.3333333730697632,
            candidates: [1.3333333730697632],
            insets: {left: 25, top: 25, right: 25, bottom: 25},
            phase: {x: 0, y: 0},
        }));
        expect(plan.frame.height).toBeCloseTo(761.25, 4);
        expect(plan.box.offsetX).toBeCloseTo(25.5, 4);
        expect(plan.box.offsetY).toBeCloseTo(24, 4);
    });

    it('still plans a paint for a box no scale explains', () => {
        // An FBO allocated for another size is not a reason to blank the frame. With the scale that
        // explained it known, the mask is laid out in the drawn quad; without one, the derivation.
        const plan = paintPlan(reads({fbo: box(460, 303), fboScale: 1}));
        expect(plan.suspend).toBeNull();
        expect(plan.box.extent).toEqual({width: 460, height: 303});
        expect(paintPlan(reads({fbo: box(460, 303)})).box.extent).toEqual({width: 403, height: 303});
    });
});

describe('effectiveCornerRadius (the radius the body can hold)', () => {
    it('passes a radius the frame can hold through unchanged', () => {
        expect(effectiveCornerRadius(15, {width: 400, height: 300})).toBe(15);
    });

    it('clamps to half the smaller side, which is what sdRoundedBox needs', () => {
        expect(effectiveCornerRadius(15, {width: 20, height: 300})).toBe(10);
        expect(effectiveCornerRadius(15, {width: 300, height: 20})).toBe(10);
        // A body exactly twice the radius holds it whole.
        expect(effectiveCornerRadius(15, {width: 30, height: 30})).toBe(15);
    });

    it('answers zero for a radius that is not a usable number', () => {
        expect(effectiveCornerRadius(undefined, {width: 400, height: 300})).toBe(0);
        expect(effectiveCornerRadius(NaN, {width: 400, height: 300})).toBe(0);
        expect(effectiveCornerRadius(-5, {width: 400, height: 300})).toBe(0);
    });

    it('reaches the plan, so the uniform is narrowed where the frame is known', () => {
        // A body of 20 with 8px insets leaves a 4px frame: the pass's 15px radius cannot fit.
        const tiny = {targetSize: {width: 20, height: 300}, windowActorSize: {width: 20, height: 300},
            fbo: {width: 23, height: 303}, scale: 1,
            candidates: [1], insets: {left: 8, top: 8, right: 8, bottom: 8}, phase: {x: 0, y: 0},
            settled: null, radius: 15};
        expect(paintPlan(tiny).radius).toBe(2);
    });
});

describe('hasOffscreenArea (no area, no offscreen pass)', () => {
    const size = (width, height) => ({width, height});

    it('refuses a zero on either axis, which is what the assertion is about', () => {
        expect(hasOffscreenArea(size(0, 300))).toBe(false);
        expect(hasOffscreenArea(size(400, 0))).toBe(false);
        expect(hasOffscreenArea(size(0, 0))).toBe(false);
    });

    it('accepts any positive box, sub-pixel axes included', () => {
        // Upstream pads every non-zero-area box by 3px and only bails on an exactly zero area.
        expect(hasOffscreenArea(size(400, 300))).toBe(true);
        expect(hasOffscreenArea(size(0.4, 300))).toBe(true);
    });

    it('answers null for an unreadable actor, which is not "no area"', () => {
        expect(hasOffscreenArea(null)).toBeNull();
    });
});

describe('clipShouldRun (three clocks, one verdict)', () => {
    it('is on only when every clock agrees', () => {
        expect(clipShouldRun({wanted: true, hasArea: true, suspended: false})).toBe(true);
    });

    it('cannot be turned on by one clock against another', () => {
        // A pass that wants the clip must not override a zero area, and a re-allocation must not
        // override the paint's own suspension - both were reachable before this was one function.
        expect(clipShouldRun({wanted: true, hasArea: false, suspended: false})).toBe(false);
        expect(clipShouldRun({wanted: true, hasArea: true, suspended: true})).toBe(false);
        expect(clipShouldRun({wanted: false, hasArea: true, suspended: false})).toBe(false);
    });

    it('defaults to on when nothing has spoken', () => {
        expect(clipShouldRun()).toBe(true);
    });
});
