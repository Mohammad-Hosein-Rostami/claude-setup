// Purpose: `batch` - many UI states (locale, direction, colour scheme, opened controls) in ONE run: compare for states with `figma` (one frame or a list: each frame at its own size,
// frame i after the first writes <state dir>/compare-<i>/), responsive for states with widths. Exports: options, guarded, runPart, scheduleParts, sharedFrameWidth, runState, stateDirName, executeBatch, run. Invariants: one browser for the whole run, a fresh context per page,
// at most `--jobs N` page loads at once across the run (default 4; the widths of every state, those with a `figma` part included), then the compare captures of the states
// with a `figma` part, after all other page work, `--compare-jobs N` at a time (default 1: pixel captures are load-sensitive), a failing state never stops the run, results.json
// keeps the states-file order, one progress line per finished state on stderr; exit 0 all records pass / 1 any fails / 2 usage or setup error.
// Also writes <out>/ledger.json (per compare state: capture sha256, pixels, rows; lib/ledger.mjs; and `timing`: the run's wall and per-phase ms, lib/timing.mjs); `--prev <run>` prints the round table
// (change, no-gain, PLATEAU). executeBatch is the shared core `run` calls. A capture-only CSP bypass comes from states-file defaults.bypassCSP.
// Writes <out>/results.json (records are read by `ui-coverage check --results`, see lib/batch-records.mjs) and <out>/summary.md; while it runs
// <out>/results.partial.json holds the finished states, and `--resume` reuses them and the passing states of an earlier results.json.
// Every rendered state gets <state dir>/inputs.json (its key, what its pages loaded, `nondeterministic` when an earlier self-test found it unstable, `randomSame` after a `run --random-proof` proof, lib/inputs.mjs)
// unless a record has an error finding; states that read the clock, or random values with no random proof, run a worker or set a cookie always render. values.reuse
// (`run --reuse <earlier run>`, lib/reuse.mjs) copies the states whose inputs are unchanged from that run: their records carry `reused`, the ledger and result `reuse`.
// `--settle full|ready` (default full) is set on every state like the rule and handed to each page open with the state's `ready` selector.
// After the run, the rtl-mirror pass (lib/mirror.mjs) checks each rtl state's widths as the mirror of the first locale's render of the same surface, state and width.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse, need } from '../lib/args.mjs';
import { compareRecords, errorRecords, exitCodeFor, withRunFacts, readPriorRecords, removePartialResults, responsiveRecords, withCloseFailures, withPart, writeBatchResults, writePartialResults } from '../lib/batch-records.mjs';
import { makeLimiter, parseJobs, partitionStates, progressLine, resumeFilter, runPool, settleAll } from '../lib/batch-schedule.mjs';
import { loadChromium, launch } from '../lib/browser.mjs';
import { buildLedger, COMPARATOR, compareRounds, formatRounds, readLedger, writeLedger } from '../lib/ledger.mjs';
import { readCache } from '../lib/cache.mjs';
import { UsageError } from '../lib/errors.mjs';
import { inputsCollector, inputsKey } from '../lib/inputs.mjs';
import { playwrightVersion } from '../lib/playwright.mjs';
import { figmaSha, renderHost, toolSha } from '../lib/render-key.mjs';
import { reuseFrom } from '../lib/reuse.mjs';
import { addSameAsDefaultHints } from '../lib/same-as-default.mjs';
import { addMirrorFindings } from '../lib/mirror.mjs';
import { loadStatesFile, selectSurfaces } from '../lib/states.mjs';
import { startClock, stopClock } from '../lib/timing.mjs';
import { PIXEL, RESPONSIVE } from '../lib/tolerances.mjs';
import { compareOnce, loadMap, pageOptions } from './compare.mjs';
import { auditAll } from './responsive.mjs';

