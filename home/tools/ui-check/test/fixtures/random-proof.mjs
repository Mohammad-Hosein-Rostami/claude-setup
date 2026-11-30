// Purpose: write the fixture of the `ui-check run --random-proof` browser test into a folder.
// Usage: node random-proof.mjs <folder>   (the folder is made when missing; run ui-check there with HOME=<folder>)
// Writes: rs.html, nd.html, states.json (surface `s`, states rs then nd, no Figma) and matrix.json.
// Invariants: rs paints the same pixels on every load and reads only random values, so `run --random-proof` must prove
// it; nd paints other pixels on every load, so it is never proven; neither page reads a clock or loads anything else.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SURFACE = 's';
const WIDTHS = [320, 768];
const JSON_INDENT = 2;
const USAGE_EXIT_CODE = 2;
const PAGE_HEAD = '<!doctype html><meta charset="utf-8">';
const BOX_STYLE = 'width:300px;height:120px';
// Both random values are kept in the page but never reach a pixel: the box is a fixed colour.
const RS_PAGE = `${PAGE_HEAD}<title>random-proof rs</title>
<body style="margin:0;background:#fff"><div style="${BOX_STYLE};background:#369"></div>
<script>
  document.body.dataset.random = [Math.random(), crypto.getRandomValues(new Uint32Array(1))[0]].join(' ');
</script>
`;
// Three random 8-bit channels: two loads show the same colour only once in about 16 million.
const ND_PAGE = `${PAGE_HEAD}<title>random-proof nd</title>
<body style="margin:0;background:#fff"><div id="box" style="${BOX_STYLE}"></div>
<script>
  const channel = () => Math.floor(Math.random() * 256);
  document.getElementById('box').style.background = 'rgb(' + [channel(), channel(), channel()].join(',') + ')';
</script>
`;
// state name = page base name; rs is the proven page, nd the one that stays unproven
const PAGES = [['rs', RS_PAGE], ['nd', ND_PAGE]];

if (!process.argv[2]) {
  console.error('usage: node random-proof.mjs <empty folder>');
  process.exit(USAGE_EXIT_CODE);
}
const root = path.resolve(process.argv[2]);
fs.mkdirSync(root, { recursive: true });

const writeJson = (name, value) => fs.writeFileSync(path.join(root, name), `${JSON.stringify(value, null, JSON_INDENT)}\n`);

for (const [state, html] of PAGES) fs.writeFileSync(path.join(root, `${state}.html`), html);

writeJson('states.json', {
  states: PAGES.map(([state]) => ({
    surface: SURFACE,
    state,
    url: pathToFileURL(path.join(root, `${state}.html`)).href,
    widths: WIDTHS,
  })),
});

// One `na` cell per width keeps `ui-coverage scaffold` from adding entries, so the two states above stay as written.
writeJson('matrix.json', {
  locales: [{ tag: 'en', dir: 'ltr' }],
  widths: WIDTHS,
  surfaces: [{ id: SURFACE, kind: 'other', source: 'home/tools/ui-check/test/fixtures/random-proof.mjs', controls: 'none: two static fixture pages with no controls' }],
  cells: WIDTHS.map((width) => ({ surface: SURFACE, state: 'rest', locale: 'en', width, status: 'na', evidence: '', reason: 'the random-proof states rs and nd are hand-made states.json entries' })),
});
