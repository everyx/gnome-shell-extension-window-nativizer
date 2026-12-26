/**
 * Property tests for the pure geometry/rules math (jasmine-gjs).
 *
 * These fuzz the invariants the review found by hand - ordered slices, a body that fits its
 * actor, bands inside their monitor - and the inequalities the prose derives them from, across
 * a wide input space instead of a handful of examples. Where two derivations have to agree, the
 * case fuzzes one against the other rather than against a constant. The PRNG is seeded, so a
 * failure is reproducible. Run: pnpm test
 */

import {
    clipFrameFor,
    snapActorBodyFrame,
    snapCoordToGrid,
    sliceBoxesInto,
    sliceRects,
    ZERO_PHASE,
} from '../src/lib/snap.js';
import {INTEGRAL_EPSILON, isPositiveFinite, SNAP_EPSILON, SnapDirection} from '../src/platform/numeric.js';
import {FLAT_SAFE_INSET, flatSafeInsets, frameFromInsets, insetsFromRects} from '../src/lib/frame.js';
import {previewShadowBox, shadowCastRectForBody, shadowGeometry, shadowLayoutPosition, shadowSlices, SHADOW_PAD} from '../src/effects/shadowGeometry.js';

import {SHADOW_BAKE_EXTRA} from '../src/lib/shadowBake.js';
import {
    OFFSCREEN_BOX_TOLERANCE,
    offscreenDeviceExtent,
    offscreenPaintBox,
    offscreenQuad,
    resolveOffscreenScale,
} from '../src/lib/offscreenBox.js';
import {BODY_SETTLE_TOLERANCE, clipShouldRun, effectiveCornerRadius, hasOffscreenArea, paintPlan, settleClipBody} from '../src/effects/clipParams.js';
import {windowSizeFrom} from '../src/effects/bodyPlan.js';
import {INVARIANT_STRIKES} from '../src/lib/diagnosticInvariants.js';
import {
    RESIZE_BAND,
    RESIZE_BAND_REGIONS,
    computeResizeBands,
    edgeForPoint,
    normalizeConstrainedEdges,
    pressIntent,
} from '../src/lib/resizeBand.js';
import {buildRuleKey, kindFromSpecifier, parseRuleKey} from '../src/lib/rules.js';
import {isSubpixelPhase, PHASE_MAGNITUDE_BOUND} from '../src/platform/windowPhase.js';
import {coversWindowFrame, getSurfaceContainer, isUnallocatedSurfaceBox} from '../src/platform/surfaceContainer.js';
import {advanceFadeState, computeFadeWeights, createFadeState, transitionFadeStyle} from '../src/effects/shadowFade.js';
import {roundedMaskAt} from '../src/effects/roundedMaskShader.js';

const ITER = 400;
const EPS = 1e-9;

/** mulberry32: small, fast, deterministic. */
function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const range = (rng, lo, hi) => lo + rng() * (hi - lo);
const pick = (rng, xs) => xs[Math.floor(rng() * xs.length)];
const finite = v => typeof v === 'number' && Number.isFinite(v);

const GOOD_SCALES = [0.5, 1, 1.25, 1.5, 2, 3];
const BAD_SCALES = [0, -1, -0.5, NaN, Infinity, -Infinity];

function makeBox() {
    return {
        x1: 0, y1: 0, x2: 0, y2: 0,
        init(x1, y1, x2, y2) {
            this.x1 = x1; this.y1 = y1; this.x2 = x2; this.y2 = y2;
        },
    };
}

describe('property: snap', () => {
    it('snaps within half a device pixel and is idempotent', () => {
        const rng = mulberry32(0x51a9);
        for (let i = 0; i < ITER; i++) {
            const value = range(rng, -2000, 2000);
            const scale = pick(rng, GOOD_SCALES);
            const dir = pick(rng, [SnapDirection.ROUND, SnapDirection.FLOOR, SnapDirection.CEIL]);
            const out = snapCoordToGrid(value, scale, dir);

            expect(finite(out)).toBeTrue();
            // ROUND carries GSK_SNAP_EPSILON, so the bound is half a device px plus it: a bound
            // without the epsilon asserts a promise the snap does not make.
            if (dir === SnapDirection.ROUND)
                expect(Math.abs(out - value)).toBeLessThanOrEqual((0.5 + SNAP_EPSILON) / scale + EPS);
            expect(Math.abs(snapCoordToGrid(out, scale, dir) - out)).toBeLessThanOrEqual(EPS);
        }
    });

    it('rounds by magnitude, so a mirror snaps to a mirror and an exact half leaves zero', () => {
        const rng = mulberry32(0x0dd1);
        for (let i = 0; i < ITER; i++) {
            const value = range(rng, -1000, 1000);
            const scale = pick(rng, GOOD_SCALES);
            const context = `value ${value} scale ${scale}`;
            expect(snapCoordToGrid(-value, scale, SnapDirection.ROUND))
                .withContext(`round ${context}`)
                .toBe(-snapCoordToGrid(value, scale, SnapDirection.ROUND));
            // The two edges of a body snap alike only if down on one side is up on the other.
            expect(snapCoordToGrid(-value, scale, SnapDirection.FLOOR))
                .withContext(`floor ${context}`)
                .toBe(-snapCoordToGrid(value, scale, SnapDirection.CEIL));
        }
        expect(snapCoordToGrid(0.5, 1, SnapDirection.ROUND)).toBe(1);
        expect(snapCoordToGrid(-0.5, 1, SnapDirection.ROUND)).toBe(-1);
        expect(snapCoordToGrid(2.5, 1, SnapDirection.ROUND)).toBe(3);
        expect(snapCoordToGrid(-2.5, 1, SnapDirection.ROUND)).toBe(-3);
    });

    it('passes the input through unchanged for an unusable scale', () => {
        for (const scale of BAD_SCALES)
            expect(snapCoordToGrid(12.345, scale)).toBe(12.345);
    });

    it('keeps all 8 slice boxes ordered and finite for any cast and corner', () => {
        const rng = mulberry32(0xc0ffee);
        for (let i = 0; i < ITER; i++) {
            const cast = {
                x: range(rng, -300, 300),
                y: range(rng, -300, 300),
                width: range(rng, -50, 900),
                height: range(rng, -50, 900),
            };
            const corner = range(rng, 0, 150);
            const boxes = Array.from({length: 8}, makeBox);

            sliceBoxesInto(boxes, cast, corner);

            for (const b of boxes) {
                expect(b.x1).toBeLessThanOrEqual(b.x2);
                expect(b.y1).toBeLessThanOrEqual(b.y2);
                expect(finite(b.x1) && finite(b.y1) && finite(b.x2) && finite(b.y2)).toBeTrue();
            }
        }
    });
});

