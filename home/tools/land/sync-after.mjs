// Purpose: the machine sync `land` starts after a landing in the setup's own repository (land.mjs): `scripts/sync-machines.mjs
//   --repo <base checkout>` in the background, so nobody runs a sync step by hand and the tick land prints next shows it running.
// Exports: startSyncAfterLand(checkout, env) -> Promise<string>, the line land prints ('' for none).
// Invariants:
// - Starts nothing and prints nothing outside the setup's own repository with its sync script (../board/lib/tick.mjs syncFacts
//   is null), or for a repository path sync refuses (isSyncablePath: a Windows drive letter, a space). In the setup's repository
//   it starts nothing, and says why, for a land on another branch than the main checkout's (sync would bring the machines to
//   that branch), while a sync runs (`sync running`: the next tick offers the newer sha), or when sync's run lock cannot be read.
// - The command is fixed: this node, the repository's own sync script, `--repo <base checkout>`; no shell. The child runs detached
//   (its own process group) and unref'd, with stdin closed and its output in <HOME>/.claude/state/sync/after-land.log, cut to
//   empty at each start and never written through a symlink, a FIFO or a file with a second hard link, so it outlives land.
// - Waits at most START_WAIT_MS for the child to take sync's run lock, so the tick that follows shows `sync running`, not a
//   `do: sync` line. Never throws: any failure is one `sync not started: <why>` line, and land's exit code never changes.
import { spawn } from 'node:child_process';
import { closeSync, constants, ftruncateSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { openPlainFile } from '../../hooks/lib/plain-file.mjs';
import { syncRunning } from '../board/lib/sync-record.mjs';
import { syncFacts } from '../board/lib/tick.mjs';
import { openRepo } from '../git-tidy/lib/repo.mjs';
import { firstLine } from './refusal.mjs';

const LOG_FLAGS = constants.O_WRONLY | constants.O_CREAT; // openPlainFile adds O_NOFOLLOW and O_NONBLOCK
const PRIVATE_FILE = 0o600;
// sync takes its run lock right after reading its arguments and settings, well under a second; past this land goes on, and a
// child still alive counts as started
const START_WAIT_MS = 3000;
const START_STEP_MS = 100;

/** The log of the last sync land started: beside the sync records (sync-record.mjs), under the HOME land runs with. */
const logPathOf = (env) => join(env.HOME || homedir(), '.claude', 'state', 'sync', 'after-land.log');

/** Opens the log for writing, cut to empty. Throws for a symlink, a FIFO, a folder or a file with a second hard link. */
function openLog(path) {
  mkdirSync(dirname(path), { recursive: true });
  const { fd, stat } = openPlainFile(path, LOG_FLAGS, PRIVATE_FILE);
  // O_NOFOLLOW stops only a symlink: a hard link planted at the path would cut one of the owner's own files to empty
  if (stat.nlink > 1) {
    closeSync(fd);
    throw new Error(`the log ${path} has a second hard link; move it away`);
  }
  ftruncateSync(fd, 0);
  return fd;
}

/** Starts `node <script> --repo <dir>` detached, its output in the log; the child keeps its own copy of the log's fd. */
function startChild({ script, dir, logPath, env }) {
  const log = openLog(logPath);
  try {
    const child = spawn(process.execPath, [script, '--repo', dir], { detached: true, stdio: ['ignore', log, log], windowsHide: true, env });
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

/**
 * Starts the machine sync in the background after a landing in the setup's own repository (see the header for when it does not).
 * @param {{ dir: string, base: string }} checkout the base checkout the land moved (land.mjs openBase) and its branch
 * @param {Record<string, string | undefined>} [env] the child's environment; its HOME holds the log and its TMPDIR sync's run lock
 * @returns {Promise<string>} `sync started in the background (pid <n>, log <path>)`, `sync running`, `sync not started: <why>`,
 *   or '' outside the setup's repository; never rejects
 */
export async function startSyncAfterLand({ dir, base }, env = process.env) {
  try {
    const facts = syncFacts({ dir });
    if (facts === null || !facts.isSyncable) return '';
    const mainBase = openRepo(dir, null).base;
    if (mainBase !== base) return `sync not started: landed on ${base}, the main checkout is on ${mainBase}`;
    if (facts.lockProblem !== null) return `sync not started: ${facts.lockProblem}`;
    if (facts.isRunning) return 'sync running';
    const logPath = logPathOf(env);
    const child = startChild({ script: facts.script, dir, logPath, env });
    const why = await waitForLock(child, env);
    return why === null ? `sync started in the background (pid ${child.pid}, log ${logPath})` : `sync not started: ${why}; see ${logPath}`;
  } catch (error) {
    return `sync not started: ${firstLine(String(error?.message ?? error))}`;
  }
}
