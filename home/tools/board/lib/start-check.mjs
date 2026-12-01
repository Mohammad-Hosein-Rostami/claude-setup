// Purpose: the check step of the ladder's one path (aligned-simple-ladder sl-4): lex checks each layer-1 part before it lands, and
//   checks a layer-2 job once every piece has landed (the first check, which decides layer 3). `board start --check` prints lex's
//   brief for it, `board done --check` records lex's verdict in the layer record (layers.mjs), and the tick reads that record
//   back as its `checks` fact, so tick-do.mjs can print `start lex check on <branch>` instead of a land line.
// Exports: checkFacts(repoDir, lanes, jobs) -> { lanes, firstChecks } (the tick's `checks` fact), startCheck(repo, tick, target)
//   and doneCheck(repo, { target, sha, verdict, why }) -> { lines, exit }.
// Invariants: a lane is in `checks.lanes` only when its last `start` line says layer 1 (a lane started before the record, or at
//   layer 2 or 3, lands as it did). A verdict counts only for the tip it names: a newer tip has none, so it is a new check. A
//   read error of the record is not caught: the tick stops rather than land with no check. Every name and path printed goes
//   through cleanText, and every word in a printed command through shellWord. A `layer2` verdict appends a `check` line and then
//   a `move` line; two checks at once append one line each. Exit 0 shown or recorded, 1 refused, 2 usage (nothing written).
import { join } from 'node:path';
import { gitText } from '../../git-tidy/lib/git.mjs';
import { shellWord } from '../../git-tidy/lib/shell-word.mjs';
import { readJobPlan } from './added-pieces.mjs';
import { LAYERS_FILE, appendLayer, currentLayer, readLayers } from './layers.mjs';
import { repoStateDir } from './tick-jobs.mjs';
import { clean, short } from './tick-lines.mjs';
import { FULL_SHA, isPrintableLine } from './tick-plan.mjs';

const EXIT = Object.freeze({ done: 0, refused: 1, usage: 2 });
const BOARD = 'node ~/.claude/tools/board/board.mjs';
const NO_SPEC = "none in the plan (ask the boss for the job's aligned brief)";
const PART_VERDICTS = ['land', 'layer2'];
const FIRST_VERDICTS = ['go', 'stop'];
const SECOND_LAYER = 2;
const THIRD_LAYER = 3;
const MAX_WHY_CHARS = 300; // the same cap as ladder.mjs's --why

const word = (text) => shellWord(clean(text));
const refused = (command, why) => ({ lines: [`${command} refused: ${why}`], exit: EXIT.refused });
const startOf = (events, branch) => events.findLast((event) => event.kind === 'start' && event.branch === branch);
const tipOf = (repoDir, branch) => gitText(repoDir, ['rev-parse', `refs/heads/${branch}`]);
const specText = (feature) => (feature?.spec === undefined ? NO_SPEC : clean(feature.spec));

/**
 * The tick's `checks` fact: each lane started at layer 1 with its tip and the verdict for that tip, and the jobs that wait for a
 * first check.
 * @param {string} repoDir any folder of the repository
 * @param {{ branch: string }[]} lanes the tick's lanes
 * @param {{ job: string, isDone: boolean }[]} jobs the tick's jobs
 * @returns {{ lanes: Record<string, { job: string, tip: string, verdict: string | null, why: string | null }>, firstChecks: string[] }}
 * @throws {Error} what readLayers or git throws
 */
export function checkFacts(repoDir, lanes, jobs) {
  const { events } = readLayers(repoDir);
  const checked = {};
  for (const { branch } of lanes) {
    const start = startOf(events, branch);
    if (start?.layer !== 1) continue;
    const tip = tipOf(repoDir, branch);
    const check = events.findLast((event) => event.kind === 'check' && event.branch === branch && event.sha === tip);
    checked[branch] = { job: start.job, tip, verdict: check?.verdict ?? null, why: check?.why ?? null };
  }
  const isFirstChecked = (job) => events.some((event) => event.kind === 'check' && event.job === job && FIRST_VERDICTS.includes(event.verdict));
  const firstChecks = jobs.filter((job) => job.isDone && currentLayer(events, job.job)?.layer === SECOND_LAYER && !isFirstChecked(job.job)).map((job) => job.job);
  return { lanes: checked, firstChecks };
}

/** The remembered plan of the tick's job `job`, or null when the tick has no such job. */
function planOf(repo, tick, job) {
  const entry = tick.jobs.find((each) => each.job === job);
  return entry === undefined ? null : readJobPlan(entry.path, repo);
}

/** The brief for lex's check of one layer-1 part: its tip, the diff to read and the verdict command. */
function partCheck(repo, tick, { job, piece, branch }) {
  const tip = tipOf(repo.dir, branch);
  const base = gitText(repo.dir, ['merge-base', tick.main.sha, `refs/heads/${branch}`]);
  const plan = planOf(repo, tick, job);
  const planPiece = plan?.pieces.find((each) => each.id === piece);
  const feature = plan?.features.find((each) => each.id === planPiece?.feature);
  return { lines: [
    `check: ${clean(branch)} (job ${clean(job)}, piece ${clean(piece)}) at ${tip}`,
    `aligned: ${specText(feature)}`,
    `diff: git -C ${word(repo.dir)} diff ${base}..${tip}`,
    'reader: one lex-scout (model: "sonnet") reads only that diff and the aligned brief and answers good or problem: <points>',
    `verdict: ${BOARD} done --repo ${word(repo.dir)} --check ${word(branch)} --sha ${tip} --verdict land|layer2 --why '<one line>'`,
  ], exit: EXIT.done };
}

