// Purpose: browser-free tests for the `rtl-mirror` finding of `batch` (lib/mirror.mjs): the pure mirror decision (`mirrorFindings`), the in-page collector
// (`collectBoxesInPage`, over a stub `document`), the batch pass that pairs each rtl record with the first locale's record of the same surface, state and width
// (`addMirrorFindings`, over report folders in a temp dir), and `responsive --widths` reaching `auditAll` with a repeat dropped and the order kept (over a fake
// `playwright` package). Exports: none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { afterEach, beforeEach, describe, mock } from 'node:test';
import { executeBatch, runPart } from '../commands/batch.mjs';
import { auditWidth, run as runResponsive } from '../commands/responsive.mjs';
import { auditInPage, collectImages } from '../lib/audit.mjs';
import { BIDI_HINT_CHECK } from '../lib/bidi.mjs';
import { focusProbe } from '../lib/focus-audit.mjs';
import { addMirrorFindings, collectBoxesInPage, mirrorFindings, writeBoxes } from '../lib/mirror.mjs';
import { writeReport } from '../lib/report.mjs';
import { parseStates } from '../lib/states.mjs';
import { RESPONSIVE } from '../lib/tolerances.mjs';
import { isolateEach } from './isolated-env.mjs';

const tempRoot = isolateEach('mirror');

const CHECK = 'rtl-mirror';
const LTR_WIDTH = 1000; // clientWidth of the first locale's page
const BOX_X = 10;
const BOX_W = 100;
const BOX_H = 20;
const MIRRORED_X = LTR_WIDTH - BOX_X - BOX_W; // 890
const BASE_LOCALE = 'en-GB';
const REPORT_HEAD = ['width', 'check', 'element', 'detail'];

const box = (x, w = BOX_W, h = BOX_H) => ({ x, y: 0, w, h });
const page = (clientWidth, boxes) => ({ clientWidth, boxes });
const ltrPage = page(LTR_WIDTH, { a: box(BOX_X) });

/** The pure decision: which boxes of an rtl render are not the mirror of the first locale's render. */
describe('mirrorFindings', () => {
  const find = (rtl, extra = {}) => mirrorFindings({ ltr: ltrPage, rtl, baseLocale: BASE_LOCALE, ...extra });
  const rtlAt = (x, extra = {}) => page(LTR_WIDTH, { a: { ...box(x), ...extra } });

  test('mirrorFindings: a box at the mirrored x gives no finding; the same box left where it was gives one', () => {
    assert.deepEqual(find(rtlAt(MIRRORED_X)), []);
    const findings = find(rtlAt(BOX_X));
    assert.equal(findings.length, 1);
    assert.equal(findings[0].check, CHECK);
  });

  test('mirrorFindings: the finding names the check, the test id, the x it has, the x it should have and the first locale', () => {
    const [finding] = find(rtlAt(BOX_X));
    assert.deepEqual(Object.keys(finding).sort(), ['check', 'detail', 'element']);
    assert.equal(finding.check, 'rtl-mirror');
    assert.equal(finding.element, '[data-testid="a"]');
    assert.match(finding.detail, new RegExp(`x ${BOX_X} should be ${MIRRORED_X}\\b`));
    assert.ok(finding.detail.includes(BASE_LOCALE), finding.detail);
  });

  test('mirrorFindings: the wanted x leaves the width of the box in: a box that kept its left edge but not its right edge is a finding', () => {
    // x = clientWidth - x_ltr (width term dropped) would be 990
    assert.equal(find(rtlAt(LTR_WIDTH - BOX_X)).length, 1);
    assert.equal(find(rtlAt(LTR_WIDTH - BOX_X - BOX_W)).length, 0);
  });

  test('mirrorFindings: one pixel off, either way, is within the tolerance; one and a half pixels is a finding', () => {
    assert.deepEqual(find(rtlAt(MIRRORED_X + 1)), []);
    assert.deepEqual(find(rtlAt(MIRRORED_X - 1)), []);
    assert.equal(find(rtlAt(MIRRORED_X + 1.5)).length, 1);
    assert.equal(find(rtlAt(MIRRORED_X - 1.5)).length, 1);
  });

  test('mirrorFindings: a custom tolerance replaces the one pixel, on both sides of its edge', () => {
    assert.equal(find(rtlAt(MIRRORED_X + 1), { tolerance: 0 }).length, 1);
    assert.deepEqual(find(rtlAt(MIRRORED_X), { tolerance: 0 }), []);
    assert.deepEqual(find(rtlAt(MIRRORED_X + 5), { tolerance: 5 }), []);
    assert.equal(find(rtlAt(MIRRORED_X + 6), { tolerance: 5 }).length, 1);
  });

  test('mirrorFindings: a box of another width is no mirror pair and is skipped, even when it did not move', () => {
    assert.deepEqual(find(rtlAt(BOX_X, { w: BOX_W + 30 })), []);
    assert.deepEqual(find(rtlAt(BOX_X, { w: BOX_W - 30 })), []);
  });

  test('mirrorFindings: a box of another height only is skipped too', () => {
    assert.deepEqual(find(rtlAt(BOX_X, { h: BOX_H + 30 })), []);
    assert.deepEqual(find(rtlAt(BOX_X, { h: BOX_H - 10 })), []);
  });

  test('mirrorFindings: a size that differs by exactly one pixel is still a pair and is compared', () => {
    assert.equal(find(rtlAt(BOX_X, { w: BOX_W + 1 })).length, 1);
    assert.equal(find(rtlAt(BOX_X, { h: BOX_H + 1 })).length, 1);
    assert.equal(find(rtlAt(BOX_X, { w: BOX_W - 1 })).length, 1);
    assert.equal(find(rtlAt(BOX_X, { h: BOX_H - 1 })).length, 1);
    assert.deepEqual(find(rtlAt(MIRRORED_X, { w: BOX_W + 1 })), []);
  });

  test('mirrorFindings: a custom tolerance decides the size skip too, for the height and for the width', () => {
    const TOLERANCE = 5;
    const custom = { tolerance: TOLERANCE };
    assert.equal(find(rtlAt(BOX_X, { h: BOX_H + TOLERANCE - 2 }), custom).length, 1);
    assert.equal(find(rtlAt(BOX_X, { w: BOX_W + TOLERANCE - 2 }), custom).length, 1);
    assert.deepEqual(find(rtlAt(BOX_X, { h: BOX_H + TOLERANCE + 1 }), custom), []);
    assert.deepEqual(find(rtlAt(BOX_X, { w: BOX_W + TOLERANCE + 1 }), custom), []);
  });

  test('mirrorFindings: the wanted x in the detail is rounded to 0.1 px (not 0.5, not left with float noise)', () => {
    // 1000 - 10.1 - 100.2 is 889.6999999999999 in floating point
    const ltr = page(LTR_WIDTH, { a: { x: 10.1, y: 0, w: 100.2, h: BOX_H } });
    const rtl = page(LTR_WIDTH, { a: { x: BOX_X, y: 0, w: 100.2, h: BOX_H } });
    const [finding] = mirrorFindings({ ltr, rtl, baseLocale: BASE_LOCALE });
    assert.equal(finding.detail, `x ${BOX_X} should be 889.7 (mirror of ${BASE_LOCALE} x 10.1, w 100.2)`);
  });

  test('mirrorFindings: the rtl page\'s own clientWidth is used (a scrollbar can make the two differ), not the first locale\'s', () => {
    const NARROWER = 985;
    const wanted = NARROWER - BOX_X - BOX_W; // 875
    assert.deepEqual(find(page(NARROWER, { a: box(wanted) })), []);
    const [finding] = find(page(NARROWER, { a: box(MIRRORED_X) })); // right for the first locale's clientWidth only
    assert.match(finding.detail, new RegExp(`should be ${wanted}\\b`));
  });

  test('mirrorFindings: the width of the first locale\'s box, not the rtl box\'s, is the one in the formula', () => {
    // w differs by 1 px (still a pair): x must be 1000 - 10 - 100 = 890, not 1000 - 10 - 101 = 889 (or 891 for a box 1 px narrower)
    assert.deepEqual(find(rtlAt(MIRRORED_X, { w: BOX_W + 1 })), []);
    assert.deepEqual(find(rtlAt(MIRRORED_X + 1, { w: BOX_W + 1 })), []); // 1 px from 890, 2 px from 889
    assert.deepEqual(find(rtlAt(MIRRORED_X - 1, { w: BOX_W - 1 })), []); // 1 px from 890, 2 px from 891
    assert.equal(find(rtlAt(MIRRORED_X - 3, { w: BOX_W + 1 })).length, 1);
    const [finding] = find(rtlAt(BOX_X, { w: BOX_W + 1 }));
    assert.equal(finding.detail, `x ${BOX_X} should be ${MIRRORED_X} (mirror of ${BASE_LOCALE} x ${BOX_X}, w ${BOX_W})`);
  });

  test('mirrorFindings: an element in one page only gives no finding, whichever page it is in', () => {
    assert.deepEqual(find(page(LTR_WIDTH, {})), []);
    assert.deepEqual(find(page(LTR_WIDTH, { a: box(MIRRORED_X), extra: box(5) })), []);
    assert.deepEqual(mirrorFindings({ ltr: page(LTR_WIDTH, { constructor: box(BOX_X) }), rtl: page(LTR_WIDTH, {}), baseLocale: BASE_LOCALE }), []);
  });

  test('mirrorFindings: every unmirrored element is named, each once', () => {
    const ids = ['a', 'b', 'c'];
    const ltr = page(LTR_WIDTH, Object.fromEntries(ids.map((id) => [id, box(BOX_X)])));
    const rtl = page(LTR_WIDTH, { a: box(BOX_X), b: box(MIRRORED_X), c: box(BOX_X) });
    assert.deepEqual(mirrorFindings({ ltr, rtl, baseLocale: BASE_LOCALE }).map((f) => f.element), ['[data-testid="a"]', '[data-testid="c"]']);
  });

  test('mirrorFindings: the detail shows the first locale\'s x as the mirror source, not the rtl x', () => {
    const LTR_X = 40;
    const RTL_X = 500; // neither the mirror of 40 nor equal to it
    const [finding] = mirrorFindings({ ltr: page(LTR_WIDTH, { a: box(LTR_X) }), rtl: page(LTR_WIDTH, { a: box(RTL_X) }), baseLocale: BASE_LOCALE });
    assert.equal(finding.detail, `x ${RTL_X} should be ${LTR_WIDTH - LTR_X - BOX_W} (mirror of ${BASE_LOCALE} x ${LTR_X}, w ${BOX_W})`);
  });

  test('mirrorFindings: a box that also moved vertically is still a pair: only its width and height decide that, and its x is compared', () => {
    const MOVED_DOWN = 500;
    assert.equal(find(rtlAt(BOX_X, { y: MOVED_DOWN })).length, 1);
    assert.deepEqual(find(rtlAt(MIRRORED_X, { y: MOVED_DOWN })), []);
  });

  test('mirrorFindings: at most RESPONSIVE.maxFindingsPerCheck findings, however many boxes are wrong', () => {
    const cap = RESPONSIVE.maxFindingsPerCheck;
    const many = (count) => page(LTR_WIDTH, Object.fromEntries(Array.from({ length: count }, (_, i) => [`e${i}`, box(BOX_X)])));
    assert.equal(mirrorFindings({ ltr: many(cap + 10), rtl: many(cap + 10), baseLocale: BASE_LOCALE }).length, cap);
    assert.equal(mirrorFindings({ ltr: many(cap + 1), rtl: many(cap + 1), baseLocale: BASE_LOCALE }).length, cap);
    assert.equal(mirrorFindings({ ltr: many(cap), rtl: many(cap), baseLocale: BASE_LOCALE }).length, cap);
    assert.equal(mirrorFindings({ ltr: many(cap - 1), rtl: many(cap - 1), baseLocale: BASE_LOCALE }).length, cap - 1);
  });
});

