// Purpose: browser-free tests for the render inputs of `run --reuse`: the response headers on replay, the mark of a nondeterministic state carried into
// the next round, the old inputs.json shape, an unreadable earlier self-test, the clock probe's `probe not installed` line, the unknown Playwright
// version that never repeats, and the --reuse folder checks of `run` (exit 2). Local http servers on 127.0.0.1 and temp folders only; no browser. Exports: none.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { CLOCK_MARKER, clockProbe, clockReadOf } from '../lib/clock-probe.mjs';
import { replay, replayedOf, reuseVerdict } from '../lib/inputs.mjs';
import { buildLedger, writeLedger } from '../lib/ledger.mjs';
import { playwrightVersion } from '../lib/playwright.mjs';
import { isInputsFile, reuseFrom } from '../lib/reuse.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, '..', 'cli.mjs');
const COVERAGE_CLI = path.join(here, '..', '..', 'ui-coverage', 'ui-coverage.mjs');
const LOCALHOST = '127.0.0.1';
const KEY = 'k-reuse-inputs';
const PAGE_PATH = '/page.html';
const BODY = 'hello';
const CSP = "default-src 'self'";
const UUID_VERSION = /^unknown \([0-9a-f-]{36}\)$/;
const OVERLAP_MESSAGE = "this run's --out is that folder, inside it or around it";

const made = [];
/** A new temp folder, removed when the file's tests end. */
const tempDir = (label) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cs-test-reuse-${label}-`));
  made.push(dir);
  return dir;
};
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/**
 * A local http server whose answer a test changes between calls: `server.answer` = {status, body, headers}.
 * @returns {Promise<{url: string, answer: object, close: () => Promise<void>}>}
 */
async function startServer() {
  const answer = { status: 200, body: BODY, headers: { 'content-type': 'text/html' } };
  const server = http.createServer((request, response) => {
    response.writeHead(answer.status, answer.headers);
    response.end(answer.body);
  });
  await new Promise((resolve) => server.listen(0, LOCALHOST, resolve));
  const url = `http://${LOCALHOST}:${server.address().port}${PAGE_PATH}`;
  return { url, answer, close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }) };
}

/** Run `body(server)` against a fresh local server, closed afterwards. */
async function withServer(body) {
  const server = await startServer();
  try {
    return await body(server);
  } finally {
    await server.close();
  }
}

const requestOf = (url) => ({ method: 'GET', url, headers: {} });

/** The one replay result of `url` now. */
async function replayOnce(url) {
  const request = requestOf(url);
  return (await replay([request])).get(JSON.stringify([request.method, request.url, []]));
}

test('replay: response headers give the same headersSha twice, a new one when a header is added, another when a value changes', async () => {
  await withServer(async (server) => {
    const first = await replayOnce(server.url);
    const again = await replayOnce(server.url);
    assert.match(first.headersSha, /^[0-9a-f]{64}$/);
    assert.equal(again.headersSha, first.headersSha);
    server.answer.headers = { ...server.answer.headers, 'content-security-policy': CSP };
    const added = await replayOnce(server.url);
    assert.notEqual(added.headersSha, first.headersSha);
    server.answer.headers = { ...server.answer.headers, 'content-security-policy': "default-src 'none'" };
    const changed = await replayOnce(server.url);
    assert.notEqual(changed.headersSha, added.headersSha);
    assert.notEqual(changed.headersSha, first.headersSha);
  });
});

test('replay: status and the body hash change the result too, and the unchanged parts stay equal', async () => {
  await withServer(async (server) => {
    const first = await replayOnce(server.url);
    server.answer.body = 'other';
    const otherBody = await replayOnce(server.url);
    assert.notEqual(otherBody.sha256, first.sha256);
    assert.equal(otherBody.status, first.status);
    assert.equal(otherBody.headersSha, first.headersSha);
    server.answer.body = BODY;
    server.answer.status = 404;
    const otherStatus = await replayOnce(server.url);
    assert.equal(otherStatus.status, 404);
    assert.equal(otherStatus.sha256, first.sha256);
  });
});

