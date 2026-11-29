// Purpose: the sync record (plan-core-best, cb-sync-2). scripts/sync-machines.mjs writes the result of every run that reached
//   verify, so the boss's tick can show a machine that is behind or a sync that keeps failing, instead of the failure scrolling
//   away in a background log. Also sync's repo-path check and its run lock, so sync and the tick share one definition of each.
// Exports: isSyncablePath(path), syncLockPath(env), syncRunning(env), syncRecordPath(repoDir, env), readSyncRecord(repoDir, env),
//   writeSyncRecord(repoDir, record, env), nextSyncRecord(previous, run), pastTipProblem(machine, sha, tip).
// File: <HOME>/.claude/state/sync/<repo-key>.json, <repo-key> the land ledger's (land/ledger.mjs repoKey), so every worktree of
//   one repository shares one record. Record:
//   { at, repo, sha, ok, problem, failures, failedSince, machines: [{ machine, sha, ok, at, problem }] }
//   - at: the ISO time of the last run; repo: its --repo folder; sha: the base tip it synced to ('' when it stopped before
//     reading the tip: verify or a crash); problem: why the run itself stopped before any machine ('' when it did not).
//   - ok: every configured machine is at that base tip, synced there by a base run (a `--tag` run never counts).
//   - failures: the failed runs in a row (a run fails on a problem or a machine it did not sync, except a target ssh could not
//     reach: that one is skipped, not a failure; and a machine a land moved past the run's tip: see isMovedPastTip), 0 after a run
//     that failed nothing; failedSince: the time of the first of them ('' when failures is 0). A run that synced every machine it
//     reached and skipped an unreachable one, or found one moved past its tip, is no failure, but not ok.
//   - machines: one entry per configured machine, this machine first. sha: the base tip a base run last synced it to ('' when
//     none); ok: its last run synced it there by a base run; at: the time of that run ('' when none); problem: why not ok
//     (`<machine>: unreachable: ...` or `unreachable: ...` for a target ssh did not reach, `<machine>: the base moved on ...` for
//     one a land moved past the tip).
//     A run updates only the machines it ran (`--targets` runs a subset); an entry of a machine no longer configured is dropped.
// Invariants: only sync writes the record, under its run lock, so there is one writer at a time; the write is a temp file and a
//   rename (hooks/lib/session-store.mjs, 0600, no link followed, never swept), so a reader sees the old or the new record, never
//   half of one. Writer and reader share MAX_RECORD_BYTES. A record that cannot be read is `{ unreadable }`, never a crash.
//   nextSyncRecord reads git only for a machine at another sha than the tip (one `merge-base --is-ancestor` each).
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSessionFile, writeSessionFile } from '../../../hooks/lib/session-store.mjs';
import { readPlainFile } from '../../../hooks/lib/plain-file.mjs';
import { runGit } from '../../git-tidy/lib/git.mjs';
import { repoKey } from '../../land/ledger.mjs';
import { isPidAlive } from '../../land/process-tree.mjs';

// Absolute or ~/..., no space, quote, $, backtick or backslash: the path reaches sync's ssh and scp lines unquoted.
const SYNCABLE_PATH = /^(\/|~\/)[A-Za-z0-9._/+@:~-]*$/;
const RUN_LOCK_NAME = 'sync-machines.lock';
const MAX_LOCK_BYTES = 32; // the lock holds one pid
const MAX_RECORD_BYTES = 64 * 1024; // a record of some 15 machines with problems at their cap
const MAX_PROBLEM_CHARS = 1000; // a problem is the tail of a command's output: a very long line is cut, so the record fits
const NO_RUN_YET = { sha: '', ok: false, at: '', problem: 'no sync recorded yet' };

/**
 * Whether sync accepts the path as its --repo (and as its temp folder): it reaches the ssh and scp lines without quotes.
 * @param {unknown} path the path
 * @returns {boolean} true for an absolute or ~/... path of letters, digits and . _ / + @ : ~ - only
 */
export const isSyncablePath = (path) => typeof path === 'string' && SYNCABLE_PATH.test(path);

/**
 * The run lock that keeps one sync at a time: <tmp>/sync-machines.lock, holding the running sync's pid.
 * @param {object} [env] the environment; its TMPDIR wins over the process's own (os.tmpdir reads only process.env)
 * @returns {string} the lock file's path
 */
