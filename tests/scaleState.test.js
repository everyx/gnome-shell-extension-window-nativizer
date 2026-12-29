/**
 * Per-window readable-scale retention: resolve() derives a record for one pass and commit()
 * alone retains it, so a pass that never reaches its commit point cannot advance the scale.
 * Run: pnpm test
 */

import {ScaleState} from '../src/lib/scaleState.js';

const committed = scale => {
    const state = new ScaleState();
    state.commit(state.resolve({monitorScale: scale}));
    return state;
};

describe('ScaleState', () => {
    it('keeps the last readable scale when a later resolve cannot read one', () => {
        const state = committed(1.5);
        const record = state.resolve({monitorScale: null});
        expect(record.readable).toBe(1.5);
        expect(record.resolved).toBe(1.5);
    });

    it('answers readable null and resolved 1.0 while no scale was ever read', () => {
        const record = new ScaleState().resolve({monitorScale: null});
        expect(record.readable).toBeNull();
        expect(record.resolved).toBe(1.0);
    });

    it('treats every unusable reading as unread, never as a scale', () => {
        for (const monitorScale of [0, -1, NaN, Infinity, '1.5', undefined, null]) {
            expect(committed(1.25).resolve({monitorScale}).readable).toBe(1.25);
            expect(new ScaleState().resolve({monitorScale}).readable).toBeNull();
        }
    });

    it('does not mutate retention on resolve: only commit advances it', () => {
        const state = committed(1.5);
        const record = state.resolve({monitorScale: 2.5});
        expect(state.readable).toBe(1.5);
        expect(state.resolve({monitorScale: null}).readable).toBe(1.5);

        state.commit(record);
        expect(state.readable).toBe(2.5);
        expect(state.resolved).toBe(2.5);
    });

    it('does not advance when a resolved record is never committed', () => {
        const state = new ScaleState();
        state.resolve({monitorScale: 1.25});
        const next = state.resolve({monitorScale: null});
        expect(next.readable).toBeNull();
        expect(next.resolved).toBe(1.0);
        expect(state.readable).toBeNull();
    });

    it('passes monitor candidates through raw and retains none of them', () => {
        const candidates = [1.0, 1.5];
        const state = committed(1.5);
        const record = state.resolve({monitorScale: null, monitorScaleCandidates: candidates});
        expect(record.candidates).toBe(candidates);

        const next = state.resolve({monitorScale: null});
        expect(next.candidates).toBeNull();
        expect(next.readable).toBe(1.5);
    });

    it('keeps a distinct readable and resolved only for the never-read scale', () => {
        const state = new ScaleState();
        expect(state.resolve({monitorScale: 1.25})).toEqual({
            readable: 1.25, resolved: 1.25, candidates: null,
        });
        state.commit(state.resolve({monitorScale: 1.25}));
        expect(state.resolve({monitorScale: null})).toEqual({
            readable: 1.25, resolved: 1.25, candidates: null,
        });
    });

    it('starts unread in a new state, which is what a new decoration owns', () => {
        const state = new ScaleState();
        expect(state.readable).toBeNull();
        expect(state.resolved).toBe(1.0);
    });
});
