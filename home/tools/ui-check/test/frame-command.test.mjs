// Purpose: browser-free tests for `frame`: frameLines (header, one line per node, box, text cut, style values) and run / the cli
// (stdout, exit 0, exit 2 for a missing flag or an incomplete cache, the cache left untouched, `frame` in the usage).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { mock } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { frameLines, run } from '../commands/frame.mjs';
import { UsageError } from '../lib/errors.mjs';
import { isolateEach } from './isolated-env.mjs';

const execCli = promisify(execFile);
const root = isolateEach('frame');
const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.mjs');

const TEXT_LIMIT = 60; // the product's cut: characters of a text node's wording shown
const BOX = { x: 11, y: 22, w: 33, h: 44 }; // four different numbers, so a swapped pair shows
const BOX_PART = '11,22 33x44';
const META = { width: 111, height: 222, scale: 2, fetchedAt: '2026-11-13T09:10:11.000Z' };
const ROOT = { name: 'Card', w: 300, h: 120 }; // the root's own size differs from META: the header takes the size from meta.json
const NODE = { id: '7:1', type: 'TEXT', name: 'Title', ...BOX, style: {} };
const EMOJI = '\u{1F600}'; // one character, two UTF-16 units

const specOf = (...nodes) => ({ root: ROOT, nodes });
const lineOf = (overrides) => frameLines(specOf({ ...NODE, ...overrides }), META)[1];
/** `count` different letters, so a cut at the wrong place shows in the text. */
const letters = (count) => Array.from({ length: count }, (_, index) => String.fromCharCode(97 + (index % 26))).join('');

// --- header (line 1)

test('header line is the root name, the size and scale from meta.json and the pull date', () => {
  const [header] = frameLines({ root: ROOT, nodes: [{ ...NODE, name: 'Other' }] }, META);
  assert.equal(header, 'frame: Card 111 x 222 @2x, pulled 2026-11-13');
});

test('header pull date is "unknown" when fetchedAt is absent or not a string', () => {
  const { fetchedAt, ...withoutDate } = META;
  assert.equal(frameLines(specOf(), withoutDate)[0], 'frame: Card 111 x 222 @2x, pulled unknown');
  assert.equal(frameLines(specOf(), { ...META, fetchedAt: 20261113 })[0], 'frame: Card 111 x 222 @2x, pulled unknown');
});

test('header with no nodes is the only line', () => {
  assert.equal(frameLines(specOf(), META).length, 1);
});

// --- one line per node

test('node line joins id, type, name and the box with " | ", x,y before w x h', () => {
  assert.equal(lineOf({}), `7:1 | TEXT | Title | ${BOX_PART}`);
});

test('every spec node gets one line, in spec order, with no cap', () => {
  const COUNT = 120;
  const nodes = Array.from({ length: COUNT }, (_, index) => ({ ...NODE, id: `n${index}`, name: `Node ${index}` }));
  const lines = frameLines(specOf(...nodes), META);
  assert.equal(lines.length, COUNT + 1);
  assert.deepEqual(lines.slice(1).map((line) => line.split(' | ')[0]), nodes.map((node) => node.id));
});

// --- text

test('a text node shows its wording as a JSON string after the box', () => {
  assert.equal(lineOf({ text: 'Hello' }), `7:1 | TEXT | Title | ${BOX_PART} | text "Hello"`);
});

test('text of 59 and 60 characters is shown whole', () => {
  for (const length of [TEXT_LIMIT - 1, TEXT_LIMIT]) {
    const text = letters(length);
    assert.equal(lineOf({ text }), `7:1 | TEXT | Title | ${BOX_PART} | text "${text}"`, `${length} characters`);
  }
});

test('text of 61 and 100 characters is cut to the first 60', () => {
  for (const length of [TEXT_LIMIT + 1, 100]) {
    const text = letters(length);
    assert.equal(lineOf({ text }), `7:1 | TEXT | Title | ${BOX_PART} | text "${text.slice(0, TEXT_LIMIT)}"`, `${length} characters`);
  }
});

test('the text cut counts characters: an emoji at the cut is kept whole, not split in half', () => {
  const head = letters(TEXT_LIMIT - 1);
  assert.equal(lineOf({ text: `${head}${EMOJI}tail` }), `7:1 | TEXT | Title | ${BOX_PART} | text "${head}${EMOJI}"`);
});

test('a quote and a newline in the text are JSON-escaped and the node stays on one line', () => {
  const line = lineOf({ text: 'say "hi"\nbye' });
  assert.equal(line, `7:1 | TEXT | Title | ${BOX_PART} | text "say \\"hi\\"\\nbye"`);
  assert.equal(line.includes('\n'), false);
});

test('a node with no text has no text part', () => {
  assert.equal(lineOf({ style: { fontSize: 20 } }), `7:1 | TEXT | Title | ${BOX_PART} | fontSize=20`);
});

test('a node with empty-string text shows `text ""`', () => {
  assert.equal(lineOf({ text: '' }), `7:1 | TEXT | Title | ${BOX_PART} | text ""`);
});

// --- style

test('style fields are key=value joined by "; " in the style object\'s own order', () => {
  const style = { zIndex: 3, color: 'rgb(0, 0, 0)', gap: 16, fontSize: 20 }; // not alphabetical
  assert.equal(lineOf({ style }), `7:1 | TEXT | Title | ${BOX_PART} | zIndex=3; color=rgb(0, 0, 0); gap=16; fontSize=20`);
});

