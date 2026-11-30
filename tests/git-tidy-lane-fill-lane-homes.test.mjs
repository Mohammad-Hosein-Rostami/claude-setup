// Tests of what the clone fill leaves out for the lane home (lib/lane-fill.mjs walkMain, lane-home.mjs): every `.cs-lanes` folder by name,
// and the lane home root when main is the home folder or lies above it; and the one-line report of a bad HOME by `git-tidy check`
// (check.mjs laneHomeProblem) and the board tick (board/lib/tick-lanes.mjs).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLEAN_ENV, commit, git, lines, tidy } from './git-tidy-helpers.mjs';
import { claim, laneEnv, poolPath, writeFile } from './git-tidy-lane-pool-helpers.mjs';
import { NEEDS_CLONE, jsRepo } from './git-tidy-lane-fill-helpers.mjs';

const BOARD = fileURLToPath(new URL('../home/tools/board/board.mjs', import.meta.url));
const LANES_FOLDER = '.cs-lanes';
const LOCAL_FILE = '.env'; // ignored by jsRepo, so a clone fill carries it into the lane
const LOCAL_TEXT = 'SECRET=local';
const NOT_ABSOLUTE = 'no home folder to keep lane folders in: HOME (USERPROFILE on Windows) is not an absolute path';
const BAD_HOMES = [['a relative HOME', 'relative/home'], ['an empty HOME', '']];

/** A jsRepo that also ignores `patterns` (a project ignores what it keeps local), committed. */
function repoIgnoring(...patterns) {
  const repo = jsRepo();
  const ignore = join(repo, '.gitignore');
  commit(repo, '.gitignore', `${readFileSync(ignore, 'utf8')}${patterns.join('\n')}\n`, 'ignore more');
  return repo;
}

/** Claims lane 1 of `repo` with `env` (exit 0 expected) and returns its folder. */
function claimed(repo, env) {
  const result = claim(repo, 'feat/x', git(repo, 'rev-parse', 'HEAD'), env);
  assert.equal(result.status, 0, result.stderr);
  return poolPath(repo, 1, env);
}

const envWithHome = (home) => ({ ...laneEnv(), HOME: home, USERPROFILE: home });

test('a claimed lane does not hold a nested `.cs-lanes` folder of main, but holds the ignored files beside it', NEEDS_CLONE, () => {
  const repo = repoIgnoring(`${LANES_FOLDER}/`);
  writeFile(join(repo, 'sub', LANES_FOLDER, 'other-1a2b3c4d', 'lane-1', 'file.txt'), 'a lane of another repository');
  writeFile(join(repo, 'sub', LOCAL_FILE), LOCAL_TEXT);
  const folder = claimed(repo, laneEnv());
  assert.equal(existsSync(join(folder, 'sub', LANES_FOLDER)), false);
  assert.equal(readFileSync(join(folder, 'sub', LOCAL_FILE), 'utf8'), LOCAL_TEXT);
});

test('a claimed lane does not hold the top-level `.cs-lanes` folder of main, but holds the ignored files beside it', NEEDS_CLONE, () => {
  const repo = repoIgnoring(`${LANES_FOLDER}/`);
  writeFile(join(repo, LANES_FOLDER, 'other-1a2b3c4d', 'lane-1', 'file.txt'), 'a lane of another repository');
  writeFile(join(repo, LOCAL_FILE), LOCAL_TEXT);
  const folder = claimed(repo, laneEnv());
  assert.equal(existsSync(join(folder, LANES_FOLDER)), false);
  assert.equal(readFileSync(join(folder, LOCAL_FILE), 'utf8'), LOCAL_TEXT);
});

test('a claimed lane of a main that is the home folder does not hold the lane home root, but holds the other ignored files', NEEDS_CLONE, () => {
  const repo = repoIgnoring(`${LANES_FOLDER}/`);
  writeFile(join(repo, LOCAL_FILE), LOCAL_TEXT);
  writeFile(join(repo, LANES_FOLDER, 'other-1a2b3c4d', 'lane-1', 'file.txt'), 'a lane of another repository');
  const env = envWithHome(repo);
  const folder = claimed(repo, env);
  assert.equal(folder.startsWith(join(repo, LANES_FOLDER)), true, `the lane home is inside main: ${folder}`);
  assert.equal(existsSync(join(folder, LANES_FOLDER)), false);
  assert.equal(readFileSync(join(folder, LOCAL_FILE), 'utf8'), LOCAL_TEXT);
});

test('a claimed lane of a main above the home folder does not hold the lane home root, but holds the other ignored files', NEEDS_CLONE, () => {
  const repo = repoIgnoring(`${LANES_FOLDER}/`);
  const home = join(repo, 'sub', 'home');
  writeFile(join(home, LOCAL_FILE), LOCAL_TEXT);
  writeFile(join(home, LANES_FOLDER, 'other-1a2b3c4d', 'lane-1', 'file.txt'), 'a lane of another repository');
  const env = envWithHome(home);
  const folder = claimed(repo, env);
  assert.equal(folder.startsWith(join(home, LANES_FOLDER)), true, `the lane home is inside main: ${folder}`);
  assert.equal(existsSync(join(folder, 'sub', 'home', LANES_FOLDER)), false);
  assert.equal(readFileSync(join(folder, 'sub', 'home', LOCAL_FILE), 'utf8'), LOCAL_TEXT);
});

test('a claimed lane holds sibling folders named like the lane home, `cs-lanes` and `.cs-lanes-x`: only the exact name is skipped', NEEDS_CLONE, () => {
  const repo = repoIgnoring('cs-lanes/', `${LANES_FOLDER}-x/`);
  writeFile(join(repo, 'cs-lanes', 'file.txt'), 'plain folder');
  writeFile(join(repo, `${LANES_FOLDER}-x`, 'file.txt'), 'plain folder');
  writeFile(join(repo, 'sub', 'cs-lanes', 'file.txt'), 'nested plain folder');
  const folder = claimed(repo, laneEnv());
  assert.equal(readFileSync(join(folder, 'cs-lanes', 'file.txt'), 'utf8'), 'plain folder');
  assert.equal(readFileSync(join(folder, `${LANES_FOLDER}-x`, 'file.txt'), 'utf8'), 'plain folder');
  assert.equal(readFileSync(join(folder, 'sub', 'cs-lanes', 'file.txt'), 'utf8'), 'nested plain folder');
});

for (const [name, home] of BAD_HOMES) {
  test(`git-tidy check with ${name} reports the lane home in one line and goes on`, () => {
    const repo = jsRepo();
    const result = tidy(['check', repo], { env: { HOME: home, USERPROFILE: home } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(lines(result).filter((line) => line.startsWith('lane folders:')), [`lane folders: unknown (lane home: ${NOT_ABSOLUTE})`]);
    assert.match(lines(result).at(-1), /^git-tidy: 0 findings, 0 hints/, 'the check went on to its summary');
  });

  test(`board tick with ${name} reports the lane home in one line on stderr and goes on`, () => {
    const repo = jsRepo();
    const result = spawnSync(process.execPath, [BOARD, 'tick', '--repo', repo], { encoding: 'utf8', env: { ...CLEAN_ENV, HOME: home, USERPROFILE: home } });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(lines({ stdout: result.stderr }), [`board: lane folders: unknown (lane home: ${NOT_ABSOLUTE})`]);
    assert.match(result.stdout, /^base main \w+ clean/m, 'the tick went on to its base line');
  });
}
