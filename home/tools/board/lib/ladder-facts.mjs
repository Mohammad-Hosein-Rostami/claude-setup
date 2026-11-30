// Purpose: Read the facts behind the `board ladder` view.
// Exports: SETTLE_MS (re-exported from ladder-fixes.mjs), LAST, AREA_WINDOW, LAYER_NAMES, areaOf(path),
//   attemptPieces(attempt, pieces), firstProofs(events), verdictOf(attempt, proofs, now), ladderFacts(repo, { now, env }).
// Invariants: Reads only the trust log, land ledger, remembered plans, tess marks and git diff-tree, diff, blame
//   and rev-list results. Writes nothing and never prints.
//   A planned repair (trust-counts.mjs repairEvents) joins the fix events before attributeFixes.
//   A fix event gets its `causes` from blameFixes (ladder-cause.mjs) first.
import { UsageError } from '../../git-tidy/lib/git.mjs';
import { readLandEntries } from '../../land/ledger.mjs';
import { readJobPlan } from './added-pieces.mjs';
import { blameFixes } from './ladder-cause.mjs';
import { SETTLE_MS, attributeFixes, newestFirst, pieceKey } from './ladder-fixes.mjs';
import { applySpots, spotRate } from './ladder-spot.mjs';
import { filesOfLand } from './peers.mjs';
import { pieceBranch } from './tick-features.mjs';
import { readJobs } from './tick-jobs.mjs';
import { isName } from './tick-plan.mjs';
import { repairEvents } from './trust-counts.mjs';
import { FOUND, PROOF_STRENGTHS, PROOF_VERDICTS, readTrust } from './trust-log.mjs';

export { SETTLE_MS };

/** Number of settled attempts used for recent layer scores. */
export const LAST = 10;
/** Number of settled attempts used for each area's score. */
export const AREA_WINDOW = 5;
const AREA_DEPTH = 3;
const MAX_LADDER_DIFFS = 60;
const MAX_PIECE_ROUNDS = 5;
/** Display names of the layers the ladder records. */
export const LAYER_NAMES = Object.freeze({ 1: 'fast', 2: 'planned', 3: 'deep' });

/**
 * Groups files by the first three folders so the ladder can score areas.
 * @param {string} path the file path, with either kind of separator
 * @returns {string} the area, or '.' for a root file
 */
export function areaOf(path) {
  const parts = path.replaceAll('\\', '/').split('/').filter(Boolean);
  const folders = parts.slice(0, -1);
  return folders.slice(0, AREA_DEPTH).join('/') || '.';
}

const proofKey = (job, id, sha) => JSON.stringify([job, id, sha]);

function readPlanPieces(repo, env) {
  const pieces = new Map();
  for (const path of readJobs(repo.dir, env).plans) {
    let plan;
    try {
      plan = readJobPlan(path, repo, env);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      // A stale or invalid plan should leave the other plans usable.
      continue;
    }
    for (const piece of plan.pieces) {
      const key = pieceKey(plan.job, piece.id);
      if (!pieces.has(key)) pieces.set(key, { ...piece, job: plan.job });
    }
  }
  return pieces;
}

function openAttempt({ run, layer, at, why }, index, from) {
  return { run, index, layer, startAt: at, endAt: null, from, why: typeof why === 'string' ? why : '', next: null };
}

function applyLayer(attempts, event) {
  // The start and move rules must agree with currentLayer in trust-log.mjs.
  const { layer, stage, at, found } = event;
  if (stage === 'start') {
    if (attempts.length <= 1) attempts[0] = openAttempt(event, 0, null);
    return;
  }
  const current = attempts.at(-1);
  if (current !== undefined && layer > current.layer) {
    current.endAt = at;
    current.next = { stage, found: FOUND.includes(found) ? found : null };
    attempts.push(openAttempt(event, attempts.length, current.layer));
  }
}

