// Tests of git-tidy's reclaimLanes (lib/lane-release.mjs) that no other test pins: an old-place lane is moved into the lane home only
// while it reads free under the pool lock, a new-place one is removed only while it is free and idle, both inside the lock; races between
// the first read and the move or removal, the time budget, a busy pool lock, a foreign folder at the target and a failed move.
// Every repo and HOME is a temp one (git-tidy-lane-pool-helpers.mjs laneEnv); reclaimLanes runs in this process with that HOME.
import childProcess from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLEAN_ENV, commit, git, makeRepo } from './git-tidy-helpers.mjs';
import { adminDir, backdateUse, claim, lane, laneEnv, poolPath } from './git-tidy-lane-pool-helpers.mjs';
import { reclaimLanes } from '../home/tools/git-tidy/lib/lane-pool.mjs';
import { openRepo } from '../home/tools/git-tidy/lib/repo.mjs';
import { POOL_LOCK_NAME } from '../home/tools/git-tidy/lib/pool-lock.mjs';

const MOVED_MARK = 'cs-lane-moved';
const MS_PER_HOUR = 60 * 60 * 1000;
const IDLE_MS = 24 * MS_PER_HOUR; // RECLAIM_IDLE_MS: a new-place folder unused this long is removed
const MINUTE_MS = 60 * 1000;
const PAST_POOL_LOCK_WAIT_MS = 61_000; // withPoolLock waits 60 s for a live holder
const CAN_CHMOD = process.platform !== 'win32' && process.getuid?.() !== 0; // a read-only folder stops nobody who is root
const head = (dir) => git(dir, 'rev-parse', 'HEAD');
const release = (repo, folder, env) => lane(['release', '--repo', repo, '--folder', folder], env);

