// Purpose: browser-free tests for makeLimiter, the run-wide page-load limiter of `batch`: at most N tasks at once, started in call order, a
// slot handed straight to the oldest waiter, a rejecting task frees its slot, and a bad N is a RangeError. Tasks are held by gates the
// test opens, so no test depends on timing. Exports: none.
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeLimiter } from '../lib/batch-schedule.mjs';

const MAX_HANDOFF_TICKS = 8; // microtask hops tried between a task ending and a new call entering: one of them lands inside the hand-over window

/** A promise the test settles by hand. */
function gate() {
  const open = {};
  open.promise = new Promise((resolve, reject) => Object.assign(open, { resolve, reject }));
  return open;
}

/** Let every queued microtask and promise reaction run (setImmediate fires only after the microtask queue is empty). */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Tasks that wait on `gates[i]`, count how many run at once and note the order they started in. */
function gatedTasks(count) {
  const gates = Array.from({ length: count }, gate);
  const seen = { running: 0, peak: 0, started: [] };
  const task = (i) => async () => {
    seen.started.push(i);
    seen.running += 1;
    seen.peak = Math.max(seen.peak, seen.running);
    try {
      return await gates[i].promise;
    } finally {
      seen.running -= 1;
    }
  };
  return { gates, seen, task };
}

test('never more than N tasks run at once, and they start in call order as slots free up', async () => {
  const limit = makeLimiter(2);
  const { gates, seen, task } = gatedTasks(5);
  const calls = [0, 1, 2, 3, 4].map((i) => limit(task(i)));
  await flush();
  assert.deepEqual(seen.started, [0, 1], 'only two start at once');
  gates[1].resolve('b');
  await flush();
  assert.deepEqual(seen.started, [0, 1, 2], 'the oldest waiter takes the freed slot');
  gates[0].resolve('a');
  await flush();
  assert.deepEqual(seen.started, [0, 1, 2, 3]);
  for (const [i, value] of [[2, 'c'], [3, 'd'], [4, 'e']]) gates[i].resolve(value);
  await Promise.all(calls);
  assert.deepEqual(seen.started, [0, 1, 2, 3, 4]);
  assert.equal(seen.peak, 2);
});

test('each call gets its own result, whatever order the tasks finish in', async () => {
  const limit = makeLimiter(3);
  const { gates, seen, task } = gatedTasks(6);
  const calls = gates.map((_, i) => limit(task(i)));
  for (const i of [2, 0, 1]) gates[i].resolve(`value ${i}`);
  await flush();
  assert.deepEqual(seen.started, [0, 1, 2, 3, 4, 5], 'the waiters ran once the first three finished');
  for (const i of [5, 3, 4]) gates[i].resolve(`value ${i}`);
  assert.deepEqual(await Promise.all(calls), [0, 1, 2, 3, 4, 5].map((i) => `value ${i}`));
});

test('a call that arrives while a slot is being handed to a waiter waits behind the older waiter', async () => {
  for (let ticks = 0; ticks <= MAX_HANDOFF_TICKS; ticks += 1) {
    const limit = makeLimiter(2);
    const { gates, seen, task } = gatedTasks(4); // A = 0, B = 1 run, C = 2 waits, D = 3 arrives while A ends
    const calls = [0, 1, 2].map((i) => limit(task(i)));
    await flush();
    gates[0].resolve('a');
    const late = (async () => {
      for (let hop = 0; hop < ticks; hop += 1) await Promise.resolve();
      return limit(task(3));
    })();
    await flush();
    assert.ok(seen.peak <= 2, `${ticks} microtask hops after A ended: ${seen.peak} tasks ran at once`);
    assert.deepEqual(seen.started, [0, 1, 2], `${ticks} microtask hops after A ended: C starts before D, D waits for a free slot`);
    for (const i of [1, 2, 3]) gates[i].resolve(`value ${i}`);
    await Promise.all([...calls, late]);
    assert.deepEqual(seen.started, [0, 1, 2, 3]);
    assert.ok(seen.peak <= 2, `${ticks} microtask hops after A ended: ${seen.peak} tasks ran at once`);
  }
});

