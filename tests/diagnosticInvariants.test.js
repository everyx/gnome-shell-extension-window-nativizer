/**
 * Specs for the diagnostic invariants: the pure predicates and the edge-triggered latch.
 *
 * Run: pnpm test
 */

import {
    PHASE_ALIGNMENT_TOLERANCE,
    Diagnostic,
    evaluateInvariant,
    freshInvariantState,
    overviewMaskRefusalWarning,
    phaseAlignmentWarning,
    shadowBakeFailureWarning,
    windowIdentityLabel,
} from '../src/lib/diagnosticInvariants.js';
import {PHASE_MAGNITUDE_BOUND} from '../src/platform/windowPhase.js';

describe('evaluateInvariant (one WARNING per episode, after a sustained violation)', () => {
    const say = 'boom';

    it('stays silent for a single-pass blip and re-arms on agreement', () => {
        // The pass a resize in flight shows: two reads settle a pass apart.
        let {state, message} = evaluateInvariant(freshInvariantState(), say);
        expect(message).toBeNull();
        expect(state.strikes).toBe(1);

        // Agreement before the second violation resets the count, so the blip never speaks.
        ({state, message} = evaluateInvariant(state, null));
        expect(message).toBeNull();
        expect(state).toEqual(freshInvariantState());
    });

    it('speaks on the second consecutive violating pass', () => {
        const first = evaluateInvariant(freshInvariantState(), say);
        expect(first.message).toBeNull();

        const second = evaluateInvariant(first.state, say);
        expect(second.message).toBe(say);
        expect(second.state.warned).toBeTrue();
    });

    it('does not repeat while the violation persists, and speaks again after it clears', () => {
        let latch = freshInvariantState();
        latch = evaluateInvariant(latch, say).state;
        const fired = evaluateInvariant(latch, say);
        expect(fired.message).toBe(say);
        latch = fired.state;

        // The episode is already loud: every later violating pass is silent.
        for (let i = 0; i < 5; i++) {
            const later = evaluateInvariant(latch, say);
            expect(later.message).toBeNull();
            latch = later.state;
        }

        // Agreement re-arms, so a fresh episode speaks again.
        latch = evaluateInvariant(latch, null).state;
        latch = evaluateInvariant(latch, say).state;
        expect(evaluateInvariant(latch, say).message).toBe(say);
    });

    it('accepts an absent latch and honours a caller-chosen strike count', () => {
        expect(evaluateInvariant(null, say).message).toBeNull();
        expect(evaluateInvariant(null, null).state).toEqual(freshInvariantState());

        const immediate = evaluateInvariant(null, say, 1);
        expect(immediate.message).toBe(say);
    });
});

describe('windowIdentityLabel (a journal line names the window)', () => {
    it('prefers the class, then the title, then the pid', () => {
        expect(windowIdentityLabel({wmClass: 'firefox', pid: 42})).toBe('"firefox"');
        expect(windowIdentityLabel({wmClass: '  ', title: 'Inbox', pid: 42})).toBe('"Inbox"');
        expect(windowIdentityLabel({pid: 42})).toBe('pid 42');
        expect(windowIdentityLabel({})).toBe('an unidentified window');
    });
});