/** Runs `work` with `env` (a laneEnv) applied to process.env: reclaimLanes reads HOME for the lane home and git's own settings from it. */
function inEnv(env, work) {
  const applied = { ...CLEAN_ENV, ...env };
  const saved = Object.keys(applied).map((name) => [name, process.env[name]]);
  Object.assign(process.env, applied);
  try {
    return work();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** reclaimLanes on `repo` as `git-tidy lane reclaim` opens it; `options` are reclaimLanes's (clock, budgetMs, now, idleMs). */
const reclaim = (repo, env, options = {}) => inEnv(env, () => reclaimLanes(openRepo(repo, null), { env, ...options }));

/**
 * A clock whose second call runs `between`. reclaimLanes reads it once at its start and once before each move or removal, after the
 * first read of the slots and before the pool lock: the moment another session can change a slot.
 */
function clockWith(between) {
  let calls = 0;
  return () => {
    calls += 1;
    if (calls === 2) between();
    return Date.now();
  };
}

/** Runs `work` with every `git` that reclaimLanes starts also reported to `onGit(args)`; git itself runs as always. */
function withGitSpy(onGit, work) {
  const real = childProcess.spawnSync;
  childProcess.spawnSync = (command, args, ...rest) => {
    if (command === 'git') onGit(args);
    return real(command, args, ...rest);
  };
  syncBuiltinESMExports();
  try {
    return work();
  } finally {
    childProcess.spawnSync = real;
    syncBuiltinESMExports();
  }
}

const isGitCommand = (args, ...words) => words.every((word, index) => args[index] === word);

/** A free old-place lane `<repo>/.claude/worktrees/lane-<number>`: detached at the base, clean, unlocked. */
function oldLane(repo, number, { branch = null } = {}) {
  const folder = join(repo, '.claude', 'worktrees', `lane-${number}`);
  git(repo, 'worktree', 'add', '-q', ...(branch === null ? ['--detach', folder] : ['-b', branch, folder]));
  return folder;
}

/** Claims and releases `count` new-place folders of `repo`, so they are free (a landed lane's state). */
function freeNewLanes(repo, count, env) {
  for (let number = 1; number <= count; number++) assert.equal(claim(repo, `l${number}`, head(repo), env).status, 0);
  for (let number = 1; number <= count; number++) assert.equal(release(repo, poolPath(repo, number, env), env).status, 0);
}

/** Sets the files lastUsedMs reads (HEAD reflog, HEAD, index) to `ageMs` before `nowMs`. */
function useAgo(folder, ageMs, nowMs) {
  const when = new Date(nowMs - ageMs);
  for (const name of [join('logs', 'HEAD'), 'HEAD', 'index']) {
    const file = join(adminDir(folder), name);
    if (existsSync(file)) utimesSync(file, when, when);
  }
}

const worktreePaths = (repo) => git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).map((line) => normalize(line.slice('worktree '.length)));
const commonDirOf = (repo) => git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir');
const markOf = (folder) => join(adminDir(folder), MOVED_MARK);

/** The one item of `items` about `folder`. */
function itemOf(items, folder) {
  const found = items.filter((item) => item.folder === folder);
  assert.equal(found.length, 1, JSON.stringify(items, null, 1));
  return found[0];
}

test('reclaim never moves a dirty, locked, branch-holding or unlanded old-place lane: each stays where it is and is reported kept', () => {
  const repo = makeRepo();
  const env = laneEnv();
  const dirty = oldLane(repo, 1);
  writeFileSync(join(dirty, 'draft.txt'), 'unsaved work');
  const locked = oldLane(repo, 2);
  git(repo, 'worktree', 'lock', '--reason', 'someone', locked);
  const onBranch = oldLane(repo, 3, { branch: 'lane/work' });
  const unlanded = oldLane(repo, 4);
  commit(unlanded, 'unlanded.txt');
  const before = worktreePaths(repo);

  const items = reclaim(repo, env);

  const expected = [[dirty, /^busy: 1 uncommitted or untracked files$/], [locked, /^busy: locked \(someone\)$/], [onBranch, /^busy: holds branch lane\/work/], [unlanded, /^busy: HEAD [0-9a-f]{8} has commits that are not on main$/]];
  assert.equal(items.length, expected.length, JSON.stringify(items, null, 1));
  for (const [folder, why] of expected) {
    const item = itemOf(items, folder);
    assert.deepEqual([item.action, item.step, item.later], ['kept', 'move', undefined], JSON.stringify(item));
    assert.match(item.why, why);
    assert.ok(existsSync(folder), `${folder} stays in the old place`);
  }
  assert.deepEqual(worktreePaths(repo), before);
  assert.ok(!existsSync(dirname(poolPath(repo, 1, env))), 'nothing was moved, so the lane home was never made');
  assert.equal(readFileSync(join(dirty, 'draft.txt'), 'utf8'), 'unsaved work');
});

test('reclaim moves a free idle old-place lane into the lane home: worktree list, folder, reflog, files and the moved mark follow', () => {
  const repo = makeRepo();
  const env = laneEnv();
  const folder = oldLane(repo, 1);
  git(folder, 'commit', '-q', '--allow-empty', '-m', 'work in the lane');
  git(folder, 'switch', '-q', '--detach', 'main');
  writeFileSync(join(repo, '.git', 'info', 'exclude'), '/.claude/worktrees/\nkept-dep/\n', { flag: 'a' });
  mkdirSync(join(folder, 'kept-dep'));
  writeFileSync(join(folder, 'kept-dep', 'x.js'), 'ignored file');
  const target = poolPath(repo, 1, env);

  const items = reclaim(repo, env);

  assert.equal(items.length, 1, JSON.stringify(items));
  const [item] = items;
  assert.deepEqual([item.action, item.step, item.folder, item.to], ['moved', 'move', folder, target], JSON.stringify(item));
  assert.equal(item.record, 'recorded', 'a gone record is written when a session id is known');
  assert.ok(worktreePaths(repo).includes(target), 'git worktree list shows the new path');
  assert.ok(!worktreePaths(repo).includes(folder), 'and no longer the old one');
  assert.ok(existsSync(join(target, '.git')) && !existsSync(folder));
  assert.match(git(target, 'reflog', 'show', 'HEAD', '--format=%gs'), /commit: work in the lane/, 'the HEAD reflog goes along');
  assert.equal(readFileSync(join(target, 'kept-dep', 'x.js'), 'utf8'), 'ignored file', 'ignored files go along');
  assert.equal(readFileSync(markOf(target), 'utf8'), `moved from ${folder}\n`);
});

test('reclaim keeps an old-place lane that turns busy or locked between the first read and the move, and moves nothing', async (context) => {
  const disturbances = [
    ['turns busy: an untracked file appears', (repo, folder) => writeFileSync(join(folder, 'late.txt'), 'work'), /uncommitted or untracked/],
    ['is locked by someone', (repo, folder) => git(repo, 'worktree', 'lock', '--reason', 'someone', folder), /locked \(someone\)/],
  ];
  for (const [name, disturb, why] of disturbances) {
    await context.test(`the lane ${name}`, () => {
      const repo = makeRepo();
      const env = laneEnv();
      const folder = oldLane(repo, 1);
      const target = poolPath(repo, 1, env);

      const items = reclaim(repo, env, { clock: clockWith(() => disturb(repo, folder)) });

      const item = itemOf(items, folder);
      assert.deepEqual([item.action, item.step, item.later], ['kept', 'move', undefined], JSON.stringify(item));
      assert.match(item.why, why);
      assert.ok(existsSync(folder) && !existsSync(target), 'the lane stays in the old place');
      assert.deepEqual(worktreePaths(repo), [repo, folder]);
    });
  }
});

test('reclaim keeps a new-place idle lane that a claim takes between the first read and the removal', () => {
  const repo = makeRepo();
  const env = laneEnv();
  freeNewLanes(repo, 1, env);
  const folder = poolPath(repo, 1, env);
  backdateUse(folder);
  const claimed = () => {
    const result = claim(repo, 'race/b', head(repo), env);
    assert.equal(result.stdout.split('\n')[0], `lane: ${folder}`, result.stderr);
    backdateUse(folder); // the claim's switch refreshes the use time; set back, only the slot read inside the lock can tell it is claimed now
  };

  const items = reclaim(repo, env, { clock: clockWith(claimed) });

  const item = itemOf(items, folder);
  assert.deepEqual([item.action, item.step], ['kept', 'remove'], JSON.stringify(item));
  assert.match(item.why, /locked \(cs-lane-pool race\/b\)/);
  assert.equal(git(folder, 'symbolic-ref', 'HEAD'), 'refs/heads/race/b', 'the claim keeps its folder and branch');
});

test('reclaim reports an old-place lane that another run moved first as already moved, not as failed', () => {
  const repo = makeRepo();
  const env = laneEnv();
  const folder = oldLane(repo, 1);
  const target = poolPath(repo, 1, env);
  const otherRun = () => {
    mkdirSync(dirname(target), { recursive: true });
    git(repo, 'worktree', 'move', '--', folder, target);
  };

  const items = reclaim(repo, env, { clock: clockWith(otherRun) });

  const item = itemOf(items, folder);
  assert.deepEqual([item.action, item.step, item.why], ['kept', 'move', `moved already, to ${target}`]);
  assert.deepEqual(worktreePaths(repo), [repo, target]);
});

test('reclaim keeps a new-place free lane idle 1 minute short of 24 h and removes one idle 1 minute past it', () => {
  const repo = makeRepo();
  const env = laneEnv();
  freeNewLanes(repo, 3, env); // lane-1 is used now: the lowest free folder of a used repo stays whatever the others do
  const [, short, past] = [1, 2, 3].map((number) => poolPath(repo, number, env));
  const now = Date.now(); // one clock for the ages and the reclaim, so a slow machine cannot age the short lane past its margin
  useAgo(short, IDLE_MS - MINUTE_MS, now);
  useAgo(past, IDLE_MS + MINUTE_MS, now);

  const items = reclaim(repo, env, { now });

  const kept = itemOf(items, short);
  assert.deepEqual([kept.action, kept.why], ['kept', 'used 23 h ago']);
  assert.ok(existsSync(short));
  const removed = itemOf(items, past);
  assert.deepEqual([removed.action, removed.step], ['removed', 'remove'], JSON.stringify(removed));
  assert.ok(!existsSync(past) && !worktreePaths(repo).includes(past));
});

test('reclaim reads the idle time again inside the lock: a use recorded after the first read keeps the folder', () => {
  const repo = makeRepo();
  const env = laneEnv();
  freeNewLanes(repo, 2, env);
  const [, idle] = [1, 2].map((number) => poolPath(repo, number, env));
  backdateUse(idle);
  const used = () => {
    const now = new Date();
    utimesSync(join(adminDir(idle), 'HEAD'), now, now);
  };

  const items = reclaim(repo, env, { clock: clockWith(used) });

  const item = itemOf(items, idle);
  assert.deepEqual([item.action, item.step, item.why], ['kept', 'remove', 'used 0 h ago']);
  assert.ok(existsSync(idle));
});

test('reclaim keeps the lane that just landed and the lowest free lane of a used repo, and removes the idle one after them', () => {
  const repo = makeRepo();
  const env = laneEnv();
  freeNewLanes(repo, 3, env);
  const [lowest, justLanded, idle] = [1, 2, 3].map((number) => poolPath(repo, number, env));
  backdateUse(lowest);
  backdateUse(idle);

  const items = reclaim(repo, env);

  assert.match(itemOf(items, justLanded).why, /^used 0 h ago$/);
  assert.match(itemOf(items, lowest).why, /^the lowest free folder of a repository used in the last 24 h$/);
  assert.equal(itemOf(items, idle).action, 'removed');
  assert.deepEqual([lowest, justLanded, idle].map((folder) => existsSync(folder)), [true, true, false]);
});

test('reclaim removes a new-place folder only while the pool lock file exists, and has released it by the end', () => {
  const repo = makeRepo();
  const env = laneEnv();
  freeNewLanes(repo, 1, env);
  const folder = poolPath(repo, 1, env);
  backdateUse(folder);
  const lock = join(commonDirOf(repo), POOL_LOCK_NAME);
  const lockedAtRemoval = [];

  const items = withGitSpy((args) => {
    if (isGitCommand(args, 'worktree', 'remove')) lockedAtRemoval.push(existsSync(lock));
  }, () => reclaim(repo, env));

  assert.equal(itemOf(items, folder).action, 'removed');
  assert.deepEqual(lockedAtRemoval, [true], 'git worktree remove ran once, with the lock held');
  assert.ok(!existsSync(lock), 'the lock is released');
});

test('reclaim moves an old-place folder only while the pool lock file exists, with the moved mark already in its admin folder', () => {
  const repo = makeRepo();
  const env = laneEnv();
  const folder = oldLane(repo, 1);
  const mark = markOf(folder);
  const lock = join(commonDirOf(repo), POOL_LOCK_NAME);
  const atMove = [];

  const items = withGitSpy((args) => {
    if (isGitCommand(args, 'worktree', 'move')) atMove.push({ locked: existsSync(lock), marked: existsSync(mark) });
  }, () => reclaim(repo, env));

  assert.equal(itemOf(items, folder).action, 'moved');
  assert.deepEqual(atMove, [{ locked: true, marked: true }], 'git worktree move ran once, after the mark was written, with the lock held');
  assert.ok(!existsSync(lock), 'the lock is released');
});

/** An old-place free lane and a new-place idle one: what a reclaim would move and remove. */
function movableAndRemovable(repo, env) {
  freeNewLanes(repo, 1, env);
  const idle = poolPath(repo, 1, env);
  backdateUse(idle);
  return { old: oldLane(repo, 2), idle };
}

test('reclaim with a spent time budget moves and removes nothing: every folder comes back as left for later', () => {
  const repo = makeRepo();
  const env = laneEnv();
  const { old, idle } = movableAndRemovable(repo, env);
  const before = worktreePaths(repo);

  const items = reclaim(repo, env, { budgetMs: 0 });

  assert.equal(items.length, 2, JSON.stringify(items));
  for (const item of items) {
    assert.deepEqual([item.action, item.later], ['kept', true], JSON.stringify(item));
    assert.match(item.why, /^left for later: the time budget of 0 s is spent$/);
  }
  assert.deepEqual(worktreePaths(repo), before);
  assert.ok(existsSync(old) && existsSync(idle));
});

test('reclaim lets the folder it started on go and defers the next one once the clock passes the budget', () => {
  const repo = makeRepo();
  const env = laneEnv();
  const first = oldLane(repo, 1);
  const second = oldLane(repo, 2);
  let calls = 0;
  const clock = () => (++calls <= 2 ? 0 : 5000); // the start, then the first folder's check are inside the budget of 1 s

  const items = reclaim(repo, env, { budgetMs: 1000, clock });

  assert.equal(itemOf(items, first).action, 'moved');
  const later = itemOf(items, second);
  assert.deepEqual([later.action, later.later, later.step, later.why], ['kept', true, 'move', 'left for later: the time budget of 1 s is spent']);
  assert.ok(existsSync(second));
});

test("a deferred item's step is move for an old-place lane and remove for a new-place one", () => {
  const repo = makeRepo();
  const env = laneEnv();
  const { old, idle } = movableAndRemovable(repo, env);

  const items = reclaim(repo, env, { budgetMs: 0 });

  assert.deepEqual([itemOf(items, old).step, itemOf(items, idle).step], ['move', 'remove']);
});

test('a pool lock held by a live session stops the run: every free folder comes back as later, none is moved, nothing is thrown', () => {
  const repo = makeRepo();
  const env = laneEnv();
  const first = oldLane(repo, 1);
  const second = oldLane(repo, 2);
  const lock = join(commonDirOf(repo), POOL_LOCK_NAME);
  writeFileSync(lock, `${process.pid} ${'a'.repeat(32)} held by the test`, { flag: 'wx', mode: 0o600 });
  const realNow = Date.now;
  // The wait for the lock is 60 s: from the moment the first lock attempt starts, the clock it reads jumps past it (a live lock under
  // 120 s old is not stale). A run that tried the lock again for the second folder would find it released here and move it.
  let lockClockReads = 0;
  const pastTheWait = () => (++lockClockReads === 1 ? realNow() : realNow() + PAST_POOL_LOCK_WAIT_MS);
  let afterFirst = 0;
  const clock = () => {
    afterFirst += 1;
    if (afterFirst === 2) Date.now = pastTheWait;
    if (afterFirst > 2) rmSync(lock);
    return realNow();
  };

  let items;
  try {
    items = reclaim(repo, env, { clock });
  } finally {
    Date.now = realNow;
    rmSync(lock, { force: true });
  }

  for (const folder of [first, second]) {
    const item = itemOf(items, folder);
    assert.deepEqual([item.action, item.later, item.step], ['kept', true, 'move'], JSON.stringify(item));
    assert.match(item.why, /^left for later: the lane pool lock .* is held \(.*held by the test\)/);
    assert.ok(existsSync(folder));
  }
  assert.deepEqual(worktreePaths(repo), [repo, first, second]);
});

test('a moved mark is in the lane admin folder before git moves the folder', () => {
  const repo = makeRepo();
  const env = laneEnv();
  const folder = oldLane(repo, 1);
  const mark = markOf(folder);
  const seenAtMove = [];

  withGitSpy((args) => {
    if (isGitCommand(args, 'worktree', 'move')) seenAtMove.push(existsSync(mark) ? readFileSync(mark, 'utf8') : null);
  }, () => reclaim(repo, env));

  assert.deepEqual(seenAtMove, [`moved from ${folder}\n`]);
});

test('reclaim keeps an old-place lane when a foreign folder or file is at its target, leaves that entry as it was and reports no failure', async (context) => {
  const foreigners = [
    ['a folder with files', (target) => { mkdirSync(target); writeFileSync(join(target, 'keep.txt'), 'precious'); }],
    ['an empty folder', (target) => mkdirSync(target)],
    ['a file', (target) => writeFileSync(target, 'precious')],
  ];
  for (const [name, plant] of foreigners) {
    await context.test(`${name} at the target`, () => {
      const repo = makeRepo();
      const env = laneEnv();
      const folder = oldLane(repo, 1);
      const target = poolPath(repo, 1, env);
      mkdirSync(dirname(target), { recursive: true });
      plant(target);
      assert.deepEqual(worktreePaths(repo), [repo, folder], 'the planted entry is not a worktree');

      const items = reclaim(repo, env);

      const item = itemOf(items, folder);
      assert.deepEqual([item.action, item.step, item.to], ['kept', 'move', undefined], JSON.stringify(item));
      assert.equal(item.why, `a folder is already at ${target}`);
      assert.ok(!items.some((entry) => entry.action === 'failed' || entry.action === 'moved'), JSON.stringify(items));
      assert.ok(existsSync(folder), 'the lane stays in the old place');
      assert.deepEqual(worktreePaths(repo), [repo, folder]);
      if (name === 'a file') assert.equal(readFileSync(target, 'utf8'), 'precious');
      else assert.equal(existsSync(join(target, 'keep.txt')), name === 'a folder with files');
    });
  }
});

test('reclaim reports a move that git refuses as failed, leaves the lane in the old place and keeps the moved mark', { skip: !CAN_CHMOD && 'a read-only folder does not stop root or Windows' }, () => {
  const repo = makeRepo();
  const env = laneEnv();
  const folder = oldLane(repo, 1);
  const target = poolPath(repo, 1, env);
  const home = dirname(target);
  mkdirSync(home, { recursive: true });
  chmodSync(home, 0o555);
  let items;
  try {
    items = reclaim(repo, env);
  } finally {
    chmodSync(home, 0o700);
  }

  const item = itemOf(items, folder);
  assert.deepEqual([item.action, item.step, item.to], ['failed', 'move', undefined], JSON.stringify(item));
  assert.match(item.why, /failed to move/);
  assert.ok(existsSync(folder) && !existsSync(target), 'the lane is still in the old place');
  assert.deepEqual(worktreePaths(repo), [repo, folder]);
  assert.equal(readFileSync(markOf(folder), 'utf8'), `moved from ${folder}\n`, 'the mark was written first and stays (harmless: an old-place lane is never claimed)');
});
