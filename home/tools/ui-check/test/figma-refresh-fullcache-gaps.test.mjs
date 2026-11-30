// Purpose: browser-free tests for figma-refresh's version shortcut: it is taken only for ONE cached FRAME or COMPONENT whose
// own complete cache folder was pulled at this --scale; a COMPONENT_SET, a CANVAS, a spec with no type, or another scale
// gets the full refresh (a /nodes and an /images call) with the reason printed. Fetch is stubbed and HOME points at a temp
// folder, so no network, token or real cache is touched. Exports: none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { mock } from 'node:test';
import { cacheDir, writeCache } from '../lib/cache.mjs';
import { run as refresh } from '../commands/figma-refresh.mjs';
import { isolateEach } from './isolated-env.mjs';

isolateEach('figma-refresh-fullcache');
const FILE = 'FileKey1';
const NODE = '12:40';
const OTHER_NODE = '12:41';
const API_HOST = 'api.figma.com';
const VERSION = '7';
const CACHED_SCALE = 1;
const OTHER_SCALE = 2;
const FAKE_TOKEN = 'figd-test-token-not-real';
const BASELINE = Buffer.from('baseline bytes');
const FRAME = { id: NODE, name: 'Card', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 5 } };

/**
 * Cache folder of `node` as an earlier figma-pull wrote it: `type` is the root node's Figma type in spec.json (undefined: no
 * type), `childTypes` the types of the nodes listed after the root, `scale: null` a meta.json with no `scale` key.
 */
function cacheNode({ node = NODE, type, childTypes = [], version = VERSION, scale = CACHED_SCALE, pulledFrom }) {
  const root = type === undefined ? { id: node } : { id: node, type };
  const children = childTypes.map((childType, index) => ({ id: `${node}-child-${index}`, type: childType }));
  const meta = { nodeId: node, version, ...(scale === null ? {} : { scale }), ...(pulledFrom === undefined ? {} : { pulledFrom }) };
  return writeCache(cacheDir(FILE, node), { png: BASELINE, spec: { root: { id: node }, nodes: [root, ...children] }, meta });
}

/** Stub fetch like the Figma API: /meta answers VERSION, /nodes a FRAME, /images a signed URL, a download the bytes. */
function stubFigma() {
  const calls = [];
  mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.host !== API_HOST) return new Response(BASELINE);
    if (url.pathname.endsWith('/meta')) return Response.json({ file: { version: VERSION } });
    if (url.pathname.includes('/nodes')) return Response.json({ nodes: { [url.searchParams.get('ids')]: { document: FRAME } } });
    return Response.json({ images: { [NODE]: 'https://signed.example/x.png' } });
  });
  return { apiPaths: () => calls.filter((url) => url.host === API_HOST).map((url) => url.pathname) };
}

/** Run `figma-refresh` on NODE and return what a caller sees: the printed lines, the API paths called and the exit code. */
async function runRefresh(scale) {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  const { apiPaths } = stubFigma();
  const logs = mock.method(console, 'log', () => {});
  const code = await refresh(['--file', FILE, '--node', NODE, '--scale', String(scale)]);
  return { lines: logs.mock.calls.map((call) => String(call.arguments[0])), paths: apiPaths(), code };
}

const metaPath = `/v1/files/${FILE}/meta`;
const FULL_REFRESH_PATHS = [metaPath, `/v1/files/${FILE}/nodes`, `/v1/images/${FILE}`];

for (const type of ['FRAME', 'COMPONENT']) {
  test(`refresh: a complete ${type} folder at the same version and scale takes the shortcut: unchanged, only the /meta call`, async () => {
    cacheNode({ type });
    const { lines, paths, code } = await runRefresh(CACHED_SCALE);
    assert.deepEqual(lines, [`refresh ${NODE}: unchanged (file version ${VERSION}), no download`]);
    assert.deepEqual(paths, [metaPath]);
    assert.equal(code, 0);
  });
}

for (const [type, shown] of [['COMPONENT_SET', 'a COMPONENT_SET'], ['CANVAS', 'a CANVAS'], ['SECTION', 'a SECTION'], [undefined, 'a node of unknown type']]) {
  test(`refresh: a cached ${type ?? 'typeless'} node at the current version is fully refreshed, not skipped (every target under it is compared)`, async () => {
    cacheNode({ type });
    const { lines, paths } = await runRefresh(CACHED_SCALE);
    assert.equal(lines[0], `meta: file version ${VERSION}, ${NODE} is ${shown}: every target under it is compared, full refresh`);
    assert.ok(!lines.some((line) => line.includes('no download')));
    assert.deepEqual(paths, FULL_REFRESH_PATHS);
  });
}

