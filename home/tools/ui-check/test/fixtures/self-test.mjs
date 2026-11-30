// Purpose: write the fixture of the `ui-check run --self-test` browser test into a folder.
// Usage: node self-test.mjs <folder>   (the folder is made when missing; run ui-check there with HOME=<folder>)
// Writes: a.html, b.html, nd.html, states.json (surface `s`, three Figma states), matrix.json and a Figma cache for
// each state under <folder>/.cache/figma, so the run needs no network.
// Invariants: a and b paint the same pixels on every load; nd paints a random colour on every load, so the self-test
// must name exactly `s / nd / default @300` (the frame width).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pngjs from 'pngjs';
import { cacheDir, writeCache } from '../../lib/cache.mjs';
import { flattenSpec } from '../../lib/spec.mjs';

const { PNG } = pngjs;
const here = path.dirname(fileURLToPath(import.meta.url));
const FILE_KEY = 'SELFTEST';
const SURFACE = 's';
const WIDTHS = [320];
const JSON_INDENT = 2;
const USAGE_EXIT_CODE = 2;
// state name = page base name, then its Figma node id; nd is the nondeterministic page
const PAGES = [['a', '1:1'], ['b', '1:2'], ['nd', '1:3']];

if (!process.argv[2]) {
  console.error('usage: node self-test.mjs <empty folder>');
  process.exit(USAGE_EXIT_CODE);
}
const root = path.resolve(process.argv[2]);
fs.mkdirSync(root, { recursive: true });

const writeJson = (name, value) => fs.writeFileSync(path.join(root, name), `${JSON.stringify(value, null, JSON_INDENT)}\n`);

for (const [state] of PAGES) fs.copyFileSync(path.join(here, 'self-test', `${state}.html`), path.join(root, `${state}.html`));

writeJson('states.json', {
  states: PAGES.map(([state, node]) => ({
    surface: SURFACE,
    state,
    url: pathToFileURL(path.join(root, `${state}.html`)).href,
    widths: WIDTHS,
    figma: { file: FILE_KEY, node },
  })),
});

// One `na` cell keeps `ui-coverage scaffold` from adding entries, so the three states above stay as written.
writeJson('matrix.json', {
  locales: [{ tag: 'en', dir: 'ltr' }],
  widths: WIDTHS,
  surfaces: [{ id: SURFACE, kind: 'other', source: 'home/tools/ui-check/test/fixtures/self-test.mjs', controls: 'none: three static fixture pages with no controls' }],
  cells: [{ surface: SURFACE, state: 'rest', locale: 'en', width: WIDTHS[0], status: 'na', evidence: '', reason: 'the self-test states a, b and nd are hand-made states.json entries' }],
});

const frame = JSON.parse(fs.readFileSync(path.join(here, 'frame.json'), 'utf8'));
const { width, height } = frame.absoluteBoundingBox;
const baseline = new PNG({ width, height });
baseline.data.fill(255);
const entry = { png: PNG.sync.write(baseline), spec: flattenSpec(frame), meta: { scale: 1, width, height } };
for (const [, node] of PAGES) writeCache(cacheDir(FILE_KEY, node, path.join(root, '.cache', 'figma')), entry);
