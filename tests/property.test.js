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
    snapSliceBoxesInto,
    snapSliceRects,
    ZERO_PHASE,
} from '../src/lib/snap.js';
import {SNAP_EPSILON, SnapDirection} from '../src/platform/numeric.js';
import {frameFromInsets, insetsFromRects} from '../src/lib/frame.js';
import {shadowGeometry, shadowLayoutPosition, shadowSlices, SHADOW_PAD} from '../src/effects/shadowGeometry.js';

import {SHADOW_BAKE_EXTRA} from '../src/lib/shadowBake.js';
import {offscreenDeviceExtent, offscreenQuad} from '../src/lib/offscreenBox.js';
import {BODY_SETTLE_TOLERANCE, settleClipBody} from '../src/effects/clipParams.js';
import {INVARIANT_STRIKES} from '../src/lib/diagnosticInvariants.js';
import {
    RESIZE_BAND,
    RESIZE_BAND_REGIONS,
    computeResizeBands,
    edgeForPoint,
    normalizeConstrainedEdges,
} from '../src/lib/resizeBand.js';
import {buildRuleKey, kindFromSpecifier, parseRuleKey} from '../src/lib/rules.js';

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

    it('keeps all 8 slice boxes ordered and finite for any cast, corner and scale', () => {
        const rng = mulberry32(0xc0ffee);
        for (let i = 0; i < ITER; i++) {
            const cast = {
                x: range(rng, -300, 300),
                y: range(rng, -300, 300),
                width: range(rng, -50, 900),
                height: range(rng, -50, 900),
            };
            const corner = range(rng, 0, 150);
            const scale = pick(rng, [...GOOD_SCALES, ...BAD_SCALES]);
            const boxes = Array.from({length: 8}, makeBox);

            snapSliceBoxesInto(boxes, cast, corner, scale);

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
            const rects = snapSliceRects(cast, corner, pick(rng, GOOD_SCALES));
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
            const scale = pick(rng, GOOD_SCALES);
            const boxes = shadowSlices(shadowGeometry(radius), cast.width, cast.height);
            const rects = snapSliceRects(cast, corner, scale);
            const context = JSON.stringify({cast, scale});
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
            for (const scale of [1, 1.25, 4 / 3, 1.5, 1.75, 2, 3]) {
                const rects = snapSliceRects({x: 0.5, y: 0.5,
                    width: frame + 2 * SHADOW_PAD, height: frame + 2 * SHADOW_PAD}, corner, scale);
                for (const [index, axis] of [[0, 'x'], [1, 'x'], [2, 'y'], [3, 'y']]) {
                    const span = axis === 'x' ? rects[index].x2 - rects[index].x1 : rects[index].y2 - rects[index].y1;
                    expect(span).withContext(`frame ${frame} scale ${scale} corner ${index}`)
                        .toBeCloseTo(corner, 9);
                }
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