// ---- collectBoxesInPage over a stub document ----

const LOGO = '.logo';

/** A stub element: `closest` is the real one's meaning (itself or an ancestor matches), `matches` lists the selectors it matches. */
function element(id, rect, { matches = [], parent = null } = {}) {
  const self = {
    matches, parent,
    getAttribute: (name) => (name === 'data-testid' ? id : null),
    getBoundingClientRect: () => rect,
    closest(selector) {
      for (let node = self; node; node = node.parent) if (node.matches.includes(selector)) return node;
      return null;
    },
  };
  return self;
}
const rect = (x, y, width, height) => ({ x, y, width, height });

/** Install a stub `document` for one collectBoxesInPage call; `invalid` lists the selectors its querySelector rejects as real CSS parsing would. */
function withDocument({ elements, clientWidth = LTR_WIDTH, invalid = [] }, body) {
  const queries = [];
  globalThis.document = {
    documentElement: { clientWidth },
    querySelector(selector) {
      if (invalid.includes(selector)) throw new Error(`'${selector}' is not a valid selector`);
      return null;
    },
    querySelectorAll(selector) {
      queries.push(selector);
      return elements;
    },
  };
  try {
    return body(queries);
  } finally {
    delete globalThis.document;
  }
}

test('collectBoxesInPage: gives each [data-testid] element\'s box and the documentElement clientWidth', () => {
  const elements = [element('a', rect(10, 20, 100, 30)), element('b', rect(200, 40, 50, 60))];
  const result = withDocument({ elements, clientWidth: 985 }, (queries) => {
    const collected = collectBoxesInPage([]);
    assert.deepEqual(queries, ['[data-testid]']);
    return collected;
  });
  assert.deepEqual(result, { clientWidth: 985, boxes: { a: { x: 10, y: 20, w: 100, h: 30 }, b: { x: 200, y: 40, w: 50, h: 60 } } });
});

test('collectBoxesInPage: every number is rounded to 0.1 px', () => {
  const elements = [element('a', rect(12.34, 56.78, 100.04, 20.96)), element('b', rect(0.06, 0.04, 1.26, 1.24))];
  const { boxes } = withDocument({ elements }, () => collectBoxesInPage([]));
  assert.deepEqual(boxes.a, { x: 12.3, y: 56.8, w: 100, h: 21 });
  assert.deepEqual(boxes.b, { x: 0.1, y: 0, w: 1.3, h: 1.2 });
});

