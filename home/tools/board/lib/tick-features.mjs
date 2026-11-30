// Purpose: the plan's side of `board tick`: which pieces wait, how far each feature has landed, which features tess has checked.
// Exports: pieceBranch(piece), planState(repo, plan, facts).
// Invariants: a feature is checked only when it has a tess mark, every ledger `to` of its pieces' branches is an ancestor of the
//   mark's sha (gate R1: a mark's time says nothing about which lands tess saw) and tess recorded `done` with verdict `ok` on
//   that mark (`board done`; plan-core-best cb-done-1): a mark alone, from a tess still running or one that died, checks nothing.
//   A `must-fix` on such a mark counts until its fix lands: a piece of the feature after the mark, or any commit on the base since
//   the mark's sha that touches the feature's landed files (landedFiles; a fix on a branch that is no plan piece). A git call that
//   fails counts as not covered (so never checked) or as the fix landed; a git call that cannot list the files of a must-fix
//   feature's land throws. `tessOn` marks a tess started and not returned: whether it still runs is tick.mjs jobOf's rule. Reads
//   git, nothing else. A moved fix (a fix piece whose run moved up, tick.mjs) not landed and in no lane is neither waiting nor counted
//   in its feature. The plan, ledger entries and marks come checked (tick-plan.mjs, tick-marks.mjs, land/ledger.mjs).
import { runGit } from '../../git-tidy/lib/git.mjs';

const LANE_PREFIX = 'lane/';
const VERDICT_OK = 'ok'; // the one verdict of tick-marks.mjs VERDICTS that checks a feature
const SHORT_SHA = 8;
const short = (sha) => sha.slice(0, SHORT_SHA);

/** The branch a plan piece is built on: its own `branch` (a `Fix:` on tess-write's `test/<topic>`), else `lane/<piece id>`. */
export const pieceBranch = (piece) => piece.branch ?? `${LANE_PREFIX}${piece.id}`;

/** Whether commit `to` is in the history of `sha`; any failure (an unknown commit, a git error) counts as not covered. */
const isCovered = (repo, to, sha) => runGit(repo.dir, ['merge-base', '--is-ancestor', to, sha]).status === 0;

/**
 * Whether a commit that touches `files` has landed on the base since `sha` (the fix of a must-fix tess recorded there, a plan
 * piece or not); a git call that fails counts as landed.
 */
function hasLandedOn(repo, sha, files) {
  // --literal-pathspecs: a plan's files are paths, never globs (`app/[id]/page.tsx` must not match `app/i/page.tsx`)
  const listed = runGit(repo.dir, ['--literal-pathspecs', 'rev-list', '-n', '1', `${sha}..${repo.baseRef}`, '--', ...files]);
  return listed.status !== 0 || listed.stdout.trim() !== '';
}

/**
 * One feature's progress: pieces landed, every land of its pieces in ledger order, tess's verdict on a mark whose sha holds all of
 * them (null when there is no such mark or tess has not returned on it), whether that verdict checks the feature, and that mark's
 * sha while tess has not returned on it (`tessOn`).
 */
function featureState(repo, feature, plan, planLands, mark) {
  const own = new Set(plan.pieces.filter((piece) => piece.feature === feature.id).map((piece) => piece.id));
  // filtered from the ledger-ordered list, never gathered piece by piece: the first range must start at the oldest land (gate R4)
  const lands = planLands.filter(({ piece }) => own.has(piece));
  const landed = new Set(lands.map(({ piece }) => piece)).size;
  const isCoveredAll = mark !== undefined && lands.every(({ to }) => isCovered(repo, to, mark.sha));
  // a verdict counts only on a mark that holds every land: a land after the mark is one tess has not seen
  const markVerdict = isCoveredAll ? (mark.done?.verdict ?? null) : null;
  // a must-fix stops counting once a commit on the feature's files lands after it: its fix, also from a branch no piece names
  const isFixLanded = markVerdict !== null && markVerdict !== VERDICT_OK && hasLandedOn(repo, mark.sha, landedFiles(repo, plan, { lands }));
  const verdict = isFixLanded ? null : markVerdict;
  const tessOn = isCoveredAll && mark.done === undefined ? mark.sha : null;
  return { id: feature.id, landed, pieces: own.size, lands, verdict, isChecked: verdict === VERDICT_OK, tessOn };
}

/** The files landed for `feature`: the declared files of its landed pieces and every file its lands changed, sorted, no repeats. */
function landedFiles(repo, plan, feature) {
  const landedIds = new Set(feature.lands.map(({ piece }) => piece));
  const declared = plan.pieces.filter((piece) => landedIds.has(piece.id)).flatMap((piece) => piece.files);
  const changed = feature.lands.flatMap(({ piece, from, to }) => {
    // plumbing (diff-tree), as tick.mjs laneOf: it never runs a textconv or external diff program the repository names
    const listed = runGit(repo.dir, ['diff-tree', '-r', '--name-only', '-z', from, to]);
    if (listed.status !== 0) throw new Error(`git diff-tree failed for the land of piece ${piece} (${short(from)}..${short(to)}): ${listed.stderr}`);
    return listed.stdout.split('\0').filter((path) => path !== '');
  });
  return [...new Set([...declared, ...changed])].sort();
}

/**
 * The plan's side of the tick.
 * @param {{ dir: string, baseRef: string }} repo openRepo's result (git runs there; a must-fix's fix is looked for on baseRef)
 * @param {object} plan readPlan's result
 * @param {object} facts the tick's facts for this plan
 * @param {{ branch: string }[]} facts.lanes the lanes in flight
 * @param {{ branch: string, from: string, to: string }[]} facts.entries the plan's lands in the ledger, oldest first
 * @param {Record<string, { sha: string, at: string, done?: { verdict: string } }>} facts.marks the job's tess marks (readMarks)
 * @param {Set<string>} [facts.moved] the ids of the plan's fix pieces whose run moved up (tick.mjs)
 * @returns {{ waiting: object[], moved: string[], features: object[] }} the waiting pieces (their `after` cut to the unlanded ones),
 *   the moved fixes that are not landed and in no lane (plan order), and each feature (without them) with
 *   `lands: [{ piece, from, to }]` in ledger order, its `verdict` and `tessOn`
 * @throws {Error} when git cannot list the files of a must-fix feature's land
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
