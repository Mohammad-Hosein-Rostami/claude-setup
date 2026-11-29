#!/usr/bin/env node
// Purpose: brings this machine and each sync target to the base tip, or the targets to a phase tag, and installs the setup.
//   The base is the branch checked out in --repo (no option names it); each target follows it. It also checks that every machine
//   runs the same pinned Claude Code. It replaces the sync-machines workflow.
// Usage: node scripts/sync-machines.mjs --repo <abs or ~/path> [--tag <tag>] [--targets <name,...>] [--json]
//   land runs it after each land in this repository; run it by hand for a sync the tick says did not start or failed, or with
//   `--tag` or `--targets`: `node scripts/sync-machines.mjs --repo "$PWD"` from the repo folder syncs the PC (the default
//   target `pc` over `ssh pc`). Targets come from settings/local.json `claudeSetup.syncTargets`.
// Steps: verify (tag, a branch checked out with a plain name that is no work branch (lane/*, test/*, worktree-agent-*),
//   no tracked changes; open lanes are not checked; the removed --base, --checks and --row options exit 2), versions (one
//   claude version, channel and pin on every machine, at or above CLAUDE_FLOOR (2.1.326, in
//   scripts/sync/cli-checks.mjs), on the local.json pin), then per machine side by side: install on this machine; on a
//   target a git bundle, the same branch fast-forward only with no tracked changes and no detached HEAD there (a pull when it is checked out, else a
//   fetch into it and a switch to it; or a fetched tag), the shared local values, install, then the version and
//   DISABLE_UPDATES read again. Never pushes; never touches a project repo.
// Output: one line per machine, `<machine>: synced sha <40-hex> install <exit>`, plus ` node <path>` for a target, then
//   `result: <machine> synced|unreachable|NOT synced, ...` (or a JSON array with --json): { machine, synced, unreachable, sha,
//   installExit, node, problem }. installExit is install.sh's exit on this machine and the exit of the remote pull-and-install line
//   on a target; null when the install did not run. node is the node a target's install ran ('' on this machine or when unread).
//   A target ssh cannot reach is `NOT synced (unreachable)` in its row, `unreachable` in the result line, and its problem starts
//   with `unreachable:` (a claude not found there is another problem). It is skipped, every machine that is reachable still
//   syncs, and the sync record does not count it as a failed run.
// Exit: 0 every machine synced (installed with exit 0 and at the tip: the base branch's sha, or the tag's commit on a target of a
//   --tag run), 1 a machine is not synced, failed or unreachable (its row and the result line say which), 2 usage or another sync
//   runs (the run lock below), 3 a verify check failed.
// Record: every run that reached verify writes its result to the sync record (home/tools/board/lib/sync-record.mjs, read by the
//   boss's tick): each machine's state, and how many runs in a row failed since when. A record that cannot be read or written is
//   one stderr line and changes no exit.
// Invariants: everything that reaches an ssh line (base, tag, repo, host, the temp folder) is validated here first; the machines
//   are synced by scripts/sync/machines.mjs, whose header holds the ssh invariants (one printed, alarmed line per remote command;
//   SSH_OPTIONS on every ssh and scp call).
//   One sync at a time: the run lock <tmp>/sync-machines.lock holds the running sync's pid from before verify until the record is
//   written; a second sync exits 2, and the lock of a killed sync (its pid runs no more) is taken over and its leftover temp
//   files are removed.
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSyncablePath, nextSyncRecord, readSyncRecord, syncLockPath, writeSyncRecord } from '../home/tools/board/lib/sync-record.mjs';
import { releaseLock, takeLock } from '../home/tools/disk-free/lib/lock-file.mjs';
import { isWorkBranch } from '../home/tools/git-tidy/lib/base-record.mjs';
import { readLocal, syncConfig } from './install/local-settings.mjs';
import { isRunning } from './install/record.mjs';
import { CLAUDE_FLOOR, cliProblems } from './sync/cli-checks.mjs';
import { exec, readLocalCli, readTargetCli, syncAll, tail } from './sync/machines.mjs';

const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const EXIT_VERIFY = 3;
const NEVER_BY_AGE = Infinity; // takeLock's limit that never breaks a lock for its age alone: a sync has no fixed length
const PLAIN_BASE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const PLAIN_TAG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

class UsageError extends Error {}

function parseArgs(argv) {
  const flags = { '--repo': 'repo', '--tag': 'tag', '--targets': 'targets' };
  const opts = { json: false };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--json') opts.json = true;
    else if (argv[index] === '--base') throw new UsageError('--base is gone: sync uses the branch checked out in --repo');
    else if (argv[index] === '--checks') throw new UsageError('--checks is gone: sync runs no suite or audit gate');
    else if (argv[index] === '--row') throw new UsageError('--row is gone: it named the STATUS row of the removed status tool');
    else if (flags[argv[index]] && argv[index + 1] !== undefined) opts[flags[argv[index]]] = argv[++index];
    else throw new UsageError(`unknown or incomplete argument ${argv[index]}`);
  }
  if (!isSyncablePath(opts.repo)) throw new UsageError('--repo must be an absolute path (or ~/...) of letters, digits and . _ / + @ : ~ -');
  if (opts.tag !== undefined && !PLAIN_TAG.test(opts.tag)) throw new UsageError('--tag must be a tag name');
  return { ...opts, targets: opts.targets?.split(','), localRepo: opts.repo.startsWith('~/') ? join(homedir(), opts.repo.slice(2)) : opts.repo };
}