function runsOf(events) {
  const runs = new Map();
  for (const event of events) {
    const { kind, run, layer, stage, at } = event;
    if (kind !== 'layer' || typeof run !== 'string' || typeof layer !== 'number' || typeof stage !== 'string') continue;
    if (!runs.has(run)) runs.set(run, { run, firstAt: at, attempts: [] });
    applyLayer(runs.get(run).attempts, event);
  }
  return [...runs.values()].filter(({ attempts }) => attempts.length > 0)
    .sort((a, b) => Date.parse(b.firstAt) - Date.parse(a.firstAt));
}

function newestBy(records, keyOf) {
  const newest = new Map();
  for (const record of records) {
    const key = keyOf(record);
    const previous = newest.get(key);
    if (previous === undefined || newestFirst(record, previous) <= 0) newest.set(key, record);
  }
  return newest;
}

/**
 * The first proof result of each piece at each sha: the ladder scores the first try, so a later rerun never replaces it.
 * @param {object[]} events the trust log's events, in file order
 * @returns {Map<string, { verdict: string, strength: string | null } | null>} by job, piece and sha; null when the first
 *   proof event has no verdict of PROOF_VERDICTS, strength null when it has no strength of PROOF_STRENGTHS (ungraded)
 */
export function firstProofs(events) {
  const results = new Map();
  for (const { kind, job, piece, sha, verdict, strength } of events) {
    if (kind !== 'proof' || typeof job !== 'string' || typeof piece !== 'string' || typeof sha !== 'string') continue;
    const key = proofKey(job, piece, sha);
    if (results.has(key)) continue;
    const isStrength = PROOF_STRENGTHS.includes(strength);
    results.set(key, PROOF_VERDICTS.includes(verdict) ? { verdict, strength: isStrength ? strength : null } : null);
  }
  return results;
}

function summarizePlanPiece(piece) {
  const { job, id, feature, proof } = piece;
  return { job, id, feature, branch: pieceBranch(piece), hasProof: (proof?.length ?? 0) > 0 };
}

function addProofPieces(pieces, planPieces, proofFixes) {
  let piecesUnknown = false;
  for (let round = 0; round < MAX_PIECE_ROUNDS; round += 1) {
    const count = pieces.size;
    // Each round can follow only one more link in the proofOf chain.
    const ids = new Set([...pieces.values()].map(({ id }) => id));
    for (const fix of proofFixes) {
      if (!ids.has(fix.proofOf)) continue;
      const key = pieceKey(fix.job, fix.piece);
      if (pieces.has(key)) continue;
      const planned = planPieces.get(key);
      if (planned === undefined) piecesUnknown = true;
      else pieces.set(key, summarizePlanPiece(planned));
    }
    if (pieces.size === count) break;
  }
  return piecesUnknown;
}

function piecesOf(run, planPieces, { jobs, proofFixes }) {
  const pieces = new Map();
  for (const [key, piece] of planPieces) {
    if (piece.job === run || piece.id === run) pieces.set(key, summarizePlanPiece(piece));
  }
  let piecesUnknown = false;
  if (pieces.size === 0) {
    const recorded = jobs.get(run)?.pieces;
    if (Array.isArray(recorded) && recorded.every((piece) => isName(piece?.id))) {
      for (const piece of recorded) {
        const { id } = piece;
        const hasProof = piece.hasProof === true && piece.isGuardOnly === false;
        pieces.set(pieceKey(run, id), {
          job: run, id, ...(isName(piece.feature) && { feature: piece.feature }), branch: pieceBranch(piece), hasProof,
        });
      }
    } else {
      piecesUnknown = true;
    }
  }
  piecesUnknown = addProofPieces(pieces, planPieces, proofFixes) || piecesUnknown;
  return { pieces: [...pieces.values()], piecesUnknown };
}

