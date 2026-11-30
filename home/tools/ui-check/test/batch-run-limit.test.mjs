// Purpose: browser-free tests of `batch`'s whole-run scheduling through executeBatch and the `run` command, against a fake `playwright`
// package (a temp folder passed as --project) whose browser counts the contexts that are open, then fails each page load, so every part
// ends as error records and the run still finishes. Proves: at most `--jobs` responsive page loads at once across ALL states, compare
// captures only after all responsive page work, `--compare-jobs` (default 1, forwarded by `run`, a bad value is a UsageError before any
// launch) and results.json in states-file order. The fake browser's pending loads are released one at a time by the test, oldest first,
// so no test depends on timing. Exports: none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { afterEach, mock } from 'node:test';
import { executeBatch } from '../commands/batch.mjs';
import { run as runCommand } from '../commands/run.mjs';
import { cacheDir } from '../lib/cache.mjs';
import { UsageError } from '../lib/errors.mjs';
import { isolateEach } from './isolated-env.mjs';

const root = isolateEach('batch-run-limit');
const SLOT = '__uiCheckBatchRunLimitFake'; // where the test hands the fake browser to the fake playwright package
const COMPARE_WIDTH = 111; // the Figma frame width of every cache below: a context with this viewport width is a compare capture
const FIGMA_FILE = 'F-1';
const URL_PATH = '/';

afterEach(() => { delete globalThis[SLOT]; });

/** Let every queued microtask and promise reaction run (setImmediate fires only after the microtask queue is empty). */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/**
 * The browser the fake playwright launches. `newContext` notes the page load (responsive or compare, by its viewport width) and waits;
 * `release()` ends the oldest waiting load with a failure, which turns its part into error records.
 */
function fakeBrowser() {
  const seen = {
    launches: 0, responsiveOpen: 0, peakResponsive: 0, responsiveStarted: [], compareOpen: 0, peakCompare: 0, compareStarted: 0,
    atCompareStart: [], // per compare load: responsive loads open and started when it began
  };
  const waiting = [];
  const browser = {
    version: () => 'fake',
    close: async () => {},
    contexts: () => [],
    newContext: async (options) => {
      const { width } = options.viewport;
      const compare = width === COMPARE_WIDTH;
      if (compare) {
        seen.compareOpen += 1;
        seen.compareStarted += 1;
        seen.peakCompare = Math.max(seen.peakCompare, seen.compareOpen);
        seen.atCompareStart.push({ responsiveOpen: seen.responsiveOpen, responsiveStarted: seen.responsiveStarted.length });
      } else {
        seen.responsiveOpen += 1;
        seen.responsiveStarted.push(width);
        seen.peakResponsive = Math.max(seen.peakResponsive, seen.responsiveOpen);
      }
      await new Promise((resolve) => waiting.push(resolve));
      if (compare) seen.compareOpen -= 1;
      else seen.responsiveOpen -= 1;
      throw new Error('fake page stop');
    },
  };
  return { browser, seen, release: () => waiting.shift()?.(), pending: () => waiting.length };
}

/** Hand the fake browser to the fake playwright package; returns the --project folder holding it. */
function installFakePlaywright(fake) {
  const project = path.join(root(), 'project');
  const pkg = path.join(project, 'node_modules', 'playwright');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'playwright', version: '0.0.0', main: 'index.js' }));
  fs.writeFileSync(path.join(pkg, 'index.js'), `exports.chromium = { launch: async () => globalThis[${JSON.stringify(SLOT)}].launch() };\n`);
  globalThis[SLOT] = { launch: async () => { fake.seen.launches += 1; return fake.browser; } };
  return project;
}

/** A Figma cache for one node under the (isolated) HOME, the frame COMPARE_WIDTH wide. */
function writeFigmaCache(node) {
  const dir = cacheDir(FIGMA_FILE, node);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'baseline.png'), 'x');
  fs.writeFileSync(path.join(dir, 'spec.json'), '{}');
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ scale: 1, width: COMPARE_WIDTH, height: COMPARE_WIDTH }));
}

/** @param {{name: string, widths?: number[], figma?: boolean}[]} specs states in file order (surface `s`, state = name) */
function writeStatesFile(specs) {
  const states = specs.map(({ name, widths, figma }, i) => {
    if (figma) writeFigmaCache(`1:${i + 1}`);
    return { surface: 's', state: name, locale: 'en', url: URL_PATH, ...(widths ? { widths } : {}), ...(figma ? { figma: { file: FIGMA_FILE.replace('-', ':'), node: `1:${i + 1}` } } : {}) };
  });
  const file = path.join(root(), 'states.json');
  fs.writeFileSync(file, JSON.stringify({ defaults: { baseUrl: 'http://localhost:1' }, states }));
  return file;
}

/** Run `work` (a promise) while releasing the fake browser's page loads one at a time, oldest first, until it settles. */
async function drive(fake, work) {
  let finished = false;
  const outcome = work.finally(() => { finished = true; });
  outcome.catch(() => {});
  while (!finished) {
    await flush();
    fake.release();
  }
  return outcome;
}

const quiet = () => { mock.method(console, 'error', () => {}); mock.method(console, 'log', () => {}); };

/** executeBatch on the given states with the fake browser; `extra` are more flag values. */
function runStates(specs, extra) {
  quiet();
  const fake = fakeBrowser();
  const values = { states: writeStatesFile(specs), project: installFakePlaywright(fake), out: path.join(root(), 'out'), ...extra };
  return { fake, values, done: () => drive(fake, executeBatch(values)) };
}

