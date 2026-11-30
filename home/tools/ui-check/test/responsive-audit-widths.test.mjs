// Purpose: browser-free tests for how `auditAll` runs the widths of one state: with batch's `limit` every width goes through it once, in
// widths order, and all of them settle before a failure is thrown (the first in widths order); without it the widths run one after another
// and the first failure stops the loop. A stub browser holds each width at its `newContext` call until the test opens that width's gate, so
// no test depends on timing. Exports: none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { afterEach, beforeEach } from 'node:test';
import { auditAll } from '../commands/responsive.mjs';
import { auditInPage, collectImages } from '../lib/audit.mjs';
import { makeLimiter } from '../lib/batch-schedule.mjs';

const WIDTHS = [320, 390, 768];
const HEIGHT = 900;

/** Let every queued microtask and promise reaction run (setImmediate fires only after the microtask queue is empty). */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A promise the test settles by hand. */
function gate() {
  const open = {};
  open.promise = new Promise((resolve, reject) => Object.assign(open, { resolve, reject }));
  return open;
}

/**
 * A stub browser as strict as the pages `auditWidth` needs (only the calls it makes exist): `newContext` notes the width and waits for that
 * width's gate; a rejected gate is a failing page load, an opened one gives a page that audits with one layout finding named for its width.
 * `target.audit = 'locale'` and `autofocus: false` keep the focus walk and the autofocus call out of the stub.
 */
function stubBrowser(widths) {
  const gates = new Map(widths.map((width) => [width, gate()]));
  const opened = [];
  const closed = [];
  const newContext = async (options) => {
    const { width } = options.viewport;
    opened.push(width);
    await gates.get(width).promise;
    const page = {
      goto: async () => null,
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
      addStyleTag: async () => {},
      waitForFunction: async () => {},
      evaluate: async (fn) => (fn === auditInPage
        ? { findings: [{ check: 'overflow', element: `body@${width}`, detail: `scrolls sideways at ${width}` }], fields: [], texts: [], attributeTexts: [], blocks: [], inlineTargets: [] }
        : fn === collectImages ? { images: [] } : undefined),
      screenshot: async () => {},
      context: () => ({ close: async () => { closed.push(width); } }),
    };
    return { newPage: async () => page };
  };
  return { browser: { newContext }, gates, opened, closed };
}

/** A limit that runs each task at once and counts how often it was called. */
function countingLimit() {
  const counter = { calls: 0 };
  counter.limit = (fn) => {
    counter.calls += 1;
    return fn();
  };
  return counter;
}

/** Start auditAll and keep its outcome, so a test can see whether it has settled yet. */
function start(browser, outDir, widths, limit) {
  const target = { url: 'http://localhost:1/', height: HEIGHT, audit: 'locale', autofocus: false };
  const outcome = { settled: false, value: undefined, error: undefined };
  const promise = auditAll(browser, { widths, target, outDir, ...(limit ? { limit } : {}) });
  promise.then((value) => Object.assign(outcome, { settled: true, value }), (error) => Object.assign(outcome, { settled: true, error }));
  return { promise, outcome };
}

