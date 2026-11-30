// Purpose: the tess side of `board start --tess` (start.mjs startTess): whether a feature can get tess now, whether this is the first
//   full tess at the base's tip, and tess's brief.
// Exports: QUICK, NO_SPEC, releaseCommand(repo, folder), notDueWhy(feature, isTessRunning),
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

/** Why a feature gets no tess now, or null: it has no land, or a tess is on it while a feature tess runs (a proof tess does not count). */
export function notDueWhy(feature, isTessRunning) {
  if (feature.landed === 0) return `${feature.id} has no land yet: tess checks landed work`;
  if (isTessRunning && feature.tessOn !== null) return `tess is on ${feature.id} at ${short(feature.tessOn)}`;
  return null;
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
    `job: ${job}`,
    `done: node ~/.claude/tools/board/board.mjs done --repo ${repoWord} --job ${job} --tess ${feature.id} --sha ${claimed.base} --at ${markedAt} --verdict <ok|must-fix>`,
    `release: ${releaseCommand(repo, claimed.folder)}`,
  ];
}
