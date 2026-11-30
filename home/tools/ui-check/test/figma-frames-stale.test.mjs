// Purpose: browser-free tests for the stale-baseline part of `figma-frames`: cachedBaseline (what a cache folder shows), staleLines (which frames are listed and how),
// framesFileOf and run (stale lines before the summary, the counts, the frames file), with real temp cache folders and a stubbed fetch. Exports: none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { mock } from 'node:test';
import { cachedBaseline, framesFileOf, framesOf, run, staleLines, variantsOf } from '../commands/figma-frames.mjs';
import { cacheDir } from '../lib/cache.mjs';
import { isolateEach } from './isolated-env.mjs';

const tempRoot = isolateEach('frames-stale');

const FILE = 'FILEKEY';
const NOW = Date.parse('2026-11-30T12:00:00.000Z');
const FAKE_TOKEN = 'fake-token-for-tests';
const PULLED_AT = '2026-11-01T10:00:00.000Z';
const PULLED_DATE = '2026-11-01';
const BOX = { width: 1530, height: 900 };
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IHDR_LENGTH = 13;

// The cache root run() reads: ~/.cache/figma under the scratch HOME.
const cacheRootOf = () => path.join(tempRoot(), 'home', '.cache', 'figma');

/** The first 24 bytes of a PNG: signature, IHDR length, "IHDR", width, height (all figma-frames reads). */
function pngHeader(width, height) {
  const head = Buffer.alloc(24);
  PNG_SIGNATURE.copy(head, 0);
  head.writeUInt32BE(IHDR_LENGTH, 8);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return head;
}

/**
 * Write a complete cache folder that agrees with itself (box width x height at scale), then let the case break one part of it.
 * @param {string} node node id
 * @param {object} [parts] width, height, scale; `meta` fields merged over meta.json (an undefined value drops the field); `spec` replaces spec.json's content; `png` a Buffer replacing baseline.png
 * @returns {string} the cache folder
 */
function seed(node, { width = BOX.width, height = BOX.height, scale = 1, meta = {}, spec, png } = {}) {
  const dir = cacheDir(FILE, node, cacheRootOf());
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ width, height, scale, fetchedAt: PULLED_AT, ...meta }));
  fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify(spec ?? { root: { w: width, h: height } }));
  fs.writeFileSync(path.join(dir, 'baseline.png'), png ?? pngHeader(Math.round(width * scale), Math.round(height * scale)));
  return dir;
}

const entry = (node, width, height) => ({ node, name: `Frame ${node}`, page: 'Page', width, height });
const baselineOf = (node) => cachedBaseline(FILE, node, cacheRootOf());
const linesOf = (frames, variants = []) => staleLines(framesFileOf({ file: FILE, source: 'test', frames, variants, now: NOW, cacheRoot: cacheRootOf() }));

test('a Figma width one px off the cache is listed, a height one px off is listed, both equal is not', () => {
  seed('1:1');
  assert.equal(linesOf([entry('1:1', BOX.width, BOX.height)]).length, 0);
  const widthOnly = linesOf([entry('1:1', BOX.width + 1, BOX.height)]);
  assert.equal(widthOnly.length, 1);
  assert.ok(widthOnly[0].includes(`cache ${BOX.width}x${BOX.height} (pulled ${PULLED_DATE}), Figma ${BOX.width + 1}x${BOX.height}:`), widthOnly[0]);
  const heightOnly = linesOf([entry('1:1', BOX.width, BOX.height + 1)]);
  assert.equal(heightOnly.length, 1);
  assert.ok(heightOnly[0].includes(`Figma ${BOX.width}x${BOX.height + 1}:`), heightOnly[0]);
});

test('scale 2: the cache is compared in CSS px (not device px) and keeps its scale', () => {
  const css = { width: 390, height: 800 };
  seed('2:1', { ...css, scale: 2 });
  const { cache } = baselineOf('2:1');
  assert.deepEqual(cache, { width: css.width, height: css.height, scale: 2, fetchedAt: PULLED_AT });
  assert.equal(linesOf([entry('2:1', css.width, css.height)]).length, 0, 'the CSS size of the frame matches');
  const deviceSize = linesOf([entry('2:1', css.width * 2, css.height * 2)]);
  assert.equal(deviceSize.length, 1, 'the device size of the PNG is not the Figma size');
  assert.ok(deviceSize[0].includes(`cache ${css.width}x${css.height}`), deviceSize[0]);
});

