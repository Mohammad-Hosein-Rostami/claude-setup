// Purpose: browser-free tests for the Figma file-version path (px-11): figma-pull writes the /meta `version` into every meta.json it
// writes (one node and --bulk) and none when /meta did not answer one, fetchFileVersion trusts only a 2xx answer and a string version,
// sameVersion compares strictly, and figma-refresh skips the download for one cached frame even when the cache holds folders of two
// pulls. fetch is stubbed (no network), HOME and TMPDIR point at a temp folder, the token is a fake. Exports: none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { mock } from 'node:test';
import { cacheDir, cachedMetas, sameVersion, writeCache } from '../lib/cache.mjs';
import { fetchFileVersion, fetchNode } from '../lib/figma-api.mjs';
import { run as refresh } from '../commands/figma-refresh.mjs';
import { run as pull } from '../commands/figma-pull.mjs';
import { isolateEach } from './isolated-env.mjs';

const root = isolateEach('figma-version-gaps');
const FAKE_TOKEN = 'fake-token';
const FILE = 'FileKey1';
const API_HOST = 'api.figma.com';
const VERSION = '7';
const OLD_VERSION = '6';
const FRAME_NODE = '2:1';
const PAGE_NODE = '1:1';
const box = (width, height) => ({ x: 0, y: 0, width, height });
const png = (id) => Buffer.from(`png of ${id}`);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const FRAME = { id: FRAME_NODE, name: 'Home', type: 'FRAME', absoluteBoundingBox: box(320, 640) };
// A page with two frames and a component set of one variant: three cache folders from one --bulk pull.
const PAGE = {
  id: PAGE_NODE, name: 'Page', type: 'CANVAS',
  children: [
    FRAME,
    { id: '2:2', name: 'About', type: 'FRAME', absoluteBoundingBox: box(320, 480) },
    { id: '3:1', name: 'Button', type: 'COMPONENT_SET', absoluteBoundingBox: box(90, 40), children: [
      { id: '3:2', name: 'State=Rest', type: 'COMPONENT', absoluteBoundingBox: box(90, 40) },
    ] },
  ],
};
const BULK_NODES = [FRAME_NODE, '2:2', '3:2'];

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** What /meta answers in each way it can fail to give a version. */
const NO_VERSION_ANSWERS = [
  ['HTTP 403', () => json({}, 403)],
  ['HTTP 500', () => json({}, 500)],
  ['a thrown network error', () => { throw new Error('net down'); }],
  ['a body without file.version', () => json({ file: {} })],
];

/**
 * Stub fetch for the Figma API: /meta answers `metaAnswer()`, a nodes call the page (or the frame, when it is asked for), an images call
 * a signed URL per id, a download its PNG bytes. Every API call is recorded as its URL, in order.
 */
function stubFigma(metaAnswer = () => json({ file: { version: VERSION } })) {
  const calls = [];
  mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(String(input));
    if (url.host !== API_HOST) return new Response(png(url.searchParams.get('id')));
    calls.push(url);
    if (url.pathname.endsWith('/meta')) return metaAnswer();
    const ids = url.searchParams.get('ids').split(',');
    if (url.pathname.includes('/nodes')) return json({ nodes: { [ids[0]]: { document: ids[0] === PAGE_NODE ? PAGE : FRAME } } });
    return json({ images: Object.fromEntries(ids.map((id) => [id, `https://signed.example/x.png?id=${id}`])) });
  });
  return { calls, paths: () => calls.map((url) => url.pathname) };
}

const metaOf = (node) => JSON.parse(fs.readFileSync(path.join(cacheDir(FILE, node), 'meta.json'), 'utf8'));
const pullQuiet = (argv) => {
  mock.method(console, 'log', () => {});
  return pull(['--file', FILE, ...argv]);
};
const ONE = ['--node', FRAME_NODE];
const BULK = ['--node', PAGE_NODE, '--bulk'];

test('figma-pull of one node writes the version /meta answered into its meta.json', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  stubFigma();
  assert.equal(await pullQuiet(ONE), 0);
  assert.equal(metaOf(FRAME_NODE).version, VERSION);
});