describe('property: frame', () => {
    it('snapActorBodyFrame never exceeds the actor and never goes negative', () => {
        const rng = mulberry32(0x5eed);
        for (let i = 0; i < ITER; i++) {
            // The snap rounds to the physical grid, so a whole-pixel actor at scale 1 is where
            // the logical body and the physical one coincide; a fractional actor can legitimately
            // grow to the rounded-up pixel, which is not an overrun.
            const size = {width: Math.round(range(rng, 0, 1000)), height: Math.round(range(rng, 0, 1000))};
            const insets = {
                left: range(rng, 0, 250),
                top: range(rng, 0, 250),
                right: range(rng, 0, 250),
                bottom: range(rng, 0, 250),
            };
            const body = snapActorBodyFrame(size, insets, 1);

            expect(body.width).toBeGreaterThanOrEqual(0);
            expect(body.height).toBeGreaterThanOrEqual(0);
            expect(body.width).toBeLessThanOrEqual(size.width + EPS);
            expect(body.height).toBeLessThanOrEqual(size.height + EPS);
            expect(body.x).toBeGreaterThanOrEqual(0);
            expect(body.y).toBeGreaterThanOrEqual(0);
            expect(body.x + body.width).toBeLessThanOrEqual(size.width + EPS);
            expect(body.y + body.height).toBeLessThanOrEqual(size.height + EPS);
        }
    });

    it('snaps the body on the device grid and never outside the opaque body it insets', () => {
        const rng = mulberry32(0x1a2b);
        const scales = [0.5, 1, 1.25, 1.5, 4 / 3, 5 / 3, 2, 3];
        for (let i = 0; i < ITER; i++) {
            const size = {width: range(rng, 20, 1200), height: range(rng, 20, 1200)};
            const insets = {
                left: range(rng, 0, size.width * 0.3), top: range(rng, 0, size.height * 0.3),
                right: range(rng, 0, size.width * 0.3), bottom: range(rng, 0, size.height * 0.3),
            };
            const scale = pick(rng, scales);
            const body = snapActorBodyFrame(size, insets, scale);
            const opaque = {
                left: insets.left * scale,
                top: insets.top * scale,
                right: (size.width - insets.right) * scale,
                bottom: (size.height - insets.bottom) * scale,
            };
            const edges = {
                left: body.x * scale,
                top: body.y * scale,
                right: (body.x + body.width) * scale,
                bottom: (body.y + body.height) * scale,
            };
            const context = JSON.stringify({size, insets, scale, body, opaque});
            for (const [edge, value] of Object.entries(edges))
                expect(Math.abs(value - Math.round(value))).withContext(`${edge} ${context}`)
                    .toBeLessThanOrEqual(1e-6);
            expect(edges.left).withContext(`left ${context}`).toBeGreaterThanOrEqual(opaque.left - SNAP_EPSILON);
            expect(edges.top).withContext(`top ${context}`).toBeGreaterThanOrEqual(opaque.top - SNAP_EPSILON);
            expect(edges.right).withContext(`right ${context}`).toBeLessThanOrEqual(opaque.right + SNAP_EPSILON);
            expect(edges.bottom).withContext(`bottom ${context}`).toBeLessThanOrEqual(opaque.bottom + SNAP_EPSILON);
        }
    });

    it('frameFromInsets places the body inside the actor for non-negative insets', () => {
        const rng = mulberry32(0xf00d);
        for (let i = 0; i < ITER; i++) {
            const size = {width: range(rng, 0, 1000), height: range(rng, 0, 1000)};
            const insets = {
                left: range(rng, 0, 100), top: range(rng, 0, 100),
                right: range(rng, 0, 100), bottom: range(rng, 0, 100),
            };
            const frame = frameFromInsets(size, insets);
            expect(frame.x + frame.width).toBeLessThanOrEqual(size.width + EPS);
            expect(frame.y + frame.height).toBeLessThanOrEqual(size.height + EPS);
        }
    });

    it('insetsFromRects is null or all non-negative', () => {
        const rng = mulberry32(0xabcd);
        for (let i = 0; i < ITER; i++) {
            const buffer = {
                x: range(rng, -200, 200), y: range(rng, -200, 200),
                width: range(rng, -20, 800), height: range(rng, -20, 800),
            };
            const frame = {
                x: range(rng, -300, 300), y: range(rng, -300, 300),
                width: range(rng, -20, 800), height: range(rng, -20, 800),
            };
            const insets = insetsFromRects(buffer, frame);
            if (insets === null)
                continue;
            for (const value of Object.values(insets))
                expect(value).toBeGreaterThanOrEqual(0);
        }
    });
});

describe('property: shadowGeometry', () => {
    it('slices stay ordered and their texture coords stay in [0,1]', () => {
        const rng = mulberry32(0x5ad0);
        for (let i = 0; i < ITER; i++) {
            const radius = range(rng, 0, 200);
            const geometry = shadowGeometry(radius);
            expect(geometry.corner).toBeGreaterThan(0);
            expect(geometry.window).toBe(2 * (geometry.corner - SHADOW_PAD));
            expect(geometry.buffer).toBeGreaterThan(geometry.window);
            expect(geometry.buffer).toBe(2 * geometry.corner + SHADOW_BAKE_EXTRA);

            const boxes = shadowSlices(geometry, range(rng, -30, 1200), range(rng, -30, 1200));
            expect(boxes.length).toBe(8);
            for (const b of boxes) {
                expect(b.x1).toBeLessThanOrEqual(b.x2);
                expect(b.y1).toBeLessThanOrEqual(b.y2);
                expect(b.s1).toBeLessThanOrEqual(b.s2);
                expect(b.t1).toBeLessThanOrEqual(b.t2);
                for (const s of [b.s1, b.s2, b.t1, b.t2]) {
                    expect(s).toBeGreaterThanOrEqual(0);
                    expect(s).toBeLessThanOrEqual(1);
                }
            }
        }
    });

    /**
     * The Clutter transform of a local point: layout position plus translation, then a scale
     * about the pivot (a fraction of the actor's own size).
     * @param {{x:number,y:number,width:number,height:number,translation_x?:number,translation_y?:number,scale_x?:number,scale_y?:number,pivot_point?:{x:number,y:number}}} actor
     * @param {number} u @param {number} v
     * @returns {{x:number,y:number}}
     */
    function transformPoint(actor, u, v) {
        const px = (actor.pivot_point?.x ?? 0) * actor.width;
        const py = (actor.pivot_point?.y ?? 0) * actor.height;
        return {
            x: actor.x + (actor.translation_x ?? 0) + px + (actor.scale_x ?? 1) * (u - px),
            y: actor.y + (actor.translation_y ?? 0) + py + (actor.scale_y ?? 1) * (v - py),
        };
    }

    // Tiled windows are drawn square (radius 0); focused ones carry the Adwaita corner. The ring a
    // client declares is a margin per side. Both are style inputs to the cutout, so they are fuzzed
    // rather than assumed away: the diagnosis cancelled the insets by hand, and this pins it.
    const BODY_INSETS = [0, 1, 4, 12];
    const BODY_RADII = [0, 15];
    const PHYSICAL_SCALES = [1, 1.25, 4 / 3, 2];

    it('keeps the scaled cutout on the window body for any scale, pivot, translation, insets and radius', () => {
        const rng = mulberry32(0x0ff5e7);
        for (let i = 0; i < ITER; i++) {
            const width = range(rng, 40, 900);
            const height = range(rng, 40, 900);
            const inset = pick(rng, BODY_INSETS);
            const radius = pick(rng, BODY_RADII);
            const insets = {left: inset, top: inset, right: inset, bottom: inset};
            // The physical scale only snaps the declared insets to the device grid; the body it
            // derives cancels out of the transform identically at any scale, which is fuzzed too.
            const physicalScale = pick(rng, PHYSICAL_SCALES);
            const body = clipFrameFor({width, height}, insets, physicalScale, ZERO_PHASE);

            const windowActor = {
                x: range(rng, -500, 500),
                y: range(rng, -500, 500),
                width,
                height,
                translation_x: range(rng, -60, 60),
                translation_y: range(rng, -60, 60),
                scale_x: range(rng, 0.2, 3),
                scale_y: range(rng, 0.2, 3),
                pivot_point: {x: range(rng, -0.5, 1.5), y: range(rng, -0.5, 1.5)},
            };
            const shadowActor = {
                ...windowActor,
                // The layout size the bind constraint gives it: the window plus a pad a side.
                width: width + 2 * SHADOW_PAD,
                height: height + 2 * SHADOW_PAD,
            };
            const position = shadowLayoutPosition(windowActor);
            // The actor's layout position is the constraint's `window - PAD`; the derived position
            // is applied as a translation on top of it, which is what avoids the allocation
            // warning on a resize. The two compose to `shadowLayoutPosition`.
            const baseX = windowActor.x - SHADOW_PAD;
            const baseY = windowActor.y - SHADOW_PAD;
            shadowActor.x = baseX;
            shadowActor.y = baseY;
            shadowActor.translation_x = windowActor.translation_x + (position.x - baseX);
            shadowActor.translation_y = windowActor.translation_y + (position.y - baseY);

            // The shadow's local cutout is the body, one PAD in from its layout box; transformed, it
            // must sit on the window's transformed `clipFrameFor` body box. The translation is
            // shared, so it cancels.
            const bodyTL = transformPoint(windowActor, body.x, body.y);
            const bodyBR = transformPoint(windowActor, body.x + body.width, body.y + body.height);
            const cutTL = transformPoint(shadowActor, SHADOW_PAD + body.x, SHADOW_PAD + body.y);
            const cutBR = transformPoint(shadowActor, SHADOW_PAD + body.x + body.width,
                SHADOW_PAD + body.y + body.height);

            const context = `inset ${inset} radius ${radius} physical ${physicalScale} ` +
                `scale ${windowActor.scale_x}/${windowActor.scale_y} ` +
                `pivot ${JSON.stringify(windowActor.pivot_point)}`;
            expect(Math.abs(cutTL.x - bodyTL.x)).withContext(`x ${context}`).toBeLessThanOrEqual(1e-6);
            expect(Math.abs(cutTL.y - bodyTL.y)).withContext(`y ${context}`).toBeLessThanOrEqual(1e-6);
            expect(Math.abs(cutBR.x - bodyBR.x)).withContext(`x2 ${context}`).toBeLessThanOrEqual(1e-6);
            expect(Math.abs(cutBR.y - bodyBR.y)).withContext(`y2 ${context}`).toBeLessThanOrEqual(1e-6);
        }
    });

    it('leaves the layout position bit-identical at scale 1 for any pivot', () => {
        const rng = mulberry32(0x1dea);
        for (let i = 0; i < ITER; i++) {
            const windowActor = {
                x: range(rng, -500, 500),
                y: range(rng, -500, 500),
                scale_x: 1,
                scale_y: 1,
                pivot_point: {x: rng(), y: rng()},
            };
            const position = shadowLayoutPosition(windowActor);
            expect(position.x).toBe(windowActor.x - SHADOW_PAD);
            expect(position.y).toBe(windowActor.y - SHADOW_PAD);
        }
    });
});

