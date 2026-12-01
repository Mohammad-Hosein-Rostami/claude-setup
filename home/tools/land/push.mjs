// Purpose: after a land, push the base branch to its remote and delete the remote copy of the landed `lane/*` branch and of every
//   other `lane/*` branch whose work is on the base (land.mjs calls pushAfterLand); push-lane.mjs calls pushLane after every Bash
//   call (the lane-push hook) for a lane a board `start` claimed, so that lane has a remote copy; a tip already pushed costs no network call.
// Exports: PUSH_TIMEOUT_MS, NO_PROMPT_ENV, redact(text) -> string, pushAfterLand(landing) -> Promise<boolean>, pushLane(folder) -> void.
// Invariants:
// - Never `-u`, never `--force`: a base the remote has moved past is a rejected push, printed, and the next land pushes it.
// - Never throws and never changes the landing: every failure is one printed line (`not pushed: ...`, `remote copy ... kept: ...`).
// - Every printed line passes `redact`, so a secret inside a remote URL never reaches the output: the user info (up to the last
//   `@` before whitespace or `/`, quotes included), every query value and the fragment are shown as `***`.
// - The lane copy is deleted only under a lease (the sha the tracking ref holds) and the lane lock (`<git common dir>/cs-lane-push/
//   <lane>.lock`, the lock the lane push of a commit takes too), and only after the base push worked.
// - A delete the lease rejects (`stale info`) is decided by one ls-remote for all stale copies: no branch there is silent and drops the tracking ref.
// - The other `lane/*` copies are deleted in one push, each under its own lane lock (a busy lock skips it) and with a lease at
//   the sha read. Only a copy this clone knows (no fetch), with no local branch, whose sha git-tidy proves on the pushed tip.
// - A lane copy is pushed only with `--force-with-lease` at ls-remote's sha, never over a copy neither an ancestor of the tip nor in the reflog.
// - Only a lane a board `start` claimed (it has the `cs-lane-base` record) is pushed; a helper branch never is.
// - One lane push at a time per lane (the lane lock): a busy lock leaves `<lock>.again` and the holder runs again, at most 3 rounds.
// - pushLane never throws, prints nothing and logs to `<git common dir>/cs-lane-push/log` (256 KiB, then moved to `log.1`).
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { releaseLock, takeLock } from '../disk-free/lib/lock-file.mjs';
import { appendPlainFile } from '../../hooks/lib/plain-file.mjs';
import { readLaneBase } from '../git-tidy/lib/base-record.mjs';
import { compareWithBase, contentProofUnsupported, isMerged, withContentState } from '../git-tidy/lib/branches.mjs';
import { gitText, runGit } from '../git-tidy/lib/git.mjs';
import { firstLine } from './refusal.mjs';

// A push that waits longer is stuck (a credential prompt or a dead network); 20 s ends it.
export const PUSH_TIMEOUT_MS = 20_000;
// git and the credential helper fail at once instead of asking on a terminal nobody reads.
export const NO_PROMPT_ENV = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };

const LANE_PREFIX = 'lane/';
const HEADS = 'refs/heads/';
const PUSH_TIMEOUT_SECONDS = PUSH_TIMEOUT_MS / 1000;
// A lock older than this was left by a crashed push.
const LOCK_STALE_MS = 120_000;
const LOCK_RETRY_MS = 200;
const LOCK_WAIT_MS = 20_000;
const REJECTED = '[rejected]';
const STALE_LEASE = '(stale info)';
const GONE_ALREADY = 'non-existent ref';
const HIDDEN = '***';
// A URL runs to whitespace: a quote may sit raw in a query value, so a quote git wraps the URL in may be hidden with it.
const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const USERINFO_PATTERN = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/]*@/gi;
const ANCESTOR = 'ancestor';
const LOG_NAME = 'log';
const LOG_MAX_BYTES = 262_144; // a log past 256 KiB moves to `log.1`, so a busy repository's log stays small
const MAX_LANE_ROUNDS = 3; // the lock holder pushes again while commits arrive; 3 rounds bound its work, the next commit pushes the rest
const AGAIN_SUFFIX = '.again';