test('an unparsable meta.json or spec.json is an unusable cache named by its file, never a throw', () => {
  for (const file of ['meta.json', 'spec.json']) {
    const node = `3:${file === 'meta.json' ? 1 : 2}`;
    fs.writeFileSync(path.join(seed(node), file), '{not json');
    const result = baselineOf(node);
    assert.equal(result.cache, null, file);
    assert.match(result.cacheProblem, new RegExp(`^${file.replace('.', '\\.')}: `), file);
    const [line] = linesOf([entry(node, BOX.width, BOX.height)]);
    assert.ok(line.includes(`cache unusable (${file}: `), line);
  }
});

test('a cache folder that is not complete (any file missing, or empty) is null with no problem, and listed as "cache none"', () => {
  const missing = ['meta.json', 'spec.json', 'baseline.png'].map((file, index) => {
    const node = `4:${index + 1}`;
    fs.rmSync(path.join(seed(node), file));
    return node;
  });
  const emptyNode = '4:9';
  fs.mkdirSync(cacheDir(FILE, emptyNode, cacheRootOf()), { recursive: true });
  for (const node of [...missing, emptyNode, '4:10']) {
    assert.deepEqual(baselineOf(node), { cache: null }, node);
    const [line] = linesOf([entry(node, BOX.width, BOX.height)]);
    assert.ok(line.includes('cache none, Figma'), line);
  }
});

test('fetchedAt: absent or not a string is null and "at an unknown time"; an ISO time shows its date only', () => {
  seed('5:1', { meta: { fetchedAt: undefined } });
  seed('5:2', { meta: { fetchedAt: 20261101 } });
  seed('5:3');
  for (const node of ['5:1', '5:2']) {
    assert.equal(baselineOf(node).cache.fetchedAt, null, node);
    const [line] = linesOf([entry(node, BOX.width + 1, BOX.height)]);
    assert.ok(line.includes(`cache ${BOX.width}x${BOX.height} (pulled at an unknown time), Figma`), line);
  }
  assert.equal(baselineOf('5:3').cache.fetchedAt, PULLED_AT);
  const [line] = linesOf([entry('5:3', BOX.width + 1, BOX.height)]);
  assert.ok(line.includes(`(pulled ${PULLED_DATE}), Figma`), line);
});

test('a null Figma side is listed with "size unknown" whatever the other side is; a good Figma size with a null cache is listed', () => {
  seed('6:1');
  const sizes = [[null, BOX.height], [null, BOX.height + 1], [BOX.width, null], [BOX.width + 1, null], [null, null]];
  for (const [width, height] of sizes) {
    const [line] = linesOf([entry('6:1', width, height)]);
    assert.ok(line.includes(`Figma size unknown (width ${width ?? 'none'}, height ${height ?? 'none'})`), line);
    assert.ok(line.startsWith('stale baseline 6:1'), line);
  }
  const [noCache] = linesOf([entry('6:404', BOX.width, BOX.height)]);
  assert.ok(noCache.includes(`cache none, Figma ${BOX.width}x${BOX.height}:`), noCache);
});

test('a baseline that does not show the meta.json size is unusable and listed with the reason', () => {
  const cases = [
    ['7:1', { png: pngHeader(400, 800), width: 390, height: 800 }, 'baseline.png is 400x800 px, meta.json 390x800 at scale 1'],
    ['7:2', { png: pngHeader(391, 800), width: 390, height: 800 }, 'baseline.png is 391x800 px, meta.json 390x800 at scale 1'],
    ['7:3', { spec: { root: { w: 390, h: 799 } }, width: 390, height: 800 }, 'spec.json root is 390x799, meta.json 390x800'],
    ['7:4', { spec: {}, width: 390, height: 800 }, 'spec.json root is nonexnone, meta.json 390x800'],
    ['7:5', { png: Buffer.from('this is not a png file at all'), width: 390, height: 800 }, 'baseline.png is not a PNG'],
    ['7:6', { png: Buffer.from('png'), width: 390, height: 800 }, 'baseline.png is not a PNG'],
    ['7:7', { meta: { scale: 0 }, width: 390, height: 800 }, 'meta.json has no positive width, height and scale'],
  ];
  for (const [node, parts, problem] of cases) {
    seed(node, parts);
    assert.deepEqual(baselineOf(node), { cache: null, cacheProblem: problem }, node);
    const [line] = linesOf([entry(node, parts.width, parts.height)]);
    assert.ok(line.includes(`cache unusable (${problem})`), line);
  }
});

