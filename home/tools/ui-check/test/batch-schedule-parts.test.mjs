// Purpose: browser-free tests for how `batch` orders a run's page work: scheduleParts (every responsive part at once, then the compare parts
// `compareJobs` at a time, records per state in `todo` order, compare records first, onDone once per state after its last part), plus
// selfTestStates and the --compare-jobs wording of parseJobs. `run` is a stub whose parts finish when the test opens their gate, so no
// test depends on timing. Exports: none.
import assert from 'node:assert/strict';
import test from 'node:test';
import { scheduleParts } from '../commands/batch.mjs';
import { DEFAULT_JOBS, parseJobs, selfTestStates } from '../lib/batch-schedule.mjs';
import { UsageError } from '../lib/errors.mjs';

const FIGMA = { file: 'F', node: '1:1' };

/** Let every queued microtask and promise reaction run (setImmediate fires only after the microtask queue is empty). */
const flush = () => new Promise((resolve) => setImmediate(resolve));

const state = (name, extra = {}) => ({ name, ...extra });
const recordsOf = (name, part) => [`${part} ${name}`];

/**
 * A stub `run`: each (state, part) call waits for its gate, then gives `[<part> <name>]`. `calls` is the start order of the parts,
 * `open` the parts that started and have not finished; `finish(name, part, error)` ends a started part.
 */
function stubRun() {
  const gates = new Map();
  const calls = [];
  const live = { compare: 0, peakCompare: 0 };
  const key = (name, part) => `${name} ${part}`;
  const run = (st, part) => {
    calls.push(key(st.name, part));
    if (part === 'compare') {
      live.compare += 1;
      live.peakCompare = Math.max(live.peakCompare, live.compare);
    }
    return new Promise((resolve, reject) => {
      gates.set(key(st.name, part), () => {
        if (part === 'compare') live.compare -= 1;
        resolve(recordsOf(st.name, part));
      });
      gates.set(`${key(st.name, part)} fail`, (error) => {
        if (part === 'compare') live.compare -= 1;
        reject(error);
      });
    });
  };
  const finish = (name, part) => gates.get(key(name, part))();
  const fail = (name, part, error) => gates.get(`${key(name, part)} fail`)(error);
  return { run, calls, live, finish, fail };
}

/** Run scheduleParts and keep its outcome, so a test can see whether it has settled yet. */
function start(todo, options) {
  const outcome = { settled: false, value: undefined, error: undefined };
  const promise = scheduleParts(todo, options);
  promise.then((value) => Object.assign(outcome, { settled: true, value }), (error) => Object.assign(outcome, { settled: true, error }));
  return { promise, outcome };
}

test('a state with widths gets a responsive part and a state with figma a compare part; no other parts run', async () => {
  const todo = [state('both', { widths: [320], figma: FIGMA }), state('widthsOnly', { widths: [320] }), state('figmaOnly', { figma: FIGMA })];
  const calls = [];
  await scheduleParts(todo, { compareJobs: 3, run: async (st, part) => { calls.push(`${st.name} ${part}`); return []; } });
  assert.deepEqual(calls.toSorted(), ['both compare', 'both responsive', 'figmaOnly compare', 'widthsOnly responsive']);
});

test('every responsive part starts at once, before any of them has finished', async () => {
  const stub = stubRun();
  const todo = [state('a', { widths: [320] }), state('b', { widths: [320], figma: FIGMA }), state('c', { widths: [320] }), state('d', { figma: FIGMA })];
  start(todo, { run: stub.run });
  await flush();
  assert.deepEqual(stub.calls, ['a responsive', 'b responsive', 'c responsive']);
});

test('no compare part starts until every responsive part has finished, the slow one included', async () => {
  const stub = stubRun();
  const todo = [state('slow', { widths: [320] }), state('fast', { widths: [320], figma: FIGMA }), state('compareOnly', { figma: FIGMA })];
  start(todo, { compareJobs: 3, run: stub.run });
  await flush();
  stub.finish('fast', 'responsive');
  await flush();
  assert.deepEqual(stub.calls, ['slow responsive', 'fast responsive'], 'the slow responsive part is still running');
  stub.finish('slow', 'responsive');
  await flush();
  assert.deepEqual(stub.calls.slice(2).toSorted(), ['compareOnly compare', 'fast compare']);
});

test('at most compareJobs compare parts run at once, and that many do', async () => {
  const stub = stubRun();
  const names = ['a', 'b', 'c', 'd', 'e'];
  const { promise } = start(names.map((name) => state(name, { figma: FIGMA })), { compareJobs: 3, run: stub.run });
  await flush();
  assert.deepEqual(stub.calls, ['a compare', 'b compare', 'c compare']);
  stub.finish('b', 'compare');
  await flush();
  assert.deepEqual(stub.calls, ['a compare', 'b compare', 'c compare', 'd compare'], 'the next compare part takes the freed place');
  for (const name of ['a', 'c', 'd']) stub.finish(name, 'compare');
  await flush();
  stub.finish('e', 'compare');
  await promise;
  assert.equal(stub.live.peakCompare, 3);
});

test('compareJobs defaults to exactly one compare part at a time', async () => {
  const stub = stubRun();
  const { promise } = start(['a', 'b', 'c'].map((name) => state(name, { figma: FIGMA })), { run: stub.run });
  await flush();
  assert.deepEqual(stub.calls, ['a compare']);
  stub.finish('a', 'compare');
  await flush();
  assert.deepEqual(stub.calls, ['a compare', 'b compare']);
  stub.finish('b', 'compare');
  await flush();
  stub.finish('c', 'compare');
  await promise;
  assert.equal(stub.live.peakCompare, 1);
});