// `text` cut at its first `mark`: [before, after]; after is null when there is no mark.
function splitAt(text, mark) {
  const at = text.indexOf(mark);
  return at === -1 ? [text, null] : [text.slice(0, at), text.slice(at + 1)];
}

function hideQueryPart(part) {
  if (part === '') return part;
  const [name, value] = splitAt(part, '=');
  return value === null ? HIDDEN : `${name}=${HIDDEN}`;
}

// The query values and the fragment of one URL (`redact` has hidden its user info already).
function redactUrl(url) {
  const [beforeFragment, fragment] = splitAt(url, '#');
  const [beforeQuery, query] = splitAt(beforeFragment, '?');
  const hiddenQuery = query === null ? '' : `?${query.split('&').map(hideQueryPart).join('&')}`;
  const hiddenFragment = fragment === null ? '' : `#${fragment === '' ? '' : HIDDEN}`;
  return `${beforeQuery}${hiddenQuery}${hiddenFragment}`;
}

/**
 * `text` with each URL's secrets replaced by `***`: the user info (up to the last `@` before whitespace or `/`, quotes, `#` and `?`
 * included, so a password holding them is hidden whole), every query value (a query part with no `=` whole) and a fragment.
 * A URL with none of them is unchanged.
 */
export function redact(text) {
  return text.replace(USERINFO_PATTERN, `$1${HIDDEN}@`).replace(URL_PATTERN, redactUrl);
}

// The only way this file prints: a remote's error text may hold a URL with a token.
function say(line) {
  console.log(redact(line));
}

const outputOf = (result) => `${result.stdout}${result.stderr}`;

/**
 * The remote the base pushes to: `branch.<base>.remote`, else `origin` when there is one. null (push nothing) when there is none
 * or the base tracks this repository itself (`.`).
 */
function remoteOf(dir, base) {
  const configured = runGit(dir, ['config', '--get', `branch.${base}.remote`]);
  const name = configured.status === 0 ? configured.stdout.trim() : '';
  if (name !== '') return name === '.' ? null : name;
  return originIfListed(dir);
}

function originIfListed(dir) {
  return runGit(dir, ['remote']).stdout.split(/\r?\n/).includes('origin') ? 'origin' : null;
}

// `git config --type=bool` exits 1 for an unset key and 128 for a value that is no boolean: both leave the push on.
function isAutoPushOff(dir) {
  const result = runGit(dir, ['config', '--type=bool', '--get', 'cs.autoPush']);
  return result.status === 0 && result.stdout.trim() === 'false';
}

// The branch name on the remote: the base's upstream branch (`refs/heads/<name>`), else the base's own name.
function remoteBranchOf(dir, base) {
  const merge = runGit(dir, ['config', '--get', `branch.${base}.merge`]);
  const upstream = merge.status === 0 ? merge.stdout.trim() : '';
  return upstream.startsWith(HEADS) ? upstream.slice(HEADS.length) : base;
}

// A git command that talks to a remote, with no prompt and a deadline. null when git got no answer in time; any other failure throws.
function runRemote(dir, args) {
  try {
    return runGit(dir, args, undefined, { timeoutMs: PUSH_TIMEOUT_MS, extraEnv: NO_PROMPT_ENV });
  } catch (error) {
    if (error.message.includes('ETIMEDOUT')) return null;
    throw error;
  }
}
const runPush = (dir, args) => runRemote(dir, ['push', '--porcelain', ...args]);

/** Pushes `tip` to the remote's branch (never forced) and prints the one line saying how it went; true when it was pushed. */
function pushBase(dir, { base, tip }, remote, remoteBranch) {
  const result = runPush(dir, [remote, `${tip}:${HEADS}${remoteBranch}`]);
  if (result === null) {
    say(`not pushed: no answer from ${remote} within ${PUSH_TIMEOUT_SECONDS} s`);
  } else if (result.status === 0) {
    say(`pushed ${base} to ${remote}/${remoteBranch} at ${tip.slice(0, 7)}`);
    return true;
  } else if (outputOf(result).includes(REJECTED)) {
    say(`not pushed: ${remote}/${remoteBranch} has commits ${base} lacks; fetch, rebase ${base} onto it (git-linear-history step 7), and the next land pushes`);
  } else {
    say(`not pushed: ${firstLine(result.stderr || result.stdout)}`);
  }
  return false;
}