describe('property: resizeBand', () => {
    it('gives no band for an unusable scale', () => {
        for (const scale of BAD_SCALES) {
            const bands = computeResizeBands({frame: {x: 0, y: 0, width: 100, height: 100}, scale});
            for (const region of RESIZE_BAND_REGIONS)
                expect(bands[region]).toBeNull();
        }
    });

    it('every band is finite, positive-sized and inside the monitor bounds', () => {
        const rng = mulberry32(0xbeef);
        for (let i = 0; i < ITER; i++) {
            const frame = {
                x: range(rng, -500, 500), y: range(rng, -500, 500),
                width: range(rng, 0, 1500), height: range(rng, 0, 1500),
            };
            const bounds = {
                x: range(rng, -200, 200), y: range(rng, -200, 200),
                width: range(rng, 1, 3000), height: range(rng, 1, 3000),
            };
            const bands = computeResizeBands({frame, bounds, scale: pick(rng, [1, 1.25, 2])});

            for (const region of RESIZE_BAND_REGIONS) {
                const b = bands[region];
                if (!b)
                    continue;
                expect(b.width).toBeGreaterThan(0);
                expect(b.height).toBeGreaterThan(0);
                expect(finite(b.x) && finite(b.y)).toBeTrue();
                expect(b.x).toBeGreaterThanOrEqual(bounds.x - EPS);
                expect(b.y).toBeGreaterThanOrEqual(bounds.y - EPS);
                expect(b.x + b.width).toBeLessThanOrEqual(bounds.x + bounds.width + EPS);
                expect(b.y + b.height).toBeLessThanOrEqual(bounds.y + bounds.height + EPS);
            }
        }
    });

    it('a point strictly inside the body has no resize direction', () => {
        const rng = mulberry32(0x1234);
        for (let i = 0; i < ITER; i++) {
            const frame = {
                x: range(rng, -300, 300), y: range(rng, -300, 300),
                width: range(rng, 20, 800), height: range(rng, 20, 800),
            };
            const x = range(rng, frame.x + 1, frame.x + frame.width - 1);
            const y = range(rng, frame.y + 1, frame.y + frame.height - 1);
            expect(edgeForPoint(frame, x, y)).toBeNull();
        }
    });

    it('a point just outside the ring has no resize direction', () => {
        const rng = mulberry32(0x99a);
        for (let i = 0; i < ITER; i++) {
            const frame = {
                x: range(rng, -300, 300), y: range(rng, -300, 300),
                width: range(rng, 20, 800), height: range(rng, 20, 800),
            };
            // Far left of the band's outer reach.
            const x = frame.x - RESIZE_BAND - range(rng, 1, 500);
            const y = range(rng, frame.y, frame.y + frame.height);
            expect(edgeForPoint(frame, x, y)).toBeNull();
        }
    });

    it('a maximized axis constrains both of its edges', () => {
        expect(normalizeConstrainedEdges({maximizedHorizontally: true}))
            .toEqual({top: false, right: true, bottom: false, left: true});
        expect(normalizeConstrainedEdges({maximizedVertically: true}))
            .toEqual({top: true, right: false, bottom: true, left: false});
    });
});

describe('property: rules', () => {
    it('a valid random kind round-trips through buildRuleKey and parseRuleKey', () => {
        const rng = mulberry32(0xd15ea5e);
        const identities = ['wechat', 'Firefox', 'org.example.App', 'my app', 'window:5', 'a:b', '%odd%'];
        for (let i = 0; i < ITER; i++) {
            const wmClass = pick(rng, identities);
            const allowsResize = pick(rng, [true, false]);
            const props = {
                clientType: pick(rng, ['wayland', 'x11']),
                windowType: Math.floor(range(rng, 0, 4)),
                hasParent: pick(rng, [true, false]),
                allowsResize,
                isAttachedDialog: pick(rng, [true, false]),
                hasRing: pick(rng, [true, false]),
                hasSsd: pick(rng, [true, false]),
                width: allowsResize ? null : Math.floor(range(rng, 1, 500)),
                height: allowsResize ? null : Math.floor(range(rng, 1, 500)),
            };

            const key = buildRuleKey(wmClass, props);
            expect(key).not.toBe('');

            // parseRuleKey returns the verbatim identity, so the round-trip is: parse, then
            // rebuild with buildRuleKey. The properties go back through the table's own reader,
            // which is what prefs does, so no field list is restated here either.
            const parsed = parseRuleKey(key);
            expect(parsed).not.toBeNull();
            expect(parsed.baseWmClass).toBe(wmClass.toLowerCase());

            const rebuilt = buildRuleKey(parsed.baseWmClass, {
                ...kindFromSpecifier(parsed.properties),
                width: parsed.properties.width ?? null,
                height: parsed.properties.height ?? null,
            });
            expect(rebuilt).toBe(key);
        }
    });
});

describe('property: snap slices', () => {
    it('meets its neighbours on one cutline, so no seam can open inside the shadow', () => {
        const rng = mulberry32(0x5ea15);
        for (let i = 0; i < ITER; i++) {
            const cast = {
                x: range(rng, -300, 300), y: range(rng, -300, 300),
                width: range(rng, 0, 900), height: range(rng, 0, 900),
            };
            const corner = range(rng, 0, 150);
            const rects = sliceRects(cast, corner);
            const [tl, tr, bl, br, top, bottom, left, right] = rects;
            const context = JSON.stringify({cast, corner});
            // Each pair is one edge of two quads; restating the two numbers separately would be a
            // seam waiting for a rounding change.
            expect(tl.x2).withContext(`tl/top ${context}`).toBe(top.x1);
            expect(tr.x1).withContext(`tr/top ${context}`).toBe(top.x2);
            expect(tl.y2).withContext(`tl/left ${context}`).toBe(left.y1);
            expect(bl.y1).withContext(`bl/left ${context}`).toBe(left.y2);
            expect(bl.x2).withContext(`bl/bottom ${context}`).toBe(bottom.x1);
            expect(br.x1).withContext(`br/bottom ${context}`).toBe(bottom.x2);
            expect(tr.y2).withContext(`tr/right ${context}`).toBe(right.y1);
            expect(br.y1).withContext(`br/right ${context}`).toBe(right.y2);
        }
    });
});

describe('property: body fallback', () => {
    it('never hands back an empty body, at any scale and any ring', () => {
        const rng = mulberry32(0x1eaf);
        for (let i = 0; i < ITER; i++) {
            const size = {width: range(rng, 0.5, 400), height: range(rng, 0.5, 400)};
            const insets = {
                left: range(rng, 0, 800), top: range(rng, 0, 800),
                right: range(rng, 0, 800), bottom: range(rng, 0, 800),
            };
            const scale = pick(rng, [...GOOD_SCALES, ...BAD_SCALES]);
            const body = snapActorBodyFrame(size, insets, scale);
            const context = JSON.stringify({size, insets, scale, body});
            // A pass mid-resize can hand over insets that outrun the actor; dropping the body there
            // would drop the window's content, so the whole actor stands in instead.
            expect(body.width).withContext(`width ${context}`).toBeGreaterThan(0);
            expect(body.height).withContext(`height ${context}`).toBeGreaterThan(0);
        }
    });

    it('falls back to exactly the actor when the ring cannot fit', () => {
        expect(snapActorBodyFrame({width: 100, height: 80},
            {left: 60, top: 0, right: 60, bottom: 0}, 1))
            .toEqual({x: 0, y: 0, width: 100, height: 80});
        expect(snapActorBodyFrame({width: 100, height: 80},
            {left: 0, top: 50, right: 0, bottom: 50}, 1.25))
            .toEqual({x: 0, y: 0, width: 100, height: 80});
    });
});

