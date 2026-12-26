import Cogl from 'gi://Cogl';

import {CODE, DECLARATIONS, SHADOW_LAYER_COUNT, SHADOW_UNIFORMS} from './shadowShader.generated.js';
import {SHADOW_PAD, shadowGeometry} from './shadowGeometry.js';
import {ROUNDED_MASK_GLSL} from './roundedMaskShader.js';
import {Diagnostic, shadowBakeFailureWarning} from '../lib/diagnosticInvariants.js';
import {journal} from '../platform/journal.js';

const NO_SHADOW = Object.freeze({blur: 0, spread: 0, alpha: 0});

const CLEAR_COLOR_BUFFER = 1; // Cogl BUFFER_BIT_COLOR (GIR omits enum)

const OPAQUE_WHITE = new Cogl.Color({red: 255, green: 255, blue: 255, alpha: 255});
const IDENTITY_MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const RUNTIME_VERTEX_DECLARATIONS = 'uniform mat4 uInvModelview; varying vec2 vShadowLocal;';
const RUNTIME_VERTEX_CODE = 'vShadowLocal = (uInvModelview * vec4(cogl_position_in.xy, 0.0, 1.0)).xy;';
const RUNTIME_FRAGMENT_DECLARATIONS = `
varying vec2 vShadowLocal;
uniform vec4 uBodyRect;
uniform float uBodyRadius;
uniform float uMaskScale;
uniform vec4 uColor;
${ROUNDED_MASK_GLSL}
`;
const RUNTIME_FRAGMENT_CODE = `
    vec3 layers = cogl_color_out.rgb;
    vec2 fromCenter = vShadowLocal - (uBodyRect.xy + uBodyRect.zw * 0.5);
    vec2 halfSize = uBodyRect.zw * 0.5;
    float effR = min(uBodyRadius, min(halfSize.x, halfSize.y));
    float mask = roundedBoxMask(fromCenter, halfSize, effR, uMaskScale);
    if (mask <= 0.0)
        discard;
    float a = 1.0 - ((1.0 - clamp(layers.r, 0.0, 1.0) * mask) *
        (1.0 - clamp(layers.g, 0.0, 1.0) * mask) *
        (1.0 - clamp(layers.b, 0.0, 1.0) * mask));
    float outAlpha = min(a, 1.0) * cogl_color_in.a;
    cogl_color_out = vec4(uColor.rgb * outAlpha, outAlpha);
`;

const pipelines = new Map(); // styleKey -> Cogl.Pipeline with baked texture
const pipelineStates = new WeakMap();
let runtimeSnippets = null;
let destroyed = false;
// One line per episode, re-armed by a good bake; session-level because the cache is shared.
const bakeDiagnostic = new Diagnostic(journal, 1);

export function destroy() {
    destroyed = true;
    pipelines.clear();
    runtimeSnippets = null;
}

export function reset() {
    destroyed = false;
    bakeDiagnostic.reset();
}

function snippetNew(hook, declarations, post) {
    return Cogl.Snippet.new
        ? Cogl.Snippet.new(hook, declarations, post)
        : new Cogl.Snippet(hook, declarations, post);
}

function styleColor(shadows) {
    return shadows.find(s => s.color)?.color ?? [0, 0, 0];
}

export function styleKey(radius, shadows) {
    // Include colour in the key, so a light and a dark bake cannot collide.
    const layers = shadows.map(s => `${s.blur},${s.spread},${s.alpha},${(s.color ?? [0, 0, 0]).join(',')}`);
    return `${radius}|${layers.join(';')}`;
}

/** @param context - a Cogl context, and it exists only inside paint. */
function shadowPipeline(context, radius, shadows) {
    if (destroyed)
        return null;

    const key = styleKey(radius, shadows);
    const cached = pipelines.get(key);
    if (cached)
        return cached;

    const pipeline = bake(context, radius, shadows);
    if (pipeline)
        pipelines.set(key, pipeline);
    return pipeline;
}

function sameValues(left, right) {
    if (!left || !right || left.length !== right.length)
        return false;
    for (let i = 0; i < left.length; i++) {
        if (left[i] !== right[i])
            return false;
    }
    return true;
}

export function shadowPipelineFor(context, radius, shadows) {
    const source = shadowPipeline(context, radius, shadows);
    if (!source)
        return null;

    const pipeline = Cogl.Pipeline.new(context);
    pipeline.set_layer_texture(0, source.get_layer_texture(0));
    runtimeSnippets ??= {
        vertex: snippetNew(Cogl.SnippetHook.VERTEX,
            RUNTIME_VERTEX_DECLARATIONS, RUNTIME_VERTEX_CODE),
        fragment: snippetNew(Cogl.SnippetHook.FRAGMENT,
            RUNTIME_FRAGMENT_DECLARATIONS, RUNTIME_FRAGMENT_CODE),
    };
    pipeline.add_snippet(runtimeSnippets.vertex);
    pipeline.add_snippet(runtimeSnippets.fragment);
    const locations = {
        inverse: pipeline.get_uniform_location('uInvModelview'),
        bodyRect: pipeline.get_uniform_location('uBodyRect'),
        bodyRadius: pipeline.get_uniform_location('uBodyRadius'),
        maskScale: pipeline.get_uniform_location('uMaskScale'),
        color: pipeline.get_uniform_location('uColor'),
    };
    const color = styleColor(shadows);
    setUniformAt(pipeline, locations.bodyRadius, 1, [radius]);
    setUniformAt(pipeline, locations.color, 4,
        [color[0] / 255, color[1] / 255, color[2] / 255, 1]);
    pipelineStates.set(pipeline, {locations, lastInverse: null, lastBodyRect: null, lastMaskScale: null});
    return pipeline;
}

