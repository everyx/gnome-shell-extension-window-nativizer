export const ROUNDED_BOX_SDF_GLSL = `
vec2 roundedBoxCornerVector(vec2 p, vec2 b, float r) {
    return abs(p) - b + r;
}

float roundedBoxDistance(vec2 q, float r) {
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float sdRoundedBox(vec2 p, vec2 b, float r) {
    vec2 q = roundedBoxCornerVector(p, b, r);
    return roundedBoxDistance(q, r);
}
`;

export const ROUNDED_MASK_GLSL = `${ROUNDED_BOX_SDF_GLSL}
bool roundedBoxIsCorner(vec2 p, vec2 b, float r) {
    vec2 q = roundedBoxCornerVector(p, b, r);
    return q.x > 0.0 && q.y > 0.0;
}

float roundedBoxInSquare(vec2 p, vec2 b) {
    vec2 beyond = step(vec2(0.0), abs(p) - b);
    return 1.0 - max(beyond.x, beyond.y);
}

float roundedBoxCoverage(float d, float scale) {
    return clamp(d * scale + 0.5, 0.0, 1.0);
}

float roundedBoxMask(vec2 p, vec2 b, float r, float scale) {
    vec2 q = roundedBoxCornerVector(p, b, r);
    if (q.x > 0.0 && q.y > 0.0)
        return roundedBoxCoverage(roundedBoxDistance(q, r), scale);
    vec2 beyond = step(vec2(0.0), abs(p) - b);
    return max(beyond.x, beyond.y);
}
`;

const clamp01 = value => Math.min(1, Math.max(0, value));

export function roundedMaskAt(fromCenter, halfSize, radius, maskScale = 1) {
    const x = fromCenter.x;
    const y = fromCenter.y;
    const halfW = halfSize.width ?? halfSize.x;
    const halfH = halfSize.height ?? halfSize.y;
    const effR = Math.min(radius, Math.min(halfW, halfH));
    const qx = Math.abs(x) - halfW + effR;
    const qy = Math.abs(y) - halfH + effR;
    const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
        Math.min(Math.max(qx, qy), 0) - effR;
    const beyondX = Math.abs(x) - halfW >= 0 ? 1 : 0;
    const beyondY = Math.abs(y) - halfH >= 0 ? 1 : 0;
    const inSquare = 1 - Math.max(beyondX, beyondY);
    const isCorner = qx > 0 && qy > 0;
    const outside = clamp01(d * maskScale + 0.5);
    const cornerKeep = 1 - outside;
    const mask = isCorner ? outside : 1 - inSquare;
    const keep = isCorner ? cornerKeep : inSquare;
    const keepWithoutErase = isCorner ? Math.min(cornerKeep + 1 - inSquare, 1) : 1;
    return {effR, qx, qy, d, inSquare, isCorner, outside, cornerKeep, mask, keep, keepWithoutErase};
}
