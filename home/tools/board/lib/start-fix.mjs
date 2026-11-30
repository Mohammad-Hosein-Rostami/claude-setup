// Purpose: the plan side of `board start --fix` (plan lean-pass lp-fx2): adds an off-plan fix to a plan as a piece, so the tick's
//   queue, its tess marks and `board done` treat it as any plan piece and `start --piece` can claim it later.
// Exports: FIX_PREFIX, FixRefusal, addFix({ repo, tick, id, files, spec, branch, job, feature, proofOf, env }) ->
//   { job, planPath, feature, isNew, proven, droppedGuards }. currentPlan(repo, tick, { planPath, writePath, isOwn, isAdded }, env) ->
//   { raw, checked, mode }, removeDeadTemps, replacePlan (the plan writing steps lib/set-proof.mjs shares).
// Plans: without `job`, the repository's own fixes plan `<repoStateDir>/fixes.pieces.json` (job `fixes`, `rolling: true`, made on
//   first use and remembered for the tick), with one feature and one piece per fix; with `job` and `feature`, that job gets a
//   piece of that feature (the fix of a must-fix, so one tess re-checks the feature). For a lex job the piece goes into the
//   board's own `<repoStateDir>/added-<job>.pieces.json` (lib/added-pieces.mjs), merged into lex's plan on every read: lex's
//   file is never written, a lex re-plan keeps the piece, and a piece id lex's plan has is lex's. With `job` of the fixes plan,
//   the piece goes into the fixes plan, as without `job`. Every fix piece carries `acceptance: "Fix: <spec>"`, the dev brief's
//   first line (start.mjs). With `proofOf`, the fix's guard is that piece's proof and guard commands (duplicates dropped, the first
//   MAX_GUARDS kept); the fix's own proof comes from dev's set-proof (lib/set-proof.mjs).
// Invariants: `start --fix` and lib/set-proof.mjs re-read and edit the file they write under `<file>.lock` (tick-jobs.mjs
//   withStateLock), write `<file>.<pid>.tmp` beside it, check that (readPlan, or for an added file the job's plan merged with it,
//   added-pieces.mjs replaceAdded), rename it over the file. A crash leaves the old file and at most that temp file, which the
//   next writer removes once its pid is gone. A fix's files are repository-relative (`/`, never absolute, never `..`, no NUL or
//   line break) and its spec one line of at most MAX_SPEC_CHARS. An id the job's plan (with its added pieces) already has is refused,
//   unless it is the same fix again: then nothing is written and the start runs again (a start refused or killed after the
//   write). A new fix's branch has no land yet, and its own `lane/<id>` no ref either. Refusals throw FixRefusal (exit 1), a bad
//   id or branch a UsageError (exit 2).
import { lstatSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { UsageError, gitFlag } from '../../git-tidy/lib/git.mjs';
import { checkBranchName } from '../../git-tidy/lib/lane-pool.mjs';
import { readLandEntries } from '../../land/ledger.mjs';
import { readPlainFile } from '../../../hooks/lib/plain-file.mjs';
import { FILE_MODE, lstatOrNull, privateFolder } from '../../../hooks/lib/session-store.mjs';
import { FIXES_FILE, addedPath, isFixesPlan, readJobPlan, replaceAdded } from './added-pieces.mjs';
import { pieceBranch } from './tick-features.mjs';
import { rememberPlans, repoStateDir, withStateLock } from './tick-jobs.mjs';
import { MAX_GUARDS, MAX_NAME_CHARS, isName, readPlan } from './tick-plan.mjs';

/** The start of a fix piece's `acceptance`, and so of its dev brief: dev.md's Fix mode is a brief that starts `Fix:`. */
export const FIX_PREFIX = 'Fix: ';
const FIXES_JOB = 'fixes';
const MAX_SPEC_CHARS = 500;
const PLAN_MAX_BYTES = 1024 * 1024; // tick-plan.mjs MAX_PLAN_BYTES: the reader's cap, so a plan it reads is one this reads too
const TEMP_SUFFIX = '.tmp';
const PID = /^[0-9]+$/;
const DRIVE = /^[A-Za-z]:/; // `C:\x`, and `C:x`, which Windows reads against that drive's own folder
const LINE_OR_NUL = /[\0\r\n]/;
const PERMISSION_BITS = 0o777; // a lex plan keeps its own mode when the fix is renamed over it

/** A refusal from `board start --fix` or `board set-proof` (exit 1). Clean the message because it may hold the caller's text. */
export class FixRefusal extends Error {}

/** The fix's files with `/` (Windows `\`, as readPlan reads them), or the refusal of the first one that is no repository path. */
function fixFiles(files) {
  const paths = files.map((file) => file.trim().replaceAll('\\', '/'));
  const bad = paths.find((path) => path === '' || path.startsWith('/') || DRIVE.test(path) || LINE_OR_NUL.test(path) || path.split('/').includes('..'));
  if (bad !== undefined) throw new FixRefusal(`--files ${JSON.stringify(bad)} is not a repository-relative path (empty, absolute, with .., NUL or a line break)`);
  return paths;
}

function checkSpec(spec) {
  if (spec.trim() === '' || spec.length > MAX_SPEC_CHARS || LINE_OR_NUL.test(spec)) {
    throw new FixRefusal(`--spec must be one line of 1 to ${MAX_SPEC_CHARS} characters, got ${spec.length}`);
  }
}

/**
 * The plan the fix goes into and the file it writes: without `job` the repository's fixes plan (refused when lex named a job
 * `fixes`); with `job` the job's remembered plan, written through the job's added file, or the fixes plan itself when it is that.
 */
function targetPlan(repo, tick, { job, feature, env }) {
  if (job === null) {
    const planPath = join(repoStateDir(repo.dir, env), FIXES_FILE);
    const other = tick.jobs.find((entry) => entry.job === FIXES_JOB && entry.path !== planPath);
    if (other !== undefined) throw new FixRefusal(`the remembered plan ${other.path} has job ${FIXES_JOB}, whose tess marks this fix would share: give --job <slug> --feature <feature>`);
    return { planPath, writePath: planPath, job: FIXES_JOB, feature: null, isOwn: true, isAdded: false };
  }
  const entry = tick.jobs.find((each) => each.job === job);
  if (entry === undefined) throw new UsageError(`no remembered plan has job ${job} (jobs ${tick.jobs.map((each) => each.job).join(', ')})`);
  if (!readJobPlan(entry.path, repo, env).features.some((each) => each.id === feature)) throw new UsageError(`job ${job} has no feature ${feature}`);
  const isAdded = !isFixesPlan(entry.path, repo.dir, env);
  return { planPath: entry.path, writePath: isAdded ? addedPath(repo.dir, job, env) : entry.path, job, feature, isOwn: false, isAdded };
}

/**
 * The file to write as written (every field kept, lex's notes too) and the job's plan as the board reads it; a new fixes plan
 * when ours is not there yet.
 * @param {{ dir: string }} repo openRepo's result
 * @param {{ main: { sha: string } } | null} tick the tick's facts: main's sha is a new fixes plan's base (unused unless `isOwn`)
 * @param {{ planPath: string, writePath: string, isOwn: boolean, isAdded: boolean }} target the job's remembered plan, the file
 *   to write, whether that is our fixes plan, and whether it is a lex job's added file (lib/added-pieces.mjs)
 * @param {object} [env] the environment (HOME)
 * @returns {{ raw: object, checked: object, mode: number }} `raw` the JSON to edit and write (for an added file its content, or
 *   `{ job, base, pieces: [] }` when it is missing or an earlier plan's), `checked` the job's plan (readPlan's, or readJobPlan's
 *   with the added pieces merged in) and the mode to write
 * @throws {UsageError} a plan or added file that does not read: the refusal of readPlan or readJobPlan
 */
export function currentPlan(repo, tick, { planPath, writePath, isOwn, isAdded }, env = process.env) {
  if (isOwn && lstatOrNull(writePath) === null) {
    const plan = { job: FIXES_JOB, repo: repo.dir, base: tick.main.sha, rolling: true, features: [], pieces: [] };
    return { raw: plan, checked: plan, mode: FILE_MODE };
  }
  if (isAdded) {
    const merged = readJobPlan(planPath, repo, env); // first: it refuses a bad plan or added file before the parse below
    const stored = lstatOrNull(writePath) === null ? null : JSON.parse(readPlainFile(writePath, PLAN_MAX_BYTES));
    const raw = stored?.base === merged.base ? stored : { job: merged.job, base: merged.base, pieces: [] };
    return { raw, checked: merged, mode: FILE_MODE };
  }
  const checked = readPlan(planPath, repo); // first: its refusals name what is wrong with the plan
  return { raw: JSON.parse(readPlainFile(planPath, PLAN_MAX_BYTES)), checked, mode: lstatSync(planPath).mode & PERMISSION_BITS };
}

/** Whether `old` (readPlan's piece) is the piece this fix would append: the same fix asked again. */
const isSameFix = (old, piece) => old.feature === piece.feature && old.branch === (piece.branch ?? null) && old.acceptance === piece.acceptance
  && old.files.length === piece.files.length && old.files.every((file, at) => file === piece.files[at]);

/**
 * The fix's guard from `proven` (readJobPlan's piece, or null): its proof commands then its guard commands, duplicates dropped,
 * the first MAX_GUARDS kept. `guard` is undefined when empty; `dropped` is how many the cap cut.
 */
function guardOf(proven) {
  const commands = [...new Set([...(proven?.proof ?? []), ...(proven?.guard ?? [])])];
  const guard = commands.slice(0, MAX_GUARDS);
  return { guard: guard.length === 0 ? undefined : guard, dropped: commands.length - guard.length };
}

/**
 * Refuses a new fix whose id the plan has, whose branch has landed (an older piece's), or whose `lane/<id>` exists already; a
 * `--branch` may exist: it is tess-write's `test/<topic>` with the failing tests the fix makes pass (dev.md Fix mode).
 */
function refuseTaken(repo, checked, piece, env) {
  if (checked.features.some((each) => each.id === piece.id) || checked.pieces.some((each) => each.id === piece.id)) {
    throw new FixRefusal(`${piece.id} is already a feature or piece of job ${checked.job}, with other files, branch or spec: pick another id`);
  }
  const branch = pieceBranch(piece);
  const isOwnLane = piece.branch === undefined;
  if (isOwnLane && gitFlag(repo.dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])) throw new FixRefusal(`branch ${branch} exists already: pick another id or --branch`);
  if (readLandEntries(repo.dir, env).entries.some((entry) => entry.branch === branch)) throw new FixRefusal(`branch ${branch} has landed before: pick another id or --branch`);
}

