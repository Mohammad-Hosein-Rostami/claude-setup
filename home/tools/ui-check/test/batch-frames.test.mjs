// Purpose: tests for a `batch` state whose `figma` is a list of frames (each compared at its own size): the empty-list error, the render key over every
// frame, the shared-width refusal before any launch, one compare part per frame with its own width and cache, the compare folder names, `figma` = the
// first frame, scaffold's frame order, --resume per frame node, and the `node` on a compare record. Browser-free through a fake `playwright` package
// (a temp --project folder whose browser records each page load, then fails it) and the schedule seams; only the last test needs Chromium and
// runs when UI_CHECK_PROJECT points at a project with Playwright, like locale-browser.test.mjs. Exports: none.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { scaffoldStates } from '../../ui-coverage/lib/scaffold.mjs';
import { executeBatch, runPart, runState, scheduleParts } from '../commands/batch.mjs';
import { resumeFilter } from '../lib/batch-schedule.mjs';
import { cacheDir, CACHE_FILES, writeCache } from '../lib/cache.mjs';
import { loadChromium, launch, openPage } from '../lib/browser.mjs';
import { UsageError } from '../lib/errors.mjs';
import { figmaSha } from '../lib/render-key.mjs';
import { flattenSpec } from '../lib/spec.mjs';
import { loadStatesFile, parseStates } from '../lib/states.mjs';

const project = process.env.UI_CHECK_PROJECT;
const here = import.meta.dirname;
const FILE_KEY = 'F:1';
const BASE_URL = 'http://localhost:1';
const BASE_DIR = path.join(os.tmpdir(), 'batch-frames-states');
const COMPARE_FOLDER = /^compare(-\d+)?$/; // a part's report folder, not its compare.error.txt
const FAKE_STOP = 'fake page stop';
const SLOT = '__uiCheckBatchFramesFake'; // where a test hands its fake browser to the fake playwright package
const EMPTY_LIST_MESSAGE = 'states[0].figma: a list needs at least one frame';
// Three frames with different widths, heights and scales, so a viewport tells which cache a page was opened from.
const FRAME_A = { node: '1:1', width: 390, height: 800, scale: 1 };
const FRAME_B = { node: '1:2', width: 1280, height: 720, scale: 2 };
const FRAME_C = { node: '1:3', width: 768, height: 600, scale: 1 };
const ONE_PX_WIDER_THAN_A = { node: '1:5', width: FRAME_A.width + 1, height: 500, scale: 1 }; // near, not shared
const SAME_WIDTH_AS_A = { node: '1:4', width: FRAME_A.width, height: 500, scale: 1 };

