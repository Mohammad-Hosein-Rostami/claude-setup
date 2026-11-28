// Purpose: the machine sync `land` starts after a landing in the setup's own repository (land.mjs): `scripts/sync-machines.mjs
//   --repo <base checkout>` in the background, so nobody runs a sync step by hand and the tick land prints next shows it running.
//   A land while a sync runs queues one more sync after it: the running one read the base tip before this land moved it.
// Exports: startSyncAfterLand(checkout, env) -> Promise<string>, the line land prints ('' for none). Run as a script,
//   `node sync-after.mjs --queued <base checkout> <base>`, it is the waiter of a queued sync (queueSync starts it).
// Invariants:
// - Starts nothing and prints nothing outside the setup's own repository with its sync script (../board/lib/tick.mjs syncFacts
//   is null), or for a repository path sync refuses (isSyncablePath: a Windows drive letter, a space). In the setup's repository
//   it starts nothing, and says why, for a land on another branch than the main checkout's (sync would bring the machines to
//   that branch), or when sync's run lock cannot be read.
// - While a sync runs it queues one more: a waiter process checks every QUEUE_STEP_MS, for at most QUEUE_WAIT_MS, whether that
//   sync still runs, then starts the sync as land does, so the newer sha reaches the machines. At most one waiter at a time: its
//   pid is in <HOME>/.claude/state/sync/after-land.queued, a land while it lives queues none, and a dead pid there is no waiter.
//   The waiter removes that file before it starts the sync, so a land while the queued sync runs queues the next one.
// - The command is fixed: this node, the repository's own sync script, `--repo <base checkout>` (or this file with `--queued`
//   for the waiter); no shell. The child runs detached (its own process group) and unref'd, with stdin closed and its output in
//   <HOME>/.claude/state/sync/after-land.log, never written through a symlink, a FIFO or a file with a second hard link, so it
//   outlives land. The log is cut to empty when land starts the sync; the waiter and its sync add to it, so the run before
//   theirs stays readable.
// - Waits at most START_WAIT_MS for the child to take sync's run lock, so the tick that follows shows `sync running`, not a
//   `do: sync` line. Never throws: any failure is one `sync not started: <why>` line, and land's exit code never changes.
import { spawn } from 'node:child_process';
import { closeSync, constants, ftruncateSync, mkdirSync, rmSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openPlainFile, readPlainFile } from '../../hooks/lib/plain-file.mjs';
import { syncRunning } from '../board/lib/sync-record.mjs';
import { syncFacts } from '../board/lib/tick.mjs';
import { openRepo } from '../git-tidy/lib/repo.mjs';
import { isPidAlive } from '../long-run/lib/run-store.mjs';
import { firstLine } from './refusal.mjs';

const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT; // openPlainFile adds O_NOFOLLOW and O_NONBLOCK
const APPEND_FLAGS = WRITE_FLAGS | constants.O_APPEND;
const PRIVATE_FILE = 0o600;
// sync takes its run lock right after reading its arguments and settings, well under a second; past this land goes on, and a
// child still alive counts as started
const START_WAIT_MS = 3000;
const START_STEP_MS = 100;
// A sync's longest steps have alarms of some 16 minutes together (sync-machines.mjs: a remote read, the transfer, the remote
// install); a sync still running after an hour hangs, and the waiter leaves the newer sha to the tick's `do: sync` line.
const MS_PER_MINUTE = 60 * 1000;
const QUEUE_WAIT_MS = 60 * MS_PER_MINUTE;
const QUEUE_STEP_MS = 1000; // the queued sync starts within a second of the one before it ending
const MAX_PID_BYTES = 32; // the queue file holds one pid
const QUEUED_FLAG = '--queued';
const HUNG_SYNC = `queued sync not started: a sync still ran after ${QUEUE_WAIT_MS / MS_PER_MINUTE} minutes; run the tick's do: sync once it ended`;
const THIS_SCRIPT = fileURLToPath(import.meta.url);

/** The folder of the sync records (sync-record.mjs), under the HOME land runs with: it also holds the log and the queue file. */
const stateDirOf = (env) => join(env.HOME || homedir(), '.claude', 'state', 'sync');
const logPathOf = (env) => join(stateDirOf(env), 'after-land.log');
const queuePathOf = (env) => join(stateDirOf(env), 'after-land.queued');

/** Opens a file of the sync state folder for writing (made when missing). Throws for a symlink, FIFO, folder or second hard link. */
function openStateFile(path, flags) {
  mkdirSync(dirname(path), { recursive: true });
  const { fd, stat } = openPlainFile(path, flags, PRIVATE_FILE);
  // O_NOFOLLOW stops only a symlink: a hard link planted at the path would cut or fill one of the owner's own files
  if (stat.nlink > 1) {
    closeSync(fd);
    throw new Error(`${path} has a second hard link; move it away`);
  }
  return fd;
}

/** Opens the log: cut to empty, or added to (keepLog) by the waiter and its sync while the run before them may still write it. */
function openLog(path, keepLog) {
  const fd = openStateFile(path, keepLog ? APPEND_FLAGS : WRITE_FLAGS);
  if (!keepLog) ftruncateSync(fd, 0);
  return fd;
}

