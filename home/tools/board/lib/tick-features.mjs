// Purpose: the plan's side of `board tick`: which pieces wait, how far each feature has landed, which features tess has checked.
// Exports: pieceBranch(piece), planState(repo, plan, facts).
// Invariants: a feature is checked only when it has a tess mark, every ledger `to` of its pieces' branches is an ancestor of the
//   mark's sha (gate R1: a mark's time says nothing about which lands tess saw) and tess recorded `done` with verdict `ok` on
//   that mark (`board done`; plan-core-best cb-done-1): a mark alone, from a tess still running or one that never returned, checks
//   nothing. A `must-fix` counts on its mark whatever lands after it; only a later tess's `done` on a new mark replaces it.
//   `landsAfterMark` is how many of the feature's lands the mark does not hold, the fact the boss judges a fix by. A git call that
//   fails counts as not covered (so never checked). `tessOn` marks a tess started and not returned: whether it still runs is
//   tick.mjs jobOf's rule. Reads git, nothing else. A moved fix (a fix piece whose run moved up, tick.mjs) not landed and in no
//   lane is neither waiting nor counted in its feature. The plan, ledger entries and marks come checked (tick-plan.mjs,
//   tick-marks.mjs, land/ledger.mjs).
import { runGit } from '../../git-tidy/lib/git.mjs';

const LANE_PREFIX = 'lane/';
const VERDICT_OK = 'ok'; // the one verdict of tick-marks.mjs VERDICTS that checks a feature

/** The branch a plan piece is built on: its own `branch` (a `Fix:` on tess-write's `test/<topic>`), else `lane/<piece id>`. */
export const pieceBranch = (piece) => piece.branch ?? `${LANE_PREFIX}${piece.id}`;

/** Whether commit `to` is in the history of `sha`; any failure (an unknown commit, a git error) counts as not covered. */
const isCovered = (repo, to, sha) => runGit(repo.dir, ['merge-base', '--is-ancestor', to, sha]).status === 0;

/**
 * One feature's progress: pieces landed, every land of its pieces in ledger order, how many of those lands the tess mark does not
 * hold (`landsAfterMark`, null with no mark), tess's verdict on the mark (an `ok` only when the mark holds every land; null when
 * there is no mark or tess has not returned on it), whether that verdict checks the feature, and the mark's sha while tess has
 * not returned on it (`tessOn`).
 */
function featureState(repo, feature, plan, planLands, mark) {
  const own = new Set(plan.pieces.filter((piece) => piece.feature === feature.id).map((piece) => piece.id));
  // filtered from the ledger-ordered list, never gathered piece by piece: the first range must start at the oldest land (gate R4)
  const lands = planLands.filter(({ piece }) => own.has(piece));
  const landed = new Set(lands.map(({ piece }) => piece)).size;
  const landsAfterMark = mark === undefined ? null : lands.filter(({ to }) => !isCovered(repo, to, mark.sha)).length;
  const isCoveredAll = landsAfterMark === 0;
  const doneVerdict = mark?.done?.verdict ?? null;
  // an `ok` counts only on a mark that holds every land: a land after the mark is one tess has not seen. A must-fix counts whatever
  // lands after it, until a later tess records on a new mark (writeMark replaces the old mark); the boss judges from landsAfterMark
  // whether the fix is in
  const verdict = doneVerdict === VERDICT_OK && !isCoveredAll ? null : doneVerdict;
  const tessOn = isCoveredAll && mark.done === undefined ? mark.sha : null;
  return { id: feature.id, landed, pieces: own.size, lands, verdict, isChecked: verdict === VERDICT_OK, tessOn, landsAfterMark };
}

/**
 * The plan's side of the tick.
 * @param {{ dir: string }} repo openRepo's result (git runs there)
 * @param {object} plan readPlan's result
 * @param {object} facts the tick's facts for this plan
 * @param {{ branch: string }[]} facts.lanes the lanes in flight
 * @param {{ branch: string, from: string, to: string }[]} facts.entries the plan's lands in the ledger, oldest first
 * @param {Record<string, { sha: string, at: string, done?: { verdict: string } }>} facts.marks the job's tess marks (readMarks)
 * @param {Set<string>} [facts.moved] the ids of the plan's fix pieces whose run moved up (tick.mjs)
 * @returns {{ waiting: object[], moved: string[], features: object[] }} the waiting pieces (their `after` cut to the unlanded ones),
 *   the moved fixes that are not landed and in no lane (plan order), and each feature (without them) with
 *   `lands: [{ piece, from, to }]` in ledger order, its `verdict`, `tessOn` and `landsAfterMark`
 */
export function planState(repo, plan, { lanes, entries, marks, moved = new Set() }) {
  const pieceOfBranch = new Map(plan.pieces.map((piece) => [pieceBranch(piece), piece.id]));
  // every land of a plan piece, oldest first as the ledger holds them
  const planLands = entries.filter(({ branch }) => pieceOfBranch.has(branch))
    .map(({ branch, from, to }) => ({ piece: pieceOfBranch.get(branch), from, to }));
  const landedIds = new Set(planLands.map(({ piece }) => piece));
  const isLanded = (id) => landedIds.has(id);
  const inFlight = new Set(lanes.map((lane) => lane.branch));
  const open = plan.pieces.filter((piece) => !isLanded(piece.id) && !inFlight.has(pieceBranch(piece)));
  const movedIds = open.filter((piece) => moved.has(piece.id)).map((piece) => piece.id);
  const waiting = open.filter((piece) => !movedIds.includes(piece.id))
    .map((piece) => ({ ...piece, after: piece.after.filter((id) => !isLanded(id)) }));
  const counted = { ...plan, pieces: plan.pieces.filter((piece) => !movedIds.includes(piece.id)) };
  // own keys only: a feature named `constructor` must not read Object.prototype's as its mark
  const markOf = (id) => (Object.hasOwn(marks, id) ? marks[id] : undefined);
  const features = plan.features.map((feature) => featureState(repo, feature, counted, planLands, markOf(feature.id)));
  return { waiting, moved: movedIds, features };
}