test('figma-pull --refresh of one node replaces an older cached version with the one /meta answered', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  const spec = { root: { id: FRAME_NODE, w: 1, h: 1 }, nodes: [] };
  writeCache(cacheDir(FILE, FRAME_NODE), { png: png('old'), spec, meta: { scale: 1, version: OLD_VERSION } });
  stubFigma();
  assert.equal(await pullQuiet([...ONE, '--refresh']), 0);
  assert.equal(metaOf(FRAME_NODE).version, VERSION);
});

test('figma-pull --bulk writes the answered version into every meta.json it writes, frames and variants alike', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  stubFigma();
  assert.equal(await pullQuiet(BULK), 0);
  assert.deepEqual(cachedMetas(FILE).map(({ meta }) => meta.nodeId).sort(), [...BULK_NODES].sort());
  for (const node of BULK_NODES) assert.equal(metaOf(node).version, VERSION, `meta.json of ${node}`);
});

test('figma-pull --bulk --refresh replaces an older cached version in every folder', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  stubFigma();
  await pullQuiet(BULK);
  for (const node of BULK_NODES) {
    const file = path.join(cacheDir(FILE, node), 'meta.json');
    fs.writeFileSync(file, JSON.stringify({ ...metaOf(node), version: OLD_VERSION }));
  }
  assert.equal(await pullQuiet([...BULK, '--refresh']), 0);
  for (const node of BULK_NODES) assert.equal(metaOf(node).version, VERSION, `meta.json of ${node}`);
});

test('figma-pull asks /meta before the nodes call, one node and --bulk alike', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  const one = stubFigma();
  await pullQuiet(ONE);
  assert.deepEqual(one.paths().map((p) => p.split('/').at(-1)), ['meta', 'nodes', FILE]);
  mock.restoreAll();
  fs.rmSync(path.dirname(cacheDir(FILE, FRAME_NODE)), { recursive: true });
  const bulk = stubFigma();
  await pullQuiet(BULK);
  assert.equal(bulk.paths()[0].split('/').at(-1), 'meta');
});

for (const [label, answer] of NO_VERSION_ANSWERS) {
  test(`figma-pull of one node writes no version key at all when /meta answered ${label}`, async () => {
    process.env.FIGMA_TOKEN = FAKE_TOKEN;
    stubFigma(answer);
    assert.equal(await pullQuiet(ONE), 0);
    assert.equal(Object.hasOwn(metaOf(FRAME_NODE), 'version'), false);
  });

  test(`figma-pull --bulk writes no version key in any meta.json when /meta answered ${label}`, async () => {
    process.env.FIGMA_TOKEN = FAKE_TOKEN;
    stubFigma(answer);
    assert.equal(await pullQuiet(BULK), 0);
    for (const node of BULK_NODES) assert.equal(Object.hasOwn(metaOf(node), 'version'), false, `meta.json of ${node}`);
  });
}

test('figma-pull --from-export makes no network call and writes no version', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  const { calls } = stubFigma();
  const exportDir = path.join(root(), 'export');
  fs.mkdirSync(exportDir);
  fs.writeFileSync(path.join(exportDir, 'nodes.json'), JSON.stringify({ nodes: { [FRAME_NODE]: { document: FRAME } } }));
  fs.writeFileSync(path.join(exportDir, `${FRAME_NODE.replace(':', '-')}.png`), Buffer.concat([PNG_SIGNATURE, png(FRAME_NODE)]));
  assert.equal(await pullQuiet(['--from-export', exportDir]), 0);
  assert.equal(calls.length, 0);
  assert.equal(metaOf(FRAME_NODE).source, 'export');
  assert.equal(Object.hasOwn(metaOf(FRAME_NODE), 'version'), false);
});

test('fetchFileVersion asks GET /v1/files/<key>/meta with the token header and returns the string version of a 200', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  const seen = [];
  mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push({ url: String(url), init });
    return json({ file: { version: VERSION } });
  });
  assert.deepEqual(await fetchFileVersion(FILE), { version: VERSION });
  assert.equal(seen.length, 1);
  assert.equal(new URL(seen[0].url).host, API_HOST);
  assert.ok(seen[0].url.endsWith(`/files/${FILE}/meta`), seen[0].url);
  assert.equal(seen[0].init.headers['X-Figma-Token'], FAKE_TOKEN);
});