test('refresh: a FRAME folder cached at scale 1 is fully refreshed at --scale 2, not skipped', async () => {
  cacheNode({ type: 'FRAME', scale: CACHED_SCALE });
  const { lines, paths } = await runRefresh(OTHER_SCALE);
  assert.equal(lines[0], `meta: file version ${VERSION}, ${NODE} cached at scale ${CACHED_SCALE}, not ${OTHER_SCALE}, full refresh`);
  assert.ok(!lines.some((line) => line.includes('no download')));
  assert.deepEqual(paths, FULL_REFRESH_PATHS);
});

test('refresh: a FRAME folder cached at scale 2 is fully refreshed at --scale 1, not skipped (any other scale, not only a larger one)', async () => {
  cacheNode({ type: 'FRAME', scale: OTHER_SCALE });
  const { lines, paths } = await runRefresh(CACHED_SCALE);
  assert.equal(lines[0], `meta: file version ${VERSION}, ${NODE} cached at scale ${OTHER_SCALE}, not ${CACHED_SCALE}, full refresh`);
  assert.ok(!lines.some((line) => line.includes('no download')));
  assert.deepEqual(paths, FULL_REFRESH_PATHS);
});

test('refresh: a node with no folder of its own is fully refreshed when another folder of the file holds the current version', async () => {
  cacheNode({ node: OTHER_NODE, type: 'FRAME' });
  const { lines, paths } = await runRefresh(CACHED_SCALE);
  assert.equal(lines[0], `meta: file version ${VERSION}, ${NODE} not in the cache, full refresh`);
  assert.deepEqual(paths, FULL_REFRESH_PATHS);
});

for (const missing of ['baseline.png', 'spec.json', 'meta.json']) {
  test(`refresh: a folder of the node with ${missing} deleted is fully refreshed, not skipped`, async () => {
    const dir = cacheNode({ type: 'FRAME' });
    cacheNode({ node: OTHER_NODE, type: 'FRAME' });
    fs.rmSync(path.join(dir, missing));
    const { lines, paths } = await runRefresh(CACHED_SCALE);
    assert.equal(lines[0], `meta: file version ${VERSION}, ${NODE} not in the cache, full refresh`);
    assert.deepEqual(paths, FULL_REFRESH_PATHS);
  });
}

test('refresh: a node pulled earlier with --bulk, with no folder of its own, is fully refreshed and says so', async () => {
  cacheNode({ node: OTHER_NODE, type: 'FRAME', pulledFrom: NODE });
  const { lines, paths } = await runRefresh(CACHED_SCALE);
  assert.equal(lines[0], `meta: file version ${VERSION}, ${NODE} was pulled with --bulk: every target under it is compared, full refresh`);
  assert.deepEqual(paths, FULL_REFRESH_PATHS);
});

test('refresh: a FRAME folder whose meta.json has no scale is fully refreshed, not skipped', async () => {
  cacheNode({ type: 'FRAME', scale: null });
  const { lines, paths } = await runRefresh(CACHED_SCALE);
  assert.equal(lines[0], `meta: file version ${VERSION}, ${NODE} cached at scale undefined, not ${CACHED_SCALE}, full refresh`);
  assert.ok(!lines.some((line) => line.includes('no download')));
  assert.deepEqual(paths, FULL_REFRESH_PATHS);
});

test('refresh: the type is the ROOT node first in spec.nodes: a FRAME root with a TEXT child still takes the shortcut', async () => {
  cacheNode({ type: 'FRAME', childTypes: ['TEXT'] });
  const { lines, paths } = await runRefresh(CACHED_SCALE);
  assert.deepEqual(lines, [`refresh ${NODE}: unchanged (file version ${VERSION}), no download`]);
  assert.deepEqual(paths, [metaPath]);
});

test('refresh: a COMPONENT_SET root with a FRAME listed after it is fully refreshed (the last node does not decide)', async () => {
  cacheNode({ type: 'COMPONENT_SET', childTypes: ['FRAME'] });
  const { lines, paths } = await runRefresh(CACHED_SCALE);
  assert.equal(lines[0], `meta: file version ${VERSION}, ${NODE} is a COMPONENT_SET: every target under it is compared, full refresh`);
  assert.deepEqual(paths, FULL_REFRESH_PATHS);
});