/** Removes the temp files of writers that died before their rename (`<plan>.<pid>.tmp`, pid gone); a live pid's stays. */
export function removeDeadTemps(planPath) {
  const prefix = `${basename(planPath)}.`;
  for (const name of readdirSync(dirname(planPath))) {
    const pid = name.startsWith(prefix) && name.endsWith(TEMP_SUFFIX) ? name.slice(prefix.length, -TEMP_SUFFIX.length) : '';
    const path = join(dirname(planPath), name);
    if (PID.test(pid) && Number(pid) !== process.pid && isGone(Number(pid)) && lstatSync(path).isFile()) rmSync(path);
  }
}

/** Whether no process has this pid: signal 0 only asks; EPERM means another user's process has it. */
function isGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}

/** Writes the plan to `<plan>.<pid>.tmp`, checks it with readPlan and renames it over the plan; the temp file never stays. */
export function replacePlan(repo, planPath, { raw, mode }) {
  const temp = `${planPath}.${process.pid}${TEMP_SUFFIX}`;
  try {
    rmSync(temp, { force: true }); // our own pid's: left by an earlier process that had it, as we hold the lock
    writeFileSync(temp, `${JSON.stringify(raw, null, 2)}\n`, { flag: 'wx', mode });
    try {
      readPlan(temp, repo);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      throw new UsageError(`the fix would make plan ${planPath} invalid: ${error.message.slice(`plan ${temp}: `.length)}`, { cause: error });
    }
    renameSync(temp, planPath);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * Adds an off-plan fix to a job as a piece (see the header), or finds it there already: into the fixes plan, or for a lex job
 * into its added file `<repoStateDir>/added-<job>.pieces.json` (lib/added-pieces.mjs), never into lex's pieces.json.
 * @param {{ repo: object, tick: object, id: string, files: string[], spec: string, branch: string | null, job: string | null,
 *   feature: string | null, proofOf?: string | null, env?: object }} fix openRepo's result, the tick's facts (`board tick --json`),
 *   the fix's id, files, one-line spec and optional branch (`test/<topic>`), the job and feature it belongs to (both or neither),
 *   the id of the piece of that job's plan whose proof and guard commands become the fix's guard (`--proof-of`), the environment (HOME)
 * @returns {{ job: string, planPath: string, feature: string, isNew: boolean, proven: object | null, droppedGuards: number }} the
 *   job the piece is in and its remembered pieces.json (lex's for a lex job, whose added file holds the piece), the piece's
 *   feature, `isNew` false when the same fix was there already (nothing written), `proven`: the piece named by `proofOf` in the
 *   job's plan with its added pieces (readJobPlan's), null without `proofOf` or when `isNew` is false, and `droppedGuards`: how
 *   many of those commands the cap of MAX_GUARDS cut (0 when `isNew` is false)
 * @throws {FixRefusal} a bad file or spec, an id or branch already taken, lex's own `fixes` job, a `proofOf` the plan has no piece for
 * @throws {UsageError} a bad id or branch name, an unknown job or feature, a plan or added file that does not read, the lock busy
 */
export function addFix({ repo, tick, id, files, spec, branch, job, feature, proofOf = null, env = process.env }) {
  if (!isName(id)) throw new UsageError(`--fix needs an id of letters, digits, - and _, at most ${MAX_NAME_CHARS} characters`);
  const paths = fixFiles(files);
  checkSpec(spec);
  const target = targetPlan(repo, tick, { job, feature, env });
  const piece = { id, feature: target.feature ?? id, files: paths, ...(branch !== null && { branch }), acceptance: `${FIX_PREFIX}${spec}` };
  checkBranchName(repo, pieceBranch(piece)); // before any git call names it; readPlan checks the id and the rest once appended
  if ((target.isOwn || target.isAdded) && privateFolder(dirname(target.writePath)) === undefined) {
    throw new UsageError(`cannot write ${target.isOwn ? 'the fixes plan' : 'the added pieces'} ${target.writePath}: its folder is not a plain one of yours`);
  }
  const { isNew, proven, droppedGuards } = withStateLock(`${target.writePath}.lock`, `another board start --fix is writing ${target.writePath}; run it again`, () => {
    removeDeadTemps(target.writePath);
    const plan = currentPlan(repo, tick, target, env);
    const old = plan.checked.pieces.find((each) => each.id === id);
    if (old !== undefined && isSameFix(old, piece)) return { isNew: false, proven: null, droppedGuards: 0 };
    refuseTaken(repo, plan.checked, piece, env);
    const source = proofOf === null ? null : plan.checked.pieces.find((each) => each.id === proofOf);
    if (source === undefined) throw new FixRefusal(`--proof-of ${proofOf}: job ${plan.checked.job} has no piece ${proofOf}`);
    if (target.isOwn) plan.raw.features.push({ id, spec });
    const { guard, dropped } = guardOf(source);
    plan.raw.pieces.push({ ...piece, ...(guard !== undefined && { guard }) });
    if (target.isAdded) replaceAdded(repo, target.planPath, target.writePath, plan.raw);
    else replacePlan(repo, target.writePath, plan);
    return { isNew: true, proven: source, droppedGuards: dropped };
  });
  if (target.isOwn) rememberPlans(repo.dir, [target.planPath], env);
  return { job: target.job, planPath: target.planPath, feature: piece.feature, isNew, proven, droppedGuards };
}