export function setPipelineFrame(pipeline, inverse, bodyRect, maskScale) {
    const state = pipelineStates.get(pipeline);
    if (!state)
        return;
    const {locations} = state;
    if (state.lastMaskScale !== maskScale) {
        setUniformAt(pipeline, locations.maskScale, 1, [maskScale]);
        state.lastMaskScale = maskScale;
    }
    if (!sameValues(state.lastBodyRect, bodyRect)) {
        setUniformAt(pipeline, locations.bodyRect, 4, bodyRect);
        state.lastBodyRect = bodyRect.slice();
    }
    const next = inverse ?? IDENTITY_MATRIX;
    if (!sameValues(state.lastInverse, next)) {
        setUniformMatrixAt(pipeline, locations.inverse, next);
        state.lastInverse = next.slice();
    }
}

export function setPipelineOpacity(pipeline, opacity) {
    const alpha = Math.round(Math.max(0, Math.min(1, opacity)) * 255);
    pipeline.set_color(new Cogl.Color({red: 255, green: 255, blue: 255, alpha}));
}

/** Names and arities come from the shader: a key it does not declare uploads undefined, not -1. */
function upload(pipeline, key, values) {
    const {name, components} = SHADOW_UNIFORMS[key];
    uniform(pipeline, name, components, values);
}

function bake(context, radius, shadows) {
    const {buffer, window} = shadowGeometry(radius);

    const texture = Cogl.Texture2D.new_with_size(context, buffer, buffer);
    const framebuffer = Cogl.Offscreen.new_with_texture(texture);
    // It takes a GError, so GJS raises: catch it here or it escapes the actor's paint.
    try {
        framebuffer.allocate();
    } catch {
        // One failure speaks: an allocation either succeeds or not, so there is no pass-apart settle.
        bakeDiagnostic.check(shadowBakeFailureWarning(buffer));
        return null;
    }
    bakeDiagnostic.check(null);

    const pipeline = Cogl.Pipeline.new(context);
    pipeline.set_color(OPAQUE_WHITE);
    pipeline.add_snippet(snippetNew(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE));
    upload(pipeline, 'winSize', [window, window]);
    upload(pipeline, 'radius', [radius]);
    upload(pipeline, 'pad', [SHADOW_PAD, SHADOW_PAD]);
    for (let i = 0; i < SHADOW_LAYER_COUNT; i++) {
        const layer = shadows[i] ?? NO_SHADOW;
        upload(pipeline, `shadow${i + 1}`, [layer.blur, layer.spread, layer.alpha, 0]);
    }

    pipeline.set_layer_texture(0, Cogl.Texture2D.new_with_size(context, 1, 1));

    framebuffer.orthographic(0, 0, buffer, buffer, -1, 1);
    framebuffer.clear4f(CLEAR_COLOR_BUFFER, 0, 0, 0, 0);
    framebuffer.draw_textured_rectangle(pipeline, 0, 0, buffer, buffer, 0, 0, 1, 1);
    context.flush();

    const drawing = Cogl.Pipeline.new(context);
    drawing.set_color(OPAQUE_WHITE);
    drawing.set_layer_texture(0, texture);
    return drawing;
}

let setUniformFloat = null; // probed once: two GJS signatures for set_uniform_float

function setUniformAt(pipeline, location, components, values) {
    if (!setUniformFloat) {
        try {
            pipeline.set_uniform_float(location, components, 1, values);
            setUniformFloat = (target, loc, n, v) => target.set_uniform_float(loc, n, 1, v);
        } catch {
            setUniformFloat = (target, loc, n, v) => target.set_uniform_float(loc, n, v);
        }
    }
    setUniformFloat(pipeline, location, components, values);
}

let setUniformMatrix = null; // probed once: with and without count across host builds

function setUniformMatrixAt(pipeline, location, matrix) {
    if (!setUniformMatrix) {
        try {
            pipeline.set_uniform_matrix(location, 4, 1, false, matrix);
            setUniformMatrix = (target, loc, value) => target.set_uniform_matrix(loc, 4, 1, false, value);
        } catch {
            setUniformMatrix = (target, loc, value) => target.set_uniform_matrix(loc, 4, false, value);
        }
    }
    setUniformMatrix(pipeline, location, matrix);
}

function uniform(pipeline, name, components, values) {
    const location = pipeline.get_uniform_location(name);
    setUniformAt(pipeline, location, components, values);
}
