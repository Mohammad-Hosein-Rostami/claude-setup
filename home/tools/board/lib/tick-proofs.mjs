// Purpose: the proof facts of each job's landed pieces in `board tick`, including their ladder run (trust-log.mjs runOf),
//   its current layer and whether it moved up after a failed proof. At layer 1, each fact carries its spot check state
//   (ladder-spot.mjs spotState).
// Exports: readTrustLog(repoDir), fixIdOf(root, round), proofsOf(plan, entries, events, marks), isProofOpen(proof).
// Invariants: pure apart from readTrustLog's read, which never throws.
//   A fix event counts only when its piece and proofOf are both valid names.
//   A fail whose run moved up after it is closed like one with a fix (plan ladder).
//   A fix id is at most MAX_NAME_CHARS (a cut root with 6 hex of its sha-256); a failed proof whose fix id is a piece of the job's plan counts as fixed.
//   A layer-1 pass or vacuous result stays open while its spot check is undrawn or pending (plan final-round fr-spothold).
import { createHash } from 'node:crypto';
import { spotState } from './ladder-spot.mjs';
import { pieceBranch } from './tick-features.mjs';
import { MAX_NAME_CHARS, isName } from './tick-plan.mjs';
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

const HASH_CHARS = 6; // hex of the root's sha-256 that keeps two cut roots apart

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

/**
 * Gets the id of the fix piece for a failed proof: `<root>-f<round>`, with a root too long for it cut and given 6 hex of its sha-256.
 * @param {string} root the first piece of the fix chain (a valid name)
 * @param {number} round the fix round, from 1
 * @returns {string} an id of at most MAX_NAME_CHARS characters that is a valid name. Never throws.
 */
export function fixIdOf(root, round) {
  const suffix = `-f${round}`;
  const id = `${root}${suffix}`;
  if (id.length <= MAX_NAME_CHARS) return id;
  const hash = createHash('sha256').update(root).digest('hex').slice(0, HASH_CHARS);
  return `${root.slice(0, MAX_NAME_CHARS - suffix.length - HASH_CHARS - 1)}-${hash}${suffix}`;
}

/** A fix piece start --fix added to the job (the added file, lib/added-pieces.mjs) stands for its fix event when that trust record was not written (plan followups-1 Decision 8). */
function planFix(plan, proofOf, id, sha) {
  return plan.pieces.some((each) => each.id === id) ? { piece: id, proofOf, sha } : null;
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
 * @param {Record<string, object>} [marks] tess's marks of the job by feature (tick-marks.mjs readMarks), {} by default
 * @returns {{ piece: string, feature: string, files: string[], sha: string, base: string, record: object | null,
 *   fix: object | null, root: string, round: number, run: string | null, layer: number | null,
 *   movedAfter: boolean, spot: string | null }[]} the proof facts; `spot` is ladder-spot.mjs spotState of a layer-1 run, else null.
 *   Never throws.
 */
export function proofsOf(plan, entries, events, marks = {}) {
  const fixes = events.filter((event) => event.kind === 'fix' && event.job === plan.job && isName(event.piece) && isName(event.proofOf));
  return plan.pieces.filter(hasProof).flatMap((piece) => {
    const land = entries.findLast((entry) => entry.branch === pieceBranch(piece));
    if (land === undefined) return [];
    const root = rootOf(fixes, piece.id);
    const round = 1 + fixes.filter((fix) => rootOf(fixes, fix.proofOf) === root).length;
    const fix = fixes.findLast((each) => each.proofOf === piece.id && each.sha === land.to) ?? planFix(plan, piece.id, fixIdOf(root, round), land.to);
    const record = latestProof(events, plan.job, piece.id, land.to);
    const run = runOf(events, { job: plan.job, piece: piece.id });
    const layer = run === null ? null : currentLayer(events, run)?.layer ?? null;
    return [{
      piece: piece.id, feature: piece.feature, files: piece.files, sha: land.to, base: land.from,
      record,
      fix, root, round,
      run, layer,
      movedAfter: isMovedAfter(events, run, record),
      spot: layer === 1 ? spotState(events, run, Object.hasOwn(marks, piece.feature) ? marks[piece.feature] : undefined) : null,
    }];
  });
}

/**
 * Checks whether a landed piece's proof still holds the job open (plan v3 Decision 4).
 * @param {{ record: object | null, fix: object | null, movedAfter: boolean, spot: string | null }} proof the proof's record, fix,
 *   move status and spot check state
 * @returns {boolean} true until a pass or vacuous result (at layer 1, also until its spot check is drawn and, when picked, tess's
 *   verdict is in), or a fail with a fix or with its run moved up after it. Never throws.
 */
export function isProofOpen({ record, fix, movedAfter, spot }) {
  if (record?.kind !== 'proof') return true;
  if (record.verdict === 'fail') return fix === null && !movedAfter;
  if (record.verdict !== 'pass' && record.verdict !== 'vacuous') return true;
  return spot === 'undrawn' || spot === 'pending';
}