function landsOf(pieces, entries, firstAt) {
  const first = Date.parse(firstAt);
  const byBranch = new Map();
  // A ledger entry has one branch even when remembered plans share it.
  for (const piece of pieces) {
    if (!byBranch.has(piece.branch)) byBranch.set(piece.branch, piece);
  }
  const lands = [];
  for (const { branch, from, to, at } of entries) {
    const piece = byBranch.get(branch);
    if (piece === undefined || Date.parse(at) < first) continue;
    lands.push({ piece: piece.id, job: piece.job, branch, from, to, at, files: null });
  }
  return lands;
}

function diffLands(repoDir, lands, remaining) {
  if (remaining === 0) return 0;
  const newest = [...lands].sort(newestFirst).slice(0, remaining);
  for (const land of newest) land.files = filesOfLand(repoDir, land);
  return remaining - newest.length;
}

function piecesAt(pieces, lands, proofs) {
  const byPiece = newestBy(lands, ({ job, piece }) => pieceKey(job, piece));
  return pieces.map((piece) => {
    const landedTo = byPiece.get(pieceKey(piece.job, piece.id))?.to ?? null;
    const firstResult = landedTo === null ? null : proofs.get(proofKey(piece.job, piece.id, landedTo)) ?? null;
    return { ...piece, landedTo, firstResult };
  });
}

// 'proof not run yet' comes last: only it may settle (verdictOf), so a missing land or unknown pieces keep an attempt open.
function openReasonOf({ pieces, piecesUnknown, lands }, landedHere) {
  if (!piecesUnknown && (lands.length === 0 || pieces.some(({ landedTo }) => landedTo === null))) return 'not all landed';
  if (piecesUnknown) return 'pieces unknown';
  if (landedHere.some(({ hasProof, firstResult }) => hasProof && firstResult === null)) return 'proof not run yet';
  return null;
}

/**
 * The verdict of one attempt before late fixes. A move ends it; a first proof that failed at any land fails it; a pass
 * needs every landed piece to have a proof whose first result passed graded strong (ADR 0042), else it is unproved.
 * An attempt whose pieces are known and all landed, open only because a proof has not run yet, settles as unproved once
 * SETTLE_MS has passed since its newest land; a missing land or unknown pieces keep it open however long.
 * @param {{ next: object | null, pieces: object[], piecesUnknown?: boolean, lands: object[] }} attempt the attempt's facts
 * @param {Map<string, object | null>} proofs the first proof results, from firstProofs
 * @param {number} now the clock in milliseconds
 * @returns {{ verdict: 'bounce' | 'fail', owner: boolean } | { verdict: 'fail' } | { verdict: 'open', openReason: string }
 *   | { verdict: 'pass' | 'unproved', settlesInMs: number }} owner for a move whose defect the owner or the spot check found
 */
export function verdictOf(attempt, proofs, now) {
  const { next, pieces, lands } = attempt;
  if (next !== null) {
    return { verdict: next.stage === 'entry' ? 'bounce' : 'fail', owner: next.found === 'owner' || next.found === 'spot' };
  }

  const landedHere = piecesAt(pieces, lands, proofs).filter(({ landedTo }) => landedTo !== null);
  if (lands.some(({ job, piece, to }) => proofs.get(proofKey(job, piece, to))?.verdict === 'fail')) return { verdict: 'fail' };
  const newestLandTime = lands.reduce((latest, { at }) => Math.max(latest, Date.parse(at)), -Infinity);
  const settlesInMs = Math.max(0, SETTLE_MS - (now - newestLandTime));
  const openReason = openReasonOf(attempt, landedHere);
  // Every piece known and landed, a proof still not run once the settle window has passed never checked this build:
  // unproved, not open for ever.
  if (openReason === 'proof not run yet' && settlesInMs === 0) return { verdict: 'unproved', settlesInMs };
  if (openReason !== null) return { verdict: 'open', openReason };
  // A pass must mean a checked behaviour (ADR 0042): no proof, a vacuous one (it passed at base too) or a weak one (a
  // wrong build passes it too) says nothing about this build, so the attempt is unproved rather than pass.
  const isUnproved = landedHere.some(({ hasProof, firstResult }) =>
    !hasProof || firstResult.verdict !== 'pass' || firstResult.strength !== 'strong');
  const verdict = isUnproved ? 'unproved' : 'pass';
  return { verdict, settlesInMs };
}

