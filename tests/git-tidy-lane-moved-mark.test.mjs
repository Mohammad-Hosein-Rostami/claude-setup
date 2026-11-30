// Tests of the moved mark `cs-lane-moved` (lib/lane-fill-state.mjs, lane-slot-steps.mjs keptDependencies, lane-pool.mjs takeFreeSlot and
// takeFreeSlotToFill): the mark's own functions on a throw-away worktree, and a claim of a marked lane in checkout and clone mode.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { commit, git, lines } from './git-tidy-helpers.mjs';
import { adminDir, claim, lane, laneEnv, poolPath, writeFile } from './git-tidy-lane-pool-helpers.mjs';
import { NEEDS_CLONE, jsRepo } from './git-tidy-lane-fill-helpers.mjs';
import { makeTempDir } from './temp-dir-helpers.mjs';
import { MOVED_MARK, deleteMovedMark, hasMovedMark, writeMovedMark } from '../home/tools/git-tidy/lib/lane-fill-state.mjs';

const POSIX_NOT_ROOT = { skip: (process.platform === 'win32' && 'permission bits are POSIX') || (process.getuid?.() === 0 && 'root ignores permission bits') };
const POSIX_ONLY = { skip: process.platform === 'win32' && 'a link needs a privilege on Windows' };
const MOVED_FROM = '/old/place/lane-1';
const OWN_FILE = 'node_modules/own.txt';
const LOCKED_FOLDER = join('dist', 'locked');
const CHECKOUT_MODE = { GIT_TIDY_LANE_FILL: 'checkout' };
const READ_ONLY_FOLDER = 0o555;
const WRITABLE_FOLDER = 0o755;

const head = (dir) => git(dir, 'rev-parse', 'HEAD');
const release = (repo, folder, env) => lane(['release', '--repo', repo, '--folder', folder], env);
const markOf = (folder) => join(adminDir(folder), MOVED_MARK);

/** A repo with a lockfile, and its lane-1 claimed and released with an own node_modules file, so the next claim can keep node_modules. */
function releasedLane(env) {
  const repo = jsRepo();
  commit(repo, 'package-lock.json', '{"v":1}');
  const folder = poolPath(repo, 1, env);
  const first = claim(repo, 'first', head(repo), env);
  assert.equal(first.status, 0, first.stderr);
  writeFile(join(folder, OWN_FILE), 'installed in the lane');
  const freed = release(repo, folder, env);
  assert.equal(freed.status, 0, freed.stderr);
  return { repo, folder };
}

