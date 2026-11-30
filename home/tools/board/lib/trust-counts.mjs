// Purpose: count lands, first-try proofs and fixes after land for the tick's report line and `board trust`.
// Exports: jobPieces(plan), trustCounts(options).
// Invariants: pure functions of their arguments.
//   A ladder move with `found` (a `layer` event, `board ladder --move --found`) counts as one fix after land of that finder,
//   in the job whose slug is its run; only when its run is no known job's slug (the `jobs` option) does it count in a job that
//   has a piece with that id.
//   A fix or move whose `found` is NO_DEFECT (`start --fix --found none`: new work or a planned follow-up) counts only in
//   `fixes.noDefect`, never in `fixes.all`.
//   A landed piece with a guard and no proof (`isGuardOnly`) counts only in `guardOnly`, outside the first-try share. A piece with
//   no `isGuardOnly` field (a job event saved before it existed) counts in `guardOnly` when it has a proof or guard (`hasProof`):
//   its record cannot tell a proof from a guard, so it is never a pass. `firstTry` counts a first result of pass only; a vacuous
//   one counts in `vacuous` and `proved`. Each first-try pass counts once by its strength in `strong`, `weak` or `ungraded` (no
//   strength or an unknown one: events written before plan final-round), so strong + weak + ungraded === firstTry.
import { pieceBranch } from './tick-features.mjs';
import { FOUND, NO_DEFECT, PROOF_STRENGTHS, UNKNOWN_FOUND } from './trust-log.mjs';

/** @import { readPlan } from './tick-plan.mjs' */

/**
 * Keeps the piece facts the trust view and tick need, in plan order.
 * @param {ReturnType<typeof readPlan>} plan the checked plan
 * @returns {{ id: string, feature: string, hasProof: boolean, isGuardOnly: boolean, branch?: string }[]} the pieces, omitting the default branch
 */
export function jobPieces(plan) {
  return plan.pieces.map((piece) => ({
    id: piece.id,
    feature: piece.feature,
    hasProof: (piece.proof?.length ?? 0) + (piece.guard?.length ?? 0) > 0,
    isGuardOnly: (piece.proof?.length ?? 0) === 0 && (piece.guard?.length ?? 0) > 0,
    ...(typeof piece.branch === 'string' && { branch: piece.branch }),
  }));
}

const isFix = (event) => event.kind === 'fix';

/** Matches a ladder move to its job; a run that is another known job's slug counts only in that job. */
function isMoveOf(event, job, pieces, jobs) {
  return event.kind === 'layer' && event.stage !== 'start' && event.found !== undefined
    && (event.run === job || (!jobs.includes(event.run) && pieces.some((piece) => piece.id === event.run)));
}

function countFixes(events, job, pieces, jobs) {
  const fixes = { all: 0, owner: 0, tess: 0, spot: 0, codex: 0, other: 0, unknown: 0, noDefect: 0 };
  for (const event of events) {
    const isFixOfJob = isFix(event) && event.job === job;
    if (!isFixOfJob && !isMoveOf(event, job, pieces, jobs)) continue;
    if (event.found === NO_DEFECT) {
      fixes.noDefect += 1;
      continue;
    }
    const found = FOUND.includes(event.found) ? event.found : UNKNOWN_FOUND;
    fixes.all += 1;
    fixes[found] += 1;
  }
  return fixes;
}

/**
 * Counts lands, proofs at their landed shas and fixes for one job without changing its inputs.
 * Ladder moves with a `found` count as fixes after land.
 * @param {{ job: string | null, pieces: ReturnType<typeof jobPieces>, entries: object[], events: object[], isPending: boolean, jobs?: string[] }} options
 *   The job, its pieces, lands in ledger order, events in log order and whether missing results are still pending.
 *   `jobs` holds the slugs of every job the caller knows (default none: then a move counts in its slug's job and in any job
 *   with a piece of that id, as before).
 * @returns the piece totals and fix counts for the trust view and tick
 */
export function trustCounts({ job, pieces, entries, events, isPending, jobs = [] }) {
  const counts = { total: pieces.length, landed: 0, proved: 0, firstTry: 0, strong: 0, weak: 0, ungraded: 0, vacuous: 0, failed: 0, pending: 0, unproved: 0, guardOnly: 0 };
  for (const piece of pieces) {
    const branch = pieceBranch(piece);
    const land = entries.findLast((entry) => entry.branch === branch);
    if (land === undefined) continue;
    counts.landed += 1;
    if (piece.isGuardOnly === true || (piece.isGuardOnly === undefined && piece.hasProof === true)) {
      counts.guardOnly += 1;
      continue;
    }
    if (piece.hasProof !== true) continue;
    const results = events.filter((event) => event.kind === 'proof' && event.job === job && event.piece === piece.id && event.sha === land.to);
    const first = results[0];
    const isPass = first?.verdict === 'pass';
    counts.proved += 1;
    counts.firstTry += Number(isPass);
    if (isPass) counts[PROOF_STRENGTHS.includes(first.strength) ? first.strength : 'ungraded'] += 1;
    counts.vacuous += Number(first?.verdict === 'vacuous');
    counts.failed += Number(results.some((event) => event.verdict === 'fail'));
    if (results.length === 0) counts[isPending ? 'pending' : 'unproved'] += 1;
  }
  return { ...counts, fixes: countFixes(events, job, pieces, jobs) };
}