// One lock file per lane, in the repository's common git folder so every worktree sees the same one.
function laneLockPath(dir, branch) {
  const result = runGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (result.status !== 0) throw new Error(firstLine(result.stderr));
  return join(result.stdout.trim(), 'cs-lane-push', `${encodeURIComponent(branch)}.lock`);
}

/** Takes the lock at `lockPath`, retrying for LOCK_WAIT_MS; false when another process still holds it. */
async function waitForLock(lockPath) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const startedAt = Date.now();
  while (!takeLock(lockPath, Date.now(), LOCK_STALE_MS)) {
    if (Date.now() - startedAt > LOCK_WAIT_MS) return false;
    await sleep(LOCK_RETRY_MS);
  }
  return true;
}

// The sha the tracking ref of the lane's remote copy holds, when the copy is the landed lane's to delete; else null. A local branch
// that is still there means the clean-up stopped before it deleted the lane, so the copy stays; no tracking ref means no copy known.
function leaseOfLaneCopy(dir, branch, remote) {
  if (!branch.startsWith(LANE_PREFIX)) return null;
  if (runGit(dir, ['rev-parse', '-q', '--verify', `${HEADS}${branch}`]).status === 0) return null;
  const tracking = runGit(dir, ['rev-parse', '-q', '--verify', `refs/remotes/${remote}/${branch}`]);
  return tracking.status === 0 ? tracking.stdout.trim() : null;
}

// The remote had no such branch (deleted by someone else): drop our stale tracking ref of it.
function forgetTrackingRef(dir, { branch, remote }) {
  const result = runGit(dir, ['update-ref', '-d', `refs/remotes/${remote}/${branch}`]);
  if (result.status !== 0) say(`remote copy ${remote}/${branch} was gone already; its tracking ref stays: ${firstLine(result.stderr)}`);
}

const sayKept = ({ remote, branch }, why) => say(`remote copy ${remote}/${branch} kept: ${why}`);
const sayNoAnswer = (copy) => sayKept(copy, `no answer from ${copy.remote} within ${PUSH_TIMEOUT_SECONDS} s`);

// The lease rejected the delete of each of `copies` (all of `remote`), so the remote decides, in one ls-remote: no branch there,
// nothing to delete; a branch there changed. Never throws: a failed ls-remote is one `kept:` line per copy.
function reportStale(dir, remote, copies) {
  let shas;
  try {
    shas = remoteShasOf(dir, remote, copies.map(({ branch }) => branch));
  } catch (error) {
    for (const copy of copies) sayKept(copy, firstLine(error.message));
    return;
  }
  for (const copy of copies) {
    if (shas.has(copy.branch)) sayKept(copy, 'it changed on the remote');
    else forgetTrackingRef(dir, copy);
  }
}

// Prints the line for the finished delete push (`result` null: no answer in time).
function reportDelete(dir, result, copy) {
  if (result === null) {
    sayNoAnswer(copy);
  } else if (result.status === 0 && outputOf(result).includes(GONE_ALREADY)) {
    forgetTrackingRef(dir, copy);
  } else if (result.status === 0) {
    say(`removed the remote copy ${copy.remote}/${copy.branch}`);
  } else if (outputOf(result).includes(STALE_LEASE)) {
    reportStale(dir, copy.remote, [copy]);
  } else {
    sayKept(copy, firstLine(result.stderr || result.stdout));
  }
}

// Deletes the remote copy under the lane lock. The lease is the sha the tracking ref holds: a copy someone pushed since is kept.
async function deleteLaneCopy(dir, copy) {
  const { branch, remote, lease } = copy;
  const lockPath = laneLockPath(dir, branch);
  if (!(await waitForLock(lockPath))) {
    sayKept(copy, 'another push of it is running');
    return;
  }
  let result;
  try {
    result = runPush(dir, [`--force-with-lease=${HEADS}${branch}:${lease}`, remote, '--delete', `${HEADS}${branch}`]);
  } finally {
    releaseLock(lockPath);
  }
  reportDelete(dir, result, copy);
}

