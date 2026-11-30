// Purpose: the spot check of layer-1 runs: the rate, the draw, the state of a draw against tess's mark, and the two
//   `board ladder` forms (`--spot`, `--spot-rate`) that write them. A run whose first proof was weak, vacuous or ungraded is always
//   picked while the rate is above 0; the rest are picked 1 in the rate.
// Exports: SPOT_DEFAULT_RATE, MAX_SPOT_RATE, WEAK_PROOF, spotRate(events), spotRateText(rate), firstDraw(events, run),
//   spotState(events, run, mark), recordSpotRate(repo, rate, why, env), recordSpotFound(repo, found, env), drawSpot(repo, run, env),
//   applySpots(attempts, events, repo, env), runSpot(repo, run, hasLanded, env), runSpotRate(repo, rate, why, env).
// Invariants: one append per draw or rate change, no lock. The run's first `spot` line in file order is its draw, so two draws at
//   once print the same one. Never prints: runSpot and runSpotRate return their lines raw, and the caller prints each through
//   `clean`. A marks file that cannot be read is no mark, so the run stays pending, never clean. A `spot-found` line is permanent: a
//   later `ok` mark never clears it.
import { randomInt } from 'node:crypto';
import { UsageError } from '../../git-tidy/lib/git.mjs';
import { readMarks } from './tick-marks.mjs';
import { appendTrust, currentLayer, readTrust } from './trust-log.mjs';

/** The spot check's default rate: 1 in N layer-1 runs; 0 = off. */
export const SPOT_DEFAULT_RATE = 3;
/** The highest rate `board ladder --spot-rate` takes: 1 in N layer-1 runs; 0 = off. */
export const MAX_SPOT_RATE = 10;
/** The why of a draw picked because the run's first proof was weak, vacuous or ungraded. */
export const WEAK_PROOF = 'weak proof';

const isDrawOf = (event, run) => event.kind === 'spot' && event.run === run;
const isFoundAfter = (events, run, draw) => events.some((event) => event.kind === 'spot-found' && event.run === run
  && Date.parse(event.at) >= Date.parse(draw.at));
const isRate = (rate) => Number.isInteger(rate) && rate >= 0 && rate <= MAX_SPOT_RATE;

/**
 * The spot rate in force: the newest `spot-rate` event with a rate of 0 to MAX_SPOT_RATE, else the default.
 * @param {object[]} events readTrust's events, in file order
 * @returns {{ rate: number, why: string | null, at: string | null }} `at` and `why` null for the default (or an event with no why)
 */
export function spotRate(events) {
  const event = events.findLast((each) => each.kind === 'spot-rate' && isRate(each.rate));
  if (event === undefined) return { rate: SPOT_DEFAULT_RATE, why: null, at: null };
  return { rate: event.rate, why: typeof event.why === 'string' ? event.why : null, at: event.at };
}

/** The rate as the ladder prints it: `off`, `every layer-1 run` or `1 in N`. */
export function spotRateText(rate) {
  if (rate === 0) return 'off';
  return rate === 1 ? 'every layer-1 run' : `1 in ${rate}`;
}

/**
 * The run's draw: its first `spot` event in file order, so two draws at once agree.
 * @param {object[]} events readTrust's events, in file order
 * @param {string} run the run id
 * @returns {object | null} the event, or null when the run has none
 */
export function firstDraw(events, run) {
  return events.find((event) => isDrawOf(event, run)) ?? null;
}

/**
 * Where a run stands in its spot check. The time compared is `mark.at` (when tess was started), not `done.at`.
 * @param {object[]} events readTrust's events, in file order
 * @param {string} run the run id
 * @param {{ at: string, done?: { verdict: string } } | null | undefined} mark tess's mark of the run's feature, if any
 * @returns {'undrawn' | 'not picked' | 'pending' | 'clean' | 'found'} `found` for a `spot-found` line after the draw or the mark's
 *   must-fix; pending until a mark started at or after the draw has a verdict
 */
