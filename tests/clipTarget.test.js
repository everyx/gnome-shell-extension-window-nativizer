/**
 * clipTarget unit tests: resolving clip target actor across native and foreign-injected windows (jasmine-gjs).
 * Run: pnpm test
 */

import {WindowClientType} from '../src/lib/mutterRules.generated.js';
import {isPaintableFrame, paintPlan} from '../src/effects/clipParams.js';
import {FLAT_SAFE_INSET} from '../src/lib/frame.js';
import {
    getX11SurfaceChild,
    isIntegerAlignedSurfaceBox,
    resolveClipPhase,
    resolveClipTarget,
} from '../src/lib/clipTarget.js';
import {
    coversWindowFrame,
    isForeignWidget,
    isCompatibleSurfaceGeometry,
} from '../src/platform/surfaceContainer.js';

const CLIP_SCALE = 1.25;

/**
 * Installs a one-monitor display at `scale` for the callback, so the subpixel phase
 * getWindowSubpixelOffset resolves is a known number.
 * @param {number} scale
 * @param {Function} run
 * @returns {*} The callback's return value
 */
function withDisplay(scale, run) {
    const original = globalThis.global;
    globalThis.global = {
        display: {
            get_n_monitors: () => 1,
            get_monitor_scale: () => scale,
            get_monitor_geometry: () => ({x: 0, y: 0, width: 1920, height: 1080}),
        },
    };
    try {
        return run();
    } finally {
        globalThis.global = original;
    }
}

/**
 * A Wayland window whose surface container sits at local (0,0) so it is geometry-compatible by
 * default; the phase then comes from the window actor's stage position.
 * @param {{actorX?: number, container?: object, children?: Array<object>}} [options]
 * @returns {object}
 */
function phaseWindow({actorX = 0, container = {x: 0, y: 0, width: 500, height: 400}, children} = {}) {
    const actor = {x: actorX, y: 0, get_children: () => children ?? [container]};
    return {
        get_client_type: () => WindowClientType.WAYLAND,
        get_buffer_rect: () => ({x: 0, y: 0, width: 500, height: 400}),
        get_frame_rect: () => ({x: 0, y: 0, width: 500, height: 400}),
        get_compositor_private: () => actor,
    };
}

class MockStWidget {
    constructor(name = 'BlurActor') {
        this.name = name;
    }
}

class MockSurfaceActor {
    constructor(name = 'MetaSurfaceActor', {x = 0, y = 0, width = 500, height = 400} = {}) {
        this.name = name;
        this.x = x;
        this.y = y;
        this.width = width;
        this.height = height;
    }
}

const mockSt = {
    Widget: MockStWidget,
};

function createMockActor({children = []} = {}) {
    return {
        name: 'MetaWindowActor',
        get_first_child: () => children[0] ?? null,
        get_children: () => children,
    };
}

function createMockWindow({clientType = WindowClientType.WAYLAND, buffer = {x: 0, y: 0, width: 500, height: 400},
    frame = {x: 0, y: 0, width: buffer.width, height: buffer.height}} = {}) {
    return {
        get_client_type: () => clientType,
        get_buffer_rect: () => buffer,
        get_frame_rect: () => frame,
    };
}

