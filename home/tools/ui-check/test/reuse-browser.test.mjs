// Purpose: Chromium tests (need UI_CHECK_PROJECT) of `run --reuse` end to end: one round, then a second round that reads the first (`reused` in results.json,
// the `reuse:` line). Pages come from a 127.0.0.1 server of this file, one page per clock or random source the probe watches, a web worker and a cookie;
// the key parts (header, Playwright version, host fonts, Figma files, time zone) and the marks that last (nondeterministic, an unreadable earlier round) are
// each changed between two rounds. Exports: none.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { cacheDir } from '../lib/cache.mjs';

const run = promisify(execFile);
const project = process.env.UI_CHECK_PROJECT;
const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'cli.mjs');
const fixtureScript = path.join(here, 'fixtures', 'self-test.mjs');
const fontFixture = path.join(here, 'fixtures', 'fonts', 'inter-600-ascii.woff');
// A short root: os.tmpdir() on macOS is a long /var/folders path; Windows has no /tmp.
const SHORT_ROOT = process.platform === 'win32' ? os.tmpdir() : '/tmp';
const JSON_INDENT = 2;
const FIGMA_FILE = 'SELFTEST'; // the Figma cache fixtures/self-test.mjs writes: nodes 1:1, 1:2 and 1:3
const WIDTH = 320;
const STATE = 'rest';
const PAGE = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div id="box" style="width:300px;height:120px;background:#1f6feb"></div>';
const CHANGED = 'state, tool, renderer or design changed';
const NO_INPUTS = 'no earlier inputs';
const CLOCK = 'reads the clock or random values';
const RANDOM_UNPROVEN = 'reads random values with no self-test proof';
// A page that could not read Temporal tells the server, so the test says so instead of passing on a page that read nothing.
const NO_TEMPORAL_PATH = '/no-temporal';
const ADDED_FONT = 'zz-reuse.woff';
const OTHER_PLAYWRIGHT_VERSION = '1.62.2';

// One page per source the clock probe watches. `reason` is what `run` prints for the state that reads only that source.
const SOURCES = [
  { name: 'clk', reads: 'Date.now', script: 'document.title = String(Date.now() > 0);', reason: `${CLOCK} (Date.now)` },
  { name: 'rnd', reads: 'Math.random', script: 'document.title = String(Math.random() > 2);', reason: `${RANDOM_UNPROVEN} (Math.random)` },
  { name: 'crypto', reads: 'crypto.getRandomValues', script: 'document.title = String(crypto.getRandomValues(new Uint8Array(1)).length);', reason: `${RANDOM_UNPROVEN} (crypto.getRandomValues)` },
  { name: 'uuid', reads: 'crypto.randomUUID', script: 'document.title = String(crypto.randomUUID().length);', reason: `${RANDOM_UNPROVEN} (crypto.randomUUID)` },
  { name: 'perf', reads: 'performance.timeOrigin', script: 'document.title = String(performance.timeOrigin > 0);', reason: `${CLOCK} (performance.timeOrigin)` },
  { name: 'intl', reads: 'Intl.DateTimeFormat format() with no date', script: "document.title = String(new Intl.DateTimeFormat('en').format().length);", reason: `${CLOCK} (Intl format with no date)` },
  { name: 'newdate', reads: 'new Date()', script: 'document.title = String(new Date().getTime() > 0);', reason: `${CLOCK} (new Date())` },
  { name: 'datecall', reads: 'Date()', script: 'document.title = String(Date().length);', reason: `${CLOCK} (Date())` },
  { name: 'temporal', reads: 'Temporal.Now.instant', script: `if (self.Temporal) document.title = String(Temporal.Now.instant().epochMilliseconds > 0); else new Image().src = '${NO_TEMPORAL_PATH}';`, reason: `${CLOCK} (Temporal.Now.instant)` },
  { name: 'worker', reads: 'a web worker', script: "new Worker(URL.createObjectURL(new Blob(['postMessage(1)'])));", reason: 'web worker' },
];
const PLAIN = ['a', 'hdr']; // pages that read nothing: they reuse
// The box width is the number of performance.now() calls that fit in 0.5 ms, which differs on every load (the page load time alone repeated too
// often): the probe does not watch performance.now(), so only a self-test sees it.
const UNPROBED_RANDOM_SCRIPT = "var start = performance.now(), calls = 0; while (performance.now() - start < 0.5) calls++; document.getElementById('box').style.width = (calls % 240 + 10) + 'px';";
const SOURCE_STATES = [...PLAIN, ...SOURCES.map((source) => source.name), 'cookie']; // the 13 states of the round trip
// States with a Figma baseline (compare part): the cache node each one reads, so one test can change a state's Figma files and no other state's.
const FIGMA_STATES = [{ name: 'fig1', node: '1:1' }, { name: 'fig2', node: '1:2' }, { name: 'fig3', node: '1:3', map: true }, { name: 'nd2', node: '1:3' }];
const FIGMA_MAP = { '1:1': 'body' };

