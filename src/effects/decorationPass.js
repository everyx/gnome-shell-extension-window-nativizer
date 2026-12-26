import {ZERO_INSETS} from '../lib/frame.js';

/** readableScale stays null while no scale was read: the clip cannot be handed the 1.0 default. */
export function decorationPass({
    style, ring = null, drawClip = false, scale = 1.0, readableScale = null,
    scaleCandidates = null, bodyPlan = null, clipTarget = null, phaseInTransform = false,
    inOverview = false,
}) {
    return {
        style, ring, drawClip, scale, readableScale,
        scaleCandidates, bodyPlan, clipTarget, phaseInTransform, inOverview,
    };
}

export function clipParamsFrom(pass) {
    return {
        insets: pass.ring?.insets ?? ZERO_INSETS,
        radius: pass.drawClip ? pass.style.radius : 0,
        outline: pass.drawClip && !pass.inOverview ? pass.style.outline : null,
        erase: Boolean(pass.ring?.erase),
        clearStroke: !pass.inOverview && Boolean(pass.ring?.clear),
        scale: pass.readableScale,
        scaleCandidates: pass.scaleCandidates,
    };
}

export function shadowStyleFrom(pass) {
    return {...pass.style, radius: pass.drawClip ? pass.style.radius : 0};
}

export function applyPassToClip(effect, pass) {
    effect.setParams(clipParamsFrom(pass));
    effect.setBodyPlan(pass.bodyPlan);
}

/** Setter order is the actor's invariant: style last. */
export function applyPassToShadow(actor, pass) {
    actor.setPhaseInTransform(pass.phaseInTransform);
    actor.setClipTarget(pass.clipTarget);
    actor.setBodyPlan(pass.bodyPlan);
    actor.setScale(pass.scale, pass.readableScale);
    actor.setShadowInsets(pass.ring?.insets ?? null);
    actor.setShadowStyle(shadowStyleFrom(pass));
}
