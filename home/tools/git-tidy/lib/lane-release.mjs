// Purpose: free and remove the lane pool's folders: `releaseLane` frees a folder whose lane landed (or a snapshot), land calls
//   `detachLandedSlot` after its fast-forward, `reclaimLanes` removes free old-place folders at once and free folders idle for
//   RECLAIM_IDLE_MS. Also the facts and steps a claim shares with them (lane-pool.mjs imports these): the base names, a branch tip,
//   a slot's worktree entry and the job-made record.
// Exports: RECLAIM_IDLE_MS, releaseLane, detachLandedSlot, reclaimLanes, baseNames, branchTip, slotTree, recordFolder (lane-pool.mjs
//   re-exports the first four, so callers import them from there).
// Invariants:
// - Release and land's detach run under the one pool lock of the repository (pool-lock.mjs), the lock a claim takes too; reclaim takes
//   it once per folder and reads that slot again inside, so no run holds it long; a lock still held after its wait leaves the rest
//   for later.
// - Facts are read again right before each detach and removal (lane-slots.mjs readSlot, and the idle time), never trusted from an
//   earlier read.
// - Release detaches, unlocks and deletes a landed branch (prune's compare-and-delete; kept when its reflog holds commits found nowhere
//   else); it never detaches or deletes a base branch and refuses a folder a claim is filling. Land detaches the landed folder and
//   prune deletes the branch. The folder stays a plain detached worktree that `git-tidy prune` keeps.
// - Release with an expected lock reason compares it, under the pool lock, with the folder's lock reason before anything else, so a
//   release printed before the folder was re-claimed never frees the new claim.
// - Release and land's detach delete the slot's fill file (lane-fill-state.mjs) before they switch or unlock: a fill file counts on a
//   detached, pool-locked slot (lane-slots.mjs), the state both pass through.
// - Land's detach runs under the pool lock and reads the slot inside it; it frees only the pool slot that holds the landed branch at
//   the landed sha with clean tracked files (fill file, switch, unlock, in that order); any other pool slot holding it is kept as it
//   is, locked, and the result says why and the `lane release` step. Land's detach never unlocks or removes another pool slot; land
//   removes free folders only through reclaimLanes, after its sweep.
// - Reclaim removes a free folder (old place at once, new place when idle) with `git worktree remove` (never --force; it deletes
//   ignored files too, such as a cloned `.env`) only when its HEAD reflog holds no commit found nowhere else (prune's rule) and no
//   ignored folder holds a git repository (lane-slots.mjs removalLossWhy). Every removal writes a job-made record
//   (disk-free/lib/job-made.mjs) when a session id is known.
// - Imports nothing from lane-pool.mjs, which imports this file.
import { gitText, runGit, UsageError } from './git.mjs';
import { deleteBranch } from './prune.mjs';
import { reflogOnlyCommits } from './reflog.mjs';
import { listWorktrees } from './repo.mjs';
import { shellWord } from './shell-word.mjs';
import { PoolBusy, withPoolLock } from './pool-lock.mjs';
import { deleteFillFile } from './lane-fill-state.mjs';
import { commonDirOf, contentBusyWhy, isPoolSlot, lastUsedMs, LOCK_REASON_PREFIX, poolFolderOf, poolSlots, readSlot, removalLossWhy, slotKey } from './lane-slots.mjs';
import { recordJobMade } from '../../disk-free/lib/job-made.mjs';

export const RECLAIM_IDLE_MS = 24 * 60 * 60 * 1000; // fixes-spec revision 2 (U8): a folder unused for a day is reclaimed
const HEADS = 'refs/heads/';
const MS_PER_HOUR = 60 * 60 * 1000;
const OLD_PLACE_WHY = 'free, in the old place inside the project';
const IDLE_WHY = 'idle, landed, clean';
const SESSION_VARIABLES = ['CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID'];
const RELEASE_COMMAND = 'node ~/.claude/tools/git-tidy/git-tidy.mjs lane release'; // ~ unquoted: the shell expands it

/** The base branches (`repo.baseBranches`: the base, a marked base, a remote's HEAD branch): none of them is ever a lane. */
export const baseNames = (repo) => new Set(repo.baseBranches.map(({ name }) => name));

/** The full sha `branch` points at, or null when there is no such branch. */
export const branchTip = (repo, branch) => {
  const read = runGit(repo.dir, ['rev-parse', '--verify', '--quiet', `${HEADS}${branch}`]);
  return read.status === 0 ? read.stdout.trim() : null;
};

/** The worktree entry of the slot folder `folder` (real paths compared), or undefined when it is not a linked worktree here. */
export const slotTree = (repo, folder) => listWorktrees(repo).find((entry) => !entry.main && slotKey(entry.path) === slotKey(folder));

