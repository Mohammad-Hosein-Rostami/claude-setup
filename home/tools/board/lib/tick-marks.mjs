// Purpose: the job's tess marks that `board tick` reads beside git (written only by `tick --mark-tess`, `board start --tess` and
//   `board done`): which feature tess was started on, at which base sha and when, and tess's verdict once it returned.
// Exports: readMarks(repo, job, env) -> marks, writeMark({ repo, plan, feature, sha, qa, env, nowMs }) -> the marks file's path,
//   writeDone({ repo, job, plan, feature, sha, at, verdict, env, nowMs }) -> { file, markedNow, markSha, markAt }.
// Invariants: the boundary of the tick for marks, as tick-plan.mjs is for plans: a marks file that is not valid throws UsageError,
//   never a guess. Job and feature ids are NAMEs (tick-plan.mjs isName). Marks live per repository and job in
//   `<repoStateDir>/marks-<job>.json` (tick-jobs.mjs; an old `<boardDir>/jobs/<job>.json` is read when that file is not there yet,
//   and never written) as `{ "<feature>": { "sha": "<40-hex>", "at": "<ISO>", "qa"?: "<text>", "by"?: "done", "done"?: { "verdict":
//   "ok" | "must-fix", "at": "<ISO>" } } }`, written through session-store.mjs: a temp file and a rename, no link followed, 0600,
//   never swept (a job may wait more than a week). Only `board done` adds a `done`: at the mark's sha, or with a new mark
//   (`by: "done"`) for a feature with none. Every read and write of a job's marks runs under `marks-<job>.lock` beside them
//   (tick-jobs.mjs withStateLock), so parallel `--mark-tess` and `done` calls never drop each other's change (concurrency R3).
import { join } from 'node:path';
import { UsageError, gitFlag } from '../../git-tidy/lib/git.mjs';
import { privateFolder, readSessionFile, writeSessionFile } from '../../../hooks/lib/session-store.mjs';
import { boardDir } from './refresh.mjs';
import { repoStateDir, withStateLock } from './tick-jobs.mjs';
import { FULL_SHA, isName, isObject } from './tick-plan.mjs';

const MAX_MARKS_BYTES = 64 * 1024;
const MARKS_PREFIX = 'marks-';
// tess's verdicts on a mark (`board done --verdict`): only `ok` checks a feature (tick-features.mjs)
const VERDICTS = Object.freeze(['ok', 'must-fix']);

const oldMarksDir = (env) => join(boardDir(env), 'jobs'); // before marks were kept per repository: read, never written
const marksName = (job) => `${MARKS_PREFIX}${job}`;
const isTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const isDone = (done) => isObject(done) && VERDICTS.includes(done.verdict) && isTime(done.at);
const isMark = (mark) => isObject(mark) && FULL_SHA.test(mark.sha) && isTime(mark.at)
  && (mark.qa === undefined || typeof mark.qa === 'string') && (mark.done === undefined || isDone(mark.done));

/** The job's marks file and its text: the per-repository one, else the old one; text null when neither is there. */
function marksText(repo, job, env) {
  const dir = repoStateDir(repo.dir, env);
  const text = readSessionFile(dir, marksName(job), MAX_MARKS_BYTES);
  if (text !== null) return { file: join(dir, `${marksName(job)}.json`), text };
  return { file: join(oldMarksDir(env), `${job}.json`), text: readSessionFile(oldMarksDir(env), job, MAX_MARKS_BYTES) };
}

/**
 * The tess marks of a job: which feature tess was started on, at which base sha and when, and tess's verdict once it returned.
 * @param {{ dir: string }} repo openRepo's result: marks are kept per repository
 * @param {string} job the plan's job (a NAME)
 * @param {object} [env] the environment (HOME), process.env by default
 * @returns {Record<string, { sha: string, at: string, qa?: string, done?: { verdict: string, at: string } }>} the marks, {} when
 *   the job has none yet; a mark with no `done` is one tess has not returned on (an older marks file has none)
 * @throws {UsageError} the file is a link, too big, not JSON or holds a bad mark (delete it, or fix the named entry)
 */
export function readMarks(repo, job, env = process.env) {
  const { file, text } = marksText(repo, job, env);
  if (text === null) return {};
  if (text === undefined) throw new UsageError(`cannot read the tess marks ${file}: not a plain file of yours, or over ${MAX_MARKS_BYTES} bytes`);
  let marks;
  try {
    marks = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`the tess marks ${file} are not JSON (${error.message}); delete the file to start the marks again`, { cause: error });
  }
  const bad = isObject(marks) ? Object.keys(marks).find((feature) => !isName(feature) || !isMark(marks[feature])) : '(the whole file)';
  if (bad !== undefined) throw new UsageError(`the tess marks ${file} hold a bad entry ${JSON.stringify(bad)}; fix or delete it`);
  return marks;
}

/**
 * Applies `change` to the job's marks under their lock and writes its result: the one read-modify-write of a marks file.
 * @param {{ dir: string }} repo openRepo's result
 * @param {string} job the job (a NAME)
 * @param {object} env the environment (HOME)
 * @param {(marks: object) => object | null} change the marks to write, or null to write nothing
 * @returns {string | null} the marks file written, null when `change` gave null
 * @throws {UsageError} the folder or file is not a plain one of yours, another call held the lock the whole wait, the marks
 *   cannot be read (readMarks)
 */