/** The brief for lex's first check of a layer-2 job whose pieces have all landed. */
function firstCheck(repo, tick, job) {
  const feature = planOf(repo, tick, job)?.features.find((each) => each.spec !== undefined);
  return { lines: [
    `first check: job ${clean(job)} at layer 2, every piece landed`,
    `aligned: ${specText(feature)}`,
    `verdict: ${BOARD} done --repo ${word(repo.dir)} --check ${word(job)} --verdict go|stop --why '<one line>'`,
  ], exit: EXIT.done };
}

/**
 * `board start --check`: lex's check brief for a layer-1 lane, or for a job at layer 2 (its first check).
 * @param {{ dir: string }} repo openRepo's result
 * @param {object} tick the tick's facts (`board tick --json`)
 * @param {string} target a branch or a job id
 * @returns {{ lines: string[], exit: number }} what to print and the exit code
 * @throws {Error} what the layer record, git or the plan read throws
 */
export function startCheck(repo, tick, target) {
  const { events } = readLayers(repo.dir);
  const start = startOf(events, target);
  if (start !== undefined) return partCheck(repo, tick, start);
  if (currentLayer(events, target)?.layer === SECOND_LAYER) return firstCheck(repo, tick, target);
  return refused('start', `${clean(target)} is no lane with a layer start line and no job at layer 2`);
}

/** Why the `done --check` flags are wrong, or null. */
function usageProblem({ target, sha, verdict, why }) {
  const isPart = PART_VERDICTS.includes(verdict);
  if (typeof target !== 'string' || target === '') return '--check needs a branch or a job';
  if (!isPart && !FIRST_VERDICTS.includes(verdict)) return '--verdict is land or layer2 for a branch, go or stop for a job';
  if (!isPrintableLine(why, MAX_WHY_CHARS)) return `--why needs one printable line of at most ${MAX_WHY_CHARS} characters`;
  return isPart && !FULL_SHA.test(sha) ? '--sha needs the full 40-hex tip of the branch' : null;
}

/** Appends `event`; null when it was written, else the refusal. */
function record(repo, event) {
  if (appendLayer(repo.dir, event)) return null;
  return refused('done', `the record was not written: ${clean(join(repoStateDir(repo.dir), LAYERS_FILE))}`);
}

function recordPart(repo, events, { target, sha, verdict, why }) {
  const start = startOf(events, target);
  if (start === undefined) return refused('done', `${clean(target)} has no layer start line`);
  const { job, piece } = start;
  const isMove = verdict === 'layer2' && (currentLayer(events, job)?.layer ?? 0) < SECOND_LAYER;
  const failed = record(repo, { kind: 'check', job, piece, branch: target, sha, verdict, why })
    ?? (isMove ? record(repo, { kind: 'move', job, layer: SECOND_LAYER, why }) : null);
  if (failed !== null) return failed;
  const moved = verdict === 'layer2' ? `; ${clean(job)} moves to layer ${SECOND_LAYER}` : '';
  return { lines: [`check: ${clean(target)} at ${short(sha)}: ${verdict}${moved}`], exit: EXIT.done };
}

function recordFirst(repo, events, { target, verdict, why }) {
  if (currentLayer(events, target)?.layer !== SECOND_LAYER) return refused('done', `${clean(target)} is not at layer ${SECOND_LAYER}`);
  const isGo = verdict === 'go';
  const failed = record(repo, { kind: 'check', job: target, verdict, why })
    ?? (isGo ? record(repo, { kind: 'move', job: target, layer: THIRD_LAYER, why }) : null);
  if (failed !== null) return failed;
  const after = isGo ? `moves to layer ${THIRD_LAYER}` : `the job ends at layer ${SECOND_LAYER}`;
  return { lines: [`first check: ${clean(target)}: ${verdict}; ${after}`], exit: EXIT.done };
}

/**
 * `board done --check`: records lex's verdict. `land` or `layer2` is for the last tip of a branch with a `start` line (`layer2` also
 * moves the job to layer 2); `go` or `stop` is for a job at layer 2 (`go` moves it to layer 3).
 * @param {{ dir: string }} repo openRepo's result
 * @param {{ target: string, sha?: string, verdict: string, why: string }} check the flags; `sha` is for `land` and `layer2` only
 * @returns {{ lines: string[], exit: number }} what to print and the exit code (0 recorded, 1 refused, 2 usage: nothing written)
 * @throws {Error} what the layer record read throws
 */
export function doneCheck(repo, check) {
  const problem = usageProblem(check);
  if (problem !== null) return { lines: [`board done: ${problem}`], exit: EXIT.usage };
  const { events } = readLayers(repo.dir);
  return PART_VERDICTS.includes(check.verdict) ? recordPart(repo, events, check) : recordFirst(repo, events, check);
}