describe('clipTarget', () => {
    describe('isForeignWidget', () => {
        it('returns false for null, undefined, or regular actors', () => {
            expect(isForeignWidget(null, mockSt)).toBe(false);
            expect(isForeignWidget(undefined, mockSt)).toBe(false);
            expect(isForeignWidget(new MockSurfaceActor(), mockSt)).toBe(false);
            expect(isForeignWidget({constructor: {name: 'MetaSurfaceActorWayland'}}, mockSt)).toBe(false);
        });

        it('detects MockStWidget instance via St namespace', () => {
            const widget = new MockStWidget();
            expect(isForeignWidget(widget, mockSt)).toBe(true);
        });

        it('detects widget via constructor name heuristic', () => {
            const stWidget = {constructor: {name: 'St_Widget'}};
            const stBin = {constructor: {name: 'StWidget'}};
            expect(isForeignWidget(stWidget)).toBe(true);
            expect(isForeignWidget(stBin)).toBe(true);
        });
    });

    describe('isIntegerAlignedSurfaceBox', () => {
        it('accepts integer boxes and rejects fractional or missing ones', () => {
            expect(isIntegerAlignedSurfaceBox({width: 500, height: 400})).toBe(true);
            expect(isIntegerAlignedSurfaceBox({width: 500.4, height: 400})).toBe(false);
            expect(isIntegerAlignedSurfaceBox({width: 500, height: 400.5})).toBe(false);
            expect(isIntegerAlignedSurfaceBox(null)).toBe(false);
            expect(isIntegerAlignedSurfaceBox({})).toBe(false);
        });
    });

    describe('coversWindowFrame', () => {
        it('accepts a size at or above the frame and rejects one below it', () => {
            const frame = {width: 900, height: 639};
            expect(coversWindowFrame({width: 900, height: 639}, frame)).toBeTrue();
            expect(coversWindowFrame({width: 928, height: 668}, frame)).toBeTrue();
            expect(coversWindowFrame({width: 29, height: 69}, frame)).toBeFalse();
            expect(coversWindowFrame({width: 900, height: 600}, frame)).toBeFalse();
        });

        it('rejects anything it cannot read on either side', () => {
            const frame = {width: 900, height: 639};
            expect(coversWindowFrame(null, frame)).toBeFalse();
            expect(coversWindowFrame({width: 900, height: 639}, null)).toBeFalse();
            expect(coversWindowFrame({width: 0, height: 0}, frame)).toBeFalse();
            expect(coversWindowFrame({width: 900, height: 639}, {width: 0, height: 0})).toBeFalse();
            // A frame read that only half landed is not a witness, and must not pass one axis for free.
            expect(coversWindowFrame({width: 900, height: 639}, {width: 900, height: 0})).toBeFalse();
        });
    });

    describe('isCompatibleSurfaceGeometry', () => {
        const win = createMockWindow({buffer: {x: 100, y: 100, width: 500, height: 400}});
        it('accepts candidate starting at (0, 0) matching buffer width and height', () => {
            const candidate = {x: 0, y: 0, width: 500, height: 400};
            expect(isCompatibleSurfaceGeometry(candidate, win)).toBe(true);
        });

        it('rejects a fractional x origin that would round to zero', () => {
            // 0.4 logical px is half a physical pixel at 1.25x: near zero is not zero here.
            const candidate = {x: 0.4, y: 0, width: 500, height: 400};
            expect(isCompatibleSurfaceGeometry(candidate, win)).toBe(false);
        });

        it('rejects a fractional negative y origin that would round to zero', () => {
            const candidate = {x: 0, y: -0.4, width: 500, height: 400};
            expect(isCompatibleSurfaceGeometry(candidate, win)).toBe(false);
        });

        it('still accepts float residue at the origin', () => {
            const candidate = {x: 1e-7, y: -1e-7, width: 500, height: 400};
            expect(isCompatibleSurfaceGeometry(candidate, win)).toBe(true);
        });

        it('rejects candidate with non-zero local origin offset', () => {
            const candidate = {x: 10, y: 0, width: 500, height: 400};
            expect(isCompatibleSurfaceGeometry(candidate, win)).toBe(false);
        });

        it('rejects candidate with mismatched dimensions', () => {
            const candidateWrongWidth = {x: 0, y: 0, width: 480, height: 400};
            const candidateWrongHeight = {x: 0, y: 0, width: 500, height: 380};
            expect(isCompatibleSurfaceGeometry(candidateWrongWidth, win)).toBe(false);
            expect(isCompatibleSurfaceGeometry(candidateWrongHeight, win)).toBe(false);
        });

        it('rejects candidate with unallocated dimensions (width/height 0)', () => {
            // The resolver defers this separately; the geometry check itself must not accept a box
            // it cannot verify.
            const candidateUnallocated = {x: 0, y: 0, width: 0, height: 0};
            expect(isCompatibleSurfaceGeometry(candidateUnallocated, win)).toBe(false);
        });

        it('rejects candidate when window buffer cannot be queried', () => {
            const winNoBuffer = {get_buffer_rect: () => null};
            const candidate = {x: 0, y: 0, width: 500, height: 400};
            expect(isCompatibleSurfaceGeometry(candidate, winNoBuffer)).toBe(false);
        });

        it('accepts a client-decorated container that is larger than its frame', () => {
            // A GTK window's buffer carries the shadow margins, so the surface is bigger than the frame.
            const win = createMockWindow({
                buffer: {x: 0, y: 0, width: 928, height: 668},
                frame: {x: 0, y: 0, width: 900, height: 639},
            });
            expect(isCompatibleSurfaceGeometry({x: 0, y: 0, width: 928, height: 668}, win)).toBeTrue();
        });

        it('rejects a container smaller than the frame even when the buffer agrees with it', () => {
            // Measured on shell 50: a just-mapped surface container read 29x69 and `get_buffer_rect()`
            // answered the same 29x69 for a window whose frame was already 900x639, so a check that
            // compares the container against the buffer alone confirmed it.
            const win = createMockWindow({
                buffer: {x: 0, y: 0, width: 29, height: 69},
                frame: {x: 0, y: 0, width: 900, height: 639},
            });
            expect(isCompatibleSurfaceGeometry({x: 0, y: 0, width: 29, height: 69}, win)).toBeFalse();
        });

        it('rejects candidate when the frame cannot be queried', () => {
            const winNoFrame = {get_buffer_rect: () => ({x: 0, y: 0, width: 500, height: 400}),
                get_frame_rect: () => null};
            expect(isCompatibleSurfaceGeometry({x: 0, y: 0, width: 500, height: 400}, winNoFrame)).toBeFalse();
        });
    });

    describe('resolveClipTarget', () => {
        it('returns null if actor is missing', () => {
            const win = createMockWindow();
            expect(resolveClipTarget(win, null, mockSt)).toBeNull();
        });

        describe('a container the caller already read', () => {
            it('decides about it without reading the actor tree again', () => {
                const win = createMockWindow({clientType: WindowClientType.WAYLAND});
                const surface = new MockSurfaceActor();
                // The tree would answer with a *different*, incompatible child, so a second read would
                // change the decision. The supplied container must be the one that decides.
                const other = new MockSurfaceActor('MetaSurfaceContainerActorWayland',
                    {x: 40, y: 40, width: 10, height: 10});
                let reads = 0;
                const actor = {
                    ...createMockActor({children: [other]}),
                    get_children: () => {
                        reads++;
                        return [other];
                    },
                };

                expect(resolveClipTarget(win, actor, mockSt, surface))
                    .toEqual({actor: surface, phaseInTransform: true});
                expect(reads).toBe(0);
            });

            it('still defers on an unallocated container it was handed', () => {
                const win = createMockWindow({clientType: WindowClientType.WAYLAND});
                const unallocated = new MockSurfaceActor('MetaSurfaceContainerActorWayland',
                    {x: 0, y: 0, width: 0, height: 0});
                const actor = createMockActor({children: [unallocated]});

                expect(resolveClipTarget(win, actor, mockSt, unallocated)).toEqual({defer: true});
            });
        });

        describe('Wayland surface container target (keeps the subpixel phase out of the FBO)', () => {
            it('returns the surface container, whose own transform carries the phase', () => {
                const win = createMockWindow({clientType: WindowClientType.WAYLAND});
                const surface = new MockSurfaceActor();
                const actor = createMockActor({children: [surface]});

                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor: surface, phaseInTransform: true});
            });

            it('falls back to the window actor when the container geometry is incompatible', () => {
                const win = createMockWindow({clientType: WindowClientType.WAYLAND, buffer: {width: 500, height: 400}});
                const surfaceWithOffset = new MockSurfaceActor('MetaSurfaceContainerActorWayland', {x: 12, y: 12, width: 476, height: 376});
                const actor = createMockActor({children: [surfaceWithOffset]});

                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor, phaseInTransform: false});
            });

            it('falls back to the window actor when the container cannot cover the frame', () => {
                // Measured on shell 50: the container and `get_buffer_rect()` both answered 29x69 for
                // a window whose frame was already 900x639, so equality with the buffer confirmed two
                // wrong reads. The frame is the only witness that contradicts them.
                const win = createMockWindow({
                    clientType: WindowClientType.WAYLAND,
                    buffer: {x: 0, y: 0, width: 29, height: 69},
                    frame: {x: 0, y: 0, width: 900, height: 639},
                });
                const surface = new MockSurfaceActor('MetaSurfaceContainerActorWayland',
                    {x: 0, y: 0, width: 29, height: 69});
                const actor = createMockActor({children: [surface]});

                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor, phaseInTransform: false});
            });

            it('falls back to the window actor when the container box is not integer-aligned', () => {
                // Clutter derives the offscreen box from the container's place in its parent, and
                // the shader's box is derived from an actor-local [0, length]; a fractional
                // container width can move that origin by a logical pixel, so the clip must not
                // attach to it.
                const win = createMockWindow({clientType: WindowClientType.WAYLAND, buffer: {width: 500, height: 400}});
                const fractional = new MockSurfaceActor('MetaSurfaceContainerActorWayland', {x: 0, y: 0, width: 500.4, height: 400});
                const actor = createMockActor({children: [fractional]});

                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor, phaseInTransform: false});
            });

            it('falls back to the window actor when the container origin is a fractional offset', () => {
                // 0.4 logical px is half a physical pixel at 1.25x - the phase the two cuts are most
                // likely to part on. Rounding the origin to zero would accept it as aligned.
                const win = createMockWindow({clientType: WindowClientType.WAYLAND, buffer: {width: 500, height: 400}});
                const offset = new MockSurfaceActor('MetaSurfaceContainerActorWayland', {x: 0.4, y: 0, width: 500, height: 400});
                const actor = createMockActor({children: [offset]});

                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor, phaseInTransform: false});
            });

            it('falls back to the window actor when the buffer cannot be read', () => {
                // The buffer read fails independently of the container's allocation, so the
                // container's coordinate space cannot be verified; the window actor is the safe
                // verified target, not the unverified container.
                const win = {get_client_type: () => WindowClientType.WAYLAND, get_buffer_rect: () => null};
                const surface = new MockSurfaceActor();
                const actor = createMockActor({children: [surface]});

                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor, phaseInTransform: false});
            });

            it('defers when the container has no allocation yet, then re-verifies once it allocates', () => {
                // "Wait": the clip keeps its last good target while the container's box is
                // unverifiable, and the manager's notify::allocation watch re-runs this resolution.
                const win = createMockWindow({clientType: WindowClientType.WAYLAND, buffer: {width: 500, height: 400}});
                const unallocated = new MockSurfaceActor('MetaSurfaceContainerActorWayland', {width: 0, height: 0});
                const actor = createMockActor({children: [unallocated]});

                expect(resolveClipTarget(win, actor, mockSt)).toEqual({defer: true});

                // The later re-verification: the same container once allocated is the target.
                unallocated.width = 500;
                unallocated.height = 400;
                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor: unallocated, phaseInTransform: true});
            });

            it('returns first child on XWayland when surface child exists', () => {
                const win = createMockWindow({clientType: WindowClientType.X11});
                const surface = new MockSurfaceActor();
                const actor = createMockActor({children: [surface]});

                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor: surface, phaseInTransform: true});
            });

            it('falls back to window actor on XWayland when first child is missing', () => {
                const win = createMockWindow({clientType: WindowClientType.X11});
                const actor = createMockActor({children: []});

                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor, phaseInTransform: false});
            });
        });

        describe('identification rule combinations (mirrors getSurfaceContainer)', () => {
            it('falls back to the window actor when more than one non-foreign child is present', () => {
                const win = createMockWindow({clientType: WindowClientType.WAYLAND});
                const surface = new MockSurfaceActor('MetaSurfaceContainerActorWayland');
                const background = new MockSurfaceActor('MetaBackgroundActor');
                const actor = createMockActor({children: [surface, background]});

                // Mutter adds extra non-foreign children (the fullscreen background actor), so the
                // container is only chosen when the tree is unambiguous. Both default to the 500x400
                // buffer here, so this is the tie branch: more than one candidate, never guess.
                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor, phaseInTransform: false});
            });

            it('chooses the buffer-sized container over the full-monitor background of a letterboxed window', () => {
                // Letterboxed acked-fullscreen: the black backing is monitor-sized, the container
                // buffer-sized, so the geometry filter separates them and the container is chosen.
                const win = createMockWindow({clientType: WindowClientType.WAYLAND, buffer: {x: 0, y: 0, width: 800, height: 600}});
                const background = new MockSurfaceActor('MetaBackgroundActor', {x: 0, y: 0, width: 1920, height: 1080});
                const container = new MockSurfaceActor('MetaSurfaceContainerActorWayland', {x: 0, y: 0, width: 800, height: 600});
                const actor = createMockActor({children: [background, container]});

                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor: container, phaseInTransform: true});
            });

            it('defers rather than attaching to the backing when the container has not allocated', () => {
                // The narrow hole: the backing is already buffer-compatible while the real container
                // has not allocated. The unallocated candidate is returned so the resolver keeps its
                // last good target for this reconcile instead of committing the clip to the backing.
                const win = createMockWindow({clientType: WindowClientType.WAYLAND, buffer: {x: 0, y: 0, width: 800, height: 600}});
                const background = new MockSurfaceActor('MetaBackgroundActor', {x: 0, y: 0, width: 800, height: 600});
                const container = new MockSurfaceActor('MetaSurfaceContainerActorWayland', {width: 0, height: 0});
                const actor = createMockActor({children: [background, container]});

                expect(resolveClipTarget(win, actor, mockSt)).toEqual({defer: true});
            });

            it('falls back to the window actor when a buffer-sized container is merely offset from the backing', () => {
                // The narrow hole we cannot resolve: the real container has moved off the origin,
                // so the compatible child may be the backing. The private type is unreachable and
                // geometry cannot separate them, so the resolver falls back rather than guess.
                const win = createMockWindow({clientType: WindowClientType.WAYLAND, buffer: {x: 0, y: 0, width: 800, height: 600}});
                const background = new MockSurfaceActor('MetaBackgroundActor', {x: 0, y: 0, width: 800, height: 600});
                const container = new MockSurfaceActor('MetaSurfaceContainerActorWayland', {x: 3, y: 0, width: 800, height: 600});
                const actor = createMockActor({children: [background, container]});

                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor, phaseInTransform: false});
            });
        });

        describe('Compatibility path (foreign St.Widget injected, e.g. Blur my Shell)', () => {
            it('bypasses blur widget and targets surface container on Wayland when geometry matches', () => {
                const win = createMockWindow({clientType: WindowClientType.WAYLAND, buffer: {width: 500, height: 400}});
                const blurWidget = new MockStWidget('BlurMyShellActor');
                const surfaceContainer = new MockSurfaceActor('MetaSurfaceContainerActorWayland', {x: 0, y: 0, width: 500, height: 400});
                const actor = createMockActor({children: [blurWidget, surfaceContainer]});

                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor: surfaceContainer, phaseInTransform: true});
            });

            it('falls back to window actor on Wayland if surface container geometry is incompatible', () => {
                const win = createMockWindow({clientType: WindowClientType.WAYLAND, buffer: {width: 500, height: 400}});
                const blurWidget = new MockStWidget('BlurMyShellActor');
                // Surface has unexpected offset / padding
                const surfaceWithOffset = new MockSurfaceActor('MetaSurfaceContainerActorWayland', {x: 12, y: 12, width: 476, height: 376});
                const actor = createMockActor({children: [blurWidget, surfaceWithOffset]});

                // Incompatible coordinate space -> safe fallback to defaultTarget (actor)
                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor, phaseInTransform: false});
            });

            it('bypasses blur widget and targets surface child on XWayland when geometry matches', () => {
                const win = createMockWindow({clientType: WindowClientType.X11, buffer: {width: 550, height: 487}});
                const blurWidget = new MockStWidget('BlurMyShellActor');
                const surfaceActor = new MockSurfaceActor('MetaSurfaceActorX11', {x: 0, y: 0, width: 550, height: 487});
                const actor = createMockActor({children: [blurWidget, surfaceActor]});

                expect(resolveClipTarget(win, actor, mockSt))
                    .toEqual({actor: surfaceActor, phaseInTransform: true});
            });

            it('gracefully falls back to the window actor if only foreign widgets are present', () => {
                const winWayland = createMockWindow({clientType: WindowClientType.WAYLAND});
                const blurWidget = new MockStWidget();
                const actorWayland = createMockActor({children: [blurWidget]});

                // On Wayland, default target is actor
                expect(resolveClipTarget(winWayland, actorWayland, mockSt))
                    .toEqual({actor: actorWayland, phaseInTransform: false});

                const winX11 = createMockWindow({clientType: WindowClientType.X11});
                const actorX11 = createMockActor({children: [blurWidget]});

                // On XWayland the default is the first non-foreign child; with only a foreign blur
                // widget present there is none, so the window actor is used. It must never be the
                // widget: attaching the clip to a plugin's actor loses the window's clip.
                expect(resolveClipTarget(winX11, actorX11, mockSt))
                    .toEqual({actor: actorX11, phaseInTransform: false});
            });

            it('never attaches the X11 clip to a foreign St.Widget when the surface actor is incompatible', () => {
                const win = createMockWindow({clientType: WindowClientType.X11, buffer: {width: 550, height: 487}});
                const blurWidget = new MockStWidget('BlurMyShellActor');
                // The real surface is present but mid-resize, so its geometry does not match the buffer.
                const surfaceMidResize = new MockSurfaceActor('MetaSurfaceActorX11', {x: 0, y: 0, width: 540, height: 480});
                const actor = createMockActor({children: [blurWidget, surfaceMidResize]});

                const target = resolveClipTarget(win, actor, mockSt);
                expect(target.actor).not.toBe(blurWidget);
                expect(target).toEqual({actor: surfaceMidResize, phaseInTransform: false});
            });

            it('skips a foreign first child and returns the plain surface child on X11', () => {
                const blurWidget = new MockStWidget();
                const surface = new MockSurfaceActor('MetaSurfaceActorX11');
                expect(getX11SurfaceChild(createMockActor({children: [blurWidget, surface]}), mockSt)).toBe(surface);
                expect(getX11SurfaceChild(createMockActor({children: [blurWidget]}), mockSt)).toBeNull();
            });
        });
    });

    describe('resolveClipPhase (which phase a frame is cut with)', () => {
        const phase = (target, win) => resolveClipPhase(target, win);

        it('answers zero when the container carries the phase in its transform', () => {
            // The actor's own transform applies the phase outside the offscreen FBO, so folding it
            // in as well would cut the frame twice.
            expect(phase({phaseInTransform: true}, phaseWindow({actorX: 0.5}))).toEqual({x: 0, y: 0});
        });

        // 0.5 logical px at 1.25 snaps to 1 device px, so the mirror is 0.8 - 0.5 = 0.3.
        const expectMirror = result => {
            expect(result.y).toBe(0);
            expect(result.x).toBeCloseTo(0.3, 5);
        };

        it('answers the window mirror when the phase goes into the geometry', () => {
            withDisplay(CLIP_SCALE, () => {
                expectMirror(phase({phaseInTransform: false}, phaseWindow({actorX: 0.5})));
            });
        });

        it('takes the applied phase on the geometry path, so both cuts read one source', () => {
            // The read-back is what was painted; folding an independently computed mirror into the
            // frame instead is the 0.25 px a drag's off-grid position invents.
            const container = {
                x: 0, y: 0, width: 500, height: 400,
                get_transform: () => ({
                    get_x_translation: () => 0.8, get_y_translation: () => 0,
                    get_x_scale: () => 1, get_y_scale: () => 1,
                }),
            };
            withDisplay(CLIP_SCALE, () => {
                expect(phase({phaseInTransform: false}, phaseWindow({actorX: 0.5, container})))
                    .toEqual({x: 0.8, y: 0});
            });
        });

        it('reads the mirror when the target never resolved, rather than answering zero', () => {
            // `target?.phaseInTransform` on a null target is undefined, so the geometry path runs.
            withDisplay(CLIP_SCALE, () => {
                expectMirror(phase(null, phaseWindow({actorX: 0.5})));
            });
        });
    });

    describe('the clip body is paintable or the clip suspends, never erased', () => {
        const insetsCases = [
            {left: 0, top: 0, right: 0, bottom: 0},
            {left: 1, top: 1, right: 1, bottom: 1},
            {left: 25, top: 25, right: 25, bottom: 25},
            // Outruns a small actor: `snapActorBodyFrame` falls back to the whole actor, which is
            // still a positive body, so the clip paints instead of compositing nothing.
            {left: 400, top: 400, right: 400, bottom: 400},
            {left: 1000, top: 1000, right: 1000, bottom: 1000},
        ];
        const sizes = [
            {width: 1, height: 1},
            {width: 20, height: 100},
            {width: 500, height: 400},
            {width: 1920, height: 1080},
        ];

        it('paints a positive body for every positive actor, whatever the insets', () => {
            for (const insets of insetsCases) {
                for (const size of sizes) {
                    const plan = paintPlan({targetSize: size, windowActorSize: size, windowSize: size,
                        fbo: size, scale: CLIP_SCALE, candidates: [CLIP_SCALE], insets,
                        phase: {x: 0, y: 0}});
                    expect(plan.suspend)
                        .withContext(`size ${JSON.stringify(size)} insets ${JSON.stringify(insets)}`)
                        .toBeNull();
                    expect(isPaintableFrame(plan.frame)).toBeTrue();
                }
            }
        });

    });

    describe('a ringless Wayland body stays clipped when the container read lags', () => {
        // WeChat-like: buffer == frame, so the detector hands the body FLAT_SAFE_INSET (no ring).
        // While the client swaps its buffer the surface container's allocation can read 0 while its
        // surface child still paints at full size; the window actor is the authority then, and the
        // clip must still cut an inset, rounded body rather than leaving the whole actor square.
        const windowActor = {width: 825, height: 960};
        const plan = () => paintPlan({
            targetSize: {width: 0, height: 0}, windowActorSize: windowActor,
            windowSize: windowActor, fbo: windowActor, scale: CLIP_SCALE, candidates: [CLIP_SCALE],
            insets: FLAT_SAFE_INSET, phase: {x: 0, y: 0},
        });

        it('derives the body from the window actor, not the empty container read', () => {
            expect(plan().size).toEqual(windowActor);
        });

        it('leaves a positive, inset body rather than the whole square actor', () => {
            const {suspend, frame} = plan();
            expect(suspend).toBeNull();
            expect(frame.x).toBeGreaterThan(0);
            expect(frame.y).toBeGreaterThan(0);
            expect(frame.width).toBeLessThan(windowActor.width);
            expect(frame.height).toBeLessThan(windowActor.height);
        });
    });
});