// Only called after the base push worked, so a failure here never says `not pushed:`.
async function dropLaneCopy(dir, branch, remote) {
  try {
    const lease = leaseOfLaneCopy(dir, branch, remote);
    if (lease !== null) await deleteLaneCopy(dir, { branch, remote, lease });
  } catch (error) {
    say(`remote copy ${remote}/${branch} kept: ${firstLine(String(error?.message ?? error))}`);
  }
}

// The remote `lane/*` copies this clone knows (no fetch) that have no local branch here, each with the sha its tracking ref holds.
function knownLaneCopies(dir, remote, landed) {
  const prefix = `refs/remotes/${remote}/`;
  const localBranches = new Set(gitText(dir, ['for-each-ref', '--format=%(refname:lstrip=2)', `${HEADS}${LANE_PREFIX}`]).split(/\r?\n/));
  const refs = gitText(dir, ['for-each-ref', '--format=%(refname)%09%(objectname)', `${prefix}${LANE_PREFIX}`]);
  return refs.split(/\r?\n/).filter((line) => line !== '').map((line) => {
    const [refName, lease] = line.split('\t');
    return { branch: refName.slice(prefix.length), remote, lease };
  }).filter(({ branch }) => branch !== landed && !localBranches.has(branch));
}

// The copies whose sha (the one read, never the ref again) is on `tip`: an ancestor, or git-tidy's patch or content proof.
function mergedCopies(dir, copies, tip) {
  const repo = { dir, baseRef: tip };
  const entries = copies.map((copy) => {
    const isAncestor = runGit(dir, ['merge-base', '--is-ancestor', copy.lease, tip]).status === 0;
    return isAncestor ? { ...copy, state: ANCESTOR, tip: copy.lease } : { ...copy, ...compareWithBase(repo, copy.lease) };
  });
  const proven = contentProofUnsupported(dir) === null ? withContentState(repo, entries) : entries;
  return proven.filter(({ state }) => isMerged(state));
}

// The copies whose lane lock is free now (no wait; a busy one prints its line). Each taken lock goes into `lockPaths`, so the caller
// frees it even when a later copy throws.
function lockCopies(dir, copies, lockPaths) {
  const locked = [];
  for (const copy of copies) {
    const lockPath = laneLockPath(dir, copy.branch);
    mkdirSync(dirname(lockPath), { recursive: true });
    if (takeLock(lockPath, Date.now(), LOCK_STALE_MS)) {
      lockPaths.push(lockPath);
      locked.push(copy);
    } else {
      sayKept(copy, 'another push of it is running');
    }
  }
  return locked;
}

// One push deletes every copy that could be locked, each under a lease at its own sha; the locks are free again when it returns.
function deleteUnderLocks(dir, remote, merged) {
  const lockPaths = [];
  try {
    const copies = lockCopies(dir, merged, lockPaths);
    if (copies.length === 0) return { copies, result: null };
    const leases = copies.map(({ branch, lease }) => `--force-with-lease=${HEADS}${branch}:${lease}`);
    const refs = copies.map(({ branch }) => `${HEADS}${branch}`);
    return { copies, result: runPush(dir, [...leases, remote, '--delete', ...refs]) };
  } finally {
    for (const lockPath of lockPaths) releaseLock(lockPath);
  }
}

// The line for one copy of the batch push, from its own porcelain line (`<flag>\t<from>:<to>\t<summary>`; flag `-` is a delete). A delete
// has an empty `<from>`, or `(delete)` when it was rejected (git 2.54), so the copy is found by `<to>`.
// True, with no line, when the lease rejected the copy: the caller has the remote decide for all such copies at once.
function reportMergedDelete(result, copy) {
  if (result === null) {
    sayNoAnswer(copy);
    return false;
  }
  const targets = [`${HEADS}${copy.branch}`, copy.branch];
  const line = result.stdout.split(/\r?\n/).find((text) => targets.includes(text.split('\t')[1]?.split(':').pop()));
  if (line === undefined) {
    sayKept(copy, firstLine(result.stderr || result.stdout));
  } else if (line.startsWith('-')) {
    say(`removed the remote copy ${copy.remote}/${copy.branch}`);
  } else if (line.includes(STALE_LEASE)) {
    return true;
  } else {
    sayKept(copy, line.split('\t')[2]);
  }
  return false;
}

