// Purpose: `breakpoints` - read the widths where a page's layout can change (its CSS media conditions and the matchMedia queries it asks) and print the widths to audit.
// Exports: options, parseQuery, edgeWidths, run. Invariants: page text is only matched against min-width / max-width / width comparisons with px, em or rem
// numbers, never evaluated; anything else is listed as unread; exit 0, setup errors exit 2 (cli.mjs).
import { parse, need } from '../lib/args.mjs';
import { loadChromium, launch, openPage } from '../lib/browser.mjs';
import { loadSteps } from '../lib/steps.mjs';
import { RESPONSIVE } from '../lib/tolerances.mjs';

const READ_WIDTH = 1280; // a desktop viewport: the style sheets hold every @media rule at any width, only the page's own matchMedia calls may depend on it
const EM_PX = 16; // media queries resolve em and rem against the initial font size, 16px
const WIDTH_FLOOR = RESPONSIVE.widths[0]; // 320, the reflow floor
const WIDTH_TOP = RESPONSIVE.widths.at(-1); // 1920
const RULE_EDGES = [RESPONSIVE.smallViewport - 1, RESPONSIVE.smallViewport]; // 767 and 768: the `small-text` rule changes there
const QUERY_LOG = '__uiCheckMediaQueries'; // the window property the init script fills

export const options = {
  url: { type: 'string' },
  steps: { type: 'string' },
  'bypass-csp': { type: 'boolean', default: false },
  project: { type: 'string' }, // default: current directory, then UI_CHECK_PROJECT, then the tool's own node_modules (lib/playwright.mjs)
};

// The lookbehind stops a match inside another number or a negative one; the number form has no ambiguous `\d*\.?\d+`, so page text cannot make it backtrack badly.
const NUMBER = String.raw`(?<![\w.-])(?<number>\d+(?:\.\d+)?|\.\d+)(?<unit>px|em|rem)\b`;
// Does not match min-height or min-device-width.
const MIN_MAX = new RegExp(String.raw`(?<![\w-])(?<op>min|max)-width\s*:\s*${NUMBER}`, 'gi');
// Alternation order matters: `>=` before `>`.
const WIDTH_FIRST = new RegExp(String.raw`(?<![\w-])width\s*(?<op>>=|<=|>|<)\s*${NUMBER}`, 'gi');
// The range form `400px <= width`, which is `width >= 400px`; without it `(400px <= width <= 700px)` would lose its 400.
const NUMBER_FIRST = new RegExp(String.raw`${NUMBER}\s*(?<op>>=|<=|>|<)\s*width(?![\w-])`, 'gi');
const FLIP = { '<': '>', '<=': '>=', '>': '<', '>=': '<=' };
const COMPARISONS = [
  { pattern: MIN_MAX, toOperator: (op) => op },
  { pattern: WIDTH_FIRST, toOperator: (op) => op },
  { pattern: NUMBER_FIRST, toOperator: (op) => FLIP[op] },
];
const ROUND_UP_OPERATORS = new Set(['min', '>=', '<']);

/** First width of the new layout regime for one comparison: the next whole px above the limit when the limit itself still belongs to the old one. */
function boundary(operator, px) {
  return ROUND_UP_OPERATORS.has(operator) ? Math.ceil(px) : Math.floor(px) + 1;
}

/**
 * Read the width breakpoints of one media query text.
 * @param {string} text media condition or matchMedia query, page-controlled
 * @returns {{breakpoints: number[]} | {unread: string}} ascending unique widths, or the text when it holds no width comparison
 */
export function parseQuery(text) {
  const found = new Set();
  for (const { pattern, toOperator } of COMPARISONS) {
    for (const { groups } of text.matchAll(pattern)) {
      const operator = toOperator(groups.op.toLowerCase());
      const px = Number(groups.number) * (groups.unit.toLowerCase() === 'px' ? 1 : EM_PX);
      found.add(boundary(operator, px));
    }
  }
  return found.size > 0 ? { breakpoints: [...found].sort((a, b) => a - b) } : { unread: text };
}

/**
 * Widths to audit: the first and last width of the window, each breakpoint and the width just below it, and any extra widths.
 * Only widths inside the window are kept for the breakpoint edges: a breakpoint like MUI's `min-width:0px` gives -1 and 0, which are no widths.
 * @param {number[]} breakpoints widths from parseQuery
 * @param {{floor?: number, top?: number, extra?: number[]}} [window] extra values are kept as given
 * @returns {number[]} ascending unique widths
 */
