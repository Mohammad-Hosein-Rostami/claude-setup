// Purpose: count lands, first-try proofs and fixes after land for the tick's report line and `board trust`.
// Exports: jobPieces(plan), trustCounts(options).
// Invariants: pure functions of their arguments.
//   A ladder move with `found` (a `layer` event, `board ladder --move --found`) counts as one fix after land of that finder,
//   in the job whose slug is its run or that has a piece with that id.
import { pieceBranch } from './tick-features.mjs';
import { FOUND, UNKNOWN_FOUND } from './trust-log.mjs';

/** @import { readPlan } from './tick-plan.mjs' */

/**
 * Keeps the piece facts the trust view and tick need, in plan order.
 * @param {ReturnType<typeof readPlan>} plan the checked plan
 * @returns {{ id: string, hasProof: boolean, branch?: string }[]} the pieces, omitting the default branch
 */
export function jobPieces(plan) {
  return plan.pieces.map((piece) => ({
    id: piece.id,
    hasProof: (piece.proof?.length ?? 0) + (piece.guard?.length ?? 0) > 0,
    ...(typeof piece.branch === 'string' && { branch: piece.branch }),
  }));
}

const isFix = (event) => event.kind === 'fix';

/** Matches a ladder move to its job, which may hold the run as a piece (plan ladder). */
function isMoveOf(event, job, pieces) {
  return event.kind === 'layer' && event.stage !== 'start' && event.found !== undefined
    && (event.run === job || pieces.some((piece) => piece.id === event.run));
}

function countFixes(events, job, pieces) {
  const fixes = { all: 0, owner: 0, tess: 0, codex: 0, other: 0, unknown: 0 };
  for (const event of events) {
    const isFixOfJob = isFix(event) && event.job === job;
    if (!isFixOfJob && !isMoveOf(event, job, pieces)) continue;
    const found = FOUND.includes(event.found) ? event.found : UNKNOWN_FOUND;
    fixes.all += 1;
    fixes[found] += 1;
  }
  return fixes;
}

/**
 * Counts lands, proofs at their landed shas and fixes for one job without changing its inputs.
 * Ladder moves with a `found` count as fixes after land.
 * @param {{ job: string | null, pieces: ReturnType<typeof jobPieces>, entries: object[], events: object[], isPending: boolean }} options
 *   The job, its pieces, lands in ledger order, events in log order and whether missing results are still pending.
 * @returns the piece totals and fix counts for the trust view and tick
 */
export function trustCounts({ job, pieces, entries, events, isPending }) {
  const counts = { total: pieces.length, landed: 0, proved: 0, firstTry: 0, vacuous: 0, failed: 0, pending: 0, unproved: 0 };
  for (const piece of pieces) {
    const branch = pieceBranch(piece);
    const land = entries.findLast((entry) => entry.branch === branch);
    if (land === undefined) continue;
    counts.landed += 1;
    if (piece.hasProof !== true) continue;
    const results = events.filter((event) => event.kind === 'proof' && event.job === job && event.piece === piece.id && event.sha === land.to);
    const verdict = results[0]?.verdict;
    counts.proved += 1;
    counts.firstTry += Number(verdict === 'pass' || verdict === 'vacuous');
    counts.vacuous += Number(verdict === 'vacuous');
    counts.failed += Number(results.some((event) => event.verdict === 'fail'));
    if (results.length === 0) counts[isPending ? 'pending' : 'unproved'] += 1;
  }
  return { ...counts, fixes: countFixes(events, job, pieces) };
}