export const syncLockPath = (env = process.env) => join(process.platform !== 'win32' && env.TMPDIR ? env.TMPDIR : tmpdir(), RUN_LOCK_NAME);

/**
 * Whether a sync runs now: its run lock names a live pid. A lock left by a killed sync is not a running sync.
 * @param {object} [env] the environment (TMPDIR)
 * @returns {boolean} true while the lock's pid runs
 * @throws {Error} the lock path holds a link, a folder or a FIFO, or cannot be read (sync refuses to run then too)
 */
export function syncRunning(env = process.env) {
  let holder;
  try {
    holder = readPlainFile(syncLockPath(env), MAX_LOCK_BYTES);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  return isPidAlive(Number(holder)); // '' (a sync writing its pid this moment) is 0: not running yet
}

const recordDir = (env) => join(env.HOME || homedir(), '.claude', 'state', 'sync');

/**
 * The sync record of the repository that holds `repoDir`: <HOME>/.claude/state/sync/<repo-key>.json.
 * @param {string} repoDir any folder of the repository
 * @param {object} [env] the environment (HOME)
 * @returns {string} the record's path
 * @throws {Error} git cannot name the repository (repoKey)
 */
export const syncRecordPath = (repoDir, env = process.env) => join(recordDir(env), `${repoKey(repoDir)}.json`);

const isText = (value) => typeof value === 'string';
const isFlag = (value) => typeof value === 'boolean';
const MACHINE_FIELDS = { machine: isText, sha: isText, ok: isFlag, at: isText, problem: isText };
const RECORD_FIELDS = {
  at: isText,
  repo: isText,
  sha: isText,
  ok: isFlag,
  problem: isText,
  failures: (value) => Number.isSafeInteger(value) && value >= 0,
  failedSince: isText,
  machines: (value) => Array.isArray(value) && value.every((entry) => hasFields(MACHINE_FIELDS, entry)),
};

function hasFields(fields, value) {
  return value !== null && typeof value === 'object' && Object.entries(fields).every(([name, check]) => check(value[name]));
}

/**
 * The last sync record of the repository that holds `repoDir`.
 * @param {string} repoDir any folder of the repository
 * @param {object} [env] the environment (HOME)
 * @returns {object | null | { unreadable: string }} the record (see the header); null before the first sync that reached
 *   verify; `{ unreadable }` with why when the file is a link, too big, torn or not a record
 * @throws {Error} git cannot name the repository (repoKey)
 */
export function readSyncRecord(repoDir, env = process.env) {
  const path = syncRecordPath(repoDir, env);
  const text = readSessionFile(recordDir(env), repoKey(repoDir), MAX_RECORD_BYTES);
  if (text === null) return null;
  if (text === undefined) return { unreadable: `${path} is not a plain file of yours, or over ${MAX_RECORD_BYTES} bytes` };
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { unreadable: `${path} is not JSON (${error.message})` };
  }
  return hasFields(RECORD_FIELDS, value) ? value : { unreadable: `${path} is not a sync record` };
}

/**
 * Replaces the sync record of the repository that holds `repoDir` (temp file and rename). Only sync calls it, under its run lock.
 * @param {string} repoDir any folder of the repository
 * @param {object} record the new record (nextSyncRecord's result)
 * @param {object} [env] the environment (HOME)
 * @throws {Error} the record is over MAX_RECORD_BYTES, its folder or file is not a plain one of yours, the write failed, or git
 *   cannot name the repository
 */
export function writeSyncRecord(repoDir, record, env = process.env) {
  const path = syncRecordPath(repoDir, env);
  const text = `${JSON.stringify(record, null, 2)}\n`;
  if (Buffer.byteLength(text) > MAX_RECORD_BYTES) throw new Error(`the sync record for ${path} is over ${MAX_RECORD_BYTES} bytes`);
  if (!writeSessionFile(recordDir(env), repoKey(repoDir), text, { sweep: false })) {
    throw new Error(`cannot write the sync record ${path}: its folder or file is not a plain one of yours, or the write failed`);
  }
}

const capped = (problem) => problem.slice(0, MAX_PROBLEM_CHARS);

/**
 * The problem sync writes for a machine at another sha than the tip after its install; isMovedPastTip matches it whole, so the
 * writer (scripts/sync/machines.mjs syncMachine) and this reader share one text.
 * @param {string} machine the machine's name
 * @param {string} sha the sha the machine is at (sync passes 'an unreadable sha' when it read none)
 * @param {string} tip the base tip the run synced to
 * @returns {string} the problem text
 */
