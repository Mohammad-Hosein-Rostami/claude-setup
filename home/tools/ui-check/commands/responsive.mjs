// Purpose: `responsive` - layout invariants at several widths; screenshots go to disk, never to the caller.
// Exports: options, focusChecks, wantsFocusWalk, auditWidth, watchPageErrors, auditAll, run. Invariants: exit 0 pass / 1 fail; one fresh page per width;
// with batch's limiter the widths of one state load side by side (results stay in widths order);
// `--widths` audits a repeated width once;
// a `low-res-image` finding (an image with too few pixels for a 2x screen, lib/rendered-checks.mjs) fails the run like `clipped-text`;
// every width's uncaught page errors (Playwright `pageerror`) are kept with its capture `w<width>.png` and never change the verdict.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse, need, toNumber } from '../lib/args.mjs';
import { auditInPage, collectImages } from '../lib/audit.mjs';
import { settleAll } from '../lib/batch-schedule.mjs';
import { bidiFieldFindings, bidiPlaceholderFindings, isHint } from '../lib/bidi.mjs';
import { loadChromium, launch, openPage } from '../lib/browser.mjs';
import { walkFocus } from '../lib/focus-audit.mjs';
import { FOCUS_INDICATOR_FAILS, MAX_FOCUS_STOPS, focusIndicatorFindings, focusRingWidthHints, lowResImageFindings, rawI18nKeyFindings, rtlPhysicalAlignFindings, targetSizeHints } from '../lib/rendered-checks.mjs';
import { CONTEXT_OPTIONS, readContextFlags, validateWidths } from '../lib/context.mjs';
import { collectBoxesInPage, writeBoxes } from '../lib/mirror.mjs';
import { loadSteps } from '../lib/steps.mjs';
import { writeReport } from '../lib/report.mjs';
import { timed } from '../lib/timing.mjs';
import { writeComparableTexts } from '../lib/same-as-default.mjs';
import { RESPONSIVE } from '../lib/tolerances.mjs';
import { ltrRunInRtlHints, parseAllowList, untranslatedHints } from '../lib/translation-hints.mjs';

export const options = {
  url: { type: 'string' },
  widths: { type: 'string', default: RESPONSIVE.widths.join(',') },
  height: { type: 'string', default: String(RESPONSIVE.height) },
  steps: { type: 'string' },
  'bypass-csp': { type: 'boolean', default: false },
  'no-autofocus': { type: 'boolean', default: false },
  ...CONTEXT_OPTIONS,
  'same-in-all-locales': { type: 'string' }, // comma separated terms that are the same in every language (brand names): `untranslated?` ignores them
  out: { type: 'string' },
  project: { type: 'string' }, // default: current directory, then UI_CHECK_PROJECT, then the tool's own node_modules (lib/playwright.mjs)
};

function parseWidths(text) {
  const widths = text.split(',').map((w) => Number(w.trim()));
  return validateWidths([...new Set(widths)], '--widths'); // a width given twice (`--widths <defaults>,<frame widths>`) is audited once
}

/**
 * P3e and M3: the focus walk, then again with forced colours. Reaching the cap is a failing `focus-cap` finding (never a silent stop) unless the
 * state raised it with `maxFocusStops` {count, why}; `focus-indicator` fails only once promoted (FOCUS_INDICATOR_FAILS), and the forced-colours
 * walk is always a hint (a box-shadow ring disappears under forced colours). The measured ring width is one more hint (`focus-ring-width`), never a failure.
 * @returns {Promise<{findings: object[], hints: object[]}>}
 */
export async function focusChecks(page, maxFocusStops, max) {
  const walk = await walkFocus(page, maxFocusStops?.count ?? MAX_FOCUS_STOPS);
  const indicator = focusIndicatorFindings({ focusables: walk.facts }, max);
  const ringWidth = focusRingWidthHints({ focusables: walk.facts });
  const cap = walk.capped ? [{ check: 'focus-cap', element: 'page', detail: `the focus walk reached its cap of ${walk.max} stops before focus left the page; the rest is unchecked: raise it with maxFocusStops {count, why} in the state` }] : [];
  await page.evaluate(() => document.activeElement?.blur());
  await page.emulateMedia({ forcedColors: 'active' });
  const forced = focusIndicatorFindings({ focusables: (await walkFocus(page, walk.max)).facts }, max).map((f) => ({ ...f, check: 'focus-indicator (forced colours)' }));
  return FOCUS_INDICATOR_FAILS ? { findings: [...cap, ...indicator], hints: [...ringWidth, ...forced] } : { findings: cap, hints: [...indicator, ...ringWidth, ...forced] };
}