/**
 * Reads the branch checked out in --repo: the base every machine syncs to. It reaches the ssh lines, so it must be a plain name;
 * a work branch (a lane, a test branch) is never a base, the same rule as git-tidy's.
 * @param {string} localRepo the repo folder on this machine
 * @returns {Promise<{base: string, why: string}>} why is '' when the branch can be synced, else the verify failure
 */
async function readBase(localRepo) {
  const { status, out } = await exec('git', ['-C', localRepo, 'branch', '--show-current']);
  const base = out.trim();
  if (status !== 0) return { base: '', why: `git branch --show-current exit ${status}: ${tail(out)}` };
  if (!base) return { base, why: 'no branch checked out (detached HEAD); check out the branch to sync' };
  if (!PLAIN_BASE.test(base)) return { base, why: `the branch "${base}" is not a plain name (letters, digits and . _ / -)` };
  return { base, why: isWorkBranch(base) ? `the checkout is on the work branch ${base}: switch it to the base first` : '' };
}

/** The verify checks in order; each returns '' when it holds, else why not. Open lanes do not matter: sync needs only a clean base. */
function verifyChecks({ localRepo, tag }, checkedOut) {
  const git = (...args) => exec('git', ['-C', localRepo, ...args]);
  const fromStatus = (result, why) => (result.status === 0 ? '' : `${why}: ${tail(result.out)}`);
  const list = [];
  if (tag) list.push(['tag', async () => fromStatus(await git('rev-parse', '--verify', '--quiet', `refs/tags/${tag}`), `no tag ${tag}`)]);
  list.push(['base branch', async () => checkedOut.why]);
  list.push(['tracked changes', async () => { const { out } = await git('status', '--porcelain', '--untracked-files=no'); return out.trim() ? `tracked changes: ${tail(out)}` : ''; }]);
  return list;
}

/** Runs the verify checks and stops at the first failure; returns its line `verify: <check> failed: <why>`, '' when all hold. */
async function verify(options, checkedOut) {
  for (const [name, check] of verifyChecks(options, checkedOut)) {
    const why = await check();
    if (why) return `verify: ${name} failed: ${why}`;
  }
  return '';
}

/**
 * Takes the lock over when the pid in it runs no more (a killed sync); false while its holder runs, or the file names no pid
 * (a sync writing its pid this moment, or not a lock of ours: a link or FIFO is never read).
 */
