/** The sample reader's pure half: what a one-pixel pixbuf says about a corner. */

import {pixbufAlpha, cornerSamplePoints} from '../src/platform/cornerAlpha.js';

function fakePixbuf({channels = 4, alpha = true, pixels = [0, 0, 0, 166]} = {}) {
    return {
        get_has_alpha: () => alpha,
        get_n_channels: () => channels,
        get_pixels: () => pixels,
    };
}

describe('pixbufAlpha', () => {
    it('reads the alpha byte of an RGBA sample', () => {
        expect(pixbufAlpha(fakePixbuf())).toBe(166);
    });

    it('calls a pixbuf without an alpha channel opaque, which is not the same as unknown', () => {
        expect(pixbufAlpha(fakePixbuf({channels: 3, alpha: false, pixels: [1, 2, 3]}))).toBe(255);
    });

    it('answers null when there is nothing to read', () => {
        expect(pixbufAlpha(null)).toBeNull();
        expect(pixbufAlpha(fakePixbuf({channels: 4, pixels: [0, 0]}))).toBeNull();
    });
});

const ZERO_INSETS = {left: 0, top: 0, right: 0, bottom: 0};

describe('cornerSamplePoints', () => {
    it('answers null for null insets instead of sampling the whole texture', () => {
        expect(cornerSamplePoints({frameWidth: 400, frameHeight: 300, texW: 400, texH: 300, insets: null})).toBeNull();
        expect(cornerSamplePoints({frameWidth: 400, frameHeight: 300, texW: 400, texH: 300})).toBeNull();
    });

    it('places rim, centre and deep points at scale 1', () => {
        const g = cornerSamplePoints({frameWidth: 400, frameHeight: 300, texW: 400, texH: 300, insets: ZERO_INSETS});
        expect(g.scaleX).toBe(1);
        expect(g.scaleY).toBe(1);
        expect(g.points.length).toBe(13);
        expect(g.points[0]).toEqual([1, 1]);
        expect(g.points[4]).toEqual([200, 1]);
        expect(g.points[8]).toEqual([200, 150]);
        expect(g.points.slice(9)).toEqual([[200, 3], [396, 150], [200, 296], [3, 150]]);
    });

    it('offsets by the scaled insets at 1.25x', () => {
        const insets = {left: 10, top: 10, right: 10, bottom: 10};
        const g = cornerSamplePoints({frameWidth: 400, frameHeight: 300, texW: 525, texH: 400, insets});
        expect(g.scaleX).toBe(1.25);
        expect(g.points[0]).toEqual([14, 14]);
        expect(g.points[8]).toEqual([263, 200]);
        expect(g.points[9]).toEqual([263, 16]);
        expect(g.points[11]).toEqual([263, 384]);
    });

    it('rounds the scaled offset and body at a fractional 1.33x scale', () => {
        const insets = {left: 5, top: 5, right: 5, bottom: 5};
        const g = cornerSamplePoints({frameWidth: 300, frameHeight: 200, texW: 413, texH: 280, insets});
        expect(Math.abs(g.scaleX - 413 / 310) < 1e-9).toBeTrue();
        expect(Math.abs(g.scaleY - 280 / 210) < 1e-9).toBeTrue();
        expect(g.points[0]).toEqual([8, 8]);
        expect(g.points[8]).toEqual([207, 140]);
    });

    it('clamps every point inside the texture and degrades to one depth when the body is tiny', () => {
        const tiny = cornerSamplePoints({frameWidth: 32, frameHeight: 32, texW: 8, texH: 8, insets: ZERO_INSETS});
        expect(tiny.points.length).toBe(9);
        for (const [px, py] of tiny.points) {
            expect(px >= 0 && px <= 7 && py >= 0 && py <= 7).toBeTrue();
        }
        const minimum = cornerSamplePoints({frameWidth: 32, frameHeight: 32, texW: 32, texH: 32, insets: ZERO_INSETS});
        expect(minimum.points.length).toBe(13);
        expect(minimum.points[9][1]).toBeGreaterThan(minimum.points[4][1]);
        expect(minimum.points[11][1]).toBeLessThan(minimum.points[8][1] + 16);
        const oversized = cornerSamplePoints({
            frameWidth: 32, frameHeight: 32, texW: 32, texH: 32,
            insets: {left: 100, top: 100, right: 100, bottom: 100},
        });
        for (const [px, py] of oversized.points) {
            expect(px >= 0 && px <= 31 && py >= 0 && py <= 31).toBeTrue();
        }
    });
});