/**
 * Whether a width runs the focus walks. A locale-check state (`audit: "locale"`, batch) skips them: the walks depend on the DOM and
 * styles, which a translation does not change, so the base locale's walks already cover them.
 * @param {{audit?: string}} target auditWidth's target
 * @returns {boolean}
 */
export function wantsFocusWalk(target) {
  return target.audit !== 'locale';
}

const MAX_IMAGE_URLS = 500; // different image URLs collectImages loads per width: a bound on in-page work, far above a real page's count

/**
 * Audit one width on a fresh page; exported for tests.
 * @param {object} browser Playwright browser
 * @param {{url: string, height: number, sameInAllLocales?: string[], saveTexts?: boolean, neverMirrored?: string[], audit?: 'locale'} & Record<string, unknown>} target openPage options other than width (steps, bypassCSP, autofocus, context);
 *   sameInAllLocales = terms `untranslated?` ignores; saveTexts (batch) writes the page's comparable texts beside the screenshot for `same-as-default?`, and the `[data-testid]` boxes `boxes-w<width>.json` for `rtl-mirror` (lib/mirror.mjs), leaving out elements inside a neverMirrored selector;
 *   audit 'locale' (batch) skips the focus walks (wantsFocusWalk)
 * @param {number} width viewport width in CSS px
 * @param {string} outDir where w<width>.png goes
 * @returns {Promise<{width: number, check: string, element: string, detail: string, hint?: true}[]>} layout, low-res-image, bidi-field and bidi-placeholder findings, plus the heuristic
 *   hints (target-size?, raw-i18n-key, rtl-physical-align, focus-indicator, focus-ring-width, bidi-placeholder?, ltr-run-in-rtl?, untranslated?) marked `hint: true`; hints never fail a run
 */
export async function auditWidth(browser, target, width, outDir) {
  const page = await openPage(browser, { ...target, width });
  const audit = { minTarget: RESPONSIVE.minTarget, minText: RESPONSIVE.minText, smallViewport: RESPONSIVE.smallViewport, max: RESPONSIVE.maxFindingsPerCheck };
  const { findings: layout, fields, texts, attributeTexts, blocks, inlineTargets } = await timed('audit', () => page.evaluate(auditInPage, audit));
  const images = await timed('audit', () => page.evaluate(collectImages, MAX_IMAGE_URLS));
  const placeholders = bidiPlaceholderFindings({ fields }, audit.max);
  const findings = [...layout, ...lowResImageFindings(images, audit.max), ...bidiFieldFindings({ fields }, audit.max), ...placeholders.findings];
  const hints = [
    ...targetSizeHints({ targets: inlineTargets }, audit.minTarget, audit.max),
    ...rawI18nKeyFindings({ texts }, audit.max), ...rtlPhysicalAlignFindings({ blocks }, audit.max),
    ...placeholders.hints, ...ltrRunInRtlHints({ texts }, audit.max), ...untranslatedHints({ texts: [...texts, ...attributeTexts] }, target.sameInAllLocales),
  ]; // the older, reliable hints first: report.md shows only the first rows of the hints section
  if (target.saveTexts) {
    writeComparableTexts(outDir, width, texts);
    writeBoxes(outDir, width, await timed('audit', () => page.evaluate(collectBoxesInPage, target.neverMirrored ?? [])));
  }
  await timed('screenshot', () => page.screenshot({ path: path.join(outDir, `w${width}.png`), fullPage: true, animations: 'disabled', caret: 'hide' }));
  // Last, because pressing Tab can fire the page's focus handlers.
  const focus = wantsFocusWalk(target) ? await timed('focus', () => focusChecks(page, target.maxFocusStops, audit.max)) : { findings: [], hints: [] };
  await page.context().close();
  return [...findings, ...focus.findings, ...[...hints, ...focus.hints].map((h) => ({ ...h, hint: true }))].map((f) => ({ width, ...f }));
}

const PAGE_ERROR_TEXT_MAX = 300; // characters kept of one page error message: page text is untrusted and can be huge

/**
 * Collect the uncaught errors of every page opened through the returned browser view. Playwright's `page.on('pageerror')` fires for an
 * uncaught exception in the page (installed types.d.ts: "Emitted when an uncaught exception happens within the page"; probed: sync throws,
 * throws in timers and unhandled rejections, not console.error); the listener is added on the context's `page` event, before goto runs.
 * @param {{newContext: Function}} browser Playwright browser, or batch's scoped view of it (openPage only calls newContext)
 * @param {number} max messages kept (the per-check findings cap)
 * @returns {{browser: {newContext: Function}, errors: string[]}} errors fills while pages run
 */
