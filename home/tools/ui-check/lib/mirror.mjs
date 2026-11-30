// Purpose: the `rtl-mirror` finding of `batch`: an rtl render must be the mirror of the first locale's render. Each responsive run of a batch saves the boxes
// of its `[data-testid]` elements beside its report (`boxes-w<width>.json`); after all states ran, each rtl state's widths are checked as the mirror of the
// first locale's render of the same surface, state and width, and the findings are added to its report.json, report.md and record.
// Exports: collectBoxesInPage, writeBoxes, mirrorFindings, addMirrorFindings. Invariants: idempotent (a second pass, e.g. after `--resume` or `--reuse`, replaces
// the earlier `rtl-mirror` findings instead of adding to them); a record without a boxes file (compare record, error record) is skipped; diagnostic records are
// left out; records are not mutated; the reference is never itself an rtl state.
import fs from 'node:fs';
import path from 'node:path';
import { stateKey } from './batch-schedule.mjs';
import { isHint } from './bidi.mjs';
import { writeReport } from './report.mjs';
import { RESPONSIVE } from './tolerances.mjs';

const CHECK = 'rtl-mirror';
const boxesFileName = (width) => `boxes-w${width}.json`;
const round = (value) => Math.round(value * 10) / 10; // 0.1 px

/**
 * Measure the boxes of the `[data-testid]` elements of a page. Runs in the page (`page.evaluate(collectBoxesInPage, neverMirrored)`), so it uses nothing outside its own body.
 * An element that is not rendered (width or height 0) or sits in a `neverMirrored` selector is left out, and so is a test id carried by more than one rendered
 * element (which one pairs with which is unknown).
 * @param {string[]} neverMirrored CSS selectors of elements that keep their side in rtl (a logo): they and their descendants are not measured
 * @returns {{clientWidth: number, boxes: Object<string, {x: number, y: number, w: number, h: number}>}} test id -> box, rounded to 0.1 px
 * @throws {Error} when a selector is not valid CSS
 */
export function collectBoxesInPage(neverMirrored) {
  for (const selector of neverMirrored) {
    try {
      document.querySelector(selector);
    } catch (cause) {
      // the page's own message would not name the states-file field
      throw new Error(`defaults.neverMirrored: ${JSON.stringify(selector)} is not a valid CSS selector`, { cause });
    }
  }
  const round = (value) => Math.round(value * 10) / 10;
  const boxes = new Map();
  const repeated = new Set();
  for (const element of document.querySelectorAll('[data-testid]')) {
    if (neverMirrored.some((selector) => element.closest(selector))) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue; // not rendered: a hidden element would read as x 0 and fail falsely
    const id = element.getAttribute('data-testid');
    if (boxes.has(id)) repeated.add(id);
    boxes.set(id, { x: round(rect.x), y: round(rect.y), w: round(rect.width), h: round(rect.height) });
  }
  // fromEntries, so an id like `__proto__` stays a plain own key
  return { clientWidth: document.documentElement.clientWidth, boxes: Object.fromEntries([...boxes].filter(([id]) => !repeated.has(id))) };
}

/** Save the boxes of a page next to its report. @param {string} outDir report folder @param {number} width viewport width @param {{clientWidth: number, boxes: object}} boxes collectBoxesInPage result */
export function writeBoxes(outDir, width, boxes) {
  fs.writeFileSync(path.join(outDir, boxesFileName(width)), JSON.stringify(boxes));
}

/**
 * Findings for the boxes of an rtl render that are not the mirror of the first locale's render.
 * @param {{ltr: object, rtl: object, baseLocale: string, tolerance?: number}} job ltr and rtl are collectBoxesInPage results; baseLocale names the first locale in the detail; tolerance in px
 * @returns {{check: string, element: string, detail: string}[]} at most RESPONSIVE.maxFindingsPerCheck; a box of another size (e.g. translated text) is no mirror pair and is skipped
 */