test('fetchFileVersion returns only the status for a 403 whose body still holds a version', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  mock.method(globalThis, 'fetch', async () => json({ file: { version: VERSION } }, 403));
  assert.deepEqual(await fetchFileVersion(FILE), { status: '403' });
});

test('fetchFileVersion returns only the status for a 500 whose body still holds a version', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  mock.method(globalThis, 'fetch', async () => json({ file: { version: VERSION } }, 500));
  assert.deepEqual(await fetchFileVersion(FILE), { status: '500' });
});

test('fetchFileVersion names the network error, a missing version and a version that is not a string, and never throws for them', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  mock.method(globalThis, 'fetch', async () => { throw new Error('net down'); });
  assert.deepEqual(await fetchFileVersion(FILE), { status: 'network error' });
  mock.restoreAll();
  mock.method(globalThis, 'fetch', async () => json({ file: {} }));
  assert.deepEqual(await fetchFileVersion(FILE), { status: 'no version in the answer' });
  mock.restoreAll();
  mock.method(globalThis, 'fetch', async () => json({ file: { version: 7 } }));
  assert.deepEqual(await fetchFileVersion(FILE), { status: 'no version in the answer' });
});

test('sameVersion: a number is not the string version, the same string is', () => {
  assert.equal(sameVersion([{ version: 7 }], VERSION), false);
  assert.equal(sameVersion([{ version: VERSION }], VERSION), true);
});

test('sameVersion is false when any meta has no version, however many others hold it', () => {
  assert.equal(sameVersion([{ version: VERSION }, {}], VERSION), false);
  assert.equal(sameVersion([{}], VERSION), false);
});

test('sameVersion is false for an empty list, true for one meta at the version', () => {
  assert.equal(sameVersion([], VERSION), false);
  assert.equal(sameVersion([{ version: VERSION }], VERSION), true);
});

/** One complete cache folder of a FRAME, at the file version, pulled from `pulledFrom`. */
function cacheFrame(node, pulledFrom, version = VERSION) {
  const spec = { root: { id: node, name: 'Card', w: 10, h: 5, render: null }, nodes: [{ id: node, type: 'FRAME' }] };
  writeCache(cacheDir(FILE, node), { png: png(node), spec, meta: { fileKey: FILE, nodeId: node, scale: 1, width: 10, height: 5, pulledFrom, version } });
}

test('refresh of one cached frame prints "unchanged, no download" and calls only /meta when the cache holds two pulls at the same version', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  cacheFrame('9:9', '9:9');
  cacheFrame('5:5', '5:5');
  const { paths } = stubFigma();
  const logs = mock.method(console, 'log', () => {});
  assert.equal(await refresh(['--file', FILE, '--node', '9-9']), 0);
  assert.deepEqual(logs.mock.calls.map((call) => call.arguments[0]), [`refresh 9:9: unchanged (file version ${VERSION}), no download`]);
  assert.deepEqual(paths(), [`/v1/files/${FILE}/meta`]);
});

test('refresh of one cached frame still downloads when another pull of the file is at an older version', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  cacheFrame('9:9', '9:9');
  cacheFrame('5:5', '5:5', OLD_VERSION);
  const { paths } = stubFigma();
  const logs = mock.method(console, 'log', () => {});
  await refresh(['--file', FILE, '--node', '9-9']);
  assert.equal(logs.mock.calls[0].arguments[0], `meta: file version ${VERSION}, not in every cached meta.json, full refresh`);
  assert.ok(paths().length > 1, 'a nodes call follows /meta');
});

test('refresh of a node that only a --bulk pull cached names the bulk pull, also when another pull of the file exists', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  cacheFrame('5:5', '5:5');
  writeCache(cacheDir(FILE, '2:1'), {
    png: png('2:1'),
    spec: { root: { id: '2:1', name: 'Home', w: 10, h: 5, render: null }, nodes: [{ id: '2:1', type: 'FRAME' }] },
    meta: { fileKey: FILE, nodeId: '2:1', scale: 1, width: 10, height: 5, pulledFrom: PAGE_NODE, version: VERSION },
  });
  fs.rmSync(path.join(cacheDir(FILE, '2:1'), 'baseline.png'));
  stubFigma();
  const logs = mock.method(console, 'log', () => {});
  await refresh(['--file', FILE, '--node', PAGE_NODE]);
  assert.equal(logs.mock.calls[0].arguments[0], `meta: file version ${VERSION}, ${PAGE_NODE} was pulled with --bulk: every target under it is compared, full refresh`);
});