export function edgeWidths(breakpoints, { floor = WIDTH_FLOOR, top = WIDTH_TOP, extra = [] } = {}) {
  const edges = breakpoints.flatMap((b) => [b - 1, b]).filter((width) => width >= floor && width <= top);
  return [...new Set([floor, ...edges, top, ...extra])].sort((a, b) => a - b);
}

/** Runs in the page before its own scripts: records every query string the page passes to matchMedia. */
function recordMatchMedia(key) {
  const asked = [];
  const original = window.matchMedia;
  window[key] = asked;
  window.matchMedia = function matchMedia(query) {
    asked.push(String(query));
    return original.call(window, query);
  };
}

/** Runs in the page: media conditions of every style sheet (nested rules and imports included) and the number of container rules. */
function readStyleSheets() {
  const queries = [];
  const unreadSheets = [];
  let containerQueries = 0;
  const walkSheet = (sheet) => {
    if (sheet.media.mediaText) queries.push(sheet.media.mediaText); // a <link media> or an @import condition
    let rules;
    try {
      rules = sheet.cssRules;
    } catch (error) {
      // A cross-origin sheet without CORS throws SecurityError; it is reported as unread, not dropped.
      unreadSheets.push(`${sheet.href ?? 'inline style sheet'} (${error.name})`);
      return;
    }
    walkRules(rules);
  };
  const walkRules = (rules) => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule) queries.push(rule.conditionText);
      if (rule instanceof CSSContainerRule) containerQueries += 1;
      if (rule instanceof CSSImportRule && rule.styleSheet) walkSheet(rule.styleSheet);
      if (rule.cssRules) walkRules(rule.cssRules); // nested @media, @supports, @layer, @container and CSS nesting
    }
  };
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) walkSheet(sheet);
  return { queries, unreadSheets, containerQueries };
}

/** Merge the query texts into one ascending breakpoint list and the unread texts (exact-text dedupe, first seen first) followed by the unreadable sheets. */
function readResult(texts, unreadSheets) {
  const breakpoints = new Set();
  const unread = new Set();
  for (const text of texts) {
    if (text.trim() === '') continue; // an empty media list has nothing to read
    const { breakpoints: found, unread: unreadText } = parseQuery(text);
    if (found) found.forEach((breakpoint) => breakpoints.add(breakpoint));
    else unread.add(unreadText);
  }
  return { breakpoints: [...breakpoints].sort((a, b) => a - b), unread: [...unread, ...unreadSheets] };
}

/** Run breakpoints. @param {string[]} argv @returns {Promise<number>} exit code */
export async function run(argv) {
  const values = parse(argv, options);
  need(values, 'url');
  const steps = values.steps !== undefined ? loadSteps(values.steps) : [];
  const browser = await launch(loadChromium(values.project));
  try {
    const page = await openPage(browser, {
      url: values.url, width: READ_WIDTH, height: RESPONSIVE.height, steps, bypassCSP: values['bypass-csp'],
      initScript: { fn: recordMatchMedia, arg: QUERY_LOG },
    });
    const sheets = await page.evaluate(readStyleSheets);
    // The page may replace the log: it is page-controlled input, checked here at the boundary.
    const asked = await page.evaluate((key) => (Array.isArray(window[key]) ? window[key].map(String) : []), QUERY_LOG);
    const { breakpoints, unread } = readResult([...sheets.queries, ...asked], sheets.unreadSheets);
    // A breakpoint outside the window is crossed by no audited width; leaving it out keeps this line in step with `widths:`,
    // since `ui-coverage init --breakpoints` wants each b-1 and b among the widths.
    const audited = breakpoints.filter((b) => b - 1 >= WIDTH_FLOOR && b <= WIDTH_TOP);
    console.log(`breakpoints: ${audited.length > 0 ? audited.join(',') : 'none'}`);
    console.log(`widths: ${edgeWidths(audited, { extra: RULE_EDGES }).join(',')}`);
    console.log(`unread: ${unread.length}`);
    // Page text stays on one line, so it cannot forge a result line.
    for (const item of unread) console.log(`  ${item.replace(/\s+/g, ' ').trim()}`);
    console.log(`container queries: ${sheets.containerQueries}`);
    return 0;
  } finally {
    await browser.close();
  }
}