test('replay: the date and set-cookie headers are not part of headersSha', async () => {
  await withServer(async (server) => {
    server.answer.headers = { ...server.answer.headers, date: 'Mon, 01 Jan 2024 00:00:00 GMT' };
    const first = await replayOnce(server.url);
    server.answer.headers = { ...server.answer.headers, date: 'Tue, 02 Jan 2024 00:00:00 GMT', 'set-cookie': 'a=1' };
    assert.equal((await replayOnce(server.url)).headersSha, first.headersSha);
  });
});

/** The recorded request of an inputs.json, as the collector writes it, taken from a replay of `url`. */
async function recordedRequest(url) {
  const { status, sha256, headersSha } = await replayOnce(url);
  return { method: 'GET', url, status, sha256, headersSha, headers: {} };
}

/** The verdict for a state whose earlier run recorded `recorded`, replayed now. */
async function verdictNow(recorded, url) {
  const requests = [requestOf(url)];
  const prev = { key: KEY, inputs: { requests: [recorded] } };
  return reuseVerdict({ prev, key: KEY, replayed: replayedOf(requests, await replay(requests)) });
}

test('replay + verdict: unchanged headers reuse; an added or changed response header says changed <url>', async () => {
  await withServer(async (server) => {
    const recorded = await recordedRequest(server.url);
    assert.deepEqual(await verdictNow(recorded, server.url), { reuse: true, why: 'unchanged' });
    server.answer.headers = { ...server.answer.headers, 'content-security-policy': CSP };
    assert.deepEqual(await verdictNow(recorded, server.url), { reuse: false, why: `changed ${server.url}` });
    const withCsp = await recordedRequest(server.url);
    server.answer.headers = { ...server.answer.headers, 'content-security-policy': "default-src 'none'" };
    assert.deepEqual(await verdictNow(withCsp, server.url), { reuse: false, why: `changed ${server.url}` });
  });
});

const REST_STATE = { surface: 'card', state: 'rest', locale: 'en', width: 320 };
const SECOND_STATE = { surface: 'card', state: 'hover', locale: 'en', width: 320 };

/** A state object as batch gives reuseFrom one. */
const stateOf = (index, row, url) => ({ index, surface: row.surface, state: row.state, locale: row.locale, url, context: { cookies: [] } });
const dirOf = (state) => `${state.index}-${state.state}`;
const inputsFileOf = (requests, extra = {}) => ({ key: KEY, inputs: { requests, clockReads: [], workers: 0, cookiesSet: [] }, ...extra });

/**
 * An earlier run folder as `run` leaves it: results.json with one record per state, ledger.json (buildLedger + writeLedger, one compare
 * row per state with its own capture bytes), and per state a folder with its report file and, when `inputs` is given, inputs.json.
 * @param {{row: object, index: number, inputs?: object|string|null}[]} states inputs = the object written as inputs.json, a raw string, or null for no file
 * @returns {{from: string, outDir: string, captureOf: (index: number) => string}}
 */
function earlierRun(states) {
  const root = tempDir('earlier');
  const from = path.join(root, 'run1');
  const outDir = path.join(root, 'run2');
  fs.mkdirSync(from, { recursive: true });
  const records = states.map(({ row, index, inputs = null }) => {
    const dir = path.join(from, dirOf({ index, state: row.state }));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'report.json'), '{}');
    const actual = path.join(dir, 'actual.png');
    fs.writeFileSync(actual, `capture of ${row.state}`);
    if (inputs !== null) fs.writeFileSync(path.join(dir, 'inputs.json'), typeof inputs === 'string' ? inputs : JSON.stringify(inputs));
    return { ...row, part: 'compare', status: 'pass', findings: [], evidence: path.join(dir, 'report.json'), images: { actual, diff: path.join(dir, 'diff.png') } };
  });
  fs.writeFileSync(path.join(from, 'results.json'), JSON.stringify(records));
  writeLedger(from, buildLedger(records, { renderer: { platform: 'test', chromium: '0' } }));
  return { from, outDir, captureOf: (index) => path.join(from, dirOf({ index, state: states.find((s) => s.index === index).row.state }), 'actual.png') };
}

