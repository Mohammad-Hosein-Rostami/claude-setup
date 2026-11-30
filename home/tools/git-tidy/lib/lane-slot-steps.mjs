// Purpose: the steps a lane claim (lane-pool.mjs) takes on one slot folder: which dependency folders its clean keeps, the ignored
//   entries of a folder, putting the folder at the lane (its branch, or detached for a snapshot) and locking the slot.
// Exports: keptDependencies, ignoredEntries, enterLane, lockSlot.
// Invariants:
// - A dependency folder is kept only when none of its lockfiles differ between the folder's old HEAD and the new tip, and never in a
//   folder carrying the moved mark (lane-fill-state.mjs).
// - A branch switch ends by reading HEAD again (confirmOnBranch) and throws on a race; an existing branch is switched to as it is
//   (no reset).
// - A slot is locked only after it reads unlocked and on the expected branch (lane-release.mjs slotTree).
// - Imports nothing from lane-pool.mjs, which imports this file (no import cycle).
import { gitFlag, gitText, runGit } from './git.mjs';
import { hasMovedMark } from './lane-fill-state.mjs';
import { LOCK_REASON_PREFIX } from './lane-slots.mjs';
import { slotTree } from './lane-release.mjs';

/** Dependency folders a claim keeps (git clean -e) when none of their lockfiles differ between the folder's old HEAD and the new tip. */
const KEPT_DEPENDENCY_FOLDERS = Object.freeze([
  Object.freeze({ folder: 'node_modules', lockfiles: Object.freeze(['pnpm-lock.yaml', 'yarn.lock', 'package-lock.json', 'bun.lock', 'bun.lockb', 'package.json']) }),
  Object.freeze({ folder: '.venv', lockfiles: Object.freeze(['uv.lock', 'poetry.lock', 'Pipfile.lock', 'requirements*.txt', 'pyproject.toml']) }),
]);
const HEADS = 'refs/heads/';

/** `[{ folder, same }]`: per kept kind, whether its lockfiles are equal between the two commits (`git diff --quiet`). */
function lockfilesSame(repo, from, to) {
  return KEPT_DEPENDENCY_FOLDERS.map(({ folder, lockfiles }) => {
    if (from === to) return { folder, same: true };
    const pathspecs = lockfiles.map((name) => `:(glob)**/${name}`);
    return { folder, same: gitFlag(repo.dir, ['diff', '--quiet', from, to, '--', ...pathspecs]) }; // exit 0: no difference
  });
}

/** The ignored entries of `folder` (`--directory`: a wholly ignored folder is one entry), repo-relative, without a trailing `/`. */
export const ignoredEntries = (folder) => gitText(folder, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'])
  .split('\0').filter((entry) => entry !== '').map((entry) => entry.replace(/\/$/, ''));

/** Names of the kept kinds that exist in `folder` as ignored folders (any depth). */
function presentDependencyFolders(folder, names) {
  const ignored = ignoredEntries(folder);
  return names.filter((name) => ignored.some((entry) => entry.split('/').includes(name)));
}

/** The kept kinds whose lockfiles are equal between the slot's HEAD and `target` (`keep`, for git clean -e) and those present (`kept`); none in a folder carrying the moved mark. */
export function keptDependencies(repo, folder, target) {
  if (hasMovedMark(folder)) return { keep: [], kept: [] }; // moved out of the old place: its dependency folders may name the old path (a venv's scripts do)
  const oldHead = gitText(folder, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const keep = lockfilesSame(repo, oldHead, target).filter(({ same }) => same).map((kind) => kind.folder);
  return { keep, kept: presentDependencyFolders(folder, keep) };
}

/** Re-reads that `folder` has `branch` checked out with no unfinished operation; throws when it does not (a race), before a write. */
function confirmOnBranch(folder, branch) {
  const head = runGit(folder, ['symbolic-ref', '-q', 'HEAD']).stdout.trim();
  if (head !== `${HEADS}${branch}`) throw new Error(`${folder} is not on ${branch} after the switch (it is on ${head || 'a detached HEAD'})`);
}

/** Switches `folder` to the lane's branch: a new one at `base`, an existing one as it is (no reset). */
function switchTo(folder, branch, base, exists) {
  const args = exists ? ['switch', '--quiet', '--no-guess', branch] : ['switch', '--quiet', '--no-track', '-c', branch, base];
  gitText(folder, args);
  confirmOnBranch(folder, branch);
}

/** Puts `folder` at the lane: on its branch (switchTo), or for a snapshot (no branch) detached at its target. */
export function enterLane(folder, lane) {
  if (lane.branch === null) gitText(folder, ['switch', '--quiet', '--detach', lane.target]);
  else switchTo(folder, lane.branch, lane.base, lane.exists);
}

/** Locks the slot as `cs-lane-pool <label>` after checking it is unlocked and holds `heldBranch` (null: detached). */
export function lockSlot(repo, folder, label, heldBranch) {
  const tree = slotTree(repo, folder);
  if (tree === undefined || tree.locked || tree.branch !== heldBranch) throw new Error(`${folder} changed before its lock (locked or on another branch)`);
  gitText(repo.dir, ['worktree', 'lock', '--reason', `${LOCK_REASON_PREFIX} ${label}`, '--', folder]);
}