test('collectBoxesInPage: an element matching a neverMirrored selector is left out, the others stay', () => {
  const elements = [element('logo', rect(10, 10, 40, 40), { matches: [LOGO] }), element('title', rect(60, 10, 100, 20))];
  const { boxes } = withDocument({ elements }, () => collectBoxesInPage([LOGO]));
  assert.deepEqual(Object.keys(boxes), ['title']);
});

test('collectBoxesInPage: an element inside a neverMirrored ancestor is left out too, an element beside it is not', () => {
  const wrapper = element('wrapper-without-box-need', rect(0, 0, 300, 50), { matches: [LOGO] });
  const inner = element('inner', rect(10, 10, 40, 40), { parent: element('mid', rect(5, 5, 200, 40), { parent: wrapper }) });
  const sibling = element('sibling', rect(10, 80, 40, 40), { parent: element('other', rect(0, 60, 300, 100)) });
  const { boxes } = withDocument({ elements: [inner, sibling] }, () => collectBoxesInPage([LOGO]));
  assert.deepEqual(Object.keys(boxes), ['sibling']);
});

test('collectBoxesInPage: with no neverMirrored selectors the elements of a would-be logo are measured', () => {
  const elements = [element('logo', rect(10, 10, 40, 40), { matches: [LOGO] })];
  assert.deepEqual(Object.keys(withDocument({ elements }, () => collectBoxesInPage([])).boxes), ['logo']);
});

test('collectBoxesInPage: a box with no width or no height (not rendered) and a test id carried twice are left out', () => {
  const elements = [
    element('hidden-w', rect(0, 0, 0, 20)), element('hidden-h', rect(0, 0, 20, 0)),
    element('twice', rect(10, 10, 20, 20)), element('twice', rect(50, 10, 20, 20)), element('once', rect(5, 5, 20, 20)),
  ];
  assert.deepEqual(Object.keys(withDocument({ elements }, () => collectBoxesInPage([])).boxes), ['once']);
});

test('collectBoxesInPage: a selector that is not valid CSS is an error that names the states-file field and the selector', () => {
  assert.throws(
    () => withDocument({ elements: [], invalid: ['a['] }, () => collectBoxesInPage(['a['])),
    (error) => /defaults\.neverMirrored/.test(error.message) && error.message.includes('"a["'),
  );
});

test('collectBoxesInPage: the error for a selector that is not valid CSS keeps the page\'s own error as its cause', () => {
  assert.throws(
    () => withDocument({ elements: [], invalid: ['a['] }, () => collectBoxesInPage(['a['])),
    (error) => error.cause instanceof Error && error.cause.message === `'a[' is not a valid selector`,
  );
});

test('collectBoxesInPage: a test id like __proto__ is a plain own key of the result, not dropped or turned into a prototype', () => {
  const elements = [element('__proto__', rect(10, 20, 100, 30)), element('a', rect(200, 40, 50, 60))];
  const { boxes } = withDocument({ elements }, () => collectBoxesInPage([]));
  assert.deepEqual(Object.keys(boxes).sort(), ['__proto__', 'a']);
  assert.deepEqual(Object.getOwnPropertyDescriptor(boxes, '__proto__').value, { x: 10, y: 20, w: 100, h: 30 });
  assert.equal(Object.getPrototypeOf(boxes), Object.prototype);
});

test('writeBoxes: each width has its own boxes-w<width>.json, so one width never overwrites another', () => {
  const dir = path.join(tempRoot(), 'tmp', 'boxes');
  fs.mkdirSync(dir, { recursive: true });
  const narrow = page(LTR_WIDTH, { a: box(1) });
  const wide = page(LTR_WIDTH, { a: box(2) });
  writeBoxes(dir, 390, narrow);
  writeBoxes(dir, 800, wide);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['boxes-w390.json', 'boxes-w800.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'boxes-w390.json'), 'utf8')), narrow);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'boxes-w800.json'), 'utf8')), wide);
});

// ---- addMirrorFindings over report folders ----

/** One state's report folder as batch leaves it: report.md/json with the given findings, and a boxes file per width. */
function stateFolder(name, { boxesByWidth, findings = [], hints = [], pageErrors = [] }) {
  const dir = path.join(tempRoot(), 'tmp', name);
  fs.mkdirSync(dir, { recursive: true });
  const widths = Object.keys(boxesByWidth).map(Number);
  const row = (f) => [f.width, f.check, f.element, f.detail];
  const verdict = findings.every((f) => f.check === BIDI_HINT_CHECK) ? 'PASS' : 'FAIL';
  writeReport(dir, {
    title: 'ui-check responsive', verdict, summary: [`widths: ${widths.join(', ')}`, `findings: ${findings.length}`, `hints: ${hints.length}`], head: REPORT_HEAD,
    rows: findings.map(row), hints: { head: REPORT_HEAD, rows: hints.map(row) }, data: { findings, hints, ...(pageErrors.length > 0 ? { pageErrors } : {}) },
  });
  for (const [width, boxes] of Object.entries(boxesByWidth)) writeBoxes(dir, Number(width), boxes);
  return path.join(dir, 'report.md');
}

/** The batch record of one state at one width, as responsiveRecords builds it. */
function record(state, width, evidence, findings = []) {
  return { surface: state.surface, state: state.state, locale: state.locale, width, status: findings.every((f) => f.check === BIDI_HINT_CHECK) ? 'pass' : 'fail', evidence, findings, hints: 0, url: 'http://x/' };
}

/** A normalised state, as parseStates gives it (the fields the pass reads). */
const stateOf = (locale, { surface = 'login', name = 'rest', expectDir, ...extra } = {}) => ({ surface, state: name, locale, widths: [390], context: { locale, expectDir }, ...extra });
const readJson = (evidence) => JSON.parse(fs.readFileSync(path.join(path.dirname(evidence), 'report.json'), 'utf8'));
const mirrorOf = (findings) => findings.filter((f) => f.check === CHECK);
const WIDTH = 390;
const flipped = page(LTR_WIDTH, { a: box(MIRRORED_X) });
const unflipped = page(LTR_WIDTH, { a: box(BOX_X) });

/** en (ltr, first) then ar (rtl), one width each: the rtl page is the given boxes. */
function pair(rtlPage, { en = ltrPage, rtlExtra = {} } = {}) {
  const states = [stateOf('en'), stateOf('ar', { expectDir: 'rtl', ...rtlExtra })];
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: en } });
  const arReport = stateFolder('ar', { boxesByWidth: { [WIDTH]: rtlPage } });
  return { states, records: [record(states[0], WIDTH, enReport), record(states[1], WIDTH, arReport)] };
}

const LONG_AGO = new Date('2001-01-01T00:00:00Z');
const reportFilesOf = (evidence) => [evidence, path.join(path.dirname(evidence), 'report.json')];