test('a box export rounded to a whole pixel, or a render-bounds export, is a usable baseline and is not listed', () => {
  seed('8:1', { width: 390.4, height: 800.2, png: pngHeader(390, 800) });
  assert.deepEqual(baselineOf('8:1').cache, { width: 391, height: 801, scale: 1, fetchedAt: PULLED_AT });
  assert.equal(linesOf([entry('8:1', 391, 801)]).length, 0);
  seed('8:2', { width: 390, height: 800, spec: { root: { w: 390, h: 800, x: 0, y: 0, render: { x: -5, y: 0, w: 400, h: 800 } } }, png: pngHeader(400, 800) });
  assert.equal(baselineOf('8:2').cache.width, 390);
});

test('a Figma size that is Infinity or NaN keeps its value in framesOf and is an error line naming the side and node, not a stale line', () => {
  const box = (width, height) => ({ id: '9:1', name: 'Odd', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width, height } });
  const [infinite] = framesOf({ name: 'Page', children: [box(Infinity, 100)] });
  assert.equal(infinite.width, Infinity);
  const [notANumber] = framesOf({ name: 'Page', children: [box(100, NaN)] });
  assert.ok(Number.isNaN(notANumber.height));
  seed('9:1', { width: 100, height: 100 });
  const [widthLine] = linesOf([infinite]);
  assert.ok(widthLine.startsWith('error: 9:1 "Odd": Figma sent width Infinity, which is not a size'), widthLine);
  const [heightLine] = linesOf([notANumber]);
  assert.ok(heightLine.startsWith('error: 9:1 "Odd": Figma sent height NaN, which is not a size'), heightLine);
  const [missing] = framesOf({ name: 'Page', children: [{ id: '9:2', name: 'Bare', type: 'FRAME' }] });
  assert.equal(missing.width, null);
  assert.ok(linesOf([missing])[0].startsWith('stale baseline 9:2'));
});

// Replaces fetch for one test: answers each nodes request from `documents`.
function stubFetch(documents) {
  mock.method(globalThis, 'fetch', async (url) => {
    const id = new URL(url).searchParams.get('ids');
    return { ok: true, json: async () => ({ nodes: { [id]: { document: documents[id] } } }) };
  });
}

const figmaFrame = (id, width, height, type = 'FRAME') => ({ id, name: `Frame ${id}`, type, absoluteBoundingBox: { x: 0, y: 0, width, height } });

/** Run figma-frames on `documents` (the first node asked for each), with the scratch HOME's cache; returns the exit code, printed lines and the frames file. */
async function runFrames(documents, nodes = Object.keys(documents)) {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  stubFetch(documents);
  const out = path.join(tempRoot(), 'tmp', 'frames.json');
  const logs = mock.method(console, 'log', () => {});
  const code = await run(['--file', FILE, ...nodes.flatMap((node) => ['--node', node]), '--out', out]);
  const printed = logs.mock.calls.map((call) => call.arguments.join(' '));
  return { code, printed, out, written: JSON.parse(fs.readFileSync(out, 'utf8')) };
}

