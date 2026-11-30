// Purpose: browser-free tests for the run clock (lib/timing.mjs: `timed` adds per phase, records nothing with no clock, keeps the time
// of a throw), the ledger `timing` key and the `time:` line of `run`'s output (reportLines: its text and its place right after the
// counts line). Exports: none. Invariant: every test that starts a clock stops it, because the clock is module state.
import assert from 'node:assert/strict';
import path from 'node:path';
import test, { mock } from 'node:test';
import { describeConditions } from '../../ui-coverage/lib/conditions.mjs';
import { reportLines } from '../commands/run.mjs';
import { buildLedger } from '../lib/ledger.mjs';
import { formatTiming, startClock, stopClock, timed } from '../lib/timing.mjs';
import { isolateEach } from './isolated-env.mjs';

isolateEach('timing');
const READ_STEP_MS = 5; // every Date.now() read of the stub moves the time on by this much, so one `timed` call takes 5 ms
const COUNTS_LINE = 'records: 0, pass 0, fail 0';
const TIME_LINE = 'time: wall 2.5s; load 1.0s (phase sums add up parallel work)';
const TIMING = { wallMs: 2500, phases: { load: 1000 } };

function stubNow() {
  let now = 0;
  mock.method(Date, 'now', () => (now += READ_STEP_MS));
}

/** The input of reportLines for a run of no records: only the batch (and the self-test) differ between the tests. */
function reportInput({ batch, determinism }) {
  return { facts: { rule: 'default', conditions: null }, batch, determinism, check: { out: 'check out' }, ok: true, outDir: 'o' };
}

test('two timed calls on one clock add up', async () => {
  stubNow();
  const clock = startClock();
  try {
    await timed('load', async () => {});
    await timed('load', async () => {});
  } finally {
    stopClock();
  }
  assert.equal(clock.load, 2 * READ_STEP_MS);
});

test('with no active clock timed records nothing and returns the value of the function', async () => {
  const clock = startClock();
  stopClock();
  assert.equal(await timed('load', async () => 42), 42);
  assert.deepEqual(clock, {});
});

test('a throwing function still adds its time and rethrows', async () => {
  stubNow();
  const clock = startClock();
  try {
    await assert.rejects(
      timed('load', () => {
        throw new Error('boom');
      }),
      /boom/,
    );
  } finally {
    stopClock();
  }
  assert.equal(clock.load, READ_STEP_MS);
});

test('buildLedger keeps timing when given and has no timing key without it', () => {
  assert.deepEqual(buildLedger([], { renderer: {}, timing: TIMING }).timing, TIMING);
  assert.equal('timing' in buildLedger([], { renderer: {} }), false);
});

test('reportLines puts the time line right after the counts line and before the batch lines', () => {
  const batch = { records: [], lines: ['batch line'], ledger: { timing: TIMING } };
  assert.deepEqual(reportLines(reportInput({ batch })), [
    'rule: default',
    describeConditions(null),
    COUNTS_LINE,
    TIME_LINE,
    'batch line',
    'ui-coverage check:',
    'check out',
    `result: PASS run - ${COUNTS_LINE} - results ${path.join('o', 'results.json')}`,
  ]);
});

test('reportLines names the self-test in the time line when determinism.ms is given', () => {
  const batch = { records: [], lines: ['batch line'], ledger: { timing: TIMING } };
  const determinism = { ok: true, lines: ['self-test: PASS - 0 captures identical twice'], ms: 400 };
  const lines = reportLines(reportInput({ batch, determinism }));
  assert.equal(lines[3], 'time: wall 2.5s; load 1.0s; self-test 0.4s (phase sums add up parallel work)');
  assert.equal(lines[lines.indexOf('ui-coverage check:') - 1], determinism.lines[0]);
});

test('reportLines has no time line when the ledger has no timing or there is no ledger', () => {
  for (const batch of [
    { records: [], lines: ['batch line'], ledger: { states: [] } },
    { records: [], lines: ['batch line'] },
  ]) {
    const lines = reportLines(reportInput({ batch }));
    assert.equal(lines[3], 'batch line');
    assert.equal(
      lines.some((line) => line.startsWith('time:')),
      false,
    );
  }
});

test('formatTiming lists the wall time and the phases above 0 ms in phase order', () => {
  assert.equal(formatTiming({ wallMs: 2500, phases: { settle: 1500, load: 1000 } }), 'time: wall 2.5s; load 1.0s, settle 1.5s (phase sums add up parallel work)');
});
