// Purpose: the board's own added pieces of a lex job (plan strong-checks, stc-6): the fix pieces `board start --fix --job <job>`
//   adds live in `added-<job>.pieces.json`, not in lex's pieces.json, so a lex re-plan keeps them; every board command reads the
//   job's plan as lex's plan with them merged in (readJobPlan).
// Exports: FIXES_FILE, the file name of the repository's own fixes plan; addedPath(repoDir, job, env) -> path;
//   isFixesPlan(path, repoDir, env) -> boolean; readJobPlan(path, repo, env) -> plan (readPlan's shape, the added pieces merged in);
//   replaceAdded(repo, planPath, addedFile, raw), the checked write of the added file.
// Invariants: the added file is `<repoStateDir>/added-<job>.pieces.json` (tick-jobs.mjs repoStateDir, mode FILE_MODE 0600) and holds
//   `{ job, base, pieces }`. Only lib/start-fix.mjs (`start --fix --job`) and lib/set-proof.mjs write it, each under `<file>.lock`
//   (tick-jobs.mjs withStateLock) and through replaceAdded: a temp file `<file>.<pid>.tmp`, the merged check, a rename. A crash
//   leaves the old file and at most a temp file the next writer removes (start-fix.mjs removeDeadTemps). The file counts only
//   while its `base` equals lex's plan's (a re-plan keeps the base): an earlier plan's file is ignored, and the next fix replaces
//   it. A piece id lex's plan has is lex's, and the added piece of that id is ignored. The merged plan passes readPlan's own
//   checks (ids, features, branches, cycles). The fixes plan has no added file: its fixes are its own pieces. A torn or
//   hand-edited added file is refused as `added pieces <path>: <problem>`, never read as empty; only a missing one is none.
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError } from '../../git-tidy/lib/git.mjs';
import { readPlainFile } from '../../../hooks/lib/plain-file.mjs';
import { FILE_MODE } from '../../../hooks/lib/session-store.mjs';
import { repoStateDir } from './tick-jobs.mjs';
import { FULL_SHA, checkRawPlan, isObject, normalPlan, planProblemIn, readRawPlan } from './tick-plan.mjs';

/** The file name of the repository's own fixes plan in its repoStateDir (start-fix.mjs makes it on the first fix). */
export const FIXES_FILE = 'fixes.pieces.json';
const MAX_ADDED_BYTES = 1024 * 1024; // tick-plan.mjs MAX_PLAN_BYTES: an added file is never bigger than a plan the board reads
const TEMP_SUFFIX = '.tmp'; // `<file>.<pid>.tmp`: the name start-fix.mjs removeDeadTemps clears after a crash

const addedRefusal = (file, problem, cause) => new UsageError(`added pieces ${file}: ${problem}`, { cause });
/** Whether `list` is absent or empty: start --fix writes no `after` or `waits`, so one in the added file is a hand edit. */
const isNoList = (list) => list === undefined || (Array.isArray(list) && list.length === 0);
const isFixList = (pieces) => Array.isArray(pieces) && pieces.every((piece) => isObject(piece) && isNoList(piece.after) && isNoList(piece.waits));

/**
 * The path of a job's added file.
 * @param {string} repoDir the repository's folder
 * @param {string} job the job, a NAME (readPlan checks it)
 * @param {object} [env] the environment (HOME)
 * @returns {string} `<repoStateDir>/added-<job>.pieces.json`
 */
export const addedPath = (repoDir, job, env = process.env) => join(repoStateDir(repoDir, env), `added-${job}.pieces.json`);

/**
 * Whether `path` is the repository's own fixes plan, which takes its fixes as its own pieces and has no added file.
 * @param {string} path a remembered plan's path
 * @param {string} repoDir the repository's folder
 * @param {object} [env] the environment (HOME)
 * @returns {boolean} true for `<repoStateDir>/fixes.pieces.json`
 */
export const isFixesPlan = (path, repoDir, env = process.env) => path === join(repoStateDir(repoDir, env), FIXES_FILE);