/** A self-test folder beside the earlier run's ledger: a second ledger whose rows hold `captures` (state name -> bytes of its second capture). */
function writeSelfTest(from, captures) {
  const dir = path.join(from, 'self-test');
  fs.mkdirSync(dir, { recursive: true });
  const records = Object.entries(captures).map(([state, bytes]) => {
    const actual = path.join(dir, `${state}.png`);
    fs.writeFileSync(actual, bytes);
    return { ...REST_STATE, state, part: 'compare', status: 'pass', findings: [], images: { actual } };
  });
  writeLedger(dir, buildLedger(records, { renderer: { platform: 'test', chromium: '0' } }));
  return dir;
}

/** reuseFrom for the given states of an earlier run; `keys` default to KEY for each. */
function reuseRun(earlier, states) {
  const keys = new Map(states.map((state) => [state.index, KEY]));
  return reuseFrom({ from: earlier.from, todo: states, keys, outDir: earlier.outDir, dirOf });
}

test('a state marked nondeterministic in an earlier inputs.json is not reused, says so, and stays marked for the new inputs.json', async () => {
  await withServer(async (server) => {
    const inputs = inputsFileOf([await recordedRequest(server.url)], { nondeterministic: true });
    const earlier = earlierRun([{ row: REST_STATE, index: 0, inputs }]);
    const result = await reuseRun(earlier, [stateOf(0, REST_STATE, server.url)]);
    assert.equal(result.summary.reused, 0);
    assert.deepEqual(result.summary.whys, [{ why: 'nondeterministic in an earlier run', count: 1 }]);
    assert.deepEqual([...result.nondeterministic], [0]);
    assert.deepEqual(result.todo.map((state) => state.index), [0]);
  });
});

test('a state with the same key and unchanged replay and no mark is reused and not marked', async () => {
  await withServer(async (server) => {
    const earlier = earlierRun([{ row: REST_STATE, index: 0, inputs: inputsFileOf([await recordedRequest(server.url)]) }]);
    const result = await reuseRun(earlier, [stateOf(0, REST_STATE, server.url)]);
    assert.deepEqual(result.summary, { from: earlier.from, reused: 1, rendered: 0, whys: [], indexes: [0] });
    assert.equal(result.nondeterministic.size, 0);
    assert.equal(fs.readFileSync(path.join(earlier.outDir, dirOf({ index: 0, state: 'rest' }), 'actual.png'), 'utf8'), 'capture of rest');
    assert.equal(result.kept.get(0)[0].reused, earlier.from);
  });
});

test('a state named nondeterministic by the earlier self-test is marked even with no earlier inputs.json, and a state it names equal is not', async () => {
  await withServer(async (server) => {
    const earlier = earlierRun([
      { row: REST_STATE, index: 0, inputs: null },
      { row: SECOND_STATE, index: 1, inputs: inputsFileOf([await recordedRequest(server.url)]) },
    ]);
    writeSelfTest(earlier.from, { rest: 'another capture of rest', hover: 'capture of hover' });
    const result = await reuseRun(earlier, [stateOf(0, REST_STATE, server.url), stateOf(1, SECOND_STATE, server.url)]);
    assert.deepEqual([...result.nondeterministic], [0]);
    assert.deepEqual(result.summary.whys, [{ why: 'no earlier inputs', count: 1 }]);
    assert.deepEqual(result.summary.indexes, [1]);
  });
});

test('a state the earlier self-test names nondeterministic is not reused even when its earlier inputs.json is unmarked and its replay matches', async () => {
  await withServer(async (server) => {
    const earlier = earlierRun([{ row: REST_STATE, index: 0, inputs: inputsFileOf([await recordedRequest(server.url)]) }]);
    writeSelfTest(earlier.from, { rest: 'another capture of rest' });
    const result = await reuseRun(earlier, [stateOf(0, REST_STATE, server.url)]);
    assert.deepEqual(result.summary.whys, [{ why: 'nondeterministic in an earlier run', count: 1 }]);
    assert.deepEqual([...result.nondeterministic], [0]);
  });
});