test('addMirrorFindings: an rtl state whose boxes are the mirror of the first locale\'s keeps status pass, the same record and its files not written at all', () => {
  const { states, records } = pair(flipped);
  // an old mtime, so that any write (even of the same bytes) shows
  for (const file of reportFilesOf(records[1].evidence)) fs.utimesSync(file, LONG_AGO, LONG_AGO);
  const before = reportFilesOf(records[1].evidence).map((file) => [fs.readFileSync(file, 'utf8'), fs.statSync(file).mtimeMs]);
  const after = addMirrorFindings(records, states);
  assert.deepEqual(after.map((r) => [r.locale, r.status, r.findings.length]), [['en', 'pass', 0], ['ar', 'pass', 0]]);
  assert.equal(after[1], records[1]);
  assert.deepEqual(reportFilesOf(records[1].evidence).map((file) => [fs.readFileSync(file, 'utf8'), fs.statSync(file).mtimeMs]), before);
});

test('addMirrorFindings: an rtl state that kept the first locale\'s positions fails; the first locale\'s record is never checked against itself', () => {
  const { states, records } = pair(unflipped);
  const after = addMirrorFindings(records, states);
  assert.deepEqual(after.map((r) => [r.locale, r.status]), [['en', 'pass'], ['ar', 'fail']]);
  assert.deepEqual(after[0], records[0]);
  assert.equal(mirrorOf(after[1].findings).length, 1);
  assert.equal(after[1].findings[0].element, '[data-testid="a"]');
  assert.match(after[1].findings[0].detail, new RegExp(`mirror of ${BASE_LOCALE}|mirror of en`));
});

test('addMirrorFindings: the failing rtl state\'s report.json, report.md and summary carry the finding', () => {
  const { states, records } = pair(unflipped);
  const [, ar] = addMirrorFindings(records, states);
  const json = readJson(ar.evidence);
  assert.deepEqual(json.findings.map((f) => [f.width, f.check, f.element]), [[WIDTH, CHECK, '[data-testid="a"]']]);
  assert.equal(json.verdict, 'FAIL');
  assert.ok(json.summary.includes('findings: 1'), json.summary.join('|'));
  const md = fs.readFileSync(ar.evidence, 'utf8');
  assert.match(md, /^# ui-check responsive: FAIL/m);
  assert.match(md, /rtl-mirror/);
  assert.match(md, /- findings: 1/);
});

test('addMirrorFindings: the records it is given are not changed', () => {
  const { states, records } = pair(unflipped);
  const copy = structuredClone(records);
  addMirrorFindings(records, states);
  assert.deepEqual(records, copy);
});

test('addMirrorFindings: an rtl state is compared with the FIRST locale\'s render, not the last one before it', () => {
  const states = [stateOf('en'), stateOf('de'), stateOf('ar', { expectDir: 'rtl' })];
  const OTHER_X = 300; // de lays the box out elsewhere
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: ltrPage } });
  const deReport = stateFolder('de', { boxesByWidth: { [WIDTH]: page(LTR_WIDTH, { a: box(OTHER_X) }) } });
  const records = (arPage) => [record(states[0], WIDTH, enReport), record(states[1], WIDTH, deReport), record(states[2], WIDTH, stateFolder('ar', { boxesByWidth: { [WIDTH]: arPage } }))];

  assert.deepEqual(addMirrorFindings(records(flipped), states).map((r) => r.status), ['pass', 'pass', 'pass']);
  const against = addMirrorFindings(records(page(LTR_WIDTH, { a: box(LTR_WIDTH - OTHER_X - BOX_W) })), states); // the mirror of de, not of en
  assert.deepEqual(against.map((r) => r.status), ['pass', 'pass', 'fail']);
  assert.ok(against[2].findings[0].detail.includes('en'), against[2].findings[0].detail);
});

test('addMirrorFindings: a record with no boxes file (compare, error) is skipped and is never the reference', () => {
  const states = [stateOf('en'), stateOf('de'), stateOf('ar', { expectDir: 'rtl' })];
  // an error record: its evidence is a folder, not a report.md; boxes of another run lie in the folder around it and must not be read as its own
  const parent = path.join(tempRoot(), 'tmp', 'error-parent');
  fs.mkdirSync(parent, { recursive: true });
  writeBoxes(parent, WIDTH, page(LTR_WIDTH, { a: box(300) }));
  const noBoxes = record(states[0], WIDTH, path.join(parent, 'error-run'));
  const deReport = stateFolder('de', { boxesByWidth: { [WIDTH]: ltrPage } });
  const arReport = stateFolder('ar', { boxesByWidth: { [WIDTH]: unflipped } });
  const after = addMirrorFindings([noBoxes, record(states[1], WIDTH, deReport), record(states[2], WIDTH, arReport)], states);
  assert.deepEqual(after[0], noBoxes);
  assert.deepEqual(after.map((r) => r.status), ['pass', 'pass', 'fail']);
  assert.match(after[2].findings[0].detail, /\(mirror of de x 10, w 100\)$/);
});

test('addMirrorFindings: only an evidence file named report.md marks a report folder: any other evidence file beside a boxes file is skipped', () => {
  const states = [stateOf('en'), stateOf('ar', { expectDir: 'rtl' })];
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: ltrPage } });
  const arReport = stateFolder('ar', { boxesByWidth: { [WIDTH]: unflipped } });
  const records = [record(states[0], WIDTH, enReport), record(states[1], WIDTH, path.join(path.dirname(arReport), 'screenshot.png'))];
  assert.deepEqual(addMirrorFindings(records, states), records);
});

test('addMirrorFindings: an rtl record listed before its first locale\'s record does not throw and leaves that record as it was', () => {
  const states = [stateOf('ar', { expectDir: 'rtl' }), stateOf('en')];
  const arReport = stateFolder('ar', { boxesByWidth: { [WIDTH]: flipped } });
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: ltrPage } });
  const records = [record(states[0], WIDTH, arReport), record(states[1], WIDTH, enReport)];
  const after = addMirrorFindings(records, states);
  assert.equal(after.length, 2);
  assert.deepEqual(after[1], records[1]);
});

test('addMirrorFindings: only records of the same width are paired', () => {
  const NARROW = 390;
  const WIDE = 800;
  const WIDE_X = 400;
  const states = [stateOf('en', { widths: [NARROW, WIDE] }), stateOf('ar', { expectDir: 'rtl', widths: [NARROW, WIDE] })];
  const wideLtr = page(LTR_WIDTH, { a: box(WIDE_X) });
  const enReport = stateFolder('en', { boxesByWidth: { [NARROW]: ltrPage, [WIDE]: wideLtr } });
  const mirrorOfWide = page(LTR_WIDTH, { a: box(LTR_WIDTH - WIDE_X - BOX_W) });
  const arReport = stateFolder('ar', { boxesByWidth: { [NARROW]: flipped, [WIDE]: mirrorOfWide } });
  const records = [NARROW, WIDE].map((w) => record(states[0], w, enReport)).concat([NARROW, WIDE].map((w) => record(states[1], w, arReport)));
  assert.deepEqual(addMirrorFindings(records, states).map((r) => [r.locale, r.width, r.status]), [['en', NARROW, 'pass'], ['en', WIDE, 'pass'], ['ar', NARROW, 'pass'], ['ar', WIDE, 'pass']]);
});