describe('phaseAlignmentWarning (the fallback mirror must match Mutter\'s applied phase)', () => {
    it('is silent when they agree within the tolerance', () => {
        expect(phaseAlignmentWarning({x: 0.5, y: 0}, {x: 0.5, y: 0}, 'x')).toBeNull();
        expect(phaseAlignmentWarning({x: 0.5, y: 0},
            {x: 0.5 + PHASE_ALIGNMENT_TOLERANCE / 2, y: 0}, 'x')).toBeNull();
    });

    it('warns on a fractional-scale hairline of disagreement', () => {
        const warning = phaseAlignmentWarning({x: 0.5, y: 0}, {x: 1.3, y: 0}, '"firefox"');
        expect(warning).toContain('(0.50,0.00)');
        expect(warning).toContain('(1.30,0.00)');
        expect(warning).toContain('"firefox"');
    });

    it('is silent when either read is unavailable', () => {
        expect(phaseAlignmentWarning(null, {x: 1, y: 0}, 'x')).toBeNull();
        expect(phaseAlignmentWarning({x: 1, y: 0}, null, 'x')).toBeNull();
        expect(phaseAlignmentWarning({x: Number.NaN, y: 0}, {x: 1, y: 0}, 'x')).toBeNull();
    });

    it('ignores a read that is not a phase, which its reader already rejected', () => {
        // A phase is bounded; -960 is a layout position. The reader answers null for it, so this
        // comparison never sees it - and it is not a disagreement to report.
        expect(phaseAlignmentWarning({x: 0, y: 0}, {x: -960, y: -600}, '"telegram"')).toBeNull();
    });

    it('keeps a disagreement within the subpixel bound as a phase warning', () => {
        // The magnitude guard only rejects values a phase cannot have; a real fractional-scale
        // hairline is still a disagreement.
        const warning = phaseAlignmentWarning({x: 0, y: 0},
            {x: PHASE_MAGNITUDE_BOUND - 0.1, y: 0}, '"firefox"');
        expect(warning).toContain('disagrees');
    });
});

describe('overviewMaskRefusalWarning (the square-in-the-overview class)', () => {
    it('names the reason and the window', () => {
        const warning = overviewMaskRefusalWarning('no preview container', '"firefox"');
        expect(warning).toContain('no preview container');
        expect(warning).toContain('"firefox"');
    });
});

describe('shadowBakeFailureWarning (one line per bake-failure episode)', () => {
    // The bake retries on every paint until it allocates, so an episode must stay one line and the
    // first successful bake must re-arm the latch. This drives the policy the same way
    // shadowTexture.bake() does; that module imports Cogl, so a unit test cannot load it.
    const attempt = (state, allocated, warn) => {
        const {state: next, message} = evaluateInvariant(state,
            allocated ? null : shadowBakeFailureWarning(1024), 1);
        if (message)
            warn(message);
        return next;
    };

    it('speaks once while the allocation keeps failing', () => {
        const warn = jasmine.createSpy('warn');
        let state = freshInvariantState();
        state = attempt(state, false, warn);
        state = attempt(state, false, warn);
        attempt(state, false, warn);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.calls.mostRecent().args[0]).toContain('1024x1024');
    });
});

describe('Diagnostic (a latch that writes its own line)', () => {
    const warn = () => {
        const sink = jasmine.createSpy('warn');
        return {sink, quarantine: new Diagnostic({warn: sink})};
    };

    it('speaks once per episode to the journal it was built with', () => {
        const {sink, quarantine} = warn();

        quarantine.check('disagrees');
        quarantine.check('disagrees');

        expect(sink).toHaveBeenCalledOnceWith('disagrees');
    });

    it('re-arms on a pass with nothing to say, so a later episode speaks again', () => {
        // The shape of a bug this object exists to prevent: a decided pass used to skip the call
        // entirely, which left the latch armed for good. Agreement now goes through check(null).
        const {sink, quarantine} = warn();

        quarantine.check('disagrees');
        quarantine.check('disagrees');
        expect(sink).toHaveBeenCalledTimes(1);

        quarantine.check(null);
        quarantine.check('disagrees');
        quarantine.check('disagrees');

        expect(sink).toHaveBeenCalledTimes(2);
    });

    it('honours the strike count it was given', () => {
        const sink = jasmine.createSpy('warn');
        const first = new Diagnostic({warn: sink}, 1);

        first.check('disagrees');

        expect(sink).toHaveBeenCalledOnceWith('disagrees');
    });

    it('forgets the episode on reset, which is a teardown rather than a pass', () => {
        const sink = jasmine.createSpy('warn');
        const quarantine = new Diagnostic({warn: sink}, 1);

        quarantine.check('disagrees');
        quarantine.reset();
        quarantine.check('disagrees');

        expect(sink).toHaveBeenCalledTimes(2);
    });
});