const FULL_INPUTS = Object.freeze({
  key: KEY,
  inputs: { requests: [{ method: 'GET', url: `http://${LOCALHOST}/a`, status: 200, sha256: 'a'.repeat(64), headersSha: 'b'.repeat(64), headers: {} }], clockReads: [], workers: 0, cookiesSet: [] },
});

/** FULL_INPUTS with the `inputs` field `name` replaced by `value` (removed when undefined). */
function withInput(name, value) {
  const { [name]: removed, ...rest } = FULL_INPUTS.inputs;
  return { ...FULL_INPUTS, inputs: value === undefined ? rest : { ...rest, [name]: value } };
}

test('isInputsFile: a full file is accepted, with and without nondeterministic and randomSame', () => {
  assert.equal(isInputsFile(FULL_INPUTS), true);
  assert.equal(isInputsFile({ ...FULL_INPUTS, nondeterministic: true }), true);
  assert.equal(isInputsFile({ ...FULL_INPUTS, randomSame: true }), true);
  assert.equal(isInputsFile({ ...FULL_INPUTS, nondeterministic: false, randomSame: false }), true);
});

test('isInputsFile: an old file without clockReads is refused', () => assert.equal(isInputsFile(withInput('clockReads', undefined)), false));
test('isInputsFile: an old file without workers is refused', () => assert.equal(isInputsFile(withInput('workers', undefined)), false));
test('isInputsFile: an old file without cookiesSet is refused', () => assert.equal(isInputsFile(withInput('cookiesSet', undefined)), false));

test('isInputsFile: a wrong type in clockReads, workers or cookiesSet is refused', () => {
  for (const [name, value] of [['clockReads', 'Date.now'], ['clockReads', [1]], ['workers', '0'], ['workers', null], ['cookiesSet', {}], ['cookiesSet', [true]]]) {
    assert.equal(isInputsFile(withInput(name, value)), false, `${name} = ${JSON.stringify(value)}`);
  }
});

test('reuseFrom: an inputs.json of the old shape (no clockReads, workers, cookiesSet) renders with why "no earlier inputs"', async () => {
  await withServer(async (server) => {
    const request = await recordedRequest(server.url);
    const oldShape = { key: KEY, inputs: { requests: [request], failed: 0, sockets: [], serviceWorkers: 0, foreign: [] } };
    const earlier = earlierRun([{ row: REST_STATE, index: 0, inputs: oldShape }]);
    const result = await reuseRun(earlier, [stateOf(0, REST_STATE, server.url)]);
    assert.equal(result.summary.reused, 0);
    assert.deepEqual(result.summary.whys, [{ why: 'no earlier inputs', count: 1 }]);
  });
});

test('reuseFrom: an unreadable earlier self-test ledger makes a state with earlier inputs render, though its key and replay match', async () => {
  await withServer(async (server) => {
    const earlier = earlierRun([{ row: REST_STATE, index: 0, inputs: inputsFileOf([await recordedRequest(server.url)]) }]);
    const selfTest = path.join(earlier.from, 'self-test');
    fs.mkdirSync(selfTest);
    fs.writeFileSync(path.join(selfTest, 'ledger.json'), '{');
    const result = await reuseRun(earlier, [stateOf(0, REST_STATE, server.url)]);
    assert.equal(result.summary.reused, 0);
    assert.deepEqual(result.summary.whys, [{ why: 'earlier self-test unreadable', count: 1 }]);
  });
});

/** The console.debug lines clockProbe(CLOCK_MARKER) reports in a vm context made from `globals`. */
function probeLines(globals, afterInstall = '') {
  const lines = [];
  const context = vm.createContext({ console: { debug: (line) => lines.push(line) }, ...globals });
  vm.runInContext(`(${clockProbe.toString()})(${JSON.stringify(CLOCK_MARKER)}); ${afterInstall}`, context);
  return lines;
}

test('clock probe: an install that throws (no Crypto or Performance in the page) reports "probe not installed", which clockReadOf names', () => {
  const lines = probeLines({});
  assert.deepEqual(lines, [`${CLOCK_MARKER}probe not installed`]);
  assert.equal(clockReadOf(lines[0]), 'probe not installed');
});