test('addMirrorFindings: an rtl record at a width the first locale has no record for gets no finding and nothing throws', () => {
  const states = [stateOf('en', { widths: [390] }), stateOf('ar', { expectDir: 'rtl', widths: [800] })];
  const enReport = stateFolder('en', { boxesByWidth: { 390: ltrPage } });
  const arReport = stateFolder('ar', { boxesByWidth: { 800: unflipped } });
  const records = [record(states[0], 390, enReport), record(states[1], 800, arReport)];
  assert.deepEqual(addMirrorFindings(records, states), records);
});

test('addMirrorFindings: each width reads its own boxes file: only the width whose boxes are not mirrored fails', () => {
  const NARROW = 390;
  const WIDE = 800;
  const states = [stateOf('en', { widths: [NARROW, WIDE] }), stateOf('ar', { expectDir: 'rtl', widths: [NARROW, WIDE] })];
  const enReport = stateFolder('en', { boxesByWidth: { [NARROW]: ltrPage, [WIDE]: ltrPage } });
  const arReport = stateFolder('ar', { boxesByWidth: { [NARROW]: flipped, [WIDE]: unflipped } });
  const records = [NARROW, WIDE].map((w) => record(states[0], w, enReport)).concat([NARROW, WIDE].map((w) => record(states[1], w, arReport)));
  assert.deepEqual(addMirrorFindings(records, states).map((r) => [r.locale, r.width, r.status]), [['en', NARROW, 'pass'], ['en', WIDE, 'pass'], ['ar', NARROW, 'pass'], ['ar', WIDE, 'fail']]);
});

test('addMirrorFindings: two failing widths of one report both keep their finding in report.json and report.md', () => {
  const widths = [390, 800];
  const states = [stateOf('en', { widths }), stateOf('ar', { expectDir: 'rtl', widths })];
  const enReport = stateFolder('en', { boxesByWidth: { 390: ltrPage, 800: ltrPage } });
  const arReport = stateFolder('ar', { boxesByWidth: { 390: unflipped, 800: unflipped } });
  const records = widths.map((w) => record(states[0], w, enReport)).concat(widths.map((w) => record(states[1], w, arReport)));
  const after = addMirrorFindings(records, states);
  assert.deepEqual(after.slice(2).map((r) => [r.width, r.status, r.findings.length]), [[390, 'fail', 1], [800, 'fail', 1]]);
  assert.deepEqual(readJson(arReport).findings.map((f) => [f.width, f.check]), [[390, CHECK], [800, CHECK]]);
  assert.equal(fs.readFileSync(arReport, 'utf8').match(/rtl-mirror/g).length, 2);
});

test('addMirrorFindings: a state whose expectDir is ltr, or is not set, is never checked', () => {
  const states = [stateOf('en'), stateOf('de', { expectDir: 'ltr' }), stateOf('fr')];
  const records = states.map((state) => record(state, WIDTH, stateFolder(state.locale, { boxesByWidth: { [WIDTH]: unflipped } })));
  assert.deepEqual(addMirrorFindings(records, states), records);
});

test('addMirrorFindings: an rtl record whose report folder has no boxes file is skipped, not an error', () => {
  const states = [stateOf('en'), stateOf('ar', { expectDir: 'rtl' })];
  const records = [record(states[0], WIDTH, stateFolder('en', { boxesByWidth: { [WIDTH]: ltrPage } })), record(states[1], WIDTH, stateFolder('ar', { boxesByWidth: {} }))];
  assert.deepEqual(addMirrorFindings(records, states), records);
});

test('addMirrorFindings: records of another state of the same surface are not paired', () => {
  const states = [stateOf('en', { name: 'rest' }), stateOf('ar', { name: 'error', expectDir: 'rtl' })];
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: ltrPage } });
  const arReport = stateFolder('ar', { boxesByWidth: { [WIDTH]: unflipped } });
  const records = [record(states[0], WIDTH, enReport), record(states[1], WIDTH, arReport)];
  assert.deepEqual(addMirrorFindings(records, states), records);
});

test('addMirrorFindings: records of another surface with the same state name are not paired', () => {
  const states = [stateOf('en', { surface: 'login' }), stateOf('ar', { surface: 'signup', expectDir: 'rtl' })];
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: ltrPage } });
  const arReport = stateFolder('ar', { boxesByWidth: { [WIDTH]: unflipped } });
  const records = [record(states[0], WIDTH, enReport), record(states[1], WIDTH, arReport)];
  assert.deepEqual(addMirrorFindings(records, states), records);
});

test('addMirrorFindings: an rtl record is never the reference for another rtl record', () => {
  // two rtl locales, no ltr one: ar would be he's reference if rtl could be one, and their identical boxes are not a mirror of each other
  const states = [stateOf('ar', { expectDir: 'rtl' }), stateOf('he', { expectDir: 'rtl' })];
  const arReport = stateFolder('ar', { boxesByWidth: { [WIDTH]: unflipped } });
  const heReport = stateFolder('he', { boxesByWidth: { [WIDTH]: unflipped } });
  const records = [record(states[0], WIDTH, arReport), record(states[1], WIDTH, heReport)];
  assert.deepEqual(addMirrorFindings(records, states), records);
});

test('addMirrorFindings: with a first locale present, each of two rtl locales is checked against it and neither against the other', () => {
  const states = [stateOf('en'), stateOf('ar', { expectDir: 'rtl' }), stateOf('he', { expectDir: 'rtl' })];
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: ltrPage } });
  const arReport = stateFolder('ar', { boxesByWidth: { [WIDTH]: flipped } });
  const heReport = stateFolder('he', { boxesByWidth: { [WIDTH]: unflipped } });
  const after = addMirrorFindings([record(states[0], WIDTH, enReport), record(states[1], WIDTH, arReport), record(states[2], WIDTH, heReport)], states);
  assert.deepEqual(after.map((r) => r.status), ['pass', 'pass', 'fail']);
  assert.ok(after[2].findings[0].detail.includes('en'), after[2].findings[0].detail);
});

test('addMirrorFindings: a second pass over its own result adds nothing: the record, report.json and report.md carry the finding once', () => {
  const { states, records } = pair(unflipped);
  const once = addMirrorFindings(records, states);
  const mdOnce = fs.readFileSync(once[1].evidence, 'utf8');
  const twice = addMirrorFindings(once, states);
  assert.deepEqual(twice, once);
  assert.equal(twice[1].findings.length, 1);
  assert.equal(readJson(twice[1].evidence).findings.length, 1);
  assert.equal(fs.readFileSync(twice[1].evidence, 'utf8'), mdOnce);
  assert.equal(readJson(twice[1].evidence).summary.filter((line) => /^findings: /.test(line)).join(), 'findings: 1');
});