describe('property: shadow cover', () => {
    const inside = (box, x, y) => x >= box.x1 && x < box.x2 && y >= box.y1 && y < box.y2;

    it('covers the cast exactly once outside the body hole, and nothing inside it', () => {
        const rng = mulberry32(0x510c);
        for (let i = 0; i < 300; i++) {
            const geometry = shadowGeometry(pick(rng, [0, 1, 12, 15, 71, range(rng, 0, 200)]));
            const width = range(rng, 1, 600);
            const height = range(rng, 1, 600);
            const boxes = shadowSlices(geometry, width, height);
            // The middle the eight quads leave out is transparent in the bake: a shadow is a ring.
            const hole = {x1: boxes[0].x2, x2: boxes[1].x1, y1: boxes[0].y2, y2: boxes[2].y1};
            for (let k = 0; k < 30; k++) {
                const x = range(rng, 0, width);
                const y = range(rng, 0, height);
                const hits = boxes.filter(box => inside(box, x, y)).length;
                const context = `w ${width} h ${height} at ${x},${y} hole ${JSON.stringify(hole)}`;
                expect(hits).withContext(`cover ${context}`).toBe(inside(hole, x, y) ? 0 : 1);
            }
        }
    });

    it('stretches each edge strip from exactly one bake px', () => {
        const rng = mulberry32(0x57e7c);
        for (let i = 0; i < ITER; i++) {
            const geometry = shadowGeometry(range(rng, 0, 200));
            const width = range(rng, 1, 900);
            const height = range(rng, 1, 900);
            const boxes = shadowSlices(geometry, width, height);
            const context = `w ${width} h ${height} ${JSON.stringify(geometry)}`;
            for (const index of [4, 5, 6, 7]) {
                const box = boxes[index];
                const across = index < 6 ? (box.s2 - box.s1) * geometry.buffer : (box.t2 - box.t1) * geometry.buffer;
                expect(across).withContext(`strip ${index} ${context}`).toBeCloseTo(1, 9);
            }
        }
    });

    it('lays one span across both cuts, so the four corners agree and nothing is rescaled', () => {
        const radius = 15;
        const {corner, buffer} = shadowGeometry(radius);
        const rng = mulberry32(0x5b1a);
        // Every size, including a cast under two corners, where the grid can leave the far end short.
        for (let i = 0; i < ITER; i++) {
            const cast = {
                x: range(rng, -50, 50), y: range(rng, -50, 50),
                width: range(rng, 1, 400), height: range(rng, 1, 400),
            };
            const boxes = shadowSlices(shadowGeometry(radius), cast.width, cast.height);
            const rects = sliceRects(cast, corner);
            const context = JSON.stringify({cast});
            const first = rects[0].x2 - rects[0].x1;
            // One number for all four: a corner that showed a different amount than its mirror
            // would be a shadow that leans, and a span the UV table did not share would rescale it.
            expect(rects[1].x2 - rects[1].x1).withContext(`top right ${context}`).toBeCloseTo(first, 9);
            expect(rects[2].y2 - rects[2].y1).withContext(`bottom left ${context}`).toBeCloseTo(first, 9);
            expect(rects[3].y2 - rects[3].y1).withContext(`bottom right ${context}`).toBeCloseTo(first, 9);
            expect((boxes[0].s2 - boxes[0].s1) * buffer).withContext(`bake ${context}`).toBeCloseTo(first, 9);
            expect((boxes[0].t2 - boxes[0].t1) * buffer).withContext(`bake ${context}`).toBeCloseTo(first, 9);
        }
    });

    it('shows the whole baked corner once the cast is comfortably wider than two corners', () => {
        const radius = 15;
        const {corner} = shadowGeometry(radius);
        for (const frame of [200, 400, 900]) {
            const rects = sliceRects({x: 0.5, y: 0.5,
                width: frame + 2 * SHADOW_PAD, height: frame + 2 * SHADOW_PAD}, corner);
            for (const [index, axis] of [[0, 'x'], [1, 'x'], [2, 'y'], [3, 'y']]) {
                const span = axis === 'x' ? rects[index].x2 - rects[index].x1 : rects[index].y2 - rects[index].y1;
                expect(span).withContext(`frame ${frame} corner ${index}`)
                    .toBeCloseTo(corner, 9);
            }
        }
    });

    it('starts covering the arc at exactly two arcs of cast, and not one cast px before', () => {
        const radius = 15;
        const {corner} = shadowGeometry(radius);
        const arcReach = SHADOW_PAD + radius;
        const shows = cast => {
            const geometry = shadowGeometry(radius);
            const box = shadowSlices(geometry, cast, 400)[0];
            return (box.s2 - box.s1) * geometry.buffer;
        };
        // Every decorated frame is at least 2*radius wide, which is exactly 2*arcReach of cast.
        expect(shows(2 * arcReach)).toBeCloseTo(arcReach, 9);
        expect(shows(2 * arcReach - 1)).toBeLessThan(arcReach);
        expect(corner).toBe(arcReach + SHADOW_PAD);
    });
});

describe('property: clip settle', () => {
    const size = (width, height) => ({width, height});

    it('never spends more strikes than the budget, and never holds a spent one', () => {
        const rng = mulberry32(0x57a1);
        const read = () => size(range(rng, 0, 900), range(rng, 0, 900));
        for (let i = 0; i < ITER; i++) {
            // The window did not move and neither read matches it: the pair can never be confirmed,
            // which is the only road to the strike budget, and the one that must end.
            const win = read();
            const previous = win;
            let body = null;
            let authority = null;
            let strikes = Math.floor(range(rng, 0, INVARIANT_STRIKES + 3));
            for (let pass = 0; pass < 3; pass++) {
                const target = read();
                const actor = read();
                const settled = settleClipBody(target, actor, body, authority, win, previous,
                    BODY_SETTLE_TOLERANCE, strikes);
                strikes = settled.pairDisagreementStrikes;
                const context = JSON.stringify({target, actor, win, pass, settled});
                expect(settled.pairDisagreementStrikes).withContext(`budget ${context}`)
                    .toBeLessThanOrEqual(INVARIANT_STRIKES);
                if (settled.unsettled)
                    expect(settled.pairDisagreementStrikes).withContext(`unspent ${context}`)
                        .toBeLessThan(INVARIANT_STRIKES);
                if (settled.authority)
                    expect(settled.body).withContext(`body ${context}`).not.toBeNull();
                body = settled.body;
                authority = settled.authority;
            }
        }
    });
});

describe('property: resize strips', () => {
    const overlaps = (a, b) => Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > EPS &&
        Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > EPS;

    it('is scale-invariant: the scale gates the band, it never multiplies it', () => {
        const rng = mulberry32(0x5ca1e);
        for (let i = 0; i < ITER; i++) {
            const frame = {
                x: range(rng, -300, 300), y: range(rng, -300, 300),
                width: range(rng, 1, 1200), height: range(rng, 1, 1200),
            };
            const bounds = {x: range(rng, -400, 0), y: range(rng, -400, 0), width: range(rng, 1, 4000), height: range(rng, 1, 4000)};
            const reference = computeResizeBands({frame, bounds, scale: 1});
            for (const scale of [0.5, 1.25, 4 / 3, 1.5, 2, 3]) {
                expect(computeResizeBands({frame, bounds, scale}))
                    .withContext(`frame ${JSON.stringify(frame)} scale ${scale}`)
                    .toEqual(reference);
            }
        }
    });

    it('tiles the ring at any window size, so the 24px floor is a choice and not a limit', () => {
        for (const side of [1, 2, 8, 10, 20, 23, 24]) {
            const bands = computeResizeBands({frame: {x: 0, y: 0, width: side, height: side}, scale: 1});
            for (const region of RESIZE_BAND_REGIONS) {
                const band = bands[region];
                const context = `${side}x${side} ${region} ${JSON.stringify(band)}`;
                // Half-open edges and full-width top/bottom: no strip can collapse at any size.
                expect(band).withContext(`present ${context}`).not.toBeNull();
                expect(band.width).withContext(`width ${context}`).toBeGreaterThan(0);
                expect(band.height).withContext(`height ${context}`).toBeGreaterThan(0);
            }
        }
    });

    it('hands a click to one handler: no two strips share a point', () => {
        const rng = mulberry32(0x9705);
        for (let i = 0; i < ITER; i++) {
            const frame = {
                x: range(rng, -100, 100), y: range(rng, -100, 100),
                width: range(rng, 1, 900), height: range(rng, 1, 900),
            };
            const bounds = {x: frame.x - range(rng, 0, 50), y: frame.y - range(rng, 0, 50),
                width: range(rng, 200, 3000), height: range(rng, 200, 3000)};
            const bands = computeResizeBands({frame, bounds, scale: pick(rng, [1, 1.25, 2])});
            const present = RESIZE_BAND_REGIONS.map(region => [region, bands[region]]).filter(([, band]) => band);
            for (let a = 0; a < present.length; a++) {
                for (let b = a + 1; b < present.length; b++)
                    expect(overlaps(present[a][1], present[b][1]))
                        .withContext(`${present[a][0]}/${present[b][0]} ${JSON.stringify(frame)}`)
                        .toBeFalse();
            }
        }
    });
});