/** Playwright's browser cache. The run gets HOME=<temp folder>, so Playwright would look for its browsers under that folder; this keeps the real cache (same rule as playwright-core's computeDefaultCacheDirectory). */
function browsersPath() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  const cacheRoots = {
    win32: process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    darwin: path.join(os.homedir(), 'Library', 'Caches'),
  };
  const cacheRoot = cacheRoots[process.platform] ?? (process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'));
  return path.join(cacheRoot, 'ms-playwright');
}

/** The pages by name, as the server sends them. */
function pages() {
  const all = new Map(['a', 'hdr', 'cookie', 'fig1', 'fig2', 'fig3'].map((name) => [name, PAGE]));
  for (const { name, script } of SOURCES) all.set(name, `${PAGE}<script>${script}</script>`);
  all.set('nd2', `${PAGE}<script>${UNPROBED_RANDOM_SCRIPT}</script>`);
  return all;
}

/**
 * A 127.0.0.1 server on a free port. `headers` maps a page name to the response headers it sends (the cookie page always sets one; a test adds
 * others between rounds); `temporalMissing` counts the pages that found no Temporal.
 */
async function startServer() {
  const site = pages();
  const server = { headers: { cookie: { 'set-cookie': 'x=1' } }, temporalMissing: 0, port: 0, close: () => {} };
  const listener = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    if (pathname === NO_TEMPORAL_PATH) {
      server.temporalMissing += 1;
      response.writeHead(204).end();
      return;
    }
    const name = pathname.replace(/^\/|\.html$/g, '');
    if (!site.has(name)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...server.headers[name] }).end(site.get(name));
  });
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  server.port = listener.address().port;
  server.close = () => new Promise((resolve) => {
    listener.close(resolve);
    listener.closeAllConnections();
  });
  return server;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, JSON_INDENT)}\n`);

/**
 * The project folder of the tests: fixtures/self-test.mjs's folder (matrix, Figma cache under <dir>/.cache/figma; HOME = this folder, so no network),
 * with a states.json of the http states of the server.
 */
async function makeProject(dir, server) {
  await run(process.execPath, [fixtureScript, dir]);
  fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify(FIGMA_MAP));
  const figma = new Map(FIGMA_STATES.map((state) => [state.name, state]));
  const entry = (name) => ({
    surface: name,
    state: STATE,
    url: `http://127.0.0.1:${server.port}/${name}.html`,
    widths: [WIDTH],
    ...(figma.has(name) ? { figma: { file: FIGMA_FILE, node: figma.get(name).node, ...(figma.get(name).map ? { map: path.join(dir, 'map.json') } : {}) } } : {}),
  });
  writeJson(path.join(dir, 'states.json'), { states: [...SOURCE_STATES, ...FIGMA_STATES.map((state) => state.name)].map(entry) });
}

/**
 * One `ui-check run` of the project folder. It exits 1 on every round (the white Figma baseline never matches), so the exit is not read: a round that
 * did not get as far as results.json fails the test with its output.
 * @param {{dir: string, tmp: string}} world
 * @param {{out: string, reuse?: string, only?: string[], selfTest?: boolean, project?: string, env?: Record<string, string>}} round
 * @returns {Promise<{out: string, stdout: string, reuseLine: string|undefined, reused: Set<string>, rendered: Set<string>}>} reused and rendered: the surfaces whose records carry `reused` or not
 */
