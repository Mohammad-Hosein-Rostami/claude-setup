// Purpose: browser-free tests for settleAll and runPool, the two helpers that keep `batch` from closing the shared browser under a page that still
// runs: both wait for every started promise before they reject, and reject with the first failure in array (lane) order. Gates the test opens
// replace timers, so no test depends on timing. Exports: none.
import assert from 'node:assert/strict';
import test from 'node:test';
import { runPool, settleAll } from '../lib/batch-schedule.mjs';

/** A promise the test settles by hand. */
function gate() {
  const open = {};
  open.promise = new Promise((resolve, reject) => Object.assign(open, { resolve, reject }));
  return open;
}

/** Let every queued microtask and promise reaction run (setImmediate fires only after the microtask queue is empty). */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Track whether a promise has settled yet, without handing the test an unhandled rejection. */
function watch(promise) {
  const state = { settled: false, value: undefined, error: undefined };
  promise.then((value) => Object.assign(state, { settled: true, value }), (error) => Object.assign(state, { settled: true, error }));
  return state;
}

test('settleAll gives all values in array order, whatever order they finished in', async () => {
  const gates = [gate(), gate(), gate()];
  const all = settleAll(gates.map((g) => g.promise));
  gates[2].resolve('c');
  gates[0].resolve('a');
  gates[1].resolve('b');
  assert.deepEqual(await all, ['a', 'b', 'c']);
  assert.deepEqual(await settleAll([]), []);
});

test('settleAll does not reject while another promise is still pending, and that one is settled before the rejection arrives', async () => {
  const slow = gate();
  const fast = gate();
  const events = [];
  const all = settleAll([slow.promise.then(() => events.push('slow settled')), fast.promise]);
  const outcome = watch(all);
  fast.reject(new Error('fast failed'));
  await flush();
  assert.equal(outcome.settled, false, 'still waiting for the slow promise');
  slow.resolve();
  await flush();
  assert.equal(outcome.settled, true);
  assert.equal(outcome.error.message, 'fast failed');
  assert.deepEqual(events, ['slow settled']);
});

test('settleAll waits for a slow promise that fails too, and throws the first failure in array order, not the first in time', async () => {
  const gates = [gate(), gate(), gate()];
  const all = settleAll(gates.map((g) => g.promise));
  const outcome = watch(all);
  gates[2].reject(new Error('third'));
  gates[1].reject(new Error('second'));
  await flush();
  assert.equal(outcome.settled, false, 'the first promise is still pending');
  gates[0].reject(new Error('first'));
  await flush();
  assert.equal(outcome.error.message, 'first');
});

test('settleAll throws the earlier array position when a later promise rejected first and the earlier one was fulfilled in between', async () => {
  const gates = [gate(), gate(), gate()];
  const all = settleAll(gates.map((g) => g.promise));
  const outcome = watch(all);
  gates[2].reject(new Error('last'));
  gates[0].resolve('ok');
  gates[1].reject(new Error('middle'));
  await flush();
  assert.equal(outcome.error.message, 'middle');
});

test('runPool never runs more than `jobs` workers at once, reaches `jobs`, and starts every item once in order', async () => {
  const gates = new Map([1, 2, 3, 4, 5].map((item) => [item, gate()]));
  const started = [];
  let running = 0;
  let peak = 0;
  const pool = runPool([...gates.keys()], 2, async (item) => {
    started.push(item);
    running += 1;
    peak = Math.max(peak, running);
    await gates.get(item).promise;
    running -= 1;
  });
  await flush();
  assert.deepEqual(started, [1, 2]);
  gates.get(2).resolve();
  await flush();
  assert.deepEqual(started, [1, 2, 3], 'a lane that finished takes the next item');
  for (const item of [1, 3, 4, 5]) gates.get(item).resolve();
  await pool;
  assert.deepEqual(started, [1, 2, 3, 4, 5]);
  assert.equal(peak, 2);
});

test('runPool does not reject while a lane is still running, and then rejects with the first failure in lane order', async () => {
  const gates = new Map([['a', gate()], ['b', gate()], ['c', gate()]]);
  const pool = runPool([...gates.keys()], 3, (item) => gates.get(item).promise);
  const outcome = watch(pool);
  gates.get('c').reject(new Error('lane c failed'));
  gates.get('b').reject(new Error('lane b failed'));
  await flush();
  assert.equal(outcome.settled, false, 'lane a is still running');
  gates.get('a').reject(new Error('lane a failed'));
  await flush();
  assert.equal(outcome.error.message, 'lane a failed');
});

test('runPool lets a running worker finish before it rejects for another worker\'s failure', async () => {
  const slow = gate();
  const events = [];
  const pool = runPool(['slow', 'bad'], 2, async (item) => {
    if (item === 'bad') throw new Error('bad failed');
    await slow.promise;
    events.push('slow finished');
  });
  const outcome = watch(pool);
  await flush();
  assert.equal(outcome.settled, false);
  slow.resolve();
  await flush();
  assert.deepEqual(events, ['slow finished']);
  assert.equal(outcome.error.message, 'bad failed');
});

test('runPool with a concurrency that is not a whole number >= 1 rejects with a RangeError and runs nothing', async () => {
  for (const bad of [0, Number.NaN, 1.5, -2]) {
    await assert.rejects(runPool([1], bad, async () => assert.fail('must not run')), RangeError, String(bad));
  }
});