describe('property: offscreen box', () => {
    const MONITOR_SCALES = [0.5, 0.75, 1, 1.25, 4 / 3, 1.5, 1.75, 2, 2.5, 3];

    it('covers the actor on whole device px at every scale a monitor reports', () => {
        const rng = mulberry32(0x0ff5);
        for (let i = 0; i < ITER; i++) {
            const size = {width: range(rng, 1, 4000), height: range(rng, 1, 4000)};
            const scale = pick(rng, MONITOR_SCALES);
            const quad = offscreenQuad(size, scale);
            const device = offscreenDeviceExtent(size, scale);
            const context = JSON.stringify({size, scale, quad, device});
            // Clutter renders the actor at its origin, so the box may start before it and never after.
            expect(quad.offsetX).withContext(`offsetX ${context}`).toBeGreaterThanOrEqual(0);
            expect(quad.offsetY).withContext(`offsetY ${context}`).toBeGreaterThanOrEqual(0);
            expect(quad.offsetX + quad.width).withContext(`width ${context}`).toBeGreaterThanOrEqual(size.width - EPS);
            expect(quad.offsetY + quad.height).withContext(`height ${context}`).toBeGreaterThanOrEqual(size.height - EPS);
            // The FBO is allocated in whole device px; a fraction here is a resampled body.
            expect(device.width).withContext(`device width ${context}`).toBe(Math.round(device.width));
            expect(device.height).withContext(`device height ${context}`).toBe(Math.round(device.height));
            expect(device.width).withContext(`extent ${context}`).toBeCloseTo(quad.width * scale, 6);
            expect(device.height).withContext(`extent ${context}`).toBeCloseTo(quad.height * scale, 6);
        }
    });
});

const readableTarget = target => Boolean(target) &&
    Number.isFinite(target.width) && Number.isFinite(target.height) &&
    target.width > 0 && target.height > 0;

describe('property: offscreen box', () => {
    it('draws the extent and the offsets on one grid', () => {
        const rng = mulberry32(0x0ff5e7b0);
        for (let i = 0; i < ITER; i++) {
            const size = {width: range(rng, 1, 1200), height: range(rng, 1, 1200)};
            const scale = pick(rng, [...GOOD_SCALES, ...BAD_SCALES]);
            const candidates = pick(rng, [null, [1], [1.25, 2], [1, 1.5, 2, 3]]);
            const fboScale = pick(rng, [null, 1, 1.25, 2, -1, NaN]);
            const read = offscreenDeviceExtent(size, pick(rng, GOOD_SCALES));
            const target = pick(rng, [
                null,
                {width: 0, height: 0},
                read,
                {width: read.width + range(rng, 2, 40), height: read.height + range(rng, 2, 40)},
            ]);

            const box = offscreenPaintBox(size, scale, target, candidates, fboScale);
            const answer = resolveOffscreenScale(size, target, scale, candidates);
            // The grid the extent came from: the FBO's own when the read is unexplained and a
            // history names the scale it was allocated at, the box's own scale otherwise.
            const grid = readableTarget(target) && !answer.explained && isPositiveFinite(fboScale)
                ? fboScale : box.scale;
            const quad = offscreenQuad(size, grid);
            const context = JSON.stringify({size, scale, candidates, fboScale, target, box, grid});

            expect(box.offsetX).withContext(`offsetX ${context}`).toBe(quad.offsetX);
            expect(box.offsetY).withContext(`offsetY ${context}`).toBe(quad.offsetY);
            if (readableTarget(target) && (answer.explained || isPositiveFinite(fboScale)))
                expect(box.extent.width * grid).withContext(`extent ${context}`).toBeCloseTo(target.width, 6);
        }
    });
});

describe('property: offscreen scale', () => {
    it('answers with an offered scale inside the tolerance, or says the read is unexplained', () => {
        const rng = mulberry32(0x5ca1e5);
        for (let i = 0; i < ITER; i++) {
            const size = {width: range(rng, 1, 2000), height: range(rng, 1, 2000)};
            const scale = pick(rng, [...GOOD_SCALES, ...BAD_SCALES]);
            const candidates = pick(rng, [null, [], [1], [1.25, 2], [0.5, 1, 1.5, 2, 3], [NaN, -1]]);
            const read = offscreenDeviceExtent(size, pick(rng, GOOD_SCALES));
            const target = pick(rng, [
                null,
                {width: 0, height: 0},
                read,
                {width: read.width + range(rng, -3, 3), height: read.height + range(rng, -3, 3)},
            ]);
            const answer = resolveOffscreenScale(size, target, scale, candidates);
            const declared = isPositiveFinite(scale) ? scale : 1;
            const offered = Array.isArray(candidates) && candidates.length ? candidates : [declared];
            const context = JSON.stringify({size, scale, candidates, target, answer});

            // An unreadable read says nothing about the FBO, so it is not a verdict either way.
            if (!readableTarget(target)) {
                expect(answer).withContext(`unreadable ${context}`).toEqual({scale: declared, explained: true});
                continue;
            }
            if (answer.explained) {
                expect(offered).withContext(`offered ${context}`).toContain(answer.scale);
                const fit = offscreenDeviceExtent(size, answer.scale);
                const distance = Math.max(Math.abs(fit.width - target.width),
                    Math.abs(fit.height - target.height));
                expect(distance).withContext(`tolerance ${context}`)
                    .toBeLessThanOrEqual(OFFSCREEN_BOX_TOLERANCE);
            } else {
                expect(answer.scale).withContext(`fallback ${context}`).toBe(declared);
            }
        }
    });
});

describe('property: frame insets', () => {
    it('reads a frame inside a buffer at the origin back from its own insets', () => {
        const rng = mulberry32(0xf00d5);
        for (let i = 0; i < ITER; i++) {
            const buffer = {x: 0, y: 0, width: range(rng, 1, 1200), height: range(rng, 1, 1200)};
            const frame = {x: range(rng, 0, buffer.width), y: range(rng, 0, buffer.height), width: 0, height: 0};
            frame.width = Math.min(range(rng, 0.5, buffer.width), buffer.width - frame.x);
            frame.height = Math.min(range(rng, 0.5, buffer.height), buffer.height - frame.y);
            const insets = insetsFromRects(buffer, frame);
            if (!insets)
                continue;
            const back = frameFromInsets({width: buffer.width, height: buffer.height}, insets);
            const context = JSON.stringify({buffer, frame, insets, back});
            expect(back.x).withContext(`x ${context}`).toBeCloseTo(frame.x, 9);
            expect(back.y).withContext(`y ${context}`).toBeCloseTo(frame.y, 9);
            expect(back.width).withContext(`width ${context}`).toBeCloseTo(frame.width, 9);
            expect(back.height).withContext(`height ${context}`).toBeCloseTo(frame.height, 9);
        }
    });

    it('covers a 1px client border on a whole scale and reaches past it on a fractional one', () => {
        const rng = mulberry32(0xf1a7);
        for (let i = 0; i < ITER; i++) {
            const drawn = range(rng, 0.25, 4);
            const scale = Math.abs(drawn - Math.round(drawn)) <= 0.01 ? Math.round(drawn) : drawn;
            const insets = flatSafeInsets(scale);
            const cover = insets.left;
            const context = JSON.stringify({scale, insets});
            const whole = Math.abs(scale - Math.round(scale)) <= INTEGRAL_EPSILON;

            expect(insets.top).withContext(`top ${context}`).toBe(cover);
            expect(insets.right).withContext(`right ${context}`).toBe(cover);
            expect(insets.bottom).withContext(`bottom ${context}`).toBe(cover);
            expect(cover).withContext(`floor ${context}`).toBeGreaterThanOrEqual(1);
            if (whole)
                expect(cover).withContext(`whole ${context}`).toBeCloseTo(1, 9);
            else
                expect(cover).withContext(`fractional ${context}`).toBeGreaterThan(1);
            // The border's own device footprint, rounded up to the grid the cover has to reach.
            expect(cover * scale).withContext(`device ${context}`)
                .toBeGreaterThanOrEqual(Math.ceil(scale) - EPS);
        }
        // A scale that drifts from a whole number reads as that whole number, ceil and all.
        for (const [drifted, whole] of [[1.0005, 1], [0.9995, 1], [2.0004, 2]])
            expect(flatSafeInsets(drifted)).toEqual(flatSafeInsets(whole));
        for (const scale of BAD_SCALES)
            expect(flatSafeInsets(scale)).toEqual(FLAT_SAFE_INSET);
    });
});

