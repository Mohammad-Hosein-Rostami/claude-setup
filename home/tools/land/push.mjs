// Purpose: after a land, push the base branch to its remote and delete the landed `lane/*` branch's remote copy (land.mjs calls
//   pushAfterLand), so the owner's remote follows every landing without a push by hand.
// Exports: PUSH_TIMEOUT_MS, NO_PROMPT_ENV, redact(text) -> string, pushAfterLand(landing) -> Promise<void>.
// Invariants:
// - Never `--force`: a base the remote has moved past is a rejected push, printed, and the next land pushes it.
// - Never throws and never changes the landing: every failure is one printed line (`not pushed: ...`, `remote copy ... kept: ...`).
// - Every printed line passes `redact`, so a token inside a remote URL never reaches the output.
// - The lane copy is deleted only under a lease (the sha the tracking ref holds) and the lane lock (`<git common dir>/cs-lane-push/
//   <lane>.lock`, the lock the lane push of a commit takes too), and only after the base push worked.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { releaseLock, takeLock } from '../disk-free/lib/lock-file.mjs';
import { runGit } from '../git-tidy/lib/git.mjs';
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

/** `text` with the user info of each `scheme://user:token@host` URL replaced by `***`. */
export function redact(text) {
  return text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@');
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

// `git push --porcelain <args>` with no prompt and a deadline. null when git got no answer in time; any other failure to run git throws.
function runPush(dir, args) {
  try {
    return runGit(dir, ['push', '--porcelain', ...args], undefined, { timeoutMs: PUSH_TIMEOUT_MS, extraEnv: NO_PROMPT_ENV });
  } catch (error) {
    if (error.message.includes('ETIMEDOUT')) return null;
    throw error;
  }
}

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

// Prints the line for the finished delete push (`result` null: no answer in time).
function reportDelete(dir, result, copy) {
  const name = `${copy.remote}/${copy.branch}`;
  if (result === null) {
    say(`remote copy ${name} kept: no answer from ${copy.remote} within ${PUSH_TIMEOUT_SECONDS} s`);
  } else if (result.status === 0 && outputOf(result).includes(GONE_ALREADY)) {
    forgetTrackingRef(dir, copy);
  } else if (result.status === 0) {
    say(`removed the remote copy ${name}`);
  } else if (outputOf(result).includes(STALE_LEASE)) {
    say(`remote copy ${name} kept: it changed on the remote`);
  } else {
    say(`remote copy ${name} kept: ${firstLine(result.stderr || result.stdout)}`);
  }
}

// Deletes the remote copy under the lane lock. The lease is the sha the tracking ref holds: a copy someone pushed since is kept.
async function deleteLaneCopy(dir, copy) {
  const { branch, remote, lease } = copy;
  const lockPath = laneLockPath(dir, branch);
  if (!(await waitForLock(lockPath))) {
    say(`remote copy ${remote}/${branch} kept: another push of it is running`);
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

// The steps of the push, in order. The remote comes first so a repository with no remote prints nothing, even with cs.autoPush false.
async function pushLanded({ checkout: { dir, base }, branch, tip }) {
  const remote = remoteOf(dir, base);
  if (remote === null) return;
  if (isAutoPushOff(dir)) {
    say('not pushed: turned off (git config cs.autoPush false)');
    return;
  }
  const remoteBranch = remoteBranchOf(dir, base);
  if (pushBase(dir, { base, tip }, remote, remoteBranch)) await dropLaneCopy(dir, branch, remote);
}

/**
 * Pushes the base after a landing and, for a `lane/*` branch, deletes its remote copy; prints one line per step (stdout).
 * Never throws: whatever fails is a `not pushed:` line, and the landing stands.
 * @param {{checkout: {dir: string, base: string}, branch: string, tip: string}} landing what land.mjs fastForwardLane returns
 */
export async function pushAfterLand(landing) {
  try {
    await pushLanded(landing);
  } catch (error) {
    say(`not pushed: ${firstLine(String(error?.message ?? error))}`);
  }
}