test('clock probe: where the install works it reports nothing until a read, and then the read, never "probe not installed"', () => {
  class Crypto { getRandomValues(array) { return array; } randomUUID() { return 'x'; } }
  class Performance { get timeOrigin() { return 0; } }
  assert.deepEqual(probeLines({ Crypto, Performance }), []);
  assert.deepEqual(probeLines({ Crypto, Performance }, 'Math.random();'), [`${CLOCK_MARKER}Math.random`]);
});

test('reuseVerdict: a state whose clockReads hold "probe not installed" renders, also when random reads are proven', () => {
  const url = `http://${LOCALHOST}/a`;
  const request = { method: 'GET', url, status: 200, sha256: 'a'.repeat(64), headersSha: 'b'.repeat(64), headers: {} };
  const replayed = new Map([[`GET ${url}`, { status: 200, sha256: request.sha256, headersSha: request.headersSha }]]);
  for (const randomSame of [false, true]) {
    const prev = { key: KEY, randomSame, inputs: { requests: [request], clockReads: ['probe not installed'] } };
    assert.deepEqual(reuseVerdict({ prev, key: KEY, replayed }), { reuse: false, why: 'reads the clock or random values (probe not installed)' }, `randomSame ${randomSame}`);
  }
  const clean = { key: KEY, inputs: { requests: [request], clockReads: [] } };
  assert.deepEqual(reuseVerdict({ prev: clean, key: KEY, replayed }), { reuse: true, why: 'unchanged' });
});

/** A project folder with a fake `playwright` package; with a `core` version also node_modules/playwright-core. */
function fakeProject(label, core) {
  const dir = tempDir(label);
  const pkg = path.join(dir, 'node_modules', 'playwright');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'playwright', version: '0.0.1', main: 'index.js' }));
  fs.writeFileSync(path.join(pkg, 'index.js'), 'module.exports = { chromium: {} };');
  if (core !== undefined) {
    const corePkg = path.join(dir, 'node_modules', 'playwright-core');
    fs.mkdirSync(corePkg, { recursive: true });
    fs.writeFileSync(path.join(corePkg, 'package.json'), JSON.stringify({ name: 'playwright-core', version: core, main: 'index.js' }));
    fs.writeFileSync(path.join(corePkg, 'index.js'), 'module.exports = {};');
  }
  return dir;
}

test('playwrightVersion: a Playwright without playwright-core never gives the same version twice, so no state reuses', () => {
  const project = fakeProject('nocore');
  const options = { env: {}, toolDir: tempDir('tool') };
  const first = playwrightVersion(project, options);
  const second = playwrightVersion(project, options);
  assert.match(first, UUID_VERSION);
  assert.match(second, UUID_VERSION);
  assert.notEqual(first, second);
});

test('playwrightVersion: the version of playwright-core is returned and repeats; another version gives another value', () => {
  const options = { env: {}, toolDir: tempDir('tool') };
  const nine = fakeProject('core9', '9.9.9');
  assert.equal(playwrightVersion(nine, options), '9.9.9');
  assert.equal(playwrightVersion(nine, options), '9.9.9');
  assert.equal(playwrightVersion(fakeProject('core8', '8.8.8'), options), '8.8.8');
});