test('addMirrorFindings: a second pass replaces the earlier finding: once the boxes are mirrored the finding and the failure go', () => {
  const { states, records } = pair(unflipped);
  const once = addMirrorFindings(records, states);
  writeBoxes(path.dirname(once[1].evidence), WIDTH, flipped); // fixed and re-captured
  const twice = addMirrorFindings(once, states);
  assert.deepEqual(twice[1].findings, []);
  assert.equal(twice[1].status, 'pass');
  const json = readJson(twice[1].evidence);
  assert.deepEqual(json.findings, []);
  assert.equal(json.verdict, 'PASS');
  assert.doesNotMatch(fs.readFileSync(twice[1].evidence, 'utf8'), /rtl-mirror/);
});

test('addMirrorFindings: findings of other checks and the hints stay, in the record and the report, and a record that failed for them still fails when mirrored', () => {
  const overflow = { width: WIDTH, check: 'overflow', element: 'body', detail: 'scrolls sideways' };
  const hint = { width: WIDTH, check: 'target-size?', element: 'a', detail: 'small' };
  const states = [stateOf('en'), stateOf('ar', { expectDir: 'rtl' })];
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: ltrPage } });
  const arReport = stateFolder('ar', { boxesByWidth: { [WIDTH]: unflipped }, findings: [overflow], hints: [hint] });
  const own = ({ width, ...f }) => f;
  const records = [record(states[0], WIDTH, enReport), record(states[1], WIDTH, arReport, [own(overflow)])];
  const failing = addMirrorFindings(records, states);
  assert.deepEqual(failing[1].findings.map((f) => f.check), ['overflow', CHECK]);
  assert.deepEqual(readJson(arReport).findings.map((f) => f.check), ['overflow', CHECK]);
  assert.deepEqual(readJson(arReport).hints, [hint]);
  assert.match(fs.readFileSync(arReport, 'utf8'), /target-size\?/);

  writeBoxes(path.dirname(arReport), WIDTH, flipped);
  const fixed = addMirrorFindings(failing, states);
  assert.deepEqual(fixed[1].findings.map((f) => f.check), ['overflow']);
  assert.equal(fixed[1].status, 'fail');
  assert.deepEqual(readJson(arReport).findings.map((f) => f.check), ['overflow']);
  assert.deepEqual(readJson(arReport).hints, [hint]);
});

test('addMirrorFindings: a record that passes with only a hint stays pass when mirrored, and fails only when a finding is added', () => {
  const hint = { check: BIDI_HINT_CHECK, element: 'input', detail: 'hint' };
  const states = [stateOf('en'), stateOf('ar', { expectDir: 'rtl' })];
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: ltrPage } });
  const make = (arPage, name) => [record(states[0], WIDTH, enReport), record(states[1], WIDTH, stateFolder(name, { boxesByWidth: { [WIDTH]: arPage }, findings: [{ width: WIDTH, ...hint }] }), [hint])];
  const mirrored = addMirrorFindings(make(flipped, 'ar-ok'), states);
  assert.equal(mirrored[1].status, 'pass');
  assert.deepEqual(mirrored[1].findings, [hint]);
  const broken = addMirrorFindings(make(unflipped, 'ar-bad'), states);
  assert.equal(broken[1].status, 'fail');
  assert.deepEqual(broken[1].findings.map((f) => f.check), [BIDI_HINT_CHECK, CHECK]);
});

test('addMirrorFindings: a locale-check state (audit "locale") gets the check too', () => {
  const { states, records } = pair(unflipped, { rtlExtra: { audit: 'locale' } });
  assert.equal(states[1].audit, 'locale');
  assert.deepEqual(addMirrorFindings(records, states).map((r) => r.status), ['pass', 'fail']);
});

test('addMirrorFindings: a diagnostic state is never checked and is never the reference', () => {
  const states = [stateOf('en', { diagnostic: true }), stateOf('de'), stateOf('ar', { expectDir: 'rtl', diagnostic: true })];
  const diagnostic = (state, report) => ({ ...record(state, WIDTH, report), diagnostic: true, proves: 'x' });
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: page(LTR_WIDTH, { a: box(300) }) } });
  const deReport = stateFolder('de', { boxesByWidth: { [WIDTH]: ltrPage } });
  const arReport = stateFolder('ar', { boxesByWidth: { [WIDTH]: unflipped } });
  const arDiagnostic = diagnostic(states[2], arReport);
  const after = addMirrorFindings([diagnostic(states[0], enReport), record(states[1], WIDTH, deReport), arDiagnostic], states);
  assert.deepEqual(after[2], arDiagnostic);
  // the same rtl boxes as a normal state are compared with de (the diagnostic en before it is no reference)
  const normal = [stateOf('en'), stateOf('de'), stateOf('ar', { expectDir: 'rtl' })];
  const arNormal = stateFolder('ar-normal', { boxesByWidth: { [WIDTH]: flipped } });
  assert.deepEqual(addMirrorFindings([diagnostic(normal[0], enReport), record(normal[1], WIDTH, deReport), record(normal[2], WIDTH, arNormal)], normal).map((r) => r.status), ['pass', 'pass', 'pass']);
});

test('addMirrorFindings: a non-rtl state of another surface with the same state name and locale as an rtl state is not checked', () => {
  const states = [
    stateOf('en', { surface: 'signup' }), stateOf('ar', { surface: 'signup' }), // the ar page of this surface is not rtl
    stateOf('en', { surface: 'login' }), stateOf('ar', { surface: 'login', expectDir: 'rtl' }),
  ];
  const folder = (state, boxes) => record(state, WIDTH, stateFolder(`${state.surface}-${state.locale}`, { boxesByWidth: { [WIDTH]: boxes } }));
  const records = [folder(states[0], ltrPage), folder(states[1], unflipped), folder(states[2], ltrPage), folder(states[3], flipped)];
  assert.deepEqual(addMirrorFindings(records, states), records);
});

test('addMirrorFindings: the check is made with the tolerance of mirrorFindings: 1 px off is no finding, one and a half pixels is', () => {
  const rtlAtOffset = (offset) => pair(page(LTR_WIDTH, { a: box(MIRRORED_X + offset) }));
  const within = rtlAtOffset(1);
  assert.deepEqual(addMirrorFindings(within.records, within.states).map((r) => r.status), ['pass', 'pass']);
  const beyond = rtlAtOffset(1.5);
  assert.deepEqual(addMirrorFindings(beyond.records, beyond.states).map((r) => r.status), ['pass', 'fail']);
});

test('addMirrorFindings: a first locale record with no locale is named "no locale" in the detail', () => {
  const states = [stateOf(undefined), stateOf('ar', { expectDir: 'rtl' })];
  const records = [record(states[0], WIDTH, stateFolder('first', { boxesByWidth: { [WIDTH]: ltrPage } })), record(states[1], WIDTH, stateFolder('ar', { boxesByWidth: { [WIDTH]: unflipped } }))];
  const [, ar] = addMirrorFindings(records, states);
  assert.equal(ar.findings[0].detail, `x ${BOX_X} should be ${MIRRORED_X} (mirror of no locale x ${BOX_X}, w ${BOX_W})`);
});

