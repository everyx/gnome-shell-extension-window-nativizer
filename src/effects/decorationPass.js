import {ZERO_INSETS} from '../lib/frame.js';

export function decorationPass({
    style, ring = null, drawClip = false, scaleRecord = null,
    bodyPlan = null, clipTarget = null, phaseInTransform = false,
    inOverview = false,
}) {
    return {
        style, ring, drawClip, scaleRecord,
        bodyPlan, clipTarget, phaseInTransform, inOverview,
    };
}

export function clipParamsFrom(pass) {
    return {
        insets: pass.ring?.insets ?? ZERO_INSETS,
        radius: pass.drawClip ? pass.style.radius : 0,
        outline: pass.drawClip && !pass.inOverview ? pass.style.outline : null,
        erase: Boolean(pass.ring?.erase),
        clearStroke: !pass.inOverview && Boolean(pass.ring?.clear),
        scale: pass.scaleRecord?.resolved ?? 1.0,
        scaleCandidates: pass.scaleRecord?.candidates ?? null,
    };
}

export function shadowStyleFrom(pass) {
    return {...pass.style, radius: pass.drawClip ? pass.style.radius : 0};
}

export function applyPassToClip(effect, pass) {
    effect.setPhaseInTransform(pass.phaseInTransform);
    effect.setParams(clipParamsFrom(pass));
    effect.setBodyPlan(pass.bodyPlan);
}

/** Setter order is the actor's invariant: style last. */
export function applyPassToShadow(actor, pass) {
    actor.setClipTarget(pass.clipTarget);
    actor.setBodyPlan(pass.bodyPlan);
    actor.setScale(pass.scaleRecord?.resolved ?? 1.0, pass.scaleRecord?.readable ?? null);
    actor.setShadowInsets(pass.ring?.insets ?? null);
    actor.setShadowStyle(shadowStyleFrom(pass));
}
