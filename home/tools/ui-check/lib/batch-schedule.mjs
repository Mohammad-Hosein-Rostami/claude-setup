// Purpose: how `batch` schedules its work: --jobs and --compare-jobs parsing, the page-load limiter (at most --jobs pages at once across a run),
// the split into states without and with a `figma` part (whose compare captures run after all other page work: pixel captures are load-sensitive),
// which states the `run --self-test` second batch captures again (whole with `--random-proof`), a small worker pool, the one-line progress text, and which states --resume skips.
// Exports: DEFAULT_JOBS, parseJobs, makeLimiter, settleAll, partitionStates, selfTestStates, runPool, progressLine, resumeFilter, stateKey. Invariants: pure (no browser, no disk);
// a skipped state is reused only when every one of its previous records passed, covers all of its widths and (with a `figma` part) includes a compare record for each of its frames.
import { UsageError } from './errors.mjs';

export const DEFAULT_JOBS = 4;
const MS_PER_SECOND = 1000;
const NONE = '-';

/** Fail fast on a count that is not a whole number >= 1: 0 or NaN would make makeLimiter wait forever and runPool run nothing. */
function checkConcurrency(n) {
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`concurrency must be a whole number >= 1, got ${n}`);
}

/** Identity of a state in results.json (the same triple `ui-coverage check` matches on). */
export const stateKey = ({ surface, state, locale }) => JSON.stringify([surface, state, locale ?? null]);

/**
 * Parse --jobs (or another count flag, e.g. --compare-jobs).
 * @param {string|undefined} text flag value; undefined gives DEFAULT_JOBS
 * @param {string} [flag] the flag the error names (default --jobs)
 * @returns {number} a positive integer
 * @throws {UsageError} naming the flag
 */
export function parseJobs(text, flag = '--jobs') {
  if (text === undefined) return DEFAULT_JOBS;
  const jobs = Number(text);
  if (text.trim() === '' || !Number.isInteger(jobs) || jobs < 1) throw new UsageError(`${flag} must be a whole number >= 1, got ${JSON.stringify(text)}`);
  return jobs;
}

/**
 * Await every promise, then reject with the first rejection in array order, if any. Unlike Promise.all, it never rejects while
 * other work still runs, so a caller that closes the shared browser afterwards never closes it under a running page.
 * @template T @param {Promise<T>[]} promises @returns {Promise<T[]>} the values, in array order
 */
export async function settleAll(promises) {
  const settled = await Promise.allSettled(promises);
  const failed = settled.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
  return settled.map((result) => result.value);
}

/**
 * A limiter for page loads shared by a whole run: `limit(fn)` calls `fn` once fewer than `n` earlier calls are still running, in call
 * order, and returns `fn()`'s promise (its value or its rejection). A slot freed by a finished call goes straight to the oldest waiter.
 * @param {number} n concurrency, >= 1
 * @returns {<T>(fn: () => Promise<T>) => Promise<T>}
 * @throws {RangeError} when n is not a whole number >= 1
 */
export function makeLimiter(n) {
  checkConcurrency(n);
  let running = 0;
  const waiting = [];
  return async (fn) => {
    if (running < n) running += 1;
    else await new Promise((resolve) => waiting.push(resolve)); // the call that ends hands its slot over, so `running` stays as it is
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}

/** Split states: those without a `figma` part (no compare capture) and those with one, whose compare parts run after all other page work (batch scheduleParts: pixel captures are load-sensitive). File order is kept in both lists. */
export function partitionStates(states) {
  return { parallel: states.filter((s) => !s.figma), serial: states.filter((s) => s.figma) };
}

/**
 * The states `run --self-test` captures a second time: a state whose `index` is in `whole` as it is (every width, and its compare part
 * with a `figma`); of the others, those with a `figma` part, each without its `widths` so only its compare part runs. File order is kept.
 * @param {object[]} states
 * @param {Set<number>} [whole] indexes of the states to keep whole (`run --random-proof`)
 * @returns {object[]}
 */
export function selfTestStates(states, whole = new Set()) {
  return states.flatMap((s) => {
    if (whole.has(s.index)) return [s];
    if (!s.figma) return [];
    const { widths, ...compareOnly } = s;
    return [compareOnly];
  });
}

/**
 * Run `worker(item)` for every item with at most `jobs` running at once.
 * @param {unknown[]} items
 * @param {number} jobs concurrency, >= 1
 * @param {(item: unknown) => Promise<void>} worker
 * @returns {Promise<void>} once every running worker has settled; rejects with the first worker error (lane order)
 * @throws {RangeError} when jobs is not a whole number >= 1 (as a rejection)
 */
export async function runPool(items, jobs, worker) {
  checkConcurrency(jobs);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await worker(item);
    }
  };
  await settleAll(Array.from({ length: Math.min(jobs, items.length) }, lane));
}

/**
 * The stderr line for a finished state, e.g. `[12/201] signup role:open fa 320 fail 1.4s`.
 * @param {{done: number, total: number, state: object, records: {width: number|null, status: string}[], ms: number}} input done = states finished so far (completion order)
 */
export function progressLine({ done, total, state, records, ms }) {
  const widths = [...new Set(records.map((r) => r.width).filter((w) => w !== null))];
  const status = records.every((r) => r.status === 'pass') ? 'pass' : 'fail';
  return `[${done}/${total}] ${state.surface} ${state.state} ${state.locale ?? NONE} ${widths.length > 0 ? widths.join(',') : NONE} ${status} ${(ms / MS_PER_SECOND).toFixed(1)}s`;
}

// Same folder names as compareFolder in commands/batch.mjs.
const compareFolderOf = (j) => (j > 0 ? `compare-${j}` : 'compare');

/**
 * Every frame of the state has a compare record, whose evidence is `<state folder>/compare/report.md` for the first frame and
 * `<state folder>/compare-<j>/report.md` after; a state that gained a `figma` part or a frame since the earlier run lacks one.
 */
const hasCompareRecords = (state, records) => {
  const folders = new Set(records.map((r) => String(r.evidence).split(/[\\/]/).at(-2)));
  return (state.frames ?? [state.figma]).every((_, j) => folders.has(compareFolderOf(j)));
};

const passesAll = (state, records) => records.length > 0 && records.every((r) => r.status === 'pass') && (state.widths ?? []).every((w) => records.some((r) => r.width === w))
  && (!state.figma || hasCompareRecords(state, records));

/**
 * Decide which states --resume re-runs.
 * @param {object[]} states selected, normalised states
 * @param {object[]} prior records from an earlier run in the same --out
 * @returns {{todo: object[], reused: Map<number, object[]>}} reused maps a state index to the old records that stay
 */
export function resumeFilter(states, prior) {
  const byKey = Map.groupBy(prior, stateKey);
  const todo = [];
  const reused = new Map();
  for (const state of states) {
    const records = byKey.get(stateKey(state)) ?? [];
    if (passesAll(state, records)) reused.set(state.index, records);
    else todo.push(state);
  }
  return { todo, reused };
}
