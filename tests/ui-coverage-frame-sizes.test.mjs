// Purpose: pin the Figma frame sizes of ui-coverage: frames.mjs (frame-size, frame-baseline, frame-source-stale, variants,
// readFramesFile), the way expand and init take frame widths into `widths` and `localeWidths` (cells.mjs, init.mjs, the CLI), and
// the rebase of a states file whose `figma` is a list (init --from). check runs in process with an injected readText and `now`;
// expand and init run the real CLI on temp folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkMatrix } from '../home/tools/ui-coverage/lib/check.mjs';
import { expandMatrix, frameWidthUpdate } from '../home/tools/ui-coverage/lib/cells.mjs';
import { frameSizeProblems, readFramesFile } from '../home/tools/ui-coverage/lib/frames.mjs';
import { initMatrix, rebaseStates } from '../home/tools/ui-coverage/lib/init.mjs';
import { formatReport } from '../home/tools/ui-coverage/lib/report.mjs';
import { cleanEnv } from './clean-env.mjs';
import { makeTempDir } from './temp-dir-helpers.mjs';

const CLI = fileURLToPath(new URL('../home/tools/ui-coverage/ui-coverage.mjs', import.meta.url));
// A scratch HOME so no run can reach the real ~/.claude.
const scratchHome = makeTempDir('ui-frame-sizes-home-');
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: cleanEnv({ HOME: scratchHome, USERPROFILE: scratchHome, TMPDIR: scratchHome }) });

const NOW = Date.parse('2026-11-30T12:00:00Z'); // the injected clock: no test reads the wall clock
const HOUR_MS = 60 * 60 * 1000;
const FILE_KEY = 'KEY';
const FRAMES_PATH = 'frames.json';
const SOURCE_COMMAND = `ui-check figma-frames --file ${FILE_KEY} --node 1:1`;
const SIGN_IN_NODE = '12:40';
const EMAIL_NODE = '20:1';
const VARIANT_NODE = '50:1';
const OTHER_VARIANT_NODE = '50:2';
const HEIGHT = 900;
const DESKTOP = 1440;
const MOBILE = 320;
const OLD_WIDTH = 1000;
const RESIZED_WIDTH = 1100;
const NEW_FRAME_WIDTH = 800;
const CELL = { surface: 'signin', state: 'rest', locale: 'en' };

const isoAgo = (hours) => new Date(NOW - hours * HOUR_MS).toISOString();
const entry = (node, width, height, extra = {}) => ({ node, name: `Frame ${node}`, page: 'Hosted', width, height, cache: { width, height, scale: 1, fetchedAt: '2026-11-01T00:00:00Z' }, ...extra });
const omit = (object, key) => Object.fromEntries(Object.entries(object).filter(([name]) => name !== key));
const sourceOf = (frames, extra = {}) => ({ file: FILE_KEY, source: SOURCE_COMMAND, fetchedAt: isoAgo(0), frames, ...extra });
// What the tool sees: the frames file after a JSON round trip, so a missing key is really missing.
const read = (source) => readFramesFile(JSON.stringify(source));
const sizeMatrix = (frames, widths) => ({ figma: { file: FILE_KEY, framesFile: FRAMES_PATH }, widths, frames });
const mapped = (node, width) => ({ node, name: `Frame ${node}`, width, cells: [CELL] });
const sizeProblems = (matrix, source, options = {}) => frameSizeProblems(matrix, read(source), { now: NOW, ...options });
const codes = (problems) => problems.map((p) => p.code);
// The frame problems of a check; the cells of these small matrices are still todo, which is not what the tests look at.
const frameProblems = (result) => result.problems.filter((p) => p.code.startsWith('frame-'));

const BASE = {
  locales: [{ tag: 'en', dir: 'ltr' }],
  widths: [DESKTOP],
  searched: { backend: ['rg -il mjml api/ -> 0 hits'], siblings: [] },
  deliverable: { reviewUrl: 'http://localhost:4099/review', mockExcluded: 'grep -c authmock dist -> 0' },
  surfaces: [{ id: 'signin', kind: 'screen', source: 'src/signin.tsx', controls: 'none: text only, no controls here' }],
};
const withFigma = (frames, extra = {}) => ({ ...BASE, figma: { file: FILE_KEY, framesFile: FRAMES_PATH }, frames, cells: [{ ...CELL, width: DESKTOP, status: 'todo', evidence: '', reason: '' }], ...extra });
const check = (matrix, source) => checkMatrix(matrix, [], { baseDir: '/m', readText: (path) => (path === `/m/${FRAMES_PATH}` ? JSON.stringify(source) : null), now: NOW });

// A1: Figma gave a frame no usable size.
const UNUSABLE_SIZES = [
  ['width null', { ...entry('1:1', DESKTOP, HEIGHT), width: null }],
  ['width missing', omit(entry('1:1', DESKTOP, HEIGHT), 'width')],
  ['width 0', entry('1:1', 0, HEIGHT)],
  ['width a string', entry('1:1', '1440', HEIGHT)],
  ['height null', { ...entry('1:1', DESKTOP, HEIGHT), height: null }],
  ['height missing', omit(entry('1:1', DESKTOP, HEIGHT), 'height')],
];

