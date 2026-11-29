// Purpose: the tess side of `board start --tess` (start.mjs startTess): whether a feature is due, whether this is the first
//   full tess at the base's tip, and tess's brief.
// Exports: QUICK, NO_SPEC, releaseCommand(repo, folder), notDueWhy(entry, feature, { marks, qa, isRolling }),
//   isFirstFull(repo, tick, qa), tessBrief(repo, { plan, feature, state, claimed, markedAt, qa, suite }) -> lines.
// Invariants: reads only (readMarks). Prints validated names directly. Free text and paths go through clean, and paths also
//   go through shellWord. The dependency points from start.mjs to this module.
import { shellWord } from '../../git-tidy/lib/shell-word.mjs';
import { clean, short } from './tick-lines.mjs';
import { readMarks } from './tick-marks.mjs';

export const QUICK = 'quick';
const FULL = 'full';
export const NO_SPEC = 'none in the plan';

/** The shell command to release the snapshot at `folder` in `repo`'s pool, for the brief and for a failed mark. */
export const releaseCommand = (repo, folder) => `node ~/.claude/tools/git-tidy/git-tidy.mjs lane release --repo ${shellWord(clean(repo.dir))} --folder ${shellWord(clean(folder))}`;

/** Why a feature gets no tess now, or null: it has no land; with the quick look, it is not listed for tess (checked, fixing, under tess, not due yet). */
export function notDueWhy(entry, feature, { marks, qa, isRolling }) {
  if (feature.landed === 0) return `${feature.id} has no land yet: tess checks landed work`;
  if (qa !== QUICK || entry.tess.features.some((each) => each.id === feature.id)) return null;
  // a verdict comes only from a mark holding every land (tick-features.mjs), so the feature has a mark here
  if (feature.isChecked) return `${feature.id} is checked at ${short(marks[feature.id].sha)}`;
  // tick-features.mjs drops a must-fix once a commit on the feature's files lands after it, a plan piece or not
  if (feature.verdict !== null) return `${feature.id} waits for its fix (${clean(feature.verdict)} at ${short(marks[feature.id].sha)}): it is due again once a commit on its files lands on the base`;
  if (feature.tessOn !== null) return `tess is on ${feature.id} at ${short(feature.tessOn)}`;
  if (isRolling) return `${feature.id} is not due yet (fixes get tess three at a time, or at once when risky)`;
  return `${feature.id} is not due yet (${feature.landed}/${feature.pieces} pieces landed, risk none): tess comes once it has fully landed`;
}

/** Whether this is the first `full` tess at the base's tip: only that one runs the full suite (tess.md `suite: yes`). */
export function isFirstFull(repo, tick, qa) {
  if (!qa.split(' ').includes(FULL)) return false;
  const marks = tick.jobs.flatMap((entry) => Object.values(readMarks(repo, entry.job)));
  return !marks.some((mark) => mark.sha === tick.main.sha && (mark.qa ?? '').split(' ').includes(FULL));
}

/**
 * The `acceptance:` of tess's brief: the feature's own `acceptance` when the plan gives one, else each landed piece's own
 * `acceptance`, and the spec's lines of the landed pieces that give none (only when the feature has a spec).
 */
function tessAcceptance(plan, feature, state) {
  if (feature.acceptance !== undefined) return clean(feature.acceptance);
  const landedIds = new Set(state.lands.map(({ piece }) => piece));
  const landed = plan.pieces.filter((piece) => landedIds.has(piece.id));
  const own = landed.filter((piece) => piece.acceptance !== undefined).map((piece) => `${piece.id}: ${clean(piece.acceptance)}`);
  const fromSpec = landed.filter((piece) => piece.acceptance === undefined).map((piece) => piece.id);
  const specPart = fromSpec.length > 0 && feature.spec !== undefined ? [`the spec's lines of pieces ${fromSpec.join(', ')}`] : [];
  const parts = [...own, ...specPart];
  return parts.length === 0 ? NO_SPEC : parts.join('; ');
}

/**
 * tess's brief: tess.md's fields, the job, and the `done:` and `release:` commands tess runs last. `done:` names the mark's
 * `at` (`markedAt`, the ISO time writeMark wrote), so a late verdict of this tess never closes a later mark at the same sha.
 */
export function tessBrief(repo, { plan, feature, state, claimed, markedAt, qa, suite }) {
  const { job } = plan;
  const repoWord = shellWord(clean(repo.dir));
  return [
    `start tess with description "tess ${claimed.slot} ${feature.id}" and this brief, whole:`,
    `qa: ${qa}`,
    `repo: ${repoWord}`,
    `main: ${claimed.base}`,
    `worktree: ${shellWord(clean(claimed.folder))}`,
    `feature: ${feature.id}`,
    `commits: ${state.lands.map(({ from, to }) => `${short(from)}..${short(to)}`).join(' ')}`,
    `suite: ${suite ? 'yes' : 'no'}`,
    `spec: ${feature.spec === undefined ? NO_SPEC : clean(feature.spec)}`,
    `acceptance: ${tessAcceptance(plan, feature, state)}`,
    `risk: ${clean(feature.risk)}${state.riskFound === null ? '' : ` -> ${clean(state.riskFound)}`}`,
    `job: ${job}`,
    `done: node ~/.claude/tools/board/board.mjs done --repo ${repoWord} --job ${job} --tess ${feature.id} --sha ${claimed.base} --at ${markedAt} --verdict <ok|must-fix>`,
    `release: ${releaseCommand(repo, claimed.folder)}`,
  ];
}