test('addMirrorFindings: when the mirror finding goes and only a hint is left, the record is pass, report.json says PASS and the summary and report.md count the hint', () => {
  const hint = { check: BIDI_HINT_CHECK, element: 'input', detail: 'hint' };
  const states = [stateOf('en'), stateOf('ar', { expectDir: 'rtl' })];
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: ltrPage } });
  const arReport = stateFolder('ar', { boxesByWidth: { [WIDTH]: unflipped }, findings: [{ width: WIDTH, ...hint }] });
  const summaryOf = () => readJson(arReport).summary.filter((line) => /^findings: /.test(line));
  const failing = addMirrorFindings([record(states[0], WIDTH, enReport), record(states[1], WIDTH, arReport, [hint])], states);
  assert.equal(failing[1].status, 'fail');
  assert.equal(readJson(arReport).verdict, 'FAIL');
  assert.deepEqual(summaryOf(), ['findings: 2 (1 hints, not failures)']);

  writeBoxes(path.dirname(arReport), WIDTH, flipped);
  const fixed = addMirrorFindings(failing, states);
  assert.equal(fixed[1].status, 'pass');
  assert.deepEqual(fixed[1].findings, [hint]);
  assert.equal(readJson(arReport).verdict, 'PASS');
  assert.deepEqual(summaryOf(), ['findings: 1 (1 hints, not failures)']);
  const md = fs.readFileSync(arReport, 'utf8').split('\n');
  assert.equal(md[0], '# ui-check responsive: PASS');
  assert.ok(md.includes('- findings: 1 (1 hints, not failures)'), md.join('\n'));
});

test('addMirrorFindings: the page errors of report.json stay as they were, and a report without any gets none', () => {
  const pageErrors = [{ width: WIDTH, message: 'Uncaught TypeError: x is not a function' }];
  const states = [stateOf('en'), stateOf('ar', { expectDir: 'rtl' })];
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: ltrPage } });
  const withErrors = stateFolder('ar', { boxesByWidth: { [WIDTH]: unflipped }, pageErrors });
  const without = stateFolder('ar-clean', { boxesByWidth: { [WIDTH]: unflipped } });
  addMirrorFindings([record(states[0], WIDTH, enReport), record(states[1], WIDTH, withErrors)], states);
  addMirrorFindings([record(states[0], WIDTH, enReport), record(states[1], WIDTH, without)], states);
  assert.deepEqual(readJson(withErrors).pageErrors, pageErrors);
  assert.equal(Object.hasOwn(readJson(without), 'pageErrors'), false);
});

test('addMirrorFindings: report.md after the rewrite has the table head, the finding rows in column order and the hints table with its head', () => {
  const overflow = { width: WIDTH, check: 'overflow', element: 'body', detail: 'scrolls sideways' };
  const hint = { width: WIDTH, check: 'target-size?', element: 'a', detail: 'small' };
  const states = [stateOf('en'), stateOf('ar', { expectDir: 'rtl' })];
  const enReport = stateFolder('en', { boxesByWidth: { [WIDTH]: ltrPage } });
  const arReport = stateFolder('ar', { boxesByWidth: { [WIDTH]: unflipped }, findings: [overflow], hints: [hint] });
  addMirrorFindings([record(states[0], WIDTH, enReport), record(states[1], WIDTH, arReport, [{ check: 'overflow', element: 'body', detail: 'scrolls sideways' }])], states);
  const lines = fs.readFileSync(arReport, 'utf8').split('\n');
  const headRow = `| ${REPORT_HEAD.join(' | ')} |`;
  const separatorRow = `| ${REPORT_HEAD.map(() => '---').join(' | ')} |`;
  // one head and separator for the findings table and one for the hints table
  assert.equal(lines.filter((line) => line === headRow).length, 2, lines.join('\n'));
  assert.equal(lines.filter((line) => line === separatorRow).length, 2, lines.join('\n'));
  assert.ok(lines.includes('| 390 | overflow | body | scrolls sideways |'), lines.join('\n'));
  assert.ok(lines.includes(`| 390 | ${CHECK} | [data-testid="a"] | x ${BOX_X} should be ${MIRRORED_X} (mirror of en x ${BOX_X}, w ${BOX_W}) |`), lines.join('\n'));
  assert.ok(lines.includes('| 390 | target-size? | a | small |'), lines.join('\n'));
});

// ---- a stub browser and a fake `playwright` package ----

const DIRECTION = { ar: 'rtl', he: 'rtl' };
const STUB_SLOT = '__mirrorTestChromium';

/**
 * A stub browser as strict as the pages `auditWidth` needs (only the calls it makes exist). Each page answers the in-page functions the audit
 * evaluates; `collectBoxesInPage` calls are noted in `calls` (locale, width, the selector list it was given) and answered by `boxesFor(locale, width)`;
 * the document direction (`--expect-dir`) is the one of the context's locale. `opened` collects the viewport widths in the order the contexts open.
 */
function stubBrowser({ boxesFor = () => page(LTR_WIDTH, {}), calls = [], opened = [] } = {}) {
  const newContext = async (options) => {
    const { width } = options.viewport;
    opened.push(width);
    const stubPage = {
      goto: async () => null, waitForLoadState: async () => {}, waitForTimeout: async () => {}, addStyleTag: async () => {}, waitForFunction: async () => {}, emulateMedia: async () => {},
      keyboard: { press: async () => {} }, screenshot: async () => {},
      evaluate: async (fn, arg) => {
        if (fn === auditInPage) return { findings: [], fields: [], texts: [], attributeTexts: [], blocks: [], inlineTargets: [] };
        if (fn === collectImages) return { images: [] };
        if (fn === focusProbe) return arg.mode === 'read' ? 'end' : undefined;
        if (fn === collectBoxesInPage) {
          calls.push({ locale: options.locale, width, arg });
          return boxesFor(options.locale, width);
        }
        return String(fn).includes('direction') ? (DIRECTION[options.locale] ?? 'ltr') : undefined; // documentDirection; the other evaluations return nothing
      },
      context: () => context, on: () => {},
    };
    const context = { newPage: async () => stubPage, close: async () => {}, on: () => {}, addInitScript: async () => {} }; // `on`: the inputs collector listens to every context
    return context;
  };
  return { newContext, contexts: () => [], close: async () => {}, version: () => 'stub' };
}

/** A fake `playwright` package in a temp project whose `chromium.launch` gives `browser`, so `run` and `executeBatch` take the path they take with a real one. @returns {string} the --project folder */
function fakePlaywright(browser) {
  const project = path.join(tempRoot(), 'tmp', 'project');
  const pkg = path.join(project, 'node_modules', 'playwright');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'playwright', version: '0.0.0', main: 'index.js' }));
  fs.writeFileSync(path.join(pkg, 'index.js'), `module.exports = { chromium: globalThis.${STUB_SLOT} };\n`);
  globalThis[STUB_SLOT] = { launch: async () => browser };
  return project;
}

beforeEach(() => { delete globalThis[STUB_SLOT]; });
afterEach(() => { delete globalThis[STUB_SLOT]; });

// ---- `responsive --widths` ----

/** Run `responsive --widths <text>` over the stub; the widths the browser opened, in order, and the `widths:` line of report.json. */
async function responsiveWidths(widthsText) {
  const opened = [];
  const project = fakePlaywright(stubBrowser({ opened }));
  const out = path.join(tempRoot(), 'tmp', 'out');
  mock.method(console, 'log', () => {});
  const code = await runResponsive(['--url', 'http://localhost:1/', '--widths', widthsText, '--out', out, '--project', project, '--no-autofocus']);
  const summary = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')).summary.find((line) => line.startsWith('widths: '));
  return { code, opened, summary };
}