async function runRound(world, { out, reuse, only, selfTest = false, project: playwright = project, env = {} }) {
  const outDir = path.join(world.dir, out);
  const args = [cli, 'run', '--matrix', 'matrix.json', '--project', playwright, '--out', outDir];
  if (reuse !== undefined) args.push('--reuse', path.join(world.dir, reuse));
  if (only !== undefined) args.push('--only', only.join(','));
  if (selfTest) args.push('--self-test');
  const childEnv = { ...process.env, HOME: world.dir, USERPROFILE: world.dir, TMPDIR: world.tmp, PLAYWRIGHT_BROWSERS_PATH: browsersPath(), TZ: 'UTC', ...env }; // USERPROFILE: os.homedir() on Windows reads it
  let stdout;
  let stderr;
  try {
    ({ stdout, stderr } = await run(process.execPath, args, { cwd: world.dir, env: childEnv }));
  } catch (error) {
    ({ stdout, stderr } = error);
  }
  const resultsFile = path.join(outDir, 'results.json');
  assert.ok(fs.existsSync(resultsFile), `the round wrote no results.json\n${stdout}\n${stderr}`);
  const records = readJson(resultsFile);
  const reused = new Set(records.filter((record) => record.reused !== undefined).map((record) => record.surface));
  const rendered = new Set(records.filter((record) => record.reused === undefined).map((record) => record.surface));
  return { out: outDir, stdout, reuseLine: stdout.match(/^reuse: .*$/m)?.[0], reused, rendered };
}

/** The folder of one state inside a run folder (`<index>-<surface>--<state>--default`). */
function stateFolder(out, surface) {
  const name = fs.readdirSync(out).find((entry) => new RegExp(`^\\d+-${surface}--`).test(entry));
  assert.ok(name !== undefined, `${out} holds no folder for the state ${surface}`);
  return path.join(out, name);
}

const inputsFile = (out, surface) => path.join(stateFolder(out, surface), 'inputs.json');
const sorted = (names) => [...names].sort();

let sharedWorld;
const cleanups = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

/**
 * The folder every test works in, made on first use: the project, the server, `run1` (every state rendered once) and `all` (the 13 states of the round
 * trip again with --reuse run1, the same inputs).
 */
function world() {
  sharedWorld ??= (async () => {
    const root = fs.mkdtempSync(path.join(SHORT_ROOT, 'cs-test-uic-reuse-'));
    const created = { root, dir: path.join(root, 'proj'), tmp: path.join(root, 'tmp') };
    fs.mkdirSync(created.tmp);
    const server = await startServer();
    cleanups.push(async () => {
      await server.close();
      fs.rmSync(root, { recursive: true, force: true });
    });
    await makeProject(created.dir, server);
    const run1 = await runRound(created, { out: 'run1' });
    const all = await runRound(created, { out: 'all', reuse: 'run1', only: SOURCE_STATES });
    return { ...created, server, run1, all };
  })();
  return sharedWorld;
}

// ---- one page per source: run2 of the 13 states renders each of them for its own reason, and only the two plain pages reuse ----

for (const { name, reads, reason } of SOURCES) {
  test(`a page that reads ${reads} renders again in the next round, for that reason`, { skip: !project }, async () => {
    const { all, run1, server } = await world();
    if (name === 'temporal') assert.equal(server.temporalMissing, 0, 'this Chromium has no Temporal: the page could not read Temporal.Now, so this case proves nothing');
    assert.ok(all.rendered.has(name), `${name} was reused from ${run1.out}: ${all.reuseLine}`);
    assert.ok(all.reuseLine?.includes(`${reason} x1`), `no "${reason} x1" in: ${all.reuseLine}`);
  });
}

test('a page that sets a cookie renders again in the next round, for that reason', { skip: !project }, async () => {
  const { all, server } = await world();
  assert.ok(all.rendered.has('cookie'), `cookie was reused: ${all.reuseLine}`);
  assert.ok(all.reuseLine?.includes(`sets a cookie http://127.0.0.1:${server.port}/cookie.html x1`), `no cookie reason in: ${all.reuseLine}`);
});

