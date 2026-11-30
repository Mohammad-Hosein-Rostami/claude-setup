// Tests of the lane folder step of land (home/tools/land/after-landing.mjs reclaimAfter and reclaimLine, git-tidy reclaimLanes): after
// a landing, free old-place lane folders are moved into the lane home, free new-place folders idle 24 h are removed, and land prints
// one line per folder it moved, removed or kept; a failing step never fails the land, and the just-landed new-place lane stays.
// Every repository is a throw-away one in the OS temp folder (git-tidy-helpers.mjs) and every child gets its own temp HOME, so the
// lane home (<HOME>/.cs-lanes/) and the ledger are there and never in the real ~/.claude.
// Not covered here: land's `lane folders: <n> left for the next land (...)` line. It needs the 60 s budget spent or the pool lock
// held for its 60 s wait, and land has no knob for either; the item shape behind it is checked directly (last test).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { accessSync, chmodSync, constants, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CLEAN_ENV, commit, git, lines, makeRepo } from './git-tidy-helpers.mjs';
import { adminDir, backdateUse, claim, laneEnv, poolPath } from './git-tidy-lane-pool-helpers.mjs';

const LAND = fileURLToPath(new URL('../home/tools/land/land.mjs', import.meta.url));
const TIDY_LIB = pathToFileURL(fileURLToPath(new URL('../home/tools/git-tidy/lib/', import.meta.url))).href;
const LANE = 'lane/x';
const POOL_IGNORE = '.claude/'; // old-place lane folders live in <repo>/.claude/worktrees; a real project ignores them, or the base is dirty
const OLD_PLACE = join('.claude', 'worktrees');
const MOVED_WHY = 'free, in the old place inside the project';
const OLD_PLACE_DETACHED = `${MOVED_WHY}: the lane folder step below moves it out`;
const REMOVED_WHY = 'idle, landed, clean';
const MOVED_MARK = 'cs-lane-moved'; // the file reclaim writes into a lane's admin folder before it moves the lane
const FULL_SHA = '[0-9a-f]{40}';

/** Runs land.mjs with `args` from `cwd`, with `home` as HOME and USERPROFILE (the lane home and the ledger go there). */
const landWith = (home, args, cwd) =>
  spawnSync(process.execPath, [LAND, ...args], { cwd, encoding: 'utf8', env: { ...CLEAN_ENV, HOME: home, USERPROFILE: home } });

const headOf = (dir) => git(dir, 'rev-parse', 'HEAD');
const branchExists = (repo, name) =>
  spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { cwd: repo, env: CLEAN_ENV }).status === 0;
const isWritable = (dir) => {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};
const worktreePaths = (repo) =>
  git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).map((line) => realpathSync(line.slice('worktree '.length)));

/**
 * A repo that ignores the old-place folders, with `lane/x` claimed from the lane home and holding one commit. `earlier` more lanes
 * are claimed before it (lane-1 .. lane-<earlier>, still claimed and unfreed), so lane/x is lane-<earlier + 1>.
 */
function landableLane({ earlier = 0 } = {}) {
  const repo = makeRepo();
  commit(repo, '.gitignore', `${POOL_IGNORE}\n`);
  const env = laneEnv();
  for (let number = 1; number <= earlier; number += 1) assert.equal(claim(repo, `lane/early-${number}`, headOf(repo), env).status, 0);
  assert.equal(claim(repo, LANE, headOf(repo), env).status, 0);
  const folder = poolPath(repo, earlier + 1, env);
  commit(folder, 'lane.txt');
  const earlierFolders = Array.from({ length: earlier }, (_, index) => poolPath(repo, index + 1, env));
  return { repo, env, folder, earlierFolders, home: join(folder, '..') };
}

/** Frees the claimed lanes at `folders`: detached at main, unlocked, idle for 30 h. */
function freeIdle({ repo }, folders) {
  for (const folder of folders) {
    git(folder, 'switch', '-q', '--detach', 'main');
    git(repo, 'worktree', 'unlock', folder);
    backdateUse(folder);
  }
}

/** A free old-place lane `lane-<number>`: detached at main, clean, unlocked. Returns its real path. */
function oldPlaceLane(repo, number) {
  const folder = join(repo, OLD_PLACE, `lane-${number}`);
  git(repo, 'worktree', 'add', '-q', '--detach', folder);
  return realpathSync(folder);
}

/** Claims one lane per branch (lane-2, lane-3, ... of the lane home; all claimed first, since a claim takes a free lane), then frees them idle. */
function idleNewPlaceLanes(fixture, branches) {
  const folders = branches.map((branch, index) => {
    assert.equal(claim(fixture.repo, branch, headOf(fixture.repo), fixture.env).status, 0);
    return poolPath(fixture.repo, index + 2, fixture.env);
  });
  freeIdle(fixture, folders);
  return folders;
}

/** Lands lane/x and returns the result; the exit status is checked. */
function landLane({ repo, env }) {
  const result = landWith(env.HOME, [LANE, '--repo', repo], repo);
  assert.equal(result.status, 0, result.stderr);
  return result;
}