test('run: stale lines are printed before the summary, which counts them; exit 0; the frames file has cache and cacheProblem', async () => {
  seed('10:1', { width: 100, height: 100 });
  seed('10:2', { width: 100, height: 100 });
  fs.writeFileSync(path.join(seed('10:4', { width: 100, height: 100 }), 'meta.json'), '{not json');
  const page = { id: '10:0', name: 'Page', type: 'CANVAS', children: [figmaFrame('10:1', 100, 100), figmaFrame('10:2', 200, 100), figmaFrame('10:3', 100, 100), figmaFrame('10:4', 100, 100)] };
  const { code, printed, out, written } = await runFrames({ '10:0': page });
  assert.equal(code, 0);
  assert.equal(printed.length, 4);
  assert.ok(printed[0].startsWith('stale baseline 10:2 '), printed[0]);
  assert.ok(printed[1].startsWith('stale baseline 10:3 '), printed[1]);
  assert.ok(printed[2].startsWith('stale baseline 10:4 '), printed[2]);
  assert.equal(printed[3], `${out}: 4 frames and 0 variants from 1 node, 3 stale baselines`);
  const byNode = Object.fromEntries(written.frames.map((frame) => [frame.node, frame]));
  assert.deepEqual(byNode['10:1'].cache, { width: 100, height: 100, scale: 1, fetchedAt: PULLED_AT });
  assert.equal(byNode['10:3'].cache, null);
  assert.equal('cacheProblem' in byNode['10:3'], false);
  assert.equal(byNode['10:4'].cache, null);
  assert.match(byNode['10:4'].cacheProblem, /^meta\.json: /);
});

test('run: the summary says "1 stale baseline" for exactly one line and "0 stale baselines" for none', async () => {
  seed('11:1', { width: 100, height: 100 });
  seed('11:2', { width: 100, height: 100 });
  const one = await runFrames({ '11:0': { id: '11:0', name: 'P', children: [figmaFrame('11:1', 100, 100), figmaFrame('11:2', 101, 100)] } });
  assert.equal(one.printed.length, 2);
  assert.ok(one.printed[1].endsWith(', 1 stale baseline'), one.printed[1]);
  mock.restoreAll();
  const none = await runFrames({ '11:0': { id: '11:0', name: 'P', children: [figmaFrame('11:1', 100, 100)] } });
  assert.deepEqual(none.printed, [`${none.out}: 1 frames and 0 variants from 1 node, 0 stale baselines`]);
});

test('run: an Infinity size is null in the frames file and an error line, counted in the summary', async () => {
  seed('12:1', { width: 100, height: 100 });
  const page = { id: '12:0', name: 'P', children: [figmaFrame('12:1', Infinity, 100), figmaFrame('12:2', 100, 100)] };
  const { printed, out, written } = await runFrames({ '12:0': page });
  assert.equal(written.frames[0].width, null);
  assert.equal(written.frames[0].height, 100);
  assert.equal(printed.length, 3);
  assert.ok(printed[0].startsWith('error: 12:1 "Frame 12:1": Figma sent width Infinity'), printed[0]);
  assert.ok(printed[1].startsWith('stale baseline 12:2 '), printed[1]);
  assert.equal(printed[2], `${out}: 2 frames and 0 variants from 1 node, 2 stale baselines`);
});

const variantBox = (id, width) => figmaFrame(id, width, 50, 'COMPONENT');
const componentSet = (id, variants) => ({ id, name: `Set ${id}`, type: 'COMPONENT_SET', children: [...variants, { id: `${id}-text`, name: 'note', type: 'TEXT' }] });

test('variantsOf: the COMPONENT children of a COMPONENT_SET directly under the node or inside a SECTION, with the set and page names', () => {
  const page = {
    name: 'Page',
    children: [
      componentSet('13:1', [variantBox('13:2', 80)]),
      { id: '13:3', name: 'Section', type: 'SECTION', children: [componentSet('13:4', [variantBox('13:5', 90), variantBox('13:6', 91)])] },
    ],
  };
  assert.deepEqual(variantsOf(page).map((variant) => [variant.node, variant.set, variant.page, variant.width, variant.height]), [
    ['13:2', 'Set 13:1', 'Page', 80, 50],
    ['13:5', 'Set 13:4', 'Page', 90, 50],
    ['13:6', 'Set 13:4', 'Page', 91, 50],
  ]);
});

