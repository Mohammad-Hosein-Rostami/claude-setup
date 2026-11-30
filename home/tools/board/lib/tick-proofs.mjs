// Purpose: the proof facts of each job's landed pieces in `board tick`, including their ladder run (trust-log.mjs runOf),
//   its current layer and whether it moved up after a failed proof. At layer 1, each fact carries its spot check state
//   (ladder-spot.mjs spotState).
// Exports: readTrustLog(repoDir), fixIdOf(root, round), proofsOf(plan, entries, events, marks, ledger), isProofOpen(proof).
// Invariants: pure apart from readTrustLog's read, which never throws.
//   A fix event counts only when its piece and proofOf are both valid names.
//   A fail whose run moved up after it is closed like one with a fix (plan ladder).
//   A fix id is at most MAX_NAME_CHARS (a cut root with 6 hex of its sha-256); a failed proof whose fix id is a piece of the job's plan counts as fixed.
//   A layer-1 pass or vacuous result stays open while its spot check is undrawn or pending (plan final-round fr-spothold).
//   A pass or vacuous first proof that is not strong is re-graded once per run-at sha when a linked test landed after its run
//   started; a due or running re-grade holds the job, a failed one counts as a failed proof (plan strong-checks Decisions 22, 25).
import { createHash } from 'node:crypto';
import { spotState } from './ladder-spot.mjs';
import { pieceBranch } from './tick-features.mjs';
import { MAX_NAME_CHARS, isName } from './tick-plan.mjs';
import { currentLayer, latestProof, readTrust, runOf, testLinks } from './trust-log.mjs';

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

const VERDICT_KINDS = Object.freeze(['proof', 'regrade']); // the trust kinds whose fail a ladder move closes

/** Whether the run moved up (a `layer` event other than its start) after this failed proof or re-grade: the move replaces its fix. */
function isMovedAfter(events, run, record) {
  if (run === null || !VERDICT_KINDS.includes(record?.kind) || record.verdict !== 'fail') return false;
  const failedAt = Date.parse(record.at);
  return events.some((event) => event.kind === 'layer' && event.run === run
    && event.stage !== 'start' && Date.parse(event.at) > failedAt);
}

/** The failed record a move counts from: the proof's own fail, else a failed re-grade (plan strong-checks Decision 22). */
function failedRecord(record, regrade) {
  if (record?.kind === 'proof' && record.verdict === 'fail') return record;
  return regrade?.verdict === 'fail' ? regrade : record;
}

/** Whether a trust event is of `kind` at a proof key: the job, the piece and its landed sha. */
const isAtKey = (event, kind, { job, piece, sha }) => event.kind === kind
  && event.job === job && event.piece === piece && event.sha === sha;

/** The ledger lands after the piece's land of its ready-linked test branches (its own links and its feature's): a run's tests. */
function linkedLands(events, ledger, { job, piece, land }) {
  const links = testLinks(events, job).filter((link) => link.verdict === 'ready' && typeof link.branch === 'string'
    && (link.piece === piece.id || (link.piece == null && link.feature === piece.feature)));
  const branches = new Set(links.map((link) => link.branch));
  const landIndex = ledger.findLastIndex((entry) => entry.branch === land.branch && entry.to === land.to);
  if (landIndex === -1) return [];
  return ledger.slice(landIndex + 1).filter((entry) => branches.has(entry.branch))
    .map(({ branch, from, to, at }) => ({ branch, from, to, at }));
}

/**
 * A re-grade is due (plan strong-checks Decisions 15 and 25) when the key's first proof passed or was vacuous and does not count
 * strong, a linked test landed after its run started (a run started before that land ran without the tests), and none ran at runAt.
 */
function isRegradeDue(events, key, { tests, runAt }) {
  const first = events.find((event) => isAtKey(event, 'proof', key));
  if (first === undefined || (first.verdict !== 'pass' && first.verdict !== 'vacuous')) return false;
  if (first.verdict === 'pass' && first.strength === 'strong') return false;
  const started = events.find((event) => isAtKey(event, 'proof-start', key)) ?? first;
  const since = Date.parse(started.at);
  return tests.some((land) => Date.parse(land.at) > since)
    && !events.some((event) => isAtKey(event, 'regrade', key) && event.runAt === runAt);
}