const ALL_WIDTHS = [301, 302, 303, 311, 312, 313, 321, 322];
const THREE_STATES = [{ name: 'a', widths: [301, 302, 303] }, { name: 'b', widths: [311, 312, 313], figma: true }, { name: 'c', widths: [321, 322] }];

test('--jobs 2: never more than 2 responsive page loads at once across all states, and 2 at once happen; every width loads once', async () => {
  const { fake, done } = runStates(THREE_STATES, { jobs: '2' });
  await done();
  assert.equal(fake.seen.peakResponsive, 2);
  assert.deepEqual(fake.seen.responsiveStarted.toSorted(), ALL_WIDTHS);
});

test('--jobs 1 runs the responsive page loads of all states strictly one at a time', async () => {
  const { fake, done } = runStates(THREE_STATES, { jobs: '1' });
  await done();
  assert.equal(fake.seen.peakResponsive, 1);
  assert.equal(fake.seen.responsiveStarted.length, ALL_WIDTHS.length);
});

test('every responsive page load of the run, those of a figma state included, is over before the first compare capture starts', async () => {
  const { fake, done } = runStates([...THREE_STATES, { name: 'd', figma: true }], { jobs: '3', 'compare-jobs': '2' });
  await done();
  assert.equal(fake.seen.compareStarted, 2, 'states b and d each have a compare part');
  assert.deepEqual(fake.seen.atCompareStart, [{ responsiveOpen: 0, responsiveStarted: ALL_WIDTHS.length }, { responsiveOpen: 0, responsiveStarted: ALL_WIDTHS.length }]);
});

test('compare captures run one at a time by default', async () => {
  const { fake, done } = runStates([1, 2, 3].map((n) => ({ name: `f${n}`, figma: true })), {});
  await done();
  assert.equal(fake.seen.compareStarted, 3);
  assert.equal(fake.seen.peakCompare, 1);
});

test('--compare-jobs 2 runs two compare captures at once, and no more, whatever --jobs is', async () => {
  const { fake, done } = runStates([1, 2, 3].map((n) => ({ name: `f${n}`, figma: true })), { jobs: '1', 'compare-jobs': '2' });
  await done();
  assert.equal(fake.seen.compareStarted, 3);
  assert.equal(fake.seen.peakCompare, 2);
});

test('a bad --compare-jobs is a UsageError naming --compare-jobs, before any browser launches', async () => {
  for (const bad of ['0', 'x', '', '-1']) {
    const { fake, values } = runStates([{ name: 'f', figma: true }], { 'compare-jobs': bad });
    await assert.rejects(executeBatch(values), (error) => error instanceof UsageError && /--compare-jobs/.test(error.message), JSON.stringify(bad));
    assert.equal(fake.seen.launches, 0, `no launch for ${JSON.stringify(bad)}`);
    mock.restoreAll();
  }
});

test('results.json keeps the states-file order, although the states finished in another order', async () => {
  const { fake, values, done } = runStates([{ name: 'compareFirst', figma: true }, { name: 'widthsSecond', widths: [301] }, { name: 'both', widths: [311], figma: true }], { jobs: '2' });
  await done();
  const records = JSON.parse(fs.readFileSync(path.join(values.out, 'results.json'), 'utf8'));
  assert.deepEqual([...new Set(records.map((r) => r.state))], ['compareFirst', 'widthsSecond', 'both']);
  assert.deepEqual(fake.seen.responsiveStarted, [301, 311], 'the responsive parts ran before the first state\'s compare part, so it finished last');
});

// The `run` command: its --compare-jobs reaches executeBatch. A one-cell matrix keeps `ui-coverage scaffold` from adding states.
const MATRIX = {
  locales: [{ tag: 'en', dir: 'ltr' }],
  widths: [301],
  surfaces: [{ id: 's', kind: 'other', source: 'test/batch-run-limit.test.mjs', controls: 'none: stub states' }],
  cells: [{ surface: 's', state: 'rest', locale: 'en', width: 301, status: 'na', evidence: '', reason: 'the states are hand-made states.json entries' }],
};

/** `run` flags for three figma states and the fake browser. */
function runCommandSetup(extraFlags) {
  const specs = [1, 2, 3].map((n) => ({ name: `f${n}`, figma: true }));
  quiet();
  const fake = fakeBrowser();
  const states = writeStatesFile(specs);
  const matrix = path.join(root(), 'matrix.json');
  fs.writeFileSync(matrix, JSON.stringify(MATRIX));
  const project = installFakePlaywright(fake);
  const argv = ['--matrix', matrix, '--states', states, '--out', path.join(root(), 'out'), '--project', project, ...extraFlags];
  return { fake, argv };
}

test('run --compare-jobs 2 hands the flag on: two compare captures at once', async () => {
  const { fake, argv } = runCommandSetup(['--compare-jobs', '2']);
  await drive(fake, runCommand(argv));
  assert.equal(fake.seen.compareStarted, 3);
  assert.equal(fake.seen.peakCompare, 2);
});

test('run --compare-jobs 0 fails as a UsageError naming --compare-jobs, before any browser launches', async () => {
  const { fake, argv } = runCommandSetup(['--compare-jobs', '0']);
  await assert.rejects(runCommand(argv), (error) => error instanceof UsageError && /--compare-jobs/.test(error.message));
  assert.equal(fake.seen.launches, 0);
});