function changeMarks(repo, job, env, change) {
  const name = marksName(job);
  const dir = repoStateDir(repo.dir, env);
  const file = join(dir, `${name}.json`);
  const notPlain = `cannot write the tess marks ${file}: its folder or file is not a plain one of yours`;
  if (privateFolder(dir) === undefined) throw new UsageError(notPlain); // the lock file goes in it, so it must be there first
  return withStateLock(join(dir, `${name}.lock`), `another --mark-tess or done is writing ${file}; run it again`, () => {
    const marks = change(readMarks(repo, job, env));
    if (marks === null) return null;
    if (!writeSessionFile(dir, name, `${JSON.stringify(marks, null, 2)}\n`, { sweep: false })) throw new UsageError(notPlain);
    return file;
  });
}

/** Refuses a new mark the plan cannot take: `feature` (given by `flag`) not in the plan, or `sha` not on the base. */
function checkNewMark(repo, plan, { feature, sha, flag }) {
  const ids = plan.features.map((entry) => entry.id);
  if (!ids.includes(feature)) throw new UsageError(`${flag} ${JSON.stringify(feature)} is no feature of the plan (${ids.join(', ')})`);
  if (!gitFlag(repo.dir, ['merge-base', '--is-ancestor', sha, repo.baseRef])) throw new UsageError(`--sha ${sha} is not on ${repo.base}: tess runs on the base`);
}

/**
 * Marks a feature as given to tess at a base sha (`tick --mark-tess`), keeping the job's other marks (an old marks file's too).
 * The new mark replaces the feature's old one, its `done` too: a verdict belongs to the tess run of its own mark.
 * @param {{ repo: object, plan: object, feature: string, sha: string, qa?: string, env?: object, nowMs?: number }} mark openRepo's
 *   result, the plan (readPlan), the feature, the full base sha tess runs on, the qa level tess was given (kept only when given),
 *   the environment (HOME) and now (epoch ms; the mark's `at` is its ISO form)
 * @returns {string} the marks file written
 * @throws {UsageError} the feature is not in the plan, the sha is not on the base, or changeMarks's reasons
 */
export function writeMark({ repo, plan, feature, sha, qa, env = process.env, nowMs = Date.now() }) {
  checkNewMark(repo, plan, { feature, sha, flag: '--mark-tess' });
  const mark = { sha, at: new Date(nowMs).toISOString(), ...(qa === undefined ? {} : { qa }) };
  return changeMarks(repo, plan.job, env, (marks) => ({ ...marks, [feature]: mark }));
}

/**
 * Records tess's verdict in the mark of `feature` at `sha` (`board done`, run by tess when it returns), keeping every other mark. Only
 * the mark at that sha takes it, and with `at` only the mark written then: a tess started on an older mark cannot check a newer one,
 * at the same sha either. A feature with no mark gets one with the verdict in one write, by its plan's checks (checkNewMark).
 * @param {{ repo: object, job: string, plan?: object | null, feature: string, sha: string, at?: string | null, verdict: string, env?: object,
 *   nowMs?: number }} done openRepo's result, the job and feature (NAMEs), the job's remembered plan (readPlan) or null, the full sha,
 *   the mark's ISO `at` or null, one of VERDICTS, the environment (HOME) and now
 * @returns {{ file: string | null, markedNow: boolean, markSha: string | null, markAt: string | null }} the file written (null: the
 *   mark is at another sha or `at`), whether the mark is new, and the found mark's sha and `at` (null with none)
 * @throws {UsageError} a flag not in its format, no mark and no plan, checkNewMark's or changeMarks's reasons
 */
export function writeDone({ repo, job, plan = null, feature, sha, at = null, verdict, env = process.env, nowMs = Date.now() }) {
  if (!isName(job)) throw new UsageError(`--job ${JSON.stringify(job)} is no job name (letters, digits, - and _)`);
  if (!isName(feature)) throw new UsageError(`--tess ${JSON.stringify(feature)} is no feature name (letters, digits, - and _)`);
  if (!FULL_SHA.test(sha ?? '')) throw new UsageError(`--sha needs the full 40-character sha of the tess mark, got ${JSON.stringify(sha)}`);
  if (at !== null && !isTime(at)) throw new UsageError(`--at needs the ISO time of the tess mark, got ${JSON.stringify(at)}`);
  if (!VERDICTS.includes(verdict)) throw new UsageError(`--verdict needs ${VERDICTS.join(' or ')}, got ${JSON.stringify(verdict)}`);
  const done = { verdict, at: new Date(nowMs).toISOString() };
  let old; // the feature's mark under the lock (own keys only, as planState reads them: `constructor` has no inherited mark)
  const file = changeMarks(repo, job, env, (marks) => {
    old = Object.hasOwn(marks, feature) ? marks[feature] : undefined;
    if (old !== undefined) return old.sha === sha && (at === null || old.at === at) ? { ...marks, [feature]: { ...old, done } } : null;
    if (plan === null) throw new UsageError(`job ${job} is no remembered plan: tick once with --plan <its pieces.json>`);
    checkNewMark(repo, plan, { feature, sha, flag: '--tess' });
    return { ...marks, [feature]: { sha, at: done.at, by: 'done', done } };
  });
  return { file, markedNow: old === undefined, markSha: old?.sha ?? null, markAt: old?.at ?? null };
}