test('a rejected responsive part rejects scheduleParts only after the other started parts settled, and no compare part ever starts', async () => {
  const stub = stubRun();
  const todo = [state('bad', { widths: [320], figma: FIGMA }), state('slow', { widths: [320] }), state('compareOnly', { figma: FIGMA })];
  const { outcome } = start(todo, { compareJobs: 2, run: stub.run });
  await flush();
  const failure = new Error('responsive part failed');
  stub.fail('bad', 'responsive', failure);
  await flush();
  assert.equal(outcome.settled, false, 'the slow responsive part is still running');
  stub.finish('slow', 'responsive');
  await flush();
  await flush();
  assert.equal(outcome.error, failure);
  assert.deepEqual(stub.calls, ['bad responsive', 'slow responsive'], 'run was never called with compare');
});

test('a rejected compare part rejects scheduleParts only after the other running compare parts settled', async () => {
  const stub = stubRun();
  const todo = [state('bad', { figma: FIGMA }), state('slow', { figma: FIGMA })];
  const { outcome } = start(todo, { compareJobs: 2, run: stub.run });
  await flush();
  const failure = new Error('compare part failed');
  stub.fail('bad', 'compare', failure);
  await flush();
  assert.equal(outcome.settled, false, 'the slow compare part is still running');
  stub.finish('slow', 'compare');
  await flush();
  assert.equal(outcome.error, failure);
});

test('the result has one records array per state in todo order, compare records first, whatever order the parts finished in', async () => {
  const stub = stubRun();
  const todo = [state('F', { figma: FIGMA }), state('W', { widths: [320] }), state('B', { widths: [320], figma: FIGMA })];
  const { promise } = start(todo, { compareJobs: 2, run: stub.run });
  await flush();
  stub.finish('W', 'responsive');
  stub.finish('B', 'responsive');
  await flush();
  stub.finish('B', 'compare'); // B's compare part ends before F's, although F is first in todo
  await flush();
  stub.finish('F', 'compare');
  assert.deepEqual(await promise, [['compare F'], ['responsive W'], ['compare B', 'responsive B']]);
});

test('onDone is called once per state, after its last part, with the compare records first', async () => {
  const stub = stubRun();
  const todo = [state('F', { figma: FIGMA }), state('W', { widths: [320] }), state('B', { widths: [320], figma: FIGMA })];
  const done = [];
  const { promise } = start(todo, { compareJobs: 1, run: stub.run, onDone: (st, records) => done.push([st.name, records]) });
  await flush();
  stub.finish('B', 'responsive');
  await flush();
  assert.deepEqual(done, [], 'B still has its compare part; W has not finished');
  stub.finish('W', 'responsive');
  await flush();
  assert.deepEqual(done, [['W', ['responsive W']]], 'a widths-only state is done after its responsive part');
  assert.deepEqual(stub.calls, ['W responsive', 'B responsive', 'F compare']);
  stub.finish('F', 'compare');
  await flush();
  assert.deepEqual(done.at(-1), ['F', ['compare F']], 'a figma-only state is done after its compare part');
  stub.finish('B', 'compare');
  await promise;
  assert.deepEqual(done.map(([name]) => name), ['W', 'F', 'B']);
  assert.deepEqual(done.at(-1), ['B', ['compare B', 'responsive B']], 'a figma and widths state is done only after its compare part');
});

test('selfTestStates keeps only states with a figma part, each without its widths, in file order, and leaves the input as it was', () => {
  const states = [
    { surface: 'a', widths: [320] },
    { surface: 'b', figma: FIGMA, widths: [320, 390], url: '/b' },
    { surface: 'c', figma: null, widths: [320] },
    { surface: 'd', figma: FIGMA },
    { surface: 'e', figma: FIGMA, widths: [1280] },
  ];
  const before = structuredClone(states);
  const picked = selfTestStates(states);
  assert.deepEqual(picked, [{ surface: 'b', figma: FIGMA, url: '/b' }, { surface: 'd', figma: FIGMA }, { surface: 'e', figma: FIGMA }]);
  assert.ok(picked.every((copy) => !('widths' in copy)));
  assert.deepEqual(states, before, 'the input states are not changed');
  assert.deepEqual(selfTestStates([{ surface: 'a', widths: [320] }, { surface: 'c', figma: null }]), []);
});

test('parseJobs: a bad --compare-jobs value is a UsageError naming --compare-jobs, a bad --jobs value one naming --jobs', () => {
  for (const bad of ['0', 'x', '', '  ', '-1', '2.5']) {
    assert.throws(() => parseJobs(bad, '--compare-jobs'), (e) => e instanceof UsageError && e.message.startsWith('--compare-jobs must be'), JSON.stringify(bad));
    assert.throws(() => parseJobs(bad), (e) => e instanceof UsageError && e.message.startsWith('--jobs must be'), JSON.stringify(bad));
  }
});

test('parseJobs: no value gives 4, a whole number >= 1 is taken as it is', () => {
  assert.equal(DEFAULT_JOBS, 4);
  assert.equal(parseJobs(undefined), 4);
  assert.equal(parseJobs(undefined, '--compare-jobs'), 4);
  assert.equal(parseJobs('1', '--compare-jobs'), 1);
  assert.equal(parseJobs('12'), 12);
});