/** Point HOME, USERPROFILE and TMPDIR at a fresh folder for one test (the Figma cache lives under HOME) and restore them after it. @returns {string} the folder */
function isolate(t) {
  const saved = Object.fromEntries(['HOME', 'USERPROFILE', 'TMPDIR', 'FIGMA_TOKEN'].map((key) => [key, process.env[key]]));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-test-uic-batch-frames-'));
  for (const dir of ['home', 'tmp']) fs.mkdirSync(path.join(root, dir));
  process.env.HOME = path.join(root, 'home');
  process.env.USERPROFILE = path.join(root, 'home');
  process.env.TMPDIR = path.join(root, 'tmp');
  delete process.env.FIGMA_TOKEN;
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

/** The cache of one frame under the isolated HOME; `png` marks its baseline bytes. */
function writeFrameCache(frame, png = `baseline of ${frame.node}`) {
  writeCache(cacheDir(FILE_KEY, frame.node), { png: Buffer.from(png), spec: {}, meta: { scale: frame.scale, width: frame.width, height: frame.height } });
}

const figmaOf = (frame, extra = {}) => ({ file: FILE_KEY, node: frame.node, ...extra });

/** One normalised state (index 0) parsed from a states file whose only state has this `figma` (undefined: none), plus `extra` state fields. */
function parseOne(figma, extra = {}) {
  const raw = { surface: 'home', state: 'default', url: '/', ...extra, ...(figma === undefined ? {} : { figma }) };
  return parseStates({ defaults: { baseUrl: BASE_URL }, states: [raw] }, BASE_DIR)[0];
}

/** A state of two frames, A then B, with their caches written. */
function twoFrameState(extra = {}) {
  writeFrameCache(FRAME_A);
  writeFrameCache(FRAME_B);
  return parseOne([figmaOf(FRAME_A), figmaOf(FRAME_B)], extra);
}

const usageMessage = (message) => (error) => error instanceof UsageError && error.message === message;

// A browser whose page loads are noted (viewport and scale) and then fail, so every compare part ends as error records.
function fakeBrowser() {
  const seen = { launches: 0, loads: [] };
  const browser = {
    version: () => 'fake',
    close: async () => {},
    contexts: () => [],
    newContext: async (options) => {
      seen.loads.push({ width: options.viewport.width, height: options.viewport.height, scale: options.deviceScaleFactor });
      throw new Error(FAKE_STOP);
    },
  };
  return { browser, seen };
}

/** Hand the fake browser to a fake playwright package; returns the --project folder holding it. */
function installFakePlaywright(root, fake) {
  const pkg = path.join(root, 'project', 'node_modules', 'playwright');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'playwright', version: '0.0.0', main: 'index.js' }));
  fs.writeFileSync(path.join(pkg, 'index.js'), `exports.chromium = { launch: async () => globalThis[${JSON.stringify(SLOT)}].launch() };\n`);
  globalThis[SLOT] = { launch: async () => { fake.seen.launches += 1; return fake.browser; } };
  return path.join(root, 'project');
}

/** Run executeBatch on a states file (the `states` entries as given) with the fake playwright; the run's console output is silenced. */
function runBatch(t, root, states, extra = {}) {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  const fake = fakeBrowser();
  t.after(() => { delete globalThis[SLOT]; });
  const file = path.join(root, 'states.json');
  fs.writeFileSync(file, JSON.stringify({ defaults: { baseUrl: BASE_URL }, states }));
  const out = path.join(root, 'out');
  const values = { states: file, project: installFakePlaywright(root, fake), out, ...extra };
  return { fake, out, file, done: () => executeBatch(values) };
}

const entry = (name, figma, extra = {}) => ({ surface: 'home', state: name, url: '/', figma, ...extra });
const readResults = (out) => JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));

// ---- an empty list ----

test('an empty figma list is a usage error naming the state and the field, with or without widths', (t) => {
  isolate(t);
  assert.throws(() => parseOne([]), usageMessage(EMPTY_LIST_MESSAGE));
  assert.throws(() => parseOne([], { widths: [390] }), usageMessage(EMPTY_LIST_MESSAGE));
  const withDefaultWidths = { defaults: { baseUrl: BASE_URL, widths: [390] }, states: [{ surface: 'a', state: 'x', url: '/' }, { surface: 'a', state: 'y', url: '/', figma: [] }] };
  assert.throws(() => parseStates(withDefaultWidths, BASE_DIR), usageMessage('states[1].figma: a list needs at least one frame'));
});

test('batch refuses a states file with an empty figma list as a usage error before any browser launches', async (t) => {
  const root = isolate(t);
  const { fake, done } = runBatch(t, root, [entry('empty', [], { widths: [390] })]);
  await assert.rejects(done(), usageMessage(EMPTY_LIST_MESSAGE));
  assert.equal(fake.seen.launches, 0);
  assert.throws(() => loadStatesFile(path.join(root, 'states.json')), usageMessage(EMPTY_LIST_MESSAGE));
});

// ---- the render key ----

/** sha256 the way the render key has always hashed one frame's files: each name, a NUL, the bytes, a NUL; the map file after the three cache files. */
function expectedSha(frames) {
  const hash = crypto.createHash('sha256');
  const add = (name, file) => hash.update(name).update('\0').update(fs.readFileSync(file)).update('\0');
  for (const frame of frames) {
    for (const name of CACHE_FILES) add(name, path.join(frame.cache, name));
    if (frame.map) add(frame.map, frame.map);
  }
  return hash.digest('hex');
}