export function mirrorFindings({ ltr, rtl, baseLocale, tolerance = 1 }) {
  const findings = [];
  for (const [id, box] of Object.entries(ltr.boxes)) {
    if (findings.length >= RESPONSIVE.maxFindingsPerCheck) break;
    if (!Object.hasOwn(rtl.boxes, id)) continue;
    const got = rtl.boxes[id];
    if (Math.abs(got.w - box.w) > tolerance || Math.abs(got.h - box.h) > tolerance) continue;
    const want = rtl.clientWidth - box.x - box.w; // the rtl file's own clientWidth: a scrollbar can make the two differ
    if (Math.abs(got.x - want) <= tolerance) continue;
    findings.push({ check: CHECK, element: `[data-testid=${JSON.stringify(id)}]`, detail: `x ${got.x} should be ${round(want)} (mirror of ${baseLocale} x ${box.x}, w ${box.w})` });
  }
  return findings;
}

const reportDir = (record) => (path.basename(record.evidence ?? '') === 'report.md' ? path.dirname(record.evidence) : null);

function readBoxes(record) {
  const dir = reportDir(record);
  const file = dir && path.join(dir, boxesFileName(record.width));
  return file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

// same form as auditAll's summary line (commands/responsive.mjs)
const findingsLine = (findings) => `findings: ${findings.length}${findings.some(isHint) ? ` (${findings.filter(isHint).length} hints, not failures)` : ''}`;

/** Replace the `rtl-mirror` findings of one width in report.json and redraw report.md; page errors and hints stay as they were. */
function rewriteReport(dir, width, added) {
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
  const findings = [...report.findings.filter((f) => !(f.check === CHECK && f.width === width)), ...added.map((f) => ({ width, ...f }))];
  const summary = report.summary.map((line) => (/^findings: /.test(line) ? findingsLine(findings) : line));
  const rowOf = (f) => [f.width, f.check, f.element, f.detail];
  writeReport(dir, {
    title: report.title, verdict: findings.every(isHint) ? 'PASS' : 'FAIL', summary, head: report.head, rows: findings.map(rowOf),
    hints: { head: report.head, rows: report.hints.map(rowOf) },
    data: { findings, hints: report.hints, ...(report.pageErrors ? { pageErrors: report.pageErrors } : {}) },
  });
}

/** The record with its `rtl-mirror` findings replaced by `added` (status recomputed as batch-records does); the same record when nothing changes. */
function withMirrorFindings(record, added) {
  const kept = record.findings.filter((f) => f.check !== CHECK);
  if (added.length === 0 && kept.length === record.findings.length) return record;
  const findings = [...kept, ...added];
  rewriteReport(reportDir(record), record.width, added);
  return { ...record, findings, status: findings.every(isHint) ? 'pass' : 'fail' };
}

/**
 * Add `rtl-mirror` findings to the records of every rtl state, checked against the first locale of the same surface, state and width. Runs after addSameAsDefaultHints in batch.
 * @param {object[]} records batch records in states-file order
 * @param {object[]} states normalised states (`context.expectDir` says which are rtl; a diagnostic state is never compared)
 * @returns {object[]} the records, with `findings` and `status` updated for the rtl ones whose findings changed
 */
export function addMirrorFindings(records, states) {
  const rtlKeys = new Set(states.filter((s) => !s.diagnostic && s.context.expectDir === 'rtl').map(stateKey));
  const reference = new Map(); // surface, state, width -> {record, boxes} of the first record of the group that has a boxes file
  return records.map((record) => {
    const boxes = record.diagnostic ? null : readBoxes(record); // a diagnostic state changes the page on purpose: never a reference, never checked
    if (boxes === null) return record;
    const group = JSON.stringify([record.surface, record.state, record.width]);
    if (!reference.has(group)) reference.set(group, { record, boxes });
    if (!rtlKeys.has(stateKey(record))) return record;
    const first = reference.get(group);
    const hasLtrBase = first.record !== record && !rtlKeys.has(stateKey(first.record));
    const added = hasLtrBase ? mirrorFindings({ ltr: first.boxes, rtl: boxes, baseLocale: first.record.locale ?? 'no locale' }) : [];
    return withMirrorFindings(record, added);
  });
}
