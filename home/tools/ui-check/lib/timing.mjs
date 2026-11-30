// Purpose: the run clock - how many milliseconds each page phase took, and the one `time:` line `run` prints from it.
// Exports: PHASES, startClock, stopClock, timed, formatTiming. Invariants: one active clock at a time, because `run` and its self-test call
// executeBatch one after another, never at once; without an active clock `timed` only runs its function; states that run in parallel add
// into the same clock, so the phase sums can exceed the wall time.

export const PHASES = ['load', 'idle', 'settle', 'marker', 'frames', 'steps', 'freeze', 'audit', 'screenshot', 'focus', 'capture', 'elements', 'pixels'];

let active = null; // the clock of the batch running now (see header)

/**
 * Make a new clock active; later `timed` calls add their milliseconds to it.
 * @returns {Record<string, number>} the new clock: milliseconds per phase name
 */
export function startClock() {
  active = {};
  return active;
}

/** Make no clock active, so `timed` records nothing again. */
export function stopClock() {
  active = null;
}

/**
 * Run `fn` and add its elapsed milliseconds to the active clock under `phase`; with no active clock, only run `fn`.
 * @param {string} phase one of PHASES
 * @param {() => Promise<T>} fn the work to time
 * @returns {Promise<T>} what `fn` returns
 * @throws whatever `fn` throws, unchanged; its time is still added
 * @template T
 */
export async function timed(phase, fn) {
  const clock = active; // the clock active when the phase starts gets its time, even if a later stopClock runs first
  const started = Date.now();
  try {
    return await fn();
  } finally {
    if (clock) clock[phase] = (clock[phase] ?? 0) + Date.now() - started;
  }
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

/**
 * The `time:` line of a run: the wall time, each phase above 0 ms in PHASES order, and the self-test time when there is one.
 * @param {{wallMs: number, phases: Record<string, number>, selfTestMs?: number}} timing milliseconds of the run
 * @returns {string} e.g. `time: wall 2.5s; load 1.0s, settle 1.5s; self-test 0.4s (phase sums add up parallel work)`
 */
export function formatTiming({ wallMs, phases, selfTestMs }) {
  const spent = PHASES.filter((phase) => phases[phase] > 0).map((phase) => `${phase} ${seconds(phases[phase])}`);
  const parts = [`time: wall ${seconds(wallMs)}`, ...(spent.length > 0 ? [spent.join(', ')] : []), ...(typeof selfTestMs === 'number' ? [`self-test ${seconds(selfTestMs)}`] : [])];
  return `${parts.join('; ')} (phase sums add up parallel work)`;
}