/** A two-frame state whose frames both name a map file (written under `root`). */
function mappedTwoFrameState(root) {
  writeFrameCache(FRAME_A);
  writeFrameCache(FRAME_B);
  const mapA = path.join(root, 'map-a.json');
  const mapB = path.join(root, 'map-b.json');
  fs.writeFileSync(mapA, '{"a":1}');
  fs.writeFileSync(mapB, '{"b":1}');
  return { state: parseOne([figmaOf(FRAME_A, { map: mapA }), figmaOf(FRAME_B, { map: mapB })]), mapA, mapB };
}

test('the key of a one-frame state is the hash of that frame alone, the same for the object form, a one-item list and a state with no frames list', (t) => {
  const root = isolate(t);
  writeFrameCache(FRAME_A);
  const map = path.join(root, 'map.json');
  fs.writeFileSync(map, '{"m":1}');
  for (const withMap of [{}, { map }]) {
    const single = parseOne(figmaOf(FRAME_A, withMap), { surface: 'one' });
    const listOfOne = parseOne([figmaOf(FRAME_A, withMap)], { surface: 'one' });
    const { frames, ...oldShape } = single;
    assert.equal(frames.length, 1);
    const expected = expectedSha([single.figma]);
    assert.equal(figmaSha(single), expected);
    assert.equal(figmaSha(listOfOne), expected);
    assert.equal(figmaSha(oldShape), expected);
  }
  assert.equal(figmaSha(parseOne(undefined, { widths: [320] })), '');
});

test('the key of a two-frame state hashes the files of both frames in list order, so swapping them changes it', (t) => {
  const root = isolate(t);
  const { state } = mappedTwoFrameState(root);
  const [a, b] = state.frames;
  assert.equal(figmaSha(state), expectedSha([a, b]));
  assert.notEqual(figmaSha(state), expectedSha([a]));
  const swapped = { ...state, figma: b, frames: [b, a] };
  assert.equal(figmaSha(swapped), expectedSha([b, a]));
  assert.notEqual(figmaSha(swapped), figmaSha(state));
});

test('changing any file of the second frame (cache files or map) changes the key, and re-reading unchanged files does not', (t) => {
  const root = isolate(t);
  const { state, mapB } = mappedTwoFrameState(root);
  const before = figmaSha(state);
  assert.equal(figmaSha(state), before);
  const [, second] = state.frames;
  for (const file of [...CACHE_FILES.map((name) => path.join(second.cache, name)), mapB]) {
    const original = fs.readFileSync(file);
    fs.writeFileSync(file, Buffer.concat([original, Buffer.from(' changed')]));
    assert.notEqual(figmaSha(state), before, `${path.basename(file)} of the second frame is part of the key`);
    fs.writeFileSync(file, original);
    assert.equal(figmaSha(state), before);
  }
});

test('a second frame read from another cache folder (another node) with other bytes changes the key', (t) => {
  isolate(t);
  const state = twoFrameState();
  writeFrameCache(FRAME_C, 'baseline of another node');
  const moved = parseOne([figmaOf(FRAME_A), figmaOf(FRAME_C)]);
  assert.notEqual(figmaSha(moved), figmaSha(state));
});

// ---- two frames of one width ----

test('batch refuses two frames of one state that share a width, naming the state and the width, before any browser launches', async (t) => {
  const root = isolate(t);
  writeFrameCache(FRAME_A);
  writeFrameCache(FRAME_B);
  writeFrameCache(SAME_WIDTH_AS_A);
  writeFrameCache(ONE_PX_WIDER_THAN_A);
  const states = [entry('fine', [figmaOf(FRAME_A), figmaOf(FRAME_B), figmaOf(ONE_PX_WIDER_THAN_A)]), entry('clash', [figmaOf(FRAME_A), figmaOf(SAME_WIDTH_AS_A)])];
  const { fake, out, done } = runBatch(t, root, states);
  await assert.rejects(done(), (error) => error instanceof UsageError && /states\[1\]: .*share width 390/.test(error.message));
  assert.equal(fake.seen.launches, 0, 'no browser was launched');
  assert.deepEqual(fake.seen.loads, [], 'no part opened a page');
  assert.equal(fs.existsSync(path.join(out, 'results.json')), false);
});

