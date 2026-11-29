// Purpose: the proof facts of each job's landed pieces in `board tick`, including their ladder run (trust-log.mjs runOf),
//   its current layer and whether it moved up after a failed proof.
// Exports: readTrustLog(repoDir), proofsOf(plan, entries, events), isProofOpen(proof).
// Invariants: pure apart from readTrustLog's read, which never throws.
//   A fix event counts only when its piece and proofOf are both valid names.
//   A fail whose run moved up after it is closed like one with a fix (plan ladder).
import { pieceBranch } from './tick-features.mjs';
import { isName } from './tick-plan.mjs';
import { currentLayer, latestProof, readTrust, runOf } from './trust-log.mjs';

/**
 * Reads the repository's trust log for the tick.
 * @param {string} repoDir any folder of the repository
 * @returns {{ events: object[], skipped: number, problem: string | null }} the log and any read problem. Never throws.
 */
export function readTrustLog(repoDir) {
  try {
    const { events, unreadable } = readTrust(repoDir);
    return { events, skipped: unreadable, problem: null };
  } catch (error) {
    // Keep main and the lanes visible when the tick shows `proof unknown`.
    return { events: [], skipped: 0, problem: error.message.split('\n')[0] };
  }
}

const hasProof = (piece) => (piece.proof?.length ?? 0) + (piece.guard?.length ?? 0) > 0;

/** Finds the first piece of a fix chain so P, P-f1 and P-f2 count rounds together (plan v3 Decision 3). */
function rootOf(fixes, piece) {
  const seen = new Set();
  let current = piece;
  while (!seen.has(current)) { // A hand-edited log can contain a loop.
    seen.add(current);
    const fix = fixes.find((event) => event.piece === current);
    if (fix === undefined) break;
    current = fix.proofOf;
  }
  return current;
}

/** Whether the run moved up (a `layer` event other than its start) after this failed proof record: the move replaces its fix. */
function isMovedAfter(events, run, record) {
  if (run === null || record?.kind !== 'proof' || record.verdict !== 'fail') return false;
  const failedAt = Date.parse(record.at);
  return events.some((event) => event.kind === 'layer' && event.run === run
    && event.stage !== 'start' && Date.parse(event.at) > failedAt);
}

/**
 * Gets the proof facts in plan order, using each piece's newest land so an earlier proof cannot count for a later land.
 * @param {object} plan tick-plan.mjs readPlan's result
 * @param {{ branch: string, from: string, to: string }[]} entries the job's lands in ledger order
 * @param {object[]} events the parsed trust events in log order
 * @returns {{ piece: string, feature: string, files: string[], sha: string, base: string, record: object | null,
 *   fix: object | null, root: string, round: number, run: string | null, layer: number | null,
 *   movedAfter: boolean }[]} the proof facts. Never throws.
 */
export function proofsOf(plan, entries, events) {
  const fixes = events.filter((event) => event.kind === 'fix' && event.job === plan.job && isName(event.piece) && isName(event.proofOf));
  return plan.pieces.filter(hasProof).flatMap((piece) => {
    const land = entries.findLast((entry) => entry.branch === pieceBranch(piece));
    if (land === undefined) return [];
    const root = rootOf(fixes, piece.id);
    const record = latestProof(events, plan.job, piece.id, land.to);
    const run = runOf(events, { job: plan.job, piece: piece.id });
    return [{
      piece: piece.id, feature: piece.feature, files: piece.files, sha: land.to, base: land.from,
      record,
      fix: fixes.findLast((fix) => fix.proofOf === piece.id && fix.sha === land.to) ?? null,
      root, round: 1 + fixes.filter((fix) => rootOf(fixes, fix.proofOf) === root).length,
      run, layer: run === null ? null : currentLayer(events, run)?.layer ?? null,
      movedAfter: isMovedAfter(events, run, record),
    }];
  });
}

/**
 * Checks whether a landed piece's proof still holds the job open (plan v3 Decision 4).
 * @param {{ record: object | null, fix: object | null, movedAfter: boolean }} proof the proof's record, fix and move status
 * @returns {boolean} true until a pass, a vacuous result, or a fail with a fix or with its run moved up after it. Never throws.
 */
export function isProofOpen({ record, fix, movedAfter }) {
  if (record?.kind !== 'proof') return true;
  if (record.verdict === 'fail') return fix === null && !movedAfter;
  return record.verdict !== 'pass' && record.verdict !== 'vacuous';
}