/** A landed piece's re-grade facts (plan strong-checks stc-10), read by the tick's re-grade line and `board start --proof`. */
function regradeFacts(events, ledger, { plan, piece, land }) {
  const key = { job: plan.job, piece: piece.id, sha: land.to };
  const tests = linkedLands(events, ledger, { job: plan.job, piece, land });
  const runAt = tests.at(-1)?.to ?? land.to;
  return {
    tests, runAt,
    regrade: events.findLast((event) => isAtKey(event, 'regrade', key)) ?? null,
    regradeStartAt: events.findLast((event) => isAtKey(event, 'regrade-start', key) && event.runAt === runAt)?.at ?? null,
    regradeDue: isRegradeDue(events, key, { tests, runAt }),
  };
}

/**
 * Gets the proof facts in plan order, using each piece's newest land so an earlier proof cannot count for a later land.
 * @param {object} plan tick-plan.mjs readPlan's result
 * @param {{ branch: string, from: string, to: string }[]} entries the job's lands in ledger order
 * @param {object[]} events the parsed trust events in log order
 * @param {Record<string, object>} [marks] tess's marks of the job by feature (tick-marks.mjs readMarks), {} by default
 * @param {{ branch: string, from: string, to: string, at: string }[]} [ledger] the whole land ledger in ledger order, [] by default
 * @returns {{ piece: string, feature: string, files: string[], sha: string, base: string, record: object | null,
 *   fix: object | null, root: string, round: number, run: string | null, layer: number | null,
 *   movedAfter: boolean, spot: string | null, tests: { branch: string, from: string, to: string, at: string }[], runAt: string,
 *   regrade: object | null, regradeStartAt: string | null, regradeDue: boolean }[]} the proof facts; `spot` is ladder-spot.mjs
 *   spotState of a layer-1 run, else null; `movedAfter` counts from the failed proof, else a failed re-grade; `tests` the
 *   linked test lands after the land, `runAt` the newest one's `to` (else `sha`), `regrade` the newest `regrade` event at `sha`,
 *   `regradeStartAt` the `at` of the newest `regrade-start` at `runAt`, `regradeDue` isRegradeDue. Never throws.
 */
export function proofsOf(plan, entries, events, marks = {}, ledger = []) {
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
    const regradeState = regradeFacts(events, ledger, { plan, piece, land });
    return [{
      piece: piece.id, feature: piece.feature, files: piece.files, sha: land.to, base: land.from,
      record,
      fix, root, round,
      run, layer,
      movedAfter: isMovedAfter(events, run, failedRecord(record, regradeState.regrade)),
      spot: layer === 1 ? spotState(events, run, Object.hasOwn(marks, piece.feature) ? marks[piece.feature] : undefined) : null,
      ...regradeState,
    }];
  });
}

/** A re-grade holds the job as a proof run does: while due, while running at `runAt`, and failed with no fix or move (Decision 22). */
const isRegradeOpen = ({ fix, movedAfter, regrade, regradeDue, regradeStartAt, runAt }) => regradeDue
  || (regradeStartAt !== null && regrade?.runAt !== runAt)
  || (regrade?.verdict === 'fail' && fix === null && !movedAfter);

/**
 * Checks whether a landed piece's proof still holds the job open (plan v3 Decision 4).
 * @param {{ record: object | null, fix: object | null, movedAfter: boolean, spot: string | null, regrade: object | null,
 *   regradeDue: boolean, regradeStartAt: string | null, runAt: string }} proof a proofsOf fact: the proof's record, fix, move
 *   status, spot check state and re-grade facts
 * @returns {boolean} true until a pass or vacuous result (at layer 1, also until its spot check is drawn and, when picked, tess's
 *   verdict is in), or a fail with a fix or with its run moved up after it; after a pass or vacuous result, also while its
 *   re-grade is due or running, or failed with no fix and no move (plan strong-checks Decision 22). Never throws.
 */
export function isProofOpen(proof) {
  const { record, fix, movedAfter, spot } = proof;
  if (record?.kind !== 'proof') return true;
  if (record.verdict === 'fail') return fix === null && !movedAfter;
  if (record.verdict !== 'pass' && record.verdict !== 'vacuous') return true;
  if (isRegradeOpen(proof)) return true;
  return spot === 'undrawn' || spot === 'pending';
}