test('the plain pages reuse in the next round and nothing else does', { skip: !project }, async () => {
  const { all, run1 } = await world();
  assert.deepEqual(sorted(all.reused), sorted(PLAIN), all.reuseLine);
  assert.equal(all.rendered.size, SOURCE_STATES.length - PLAIN.length);
  assert.ok(all.reuseLine?.startsWith(`reuse: ${PLAIN.length} of ${SOURCE_STATES.length} states reused; rendered: `), all.reuseLine);
  const reusedFrom = new Set(readJson(path.join(all.out, 'results.json')).filter((record) => record.reused).map((record) => record.reused));
  assert.deepEqual([...reusedFrom], [run1.out]);
});

// ---- every state that reuses is a copy inside the new run folder ----

test('an unchanged set of static pages reuses every state and the new run folder holds the copies', { skip: !project }, async () => {
  const { dir, tmp, run1 } = await world();
  const round = await runRound({ dir, tmp }, { out: 'same', reuse: 'run1', only: [...PLAIN, ...FIGMA_STATES.filter((state) => state.name !== 'nd2').map((state) => state.name)] });
  assert.equal(round.rendered.size, 0, round.reuseLine);
  assert.equal(round.reuseLine, 'reuse: 5 of 5 states reused; rendered: none');
  const records = readJson(path.join(round.out, 'results.json'));
  const compared = records.filter((record) => record.images?.actual !== undefined);
  assert.ok(compared.length > 0, 'no compare record to check the image paths of');
  for (const record of records) {
    assert.equal(record.reused, run1.out);
    assert.ok(record.evidence.startsWith(round.out + path.sep), `evidence still points into the earlier run: ${record.evidence}`);
    assert.ok(fs.existsSync(record.evidence), `${record.evidence} was not copied`);
  }
  for (const { images } of compared) {
    assert.ok(images.actual.startsWith(round.out + path.sep), `images.actual still points into the earlier run: ${images.actual}`);
    assert.ok(fs.existsSync(images.actual), `${images.actual} was not copied`);
  }
  for (const surface of [...PLAIN, 'fig1']) assert.deepEqual(readJson(inputsFile(round.out, surface)), readJson(inputsFile(run1.out, surface)));
  assert.deepEqual(readJson(path.join(round.out, 'ledger.json')).reuse, { from: run1.out, reused: 5, rendered: 0 });
});

// ---- response headers ----