/** A matrix and a one-state states file in a temp folder, and the env a `run` child gets (own HOME, no UI_CHECK_PROJECT). */
function runProject() {
  const root = fs.realpathSync.native(tempDir('cli'));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: home, UI_COVERAGE_STATE_DIR: path.join(root, 'state'), UI_CHECK_PROJECT: '' };
  const matrix = path.join(root, 'm.json');
  const init = spawnSync(process.execPath, [COVERAGE_CLI, 'init', matrix, '--locales', 'en:ltr', '--widths', '320', '--surfaces', 'card'], { env, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const page = path.join(root, 'page.html');
  fs.writeFileSync(page, '<!doctype html><title>x</title>');
  const states = { defaults: {}, states: [{ surface: 'card', state: 'rest', locale: 'en', widths: [320], url: `file://${page}`, steps: [] }] };
  fs.writeFileSync(path.join(root, 'states.json'), JSON.stringify(states));
  return { root, env, matrix };
}

/** A finished earlier run's two files: only their existence and bytes count. */
function writeRunFiles(dir, { ledger = true, results = true } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  if (ledger) fs.writeFileSync(path.join(dir, 'ledger.json'), '{"states":[]}');
  if (results) fs.writeFileSync(path.join(dir, 'results.json'), '[]');
}

/** `ui-check run --reuse <reuse> --out <out>`; --project names a folder with no Playwright, so a run that passes the checks stops at the lookup. */
function runReuse({ root, env, matrix }, out, reuse) {
  return spawnSync(process.execPath, [CLI, 'run', '--matrix', matrix, '--out', out, '--reuse', reuse, '--project', path.join(root, 'no-playwright')], { cwd: root, env, encoding: 'utf8' });
}

const snapshot = (dir) => ['ledger.json', 'results.json'].map((name) => fs.readFileSync(path.join(dir, name), 'utf8'));

/** The run is refused as a usage error that names the overlap, before anything runs, and the files of `kept` are as they were. */
function assertOverlapRefused(child, kept) {
  const before = kept.map(snapshot);
  assert.equal(child.status, 2, `${child.stdout}${child.stderr}`);
  assert.match(child.stderr, /^usage\/setup error: --reuse .*: this run's --out is that folder, inside it or around it/m);
  assert.ok(child.stderr.includes(OVERLAP_MESSAGE), child.stderr);
  assert.equal(child.stdout, '');
  assert.deepEqual(kept.map(snapshot), before);
}

test('cli: run with --reuse equal to --out exits 2 with the overlap message and leaves the earlier run untouched', () => {
  const project = runProject();
  const folder = path.join(project.root, 'run1');
  writeRunFiles(folder);
  const before = snapshot(folder);
  assertOverlapRefused(runReuse(project, folder, folder), [folder]);
  assert.deepEqual(snapshot(folder), before);
});

test('cli: run with --reuse inside --out exits 2 with the overlap message', () => {
  const project = runProject();
  const out = path.join(project.root, 'out');
  const reuse = path.join(out, 'run1');
  writeRunFiles(reuse);
  assertOverlapRefused(runReuse(project, out, reuse), [reuse]);
});

test('cli: run with --out inside --reuse exits 2 with the overlap message and leaves the earlier run untouched', () => {
  const project = runProject();
  const reuse = path.join(project.root, 'run1');
  writeRunFiles(reuse);
  assertOverlapRefused(runReuse(project, path.join(reuse, 'next'), reuse), [reuse]);
  assert.equal(fs.existsSync(path.join(reuse, 'next')), false);
});

test('cli: a distinct sibling --reuse folder holding ledger.json and results.json is not refused by the overlap check', () => {
  const project = runProject();
  const reuse = path.join(project.root, 'run1');
  writeRunFiles(reuse);
  const child = runReuse(project, path.join(project.root, 'run2'), reuse);
  assert.equal(child.status, 2, `${child.stdout}${child.stderr}`);
  assert.ok(!child.stderr.includes(OVERLAP_MESSAGE), child.stderr);
  assert.ok(!child.stderr.includes('needs both ledger.json and results.json'), child.stderr);
  assert.match(child.stderr, /Playwright not found/); // the run went on to the browser lookup and stopped there
});

test('cli: a --reuse folder without ledger.json or without results.json exits 2 naming both files', () => {
  const project = runProject();
  for (const [name, files] of [['no-ledger', { ledger: false }], ['no-results', { results: false }]]) {
    const reuse = path.join(project.root, name);
    writeRunFiles(reuse, files);
    const child = runReuse(project, path.join(project.root, `out-${name}`), reuse);
    assert.equal(child.status, 2, name);
    assert.match(child.stderr, /^usage\/setup error: --reuse .*: needs both ledger\.json and results\.json there/m, name);
    assert.ok(!child.stderr.includes(OVERLAP_MESSAGE), name);
  }
});