function filesIn(lands) {
  if (lands.some(({ files }) => files === null)) return null;
  return [...new Set(lands.flatMap(({ files }) => files))].sort();
}

/** A run's own fix piece (id = the run) that never landed belongs only to its first attempt, the one a move ended. */
export function attemptPieces(attempt, pieces) {
  if (attempt.index === 0) return pieces;
  return pieces.filter(({ id, landedTo }) => !(id === attempt.run && landedTo === null));
}

function finishAttempt(attempt, { pieces, piecesUnknown, lands }, proofs, now) {
  const start = Date.parse(attempt.startAt);
  const end = attempt.endAt === null ? Infinity : Date.parse(attempt.endAt);
  const span = lands.filter(({ at }) => {
    const time = Date.parse(at);
    return (attempt.index === 0 || time >= start) && time < end;
  });
  const facts = { ...attempt, pieces: attemptPieces(attempt, pieces), piecesUnknown, lands: span };
  return {
    ...facts, files: filesIn(span), owner: false, settlesInMs: 0, openReason: null, fixes: { all: 0, owner: 0 },
    ...verdictOf(facts, proofs, now),
  };
}

/**
 * Reads the runs, lands, proofs and attributed defects for the ladder view.
 * @param {{ dir: string }} repo the open repository
 * @param {{ now: number, env: Record<string, string | undefined> }} options the clock in milliseconds and reader environment
 * @returns {{ attempts: object[], unreadable: number, skippedLedger: number, unattributed: number, reopenAt: string | null,
 *   pendingFixes: number, spotRate: { rate: number, why: string | null, at: string | null } }}
 * @throws {Error} a trust or ledger read failure, or an unexpected plan reader failure
 */
export function ladderFacts(repo, { now, env }) {
  const { events, unreadable } = readTrust(repo.dir, env);
  const { entries, skipped: skippedLedger } = readLandEntries(repo.dir, env);
  const planPieces = readPlanPieces(repo, env);
  const fixes = events.filter(({ kind }) => kind === 'fix');
  const proofFixes = fixes.filter(({ proofOf }) => typeof proofOf === 'string');
  const proofs = firstProofs(events);
  const jobs = newestBy(events.filter(({ kind }) => kind === 'job'), ({ job }) => job);
  const attempts = [];
  let remaining = MAX_LADDER_DIFFS;
  for (const { run, firstAt, attempts: spans } of runsOf(events)) {
    const { pieces, piecesUnknown } = piecesOf(run, planPieces, { jobs, proofFixes });
    const lands = landsOf(pieces, entries, firstAt);
    remaining = diffLands(repo.dir, lands, remaining);
    const runFacts = { pieces: piecesAt(pieces, lands, proofs), piecesUnknown, lands };
    for (const span of spans) attempts.push(finishAttempt(span, runFacts, proofs, now));
  }
  const blamed = blameFixes(repo.dir, fixes, { planPieces, entries, attempts });
  // Fixes from before the ladder was used belong to no attempt.
  const firstLayerAt = events.filter(({ kind }) => kind === 'layer')
    .reduce((first, { at }) => Math.min(first, Date.parse(at)), Infinity);
  const recorded = [...jobs.values()].flatMap(({ pieces }) => (Array.isArray(pieces) ? pieces : []));
  const repairs = repairEvents([...planPieces.values(), ...recorded], entries);
  const { unattributed, pending: pendingFixes } = attributeFixes(attempts, [...blamed, ...repairs], planPieces, firstLayerAt);
  applySpots(attempts, events, repo, env);
  const reopenAt = events.filter(({ kind }) => kind === 'ladder-open').sort(newestFirst)[0]?.at ?? null;
  return { attempts, unreadable, skippedLedger, unattributed, pendingFixes, reopenAt, spotRate: spotRate(events) };
}
