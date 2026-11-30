// Purpose: the proof counts of `board peers` (peers.mjs): over the landed pieces that have a proof or guard, how many proofs are
//   pending, running or stale, and which failed.
// Exports: readProofs(repo, plans, entries, now) -> { proofs, isTrustUnreadable }.
// Invariants: reads the trust log only and never throws past a read problem: with no ledger entries proofs is null, with a trust
//   log that cannot be read proofs is null and isTrustUnreadable is true.
import { pieceBranch } from './tick-features.mjs';
import { landsOfPlan } from './tick-jobs.mjs';
import { short } from './tick-lines.mjs';
import { PROOF_STALE_MS, readTrust, latestProof } from './trust-log.mjs';

function countProof(proofs, event, now) {
  if (event === null) proofs.pending += 1;
  else if (event.kind === 'proof-start') proofs[now - Date.parse(event.at) < PROOF_STALE_MS ? 'running' : 'stale'] += 1;
  else if (event.kind === 'proof' && event.verdict === 'fail') proofs.failed.push(`${event.piece}@${short(event.sha)}`);
}

/**
 * The proof counts of the landed pieces of the plans.
 * @param {{ dir: string }} repo the open repository
 * @param {object[]} plans the remembered plans
 * @param {object[] | null} entries the land ledger's entries, null when the ledger cannot be read
 * @param {number} now the time in ms that tells a running proof from a stale one
 * @returns {{ proofs: object | null, isTrustUnreadable: boolean }} the counts, null when they cannot be had
 */
export function readProofs(repo, plans, entries, now) {
  if (entries === null) return { proofs: null, isTrustUnreadable: false };
  let trust;
  try {
    trust = readTrust(repo.dir);
  } catch {
    return { proofs: null, isTrustUnreadable: true };
  }
  const proofs = { pending: 0, running: 0, stale: 0, failed: [], unreadable: trust.unreadable };
  for (const plan of plans) {
    const pieces = plan.pieces.filter((piece) => piece.proof?.length || piece.guard?.length);
    if (pieces.length === 0) continue;
    const lands = landsOfPlan(repo, plan, entries);
    for (const piece of pieces) {
      const branch = pieceBranch(piece);
      const land = lands.findLast((entry) => entry.branch === branch);
      if (land === undefined) continue;
      countProof(proofs, latestProof(trust.events, plan.job, piece.id, land.to), now);
    }
  }
  return { proofs, isTrustUnreadable: false };
}