export function spotState(events, run, mark) {
  const draw = firstDraw(events, run);
  if (draw === null) return 'undrawn';
  if (draw.picked !== true) return 'not picked';
  // board done --verdict must-fix writes the spot-found line; the mark can be replaced by a later ok, so a later ok never clears it
  if (isFoundAfter(events, run, draw)) return 'found';
  if (mark?.done === undefined || Date.parse(mark.at) < Date.parse(draw.at)) return 'pending';
  return mark.done.verdict === 'ok' ? 'clean' : 'found';
}

/**
 * Appends the new spot rate.
 * @param {{ dir: string }} repo the open repository
 * @param {number} rate a whole number from 0 to MAX_SPOT_RATE
 * @param {string | null} [why] the owner's words
 * @param {Record<string, string | undefined>} [env] HOME
 * @returns {boolean} true when the line was written (appendTrust never throws)
 */
export function recordSpotRate(repo, rate, why = null, env = process.env) {
  return appendTrust(repo.dir, { kind: 'spot-rate', rate, why }, env);
}

/** The trust log's events, or null when it cannot be read. */
function readEvents(repo, env) {
  try {
    return readTrust(repo.dir, env).events;
  } catch {
    // The callers say that the draw was not written or that the log cannot be read; a log that cannot be read is never a draw.
    return null;
  }
}

/**
 * Records a spot check's must-fix: one `spot-found` line for each picked spot run of the feature. The mark of the feature can be
 * replaced by a later `ok`, the trust log is append-only, so `spotState` reads `found` from these lines first.
 * @param {{ dir: string }} repo the open repository
 * @param {{ job: string, feature: string, sha: string, plan: { pieces: { id: string, feature?: string }[] } | null }} found the
 *   must-fix: the plan is the job's remembered one, or null
 * @param {Record<string, string | undefined>} [env] HOME
 * @returns {boolean} false when the trust log cannot be read or a line was not written; true when all were, or no run was picked
 */
export function recordSpotFound(repo, { job, feature, sha, plan }, env = process.env) {
  const events = readEvents(repo, env);
  if (events === null) return false;
  // A fix piece's feature is named by its fix id (start-fix.mjs), so with no plan the feature id is the run.
  const runs = plan === null ? [feature] : plan.pieces.filter((piece) => piece.feature === feature).map((piece) => piece.id);
  return runs
    .filter((run) => firstDraw(events, run)?.picked === true)
    .every((run) => appendTrust(repo.dir, { kind: 'spot-found', run, job, feature, sha }, env));
}

/**
 * The run's draw: its first recorded one, else a new draw, appended and read back. A new draw picks the run always when its first
 * proof was weak, vacuous or ungraded and the rate is above 0, else 1 in the rate.
 * @param {{ dir: string }} repo the open repository
 * @param {string} run the run id
 * @param {Record<string, string | undefined>} [env] HOME
 * @returns {{ draw: object | null, isNew: boolean }} draw null when the log cannot be read or written; isNew true only when this
 *   call wrote the draw (with two draws at once neither caller can tell whose line came first, so both say not new)
 */
export function drawSpot(repo, run, env = process.env) {
  const before = readEvents(repo, env);
  if (before === null) return { draw: null, isNew: false };
  const existing = firstDraw(before, run);
  if (existing !== null) return { draw: existing, isNew: false };
  const { rate } = spotRate(before);
  // The run's first proof event stands (a later re-run never clears it); a proof with no strength was written before strengths
  // were graded, so it reads as ungraded, hence weak.
  const proof = before.find((event) => event.kind === 'proof' && event.piece === run);
  const isWeak = proof !== undefined && (proof.verdict !== 'pass' || proof.strength !== 'strong');
  const picked = rate > 0 && (isWeak || randomInt(rate) === 0);
  const draw = { kind: 'spot', run, picked, rate, ...(picked && isWeak && { why: WEAK_PROOF }) };
  if (!appendTrust(repo.dir, draw, env)) return { draw: null, isNew: false };
  const after = readEvents(repo, env);
  if (after === null) return { draw: null, isNew: false };
  return { draw: firstDraw(after, run), isNew: after.filter((event) => isDrawOf(event, run)).length === 1 };
}

/** The mark of the run's own piece, or null when the piece is missing or its marks file is bad. */
function markOf(repo, piece, env) {
  if (piece === undefined) return null;
  try {
    const marks = readMarks(repo, piece.job, env);
    const key = piece.feature ?? piece.id;
    return Object.hasOwn(marks, key) ? marks[key] : null;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    // A marks file that does not parse says nothing of tess: the run stays pending, never clean.
    return null;
  }
}