export function watchPageErrors(browser, max) {
  const errors = [];
  const keep = (error) => { if (errors.length < max) errors.push(String(error?.message ?? error).slice(0, PAGE_ERROR_TEXT_MAX)); };
  const newContext = async (options) => {
    const context = await browser.newContext(options);
    // Every Playwright BrowserContext is an event emitter; the browser-free test stubs of openPage are not, and their pages never throw.
    if (typeof context.on === 'function') context.on('page', (page) => page.on('pageerror', keep));
    return context;
  };
  return { browser: { newContext }, errors };
}

/**
 * Audit each width on its own page, results in `widths` order. Without `limit`, one width after another; with it (batch), every width
 * starts through `limit`, which caps the page loads of the whole run. All widths settle before a failure is thrown, so batch never closes
 * the contexts of widths still running; the first rejection in `widths` order is thrown.
 * @returns {Promise<{findings: object[], capture: {width: number, file: string, pageErrors: string[]}}[]>}
 */
async function auditWidths(browser, { widths, target, outDir, limit }) {
  const auditOne = async (width) => {
    const watched = watchPageErrors(browser, RESPONSIVE.maxFindingsPerCheck);
    const findings = await auditWidth(watched.browser, target, width, outDir);
    return { findings, capture: { width, file: path.join(outDir, `w${width}.png`), pageErrors: watched.errors } };
  };
  if (!limit) {
    const audited = [];
    for (const width of widths) audited.push(await auditOne(width));
    return audited;
  }
  return settleAll(widths.map((width) => limit(() => auditOne(width))));
}

/**
 * Audit every width on an already launched browser and write report.md/json.
 * @param {object} browser Playwright browser
 * @param {{widths: number[], target: object, outDir: string, limit?: <T>(fn: () => Promise<T>) => Promise<T>}} job target as accepted by auditWidth;
 *   limit = batch's run-wide page-load limiter (lib/batch-schedule.mjs makeLimiter); without it the widths run one after another
 * @returns {Promise<{pass: boolean, md: string, findings: object[], hints: object[], captures: {width: number, file: string, pageErrors: string[]}[]}>}
 *   hints = the heuristic findings, listed in their own section and never failing; captures = per width the screenshot path and its uncaught page errors
 */
export async function auditAll(browser, { widths, target, outDir, limit }) {
  fs.mkdirSync(outDir, { recursive: true });
  const audited = await auditWidths(browser, { widths, target, outDir, limit });
  const all = audited.flatMap((a) => a.findings);
  const captures = audited.map((a) => a.capture);
  const hints = all.filter((f) => f.hint).map(({ hint, ...rest }) => rest);
  const findings = all.filter((f) => !f.hint);
  const pass = findings.every(isHint); // `bidi-field?` is reported among the findings but never fails the run, and the hints are a section of their own
  const pageErrors = captures.flatMap((c) => c.pageErrors.map((message) => ({ width: c.width, message })));
  const head = ['width', 'check', 'element', 'detail'];
  const row = (f) => [f.width, f.check, f.element, f.detail];
  const md = writeReport(outDir, {
    title: 'ui-check responsive', verdict: pass ? 'PASS' : 'FAIL',
    summary: [`widths: ${widths.join(', ')}`, `findings: ${findings.length}${findings.some(isHint) ? ` (${findings.filter(isHint).length} hints, not failures)` : ''}`, `hints: ${hints.length}`, `screenshots: ${outDir}/w<width>.png`, ...(pageErrors.length > 0 ? [`page errors: ${pageErrors.length} uncaught (listed in report.json; they never change the verdict)`] : [])],
    head, rows: findings.map(row), hints: { head, rows: hints.map(row) }, data: { findings, hints, ...(pageErrors.length > 0 ? { pageErrors } : {}) },
  });
  return { pass, md, findings, hints, captures };
}

/** Run responsive. @param {string[]} argv @returns {Promise<number>} exit code */
export async function run(argv) {
  const values = parse(argv, options);
  need(values, 'url');
  const widths = parseWidths(values.widths);
  const height = toNumber(values.height, 'height', 200);
  const context = readContextFlags(values);
  const steps = values.steps !== undefined ? loadSteps(values.steps) : [];
  const target = { url: values.url, height, steps, sameInAllLocales: parseAllowList(values['same-in-all-locales']), bypassCSP: values['bypass-csp'], autofocus: !values['no-autofocus'], ...context };
  const outDir = values.out ?? path.join(os.tmpdir(), 'ui-check', 'responsive', new Date().toISOString().replace(/[:.]/g, '-'));
  const browser = await launch(loadChromium(values.project));
  try {
    const { pass, md } = await auditAll(browser, { widths, target, outDir });
    console.log(`${pass ? 'PASS' : 'FAIL'} responsive - report: ${md}`);
    return pass ? 0 : 1;
  } finally {
    await browser.close();
  }
}