test('run: each variant has its cache in the frames file, a stale variant is a stale line, and the summary counts variants', async () => {
  seed('14:2', { width: 80, height: 50 });
  seed('14:5', { width: 90, height: 50 });
  const page = {
    id: '14:0', name: 'Page', type: 'CANVAS',
    children: [
      figmaFrame('14:9', 10, 10),
      componentSet('14:1', [variantBox('14:2', 80)]),
      { id: '14:3', name: 'Section', type: 'SECTION', children: [componentSet('14:4', [variantBox('14:5', 95)])] },
    ],
  };
  const { printed, out, written } = await runFrames({ '14:0': page });
  assert.deepEqual(written.variants.map((variant) => [variant.node, variant.cache?.width ?? null]), [['14:2', 80], ['14:5', 90]]);
  assert.equal(printed.length, 3);
  assert.ok(printed[0].startsWith('stale baseline 14:9 '), printed[0]);
  assert.ok(printed[1].startsWith('stale baseline 14:5 '), printed[1]);
  assert.equal(printed[2], `${out}: 1 frames and 2 variants from 1 node, 2 stale baselines`);
});

test('run: a component set asked for as its own --node lists its variants as frames once, not again as variants', async () => {
  const set = componentSet('15:1', [variantBox('15:2', 80), variantBox('15:3', 81)]);
  const page = { id: '15:0', name: 'Page', type: 'CANVAS', children: [set] };
  const own = await runFrames({ '15:1': set });
  assert.deepEqual(own.written.frames.map((frame) => frame.node), ['15:2', '15:3']);
  assert.deepEqual(own.written.variants, []);
  mock.restoreAll();
  const both = await runFrames({ '15:1': set, '15:0': page }, ['15:1', '15:0']);
  assert.deepEqual(both.written.frames.map((frame) => frame.node), ['15:2', '15:3']);
  assert.deepEqual(both.written.variants, [], 'the variants already listed as frames are not listed again');
  assert.ok(both.printed.at(-1).includes(': 2 frames and 0 variants from 2 nodes'), both.printed.at(-1));
});

test('framesFileOf: fetchedAt is the given `now` as an ISO time, not the clock', () => {
  const data = framesFileOf({ file: FILE, source: 'test', frames: [], now: NOW, cacheRoot: cacheRootOf() });
  assert.equal(data.fetchedAt, '2026-11-30T12:00:00.000Z');
});

test('a stale line ends with the exact repair command for its file and node, for a stale and for an uncached frame', () => {
  seed('16:1');
  const lines = linesOf([entry('16:1', BOX.width + 1, BOX.height), entry('16:2', BOX.width, BOX.height)]);
  assert.equal(lines.length, 2);
  for (const [line, node] of [[lines[0], '16:1'], [lines[1], '16:2']]) {
    assert.ok(line.endsWith(`: run ui-check figma-pull --file ${FILE} --node ${node} --refresh`), line);
  }
});

/** Every file and folder under `dir` with its size, mtime and content, sorted: what a write of any kind would change. */
function snapshot(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((item) => {
      const file = path.join(item.parentPath, item.name);
      const stat = fs.statSync(file);
      return [path.relative(dir, file), stat.mtimeMs, item.isFile() ? fs.readFileSync(file, 'latin1') : null];
    })
    .sort(([a], [b]) => a.localeCompare(b));
}

// Seeded files get an old mtime, so a rewrite with the same bytes still changes the snapshot.
function agePast(dir) {
  const past = new Date(NOW - 86400000);
  for (const item of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (item.isFile()) fs.utimesSync(path.join(item.parentPath, item.name), past, past);
  }
}

test('framesFileOf and run never write the cache: no file changes and no folder for an uncached node', async () => {
  seed('17:1', { width: 100, height: 100 });
  seed('17:2', { width: 100, height: 100 });
  agePast(cacheRootOf());
  const before = snapshot(cacheRootOf());
  const frames = [entry('17:1', 100, 100), entry('17:2', 200, 100), entry('17:3', 100, 100)];
  framesFileOf({ file: FILE, source: 'test', frames, now: NOW, cacheRoot: cacheRootOf() });
  assert.deepEqual(snapshot(cacheRootOf()), before, 'after framesFileOf');
  const page = { id: '17:0', name: 'Page', type: 'CANVAS', children: frames.map(({ node, width, height }) => figmaFrame(node, width, height)) };
  await runFrames({ '17:0': page });
  assert.deepEqual(snapshot(cacheRootOf()), before, 'after run');
  assert.equal(fs.existsSync(cacheDir(FILE, '17:3', cacheRootOf())), false);
});