export const options = {
  states: { type: 'string' },
  only: { type: 'string' },
  out: { type: 'string' },
  jobs: { type: 'string' },
  'compare-jobs': { type: 'string' }, // compare captures at once, after all other page work (default 1: pixel captures are load-sensitive)
  settle: { type: 'string' }, // full (default): the fixed 1.5 s settle, and a state's ready selector too; ready: a state with a ready selector waits for it and two frames instead (lib/browser.mjs settleSteps)
  resume: { type: 'boolean', default: false },
  prev: { type: 'string' }, // the previous round's run folder or ledger.json: per state change, no-gain, PLATEAU (lib/ledger.mjs)
  project: { type: 'string' }, // default: current directory, then UI_CHECK_PROJECT, then the tool's own node_modules (lib/playwright.mjs)
};

const SETTLE_MODES = ['full', 'ready'];

function parseSettle(value = 'full') {
  if (!SETTLE_MODES.includes(value)) throw new UsageError(`--settle must be full or ready, got ${JSON.stringify(value)}`);
  return value;
}

export const stateDirName = (state) => `${state.index}-${[state.surface, state.state, state.locale ?? 'default'].join('--').replace(/[^A-Za-z0-9_.-]/g, '-')}`;

/** Viewport width compare uses for a frame (its Figma width); null when its cache is unreadable, because compareState reports that same error right after. */
function frameWidth(frame) {
  try {
    return pageOptions({}, readCache(frame.cache).meta, [], {}).width;
  } catch {
    return null;
  }
}

// Each frame keeps its own report.md, actual.png and diff.png; the first frame keeps `compare`, so a one-frame state writes exactly what it wrote before.
const compareFolder = (state, frame) => {
  const i = (state.frames ?? [state.figma]).indexOf(frame);
  return i > 0 ? `compare-${i}` : 'compare';
};

async function compareState(browser, state, dir, { frame, inputs }) {
  const cache = readCache(frame.cache);
  const { map, skips } = frame.map ? loadMap(frame.map, cache.spec) : { map: null, skips: {} };
  const framed = pageOptions({ url: state.url, 'bypass-csp': state.bypassCSP, 'no-autofocus': false }, cache.meta, state.steps, state.context);
  const sized = state.size ? { ...framed, width: state.size.width, height: state.size.height } : framed; // a frame that is part of a page
  const pageOpts = { ...sized, settle: state.settle, ready: state.ready, ...(inputs ? { inputs } : {}) };
  const { root } = frame;
  const outDir = path.join(dir, compareFolder(state, frame));
  const strict = state.rule === 'strict';
  const maxDiff = strict ? 0 : PIXEL.maxDiffPercent;
  const result = await compareOnce(browser, { pageOpts, root, cache, map, skips, maxDiff, outDir, strict, bands: state.ignoreBands });
  const images = { baseline: cache.baseline, actual: path.join(outDir, 'actual.png'), diff: result.pixels.diffFile };
  return compareRecords(state, { ...result, images }, { root, maxDiff, width: pageOpts.width, scale: pageOpts.scale }).map((r) => ({ ...r, node: frame.node }));
}

async function responsiveState(browser, state, dir, { limit, inputs }) {
  const target = { url: state.url, height: RESPONSIVE.height, steps: state.steps, bypassCSP: state.bypassCSP, maxFocusStops: state.maxFocusStops, autofocus: true, sameInAllLocales: state.sameInAllLocales, saveTexts: true, settle: state.settle, ready: state.ready, ...(state.audit ? { audit: state.audit } : {}), ...(state.neverMirrored ? { neverMirrored: state.neverMirrored } : {}), ...state.context, ...(inputs ? { inputs } : {}) };
  const result = await auditAll(browser, { widths: state.widths, target, outDir: path.join(dir, 'responsive'), limit });
  return responsiveRecords(state, state.widths, result);
}

/** Append a stack to <dir>/<part>.error.txt so a one-line finding does not hide where a programming error came from. */
function keepStack(dir, part, error) {
  fs.appendFileSync(path.join(dir, `${part}.error.txt`), `${error.stack ?? error}\n`);
}

