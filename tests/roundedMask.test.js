import {ROUNDED_MASK_GLSL, roundedMaskAt} from '../src/effects/roundedMaskShader.js';

const EPS = 1e-9;

describe('roundedMaskAt', () => {
    const SCALES = [1, 1.25, 4 / 3, 1.5, 1.75, 2];
    const RADII = [0, 4, 15, 30];
    const HALF = {width: 200, height: 150};

    function samplePoints() {
        const xs = [-HALF.width - 2, -HALF.width - 0.5, -HALF.width, -HALF.width + 0.5,
            -HALF.width + 15, -HALF.width + 15.5, 0, HALF.width - 1, HALF.width - 0.25,
            HALF.width, HALF.width + 0.5, HALF.width + 2];
        const ys = [-HALF.height - 2, -HALF.height - 0.5, -HALF.height, -HALF.height + 0.5,
            -HALF.height + 15, -HALF.height + 15.5, 0, HALF.height - 1, HALF.height - 0.25,
            HALF.height, HALF.height + 0.5, HALF.height + 2];
        const points = [];
        for (const x of xs)
            for (const y of ys)
                points.push({x, y});
        return points;
    }

    it('makes clip keep and shadow mask exact complements in corners and on straight edges', () => {
        const points = samplePoints();
        for (const scale of SCALES) {
            for (const radius of RADII) {
                for (const point of points) {
                    const m = roundedMaskAt(point, HALF, radius, scale);
                    const context = JSON.stringify({point, scale, radius, m});
                    expect(m.keep + m.mask).withContext(`complement ${context}`).toBeCloseTo(1, 12);
                    expect(Math.abs(m.keep + m.mask - 1)).withContext(`sum ${context}`).toBeLessThanOrEqual(EPS);
                    if (m.isCorner) {
                        expect(m.outside).withContext(`outside ${context}`).toBeCloseTo(m.mask, 12);
                        expect(m.cornerKeep).withContext(`corner keep ${context}`).toBeCloseTo(1 - m.outside, 12);
                        expect(m.keep).withContext(`keep ${context}`).toBeCloseTo(1 - m.mask, 12);
                    } else {
                        expect(m.keep).withContext(`straight keep ${context}`).toBe(m.inSquare);
                        expect(m.mask).withContext(`straight mask ${context}`).toBe(1 - m.inSquare);
                        const outsideSquare = Math.abs(point.x) >= HALF.width ||
                            Math.abs(point.y) >= HALF.height;
                        expect(m.mask).withContext(`hard step ${context}`).toBe(outsideSquare ? 1 : 0);
                        expect(m.keep).withContext(`hard keep ${context}`).toBe(outsideSquare ? 0 : 1);
                    }
                    expect(m.keepWithoutErase).withContext(`ring keep ${context}`)
                        .toBeGreaterThanOrEqual(m.keep - EPS);
                    if (m.isCorner && m.inSquare === 0)
                        expect(m.keepWithoutErase).withContext(`outer ring ${context}`).toBe(1);
                }
            }
        }
    });

    it('ramps corner coverage across one device-pixel transition', () => {
        for (const scale of SCALES) {
            const radius = 15;
            const centre = {x: HALF.width - radius, y: HALF.height - radius};
            const diagonal = Math.SQRT1_2 * radius;
            const inside = roundedMaskAt({x: centre.x + diagonal - 0.5 / scale,
                y: centre.y + diagonal - 0.5 / scale}, HALF, radius, scale);
            const boundary = roundedMaskAt({x: centre.x + diagonal,
                y: centre.y + diagonal}, HALF, radius, scale);
            const outside = roundedMaskAt({x: centre.x + diagonal + 0.5 / scale,
                y: centre.y + diagonal + 0.5 / scale}, HALF, radius, scale);
            expect(inside.outside).withContext(`inside ${scale}`).toBe(0);
            expect(boundary.outside).withContext(`boundary ${scale}`).toBeCloseTo(0.5, 9);
            expect(outside.outside).withContext(`outside ${scale}`).toBe(1);
            expect(inside.mask).withContext(`inside mask ${scale}`).toBe(0);
            expect(outside.mask).withContext(`outside mask ${scale}`).toBe(1);
        }
    });

    it('clamps the corner radius to half the body and mirrors both axes', () => {
        const huge = roundedMaskAt({x: 120, y: 80}, {width: 40, height: 30}, 100, 1.25);
        expect(huge.effR).toBe(30);
        const mirror = roundedMaskAt({x: -120, y: -80}, {width: 40, height: 30}, 100, 1.25);
        expect(mirror.d).toBeCloseTo(huge.d, 12);
        expect(mirror.mask).toBeCloseTo(huge.mask, 12);
        expect(ROUNDED_MASK_GLSL).toContain('float sdRoundedBox');
        expect(ROUNDED_MASK_GLSL).toContain('float roundedBoxCoverage');
    });
});