/** Claims `branch` in the reused lane-1 and returns the claim's result, asserting it succeeded and took lane-1. */
function reclaim({ repo, folder }, branch, env) {
  const result = claim(repo, branch, head(repo), env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(lines(result)[0], `lane: ${folder}`);
  return result;
}

test('writeMovedMark writes the mark in the admin folder, hasMovedMark is false before and true after, and writing twice is fine', () => {
  const env = laneEnv();
  const { folder } = releasedLane({ ...env, ...CHECKOUT_MODE });
  assert.equal(hasMovedMark(folder), false);
  writeMovedMark(folder, MOVED_FROM);
  assert.equal(hasMovedMark(folder), true);
  assert.equal(readFileSync(markOf(folder), 'utf8'), `moved from ${MOVED_FROM}\n`);
  writeMovedMark(folder, folder);
  assert.equal(hasMovedMark(folder), true);
  assert.equal(readFileSync(markOf(folder), 'utf8'), `moved from ${folder}\n`);
  assert.deepEqual(readdirSync(adminDir(folder)).filter((name) => name.startsWith(MOVED_MARK)), [MOVED_MARK], 'no temp file is left beside it');
  assert.equal(git(folder, 'status', '--porcelain'), '', 'the mark is no change of the working copy');
});

test('deleteMovedMark deletes the mark, and a missing mark is no error', () => {
  const { folder } = releasedLane({ ...laneEnv(), ...CHECKOUT_MODE });
  deleteMovedMark(folder);
  writeMovedMark(folder, MOVED_FROM);
  deleteMovedMark(folder);
  assert.equal(hasMovedMark(folder), false);
  assert.equal(existsSync(markOf(folder)), false);
});

test('a link at the mark name counts as the mark and is not followed: deleteMovedMark removes the link, writeMovedMark replaces it', POSIX_ONLY, () => {
  const { folder } = releasedLane({ ...laneEnv(), ...CHECKOUT_MODE });
  const outside = join(makeTempDir('moved-mark-target-'), 'target.txt');
  writeFileSync(outside, 'not the mark');
  symlinkSync(outside, markOf(folder));
  assert.equal(hasMovedMark(folder), true, 'a link to a file counts');
  writeMovedMark(folder, MOVED_FROM);
  assert.equal(lstatSync(markOf(folder)).isSymbolicLink(), false, 'the link was replaced by a plain file');
  assert.equal(readFileSync(markOf(folder), 'utf8'), `moved from ${MOVED_FROM}\n`);
  assert.equal(readFileSync(outside, 'utf8'), 'not the mark', 'the link target was never written');
  deleteMovedMark(folder);
  symlinkSync(`${outside}.gone`, markOf(folder));
  assert.equal(hasMovedMark(folder), true, 'a dangling link counts too');
  deleteMovedMark(folder);
  assert.equal(hasMovedMark(folder), false);
  assert.equal(readFileSync(outside, 'utf8'), 'not the mark', 'deleting the link left its target alone');
});

test('a folder at the mark name counts as the mark, and deleteMovedMark neither throws nor deletes it', () => {
  const { folder } = releasedLane({ ...laneEnv(), ...CHECKOUT_MODE });
  writeFile(join(markOf(folder), 'inner.txt'), 'inside');
  assert.equal(hasMovedMark(folder), true);
  assert.doesNotThrow(() => deleteMovedMark(folder));
  assert.equal(hasMovedMark(folder), true);
  assert.equal(readFileSync(join(markOf(folder), 'inner.txt'), 'utf8'), 'inside');
});

test('deleteMovedMark never throws where git cannot name an admin folder, and hasMovedMark throws there', () => {
  const notRepo = makeTempDir('moved-mark-no-repo-');
  assert.doesNotThrow(() => deleteMovedMark(notRepo));
  assert.throws(() => hasMovedMark(notRepo));
});

test('deleteMovedMark never throws when the admin folder is read-only: the mark stays', POSIX_NOT_ROOT, () => {
  const { folder } = releasedLane({ ...laneEnv(), ...CHECKOUT_MODE });
  writeMovedMark(folder, MOVED_FROM);
  chmodSync(adminDir(folder), READ_ONLY_FOLDER);
  try {
    assert.doesNotThrow(() => deleteMovedMark(folder));
    assert.equal(hasMovedMark(folder), true);
  } finally {
    chmodSync(adminDir(folder), WRITABLE_FOLDER);
  }
});

for (const [mode, options, extraEnv] of [['checkout', {}, CHECKOUT_MODE], ['clone', NEEDS_CLONE, {}]]) {
  test(`${mode} claim of a reused lane without the mark keeps node_modules while the lockfiles are equal`, options, () => {
    const env = { ...laneEnv(), ...extraEnv };
    const reused = releasedLane(env);
    const result = reclaim(reused, 'second', env);
    assert.equal(lines(result)[1], 'kept: node_modules');
    assert.equal(readFileSync(join(reused.folder, OWN_FILE), 'utf8'), 'installed in the lane');
  });

  test(`${mode} claim of a marked lane keeps no dependency folder, deletes the mark and hands the lane out`, options, () => {
    const env = { ...laneEnv(), ...extraEnv };
    const reused = releasedLane(env);
    writeMovedMark(reused.folder, MOVED_FROM);
    const result = reclaim(reused, 'second', env);
    assert.equal(lines(result)[1], 'kept: none');
    assert.equal(existsSync(join(reused.folder, OWN_FILE)), false, 'the clean dropped node_modules');
    assert.equal(existsSync(markOf(reused.folder)), false, 'the mark is gone after the claim');
    assert.equal(git(reused.folder, 'rev-parse', '--abbrev-ref', 'HEAD'), 'second');
    assert.match(lane(['list', '--repo', reused.repo], env).stdout, /^lane-1 busy locked \(cs-lane-pool second\)$/m);
  });

  test(`${mode} claim of a lane whose mark cannot be deleted still succeeds and keeps nothing`, options, () => {
    const env = { ...laneEnv(), ...extraEnv };
    const reused = releasedLane(env);
    mkdirSync(markOf(reused.folder));
    writeFile(join(markOf(reused.folder), 'inner.txt'), 'inside');
    const result = reclaim(reused, 'second', env);
    assert.equal(lines(result)[1], 'kept: none');
    assert.equal(existsSync(join(reused.folder, OWN_FILE)), false);
    assert.equal(readFileSync(join(markOf(reused.folder), 'inner.txt'), 'utf8'), 'inside', 'the folder at the mark name was not deleted');
  });

  test(`${mode} claim deletes the mark only after the clean: a clean that fails leaves it, and the next claim keeps nothing`, { ...options, ...POSIX_NOT_ROOT }, () => {
    const env = { ...laneEnv(), ...extraEnv };
    const reused = releasedLane(env);
    writeFile(join(reused.folder, LOCKED_FOLDER, 'stuck.txt'), 'git clean cannot delete this');
    writeMovedMark(reused.folder, MOVED_FROM);
    chmodSync(join(reused.folder, LOCKED_FOLDER), READ_ONLY_FOLDER);
    try {
      const failed = claim(reused.repo, 'second', head(reused.repo), env);
      assert.notEqual(failed.status, 0);
      assert.match(failed.stderr, /git clean -fdxq failed/);
      assert.equal(hasMovedMark(reused.folder), true, 'the mark is still there when the clean fails');
    } finally {
      chmodSync(join(reused.folder, LOCKED_FOLDER), WRITABLE_FOLDER);
    }
    writeFile(join(reused.folder, OWN_FILE), 'installed again after the failed claim');
    const freed = release(reused.repo, reused.folder, env);
    assert.equal(freed.status, 0, freed.stdout + freed.stderr);
    const result = reclaim(reused, 'third', env);
    assert.equal(lines(result)[1], 'kept: none', 'the mark that survived the failed claim still holds the dependency folders back');
    assert.equal(existsSync(join(reused.folder, OWN_FILE)), false);
    assert.equal(existsSync(markOf(reused.folder)), false, 'and this claim, whose clean ran, deleted it');
  });
}