// Deletes every other remote `lane/*` copy whose work is on `tip`, the base just pushed. Only called after the base push worked,
// so a failure here prints one `kept:` line and never `not pushed:`.
function dropMergedLaneCopies(dir, { remote, landed, tip }) {
  try {
    const merged = mergedCopies(dir, knownLaneCopies(dir, remote, landed), tip);
    const { copies, result } = deleteUnderLocks(dir, remote, merged);
    const staleCopies = [];
    for (const copy of copies) {
      if (reportMergedDelete(result, copy)) staleCopies.push(copy);
    }
    if (staleCopies.length > 0) reportStale(dir, remote, staleCopies);
  } catch (error) {
    say(`remote copies ${remote}/${LANE_PREFIX}* kept: ${firstLine(String(error?.message ?? error))}`);
  }
}

// The steps of the push, in order. The remote comes first so a repository with no remote prints nothing, even with cs.autoPush false.
// True when the base was pushed or there is no remote to push to; false when a `not pushed:` line was printed.
async function pushLanded({ checkout: { dir, base }, branch, tip }) {
  const remote = remoteOf(dir, base);
  if (remote === null) return true;
  if (isAutoPushOff(dir)) {
    say('not pushed: turned off (git config cs.autoPush false)');
    return false;
  }
  const remoteBranch = remoteBranchOf(dir, base);
  const pushed = pushBase(dir, { base, tip }, remote, remoteBranch);
  if (pushed) {
    await dropLaneCopy(dir, branch, remote);
    dropMergedLaneCopies(dir, { remote, landed: branch, tip });
  }
  return pushed;
}

/**
 * Pushes the base after a landing, deletes the landed `lane/*` branch's remote copy and every other known `lane/*` copy whose work
 * is on the base; prints one line per step (stdout).
 * Never throws: whatever fails is a `not pushed:` line, and the landing stands.
 * @param {{checkout: {dir: string, base: string}, branch: string, tip: string}} landing what land.mjs fastForwardLane returns
 * @returns {Promise<boolean>} false when a `not pushed:` line was printed; true when the base was pushed or there is no remote
 */
export async function pushAfterLand(landing) {
  try {
    return await pushLanded(landing);
  } catch (error) {
    say(`not pushed: ${firstLine(String(error?.message ?? error))}`);
    return false;
  }
}

function laneToPush(folder) {
  const head = runGit(folder, ['symbolic-ref', '-q', '--short', 'HEAD']);
  const branch = head.stdout.trim();
  if (head.status !== 0 || !branch.startsWith(LANE_PREFIX) || isAutoPushOff(folder)) return null;
  const base = readLaneBase(folder, branch);
  if (base === null) return null; // no record: a helper branch (not made by a board start), which is never pushed
  const remote = remoteOf(folder, base);
  return remote === null ? null : { branch, remote };
}

function logLine(logPath, line) {
  const text = `${new Date().toISOString()} ${redact(line)}\n`;
  try {
    if (!appendPlainFile(logPath, text, { maxBytes: LOG_MAX_BYTES })) {
      renameSync(logPath, `${logPath}.1`);
      appendPlainFile(logPath, text, { maxBytes: LOG_MAX_BYTES });
    }
  } catch { /* a log is never worth a failed push (plan rg-p2) */ }
}

function isOwnCopy(dir, branch, remoteSha, tip) {
  const isAncestor = runGit(dir, ['merge-base', '--is-ancestor', remoteSha, tip]).status === 0;
  return isAncestor || runGit(dir, ['reflog', 'show', '--format=%H', `${HEADS}${branch}`]).stdout.split(/\r?\n/).includes(remoteSha);
}

const failureOf = (result, remote) =>
  result === null ? `no answer from ${remote} within ${PUSH_TIMEOUT_SECONDS} s` : firstLine(result.stderr || result.stdout);