// ---- one compare part per frame ----

test('scheduleParts runs the compare part once per frame in frame order, after the responsive part, and keeps each frame\'s records in that order', async (t) => {
  isolate(t);
  const state = twoFrameState({ widths: [320] });
  const plain = parseOne(figmaOf(FRAME_C), { surface: 'plain' }); // no frames list: the one `figma` frame
  const { frames: _frames, ...legacy } = plain;
  const calls = [];
  const run = async (st, part, frame) => {
    calls.push([st.surface, part, frame?.node]);
    return [`${st.surface} ${part} ${frame?.node ?? ''}`.trim()];
  };
  const records = await scheduleParts([state, legacy], { run });
  assert.deepEqual(calls, [['home', 'responsive', undefined], ['home', 'compare', FRAME_A.node], ['home', 'compare', FRAME_B.node], ['plain', 'compare', FRAME_C.node]]);
  assert.deepEqual(records, [['home compare 1:1', 'home compare 1:2', 'home responsive'], ['plain compare 1:3']]);
});

test('runPart compares the frame it is given at that frame\'s own width, height and scale, and reports that frame\'s width', async (t) => {
  const root = isolate(t);
  const state = twoFrameState();
  const { browser, seen } = fakeBrowser();
  const second = await runPart(browser, state, path.join(root, 'out'), 'compare', { frame: state.frames[1] });
  assert.deepEqual(seen.loads, [{ width: FRAME_B.width, height: FRAME_B.height, scale: FRAME_B.scale }]);
  assert.deepEqual(second.map((r) => [r.width, r.part, r.status]), [[FRAME_B.width, 'compare', 'fail']]);
  const first = await runPart(browser, state, path.join(root, 'out'), 'compare');
  assert.deepEqual(seen.loads.at(-1), { width: FRAME_A.width, height: FRAME_A.height, scale: FRAME_A.scale }, 'no frame given: the first frame');
  assert.equal(first[0].width, FRAME_A.width);
});

test('a batch run of a two-frame state opens one page per frame, each at its own size, and writes one compare record per frame in order', async (t) => {
  const root = isolate(t);
  twoFrameState();
  const { fake, out, done } = runBatch(t, root, [entry('both', [figmaOf(FRAME_A), figmaOf(FRAME_B)])]);
  await done();
  assert.deepEqual(fake.seen.loads, [{ width: 390, height: 800, scale: 1 }, { width: 1280, height: 720, scale: 2 }]);
  const records = readResults(out);
  assert.deepEqual(records.map((r) => [r.part, r.width]), [['compare', 390], ['compare', 1280]]);
});

// ---- compare folders ----

test('the first frame writes compare/ and frame j writes compare-<j>/, never compare-0', async (t) => {
  const root = isolate(t);
  for (const frame of [FRAME_A, FRAME_B, FRAME_C]) writeFrameCache(frame);
  const state = parseOne([figmaOf(FRAME_A), figmaOf(FRAME_B), figmaOf(FRAME_C)]);
  const { browser } = fakeBrowser();
  const records = await runState(browser, state, path.join(root, 'out'));
  assert.deepEqual(records.map((r) => r.width), [FRAME_A.width, FRAME_B.width, FRAME_C.width]);
  const dir = records[0].evidence;
  assert.deepEqual(fs.readdirSync(dir).filter((name) => COMPARE_FOLDER.test(name)).sort(), ['compare', 'compare-1', 'compare-2']);
});

test('a one-frame state is the same in the object form, a one-item list and with no frames list: same parsed state, same compare folder and records', async (t) => {
  const root = isolate(t);
  writeFrameCache(FRAME_A);
  const single = parseOne(figmaOf(FRAME_A));
  const listOfOne = parseOne([figmaOf(FRAME_A)]);
  assert.deepEqual(listOfOne, single);
  const { frames: _frames, ...legacy } = single;
  const { browser } = fakeBrowser();
  const results = [];
  for (const [name, state] of Object.entries({ single, listOfOne, legacy })) {
    const records = await runState(browser, state, path.join(root, name));
    assert.deepEqual(fs.readdirSync(records[0].evidence).filter((entryName) => COMPARE_FOLDER.test(entryName)), ['compare'], `${name}: only compare/`);
    results.push(records.map((r) => ({ ...r, evidence: path.relative(path.join(root, name), r.evidence) })));
  }
  assert.deepEqual(results[1], results[0]);
  assert.deepEqual(results[2], results[0]);
});