/** The added file's raw pieces for lex's checked raw plan: none when the file is missing or an earlier plan's; refuses any other problem. */
function readAdded(file, raw) {
  let text;
  try {
    text = readPlainFile(file, MAX_ADDED_BYTES);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw addedRefusal(file, `it cannot be read (${error.message})`, error);
  }
  let added;
  try {
    added = JSON.parse(text);
  } catch (error) {
    throw addedRefusal(file, `it is not JSON (${error.message})`, error);
  }
  if (!isObject(added)) throw addedRefusal(file, 'it is not a JSON object');
  if (added.job !== raw.job) throw addedRefusal(file, `its "job" is not ${raw.job}, the job of its plan`);
  if (typeof added.base !== 'string' || !FULL_SHA.test(added.base)) throw addedRefusal(file, `"base" must be the full 40-hex sha of its plan's base`);
  if (added.base !== raw.base) return []; // an earlier plan's file of this slug: ignored, and the next fix replaces it
  if (!isFixList(added.pieces)) throw addedRefusal(file, 'it needs a "pieces" list of objects with no "after" or "waits" (start --fix writes neither)');
  return added.pieces;
}

/** Lex's checked raw plan with the added pieces whose id it lacks, as readPlan returns a plan; refuses a merge readPlan would refuse. */
function withAdded(repo, raw, addedFile) {
  const lexIds = new Set(raw.pieces.map((piece) => piece.id));
  const extra = readAdded(addedFile, raw).filter((piece) => !lexIds.has(piece.id));
  if (extra.length === 0) return normalPlan(raw);
  // a re-plan may drop the feature a fix belongs to: the fix keeps it as a bare `{ id }`, once
  const featureIds = new Set(raw.features.map((feature) => feature.id));
  const missing = [...new Set(extra.map((piece) => piece.feature))].filter((id) => !featureIds.has(id));
  const merged = { ...raw, features: [...raw.features, ...missing.map((id) => ({ id }))], pieces: [...raw.pieces, ...extra] };
  const problem = planProblemIn(merged, repo);
  if (problem !== null) throw addedRefusal(addedFile, problem);
  return normalPlan(merged);
}

/**
 * Reads a remembered plan as every board command sees it: lex's pieces.json, read once, with the board's added pieces of its job
 * merged in; the fixes plan as readPlan reads it. Never writes.
 * @param {string} path the plan's pieces.json
 * @param {{ dir: string }} repo openRepo's result (see tick-plan.mjs readPlan)
 * @param {object} [env] the environment (HOME)
 * @returns {object} the plan in readPlan's shape
 * @throws {UsageError} lex's own `plan <path>: <problem>` first, then `added pieces <added file>: <problem>`
 */
export function readJobPlan(path, repo, env = process.env) {
  const raw = readRawPlan(path);
  checkRawPlan(path, raw, repo);
  if (isFixesPlan(path, repo.dir, env)) return normalPlan(raw);
  return withAdded(repo, raw, addedPath(repo.dir, raw.job, env));
}

/**
 * Writes the added file as `<addedFile>.<pid>.tmp`, checks it merged into lex's plan and renames it over the file; the temp file
 * never stays. The caller holds `<addedFile>.lock`.
 * @param {{ dir: string }} repo openRepo's result
 * @param {string} planPath lex's pieces.json of the job
 * @param {string} addedFile the job's added file (addedPath)
 * @param {{ job: string, base: string, pieces: object[] }} raw the file's whole new content
 * @throws {UsageError} lex's own `plan <planPath>: <problem>`, or `the fix would make the added pieces <addedFile> invalid: <problem>`
 */
export function replaceAdded(repo, planPath, addedFile, raw) {
  const lexRaw = readRawPlan(planPath);
  checkRawPlan(planPath, lexRaw, repo);
  const temp = `${addedFile}.${process.pid}${TEMP_SUFFIX}`;
  try {
    rmSync(temp, { force: true }); // our own pid's: left by an earlier process that had it, as the caller holds the lock
    writeFileSync(temp, `${JSON.stringify(raw, null, 2)}\n`, { flag: 'wx', mode: FILE_MODE });
    try {
      withAdded(repo, lexRaw, temp);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      throw new UsageError(`the fix would make the added pieces ${addedFile} invalid: ${error.message.slice(`added pieces ${temp}: `.length)}`, { cause: error });
    }
    renameSync(temp, addedFile);
  } finally {
    rmSync(temp, { force: true });
  }
}