// The sha the remote holds for each of `branches`, from one ls-remote; a branch the remote has not is absent from the map.
// ls-remote patterns match ref tails, so only the lines of the exact names are kept.
function remoteShasOf(dir, remote, branches) {
  const result = runRemote(dir, ['ls-remote', '--refs', remote, ...branches.map((branch) => `${HEADS}${branch}`)]);
  if (result === null || result.status !== 0) throw new Error(failureOf(result, remote));
  const branchOfRef = new Map(branches.map((branch) => [`${HEADS}${branch}`, branch]));
  const shas = new Map();
  for (const text of result.stdout.split(/\r?\n/)) {
    const [sha, ref] = text.split('\t');
    if (branchOfRef.has(ref)) shas.set(branchOfRef.get(ref), sha);
  }
  return shas;
}

// One look at the remote copy and, when it is the lane's own and behind, one lease push; true when another round may follow.
function pushLaneRound(dir, lane, logPath) {
  const { branch, remote } = lane;
  const ref = `${HEADS}${branch}`;
  const tip = runGit(dir, ['rev-parse', '-q', '--verify', ref]);
  if (tip.status !== 0) return false;
  const tipSha = tip.stdout.trim();
  // git moves this remote-tracking ref on each push it makes, so an equal tip was pushed already: no ls-remote on a Bash call that
  // changed nothing.
  const tracking = runGit(dir, ['rev-parse', '-q', '--verify', `refs/remotes/${remote}/${branch}`]);
  if (tracking.status === 0 && tracking.stdout.trim() === tipSha) return true;
  const remoteSha = remoteShasOf(dir, remote, [branch]).get(branch) ?? '';
  if (remoteSha === tipSha) return true;
  if (remoteSha !== '' && !isOwnCopy(dir, branch, remoteSha, tipSha)) {
    logLine(logPath, `remote copy ${remote}/${branch} holds ${remoteSha.slice(0, 7)}, which this lane never had; not overwritten`);
    return false;
  }
  if (!branch.startsWith(LANE_PREFIX)) throw new Error(`refusing to push ${branch}: not a lane branch`);
  const result = runPush(dir, [`--force-with-lease=${ref}:${remoteSha}`, remote, `${ref}:${ref}`]);
  if (result === null || result.status !== 0) throw new Error(failureOf(result, remote));
  logLine(logPath, `pushed ${branch} to ${remote} at ${tipSha.slice(0, 7)}`);
  return true;
}

// Rounds under the lane lock. A busy lock leaves `.again`: the holder sees it after its round and pushes the newest tip.
function runLaneRounds(dir, lane, lockPath, logPath) {
  const againPath = `${lockPath}${AGAIN_SUFFIX}`;
  if (!takeLock(lockPath, Date.now(), LOCK_STALE_MS)) {
    writeFileSync(againPath, '');
    return;
  }
  try {
    for (let round = 0; round < MAX_LANE_ROUNDS; round += 1) {
      rmSync(againPath, { force: true });
      if (!pushLaneRound(dir, lane, logPath) || !existsSync(againPath)) break;
    }
  } finally {
    releaseLock(lockPath);
  }
}

/**
 * Pushes the `lane/*` branch checked out in `folder` (a folder of the repository) to its base's remote under `--force-with-lease`,
 * never over a copy this lane never had. Only a lane with a `cs-lane-base` record (a board `start` claimed it) is pushed.
 * It runs after every Bash call, so a tip equal to its remote-tracking ref returns before any network call.
 * Never throws and prints nothing: each outcome is a line in `<git common dir>/cs-lane-push/log`.
 */
export function pushLane(folder) {
  let lane = null;
  let logPath = null;
  try {
    lane = laneToPush(folder);
    if (lane === null) return;
    const lockPath = laneLockPath(folder, lane.branch);
    mkdirSync(dirname(lockPath), { recursive: true });
    logPath = join(dirname(lockPath), LOG_NAME);
    runLaneRounds(folder, lane, lockPath, logPath);
  } catch (error) {
    // Before the repository's git folder is known there is no log to write to, and the detached run has no output anyone reads.
    if (logPath !== null) logLine(logPath, `lane push of ${lane.branch} failed: ${firstLine(String(error?.message ?? error))}`);
  }
}