// ---- the first frame and the frame order ----

test('figma is the first frame of the list (the same object as frames[0]) and frames keep the states file order', (t) => {
  isolate(t);
  const state = parseOne([figmaOf(FRAME_B), figmaOf(FRAME_A), figmaOf(FRAME_C, { root: '#card' })]);
  assert.equal(state.figma, state.frames[0]);
  assert.deepEqual(state.frames.map((f) => f.node), [FRAME_B.node, FRAME_A.node, FRAME_C.node]);
  assert.deepEqual(state.frames.map((f) => f.cache), [FRAME_B, FRAME_A, FRAME_C].map((f) => cacheDir(FILE_KEY, f.node)));
  assert.deepEqual(state.frames.map((f) => f.root), ['body', 'body', '#card']);
  assert.equal(state.figma.node, FRAME_B.node);
});

test('a one-frame object gives figma = that frame and a one-item frames list; no figma gives null and an empty list', (t) => {
  isolate(t);
  const single = parseOne(figmaOf(FRAME_A));
  assert.deepEqual(single.frames, [single.figma]);
  assert.equal(single.figma.node, FRAME_A.node);
  const none = parseOne(undefined, { widths: [320] });
  assert.equal(none.figma, null);
  assert.deepEqual(none.frames, []);
});

test('scaffold gives a state every matrix frame that maps to it, in the matrix frame order (not the width order), as a list; one frame as an object', () => {
  const cell = { surface: 'login', state: 'rest', locale: 'en' };
  const matrix = {
    locales: [{ tag: 'en', dir: 'ltr' }],
    widths: [390, 768, 1530],
    figma: { file: 'KEY' },
    frames: [{ node: '1:1', width: 1530, cells: [cell] }, { node: '1:2', width: 390, cells: [cell] }, { node: '1:3', width: 768, cells: [cell] }],
    surfaces: [{ id: 'login', kind: 'screen', source: 'src/login.tsx', controls: [] }],
  };
  const [three] = scaffoldStates(matrix).states;
  assert.deepEqual(three.figma, [{ file: 'KEY', node: '1:1' }, { file: 'KEY', node: '1:2' }, { file: 'KEY', node: '1:3' }]);
  const [one] = scaffoldStates({ ...matrix, frames: [matrix.frames[1]] }).states;
  assert.deepEqual(one.figma, { file: 'KEY', node: '1:2' });
});

// ---- --resume ----

const compareRecord = (node, status = 'pass') => ({ surface: 'home', state: 'default', locale: null, width: 390, status, part: 'compare', ...(node === undefined ? {} : { node }) });

function resumeOutcome(state, records) {
  const { todo, reused } = resumeFilter([state], records);
  return { todo: todo.length, reused: reused.has(state.index) };
}

test('--resume keeps a two-frame state only when passing compare records name both of its frame nodes', (t) => {
  isolate(t);
  const state = twoFrameState();
  assert.deepEqual(resumeOutcome(state, [compareRecord(FRAME_A.node), compareRecord(FRAME_B.node)]), { todo: 0, reused: true });
  assert.deepEqual(resumeOutcome(state, [compareRecord(FRAME_B.node), compareRecord(FRAME_A.node)]), { todo: 0, reused: true }, 'record order does not matter');
  assert.deepEqual(resumeOutcome(state, [compareRecord(FRAME_A.node)]), { todo: 1, reused: false }, 'the second frame has no record');
  assert.deepEqual(resumeOutcome(state, [compareRecord(FRAME_B.node)]), { todo: 1, reused: false }, 'the first frame has no record');
});