/** Close every context left open by a part; a close that throws (a crashed browser) is kept and returned, never thrown. */
async function closeContexts(browser, dir, part) {
  const messages = [];
  for (const context of browser.contexts()) {
    try {
      await context.close();
    } catch (error) {
      keepStack(dir, part, error);
      messages.push(error.message);
    }
  }
  return messages;
}

/**
 * Run one part (compare or responsive) of a state. An error becomes failing records (its stack goes to `<dir>/<part>.error.txt`) so the
 * run goes on, and the part's contexts are closed either way; a failing close is added to the records as a finding.
 * @param {object} browser Playwright browser
 * @param {{state: object, dir: string, part: 'compare'|'responsive', slots: (number|null)[], job: Function}} work slots = widths the part would report (compare: the frame width)
 * @returns {Promise<object[]>} records of the part
 */
export async function guarded(browser, { state, dir, part, slots, job }) {
  fs.mkdirSync(dir, { recursive: true });
  let records;
  try {
    records = await job(browser, state, dir);
  } catch (error) {
    keepStack(dir, part, error);
    records = errorRecords(state, slots, error, dir);
  }
  return withPart(withCloseFailures(records, state, await closeContexts(browser, dir, part)), part);
}

/** A view of the browser that remembers only its own contexts, so closing after a part never closes the contexts of states running in parallel. */
function scopeBrowser(browser) {
  const own = [];
  return { newContext: async (options) => { const context = await browser.newContext(options); own.push(context); return context; }, contexts: () => own };
}

/**
 * Run one part of a state in its own scoped view of the browser; the state's folder exists before anything runs, so each record's
 * evidence path exists. @param {'compare'|'responsive'} part @param {{limit?: Function, inputs?: object, frame?: object}} [how] limit = the run's page-load
 * limiter (responsive widths only); inputs = the state's inputsCollector (lib/inputs.mjs), attached to every context the part opens;
 * frame = the Figma frame the compare part compares (default `state.figma`, the first)
 * @returns {Promise<object[]>} the part's records (an error becomes failing records, see guarded)
 */
export async function runPart(sharedBrowser, state, outRoot, part, { limit, inputs, frame = state.figma } = {}) {
  const browser = scopeBrowser(sharedBrowser);
  const dir = path.join(outRoot, stateDirName(state));
  fs.mkdirSync(dir, { recursive: true });
  if (part === 'compare') return guarded(browser, { state, dir, part, slots: [frameWidth(frame)], job: (view, s, d) => compareState(view, s, d, { frame, inputs }) });
  return guarded(browser, { state, dir, part, slots: state.widths, job: (view, s, d) => responsiveState(view, s, d, { limit, inputs }) });
}

/** Run every part of one state, compare (each frame) then responsive, with no limiter (kept for tests and single-state callers). */
export async function runState(sharedBrowser, state, outRoot) {
  const records = [];
  if (state.figma) for (const frame of state.frames ?? [state.figma]) records.push(...await runPart(sharedBrowser, state, outRoot, 'compare', { frame }));
  if (state.widths) records.push(...await runPart(sharedBrowser, state, outRoot, 'responsive'));
  return records;
}

/**
 * The order of a run's work: first every responsive part at once (`run` caps their page loads with the run's limiter); then, once all of
 * them have finished, the compare parts, `compareJobs` at a time, so a pixel capture never shares the machine with responsive page work. A rejected part rejects only once every started part has settled (settleAll), so the caller never closes the browser under a running page; after a rejected responsive part no compare part starts.
 * @param {object[]} todo states to run
 * @param {{compareJobs?: number, run: (state: object, part: 'compare'|'responsive', frame?: object) => Promise<object[]>, onDone?: (state: object, records: object[]) => void}} how
 *   run gives one part's records (frame is given for compare: one call per frame of `state.frames ?? [state.figma]`, in order); onDone is called once per state, after its last part
 * @returns {Promise<object[][]>} one records array per state, in `todo` order, compare records first (frame order), then responsive
 */