export const pastTipProblem = (machine, sha, tip) => `${machine}: at ${sha} after the install, not the tip ${tip}`;

/**
 * Whether a land moved the base on during the run and the machine's install ended at that newer commit: sync reads the tip at its
 * start, so its check after the install (scripts/sync/machines.mjs syncMachine) finds the machine at a sha past it. That machine is
 * ahead, not broken, so it is no failure: the land queued one more sync after this one (land/sync-after.mjs), which checks the
 * machines at the new tip. A machine at any other sha (not past the tip, or one this checkout lacks) stays a failure.
 * @param {object} row sync's row ({ machine, synced, sha, problem })
 * @param {{ repo: string, sha: string }} run the run's --repo folder and the base tip it read
 * @returns {boolean} true when the row's only problem is the tip it passed
 */
function isMovedPastTip(row, { repo, sha }) {
  if (row.synced || row.sha === '' || row.problem !== pastTipProblem(row.machine, row.sha, sha)) return false;
  // exit 0: the tip is an ancestor of the machine's sha; 1 (it is not) and 128 (a sha this checkout lacks) are a real mismatch
  return runGit(repo, ['merge-base', '--is-ancestor', sha, row.sha]).status === 0;
}

/**
 * A machine's entry after this run ran it: ok only when a base run synced it, else its last base sha stays with the problem
 * (for one moved past the tip, that the next sync takes it on).
 */
function machineEntry(old, row, { at, tag, isMoved }) {
  if (isMoved) {
    const problem = `${row.machine}: the base moved on to ${row.sha} during the sync (a land); the next sync checks it there`;
    return { machine: row.machine, sha: old.sha, ok: false, at, problem };
  }
  if (!row.synced) return { machine: row.machine, sha: old.sha, ok: false, at, problem: capped(row.problem) };
  if (tag) return { machine: row.machine, sha: old.sha, ok: false, at, problem: `synced by a --tag ${tag} run, which never counts as the base: sync again without --tag` };
  return { machine: row.machine, sha: row.sha, ok: true, at, problem: '' };
}

/**
 * The record after a run, merged with the one before it (see the header for each field). Runs git for a machine at another sha
 * than the tip (isMovedPastTip).
 * @param {object | null} previous the record before (readSyncRecord's), null when there is none or it was unreadable
 * @param {{ at: string, repo: string, sha: string, tag: string, configured: string[], rows: object[], problem: string }} run
 *   at: this run's ISO time; sha: the base tip it synced to ('' when it stopped before); tag: the --tag ('' for a base run);
 *   configured: every machine name, this machine first; rows: sync's rows ({ machine, synced, unreachable, sha, problem }, none
 *   when it stopped before the machines; an unreachable row, or one moved past the tip, is not a failure); problem: why it stopped
 *   before the machines ('' when it did not); repo: the checkout git reads for a row at another sha than the tip
 * @returns {object} the new record
 */
export function nextSyncRecord(previous, { at, repo, sha, tag, configured, rows, problem }) {
  const before = new Map((previous?.machines ?? []).map((entry) => [entry.machine, entry]));
  const ran = new Map(rows.map((row) => [row.machine, row]));
  const moved = new Set(rows.filter((row) => isMovedPastTip(row, { repo, sha })).map((row) => row.machine));
  const machines = configured.map((machine) => {
    const old = before.get(machine) ?? { machine, ...NO_RUN_YET };
    const row = ran.get(machine);
    return row ? machineEntry(old, row, { at, tag, isMoved: moved.has(machine) }) : old;
  });
  // A target that is off or out of reach is skipped and says so, a machine a land moved past the tip waits for the next sync;
  // only a machine sync reached and could not sync is a failure.
  const isFailed = problem !== '' || rows.some((row) => !row.synced && !row.unreachable && !moved.has(row.machine));
  const wasFailing = (previous?.failures ?? 0) > 0;
  return {
    at,
    repo,
    sha,
    ok: !isFailed && sha !== '' && machines.every((entry) => entry.ok && entry.sha === sha),
    problem: capped(problem),
    failures: isFailed ? (previous?.failures ?? 0) + 1 : 0,
    failedSince: isFailed ? (wasFailing ? previous.failedSince : at) : '',
    machines,
  };
}