const movedLine = (old, target) => `lane folder ${old} moved to ${target} (${MOVED_WHY})`;
const lineAbout = (result, folder) => lines(result).filter((line) => line.startsWith(`lane folder ${folder} `));

test('a free old-place lane is moved into the lane home by the land: the moved line, the folder and its worktree entry follow', () => {
  const fixture = landableLane();
  const old = oldPlaceLane(fixture.repo, 2);
  const target = join(fixture.home, 'lane-2');
  const oldHead = headOf(old);
  const result = landLane(fixture);
  assert.deepEqual(lineAbout(result, old), [movedLine(old, target)], result.stdout);
  assert.equal(existsSync(old), false, 'the old-place folder is gone');
  assert.equal(headOf(target), oldHead, 'the moved folder is the same lane');
  assert.ok(worktreePaths(fixture.repo).includes(target), 'git lists the lane at its new place');
  assert.ok(existsSync(join(adminDir(target), MOVED_MARK)), 'the moved mark was written before the move');
});

test('a free new-place lane idle 24 h is removed by the land with the removed line; the just-landed lane above it is not touched', () => {
  const fixture = landableLane({ earlier: 2 });
  const [lowest, idle] = fixture.earlierFolders; // lane-1 is the lowest free folder of a used repository: kept silently; lane-2 goes
  freeIdle(fixture, fixture.earlierFolders);
  const result = landLane(fixture);
  const mainNow = headOf(fixture.repo);
  assert.deepEqual(lineAbout(result, idle), [`lane folder ${idle} removed (${REMOVED_WHY})`], result.stdout);
  assert.equal(existsSync(idle), false);
  assert.deepEqual(lineAbout(result, lowest), [], 'the kept lowest folder prints no line');
  assert.equal(existsSync(lowest), true);
  assert.deepEqual(lineAbout(result, fixture.folder), [`lane folder ${fixture.folder} detached at ${mainNow} (kept for the next lane)`], 'its own land only detached it');
  assert.ok(existsSync(fixture.folder), 'the just-landed lane folder is kept');
  assert.equal(headOf(fixture.folder), mainNow);
  assert.ok(worktreePaths(fixture.repo).includes(fixture.folder), 'git still lists it');
});

test('an old-place lane that landed is detached with the moves-it-out text and then moved by the same land', () => {
  const repo = makeRepo();
  commit(repo, '.gitignore', `${POOL_IGNORE}\n`);
  const env = laneEnv();
  const folder = join(repo, OLD_PLACE, 'lane-1');
  git(repo, 'worktree', 'add', '-q', '-b', LANE, folder);
  const old = realpathSync(folder);
  commit(old, 'lane.txt');
  const result = landLane({ repo, env });
  const target = poolPath(repo, 1, env);
  const mainNow = headOf(repo);
  assert.deepEqual(lineAbout(result, old), [`lane folder ${old} detached at ${mainNow} (${OLD_PLACE_DETACHED})`, movedLine(old, target)], result.stdout);
  assert.equal(headOf(target), mainNow, 'the moved folder is detached at the landed main');
  assert.equal(existsSync(old), false);
});

test('a busy old-place lane is kept with the `kept, not moved` line and its files stay', () => {
  const fixture = landableLane();
  const old = oldPlaceLane(fixture.repo, 2);
  writeFileSync(join(old, 'wip.txt'), 'unsaved work');
  const result = landLane(fixture);
  assert.deepEqual(lineAbout(result, old), [`lane folder ${old} kept, not moved: busy: 1 uncommitted or untracked files`], result.stdout);
  assert.equal(existsSync(join(old, 'wip.txt')), true, 'the lane stays where it was, with its file');
  assert.equal(existsSync(join(fixture.home, 'lane-2')), false);
});

test('a locked old-place lane is kept with the `kept, not moved` line and stays locked', () => {
  const fixture = landableLane();
  const old = oldPlaceLane(fixture.repo, 2);
  git(fixture.repo, 'worktree', 'lock', '--reason', 'hand-made', old);
  const result = landLane(fixture);
  assert.deepEqual(lineAbout(result, old), [`lane folder ${old} kept, not moved: busy: locked (hand-made)`], result.stdout);
  assert.equal(existsSync(old), true);
  assert.match(git(fixture.repo, 'worktree', 'list', '--porcelain'), /locked hand-made/);
});

test('an old-place lane whose place in the lane home is taken by a foreign folder is kept, and the folder is left alone', () => {
  const fixture = landableLane();
  const old = oldPlaceLane(fixture.repo, 2);
  const target = join(fixture.home, 'lane-2');
  mkdirSync(target);
  writeFileSync(join(target, 'foreign.txt'), 'not a lane');
  const result = landLane(fixture);
  assert.deepEqual(lineAbout(result, old), [`lane folder ${old} kept, not moved: a folder is already at ${target}`], result.stdout);
  assert.equal(existsSync(old), true, 'the lane is still in the old place');
  assert.equal(existsSync(join(target, 'foreign.txt')), true, 'the foreign folder is untouched');
});