describe('property: subpixel phase', () => {
    it('takes the bound as a phase and nothing past it as a position', () => {
        const rng = mulberry32(0x9a5e);
        for (let i = 0; i < ITER; i++) {
            const x = range(rng, -4, 4);
            const y = range(rng, -4, 4);
            const context = JSON.stringify({x, y});
            // A mirror is a mirror: neither the sign nor the axis carries meaning of its own.
            expect(isSubpixelPhase({x: -x, y: -y})).withContext(`mirror ${context}`)
                .toBe(isSubpixelPhase({x, y}));
            expect(isSubpixelPhase({x: y, y: x})).withContext(`axes ${context}`)
                .toBe(isSubpixelPhase({x, y}));
        }
        for (const value of [PHASE_MAGNITUDE_BOUND, -PHASE_MAGNITUDE_BOUND])
            expect(isSubpixelPhase({x: value, y: value})).toBeTrue();
        for (const value of [PHASE_MAGNITUDE_BOUND + 1e-9, -PHASE_MAGNITUDE_BOUND - 1e-9, NaN, Infinity])
            expect(isSubpixelPhase({x: value, y: 0})).toBeFalse();
        for (const absent of [null, undefined, {}, {x: 0}, {x: 0, y: undefined}])
            expect(isSubpixelPhase(absent)).toBeFalse();
    });
});

describe('property: surface container', () => {
    const windowWith = (frame, buffer) => ({
        get_frame_rect: () => frame,
        get_buffer_rect: () => buffer,
    });
    const child = ({x = 0, y = 0, width, height} = {}) => ({x, y, width, height});

    it('resolves to an unallocated box or to one that covers the frame at the origin', () => {
        const rng = mulberry32(0x5c0f7);
        for (let i = 0; i < ITER; i++) {
            const frame = {x: 0, y: 0, width: range(rng, 1, 900), height: range(rng, 1, 900)};
            const buffer = {
                x: 0, y: 0,
                width: frame.width + range(rng, 0, 40),
                height: frame.height + range(rng, 0, 40),
            };
            const children = [];
            const count = 2 + Math.floor(range(rng, 0, 3));
            for (let k = 0; k < count; k++) {
                const kind = pick(rng, ['exact', 'short', 'offset', 'zero', 'absent']);
                if (kind === 'exact')
                    children.push(child({width: buffer.width, height: buffer.height}));
                else if (kind === 'short')
                    children.push(child({width: frame.width - range(rng, 1, 50), height: frame.height}));
                else if (kind === 'offset')
                    children.push(child({x: range(rng, 1, 20), width: buffer.width, height: buffer.height}));
                else if (kind === 'zero')
                    children.push(child({width: 0, height: 0}));
                else
                    children.push(child());
            }

            const resolved = getSurfaceContainer({get_children: () => children},
                windowWith(frame, buffer), null);
            if (!resolved)
                continue;
            const context = JSON.stringify({frame, buffer, children, resolved});
            // An unallocated box is a wait, not an answer, so it carries no geometry to check.
            if (isUnallocatedSurfaceBox(resolved))
                continue;
            expect(coversWindowFrame(resolved, frame)).withContext(`cover ${context}`).toBeTrue();
            expect(resolved.width).withContext(`buffer width ${context}`).toBeCloseTo(buffer.width, 6);
            expect(resolved.height).withContext(`buffer height ${context}`).toBeCloseTo(buffer.height, 6);
            expect(Math.abs(resolved.x ?? 0)).withContext(`origin x ${context}`).toBeLessThanOrEqual(1e-6);
            expect(Math.abs(resolved.y ?? 0)).withContext(`origin y ${context}`).toBeLessThanOrEqual(1e-6);
        }
    });

    it('takes the only child without asking it for a geometry', () => {
        const frame = {x: 0, y: 0, width: 500, height: 400};
        const only = child({width: 10, height: 10});
        expect(getSurfaceContainer({get_children: () => [only]}, windowWith(frame, frame), null)).toBe(only);
    });
});

describe('property: clip gates', () => {
    it('reads an unknown area as unknown, so a failed read never turns the clip off', () => {
        for (const hasArea of [true, false, null, undefined]) {
            for (const wanted of [true, false, undefined]) {
                for (const suspended of [true, false]) {
                    const context = JSON.stringify({wanted, hasArea, suspended});
                    // An absent `wanted` is the default, which is that the clip is wanted.
                    const wants = wanted === undefined ? true : wanted;
                    expect(clipShouldRun({wanted, hasArea, suspended})).withContext(context)
                        .toBe(wants && hasArea !== false && !suspended);
                }
            }
        }
        // The read itself: a missing actor is null rather than a false, and a sub-pixel axis paints.
        expect(hasOffscreenArea(null)).toBeNull();
        expect(hasOffscreenArea()).toBeNull();
        expect(hasOffscreenArea({width: 0, height: 10})).toBeFalse();
        expect(hasOffscreenArea({width: 10, height: 0.5})).toBeTrue();
    });
});

describe('property: settle convergence', () => {
    it('settles a world that stops moving within three passes, and a hold keeps the drawn body', () => {
        const rng = mulberry32(0x5e77);
        for (let i = 0; i < ITER; i++) {
            const read = () => ({width: Math.round(range(rng, 0, 400)), height: Math.round(range(rng, 0, 400))});
            const target = read();
            const actor = read();
            const win = read();
            let body = pick(rng, [null, read()]);
            let authority = pick(rng, [null, read()]);
            let windowSize = read();
            let strikes = Math.floor(range(rng, 0, INVARIANT_STRIKES + 2));
            const start = {target, actor, win, body, authority, windowSize, strikes};
            const history = [];

            for (let pass = 1; pass <= 6; pass++) {
                const settled = settleClipBody(target, actor, body, authority, win, windowSize,
                    BODY_SETTLE_TOLERANCE, strikes);
                const context = JSON.stringify({...start, pass, settled});
                // A hold exists to keep the cut where it was, so it may not move the body.
                if (settled.unsettled && body && body.width > 0 && body.height > 0)
                    expect(settled.body).withContext(`hold ${context}`).toEqual(body);
                history.push({unsettled: settled.unsettled, body: settled.body});
                body = settled.body;
                authority = settled.authority;
                windowSize = win;
                strikes = settled.pairDisagreementStrikes;
            }

            // The first pass from which every later one settles the same body.
            let sticky = null;
            for (let i = 0; i < history.length && sticky === null; i++) {
                const rest = history.slice(i);
                if (rest.every(entry => !entry.unsettled &&
                    JSON.stringify(entry.body) === JSON.stringify(rest[0].body)))
                    sticky = i + 1;
            }
            const context = JSON.stringify({start, history, sticky});
            expect(sticky).withContext(context).not.toBeNull();
            expect(sticky).withContext(context).toBeLessThanOrEqual(3);
        }
    });
});

describe('property: settle reference', () => {
    it('lets no declared ring reach the verdict', () => {
        const rng = mulberry32(0x51c6);
        for (let i = 0; i < ITER; i++) {
            const frame = {width: Math.round(range(rng, 40, 900)), height: Math.round(range(rng, 40, 900))};
            const ring = Math.round(range(rng, 0, 40));
            const buffer = {width: frame.width + 2 * ring, height: frame.height + 2 * ring};
            const prevFrame = {width: frame.width + Math.round(range(rng, -3, 3)), height: frame.height};
            const prevBuffer = {width: prevFrame.width + 2 * ring, height: prevFrame.height + 2 * ring};
            const actor = {width: buffer.width + Math.round(range(rng, -3, 3)), height: buffer.height};
            const prevBody = pick(rng, [null, {...buffer}]);
            const prevAuthority = pick(rng, [null, {...buffer}]);
            const strikes = Math.floor(range(rng, 0, INVARIANT_STRIKES + 2));

            // The same reads twice: once through a window that declares a ring, once through one
            // that does not. Only the reference differs, so a ring that reaches the verdict shows.
            const ringed = settleClipBody(buffer, actor, prevBody, prevAuthority,
                windowSizeFrom(frame, buffer), windowSizeFrom(prevFrame, prevBuffer),
                BODY_SETTLE_TOLERANCE, strikes);
            const plain = settleClipBody(buffer, actor, prevBody, prevAuthority,
                buffer, prevBuffer, BODY_SETTLE_TOLERANCE, strikes);
            const context = JSON.stringify({frame, ring, buffer, actor, prevBody, prevAuthority,
                strikes, ringed, plain});
            expect(ringed).withContext(context).toEqual(plain);
        }
    });
});