test('a call made while a handed-over task runs waits: a hand-over keeps the slot count', async () => {
  const limit = makeLimiter(1);
  const { gates, seen, task } = gatedTasks(3);
  const calls = [limit(task(0)), limit(task(1))];
  await flush();
  gates[0].resolve('a');
  await flush();
  assert.deepEqual(seen.started, [0, 1], 'the waiter took the slot');
  calls.push(limit(task(2)));
  await flush();
  assert.deepEqual(seen.started, [0, 1], 'no free slot: the new call waits');
  gates[1].resolve('b');
  await flush();
  assert.deepEqual(seen.started, [0, 1, 2]);
  gates[2].resolve('c');
  await Promise.all(calls);
  assert.equal(seen.peak, 1);
});

test('a task that rejects frees its slot for the next waiter and its caller gets the rejection', async () => {
  const limit = makeLimiter(1);
  const { gates, seen, task } = gatedTasks(3);
  const first = limit(task(0));
  const second = limit(task(1));
  const third = limit(task(2));
  const failure = new Error('page failed');
  gates[0].reject(failure);
  await assert.rejects(first, (error) => error === failure);
  await flush();
  assert.deepEqual(seen.started, [0, 1], 'the waiter started although the earlier task failed');
  gates[1].resolve('b');
  gates[2].resolve('c');
  assert.deepEqual(await Promise.all([second, third]), ['b', 'c']);
  assert.equal(seen.peak, 1);
});

test('a task that throws before returning a promise frees its slot and rejects its caller', async () => {
  const limit = makeLimiter(1);
  const failure = new Error('threw at once');
  const first = limit(() => { throw failure; });
  let secondStarted = false;
  const second = limit(async () => { secondStarted = true; return 'after'; });
  await assert.rejects(first, (error) => error === failure);
  await flush();
  assert.ok(secondStarted, 'the waiting call took the freed slot');
  assert.equal(await second, 'after');
});

test('a slot is freed exactly once: after rejections and hand-overs, N tasks still run at once, never more', async () => {
  const limit = makeLimiter(2);
  const { gates, seen, task } = gatedTasks(6);
  const settled = Promise.allSettled(gates.map((_, i) => limit(task(i))));
  gates[0].reject(new Error('first'));
  await flush();
  gates[1].reject(new Error('second'));
  await flush();
  assert.deepEqual(seen.started, [0, 1, 2, 3]);
  for (const i of [2, 3, 4, 5]) gates[i].resolve(i);
  await settled;
  const { gates: later, seen: laterSeen, task: laterTask } = gatedTasks(4);
  const laterCalls = later.map((_, i) => limit(laterTask(i)));
  await flush();
  assert.deepEqual(laterSeen.started, [0, 1], 'an idle limiter still lets exactly N start');
  for (const [i, open] of later.entries()) open.resolve(i);
  await Promise.all(laterCalls);
  assert.equal(seen.peak, 2);
  assert.equal(laterSeen.peak, 2);
});

test('with one slot the tasks run strictly one after another', async () => {
  const limit = makeLimiter(1);
  const { gates, seen, task } = gatedTasks(4);
  const calls = gates.map((_, i) => limit(task(i)));
  for (const [i, open] of gates.entries()) {
    await flush();
    assert.deepEqual(seen.started, Array.from({ length: i + 1 }, (_, k) => k), `task ${i} is the only one running`);
    open.resolve(i);
  }
  assert.deepEqual(await Promise.all(calls), [0, 1, 2, 3]);
  assert.equal(seen.peak, 1);
});

test('a concurrency that is not a whole number >= 1 is a RangeError', () => {
  for (const bad of [0, Number.NaN, 2.5, -1]) assert.throws(() => makeLimiter(bad), RangeError, String(bad));
});