export async function scheduleParts(todo, { compareJobs = 1, run, onDone }) {
  const compareOf = new Map();
  const responsiveOf = new Map();
  const recordsOf = (state) => [...(compareOf.get(state) ?? []), ...(responsiveOf.get(state) ?? [])];
  await settleAll(todo.filter((state) => state.widths).map(async (state) => {
    responsiveOf.set(state, await run(state, 'responsive'));
    if (!state.figma) onDone?.(state, recordsOf(state));
  }));
  await runPool(partitionStates(todo).serial, compareJobs, async (state) => {
    const records = [];
    for (const frame of state.frames ?? [state.figma]) records.push(...await run(state, 'compare', frame));
    compareOf.set(state, records);
    onDone?.(state, recordsOf(state));
  });
  return todo.map(recordsOf);
}

/**
 * The first width two frames of a state share, else null: two frames of one width would give two compare records with one ledger key (`@width`).
 * @param {object} state normalised state; its frames are `state.frames ?? [state.figma]`
 * @param {(frame: object) => number|null} widthOf a frame's compare width; null (unreadable cache) never counts as shared
 */
export function sharedFrameWidth(state, widthOf) {
  const seen = new Set();
  for (const frame of state.frames ?? [state.figma]) {
    const width = widthOf(frame);
    if (width === null) continue;
    if (seen.has(width)) return width;
    seen.add(width);
  }
  return null;
}

/** A state's frames each compare at their own width, so no two may share one. @throws {UsageError} naming the state and both frames (exit 2, before anything launches) */
function checkFrameWidths(states) {
  for (const state of states) {
    const width = sharedFrameWidth(state, frameWidth);
    if (width === null) continue;
    const [a, b] = state.frames.filter((frame) => frameWidth(frame) === width);
    throw new UsageError(`states[${state.index}]: frames ${a.node} and ${b.node} share width ${width}`);
  }
}

/**
 * P3c: a gate state's `size` must equal its Figma node's size (the render bounds when spec.json has them, else meta.json), so a size
 * never hides a layout difference. @throws {UsageError} naming the state (exit 2, before anything launches)
 */
function checkGateSizes(states) {
  for (const state of states.filter((s) => s.size && s.figma && !s.diagnostic)) {
    const { spec, meta } = readCache(state.figma.cache);
    const node = spec.root?.render ?? { w: meta.width, h: meta.height };
    if (Math.ceil(node.w) !== state.size.width || Math.ceil(node.h) !== state.size.height) {
      throw new UsageError(`states[${state.index}].size ${state.size.width}x${state.size.height} differs from its Figma node ${Math.ceil(node.w)}x${Math.ceil(node.h)}: a gate state's size must be the node's size`);
    }
  }
}

/** Remove results from an earlier run in the same --out, so a failed or empty run never leaves stale passes for a consumer. */
function clearStaleResults(outDir) {
  for (const name of ['results.json', 'summary.md', 'results.partial.json']) fs.rmSync(path.join(outDir, name), { force: true });
}

/** Nothing to run: write an empty results.json (and a FAIL summary), say why on stderr, and fail. */
function nothingToRun(outDir, all, only) {
  writeBatchResults(outDir, []);
  const why = all.length === 0 ? 'the states file lists no states' : `--only ${only} matches no surface (known: ${[...new Set(all.map((s) => s.surface))].join(', ')})`;
  console.error(`no states to run: ${why}`);
  return 1;
}

/** Write <state dir>/inputs.json (`{key, inputs}`, plus `nondeterministic: true` for a state index in the `nondeterministic` set; read by a later `--reuse`) for each state that ran, once all its contexts are closed. A state with an error finding
 * (a part threw, a context did not close) gets none and loses one left by an earlier run in the same --out: freezing such a run would keep its error in every later round. */