/** The session id the job-made record is filed under, or null. */
const sessionOf = (env) => SESSION_VARIABLES.map((name) => env[name]).find((value) => typeof value === 'string' && value !== '') ?? null;

/** Records a made or gone lane folder; returns the record's outcome ('recorded', 'refused' with no session id, ...). */
export function recordFolder(env, folder, op, by) {
  const session = sessionOf(env);
  return session === null ? 'no session id' : recordJobMade(env, session, { kind: 'lane-folder', key: folder, by, op });
}

/** Why the lane in `tree` may not be released (unfinished work, branch not landed), or null. */
function releaseRefusal(repo, tree) {
  if (tree.branch !== null && baseNames(repo).has(tree.branch)) return `it holds the base branch ${tree.branch}, which is never a lane (never released or deleted)`;
  if (tree.locked && !(tree.lockReason ?? '').startsWith(LOCK_REASON_PREFIX)) return `locked by someone else (${tree.lockReason || 'no reason'})`;
  if (tree.branch === null && !tree.detached) return 'its HEAD is neither a branch nor detached';
  const why = contentBusyWhy(repo, tree); // HEAD is the branch tip: "commits not on the base" is "not landed"
  return why === null ? null : `${tree.branch === null ? '' : `branch ${tree.branch}: `}${why}`;
}

/** Deletes the released lane's branch when nothing would be lost (prune's compare-and-delete and reflog rule); returns what happened. */
function deleteReleasedBranch(repo, branch) {
  const lost = reflogOnlyCommits(repo, [{ cwd: repo.dir, ref: `${HEADS}${branch}` }], branch);
  if (lost.unreadable || lost.truncated || lost.count > 0) return `branch ${branch} kept: its reflog holds commits found nowhere else`;
  const deleted = deleteBranch(repo, branch, branchTip(repo, branch));
  return deleted.action === 'deleted' ? `branch ${branch} deleted (${deleted.detail})` : `branch ${branch} kept: ${deleted.detail}`;
}

function releaseUnderLock(repo, folder, expectedReason) {
  const tree = slotTree(repo, folder);
  if (tree === undefined || tree.missing) return { released: false, why: 'not a present worktree of this repository' };
  if (expectedReason !== null && !(tree.locked && tree.lockReason === expectedReason)) {
    return { released: false, why: `${folder} is now ${tree.locked ? tree.lockReason || 'locked with no reason' : 'unlocked'}, not ${expectedReason}` };
  }
  const slot = readSlot(repo, folder);
  if (slot.state === 'filling') return { released: false, why: 'a claim is filling it: release it after that claim ends' };
  const refusal = releaseRefusal(repo, tree);
  if (refusal !== null) return { released: false, why: refusal };
  deleteFillFile(commonDirOf(repo), slot.slot); // first: once detached and still locked, a leftover would read broken
  if (tree.branch !== null) gitText(tree.path, ['switch', '--quiet', '--detach', gitText(tree.path, ['rev-parse', '--verify', 'HEAD^{commit}'])]);
  if (tree.locked) gitText(repo.dir, ['worktree', 'unlock', '--', tree.path]);
  const branchLine = tree.branch === null ? null : deleteReleasedBranch(repo, tree.branch);
  return { released: true, why: tree.branch === null ? 'already detached' : 'detached', branch: branchLine };
}

/**
 * Frees the pool folder `folder`: detaches it, removes its claim lock and deletes its landed branch.
 * @param {object} repo openRepo's result
 * @param {string} folder the slot folder
 * @param {string|null} [expectedReason] the lock reason the folder had when the release was decided (`lane release --expect`), so
 *   a folder re-claimed since then is not freed; null: no such check
 * @returns {{ released: boolean, why: string, branch?: string|null }} refused (released false) when it is not a pool folder of this
 *   repository, its lock reason is not `expectedReason` (unlocked included), a claim is filling it, someone else's lock holds it,
 *   it has unfinished work, or its branch is not landed on the base
 */
export function releaseLane(repo, folder, expectedReason = null) {
  if (!isPoolSlot(repo, folder)) return { released: false, why: `not a lane folder of this repository (${poolFolderOf(repo)}/lane-<n>)` };
  return withPoolLock(commonDirOf(repo), `release ${folder}`, () => releaseUnderLock(repo, folder, expectedReason));
}

/** git's first non-empty message line (a local copy: git-tidy imports nothing from home/tools/land). */
const firstLine = (text) => text.split(/[\r\n]+/).find((line) => line.trim() !== '')?.trim() ?? '';

