// Purpose: the fixes counted against the ladder's attempts, and the settle window and keys the ladder facts share.
// Exports: SETTLE_MS, newestFirst(a, b), pieceKey(job, id), attributeFixes(attempts, fixes, planPieces, firstLayerAt) -> number.
// Invariants: no I/O; attributeFixes changes the attempts it is given (verdict, owner, settlesInMs, openReason, fixes) and
//   returns the fixes it could not match; a fix older than the trust log's first `layer` event is never counted, not even
//   as unmatched; a spot-found fix weighs like an owner-found one (ADR 0042).
import { FOUND } from './trust-log.mjs';

/** Settling and file-based fix attribution window in milliseconds. */
export const SETTLE_MS = 72 * 60 * 60 * 1000;

/** The map key of a plan piece by job and id, or null when either is not a string. */
export const pieceKey = (job, id) => (typeof job === 'string' && typeof id === 'string' ? JSON.stringify([job, id]) : null);
/** A sort comparator that puts the newest `at` first. */
export const newestFirst = (a, b) => Date.parse(b.at) - Date.parse(a.at);

function findOverlappingAttempt(lands, files, fixTime) {
  const fixFiles = new Set(files);
  return lands.find(({ at, files: landedFiles }) => {
    const age = fixTime - Date.parse(at);
    return age > 0 && age <= SETTLE_MS && landedFiles.some((file) => fixFiles.has(file));
  })?.attempt;
}

/**
 * Fails each attempt that a later fix shows was wrong, so a defect found after a land counts against the attempt that
 * shipped it. Only a fix with a finder in FOUND and no proofOf counts, and none from before the first `layer` event. It goes
 * to its run's last attempt when its job is a run, else to the attempt whose land touched the fixed piece's files at most
 * SETTLE_MS before the fix. `fixes.owner` and `owner` count owner- or spot-found fixes (ADR 0042).
 * @param {object[]} attempts the attempts from finishAttempt; each one a fix matches is changed in place
 * @param {object[]} fixes the trust log's `fix` events
 * @param {Map<string, object>} planPieces the remembered plan pieces by pieceKey
 * @param {number} firstLayerAt the time of the trust log's first `layer` event in milliseconds, or Infinity when there is none
 * @returns {number} the unattributed count: counted fixes whose job is no run and whose piece is in no remembered plan
 */
export function attributeFixes(attempts, fixes, planPieces, firstLayerAt) {
  const lastByRun = new Map(attempts.filter(({ next }) => next === null).map((attempt) => [attempt.run, attempt]));
  const lands = attempts.flatMap((attempt) => attempt.lands.filter(({ files }) => files !== null)
    .map(({ at, files }) => ({ at, files, attempt }))).sort(newestFirst);
  let unattributed = 0;
  for (const { job, piece, proofOf, found, at } of fixes) {
    if (Date.parse(at) < firstLayerAt) continue;
    if (!FOUND.includes(found) || typeof proofOf === 'string') continue;
    let attempt = lastByRun.get(job);
    if (attempt === undefined) {
      const planned = planPieces.get(pieceKey(job, piece));
      if (planned === undefined) {
        unattributed += 1;
        continue;
      }
      attempt = findOverlappingAttempt(lands, planned.files, Date.parse(at));
    }
    if (attempt === undefined) continue;
    const isOwner = found === 'owner' || found === 'spot';
    attempt.verdict = 'fail';
    attempt.owner ||= isOwner;
    attempt.settlesInMs = 0;
    attempt.openReason = null;
    attempt.fixes.all += 1;
    attempt.fixes.owner += Number(isOwner);
  }
  return unattributed;
}