let outDir;
beforeEach(() => { outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-widths-')); });
afterEach(() => { fs.rmSync(outDir, { recursive: true, force: true }); });

test('with a limit, each width goes through it exactly once and every width opens its page, in widths order', async () => {
  const stub = stubBrowser(WIDTHS);
  const counter = countingLimit();
  const { promise } = start(stub.browser, outDir, WIDTHS, counter.limit);
  await flush();
  assert.equal(counter.calls, WIDTHS.length, 'one limit call per width, none skipped or doubled');
  assert.deepEqual(stub.opened, WIDTHS, 'every width started, once each, in widths order');
  for (const open of stub.gates.values()) open.resolve();
  await promise;
  assert.deepEqual(stub.opened, WIDTHS);
});

test('with a real limiter of 2, a third width waits for a slot and the widths still open in order', async () => {
  const stub = stubBrowser(WIDTHS);
  const { promise } = start(stub.browser, outDir, WIDTHS, makeLimiter(2));
  await flush();
  assert.deepEqual(stub.opened, [320, 390]);
  stub.gates.get(390).resolve();
  await flush();
  assert.deepEqual(stub.opened, [320, 390, 768]);
  stub.gates.get(320).resolve();
  stub.gates.get(768).resolve();
  await promise;
});

test('with a limit, results, captures and report rows keep the widths order even when a later width finishes first', async () => {
  const stub = stubBrowser(WIDTHS);
  const { promise } = start(stub.browser, outDir, WIDTHS, countingLimit().limit);
  await flush();
  for (const width of [768, 390, 320]) {
    stub.gates.get(width).resolve();
    await flush();
  }
  assert.deepEqual(stub.closed, [768, 390, 320], 'the widths really finished in the opposite order');
  const result = await promise;
  assert.deepEqual(result.captures.map((c) => c.width), WIDTHS);
  assert.deepEqual(result.captures.map((c) => path.basename(c.file)), WIDTHS.map((width) => `w${width}.png`));
  assert.deepEqual(result.findings.map((f) => f.width), WIDTHS);
  const report = JSON.parse(fs.readFileSync(path.join(outDir, 'report.json'), 'utf8'));
  assert.deepEqual(report.findings.map((f) => f.width), WIDTHS);
});

test('with a limit, a failing width does not reject auditAll while a slower width is still running, and the first failure in widths order is thrown', async () => {
  const stub = stubBrowser(WIDTHS);
  const { outcome } = start(stub.browser, outDir, WIDTHS, countingLimit().limit);
  await flush();
  stub.gates.get(390).reject(new Error('width 390 failed'));
  await flush();
  assert.equal(outcome.settled, false, 'width 320 and 768 are still loading');
  stub.gates.get(768).resolve();
  await flush();
  assert.equal(outcome.settled, false, 'width 320 is still loading');
  stub.gates.get(320).reject(new Error('width 320 failed'));
  await flush();
  assert.equal(outcome.error.message, 'width 320 failed', 'widths order, not the order the failures happened in');
  assert.deepEqual(stub.closed, [768], 'the width that could finish had finished before auditAll rejected');
});

test('with a limit, a slow width that passes finishes before a fast width\'s failure is thrown', async () => {
  const stub = stubBrowser(WIDTHS.slice(0, 2));
  const { outcome } = start(stub.browser, outDir, WIDTHS.slice(0, 2), countingLimit().limit);
  await flush();
  stub.gates.get(390).reject(new Error('width 390 failed'));
  await flush();
  assert.equal(outcome.settled, false);
  assert.deepEqual(stub.closed, []);
  stub.gates.get(320).resolve();
  await flush();
  assert.deepEqual(stub.closed, [320]);
  assert.equal(outcome.error.message, 'width 390 failed');
});

test('without a limit, the widths run one after another in order', async () => {
  const stub = stubBrowser(WIDTHS);
  const { promise } = start(stub.browser, outDir, WIDTHS);
  await flush();
  assert.deepEqual(stub.opened, [320], 'the second width waits for the first');
  stub.gates.get(320).resolve();
  await flush();
  assert.deepEqual(stub.opened, [320, 390]);
  stub.gates.get(390).resolve();
  await flush();
  assert.deepEqual(stub.opened, [320, 390, 768]);
  stub.gates.get(768).resolve();
  const result = await promise;
  assert.deepEqual(result.captures.map((c) => c.width), WIDTHS);
});

test('without a limit, the first failing width stops the loop: later widths never open', async () => {
  const stub = stubBrowser(WIDTHS);
  const { outcome } = start(stub.browser, outDir, WIDTHS);
  await flush();
  stub.gates.get(320).reject(new Error('width 320 failed'));
  await flush();
  assert.equal(outcome.error.message, 'width 320 failed');
  assert.deepEqual(stub.opened, [320]);
});