test('a realistic text style keeps every field, fontFamily included, in order', () => {
  const style = { fontFamily: 'Inter', fontSize: 16, fontWeight: 600, color: '#111', lineHeight: { unit: 'PIXELS', value: 24 } };
  assert.equal(
    lineOf({ style }),
    `7:1 | TEXT | Title | ${BOX_PART} | fontFamily=Inter; fontSize=16; fontWeight=600; color=#111; lineHeight={"unit":"PIXELS","value":24}`,
  );
});

test('style comes after the text part', () => {
  assert.equal(lineOf({ text: 'Hi', style: { gap: 4, color: 'red' } }), `7:1 | TEXT | Title | ${BOX_PART} | text "Hi" | gap=4; color=red`);
});

test('a style field whose value is undefined is left out', () => {
  assert.equal(lineOf({ style: { first: 1, gone: undefined, last: 3 } }), `7:1 | TEXT | Title | ${BOX_PART} | first=1; last=3`);
});

test('an array or object style value is compact JSON, a string, number or boolean is String(value)', () => {
  const style = { padding: [16, 8, 16, 8], nested: { a: 1, b: [2, 3] }, name: 'Inter', size: 1.5, on: false };
  assert.equal(
    lineOf({ style }),
    `7:1 | TEXT | Title | ${BOX_PART} | padding=[16,8,16,8]; nested={"a":1,"b":[2,3]}; name=Inter; size=1.5; on=false`,
  );
});

test('an empty style, or one whose values are all undefined, has no style part and no trailing " | "', () => {
  assert.equal(lineOf({ style: {} }), `7:1 | TEXT | Title | ${BOX_PART}`);
  assert.equal(lineOf({ style: { gone: undefined } }), `7:1 | TEXT | Title | ${BOX_PART}`);
});

// --- run and the cli

const CACHE_SPEC = {
  root: ROOT,
  nodes: [
    { id: '1:1', type: 'FRAME', name: 'Card', x: 0, y: 0, w: 300, h: 120, style: { radius: 8, padding: [16, 16, 16, 16] } },
    { ...NODE, text: 'Hello', style: { fontSize: 20, color: 'rgb(0, 0, 0)' } },
  ],
};
const EXPECTED_LINES = [
  'frame: Card 111 x 222 @2x, pulled 2026-11-13',
  `1:1 | FRAME | Card | 0,0 300x120 | radius=8; padding=[16,16,16,16]`,
  `7:1 | TEXT | Title | ${BOX_PART} | text "Hello" | fontSize=20; color=rgb(0, 0, 0)`,
];

/** A complete cache folder (baseline.png, spec.json, meta.json) under this test's temp root. */
function makeCache(name = 'cache') {
  const dir = path.join(root(), name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'baseline.png'), 'png bytes');
  fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify(CACHE_SPEC));
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(META));
  return dir;
}

/** Every file of the folder with its bytes, to compare before and after a run. */
const snapshot = (dir) => Object.fromEntries(fs.readdirSync(dir).sort().map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')]));

/** The cli as a child with this test's temp HOME and TMPDIR; resolves with its exit code and both streams. */
async function ui(...args) {
  try {
    const { stdout, stderr } = await execCli(process.execPath, [cli, ...args], { env: process.env });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

test('run prints the lines joined by newlines and returns 0', async () => {
  const log = mock.method(console, 'log', () => {});
  const code = await run(['--cache', makeCache()]);
  assert.equal(code, 0);
  assert.equal(log.mock.callCount(), 1);
  assert.deepEqual(log.mock.calls[0].arguments, [EXPECTED_LINES.join('\n')]);
});

test('run never writes into the cache folder', async () => {
  mock.method(console, 'log', () => {});
  const dir = makeCache();
  const before = snapshot(dir);
  await run(['--cache', dir]);
  assert.deepEqual(snapshot(dir), before);
});

test('run without --cache throws a UsageError naming the flag', async () => {
  await assert.rejects(run([]), (error) => error instanceof UsageError && error.message === 'missing required flag(s): --cache');
});

test('run on a cache folder without its files throws readCache\'s UsageError', async () => {
  const empty = path.join(root(), 'empty');
  fs.mkdirSync(empty);
  await assert.rejects(run(['--cache', empty]), (error) => error instanceof UsageError && error.message === `cache is missing baseline.png: ${empty} (run figma-pull first)`);
  const dir = makeCache();
  fs.rmSync(path.join(dir, 'meta.json'));
  await assert.rejects(run(['--cache', dir]), (error) => error instanceof UsageError && error.message === `cache is missing meta.json: ${dir} (run figma-pull first)`);
});

test('cli frame prints the lines to stdout and exits 0', async () => {
  const result = await ui('frame', '--cache', makeCache());
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, `${EXPECTED_LINES.join('\n')}\n`);
});

test('cli frame without --cache exits 2 and names the flag', async () => {
  const result = await ui('frame');
  assert.equal(result.code, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^usage\/setup error: missing required flag\(s\): --cache$/m);
});

test('cli frame on an incomplete cache exits 2 with the missing file named', async () => {
  const dir = makeCache();
  fs.rmSync(path.join(dir, 'spec.json'));
  const result = await ui('frame', '--cache', dir);
  assert.equal(result.code, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^usage\/setup error: cache is missing spec\.json: .+ \(run figma-pull first\)$/m);
});

test('the cli usage line lists frame', async () => {
  const result = await ui('no-such-command');
  assert.equal(result.code, 2);
  assert.match(result.stderr, /^usage\/setup error: usage: ui-check <.*\|frame>/m);
});
