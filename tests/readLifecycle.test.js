import {ReadLifecycle} from '../src/platform/readLifecycle.js';

/**
 * A lifecycle with a manual timer: a spec fires the backoff itself, records the delays in the order
 * they were armed, and sees what teardown removed without a main loop.
 */
function withManualTimers(options = {}) {
    let nextId = 1;
    const pending = new Map();
    const removed = [];
    const delays = [];
    const lifecycle = new ReadLifecycle({
        retryDelaysMs: [10, 20, 40],
        timeoutAdd: (delay, cb) => {
            const id = nextId++;
            delays.push(delay);
            pending.set(id, cb);
            return id;
        },
        timeoutRemove: id => {
            removed.push(id);
            pending.delete(id);
        },
        ...options,
    });
    const fireOldest = () => {
        const [id] = pending.keys();
        if (id === undefined)
            return false;
        const cb = pending.get(id);
        pending.delete(id);
        cb();
        return true;
    };
    return {lifecycle, pending, removed, delays, fireOldest};
}

describe('ReadLifecycle', () => {
    it('hands one answer back per read and drops a second report', () => {
        const {lifecycle} = withManualTimers();
        const answers = [];
        let finish;
        lifecycle.start('w', done => { finish = done; }, (value, error) => answers.push([value, error]));

        expect(lifecycle.pending('w')).toBeDefined();
        finish('first', null);
        expect(lifecycle.pending('w')).toBeUndefined();
        finish('second', null);

        expect(answers).toEqual([['first', null]]);
        lifecycle.destroy();
    });

    it('drops the answer of a read the caller dropped, and cancels its cancellable', () => {
        const {lifecycle} = withManualTimers();
        const seen = [];
        let finish;
        lifecycle.start('w', (done, cancellable) => {
            finish = done;
            cancellable.connect(() => seen.push('cancelled'));
        }, (value, error) => seen.push([value, error]));

        const entry = lifecycle.pending('w');
        lifecycle.drop('w');
        expect(entry.cancellable.is_cancelled()).toBeTrue();
        expect(lifecycle.pending('w')).toBeUndefined();

        finish('late', null);
        expect(seen).toEqual(['cancelled']);
        lifecycle.destroy();
    });

    it('disarms a pending retry when the caller drops the key', () => {
        const {lifecycle, pending, removed} = withManualTimers();
        lifecycle.start('w', done => done(null, new Error('EIO')), () => lifecycle.retry('w', () => {}));
        const id = lifecycle.pending('w').id;

        lifecycle.drop('w');

        expect(lifecycle.pending('w')).toBeUndefined();
        expect(removed).toEqual([id]);
        expect(pending.size).toBe(0);
        lifecycle.destroy();
    });

    it('hands the caller its own data in the entry a read is in flight under', () => {
        const {lifecycle} = withManualTimers();
        let entry = null;
        lifecycle.start('w', () => { entry = lifecycle.pending('w'); }, () => {}, {width: 280, height: 380});

        expect(entry.width).toBe(280);
        expect(entry.height).toBe(380);
        expect(entry.cancellable.is_cancelled()).toBeFalse();
        lifecycle.destroy();
    });

    it('carries caller data in the entry a retry is armed under', () => {
        const {lifecycle} = withManualTimers();
        lifecycle.start('w', done => done(null, new Error('EIO')),
            () => lifecycle.retry('w', () => {}, {width: 280}));

        expect(lifecycle.pending('w').width).toBe(280);
        lifecycle.destroy();
    });

    it('clears the pending retry before re-issuing the read', () => {
        const {lifecycle, fireOldest} = withManualTimers();
        let pendingAtAgain = 'not called';
        lifecycle.start('w', done => done(null, new Error('EIO')),
            () => lifecycle.retry('w', () => { pendingAtAgain = lifecycle.pending('w'); }));
        fireOldest();

        expect(pendingAtAgain).toBeUndefined();
        lifecycle.destroy();
    });

    it('backs off in the declared order, one step per read, then stops', () => {
        const {lifecycle, delays, fireOldest} = withManualTimers();
        let reads = 0;
        const read = done => {
            reads++;
            done(null, new Error('EIO'));
        };
        const report = () => lifecycle.retry('w', () => lifecycle.start('w', read, report));
        lifecycle.start('w', read, report);
        expect(reads).toBe(1);
        expect(delays).toEqual([10]);

        let fired = 0;
        while (fireOldest())
            fired++;

        expect(fired).toBe(3);
        expect(delays).toEqual([10, 20, 40]);
        expect(reads).toBe(4);
        expect(lifecycle.pending('w')).toBeUndefined();
        lifecycle.destroy();
    });

    it('does not fire a retry once the caller holds an answer', () => {
        let answered = false;
        const {lifecycle, fireOldest} = withManualTimers({hasAnswer: () => answered});
        let reads = 0;
        const read = done => {
            reads++;
            done(null, new Error('EIO'));
        };
        lifecycle.start('w', read, () => lifecycle.retry('w', () => lifecycle.start('w', read)));
        answered = true;
        fireOldest();

        expect(reads).toBe(1);
        lifecycle.destroy();
    });

    it('lets a new failure episode use the whole backoff again', () => {
        const {lifecycle, delays} = withManualTimers();
        const read = done => done(null, new Error('EIO'));
        const report = () => lifecycle.retry('w', () => {});

        lifecycle.start('w', read, report);
        lifecycle.resetRetries('w');
        lifecycle.start('w', read, report);

        expect(delays).toEqual([10, 10]);
        lifecycle.destroy();
    });

    it('forgets a key: cancels its read, removes its timer, and drops what the caller keeps beside it', () => {
        const forgotten = [];
        const {lifecycle, pending, removed} = withManualTimers({onForget: key => forgotten.push(key)});
        lifecycle.start('w', () => {}, () => {});
        const entry = lifecycle.pending('w');

        lifecycle.forget('w');

        expect(entry.cancellable.is_cancelled()).toBeTrue();
        expect(forgotten).toEqual(['w']);
        expect(lifecycle.pending('w')).toBeUndefined();

        lifecycle.start('p', done => done(null, new Error('EIO')), () => lifecycle.retry('p', () => {}));
        const id = lifecycle.pending('p').id;
        lifecycle.forget('p');

        expect(removed).toEqual([id]);
        expect(pending.size).toBe(0);
        lifecycle.destroy();
    });

    it('drops an answer that lands after the key was forgotten', () => {
        const {lifecycle} = withManualTimers();
        const answers = [];
        let finish;
        lifecycle.start('w', done => { finish = done; }, (value, error) => answers.push([value, error]));
        lifecycle.forget('w');
        finish('late', null);

        expect(answers).toEqual([]);
        expect(lifecycle.pending('w')).toBeUndefined();
        lifecycle.destroy();
    });

    it('cancels every read and removes every pending retry on destroy', () => {
        const {lifecycle, pending, removed} = withManualTimers();
        const cancellables = [];
        for (const key of ['a', 'b'])
            lifecycle.start(key, (done, cancellable) => cancellables.push(cancellable), () => {});
        for (const key of ['p', 'q'])
            lifecycle.start(key, done => done(null, new Error('EIO')), () => lifecycle.retry(key, () => {}));
        expect(pending.size).toBe(2);

        lifecycle.destroy();

        expect(cancellables.every(cancellable => cancellable.is_cancelled())).toBeTrue();
        expect(pending.size).toBe(0);
        expect(removed.length).toBe(2);

        // A late read cannot arm anything on a destroyed lifecycle.
        lifecycle.retry('late', () => {});
        expect(pending.size).toBe(0);
    });

    it('counts a read that throws as a failed one, with the error it raised', () => {
        const {lifecycle} = withManualTimers();
        const answers = [];
        lifecycle.start('w', () => {
            throw new Error('boom');
        }, (value, error) => answers.push([value, String(error)]));

        expect(answers).toEqual([[null, 'Error: boom']]);
        expect(lifecycle.pending('w')).toBeUndefined();
        lifecycle.destroy();
    });

    it('drops the first read when a second start arrives for the same key', () => {
        const {lifecycle} = withManualTimers();
        const answers = [];

        // The superseded read reports from its cancelled handler: `cancel()` runs handlers
        // synchronously, so this fires while the old entry is still in the map unless `start` deletes
        // it first. With the ordering reversed the stale answer arrives as the current one.
        lifecycle.start('w', (done, cancellable) => {
            cancellable.connect(() => done('stale', null));
        }, value => answers.push(['first', value]));
        lifecycle.start('w', () => {}, value => answers.push(['second', value]));

        expect(answers).toEqual([]);
        lifecycle.destroy();
    });

    it('keeps one retry timer per key when a second retry is armed', () => {
        const {lifecycle, pending, fireOldest} = withManualTimers();
        const again = jasmine.createSpy('again');

        lifecycle.start('w', () => {}, () => {});
        lifecycle.retry('w', again);
        lifecycle.retry('w', again);

        // The first timer was disarmed, so one fires and the read runs again once.
        expect(pending.size).toBe(1);
        fireOldest();
        expect(again).toHaveBeenCalledTimes(1);
        lifecycle.destroy();
    });

    it('cancels the read even when the caller hook for forgetting throws', () => {
        let cancelled = false;
        const {lifecycle} = withManualTimers({onForget: () => {
            throw new Error('the caller is gone');
        }});

        lifecycle.start('w', (done, cancellable) => {
            cancellable.connect(() => {
                cancelled = true;
            });
        }, () => {}, {});

        expect(() => lifecycle.forget('w')).toThrow();
        expect(cancelled).toBeTrue();
        lifecycle.destroy();
    });

    it('starts nothing after destroy, where no cancellable would ever reach it', () => {
        const {lifecycle} = withManualTimers();
        let read = false;
        lifecycle.destroy();
        lifecycle.start('w', () => {
            read = true;
        }, () => {});
        expect(read).toBeFalse();
    });
});