test('a page whose response gained a content-security-policy header renders again while its neighbour reuses', { skip: !project }, async () => {
  const { dir, tmp, server, run1 } = await world();
  server.headers.hdr = { 'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'" };
  try {
    const round = await runRound({ dir, tmp }, { out: 'hdr2', reuse: 'run1', only: PLAIN });
    assert.equal(round.reuseLine, `reuse: 1 of 2 states reused; rendered: changed http://127.0.0.1:${server.port}/hdr.html x1`);
    assert.deepEqual([...round.reused], ['a']);
    assert.deepEqual([...round.rendered], ['hdr']);
    assert.ok(fs.existsSync(inputsFile(run1.out, 'hdr')));
  } finally {
    delete server.headers.hdr;
  }
});

// ---- the key: Playwright, host fonts, Figma files, time zone ----

/** A project folder with only `playwright-core`, a copy of the one UI_CHECK_PROJECT uses (a linked one is resolved back to the real folder, so its version file could not differ), its version set to `version` when given. */
function copyPlaywrightCore(folder, version) {
  const fromProject = createRequire(path.join(project, 'package.json'));
  let packageFile;
  try {
    packageFile = fromProject.resolve('playwright-core/package.json');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    packageFile = createRequire(fromProject.resolve('playwright/package.json')).resolve('playwright-core/package.json');
  }
  const target = path.join(folder, 'node_modules', 'playwright-core');
  fs.cpSync(path.dirname(packageFile), target, { recursive: true, filter: (source) => path.basename(source) !== '.bin' });
  if (version !== undefined) {
    const manifest = readJson(path.join(target, 'package.json'));
    writeJson(path.join(target, 'package.json'), { ...manifest, version });
  }
  return folder;
}

test('a state rendered with another Playwright version renders again; a copy of the same version reuses', { skip: !project }, async () => {
  const { dir, tmp, root } = await world();
  const same = copyPlaywrightCore(path.join(root, 'pw-same'));
  const other = copyPlaywrightCore(path.join(root, 'pw-other'), OTHER_PLAYWRIGHT_VERSION);
  const control = await runRound({ dir, tmp }, { out: 'pw-same', reuse: 'run1', only: ['a'], project: same });
  assert.equal(control.reuseLine, 'reuse: 1 of 1 states reused; rendered: none');
  const changed = await runRound({ dir, tmp }, { out: 'pw-other', reuse: 'run1', only: ['a'], project: other });
  assert.equal(changed.reuseLine, `reuse: 0 of 1 states reused; rendered: ${CHANGED} x1`);
});

const FONT_FOLDERS = { darwin: path.join('Library', 'Fonts'), linux: '.fonts' }; // the user font folder under HOME, as lib/render-key.mjs reads it
test('a font file added to the user font folder makes the next round render again', { skip: !project || FONT_FOLDERS[process.platform] === undefined }, async () => {
  const { dir, tmp } = await world();
  const fontFolder = path.join(dir, FONT_FOLDERS[process.platform]); // HOME is the project folder
  const control = await runRound({ dir, tmp }, { out: 'font-control', reuse: 'run1', only: ['a'] });
  assert.equal(control.reuseLine, 'reuse: 1 of 1 states reused; rendered: none');
  fs.mkdirSync(fontFolder, { recursive: true });
  try {
    fs.copyFileSync(fontFixture, path.join(fontFolder, ADDED_FONT));
    const round = await runRound({ dir, tmp }, { out: 'font-added', reuse: 'run1', only: ['a'] });
    assert.equal(round.reuseLine, `reuse: 0 of 1 states reused; rendered: ${CHANGED} x1`);
  } finally {
    fs.rmSync(path.join(dir, FONT_FOLDERS[process.platform].split(path.sep)[0]), { recursive: true, force: true });
  }
});

test('the Figma spec of a state changed by one byte makes the next round render it again', { skip: !project }, async () => {
  const { dir, tmp } = await world();
  const spec = path.join(cacheDir(FIGMA_FILE, '1:1', path.join(dir, '.cache', 'figma')), 'spec.json');
  const original = fs.readFileSync(spec);
  try {
    fs.appendFileSync(spec, '\n');
    const round = await runRound({ dir, tmp }, { out: 'spec2', reuse: 'run1', only: ['fig1'] });
    assert.equal(round.reuseLine, `reuse: 0 of 1 states reused; rendered: ${CHANGED} x1`);
  } finally {
    fs.writeFileSync(spec, original);
  }
});

test('the Figma baseline of a state changed by one byte makes the next round render it again', { skip: !project }, async () => {
  const { dir, tmp } = await world();
  const baseline = path.join(cacheDir(FIGMA_FILE, '1:2', path.join(dir, '.cache', 'figma')), 'baseline.png');
  const original = fs.readFileSync(baseline);
  try {
    fs.appendFileSync(baseline, Buffer.from([0]));
    const round = await runRound({ dir, tmp }, { out: 'baseline2', reuse: 'run1', only: ['fig2'] });
    assert.equal(round.reuseLine, `reuse: 0 of 1 states reused; rendered: ${CHANGED} x1`);
  } finally {
    fs.writeFileSync(baseline, original);
  }
});

test('the element map of a state changed by one byte makes the next round render it again', { skip: !project }, async () => {
  const { dir, tmp } = await world();
  const map = path.join(dir, 'map.json');
  const original = fs.readFileSync(map);
  try {
    fs.appendFileSync(map, '\n');
    const round = await runRound({ dir, tmp }, { out: 'map2', reuse: 'run1', only: ['fig3'] });
    assert.equal(round.reuseLine, `reuse: 0 of 1 states reused; rendered: ${CHANGED} x1`);
  } finally {
    fs.writeFileSync(map, original);
  }
});

// run1 took TZ=UTC (runRound's default)
test('a round under another time zone renders the state again', { skip: !project }, async () => {
  const { dir, tmp } = await world();
  const round = await runRound({ dir, tmp }, { out: 'tz-tokyo', reuse: 'run1', only: ['a'], env: { TZ: 'Asia/Tokyo' } });
  assert.equal(round.reuseLine, `reuse: 0 of 1 states reused; rendered: ${CHANGED} x1`);
});

test('a TZ value that names the same zone another way still renders the state again, since the variable is keyed', { skip: !project }, async () => {
  const { dir, tmp } = await world();
  const round = await runRound({ dir, tmp }, { out: 'tz-etc', reuse: 'run1', only: ['a'], env: { TZ: 'Etc/UTC' } });
  assert.equal(round.reuseLine, `reuse: 0 of 1 states reused; rendered: ${CHANGED} x1`);
});

// ---- a state the self-test found nondeterministic stays marked through a chain of rounds ----

let sharedSelfTest;
/** run1 of `fig1` (static) and `nd2` (width from performance.now()) with --self-test, made on first use. */
function selfTestRound() {
  sharedSelfTest ??= world().then((shared) => runRound(shared, { out: 'nd1', only: ['fig1', 'nd2'], selfTest: true }));
  return sharedSelfTest;
}

test('a state the self-test of an earlier round found nondeterministic renders in every later round of the chain', { skip: !project }, async () => {
  const shared = await world();
  const first = await selfTestRound();
  assert.match(first.stdout, /^self-test: FAIL - 1 nondeterministic: nd2 \/ rest \/ default @\d+$/m, first.stdout);
  const reason = 'nondeterministic in an earlier run';
  const second = await runRound(shared, { out: 'nd2round', reuse: 'nd1', only: ['fig1', 'nd2'] });
  assert.equal(second.reuseLine, `reuse: 1 of 2 states reused; rendered: ${reason} x1`);
  assert.deepEqual([...second.reused], ['fig1']);
  assert.equal(readJson(inputsFile(second.out, 'nd2')).nondeterministic, true, 'the new inputs.json of the rendered state carries the mark');
  assert.equal(readJson(inputsFile(second.out, 'fig1')).nondeterministic, undefined, 'a state that was not found nondeterministic is not marked');
  const third = await runRound(shared, { out: 'nd3round', reuse: 'nd2round', only: ['fig1', 'nd2'] });
  assert.equal(third.reuseLine, `reuse: 1 of 2 states reused; rendered: ${reason} x1`);
  assert.deepEqual([...third.reused], ['fig1']);
  assert.equal(readJson(inputsFile(third.out, 'nd2')).nondeterministic, true, 'the mark is written again, so a fourth round renders it too');
});

// ---- an earlier round's files that this tool would not write ----
// The files are edited in the earlier round's own folder (a copy of a round still holds records that point into the original) and put back after.

/** Run `body` with the file's text replaced by `edit(text)`; the file is put back whatever the body does. */
async function withEditedFile(file, edit, body) {
  const original = fs.readFileSync(file);
  try {
    fs.writeFileSync(file, edit(original.toString('utf8')));
    return await body();
  } finally {
    fs.writeFileSync(file, original);
  }
}

test('a state whose earlier inputs.json lacks clockReads, workers or cookiesSet renders again', { skip: !project }, async () => {
  const shared = await world();
  const lacking = { a: ['clockReads'], hdr: ['workers'], fig1: ['cookiesSet'], fig2: ['clockReads', 'workers', 'cookiesSet'] };
  const without = (surface) => (text) => {
    const parsed = JSON.parse(text);
    for (const field of lacking[surface]) delete parsed.inputs[field];
    return JSON.stringify(parsed);
  };
  const render = () => runRound(shared, { out: 'oldshape', reuse: 'run1', only: ['a', 'hdr', 'fig1', 'fig2', 'fig3'] });
  const round = await Object.keys(lacking).reduceRight((next, surface) => () => withEditedFile(inputsFile(shared.run1.out, surface), without(surface), next), render)();
  assert.equal(round.reuseLine, `reuse: 1 of 5 states reused; rendered: ${NO_INPUTS} x4`);
  assert.deepEqual([...round.reused], ['fig3']);
});

test('an earlier self-test whose ledger cannot be read makes every state with inputs render again', { skip: !project }, async () => {
  const shared = await world();
  const first = await selfTestRound();
  const ledger = path.join(first.out, 'self-test', 'ledger.json');
  const round = await withEditedFile(ledger, () => '{', () => runRound(shared, { out: 'unreadable', reuse: 'nd1', only: ['fig1', 'nd2'] }));
  assert.equal(round.reuseLine, 'reuse: 0 of 2 states reused; rendered: earlier self-test unreadable x2');
});
