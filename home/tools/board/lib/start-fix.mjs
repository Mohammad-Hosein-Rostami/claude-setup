// Purpose: the plan side of `board start --fix` (plan lean-pass lp-fx2): adds an off-plan fix to a plan as a piece, so the tick's
//   queue, its tess marks and `board done` treat it as any plan piece and `start --piece` can claim it later.
//   `board set-proof` records a layer-1 fix's own `proof` and optional `guard` before the build, through the same lock, temp file
//   and checked rename.
// Exports: FIX_PREFIX, FixRefusal, addFix({ repo, tick, id, files, spec, branch, job, feature, proofOf, env }) ->
//   { job, planPath, feature, isNew, proven }. SET_PROOF_USAGE, setProof({ repo, pieceId, job, proof, guard, env }) ->
//   { job, planPath }, runSetProof(args) -> exit code.
// Plans: without `job`, the repository's own fixes plan `<repoStateDir>/fixes.pieces.json` (job `fixes`, `rolling: true`, made on
//   first use and remembered for the tick), with one feature and one piece per fix; with `job` and `feature`, the remembered plan
//   of that job gets a piece of that feature (the fix of a must-fix, so one tess re-checks the feature). Every fix piece carries
//   `acceptance: "Fix: <spec>"`, the dev brief's first line (start.mjs). With `proofOf`, a fix piece also gets the `proof` and `guard`
//   of that piece of the same plan (each only when it has it), so the fix is proven by the same commands.
// Invariants: both commands re-read and edit under `<plan>.lock` (tick-jobs.mjs withStateLock), write
//   `<plan>.<pid>.tmp` beside it, check that with readPlan, rename it over the plan. A crash leaves the old plan and at most that
//   temp file, which the next writer removes once its pid is gone. A fix's files are repository-relative (`/`, never absolute,
//   never `..`, no NUL or line break) and its spec one line of at most MAX_SPEC_CHARS. An id the plan already has is refused,
//   unless it is the same fix again: then nothing is written and the start runs again (a start refused or killed after the
//   write). A new fix's branch has no land yet, and its own `lane/<id>` no ref either. Refusals throw FixRefusal (exit 1), a bad
//   id or branch a UsageError (exit 2). `set-proof` records proof once, on a fix piece with neither proof nor guard (an empty
//   list is none) and before its branch lands; each refusal names the next step.
import { lstatSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { UsageError, gitFlag } from '../../git-tidy/lib/git.mjs';
import { checkBranchName } from '../../git-tidy/lib/lane-pool.mjs';
import { openRepo } from '../../git-tidy/lib/repo.mjs';
import { readLandEntries } from '../../land/ledger.mjs';
import { readPlainFile } from '../../../hooks/lib/plain-file.mjs';
import { FILE_MODE, lstatOrNull, privateFolder } from '../../../hooks/lib/session-store.mjs';
import { pieceBranch } from './tick-features.mjs';
import { readJobs, rememberPlans, repoStateDir, withStateLock } from './tick-jobs.mjs';
import { clean } from './tick-lines.mjs';
import { MAX_NAME_CHARS, isName, readPlan } from './tick-plan.mjs';

/** The start of a fix piece's `acceptance`, and so of its dev brief: dev.md's Fix mode is a brief that starts `Fix:`. */
export const FIX_PREFIX = 'Fix: ';
/** The usage line printed for invalid `board set-proof` arguments. */
export const SET_PROOF_USAGE = 'usage: board.mjs set-proof --repo <abs main checkout> --piece <id> [--job <slug>] --proof <command> [--guard <command>]';
const SET_PROOF_FLAGS = Object.freeze({ '--repo': 'repo', '--piece': 'piece', '--job': 'job', '--proof': 'proof', '--guard': 'guard' });
const SET_PROOF_EXIT = Object.freeze({ recorded: 0, refused: 1, usage: 2 });
const ABSOLUTE_PATH = /^(\/|[A-Za-z]:[\\/])/;
const FIXES_JOB = 'fixes';
const FIXES_FILE = 'fixes.pieces.json';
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

/** The plan the fix goes into: the job's remembered plan with `job`, else the repository's fixes plan (refused when lex named a job `fixes`). */
function targetPlan(repo, tick, { job, feature, env }) {
  if (job === null) {
    const planPath = join(repoStateDir(repo.dir, env), FIXES_FILE);
    const other = tick.jobs.find((entry) => entry.job === FIXES_JOB && entry.path !== planPath);
    if (other !== undefined) throw new FixRefusal(`the remembered plan ${other.path} has job ${FIXES_JOB}, whose tess marks this fix would share: give --job <slug> --feature <feature>`);
    return { planPath, job: FIXES_JOB, feature: null, isOwn: true };
  }
  const entry = tick.jobs.find((each) => each.job === job);
  if (entry === undefined) throw new UsageError(`no remembered plan has job ${job} (jobs ${tick.jobs.map((each) => each.job).join(', ')})`);
  if (!readPlan(entry.path, repo).features.some((each) => each.id === feature)) throw new UsageError(`job ${job} has no feature ${feature}`);
  return { planPath: entry.path, job, feature, isOwn: false };
}

/** The plan as written (every field kept, lex's notes too) and as readPlan checks it; a new fixes plan when ours is not there yet. */
function currentPlan(repo, tick, { planPath, isOwn }) {
  if (isOwn && lstatOrNull(planPath) === null) {
    const plan = { job: FIXES_JOB, repo: repo.dir, base: tick.main.sha, rolling: true, features: [], pieces: [] };
    return { raw: plan, checked: plan, mode: FILE_MODE };
  }
  const checked = readPlan(planPath, repo); // first: its refusals name what is wrong with the plan
  return { raw: JSON.parse(readPlainFile(planPath, PLAN_MAX_BYTES)), checked, mode: lstatSync(planPath).mode & PERMISSION_BITS };
}

/** Whether `old` (readPlan's piece) is the piece this fix would append: the same fix asked again. */
const isSameFix = (old, piece) => old.feature === piece.feature && old.branch === (piece.branch ?? null) && old.acceptance === piece.acceptance
  && old.files.length === piece.files.length && old.files.every((file, at) => file === piece.files[at]);

/** The `proof` and `guard` of `proven` (readPlan's piece, or null), each only when it has it. */
function proofFieldsOf(proven) {
  return {
    ...(proven?.proof !== undefined && { proof: proven.proof }),
    ...(proven?.guard !== undefined && { guard: proven.guard }),
  };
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
function removeDeadTemps(planPath) {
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
function replacePlan(repo, planPath, { raw, mode }) {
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
 * Adds an off-plan fix to a plan as a piece (see the header), or finds it there already.
 * @param {{ repo: object, tick: object, id: string, files: string[], spec: string, branch: string | null, job: string | null,
 *   feature: string | null, proofOf?: string | null, env?: object }} fix openRepo's result, the tick's facts (`board tick --json`),
 *   the fix's id, files, one-line spec and optional branch (`test/<topic>`), the job and feature it belongs to (both or neither),
 *   the id of the piece of that plan whose proof and guard the fix takes over (`--proof-of`), the environment (HOME)
 * @returns {{ job: string, planPath: string, feature: string, isNew: boolean, proven: object | null }} the job the piece is in and
 *   its pieces.json, the piece's feature, `isNew` false when the same fix was there already (nothing written), and `proven`: the
 *   plan's piece named by `proofOf` (readPlan's), null without `proofOf` or when `isNew` is false
 * @throws {FixRefusal} a bad file or spec, an id or branch already taken, lex's own `fixes` job, a `proofOf` the plan has no piece for
 * @throws {UsageError} a bad id or branch name, an unknown job or feature, a plan that does not read, the lock busy
 */
export function addFix({ repo, tick, id, files, spec, branch, job, feature, proofOf = null, env = process.env }) {
  if (!isName(id)) throw new UsageError(`--fix needs an id of letters, digits, - and _, at most ${MAX_NAME_CHARS} characters`);
  const paths = fixFiles(files);
  checkSpec(spec);
  const target = targetPlan(repo, tick, { job, feature, env });
  const piece = { id, feature: target.feature ?? id, files: paths, ...(branch !== null && { branch }), acceptance: `${FIX_PREFIX}${spec}` };
  checkBranchName(repo, pieceBranch(piece)); // before any git call names it; readPlan checks the id and the rest once appended
  if (target.isOwn && privateFolder(dirname(target.planPath)) === undefined) {
    throw new UsageError(`cannot write the fixes plan ${target.planPath}: its folder is not a plain one of yours`);
  }
  const { isNew, proven } = withStateLock(`${target.planPath}.lock`, `another board start --fix is writing ${target.planPath}; run it again`, () => {
    removeDeadTemps(target.planPath);
    const plan = currentPlan(repo, tick, target);
    const old = plan.checked.pieces.find((each) => each.id === id);
    if (old !== undefined && isSameFix(old, piece)) return { isNew: false, proven: null };
    refuseTaken(repo, plan.checked, piece, env);
    const source = proofOf === null ? null : plan.checked.pieces.find((each) => each.id === proofOf);
    if (source === undefined) throw new FixRefusal(`--proof-of ${proofOf}: job ${plan.checked.job} has no piece ${proofOf}`);
    if (target.isOwn) plan.raw.features.push({ id, spec });
    plan.raw.pieces.push({ ...piece, ...proofFieldsOf(source) });
    replacePlan(repo, target.planPath, plan);
    return { isNew: true, proven: source };
  });
  if (target.isOwn) rememberPlans(repo.dir, [target.planPath], env);
  return { job: target.job, planPath: target.planPath, feature: piece.feature, isNew, proven };
}

function parseSetProofArgs(args) {
  const options = { repo: '', piece: null, job: null, proof: null, guard: null };
  for (let at = 0; at < args.length; at += 2) {
    const flag = args[at];
    if (!Object.hasOwn(SET_PROOF_FLAGS, flag)) throw new UsageError(`unknown argument ${JSON.stringify(flag)} for set-proof. ${SET_PROOF_USAGE}`);
    const value = args[at + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} needs a value. ${SET_PROOF_USAGE}`);
    options[SET_PROOF_FLAGS[flag]] = value;
  }
  if (!ABSOLUTE_PATH.test(options.repo)) throw new UsageError(`set-proof needs --repo <absolute path of the main checkout>. ${SET_PROOF_USAGE}`);
  if (!isName(options.piece)) throw new UsageError(`--piece needs an id of letters, digits, - and _. ${SET_PROOF_USAGE}`);
  if (options.job !== null && !isName(options.job)) throw new UsageError(`--job needs a name of letters, digits, - and _. ${SET_PROOF_USAGE}`);
  if (options.proof === null) throw new UsageError(`set-proof needs --proof <command>. ${SET_PROOF_USAGE}`);
  return options;
}

function planWithPiece(repo, pieceId, job, env) {
  const { plans: paths } = readJobs(repo.dir, env);
  const matches = [];
  for (const planPath of paths) {
    let plan;
    try {
      plan = readPlan(planPath, repo);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      continue;
    }
    if ((job === null || plan.job === job) && plan.pieces.some((piece) => piece.id === pieceId)) {
      matches.push({ planPath, job: plan.job });
    }
  }
  if (matches.length === 0) throw new FixRefusal(`no piece ${pieceId} in the remembered plans: check --piece and --repo (a fix piece comes from board start --fix)`);
  if (matches.length > 1) throw new FixRefusal(`${pieceId} is in jobs ${matches.map((match) => match.job).join(' and ')}: add --job <slug>`);
  return matches[0];
}

/**
 * Records a fix piece's proof and optional guard before its branch lands.
 * @param {{ repo: ReturnType<typeof openRepo>, pieceId: string, job: string | null, proof: string, guard: string | null,
 *   env?: object }} options the open repository, piece id, job filter, commands and environment (HOME)
 * @returns {{ job: string, planPath: string }} the job and path of the updated plan
 * @throws {FixRefusal} a missing or ambiguous piece, a planned or landed piece, an existing proof or guard, a busy lock or a
 *   plan that cannot be read or validated
 * @throws {Error} an unexpected read or write failure
 */
export function setProof({ repo, pieceId, job, proof, guard, env = process.env }) {
  const target = planWithPiece(repo, pieceId, job, env);
  const { planPath } = target;
  try {
    withStateLock(`${planPath}.lock`, `another board command is writing ${planPath}; run it again`, () => {
      removeDeadTemps(planPath);
      const plan = currentPlan(repo, null, { planPath, isOwn: false });
      const piece = plan.checked.pieces.find((each) => each.id === pieceId);
      if (piece === undefined) throw new FixRefusal(`no piece ${pieceId} in the remembered plans: check --piece and --repo (a fix piece comes from board start --fix)`);
      if (!piece.acceptance?.startsWith(FIX_PREFIX)) throw new FixRefusal(`${pieceId} is a planned piece: its proofs are lex's; ask lex to change them in the plan`);
      if ((piece.proof?.length ?? 0) + (piece.guard?.length ?? 0) > 0) throw new FixRefusal(`${pieceId} has a proof already: keep it`);
      const branch = pieceBranch(piece);
      if (readLandEntries(repo.dir, env).entries.some((entry) => entry.branch === branch)) {
        throw new FixRefusal(`${pieceId} has landed: a proof is recorded before the build; start a new fix with board start --fix and set its proof before its build`);
      }
      const rawPiece = plan.raw.pieces.find((each) => each.id === pieceId);
      rawPiece.proof = [proof];
      if (guard !== null) rawPiece.guard = [guard];
      replacePlan(repo, planPath, plan);
    });
  } catch (error) {
    // A busy lock or a rejected plan leaves the plan untouched, so both are refusals.
    if (error instanceof UsageError) throw new FixRefusal(error.message, { cause: error });
    throw error;
  }
  return { job: target.job, planPath };
}

/**
 * Runs `board set-proof`, printing confirmation to stdout or an error to stderr.
 * @param {string[]} args the arguments after `set-proof`
 * @returns {number} 0 recorded, 1 refused, 2 on usage or an unexpected failure
 */
export function runSetProof(args) {
  try {
    const options = parseSetProofArgs(args);
    const repo = openRepo(options.repo, null);
    const { job } = setProof({ repo, pieceId: options.piece, job: options.job, proof: options.proof, guard: options.guard });
    console.log(`set-proof: ${clean(options.piece)} of job ${clean(job)} has its proof now`);
    return SET_PROOF_EXIT.recorded;
  } catch (error) {
    if (error instanceof FixRefusal) {
      console.error(`set-proof refused: ${clean(error.message)}`);
      return SET_PROOF_EXIT.refused;
    }
    console.error(`board set-proof: ${error instanceof UsageError ? '' : 'unexpected failure: '}${error.message.split('\n').map(clean).join('\n')}`);
    return SET_PROOF_EXIT.usage;
  }
}