/** Starts `node <args>` detached, its output in the log; the child keeps its own copy of the log's fd. */
function startChild({ args, logPath, keepLog, env }) {
  const log = openLog(logPath, keepLog);
  try {
    const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', log, log], windowsHide: true, env });
    child.unref();
    return child;
  } finally {
    closeSync(log);
  }
}

/** Waits for the child to take sync's run lock: null when it did or still runs, else why it did not start (it exited, or failed). */
async function waitForLock(child, env) {
  let ended = null;
  child.once('error', (error) => { ended = `it could not start (${firstLine(error.message)})`; });
  child.once('exit', (code, signal) => { ended = `it exited at once (${signal ?? `exit ${code}`})`; });
  for (let waited = 0; waited < START_WAIT_MS; waited += START_STEP_MS) {
    if (syncRunning(env)) return null;
    if (ended !== null) return ended;
    await sleep(START_STEP_MS);
  }
  return ended;
}

/** The pid of the waiter of a queued sync, or null when none waits (no queue file, or its pid runs no more). Throws for a link. */
function waiterPid(env) {
  let text;
  try {
    text = readPlainFile(queuePathOf(env), MAX_PID_BYTES);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const pid = Number(text);
  return isPidAlive(pid) ? pid : null;
}

/** While a sync runs: starts the waiter of one more sync after it, unless one waits already, and puts its pid in the queue file. */
function queueSync({ dir, base }, env) {
  const waiting = waiterPid(env);
  if (waiting !== null) return `sync running; one more sync is queued already (pid ${waiting})`;
  const logPath = logPathOf(env);
  const waiter = startChild({ args: [THIS_SCRIPT, QUEUED_FLAG, dir, base], logPath, keepLog: true, env });
  // a spawn that failed has no pid, checked next; its 'error' event comes later, and one with no listener would crash land
  waiter.once('error', () => {});
  if (waiter.pid === undefined) return 'sync running; one more sync not queued: its waiter did not start';
  const queue = openStateFile(queuePathOf(env), WRITE_FLAGS);
  try {
    ftruncateSync(queue, 0);
    writeSync(queue, String(waiter.pid));
  } finally {
    closeSync(queue);
  }
  return `sync running; one more sync queued after it (pid ${waiter.pid}, log ${logPath})`;
}

/**
 * Starts the machine sync in the background after a landing in the setup's own repository (see the header for when it does not).
 * @param {{ dir: string, base: string, keepLog?: boolean }} checkout the base checkout the land moved (land.mjs openBase) and its
 *   branch; keepLog: add to the log, not cut it (the waiter's sync)
 * @param {Record<string, string | undefined>} [env] the child's environment; its HOME holds the log and its TMPDIR sync's run lock
 * @returns {Promise<string>} `sync started in the background (pid <n>, log <path>)`, `sync running; one more sync queued after it
 *   (pid <n>, log <path>)`, `sync running; one more sync is queued already (pid <n>)`, `sync not started: <why>`, or '' outside
 *   the setup's repository; never rejects
 */
export async function startSyncAfterLand({ dir, base, keepLog = false }, env = process.env) {
  try {
    const facts = syncFacts({ dir });
    if (facts === null || !facts.isSyncable) return '';
    const mainBase = openRepo(dir, null).base;
    if (mainBase !== base) return `sync not started: landed on ${base}, the main checkout is on ${mainBase}`;
    if (facts.lockProblem !== null) return `sync not started: ${facts.lockProblem}`;
    if (facts.isRunning) return queueSync({ dir, base }, env);
    const logPath = logPathOf(env);
    const child = startChild({ args: [facts.script, '--repo', dir], logPath, keepLog, env });
    const why = await waitForLock(child, env);
    return why === null ? `sync started in the background (pid ${child.pid}, log ${logPath})` : `sync not started: ${why}; see ${logPath}`;
  } catch (error) {
    return `sync not started: ${firstLine(String(error?.message ?? error))}`;
  }
}

/** Waits while a sync runs, at most QUEUE_WAIT_MS: true once none runs, false when one still runs then. */
async function waitForSyncEnd(env) {
  for (let waited = 0; waited < QUEUE_WAIT_MS; waited += QUEUE_STEP_MS) {
    if (!syncRunning(env)) return true;
    await sleep(QUEUE_STEP_MS);
  }
  return !syncRunning(env);
}

/**
 * The waiter of a queued sync: once the running sync ended, frees the queue and starts the sync as land does, its line in the
 * log (its stdout). The queue is freed first, so a land while this sync runs queues the next one.
 * @param {string} dir the base checkout the land moved
 * @param {string} base its branch
 * @param {Record<string, string | undefined>} env the environment land gave it
 */
async function runQueuedSync(dir, base, env) {
  let line = null;
  try {
    if (!(await waitForSyncEnd(env))) line = HUNG_SYNC;
  } catch (error) {
    line = `queued sync not started: ${firstLine(String(error?.message ?? error))}`;
  } finally {
    rmSync(queuePathOf(env), { force: true });
  }
  console.log(line ?? (await startSyncAfterLand({ dir, base, keepLog: true }, env)));
}

if (process.argv[2] === QUEUED_FLAG && resolve(process.argv[1] ?? '') === THIS_SCRIPT) {
  await runQueuedSync(process.argv[3], process.argv[4], process.env);
}
