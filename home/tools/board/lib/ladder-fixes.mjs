// Purpose: the fixes counted against the ladder's attempts, and the settle window and keys the ladder facts share.
// Exports: SETTLE_MS, newestFirst(a, b), pieceKey(job, id), attributeFixes(attempts, fixes, planPieces) -> number.
// Invariants: no I/O; attributeFixes changes the attempts it is given (verdict, owner, settlesInMs, openReason, fixes) and
//   returns the fixes it could not match.
import { FOUND } from './trust-log.mjs';

/** Settling and file-based fix attribution window in milliseconds. */
export const SETTLE_MS = 72 * 60 * 60 * 1000;

export const pieceKey = (job, id) => (typeof job === 'string' && typeof id === 'string' ? JSON.stringify([job, id]) : null);
export const newestFirst = (a, b) => Date.parse(b.at) - Date.parse(a.at);

function findOverlappingAttempt(lands, files, fixTime) {
  const fixFiles = new Set(files);
  return lands.find(({ at, files: landedFiles }) => {
    const age = fixTime - Date.parse(at);
    return age > 0 && age <= SETTLE_MS && landedFiles.some((file) => fixFiles.has(file));
  })?.attempt;
}

export function attributeFixes(attempts, fixes, planPieces) {
  const lastByRun = new Map(attempts.filter(({ next }) => next === null).map((attempt) => [attempt.run, attempt]));
  const lands = attempts.flatMap((attempt) => attempt.lands.filter(({ files }) => files !== null)
    .map(({ at, files }) => ({ at, files, attempt }))).sort(newestFirst);
  let unattributed = 0;
  for (const { job, piece, proofOf, found, at } of fixes) {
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
    const isOwner = found === 'owner';
    attempt.verdict = 'fail';
    attempt.owner ||= isOwner;
    attempt.settlesInMs = 0;
    attempt.openReason = null;
    attempt.fixes.all += 1;
    attempt.fixes.owner += Number(isOwner);
  }
  return unattributed;
}