test('--resume renders a two-frame state again when a record names a node that is no longer one of its frames', (t) => {
  isolate(t);
  const state = twoFrameState();
  assert.deepEqual(resumeOutcome(state, [compareRecord(FRAME_A.node), compareRecord(FRAME_C.node)]), { todo: 1, reused: false }, 'frame B was replaced by C');
  assert.deepEqual(resumeOutcome(state, [compareRecord(FRAME_C.node), compareRecord(FRAME_C.node)]), { todo: 1, reused: false }, 'two records of a removed frame do not stand in for A and B');
});

test('--resume renders a figma state again when its compare records carry no node (an older results.json)', (t) => {
  isolate(t);
  assert.deepEqual(resumeOutcome(twoFrameState(), [compareRecord(), compareRecord()]), { todo: 1, reused: false });
  assert.deepEqual(resumeOutcome(parseOne(figmaOf(FRAME_A)), [compareRecord()]), { todo: 1, reused: false });
});

test('--resume renders a state again when the record of any one of its frames failed', (t) => {
  isolate(t);
  const state = twoFrameState();
  assert.deepEqual(resumeOutcome(state, [compareRecord(FRAME_A.node), compareRecord(FRAME_B.node, 'fail')]), { todo: 1, reused: false });
  assert.deepEqual(resumeOutcome(state, [compareRecord(FRAME_A.node, 'fail'), compareRecord(FRAME_B.node)]), { todo: 1, reused: false });
});

test('--resume keeps a one-frame state whose record names its node, and renders it again for another node', (t) => {
  isolate(t);
  const listOfOne = parseOne([figmaOf(FRAME_A)]);
  const single = parseOne(figmaOf(FRAME_A));
  const { frames: _frames, ...legacy } = single;
  for (const state of [single, listOfOne, legacy]) {
    assert.deepEqual(resumeOutcome(state, [compareRecord(FRAME_A.node)]), { todo: 0, reused: true });
    assert.deepEqual(resumeOutcome(state, [compareRecord(FRAME_B.node)]), { todo: 1, reused: false });
  }
});

test('--resume hands back the old records of a kept two-frame state', (t) => {
  isolate(t);
  const state = twoFrameState();
  const records = [compareRecord(FRAME_A.node), compareRecord(FRAME_B.node)];
  const { reused } = resumeFilter([state], records);
  assert.deepEqual(reused.get(state.index), records);
});

// ---- the node on a compare record (needs Chromium) ----

test('every compare record of a batch run names the Figma node of its frame', { skip: !project }, async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-frames-'));
  const key = `ui-check-batch-frames-${process.pid}`;
  const fixtureFile = (name) => path.join(here, 'fixtures', name);
  const nodes = [{ node: '1:1', width: 300 }, { node: '1:2', width: 320 }];
  t.after(() => {
    for (const { node } of nodes) fs.rmSync(cacheDir(key, node), { recursive: true, force: true });
    fs.rmSync(path.dirname(cacheDir(key, nodes[0].node)), { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const browser = await launch(loadChromium(project));
  try {
    const page = await openPage(browser, { url: pathToFileURL(fixtureFile('card.html')).href, width: 300, height: 120, scale: 2 });
    const png = path.join(dir, 'baseline.png');
    await page.locator('#card').screenshot({ path: png, animations: 'disabled', caret: 'hide' });
    const spec = flattenSpec(JSON.parse(fs.readFileSync(fixtureFile('frame.json'), 'utf8')));
    for (const { node, width } of nodes) writeCache(cacheDir(key, node), { png: fs.readFileSync(png), spec, meta: { scale: 2, width, height: 120 } });
  } finally {
    await browser.close();
  }
  const frames = nodes.map(({ node }) => ({ file: key, node, map: fixtureFile('map.json'), root: '#card' }));
  const file = path.join(dir, 'states.json');
  fs.writeFileSync(file, JSON.stringify({ states: [{ surface: 'home', state: 'card', url: pathToFileURL(fixtureFile('card.html')).href, figma: frames }] }));
  const { records } = await executeBatch({ states: file, out: path.join(dir, 'out'), project });
  assert.deepEqual(records.map((r) => [r.part, r.width, r.node]), [['compare', 300, '1:1'], ['compare', 320, '1:2']]);
});