function takeFromKilledSync(lockPath) {
  const seen = lstatSync(lockPath, { throwIfNoEntry: false });
  if (!seen) return takeLock(lockPath, Date.now(), NEVER_BY_AGE); // released meanwhile
  if (!seen.isFile()) return false;
  let holder;
  try {
    holder = Number(readFileSync(lockPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return takeLock(lockPath, Date.now(), NEVER_BY_AGE); // released between the look and the read
    throw error;
  }
  if (!Number.isInteger(holder) || holder <= 0 || isRunning(holder)) return false;
  // "Now" is the seen lock's own time and the limit 0, so only that lock is broken: a newer one taken meanwhile stays.
  return takeLock(lockPath, seen.mtimeMs, 0);
}

/**
 * One sync at a time: takes the run lock (O_EXCL, disk-free/lib/lock-file.mjs) and writes this run's pid in it.
 * @param {string} lockPath <tmp>/sync-machines.lock
 * @returns {() => void} removes the lock
 * @throws {UsageError} while another sync runs
 */
function lockRun(lockPath) {
  if (!takeLock(lockPath, Date.now(), NEVER_BY_AGE) && !takeFromKilledSync(lockPath)) {
    throw new UsageError(`another sync runs (${lockPath}); wait for it to end, or remove that file when none runs`);
  }
  writeFileSync(lockPath, String(process.pid));
  return () => releaseLock(lockPath);
}

/** The configured targets (validated by local-settings), narrowed by --targets; a usage error when a name is unknown or is this machine. */
function chooseTargets(options) {
  let config;
  try { config = syncConfig(readLocal(join(options.localRepo, 'settings', 'local.json'))); } catch (error) { throw new UsageError(`settings/local.json: ${error.message}`); }
  const names = config.targets.map((target) => target.name);
  const unknown = (options.targets ?? []).filter((name) => !names.includes(name));
  if (unknown.length > 0) throw new UsageError(`unknown target ${unknown.join(', ')} (configured: ${names.join(', ')})`);
  if (names.includes(config.machine) || new Set(names).size !== names.length) throw new UsageError(`target names must be unique and differ from this machine's name ${config.machine}`);
  return { config, targets: config.targets.filter((target) => !options.targets || options.targets.includes(target.name)) };
}

/** A row's state for the result line: synced, unreachable (skipped: ssh did not reach it) or NOT synced (it failed). */
function rowState(row) {
  if (row.synced) return 'synced';
  return row.unreachable ? 'unreachable' : 'NOT synced';
}

function printRows(rows, json) {
  if (json) return console.log(JSON.stringify(rows));
  for (const row of rows) console.log(`${row.machine}: ${row.synced ? 'synced' : `NOT synced${row.unreachable ? ' (unreachable)' : ''}`} sha ${row.sha || '-'} install ${row.installExit ?? '-'}${row.node ? ` node ${row.node}` : ''}${row.problem ? ` problem: ${row.problem}` : ''}`);
  console.log(`result: ${rows.map((row) => `${row.machine} ${rowState(row)}`).join(', ')}`);
}

/**
 * The sha each machine must be at after its install: this machine stays on the base branch; a target goes to the base branch, or
 * to the tag's commit in a --tag run. Read after verify, which has checked that the branch (and the tag) exist.
 * @param {{localRepo: string, base: string, tag?: string}} options the parsed arguments
 * @returns {Promise<{local: string, target: string}>} the two 40-hex shas
 */
async function tipShas({ localRepo, base, tag }) {
  const sha = async (ref) => (await exec('git', ['-C', localRepo, 'rev-parse', '--verify', '--quiet', ref])).out.trim();
  const local = await sha(`refs/heads/${base}`);
  return { local, target: tag ? await sha(`refs/tags/${tag}^{commit}`) : local };
}

/** After verify: the version reads, the tips and every machine's sync; returns the base tip and the rows. */
async function syncMachines(options, config, targets, base) {
  const withBase = { ...options, base };
  const names = [config.machine, ...targets.map((target) => target.name)];
  const reports = await Promise.all([readLocalCli(), ...targets.map((target) => readTargetCli(options, target))]);
  const problems = cliProblems(names, reports, { floor: CLAUDE_FLOOR, localName: config.machine, pin: config.cliVersion });
  const tips = await tipShas(withBase);
  return { sha: tips.local, rows: await syncAll({ ...withBase, targets, tips }, names, problems, reports) };
}

/**
 * Writes this run into the sync record, merged with the record before it (sync-record.mjs). The record is the boss's view of the
 * sync and never changes its exit: one that cannot be read starts again, and one that cannot be written is a stderr line.
 * @param {{ localRepo: string, tag?: string }} options the parsed arguments
 * @param {string[]} configured every machine name, this machine first
 * @param {{ sha: string, rows: object[], problem: string }} result the base tip, the rows, why the run stopped before the machines
 */
function recordRun(options, configured, result) {
  try {
    const previous = readSyncRecord(options.localRepo);
    if (previous?.unreadable) console.error(`sync-machines: ${previous.unreadable}; writing a new record`);
    const run = { ...result, at: new Date().toISOString(), repo: options.localRepo, tag: options.tag ?? '', configured };
    writeSyncRecord(options.localRepo, nextSyncRecord(previous?.unreadable ? null : previous, run));
  } catch (error) {
    console.error(`sync-machines: the sync record was not written: ${error.message}`);
  }
}

/** Under the run lock: verify, sync every machine, print the rows, and record the run (also a verify failure or a crash). */
async function verifyAndSync(options, config, targets) {
  const configured = [config.machine, ...config.targets.map((target) => target.name)];
  const checkedOut = await readBase(options.localRepo);
  const verifyProblem = await verify(options, checkedOut);
  if (verifyProblem) {
    console.log(verifyProblem);
    recordRun(options, configured, { sha: '', rows: [], problem: verifyProblem });
    return EXIT_VERIFY;
  }
  let synced;
  try {
    synced = await syncMachines(options, config, targets, checkedOut.base);
  } catch (error) {
    recordRun(options, configured, { sha: '', rows: [], problem: `sync-machines: ${error.message}` });
    throw error;
  }
  printRows(synced.rows, options.json);
  recordRun(options, configured, { ...synced, problem: '' });
  return synced.rows.every((row) => row.synced) ? 0 : EXIT_FAILED; // synced: installed with exit 0 and at the tip
}

async function main(argv) {
  const options = parseArgs(argv);
  const { config, targets } = chooseTargets(options);
  // The temp folder holds the run lock and reaches the scp lines.
  if (!isSyncablePath(tmpdir())) throw new UsageError(`the temp folder ${tmpdir()} is not a plain path`);
  const release = lockRun(syncLockPath()); // before verify, held through the record write: one writer of the record
  try {
    return await verifyAndSync(options, config, targets);
  } finally {
    release();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
    console.error(`sync-machines: ${error.message}`);
    process.exitCode = error instanceof UsageError ? EXIT_USAGE : EXIT_FAILED;
  });
}