test('refresh of one cached frame downloads when another cached folder of the file has a meta.json with no version', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  cacheFrame('9:9', '9:9');
  cacheFrame('5:5', '5:5');
  const oldMeta = metaOf('5:5');
  delete oldMeta.version;
  fs.writeFileSync(path.join(cacheDir(FILE, '5:5'), 'meta.json'), JSON.stringify(oldMeta));
  const { paths } = stubFigma();
  const logs = mock.method(console, 'log', () => {});
  await refresh(['--file', FILE, '--node', '9-9']);
  assert.equal(logs.mock.calls[0].arguments[0], `meta: file version ${VERSION}, not in every cached meta.json, full refresh`);
  assert.deepEqual(paths(), [`/v1/files/${FILE}/meta`, `/v1/files/${FILE}/nodes`, `/v1/images/${FILE}`]);
});

const META_FAILURES = [
  ['HTTP 403', () => json({}, 403), '403'],
  ['HTTP 404', () => json({}, 404), '404'],
  ['a thrown network error', () => { throw new Error('net down'); }, 'network error'],
];
for (const [label, answer, reason] of META_FAILURES) {
  test(`refresh of a cached frame at a version prints "meta: ${reason}, full refresh" and downloads when /meta answered ${label}`, async () => {
    process.env.FIGMA_TOKEN = FAKE_TOKEN;
    cacheFrame('9:9', '9:9');
    const { paths } = stubFigma(answer);
    const logs = mock.method(console, 'log', () => {});
    await refresh(['--file', FILE, '--node', '9-9']);
    const lines = logs.mock.calls.map((call) => String(call.arguments[0]));
    assert.equal(lines[0], `meta: ${reason}, full refresh`);
    assert.ok(!lines.some((line) => line.includes('unchanged (file version')), 'no shortcut line');
    assert.deepEqual(paths(), [`/v1/files/${FILE}/meta`, `/v1/files/${FILE}/nodes`, `/v1/images/${FILE}`]);
  });
}

// A real Response carries a reason phrase next to the status; the status number, not the phrase, is what is reported.
const STATUS_WITH_TEXT = [
  [403, 'Forbidden'],
  [404, 'Not Found'],
  [500, 'Internal Server Error'],
];
const withStatusText = (status, statusText) => () => new Response('{}', { status, statusText });

for (const [status, statusText] of STATUS_WITH_TEXT) {
  test(`fetchFileVersion returns the status number ${status}, not the reason phrase "${statusText}"`, async () => {
    process.env.FIGMA_TOKEN = FAKE_TOKEN;
    mock.method(globalThis, 'fetch', async () => withStatusText(status, statusText)());
    assert.deepEqual(await fetchFileVersion(FILE), { status: String(status) });
  });

  test(`refresh prints "meta: ${status}, full refresh" when /meta answered ${status} ${statusText}`, async () => {
    process.env.FIGMA_TOKEN = FAKE_TOKEN;
    cacheFrame('9:9', '9:9');
    stubFigma(withStatusText(status, statusText));
    const logs = mock.method(console, 'log', () => {});
    await refresh(['--file', FILE, '--node', '9-9']);
    assert.equal(logs.mock.calls[0].arguments[0], `meta: ${status}, full refresh`);
  });
}

test('fetchNode of a 403 with a reason phrase rejects with the status number and never the phrase', async () => {
  process.env.FIGMA_TOKEN = FAKE_TOKEN;
  mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 403, statusText: 'Forbidden' }));
  await assert.rejects(fetchNode(FILE, FRAME_NODE), (error) => {
    assert.ok(error.message.includes('Figma API 403 for'), error.message);
    assert.ok(!error.message.includes('Forbidden'), error.message);
    return true;
  });
});