/** The result for a pool slot land could not free: it stays as it is (locked), and `why` ends with the `lane release` step. */
const keptSlot = (repo, folder, why) => ({
  folder: null,
  kept: folder,
  other: null,
  why: `${why}; deal with that, then free it with: ${RELEASE_COMMAND} --repo ${shellWord(repo.dir)} --folder ${shellWord(folder)}`,
});

/**
 * isPoolSlot for land's detach. When the lane home cannot be read (a relative or missing HOME: lane-home.mjs laneHomeOf throws), a
 * `lane-<n>` folder outside the old place counts as a pool slot: it is detached and kept, never removed as a worktree outside the
 * pool, and the land goes on (its lane folder step prints the lane home's problem).
 */
function isPoolSlotAtLand(repo, folder, worktrees) {
  try {
    return isPoolSlot(repo, folder, worktrees);
  } catch (error) {
    if (error instanceof UsageError) throw error;
    return true; // isPoolSlot reads the lane home only for a `lane-<n>` folder that is not in the old place
  }
}

// Every fact is read here, under the pool lock, so no claim, release or reclaim can change the slot between the read and the act.
function detachUnderLock(repo, branch, landedSha) {
  const worktrees = listWorktrees(repo);
  const tree = worktrees.find((entry) => !entry.main && !entry.missing && entry.branch === branch);
  if (tree === undefined) return { folder: null, kept: null, other: null };
  if (!isPoolSlotAtLand(repo, tree.path, worktrees)) return { folder: null, kept: null, other: tree };
  const head = gitText(tree.path, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (head !== landedSha) return keptSlot(repo, tree.path, `its HEAD is at ${head}, not at the landed ${landedSha}`);
  const tracked = gitText(tree.path, ['status', '--porcelain', '--untracked-files=no', '--ignore-submodules=none']);
  if (tracked !== '') return keptSlot(repo, tree.path, 'it has tracked changes');
  deleteFillFile(commonDirOf(repo), readSlot(repo, tree.path, worktrees).slot); // first: see the header
  const switched = runGit(tree.path, ['switch', '--quiet', '--detach', landedSha]);
  if (switched.status !== 0) return keptSlot(repo, tree.path, `git switch failed: ${firstLine(switched.stderr)}`);
  if (tree.locked) {
    const unlocked = runGit(repo.dir, ['worktree', 'unlock', '--', tree.path]); // after the switch: a failed one keeps the lock
    if (unlocked.status !== 0) return keptSlot(repo, tree.path, `git worktree unlock failed: ${firstLine(unlocked.stderr)}`);
  }
  return { folder: tree.path, kept: null, other: null };
}

/**
 * After land's fast-forward, under the pool lock: the pool folder holding `branch` is detached at `landedSha` and unlocked, so prune
 * deletes the branch and keeps the folder for the next lane. A pool folder that is not exactly at the landed sha with clean tracked
 * files, or whose switch or unlock fails, is kept as it is (locked); land never unlocks or removes it any other way.
 * @param {object} repo openRepo's result (opened in the base folder)
 * @param {string} branch the landed lane
 * @param {string} landedSha the full sha that landed
 * @returns {{ folder: string|null, kept: string|null, other: object|null, why?: string }}
 *   folder: the pool folder now free; kept: the pool folder that holds or held `branch` and is not free (why says what stopped it
 *   and the release step); other: the listWorktrees entry of a worktree outside the pool that holds `branch` (the caller's to
 *   remove); all null: no worktree holds it (why set: the detach could not run, nothing was touched). Never throws: the base
 *   already moved, so a failure is reported, not raised. The caller must not hold the pool lock (withPoolLock is not re-entrant).
 */
export function detachLandedSlot(repo, branch, landedSha) {
  try {
    return withPoolLock(commonDirOf(repo), `land ${branch}`, () => detachUnderLock(repo, branch, landedSha));
  } catch (error) {
    return { folder: null, kept: null, other: null, why: error.message };
  }
}

const keptItem = (slot, why) => ({ slot: slot.slot, folder: slot.folder, action: 'kept', why });

/** A free slot whose removal was left for the next reclaim. */
const laterItem = (slot, why) => ({ ...keptItem(slot, `left for later: ${why}`), later: true });

/** Why a new-place free folder last used at `lastUsed` is not idle for `idleMs` yet, or null when it is. */
function idleWhy(lastUsed, now, idleMs) {
  if (lastUsed === null) return 'its last use cannot be read';
  const idle = now - lastUsed;
  return idle < idleMs ? `used ${Math.max(0, Math.floor(idle / MS_PER_HOUR))} h ago` : null; // a use after `now` reads 0 h
}

/** One reclaim decision for a free slot: null to remove it, else why it stays. An old-place folder goes once free; a new-place one when idle and not the kept lowest. */
function reclaimVerdict(slot, keepNumber, now, idleMs) {
  if (slot.old) return null;
  if (slot.number === keepNumber) return `the lowest free folder of a repository used in the last ${idleMs / MS_PER_HOUR} h`;
  return idleWhy(slot.lastUsed, now, idleMs);
}

// Runs inside the pool lock: every fact is read again, the idle time included.
function removeSlot(repo, slot, { now, idleMs, env }) {
  const fresh = readSlot(repo, slot.folder);
  if (fresh.state !== 'free') return keptItem(slot, fresh.why);
  const notIdle = fresh.old ? null : idleWhy(lastUsedMs(slot.folder), now, idleMs); // a use since the first read keeps it
  if (notIdle !== null) return keptItem(slot, notIdle);
  const loss = removalLossWhy(repo, slot.folder); // read right before the removal: what `git worktree remove` would destroy
  if (loss !== null) return keptItem(slot, loss);
  const removed = runGit(repo.dir, ['worktree', 'remove', '--', slot.folder]);
  if (removed.status !== 0) return { slot: slot.slot, folder: slot.folder, action: 'failed', why: removed.stderr.split('\n')[0] };
  return { slot: slot.slot, folder: slot.folder, action: 'removed', why: fresh.old ? OLD_PLACE_WHY : IDLE_WHY, record: recordFolder(env, slot.folder, 'gone', 'git-tidy lane reclaim') };
}

/**
 * Removes the pool folders that are free (detached, clean, landed, unlocked), with `git worktree remove` (never --force): the
 * old-place ones (inside the project) at once, the new-place ones when idle for `idleMs`, except the lowest free new-place folder
 * of a repository used in that time (a busy folder, or a free one used). Each removal holds the pool lock alone and reads its slot
 * again inside it (removeSlot), so a claim waits for one removal at most. Once `budgetMs` is spent no new removal starts; when the
 * pool lock stays held for its whole wait (PoolBusy) none starts either: the remaining free folders come back with `later: true`
 * and go at the next reclaim. Any other error is thrown. The caller must not hold the pool lock (withPoolLock is not re-entrant).
 * @param {object} repo openRepo's result
 * @param {{ now?: number, idleMs?: number, env?: NodeJS.ProcessEnv, budgetMs?: number, clock?: () => number }} [options] now: ms since
 *   the epoch, for the idle time; idleMs: idle time a new-place folder needs; env: where the session id is read; budgetMs: the time
 *   removals may start in; clock: ms now, for the budget
 * @returns {Array<{ slot: string, folder: string, action: 'removed'|'kept'|'failed', why: string, record?: string, later?: true }>}
 */
export function reclaimLanes(repo, { now = Date.now(), idleMs = RECLAIM_IDLE_MS, env = process.env, budgetMs = Infinity, clock = Date.now } = {}) {
  const started = clock();
  // read without the lock: each removal takes it and reads its slot again (removeSlot)
  const slots = poolSlots(repo).map((slot) => ({ ...slot, lastUsed: slot.state === 'free' && !slot.old ? lastUsedMs(slot.folder) : null }));
  const recent = (slot) => slot.lastUsed === null || now - slot.lastUsed < idleMs;
  // used: a lane in flight (a folder in either place holding a branch) or a new-place free folder used within idleMs
  const repoUsed = slots.some((slot) => slot.branch !== null || (slot.state === 'free' && !slot.old && recent(slot)));
  const lowestFree = slots.find((slot) => slot.state === 'free' && !slot.old);
  const keepNumber = repoUsed && lowestFree !== undefined ? lowestFree.number : null;
  const ordered = [...slots].sort((a, b) => Number(b.old) - Number(a.old) || a.number - b.number); // old place first: it goes at once
  const items = [];
  let laterWhy = null; // set once the budget is spent or the pool lock stayed busy: every removal after that is left for later
  for (const slot of ordered) {
    const verdict = slot.state === 'free' ? reclaimVerdict(slot, keepNumber, now, idleMs) : `${slot.state}: ${slot.why}`;
    if (verdict !== null) {
      items.push(keptItem(slot, verdict));
      continue;
    }
    if (laterWhy === null && clock() - started >= budgetMs) laterWhy = `the time budget of ${budgetMs / 1000} s is spent`;
    if (laterWhy !== null) {
      items.push(laterItem(slot, laterWhy));
      continue;
    }
    try {
      items.push(withPoolLock(commonDirOf(repo), `reclaim ${slot.slot}`, () => removeSlot(repo, slot, { now, idleMs, env })));
    } catch (error) {
      if (!(error instanceof PoolBusy)) throw error;
      laterWhy = error.message;
      items.push(laterItem(slot, laterWhy));
    }
  }
  return items;
}