test('a mapped frame with no usable Figma size is one frame-size problem and no frame-baseline problem, whatever the cached baseline says', () => {
  const matrix = sizeMatrix([mapped('1:1', DESKTOP)], [DESKTOP]);
  assert.deepEqual(sizeProblems(matrix, sourceOf([entry('1:1', DESKTOP, HEIGHT)])), [], 'a usable size is no problem');
  for (const [label, broken] of UNUSABLE_SIZES) {
    // the cache keeps its old size, so a build that compares it with the unusable size would call it a baseline problem
    const problems = sizeProblems(matrix, sourceOf([{ ...broken, cache: { width: DESKTOP, height: HEIGHT, scale: 1, fetchedAt: null } }]));
    assert.deepEqual(codes(problems), ['frame-size'], label);
    assert.match(problems[0].message, /^frame 1:1 "[^"]*" has no usable size in Figma \(width .*, height .*; read 2026-11-30 12:00Z\): re-read the frames file \(/, label);
    assert.match(problems[0].message, /; if it stays unknown, give the node a size in Figma$/, label);
  }
});

test('the message of an unusable size names what Figma gave: none for null or missing, the value otherwise', () => {
  const matrix = sizeMatrix([mapped('1:1', DESKTOP)], [DESKTOP]);
  const message = (frame) => sizeProblems(matrix, sourceOf([frame]))[0].message;
  assert.match(message(UNUSABLE_SIZES[0][1]), /\(width none, height 900;/);
  assert.match(message(UNUSABLE_SIZES[3][1]), /\(width 1440, height 900;/);
  assert.match(message(UNUSABLE_SIZES[5][1]), /\(width 1440, height none;/);
});

// A2: the cached baseline cannot be used, or does not exist.
test('a baseline that cannot be used says why and asks for --refresh; no cache and no reason keeps the plain "no cached baseline" text', () => {
  const matrix = sizeMatrix([mapped('1:1', DESKTOP)], [DESKTOP]);
  const pull = `ui-check figma-pull --file ${FILE_KEY} --node 1:1`;
  const unusable = sizeProblems(matrix, sourceOf([{ ...entry('1:1', DESKTOP, HEIGHT), cache: null, cacheProblem: 'cache folder has no map.json' }]));
  assert.deepEqual(unusable.map((p) => [p.code, p.message]), [['frame-baseline', `frame 1:1 baseline cannot be used (cache folder has no map.json): run ${pull} --refresh, then re-read the frames file`]]);
  const missing = sizeProblems(matrix, sourceOf([{ ...entry('1:1', DESKTOP, HEIGHT), cache: null }]));
  assert.deepEqual(missing.map((p) => [p.code, p.message]), [['frame-baseline', `frame 1:1 has no cached baseline: run ${pull}`]]);
});

test('a cached baseline that differs from Figma only in height is a frame-baseline problem', () => {
  const matrix = sizeMatrix([mapped('1:1', DESKTOP)], [DESKTOP]);
  const tall = entry('1:1', DESKTOP, HEIGHT, { cache: { width: DESKTOP, height: 800, scale: 1, fetchedAt: '2026-11-01T00:00:00Z' } });
  assert.deepEqual(sizeProblems(matrix, sourceOf([tall])).map((p) => [p.code, p.message]), [['frame-baseline', `frame 1:1 baseline is ${DESKTOP}x800 (pulled 2026-11-01) but Figma is ${DESKTOP}x${HEIGHT}: run ui-check figma-pull --file ${FILE_KEY} --node 1:1 --refresh, then re-read the frames file`]]);
});

test('a frames-file entry without a cache key (an older figma-frames) gets no frame-baseline problem', () => {
  const matrix = sizeMatrix([mapped('1:1', DESKTOP)], [DESKTOP]);
  assert.deepEqual(sizeProblems(matrix, sourceOf([omit(entry('1:1', DESKTOP, HEIGHT), 'cache')])), []);
});

test('the problems come in the order stale, size, baseline, whichever frame they belong to', () => {
  const matrix = sizeMatrix([mapped('1:1', DESKTOP), mapped('1:2', 1500)], [DESKTOP, 1500]);
  const source = sourceOf([
    entry('1:1', DESKTOP, HEIGHT, { cache: { width: OLD_WIDTH, height: HEIGHT, scale: 1, fetchedAt: null } }),
    entry('1:2', DESKTOP, HEIGHT),
  ], { fetchedAt: isoAgo(30) });
  assert.deepEqual(codes(sizeProblems(matrix, source)), ['frame-source-stale', 'frame-size', 'frame-baseline']);
});

// A3: component-set variants.
const VARIANT_SOURCE = (variantExtra = {}) => sourceOf([entry(SIGN_IN_NODE, DESKTOP, HEIGHT)], {
  variants: [
    entry(VARIANT_NODE, MOBILE, 48, { set: 'Button', ...variantExtra }),
    entry(OTHER_VARIANT_NODE, 640, 48, { set: 'Button', cache: { width: 600, height: 48, scale: 1, fetchedAt: null } }),
  ],
});

test('a matrix frame mapped to a variant gets frame-size when its width differs and frame-baseline when its cache differs; an unmapped variant gives nothing', () => {
  const matrix = sizeMatrix([mapped(SIGN_IN_NODE, DESKTOP), mapped(VARIANT_NODE, 300)], [300, DESKTOP]);
  const problems = sizeProblems(matrix, VARIANT_SOURCE({ cache: { width: 300, height: 48, scale: 1, fetchedAt: '2026-11-01T00:00:00Z' } }));
  assert.deepEqual(codes(problems), ['frame-size', 'frame-baseline']);
  assert.match(problems[0].message, new RegExp(`^frame ${VARIANT_NODE} "Frame ${VARIANT_NODE}" is 320 px wide in Figma \\(read [^)]*\\) but 300 in the matrix: `));
  assert.match(problems[1].message, new RegExp(`^frame ${VARIANT_NODE} baseline is 300x48 \\(pulled 2026-11-01\\) but Figma is 320x48: `));
  assert.ok(problems.every((p) => !p.message.includes(OTHER_VARIANT_NODE)), 'the unmapped variant is not reported');
});

test('the width advice of a variant says to set the matrix width by hand and add it to widths; a plain frame still says run expand', () => {
  const hand = `set its matrix width to ${MOBILE} and add ${MOBILE} to widths by hand (expand reads no variants)`;
  const resized = sizeProblems(sizeMatrix([mapped(VARIANT_NODE, 300)], [300]), VARIANT_SOURCE())[0].message;
  assert.ok(resized.endsWith(`but 300 in the matrix: ${hand}`), resized);
  const notInWidths = sizeProblems(sizeMatrix([mapped(VARIANT_NODE, MOBILE)], [DESKTOP]), VARIANT_SOURCE())[0].message;
  assert.ok(notInWidths.endsWith(`width ${MOBILE} is not in widths: ${hand}`), notInWidths);
  const plain = sizeProblems(sizeMatrix([mapped(SIGN_IN_NODE, 1500)], [1500]), sourceOf([entry(SIGN_IN_NODE, DESKTOP, HEIGHT)]))[0].message;
  assert.ok(plain.endsWith('but 1500 in the matrix: run ui-coverage expand'), plain);
  assert.ok(!resized.includes('run ui-coverage expand') && !notInWidths.includes('run ui-coverage expand'));
});

// A4: the shape of a frames file.
test('readFramesFile: variants that are not a list of entries with a node are not a frames file; no variants key still reads', () => {
  const frames = [entry(SIGN_IN_NODE, DESKTOP, HEIGHT)];
  for (const variants of [null, 'Button', {}, [1], [null], [{ name: 'no node' }], [{ node: '' }], [entry(VARIANT_NODE, MOBILE, 48), { name: 'no node' }]]) {
    assert.equal(read(sourceOf(frames, { variants })), null, JSON.stringify(variants));
  }
  const old = sourceOf(frames);
  assert.deepEqual(read(old), old);
  const withVariants = sourceOf(frames, { variants: [entry(VARIANT_NODE, MOBILE, 48)] });
  assert.deepEqual(read(withVariants), withVariants);
  assert.deepEqual(read(sourceOf(frames, { variants: [] })), sourceOf(frames, { variants: [] }));
});

test('check reports a frames file with malformed variants as frame-source, never as a crash', () => {
  const result = check(withFigma([{ node: SIGN_IN_NODE, name: 'Sign in', width: DESKTOP, cells: [CELL] }]), sourceOf([entry(SIGN_IN_NODE, DESKTOP, HEIGHT)], { variants: 'Button' }));
  assert.deepEqual(frameProblems(result).map((p) => [p.code, p.message]), [['frame-source', `figma.framesFile ${FRAMES_PATH} cannot be read or is not a frames file: write it with ui-check figma-frames`]]);
});

test('a variant of the frames file is never frame-missing, whether or not the matrix maps it', () => {
  const source = VARIANT_SOURCE();
  const unmapped = check(withFigma([SIGN_IN_FRAME]), source);
  assert.deepEqual(unmapped.problems.filter((p) => p.code === 'frame-missing'), []);
  const mappedVariant = check(withFigma([SIGN_IN_FRAME, { node: VARIANT_NODE, name: 'Button', width: MOBILE, cells: [CELL] }], { widths: [MOBILE, DESKTOP] }), source);
  assert.deepEqual(mappedVariant.problems.filter((p) => p.code === 'frame-missing'), []);
  // a plain frame the matrix lacks is still frame-missing, so the filter is not just switched off
  const missing = check(withFigma([]), source).problems.filter((p) => p.code === 'frame-missing').map((p) => p.message);
  assert.deepEqual(missing, [`frame ${SIGN_IN_NODE} "Frame ${SIGN_IN_NODE}" is in ${FRAMES_PATH} but not in matrix frames: run expand, then map it or mark it notBuilt`]);
});

// B5: the age limit.
const SIGN_IN_FRAME = { node: SIGN_IN_NODE, name: 'Sign in', width: DESKTOP, cells: [CELL] };
const staleOf = (hours, options) => check(withFigma([SIGN_IN_FRAME]), sourceOf([entry(SIGN_IN_NODE, DESKTOP, HEIGHT)], { fetchedAt: isoAgo(hours) })).problems.filter((p) => p.code === 'frame-source-stale').map((p) => p.message);

test('a frames file read 24.5 hours before now is stale, one read 23.5 hours before is not (check, with the injected clock)', () => {
  const stale = staleOf(24.5);
  assert.equal(stale.length, 1);
  assert.match(stale[0], new RegExp(`^figma\\.framesFile ${FRAMES_PATH} was read from Figma 2026-11-29 11:30Z: re-read it \\(${SOURCE_COMMAND} --out ${FRAMES_PATH}\\), then run ui-coverage expand;`));
  assert.deepEqual(staleOf(23.5), []);
  assert.deepEqual(staleOf(0), []);
});

test('the age limit of frameSizeProblems follows the injected now; --frames-cached drops the rule; a file with no read time is stale', () => {
  const matrix = sizeMatrix([mapped(SIGN_IN_NODE, DESKTOP)], [DESKTOP]);
  const staleCodes = (source, options) => codes(sizeProblems(matrix, source, options));
  const frames = [entry(SIGN_IN_NODE, DESKTOP, HEIGHT)];
  assert.deepEqual(staleCodes(sourceOf(frames, { fetchedAt: isoAgo(24.5) })), ['frame-source-stale']);
  assert.deepEqual(staleCodes(sourceOf(frames, { fetchedAt: isoAgo(23.5) })), []);
  // the same file is fresh when the clock says it was read 23.5 hours ago
  assert.deepEqual(staleCodes(sourceOf(frames, { fetchedAt: isoAgo(24.5) }), { now: NOW - HOUR_MS }), []);
  assert.deepEqual(staleCodes(sourceOf(frames, { fetchedAt: isoAgo(24.5) }), { framesCached: true }), []);
  assert.deepEqual(staleCodes(omit(sourceOf(frames), 'fetchedAt')), ['frame-source-stale']);
});

// The age limit at its edge: README says exactly 24 hours still counts as fresh.
test('a frames file read exactly 24 hours before now is fresh, one more minute makes it stale', () => {
  const matrix = sizeMatrix([mapped(SIGN_IN_NODE, DESKTOP)], [DESKTOP]);
  const frames = [entry(SIGN_IN_NODE, DESKTOP, HEIGHT)];
  const minuteMs = 60 * 1000;
  assert.deepEqual(codes(sizeProblems(matrix, sourceOf(frames, { fetchedAt: new Date(NOW - 24 * HOUR_MS).toISOString() }))), []);
  assert.deepEqual(codes(sizeProblems(matrix, sourceOf(frames, { fetchedAt: new Date(NOW - 24 * HOUR_MS - minuteMs).toISOString() }))), ['frame-source-stale']);
  assert.deepEqual(staleOf(24), []);
  assert.equal(staleOf(24 + 1 / 60).length, 1);
});

// The wording of a frames file with no read time (README: `never`), and of the saved-copy line.
test('a frames file with no usable read time is stale "never", and the frame sizes line says it was never read', () => {
  const frames = [entry(SIGN_IN_NODE, DESKTOP, HEIGHT)];
  for (const source of [omit(sourceOf(frames), 'fetchedAt'), sourceOf(frames, { fetchedAt: 'not a time' })]) {
    const result = check(withFigma([SIGN_IN_FRAME]), source);
    const stale = result.problems.filter((p) => p.code === 'frame-source-stale').map((p) => p.message);
    assert.equal(stale.length, 1);
    assert.match(stale[0], new RegExp(`^figma\\.framesFile ${FRAMES_PATH} was read from Figma never: re-read it \\(${SOURCE_COMMAND} --out ${FRAMES_PATH}\\)`));
    assert.ok(formatReport(result).split('\n').includes(`frame sizes: never read from Figma (${FRAMES_PATH})`), formatReport(result));
  }
});

const sizesLine = (result) => formatReport(result).split('\n').find((line) => line.startsWith('frame sizes:'));
const checkCached = (source, framesCached) => checkMatrix(withFigma([SIGN_IN_FRAME]), [], { baseDir: '/m', readText: (path) => (path === `/m/${FRAMES_PATH}` ? JSON.stringify(source) : null), now: NOW, framesCached });
const OLD_READ = '2026-11-20T08:15:00Z';

test('check with framesCached treats an old frames file as usable and prints the saved-copy line; without it the file is stale and the line says read from Figma', () => {
  const source = sourceOf([entry(SIGN_IN_NODE, DESKTOP, HEIGHT)], { fetchedAt: OLD_READ });
  const cached = checkCached(source, true);
  assert.deepEqual(cached.problems.filter((p) => p.code === 'frame-source-stale'), []);
  assert.equal(sizesLine(cached), 'frame sizes: saved copy read 2026-11-20 08:15Z (Figma not read; name it in the report)');
  const live = checkCached(source, false);
  assert.equal(live.problems.filter((p) => p.code === 'frame-source-stale').length, 1);
  assert.equal(sizesLine(live), `frame sizes: read from Figma 2026-11-20 08:15Z (${FRAMES_PATH})`);
  // the size and baseline rules still apply to a saved copy
  const resized = checkCached(sourceOf([entry(SIGN_IN_NODE, 1500, HEIGHT)], { fetchedAt: OLD_READ }), true);
  assert.deepEqual(resized.problems.filter((p) => p.code === 'frame-size').length, 1);
});

test('the saved-copy line of a frames file with no read time says so', () => {
  const result = checkCached(omit(sourceOf([entry(SIGN_IN_NODE, DESKTOP, HEIGHT)]), 'fetchedAt'), true);
  assert.equal(sizesLine(result), 'frame sizes: saved copy read at an unknown time (Figma not read; name it in the report)');
  assert.deepEqual(result.problems.filter((p) => p.code === 'frame-source-stale'), []);
});

// B6: the baseline of a frame that no matrix cell uses.
test('a mapped frame that no matrix cell uses still gets its frame-baseline problem', () => {
  const stale = { cache: { width: OLD_WIDTH, height: HEIGHT, scale: 1, fetchedAt: '2026-11-01T00:00:00Z' } };
  const noSurface = { node: '30:1', name: 'Nowhere', width: DESKTOP, cells: [{ ...CELL, surface: 'nope' }] };
  const noWidth = { node: '30:2', name: 'Narrow', width: 390, cells: [CELL] };
  const source = sourceOf([entry(SIGN_IN_NODE, DESKTOP, HEIGHT), entry('30:1', DESKTOP, HEIGHT, stale), entry('30:2', 390, HEIGHT, stale)]);
  const result = check(withFigma([SIGN_IN_FRAME, noSurface, noWidth]), source);
  assert.equal(result.problems.filter((p) => p.code === 'frame-cell').length, 2, 'both frames map to no matrix cell');
  assert.deepEqual(result.problems.filter((p) => p.code === 'frame-baseline').map((p) => p.message), [
    `frame 30:1 baseline is ${OLD_WIDTH}x${HEIGHT} (pulled 2026-11-01) but Figma is ${DESKTOP}x${HEIGHT}: run ui-check figma-pull --file ${FILE_KEY} --node 30:1 --refresh, then re-read the frames file`,
    `frame 30:2 baseline is ${OLD_WIDTH}x${HEIGHT} (pulled 2026-11-01) but Figma is 390x${HEIGHT}: run ui-check figma-pull --file ${FILE_KEY} --node 30:2 --refresh, then re-read the frames file`,
  ]);
});

test('a frame marked not built has no cells, so a baseline of another size is not its problem', () => {
  const notBuilt = { node: '30:3', name: 'Old variant', width: DESKTOP, notBuilt: 'dropped from the product, owner confirmed' };
  const source = sourceOf([entry(SIGN_IN_NODE, DESKTOP, HEIGHT), entry('30:3', DESKTOP, HEIGHT, { cache: { width: OLD_WIDTH, height: HEIGHT, scale: 1, fetchedAt: null } })]);
  assert.deepEqual(frameProblems(check(withFigma([SIGN_IN_FRAME, notBuilt]), source)), []);
});

// B7-B10: expand and init take frame widths into widths and localeWidths.
const RULES_MATRIX = (localeWidths) => ({
  ...BASE,
  locales: [{ tag: 'en', dir: 'ltr' }, { tag: 'fa', dir: 'rtl' }],
  widths: [MOBILE, OLD_WIDTH, DESKTOP],
  localeChecks: 'rules',
  localeWidths,
  localeWidthsReason: 'owner rule: other languages are checked by rules, not a full run',
  figma: { file: FILE_KEY, framesFile: FRAMES_PATH },
  frames: [{ node: SIGN_IN_NODE, name: 'Sign in', width: OLD_WIDTH, cells: [CELL] }],
  cells: [],
});
const FIGMA_RESIZED = { node: SIGN_IN_NODE, name: 'Sign in', width: RESIZED_WIDTH };
const FIGMA_NEW = { node: EMAIL_NODE, name: 'Email', width: NEW_FRAME_WIDTH };
const faRestWidths = (matrix) => matrix.cells.filter((cell) => cell.locale === 'fa' && cell.state === 'rest').map((cell) => cell.width).sort((a, b) => a - b);

// each: the localeWidths before, the frames of Figma, and every width that must be in widths and localeWidths after
const EXPAND_SCENARIOS = [
  ['a resized frame (its old width was not in localeWidths)', [MOBILE], [FIGMA_RESIZED], [MOBILE, OLD_WIDTH, RESIZED_WIDTH, DESKTOP], [MOBILE, RESIZED_WIDTH]],
  ['a resized frame (its old width stays in localeWidths)', [MOBILE, OLD_WIDTH], [FIGMA_RESIZED], [MOBILE, OLD_WIDTH, RESIZED_WIDTH, DESKTOP], [MOBILE, OLD_WIDTH, RESIZED_WIDTH]],
  ['a new frame (not in localeWidths)', [MOBILE], [FIGMA_NEW], [MOBILE, NEW_FRAME_WIDTH, OLD_WIDTH, DESKTOP], [MOBILE, NEW_FRAME_WIDTH]],
  ['a resized and a new frame together', [MOBILE], [FIGMA_RESIZED, FIGMA_NEW], [MOBILE, NEW_FRAME_WIDTH, OLD_WIDTH, RESIZED_WIDTH, DESKTOP], [MOBILE, NEW_FRAME_WIDTH, RESIZED_WIDTH]],
  ['a resized and a new frame together (old width in localeWidths)', [MOBILE, OLD_WIDTH], [FIGMA_RESIZED, FIGMA_NEW], [MOBILE, NEW_FRAME_WIDTH, OLD_WIDTH, RESIZED_WIDTH, DESKTOP], [MOBILE, NEW_FRAME_WIDTH, OLD_WIDTH, RESIZED_WIDTH]],
];

test('expand: every width of a resized or new frame joins widths and localeWidths, the old width is kept, and the later locale gets cells there', () => {
  for (const [label, before, figma, widths, localeWidths] of EXPAND_SCENARIOS) {
    const expanded = expandMatrix(RULES_MATRIX(before), figma, { joinLocaleWidths: true });
    assert.deepEqual(expanded.widths, widths, `${label}: widths`);
    assert.deepEqual(expanded.localeWidths, localeWidths, `${label}: localeWidths`);
    assert.deepEqual(faRestWidths(expanded), localeWidths, `${label}: later-locale rest cells`);
    assert.deepEqual(expandMatrix(expanded, figma, { joinLocaleWidths: true }), expanded, `${label}: a second expand changes nothing`);
  }
});

test('expand: a resized frame takes the new width, a new frame is listed with its width, and the change is reported', () => {
  const expanded = expandMatrix(RULES_MATRIX([MOBILE]), [FIGMA_RESIZED, FIGMA_NEW], { joinLocaleWidths: true });
  assert.deepEqual(expanded.frames, [
    { node: SIGN_IN_NODE, name: 'Sign in', width: RESIZED_WIDTH, cells: [CELL] },
    { node: EMAIL_NODE, name: 'Email', width: NEW_FRAME_WIDTH, cells: [] },
  ]);
  const update = frameWidthUpdate(RULES_MATRIX([MOBILE]), [FIGMA_RESIZED, FIGMA_NEW]);
  assert.deepEqual(update.changes, [{ node: SIGN_IN_NODE, from: OLD_WIDTH, to: RESIZED_WIDTH }]);
  assert.deepEqual(update.localeWidths, [MOBILE, NEW_FRAME_WIDTH, RESIZED_WIDTH]);
});

test('expand: localeWidths is not created when the matrix has none (no localeChecks, or full)', () => {
  const plain = { ...RULES_MATRIX([MOBILE]) };
  delete plain.localeChecks;
  delete plain.localeWidths;
  delete plain.localeWidthsReason;
  for (const matrix of [plain, { ...plain, localeChecks: 'full' }]) {
    const expanded = expandMatrix(matrix, [FIGMA_RESIZED, FIGMA_NEW], { joinLocaleWidths: true });
    assert.equal(Object.hasOwn(expanded, 'localeWidths'), false, String(matrix.localeChecks));
    assert.deepEqual(expanded.widths, [MOBILE, NEW_FRAME_WIDTH, OLD_WIDTH, RESIZED_WIDTH, DESKTOP]);
    assert.equal(Object.hasOwn(frameWidthUpdate(matrix, [FIGMA_NEW]), 'localeWidths'), false);
  }
});

const FRAMES_FOR_INIT = [{ node: SIGN_IN_NODE, name: 'Sign in', width: DESKTOP }, { node: EMAIL_NODE, name: 'Email', width: 600 }];
const initInput = (extra = {}) => ({
  locales: [{ tag: 'en', dir: 'ltr' }, { tag: 'fa', dir: 'rtl' }],
  widths: [MOBILE, DESKTOP],
  surfaces: ['signin'],
  breakpoints: [],
  framesSource: { path: FRAMES_PATH, data: { file: FILE_KEY, frames: FRAMES_FOR_INIT } },
  ...extra,
});

test('init: no localeWidths is created without localeChecks rules, and a frame width still joins widths', () => {
  for (const localeChecks of [undefined, 'full']) {
    const matrix = initMatrix(initInput({ localeChecks }));
    assert.equal(Object.hasOwn(matrix, 'localeWidths'), false, String(localeChecks));
    assert.deepEqual(matrix.widths, [MOBILE, 600, DESKTOP]);
  }
});

test('init: an explicit localeWidths list stays exactly as given while the frame widths join widths', () => {
  const matrix = initMatrix(initInput({ localeChecks: 'rules', localeWidths: [MOBILE, DESKTOP] }));
  assert.deepEqual(matrix.localeWidths, [MOBILE, DESKTOP]);
  assert.deepEqual(matrix.widths, [MOBILE, 600, DESKTOP]);
  assert.deepEqual(faRestWidths(matrix), [MOBILE, DESKTOP]);
});

test('init: without a localeWidths list, rules get the narrowest width and every frame width', () => {
  const matrix = initMatrix(initInput({ localeChecks: 'rules' }));
  assert.deepEqual(matrix.localeWidths, [MOBILE, 600, DESKTOP]);
  assert.deepEqual(faRestWidths(matrix), [MOBILE, 600, DESKTOP]);
});

async function workdir(files) {
  const dir = makeTempDir('ui-frame-sizes-');
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  return dir;
}
const readMatrix = async (path) => JSON.parse(await readFile(path, 'utf8'));
const framesFileText = (...frames) => ({ file: FILE_KEY, source: SOURCE_COMMAND, fetchedAt: isoAgo(0), frames: frames.map(({ node, name, width }) => entry(node, width, HEIGHT, { name })) });

test('init CLI: --locale-widths stays as given, the default list holds every frame width, and no list is made without rules', async () => {
  const dir = await workdir({ [FRAMES_PATH]: framesFileText(...FRAMES_FOR_INIT) });
  const base = ['--locales', 'en:ltr,fa:rtl', '--widths', `${MOBILE},${DESKTOP}`, '--surfaces', 'signin', '--breakpoints', 'none', '--frames', join(dir, FRAMES_PATH)];
  const explicit = run('init', join(dir, 'explicit.json'), ...base, '--locale-checks', 'rules', '--locale-widths', `${MOBILE},${DESKTOP}`);
  assert.equal(explicit.status, 0, explicit.stderr);
  const explicitMatrix = await readMatrix(join(dir, 'explicit.json'));
  assert.deepEqual(explicitMatrix.localeWidths, [MOBILE, DESKTOP]);
  assert.deepEqual(explicitMatrix.widths, [MOBILE, 600, DESKTOP]);
  assert.equal(run('init', join(dir, 'default.json'), ...base, '--locale-checks', 'rules').status, 0);
  assert.deepEqual((await readMatrix(join(dir, 'default.json'))).localeWidths, [MOBILE, 600, DESKTOP]);
  assert.equal(run('init', join(dir, 'none.json'), ...base).status, 0);
  assert.equal(Object.hasOwn(await readMatrix(join(dir, 'none.json')), 'localeWidths'), false);
});

test('expand CLI: prints the width changes, records the new widths in widths and localeWidths, and a second run changes nothing', async () => {
  const dir = await workdir({ 'matrix.json': RULES_MATRIX([MOBILE]), [FRAMES_PATH]: framesFileText(FIGMA_RESIZED, FIGMA_NEW) });
  const matrixFile = join(dir, 'matrix.json');
  const first = run('expand', matrixFile);
  assert.equal(first.status, 0, first.stderr);
  const after = await readMatrix(matrixFile);
  assert.deepEqual(after.widths, [MOBILE, NEW_FRAME_WIDTH, OLD_WIDTH, RESIZED_WIDTH, DESKTOP]);
  assert.deepEqual(after.localeWidths, [MOBILE, NEW_FRAME_WIDTH, RESIZED_WIDTH]);
  assert.deepEqual(after.frames.map((frame) => [frame.node, frame.width]), [[SIGN_IN_NODE, RESIZED_WIDTH], [EMAIL_NODE, NEW_FRAME_WIDTH]]);
  assert.deepEqual(faRestWidths(after), after.localeWidths);
  const lines = first.stdout.trim().split('\n');
  assert.equal(lines[0], `frame ${SIGN_IN_NODE}: width ${OLD_WIDTH} -> ${RESIZED_WIDTH}`);
  assert.equal(lines[1], `${matrixFile}: ${after.cells.length} cells added, 1 frames added, ${after.cells.length} in total`);
  const before = await readFile(matrixFile, 'utf8');
  const second = run('expand', matrixFile);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(await readFile(matrixFile, 'utf8'), before);
  assert.equal(second.stdout.includes('width'), false, second.stdout);
});

test('expand CLI: a matrix without localeWidths gets none, and a resized frame still reaches widths', async () => {
  const matrix = { ...RULES_MATRIX([MOBILE]), locales: [{ tag: 'en', dir: 'ltr' }] };
  for (const key of ['localeChecks', 'localeWidths', 'localeWidthsReason']) delete matrix[key];
  const dir = await workdir({ 'matrix.json': matrix, [FRAMES_PATH]: framesFileText(FIGMA_RESIZED, FIGMA_NEW) });
  assert.equal(run('expand', join(dir, 'matrix.json')).status, 0);
  const after = await readMatrix(join(dir, 'matrix.json'));
  assert.equal(Object.hasOwn(after, 'localeWidths'), false);
  assert.deepEqual(after.widths, [MOBILE, NEW_FRAME_WIDTH, OLD_WIDTH, RESIZED_WIDTH, DESKTOP]);
});

// C: init --from rebases a states file whose figma is a list of frames.
const OLD_DIR = join('work', 'old');
const NEW_DIR = join('work', 'new', 'deep');
const ABSOLUTE_MAP = join(makeTempDir('ui-frame-sizes-abs-'), 'shared-map.json');

test('rebaseStates: each map path of a figma list is rebased, an absolute map and an item without a map are kept, the order is kept', () => {
  const noMap = { file: FILE_KEY, node: '3:3' };
  const statesFile = {
    defaults: { viewport: DESKTOP },
    states: [{ surface: 'signin', state: 'rest', locale: 'en', figma: [{ file: FILE_KEY, node: '1:1', map: join('maps', 'a.json') }, noMap, { file: FILE_KEY, node: '2:2', map: ABSOLUTE_MAP }, { file: FILE_KEY, node: '4:4', map: join('maps', 'b.json') }] }],
  };
  const rebased = rebaseStates(statesFile, OLD_DIR, NEW_DIR);
  assert.deepEqual(rebased.states[0].figma, [
    { file: FILE_KEY, node: '1:1', map: join('..', '..', 'old', 'maps', 'a.json') },
    noMap,
    { file: FILE_KEY, node: '2:2', map: ABSOLUTE_MAP },
    { file: FILE_KEY, node: '4:4', map: join('..', '..', 'old', 'maps', 'b.json') },
  ]);
  assert.deepEqual(rebased.defaults, statesFile.defaults);
  assert.equal(statesFile.states[0].figma[0].map, join('maps', 'a.json'), 'the input is not changed');
});

test('rebaseStates: an object figma, a null figma and an absent figma behave as before', () => {
  const statesFile = {
    states: [
      { surface: 'a', state: 'rest', locale: 'en', figma: { file: FILE_KEY, node: '1:1', map: 'a.json' } },
      { surface: 'b', state: 'rest', locale: 'en', figma: null },
      { surface: 'c', state: 'rest', locale: 'en' },
      { surface: 'd', state: 'rest', locale: 'en', figma: { file: FILE_KEY, node: '1:2' }, steps: 'steps.json' },
    ],
  };
  const { states } = rebaseStates(statesFile, OLD_DIR, NEW_DIR);
  assert.deepEqual(states[0].figma, { file: FILE_KEY, node: '1:1', map: join('..', '..', 'old', 'a.json') });
  assert.equal(states[1].figma, null);
  assert.equal(Object.hasOwn(states[2], 'figma'), false);
  assert.deepEqual(states[3], { surface: 'd', state: 'rest', locale: 'en', figma: { file: FILE_KEY, node: '1:2' }, steps: join('..', '..', 'old', 'steps.json') });
});

test('init --from copies the old states.json with the map paths of a figma list rebased to the new folder', async () => {
  const dir = await workdir({ 'old-matrix.json': { ...BASE, cells: [] }, 'states.json': {
    defaults: {},
    states: [{ surface: 'signin', state: 'rest', locale: 'en', url: 'http://x', figma: [{ file: FILE_KEY, node: '1:1', map: join('maps', 'a.json') }, { file: FILE_KEY, node: '2:2', map: ABSOLUTE_MAP }, { file: FILE_KEY, node: '3:3' }] }],
  } });
  await mkdir(join(dir, 'new'));
  const result = run('init', join(dir, 'new', 'matrix.json'), '--from', join(dir, 'old-matrix.json'));
  assert.equal(result.status, 0, result.stderr);
  const copied = JSON.parse(await readFile(join(dir, 'new', 'states.json'), 'utf8'));
  assert.deepEqual(copied.states[0].figma, [
    { file: FILE_KEY, node: '1:1', map: join('..', 'maps', 'a.json') },
    { file: FILE_KEY, node: '2:2', map: ABSOLUTE_MAP },
    { file: FILE_KEY, node: '3:3' },
  ]);
});

test('check CLI: --frames-cached prints the saved-copy line and no frame-source-stale; without it the old file is stale', async () => {
  const dir = await workdir({ 'matrix.json': withFigma([SIGN_IN_FRAME]), [FRAMES_PATH]: sourceOf([entry(SIGN_IN_NODE, DESKTOP, HEIGHT)], { fetchedAt: '2000-01-01T00:00:00Z' }) });
  const cached = run('check', join(dir, 'matrix.json'), '--frames-cached');
  const cachedLines = cached.stdout.split('\n');
  assert.ok(cachedLines.includes('frame sizes: saved copy read 2000-01-01 00:00Z (Figma not read; name it in the report)'), cached.stdout);
  assert.equal(cached.stdout.includes('frame-source-stale'), false, cached.stdout);
  const live = run('check', join(dir, 'matrix.json'));
  assert.ok(live.stdout.split('\n').includes(`frame sizes: read from Figma 2000-01-01 00:00Z (${FRAMES_PATH})`), live.stdout);
  assert.match(live.stdout, /\[frame-source-stale\] figma\.framesFile frames\.json was read from Figma 2000-01-01 00:00Z: re-read it \(/);
});

test('init --from with a figma section says the frame sizes come from Figma: re-read the frames file, then run expand; without one it says nothing of frames', async () => {
  const frames = sourceOf([entry(SIGN_IN_NODE, DESKTOP, HEIGHT)]);
  const dir = await workdir({ 'old-matrix.json': withFigma([SIGN_IN_FRAME]), [FRAMES_PATH]: frames, 'plain-matrix.json': { ...BASE, cells: [] } });
  await mkdir(join(dir, 'new'));
  const moved = join('..', FRAMES_PATH);
  const figma = run('init', join(dir, 'new', 'matrix.json'), '--from', join(dir, 'old-matrix.json'));
  assert.equal(figma.status, 0, figma.stderr);
  // the frames file is re-read with its own source command, written back to the path the new matrix names
  assert.ok(figma.stdout.includes(`; frame sizes come from Figma: re-read ${moved} (${SOURCE_COMMAND} --out ${moved}), then run ui-coverage expand; check fails until then`), figma.stdout);
  const plain = run('init', join(dir, 'new', 'plain.json'), '--from', join(dir, 'plain-matrix.json'));
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.stdout.includes('frame sizes come from Figma'), false, plain.stdout);
});