describe('property: corner radius', () => {
    it('never hands the shader a radius the frame cannot hold', () => {
        const rng = mulberry32(0x9ad1);
        for (let i = 0; i < ITER; i++) {
            const frame = {width: range(rng, 0.5, 900), height: range(rng, 0.5, 900)};
            const radius = pick(rng, [0, 15, 30, range(rng, -20, 200), NaN, Infinity]);
            const effective = effectiveCornerRadius(radius, frame);
            const context = JSON.stringify({frame, radius, effective});

            expect(effective).withContext(`floor ${context}`).toBeGreaterThanOrEqual(0);
            expect(effective).withContext(`bound ${context}`)
                .toBeLessThanOrEqual(Math.min(frame.width, frame.height) / 2 + EPS);
            if (Number.isFinite(radius) && radius > 0)
                expect(effective).withContext(`wanted ${context}`).toBeLessThanOrEqual(radius);
        }
    });
});

describe('property: preview shadow box', () => {
    // Each axis falls back on its own, so a container that answers one extent and not the other
    // takes the answered side from it and the unanswered one from the incoming box.
    it('falls back per axis when the container answers only one extent', () => {
        const incoming = {width: 999, height: 888};
        const cases = [
            [{width: 400, height: -Infinity}, {width: 400, height: 888}],
            [{width: -Infinity, height: 300}, {width: 999, height: 300}],
            [{width: 0, height: 300}, {width: 999, height: 300}],
            [{width: 400, height: NaN}, {width: 400, height: 888}],
        ];
        for (const [container, want] of cases) {
            const box = previewShadowBox(container, incoming, 1000);
            const context = JSON.stringify({container, incoming, box});
            expect({width: box.width, height: box.height}).withContext(context).toEqual(want);
        }
    });

    it('scales the pad from the thumbnail box, never from one that already carries a pad', () => {
        const rng = mulberry32(0x9ad2);
        for (let i = 0; i < ITER; i++) {
            const thumbnail = {width: range(rng, 1, 900), height: range(rng, 1, 900)};
            const windowWidth = pick(rng, [range(rng, 1, 2000), 0, -5, NaN]);
            // The clone's own box, which Clutter always hands allocated: the thumbnail grown by the
            // pad its source already carried.
            const incoming = pick(rng, [
                {width: thumbnail.width + range(rng, 0, 120), height: thumbnail.height + range(rng, 0, 120)},
                {...thumbnail},
                {width: 1, height: 1},
            ]);
            const container = pick(rng, [thumbnail, null, {width: -Infinity, height: -Infinity}]);
            const allocated = Boolean(container) && Number.isFinite(container.width) && container.width > 0 &&
                Number.isFinite(container.height) && container.height > 0;
            const box = previewShadowBox(container, incoming, windowWidth);
            const context = JSON.stringify({thumbnail, incoming, container, windowWidth, box});

            const reference = Number.isFinite(windowWidth) && windowWidth > 0 ? windowWidth : 1;
            expect(box.pad).withContext(`pad ${context}`).toBeGreaterThanOrEqual(0);
            expect(box.pad).withContext(`pad ${context}`).toBeCloseTo(SHADOW_PAD * box.width / reference, 9);
            expect(box.width).withContext(`width ${context}`)
                .toBe(allocated ? thumbnail.width : incoming.width);
            expect(box.height).withContext(`height ${context}`)
                .toBe(allocated ? thumbnail.height : incoming.height);
            // An allocated container is the whole story: the clone's own box cannot reach the pad.
            if (allocated)
                expect(previewShadowBox(container, {width: 1, height: 1}, windowWidth))
                    .withContext(`incoming is inert ${context}`).toEqual(box);
        }
    });
});

describe('property: shadow fade', () => {
    const EASING = [0.25, 0.1, 0.25, 1];
    // A fade that starts at zero never advances, because zero is what says no fade is running.
    const EPOCH = 1000;

    it('carries a re-entry on the side it keeps, at the weight that side already had', () => {
        const rng = mulberry32(0xfa5e);
        for (let i = 0; i < ITER; i++) {
            let state = createFadeState({durationMs: 200, easing: EASING});
            state = transitionFadeStyle(state, {radius: 15}, {animate: false, nowMs: EPOCH});
            state = transitionFadeStyle(state, {radius: 0}, {animate: true, nowMs: EPOCH});
            const at = EPOCH + range(rng, 0, 200);
            state = advanceFadeState(state, at).state;
            const before = {
                incoming: computeFadeWeights(state.progress).incoming,
                outgoing: state.outgoing
                    ? computeFadeWeights(state.progress, state.outgoing.weight).outgoing : 0,
            };

            const next = transitionFadeStyle(state, {radius: 8}, {animate: true, nowMs: at});
            const context = JSON.stringify({at, state, before, next});
            expect(next.progress).withContext(`restart ${context}`).toBe(0);
            expect(next.outgoing).withContext(`kept ${context}`).not.toBeNull();
            const kept = next.outgoing.style === state.style ? before.incoming : before.outgoing;
            expect(next.outgoing.weight).withContext(`weight ${context}`).toBeCloseTo(kept, 9);
            expect(next.outgoing.weight).withContext(`ceiling ${context}`)
                .toBeLessThanOrEqual(Math.max(before.incoming, before.outgoing) + EPS);
        }
    });

    it('ends the fade at full weight once the duration has passed', () => {
        const rng = mulberry32(0xfa5e2);
        for (let i = 0; i < ITER; i++) {
            let state = createFadeState({durationMs: 200, easing: EASING});
            state = transitionFadeStyle(state, {radius: 15}, {animate: false, nowMs: EPOCH});
            state = transitionFadeStyle(state, {radius: 0}, {animate: true, nowMs: EPOCH});
            const {state: done, running} = advanceFadeState(state, EPOCH + range(rng, 200, 500));
            expect(running).toBeFalse();
            expect(done.progress).toBe(1);
            expect(done.outgoing).toBeNull();
        }
    });
});

describe('property: press intent', () => {
    it('answers every press, and a press that raises never moves the window', () => {
        for (let state = 0; state < 16; state++) {
            for (let grabMods = 0; grabMods < 16; grabMods++) {
                for (const raiseOnClick of [true, false]) {
                    for (const allowsResize of [true, false]) {
                        for (const allowsMove of [true, false]) {
                            const input = {state, grabMods, raiseOnClick, allowsResize, allowsMove};
                            const intent = pressIntent(input);
                            const context = JSON.stringify({input, intent});
                            const unmodified = (state & grabMods) === 0;

                            expect(['resize', 'move', null]).withContext(`grab ${context}`)
                                .toContain(intent.grab);
                            expect(typeof intent.raise).withContext(`raise ${context}`).toBe('boolean');
                            if (intent.raise)
                                expect(intent.grab).withContext(`raise and grab ${context}`).not.toBe('move');
                            if (unmodified && allowsResize)
                                expect(intent.grab).withContext(`resize ${context}`).toBe('resize');
                            if (!unmodified && (state & grabMods) === grabMods && allowsMove)
                                expect(intent.grab).withContext(`move ${context}`).toBe('move');
                        }
                    }
                }
            }
        }
    });
});