const isSpotCandidate = (attempt) => attempt.layer === 1 && attempt.next === null
  && (attempt.verdict === 'pass' || attempt.verdict === 'unproved');

/**
 * Applies the spot check to each last layer-1 attempt that would be pass or unproved. It changes the attempts in place: an
 * undrawn or pending one becomes open, a found one fails (owner-found), a clean one gets `checked: true`.
 * @param {object[]} attempts the attempts from finishAttempt, after attributeFixes
 * @param {object[]} events readTrust's events, in file order
 * @param {{ dir: string }} repo the open repository
 * @param {Record<string, string | undefined>} env HOME
 * @returns {void}
 * @throws {Error} an unexpected marks reader failure (a UsageError is read as no mark)
 */
export function applySpots(attempts, events, repo, env) {
  for (const attempt of attempts.filter(isSpotCandidate)) {
    const piece = attempt.pieces.find((each) => each.id === attempt.run);
    switch (spotState(events, attempt.run, markOf(repo, piece, env))) {
      case 'undrawn':
        attempt.verdict = 'open';
        attempt.openReason = `spot not drawn: run board ladder --spot ${attempt.run}`;
        break;
      case 'pending':
        attempt.verdict = 'open';
        attempt.openReason = 'spot check pending';
        break;
      case 'found':
        attempt.verdict = 'fail';
        attempt.owner = true;
        attempt.settlesInMs = 0;
        attempt.openReason = null;
        break;
      case 'clean':
        attempt.checked = true;
        break;
      case 'not picked':
        break;
    }
  }
}

const refused = (run, why) => ({ code: 1, lines: [`spot ${run} refused: ${why}`] });

/**
 * `board ladder --spot <run>`: draws the run's spot check once and tells its result.
 * @param {{ dir: string }} repo the open repository
 * @param {string} run the run id
 * @param {(repo: object, run: string) => boolean} hasLanded ladder.mjs's check that something of the run has landed
 * @param {Record<string, string | undefined>} [env] HOME
 * @returns {{ code: number, lines: string[] }} the exit code and its lines, raw: the caller prints each through `clean`
 * @throws {Error} what hasLanded throws
 */
export function runSpot(repo, run, hasLanded, env = process.env) {
  const events = readEvents(repo, env);
  if (events === null) return refused(run, 'the trust log cannot be read');
  if (currentLayer(events, run)?.layer !== 1) return refused(run, 'only a layer-1 run gets a spot check');
  if (!hasLanded(repo, run)) return refused(run, 'nothing of it has landed yet');
  const { draw } = drawSpot(repo, run, env);
  if (draw === null) return { code: 1, lines: [`spot ${run}: the draw was not written (the trust log cannot be written)`] };
  if (draw.picked === true && draw.why === WEAK_PROOF) {
    return { code: 0, lines: [`spot ${run}: picked (weak proof): a tess review of the run's feature is due`] };
  }
  if (draw.picked === true) {
    return { code: 0, lines: [`spot ${run}: picked (1 in ${draw.rate}): a tess review of the run's feature is due`] };
  }
  const rateText = draw.rate === 0 ? 'spot checks off' : `1 in ${draw.rate}`;
  return { code: 0, lines: [`spot ${run}: not picked (${rateText})`] };
}

/**
 * `board ladder --spot-rate <n>`: records the new rate.
 * @param {{ dir: string }} repo the open repository
 * @param {number} rate a whole number from 0 to MAX_SPOT_RATE
 * @param {string | null} why the owner's words
 * @param {Record<string, string | undefined>} [env] HOME
 * @returns {{ code: number, lines: string[] }} the exit code and its lines, raw: the caller prints each through `clean`
 */
export function runSpotRate(repo, rate, why, env = process.env) {
  if (!recordSpotRate(repo, rate, why, env)) {
    return { code: 1, lines: ['spot checks: the rate was not written (the trust log cannot be written)'] };
  }
  return { code: 0, lines: [`spot checks: ${spotRateText(rate)}`] };
}