test('an idle new-place lane whose reflog holds a commit found nowhere else is kept with the `kept, not removed` line', () => {
  const fixture = landableLane();
  const [, idle] = idleNewPlaceLanes(fixture, ['lane/a', 'lane/b']); // lane-2 is the lowest free folder of a used repository: kept silently
  commit(idle, 'reflog-only.txt'); // not an empty commit: git-tidy counts those as landed
  git(idle, 'switch', '-q', '--detach', 'main');
  backdateUse(idle);
  const result = landLane(fixture);
  assert.deepEqual(lineAbout(result, idle), [`lane folder ${idle} kept, not removed: its HEAD reflog holds 1 commits found nowhere else`], result.stdout);
  assert.equal(existsSync(idle), true);
});

test('a move that git refuses is printed as `not moved` with git\'s reason, never as moved, and the land still exits 0', (t) => {
  const fixture = landableLane();
  const old = oldPlaceLane(fixture.repo, 2);
  const target = join(fixture.home, 'lane-2');
  chmodSync(fixture.home, 0o500); // git cannot create the lane in it
  t.after(() => chmodSync(fixture.home, 0o700));
  if (isWritable(fixture.home)) return t.skip('this account can write to a read-only folder (root or a platform without POSIX modes)');
  const result = landLane(fixture);
  const about = lineAbout(result, old);
  assert.equal(about.length, 1, result.stdout);
  assert.match(about[0], new RegExp(`^lane folder ${old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} not moved: .+`));
  assert.equal(about[0].includes('moved to'), false, about[0]);
  assert.equal(existsSync(old), true, 'the lane is still in the old place');
  assert.equal(existsSync(target), false);
});

test('a lane folder step that throws never fails the land: exit 0, the commits landed, exactly one stderr line', () => {
  const fixture = landableLane();
  const old = oldPlaceLane(fixture.repo, 2);
  const mainBefore = headOf(fixture.repo);
  // a non-empty folder where the moved mark goes: the mark cannot be written, so reclaim throws before it moves anything
  mkdirSync(join(adminDir(old), MOVED_MARK));
  writeFileSync(join(adminDir(old), MOVED_MARK, 'block'), '');
  const result = landLane(fixture);
  const mainNow = headOf(fixture.repo);
  assert.notEqual(mainNow, mainBefore, 'main moved');
  assert.equal(branchExists(fixture.repo, LANE), false, 'the lane branch is deleted');
  assert.match(result.stdout, new RegExp(`^landed ${LANE} on main at ${FULL_SHA} \\(1 commit\\(s\\)\\)$`, 'm'));
  const stderrLines = lines({ stdout: result.stderr });
  assert.equal(stderrLines.length, 1, result.stderr);
  assert.match(stderrLines[0], new RegExp(`^land: ${LANE} landed on main at ${mainNow}; the lane folder clean-up was skipped: .+`));
  assert.equal(existsSync(old), true, 'nothing was moved');
});

test('reclaimLanes marks what it leaves for later with the step it would take: move for an old-place lane, remove for a new-place one', () => {
  const fixture = landableLane();
  const [, idle] = idleNewPlaceLanes(fixture, ['lane/a', 'lane/b']); // lane-2 is the lowest free folder of a used repository: kept, not left for later
  const old = oldPlaceLane(fixture.repo, 4);
  const script = [
    `import { openRepo } from ${JSON.stringify(`${TIDY_LIB}repo.mjs`)};`,
    `import { reclaimLanes } from ${JSON.stringify(`${TIDY_LIB}lane-pool.mjs`)};`,
    `const items = reclaimLanes(openRepo(process.argv[1], 'main'), { budgetMs: 0 });`,
    `console.log(JSON.stringify(items.map(({ folder, action, step, later, why }) => ({ folder, action, step, later, why }))));`,
  ].join('\n');
  const ran = spawnSync(process.execPath, ['--input-type=module', '-e', script, fixture.repo], {
    encoding: 'utf8',
    env: { ...CLEAN_ENV, HOME: fixture.env.HOME, USERPROFILE: fixture.env.HOME },
  });
  assert.equal(ran.status, 0, ran.stderr);
  const items = JSON.parse(ran.stdout);
  const spent = 'left for later: the time budget of 0 s is spent';
  const itemOf = (folder) => items.find((item) => item.folder === folder);
  assert.deepEqual(itemOf(old), { folder: old, action: 'kept', step: 'move', later: true, why: spent });
  assert.deepEqual(itemOf(idle), { folder: idle, action: 'kept', step: 'remove', later: true, why: spent });
  assert.equal(items.filter((item) => item.later === true).length, 2, 'only the two it would have moved or removed');
  assert.equal(existsSync(old), true, 'nothing was moved');
  assert.equal(existsSync(idle), true, 'nothing was removed');
});