describe('property: shared body mask residue', () => {
    const BODY_SCALES = [1, 5 / 4, 4 / 3, 3 / 2, 7 / 4, 2];
    const DENOMINATORS = new Map([[1, 1], [5 / 4, 4], [4 / 3, 3], [3 / 2, 2], [7 / 4, 4], [2, 1]]);
    const MONITOR_SCALE_4_3 = 1.3333333730697632;
    const ASYMMETRIC_INSETS = [
        {left: 0, top: 0, right: 0, bottom: 0},
        {left: 9, top: 8, right: 9, bottom: 10},
        {left: 26, top: 23, right: 26, bottom: 29},
        {left: 1.5, top: 2.25, right: 3.75, bottom: 0.5},
    ];

    function bodyMaskRect(bodySize, insets, scale) {
        const cast = shadowCastRectForBody(bodySize, insets, scale);
        return {
            x: cast.x + SHADOW_PAD,
            y: cast.y + SHADOW_PAD,
            width: cast.width - SHADOW_PAD * 2,
            height: cast.height - SHADOW_PAD * 2,
        };
    }

    function phasesFor(scale) {
        const phases = [];
        const add = (x, y) => {
            if (!phases.some(p => Math.abs(p.x - x) < 1e-9 && Math.abs(p.y - y) < 1e-9))
                phases.push({x, y});
        };
        add(0, 0);
        for (const step of [-1, -0.5, 0.5, 1])
            add(step / scale, -step / scale);
        for (const rel of [0, 1, 2, 3]) {
            const snap = Math.round(rel * scale) / scale - rel;
            add(snap, rel % 2 === 0 ? snap : -snap);
        }
        return phases;
    }

    function expectSharedEdges(clip, mask, phase, scale, context) {
        const origin = {x: -SHADOW_PAD + phase.x, y: -SHADOW_PAD + phase.y};
        const clipEdges = {
            left: clip.x * scale,
            top: clip.y * scale,
            right: (clip.x + clip.width) * scale,
            bottom: (clip.y + clip.height) * scale,
        };
        const shadowEdges = {
            left: (origin.x + mask.x) * scale,
            top: (origin.y + mask.y) * scale,
            right: (origin.x + mask.x + mask.width) * scale,
            bottom: (origin.y + mask.y + mask.height) * scale,
        };
        expect(mask.width).withContext(`mask width ${context}`).toBeCloseTo(clip.width, 9);
        expect(mask.height).withContext(`mask height ${context}`).toBeCloseTo(clip.height, 9);
        for (const edge of ['left', 'top', 'right', 'bottom'])
            expect(Math.abs(clipEdges[edge] - shadowEdges[edge]))
                .withContext(`${edge} ${context}`).toBeLessThanOrEqual(1e-6);
    }

    function expectComplementarity(mask, scale, context) {
        const half = {width: mask.width / 2, height: mask.height / 2};
        const probes = [
            {x: 0, y: 0},
            {x: half.width - Math.min(15, half.width), y: half.height - Math.min(15, half.height)},
            {x: half.width - 0.25, y: half.height - 0.25},
            {x: half.width + 0.5, y: 0},
        ];
        for (const probe of probes) {
            const m = roundedMaskAt(probe, half, 15, scale);
            expect(m.keep + m.mask).withContext(`sum ${context}`).toBeCloseTo(1, 12);
            if (m.isCorner)
                expect(m.keep).withContext(`corner keep ${context}`).toBeCloseTo(m.cornerKeep, 12);
            else
                expect(m.mask).withContext(`straight mask ${context}`).toBe(1 - m.inSquare);
        }
    }

    it('keeps clip device edges on the shadow cast-local body mask across residues, insets and phases', () => {
        for (const scale of BODY_SCALES) {
            const denom = DENOMINATORS.get(scale);
            const insetsCases = [...ASYMMETRIC_INSETS, flatSafeInsets(scale)];
            const widths = Array.from({length: denom}, (_, r) => 400 + r);
            const heights = Array.from({length: denom}, (_, r) => 300 + r);
            const phases = phasesFor(scale);
            for (const width of widths) {
                for (const height of heights) {
                    const body = {width, height};
                    for (const insets of insetsCases) {
                        const mask = bodyMaskRect(body, insets, scale);
                        for (const phase of phases) {
                            const clip = clipFrameFor(body, insets, scale, phase);
                            const context = JSON.stringify({body, insets, scale, phase});
                            expectSharedEdges(clip, mask, phase, scale, context);
                        }
                        expectComplementarity(mask, scale, JSON.stringify({body, insets, scale}));
                    }
                }
            }
        }
    });

    it('keeps the WeChat 1119x653 4/3 paint-volume stride on the body mask', () => {
        const body = {width: 1119, height: 653};
        const paintSize = {x: 0, y: 0, width: 1119, height: 653.2500610351562};
        const insets = {left: 9, top: 8, right: 9, bottom: 10};
        const phase = {x: 0.25, y: -0.25};
        expect(Math.ceil(paintSize.height + 0.75)).toBeGreaterThan(Math.ceil(body.height + 0.75));
        const bodyQuad = offscreenQuad(body, MONITOR_SCALE_4_3);
        const paintQuad = offscreenQuad(paintSize, MONITOR_SCALE_4_3);
        expect(Math.abs(bodyQuad.offsetY - paintQuad.offsetY)).toBeGreaterThan(0.5);
        expect(paintQuad.offsetY).toBeCloseTo(1.5, 6);

        const plan = paintPlan({
            targetSize: body,
            windowActorSize: body,
            windowSize: body,
            paintBox: paintSize,
            scale: MONITOR_SCALE_4_3,
            insets,
            phase,
            candidates: null,
            fbo: null,
            radius: 15,
        });
        expect(plan.suspend).toBeNull();
        const clip = clipFrameFor(body, insets, MONITOR_SCALE_4_3, phase);
        expect(plan.frame.x).toBeCloseTo(clip.x, 9);
        expect(plan.frame.y).toBeCloseTo(clip.y, 9);
        expect(plan.frame.width).toBeCloseTo(clip.width, 9);
        expect(plan.frame.height).toBeCloseTo(clip.height, 9);
        expect(plan.box.extent.height).toBeCloseTo(657, 4);
        expect(plan.box.offsetY).toBeCloseTo(1.5, 6);
        expectSharedEdges(plan.frame, bodyMaskRect(body, insets, MONITOR_SCALE_4_3),
            phase, MONITOR_SCALE_4_3, 'wechat');
        expectComplementarity(bodyMaskRect(body, insets, MONITOR_SCALE_4_3),
            MONITOR_SCALE_4_3, 'wechat');
    });

    it('keeps the body mask fixed while paint-volume strides cross ceil(h + 0.75)', () => {
        const strides = [0, 0.25 - 1e-4, 0.25, 0.25 + 1e-4, 1 / 3, 0.5, 0.75];
        for (const scale of BODY_SCALES) {
            const denom = DENOMINATORS.get(scale);
            const insets = ASYMMETRIC_INSETS[1];
            const widths = Array.from({length: denom}, (_, r) => 400 + r);
            const heights = Array.from({length: denom}, (_, r) => 300 + r);
            for (const width of widths) {
                for (const height of heights) {
                    const body = {width, height};
                    const mask = bodyMaskRect(body, insets, scale);
                    const clip = clipFrameFor(body, insets, scale, ZERO_PHASE);
                    for (const stride of strides) {
                        const paintSize = {x: 0, y: 0, width: width + stride, height: height + stride};
                        const plan = paintPlan({
                            targetSize: body,
                            windowActorSize: body,
                            windowSize: body,
                            paintBox: paintSize,
                            scale,
                            insets,
                            phase: ZERO_PHASE,
                            candidates: null,
                            fbo: null,
                            radius: 15,
                        });
                        const context = JSON.stringify({body, paintSize, scale, stride});
                        expect(plan.suspend).withContext(`suspend ${context}`).toBeNull();
                        expect(plan.frame.x).withContext(`frame x ${context}`).toBeCloseTo(clip.x, 9);
                        expect(plan.frame.y).withContext(`frame y ${context}`).toBeCloseTo(clip.y, 9);
                        expect(plan.frame.width).withContext(`frame width ${context}`).toBeCloseTo(clip.width, 9);
                        expect(plan.frame.height).withContext(`frame height ${context}`).toBeCloseTo(clip.height, 9);
                        const quad = offscreenQuad(paintSize, scale);
                        expect(plan.box.extent.width).withContext(`box width ${context}`).toBeCloseTo(quad.width, 9);
                        expect(plan.box.extent.height).withContext(`box height ${context}`).toBeCloseTo(quad.height, 9);
                        expect(plan.box.offsetX).withContext(`box offset x ${context}`).toBeCloseTo(quad.offsetX, 9);
                        expect(plan.box.offsetY).withContext(`box offset y ${context}`).toBeCloseTo(quad.offsetY, 9);
                        expectSharedEdges(plan.frame, mask, ZERO_PHASE, scale, context);
                    }
                    const below = offscreenQuad({width, height: height + 0.25 - 1e-4}, scale);
                    const above = offscreenQuad({width, height: height + 0.25 + 1e-4}, scale);
                    expect(Math.abs(above.offsetY - below.offsetY))
                        .withContext(`ceil crossing ${scale} ${width}x${height}`).toBeGreaterThan(0);
                }
            }
        }
    });

    it('pins the Telegram asymmetric-inset 4/3 case to the shared device edges', () => {
        const body = {width: 1137, height: 692};
        const insets = {left: 9, top: 8, right: 9, bottom: 10};
        const mask = bodyMaskRect(body, insets, MONITOR_SCALE_4_3);
        const clip = clipFrameFor(body, insets, MONITOR_SCALE_4_3, ZERO_PHASE);
        expectSharedEdges(clip, mask, ZERO_PHASE, MONITOR_SCALE_4_3, 'telegram');
        expect(Math.round(clip.x * MONITOR_SCALE_4_3)).toBe(12);
        expect(Math.round(clip.y * MONITOR_SCALE_4_3)).toBe(11);
        expect(Math.round((clip.x + clip.width) * MONITOR_SCALE_4_3)).toBe(1504);
        expect(Math.round((clip.y + clip.height) * MONITOR_SCALE_4_3)).toBe(909);
        expectComplementarity(mask, MONITOR_SCALE_4_3, 'telegram');
    });
});