test('responsive --widths: a width given twice is audited once', async () => {
  const result = await responsiveWidths('390,390');
  assert.equal(result.code, 0);
  assert.deepEqual(result.opened, [390]);
  assert.equal(result.summary, 'widths: 390');
});

test('responsive --widths: the order given is kept, not sorted', async () => {
  const result = await responsiveWidths('800,390');
  assert.deepEqual(result.opened, [800, 390]);
  assert.equal(result.summary, 'widths: 800, 390');
});

test('responsive --widths: a repeat that is not next to its first is dropped and the first place wins', async () => {
  const result = await responsiveWidths('390,320,390');
  assert.deepEqual(result.opened, [390, 320]);
  assert.equal(result.summary, 'widths: 390, 320');
});

// ---- where the boxes are collected and saved: auditWidth, the states file, batch ----

const NEVER_MIRRORED = ['.logo', '[data-testid=check]'];
const boxesFileOf = (dir, width) => path.join(dir, `boxes-w${width}.json`);

/** auditWidth on the stub for one width into a fresh folder. @returns {{calls: object[], outDir: string}} */
async function auditOnce(target, boxesFor) {
  const calls = [];
  const outDir = path.join(tempRoot(), 'tmp', 'audit');
  fs.mkdirSync(outDir, { recursive: true });
  await auditWidth(stubBrowser({ calls, boxesFor }), { url: 'http://localhost:1/', height: 900, audit: 'locale', autofocus: false, ...target }, WIDTH, outDir);
  return { calls, outDir };
}

test('auditWidth with saveTexts: the target\'s neverMirrored list reaches collectBoxesInPage, and the boxes are saved in boxes-w<width>.json', async () => {
  const collected = page(985, { a: box(BOX_X) });
  const { calls, outDir } = await auditOnce({ saveTexts: true, neverMirrored: NEVER_MIRRORED }, () => collected);
  assert.deepEqual(calls.map((c) => c.arg), [NEVER_MIRRORED]);
  assert.deepEqual(JSON.parse(fs.readFileSync(boxesFileOf(outDir, WIDTH), 'utf8')), collected);
});

test('auditWidth with saveTexts and no neverMirrored on the target: collectBoxesInPage gets an empty list', async () => {
  const { calls } = await auditOnce({ saveTexts: true }, () => ltrPage);
  assert.deepEqual(calls.map((c) => c.arg), [[]]);
});

test('auditWidth without saveTexts: the boxes are neither collected nor saved', async () => {
  const { calls, outDir } = await auditOnce({ neverMirrored: NEVER_MIRRORED }, () => ltrPage);
  assert.deepEqual(calls, []);
  assert.equal(fs.existsSync(boxesFileOf(outDir, WIDTH)), false);
});

const stateFileBase = { surface: 's', state: 'rest', url: 'http://localhost:1/', widths: [WIDTH] };

test('states file: defaults.neverMirrored reaches each normalised state; without it the state has none', () => {
  const states = parseStates({ defaults: { neverMirrored: NEVER_MIRRORED }, states: [stateFileBase, { ...stateFileBase, state: 'other' }] }, '/tmp/states');
  assert.deepEqual(states.map((s) => s.neverMirrored), [NEVER_MIRRORED, NEVER_MIRRORED]);
  assert.equal(parseStates({ states: [stateFileBase] }, '/tmp/states')[0].neverMirrored, undefined);
});

test('states file: defaults.neverMirrored must be an array of non-empty strings, and each selector is trimmed', () => {
  for (const bad of ['.logo', [''], ['  '], [1], { selector: '.logo' }]) {
    assert.throws(
      () => parseStates({ defaults: { neverMirrored: bad }, states: [stateFileBase] }, '/tmp/states'),
      (error) => error.message.startsWith('defaults.neverMirrored: must be an array of non-empty strings'),
      JSON.stringify(bad),
    );
  }
  const [state] = parseStates({ defaults: { neverMirrored: ['  .logo '] }, states: [stateFileBase] }, '/tmp/states');
  assert.deepEqual(state.neverMirrored, ['.logo']);
});

test('batch part: the state\'s neverMirrored list is given to collectBoxesInPage; a state without one gives an empty list', async () => {
  const outRoot = path.join(tempRoot(), 'tmp', 'batch-out');
  const partCalls = async (defaults) => {
    const calls = [];
    const [state] = parseStates({ defaults, states: [{ ...stateFileBase, audit: 'locale' }] }, '/tmp/states');
    const records = await runPart(stubBrowser({ calls }), state, outRoot, 'responsive');
    assert.deepEqual(records.map((r) => r.status), ['pass']);
    return calls.map((c) => c.arg);
  };
  assert.deepEqual(await partCalls({ neverMirrored: NEVER_MIRRORED }), [NEVER_MIRRORED]);
  assert.deepEqual(await partCalls({}), [[]]);
});

/** `executeBatch` over an en and an ar (expectDir rtl) state of one surface on the stub; `boxesFor(locale)` is the page's boxes. */
async function batchOfTwoLocales(boxesFor) {
  const states = [
    { surface: 'login', state: 'rest', locale: 'en', url: '/' },
    { surface: 'login', state: 'rest', locale: 'ar', url: '/', expectDir: 'rtl' },
  ];
  const statesFile = path.join(tempRoot(), 'tmp', 'states.json');
  fs.writeFileSync(statesFile, JSON.stringify({ defaults: { baseUrl: 'http://localhost:1', widths: [WIDTH], neverMirrored: NEVER_MIRRORED }, states }));
  const project = fakePlaywright(stubBrowser({ boxesFor }));
  mock.method(console, 'error', () => {});
  mock.method(console, 'log', () => {});
  return executeBatch({ states: statesFile, project, out: path.join(tempRoot(), 'tmp', 'batch') });
}

test('batch: an rtl state whose page kept the first locale\'s positions ends as a failing record with an rtl-mirror finding and a failing exit code', async () => {
  const result = await batchOfTwoLocales(() => ltrPage);
  assert.equal(result.code, 1);
  assert.deepEqual(result.records.map((r) => [r.locale, r.status]), [['en', 'pass'], ['ar', 'fail']]);
  assert.deepEqual(result.records[1].findings.map((f) => [f.check, f.element]), [[CHECK, '[data-testid="a"]']]);
  const saved = JSON.parse(fs.readFileSync(path.join(result.outDir, 'results.json'), 'utf8'));
  assert.deepEqual(saved.map((r) => r.status), ['pass', 'fail']);
});

test('batch: an rtl state whose page is the mirror of the first locale\'s passes and the exit code is 0', async () => {
  const result = await batchOfTwoLocales((locale) => (locale === 'ar' ? flipped : ltrPage));
  assert.equal(result.code, 0);
  assert.deepEqual(result.records.map((r) => [r.locale, r.status, r.findings.length]), [['en', 'pass', 0], ['ar', 'pass', 0]]);
});