async function writeInputsFiles(outDir, states, { collectors, recordsOf, keys, nondeterministic }) {
  for (const state of states.filter((s) => collectors.has(s.index))) {
    const inputs = await collectors.get(state.index).done();
    const file = path.join(outDir, stateDirName(state), 'inputs.json');
    if (recordsOf.get(state.index).some((r) => r.findings.some((f) => f.check === 'error'))) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, JSON.stringify({ key: keys.get(state.index), inputs, ...(nondeterministic.has(state.index) ? { nondeterministic: true } : {}) }, null, 2));
  }
}

/** Run the todo states (scheduleParts: responsive page loads `jobs` at a time across the run, then compare captures `compareJobs` at a time); records come back in `states` order. */
async function runAll(browser, { states, todo, reused, jobs, compareJobs, outDir, keys, nondeterministic }) {
  const done = new Map(reused);
  const workMs = new Map(); // per state index: ms of its own page work, slot waits left out (what the progress line showed when widths ran in sequence)
  const collectors = new Map(); // per state index: the inputsCollector both parts of the state attach to
  let finished = 0;
  const ordered = () => states.filter((s) => done.has(s.index)).flatMap((s) => done.get(s.index));
  const limit = makeLimiter(jobs);
  const timedWork = async (state, work) => {
    const started = Date.now();
    try {
      return await work();
    } finally {
      workMs.set(state.index, (workMs.get(state.index) ?? 0) + Date.now() - started);
    }
  };
  const inputsOf = (state) => {
    if (!collectors.has(state.index)) collectors.set(state.index, inputsCollector({ origin: new URL(state.url).origin, stateCookies: state.context.cookies }));
    return collectors.get(state.index);
  };
  const run = (state, part, frame) => (part === 'compare'
    ? timedWork(state, () => runPart(browser, state, outDir, part, { inputs: inputsOf(state), frame }))
    : runPart(browser, state, outDir, part, { limit: (fn) => limit(() => timedWork(state, fn)), inputs: inputsOf(state) }));
  const onDone = (state, records) => {
    done.set(state.index, records);
    finished += 1;
    console.error(progressLine({ done: finished, total: todo.length, state, records, ms: workMs.get(state.index) ?? 0 }));
    writePartialResults(outDir, ordered());
  };
  await scheduleParts(todo, { compareJobs, run, onDone });
  await writeInputsFiles(outDir, todo, { collectors, recordsOf: done, keys, nondeterministic });
  return ordered();
}

/** The renderer facts a ledger keeps (a reference from another platform or Chromium is never compared). */
const rendererOf = (browser) => ({ platform: `${os.platform()}-${os.arch()}`, chromium: browser?.version() ?? 'not launched (every state reused)' });

/** The inputs key of each state to run, by state index (lib/inputs.mjs), computed once right after launch (the renderer is part of it) and before any page loads,
 * so a Figma file edited mid-run makes the next round render, never reuse records made against the old file. The key's renderer adds the Playwright version and the
 * host (lib/render-key.mjs); the ledger's renderer stays `rendererOf`. With nothing to run no Playwright lookup happens. @returns {Map<number, string>} */
function inputsKeys(browser, todo, conditions, project) {
  if (todo.length === 0) return new Map();
  const tool = toolSha();
  const renderer = { ...rendererOf(browser), playwright: playwrightVersion(project), host: renderHost() };
  return new Map(todo.map((state) => [state.index, inputsKey({ state, toolSha: tool, renderer, comparator: COMPARATOR, rule: state.rule, settle: state.settle, conditions, figmaSha: figmaSha(state) })]));
}

/**
 * Run the states of a parsed `batch` flag set and write results.json, summary.md and ledger.json (shared by `batch` and `run`).
 * @param {Record<string, unknown>} values parsed flags (states, only, out, jobs, compare-jobs, settle, resume, project, prev); reuse = an earlier run
 *   folder (from `run --reuse`, which has checked it): the states to run whose inputs are unchanged since that run are copied, not rendered
 * @param {{step?: string|null, rule?: string, conditions?: object|null, head?: string|null, pick?: (states: object[]) => object[]}} [meta] facts the ledger stores (from `run`); pick narrows the selected states (run's self-test)
 * @returns {Promise<{code: number, records: object[], outDir: string, summary: string|null, ledger: object|null, rounds: object[]|null, reuse?: object|null, states?: object[]}>}
 *   states is the states it ran (after `pick`; absent when there was nothing to run); rounds is the `--prev` comparison (null without --prev); reuse is `{from, reused, rendered, whys: [{why, count}], indexes}`, null without values.reuse or nothing to run
 * @throws {UsageError} on bad flags, an unreadable states file, an unreadable --prev ledger or an unreadable --reuse results.json
 */
export async function executeBatch(values, meta = {}) {
  const startedAt = Date.now(); // the ledger's wall: from here to results written
  need(values, 'states');
  const jobs = parseJobs(values.jobs);
  const compareJobs = parseJobs(values['compare-jobs'] ?? '1', '--compare-jobs');
  const settle = parseSettle(values.settle);
  const outDir = path.resolve(values.out ?? path.join(os.tmpdir(), 'ui-check', 'batch', new Date().toISOString().replace(/[:.]/g, '-')));
  const prev = values.prev === undefined ? null : readLedger(path.resolve(values.prev), 'prev');
  fs.mkdirSync(outDir, { recursive: true });
  const prior = values.resume ? readPriorRecords(outDir) : [];
  if (!values.resume) clearStaleResults(outDir);
  const all = loadStatesFile(values.states);
  const selected = selectSurfaces(all, values.only).map((state) => ({ ...state, rule: meta.rule ?? 'default', settle }));
  const states = meta.pick ? meta.pick(selected) : selected;
  checkFrameWidths(selected);
  checkGateSizes(states);
  if (states.length === 0) return { code: nothingToRun(outDir, all, values.only), records: [], outDir, summary: null, ledger: null, rounds: null };
  const { todo, reused } = values.resume ? resumeFilter(states, prior) : { todo: states, reused: new Map() };
  if (values.resume) console.error(`resume: ${reused.size} of ${states.length} states already pass and are kept, ${todo.length} to run`);
  const browser = todo.length > 0 ? await launch(loadChromium(values.project)) : null;
  const clock = startClock();
  try {
    const keys = inputsKeys(browser, todo, meta.conditions ?? null, values.project);
    const reuse = values.reuse !== undefined && todo.length > 0 ? await reuseFrom({ from: path.resolve(values.reuse), todo, keys, outDir, dirOf: stateDirName }) : null;
    const work = { todo: reuse?.todo ?? todo, reused: new Map([...reused, ...(reuse?.kept ?? [])]) };
    const records = withRunFacts(addMirrorFindings(addSameAsDefaultHints(await runAll(browser, { states, ...work, jobs, compareJobs, outDir, keys, nondeterministic: reuse?.nondeterministic ?? new Set() }), states), states), meta);
    const { summary } = writeBatchResults(outDir, records);
    removePartialResults(outDir);
    const timing = { wallMs: Date.now() - startedAt, phases: { ...clock } };
    const counts = reuse ? { reuse: { from: reuse.summary.from, reused: reuse.summary.reused, rendered: reuse.summary.rendered } } : {};
    const ledger = { ...buildLedger(records, { renderer: rendererOf(browser), ...meta, timing }), ...counts };
    const rounds = prev ? compareRounds(ledger, prev) : null;
    writeLedger(outDir, ledger);
    return { code: exitCodeFor(records), records, outDir, summary, ledger, rounds, reuse: reuse?.summary ?? null, states };
  } finally {
    stopClock();
    await browser?.close();
  }
}

/** Run batch. @param {string[]} argv @returns {Promise<number>} exit code */
export async function run(argv) {
  const { code, records, summary, rounds } = await executeBatch(parse(argv, options));
  if (rounds) console.log(['rounds (against --prev):', ...formatRounds(rounds)].join('\n'));
  if (summary) console.log(`${code === 0 ? 'PASS' : 'FAIL'} batch - ${records.length} records - summary: ${summary}`);
  return code;
}
