// Tests of the `do` lines that open a fix with lex-brainstorm's rounds (bs-f2; home/tools/board/lib/tick-do.mjs testSteps,
// tick-sync.mjs syncSteps) and of the README lines that mirror them (home/tools/board/README.md). The test-branch lines come from
// `board.mjs tick` run as a child process on a throw-away repository (a temp HOME, so nothing reaches the real ~/.claude); the
// sync-failed line is syncSteps on a failed sync record, since the tick builds a sync step only in the setup's own repository.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { syncSteps } from '../home/tools/board/lib/tick-sync.mjs';
import { cleanEnv } from './clean-env.mjs';
import { CLEAN_ENV, commit, git, lines, makeRepo } from './git-tidy-helpers.mjs';
import { claim, laneEnv } from './git-tidy-lane-pool-helpers.mjs';
import { makeTempDir } from './temp-dir-helpers.mjs';

const BOARD = fileURLToPath(new URL('../home/tools/board/board.mjs', import.meta.url));
const README = fileURLToPath(new URL('../home/tools/board/README.md', import.meta.url));
const EXIT_SHOWN = 0;
const TEST_LINE_TEXT = "with the repository's whole test command for <suite> if tess passed it (a failing repro gets lex-brainstorm's rounds, then a Fix: piece on its branch)";
const SYNC_TAIL = "tell the owner once, then lex-brainstorm's rounds and a Fix piece; retry";
const INVISIBLE_BRANCH = 'test/g\u200B\u202Eap'; // a zero-width space and a right-to-left override: git accepts both in a branch name
const CLEANED_BRANCH = 'test/g  ap'; // each one printed as a blank

const makeHome = () => realpathSync(makeTempDir('board-fix-lines-home-'));
const doLines = (result) => lines(result).filter((line) => line.startsWith('do '));

/** A throw-away repository and its HOME; `env` is what the tick child and the in-process writers get. */
function makeWorld() {
  const repo = makeRepo();
  const home = makeHome();
  return { repo, home, env: { HOME: home, USERPROFILE: home } };
}

/** Runs `board.mjs tick` as a child with the world's HOME and a clean environment. */
function tick(world, args) {
  const result = spawnSync(process.execPath, [BOARD, 'tick', '--repo', world.repo, ...args], { encoding: 'utf8', env: cleanEnv({ ...CLEAN_ENV, ...world.env }) });
  assert.equal(result.status, EXIT_SHOWN, result.stdout + result.stderr);
  return result;
}

/** The `sync failed` line's step for a record that has failed 3 times since 09:05 local time. */
const FAILED_AT_HOUR = 9;
const FAILED_AT_MINUTE = 5;
const SYNC_FAILURES = 3;
const SYNC_PROBLEM = 'verify failed: tests red';
const SYNC_SCRIPT = '/work/setup/scripts/sync-machines.mjs';
const SYNC_REPO = '/work/setup';

function failedSyncStep() {
  const failedSince = new Date(2026, 0, 15, FAILED_AT_HOUR, FAILED_AT_MINUTE).toISOString(); // local time, so HH:MM reads 09:05 in any zone
  const sync = {
    script: SYNC_SCRIPT, isSyncable: true, isRunning: false, lockProblem: null,
    record: { at: failedSince, repo: SYNC_REPO, sha: '', ok: false, problem: SYNC_PROBLEM, failures: SYNC_FAILURES, failedSince, machines: [] },
  };
  const steps = syncSteps({ repo: SYNC_REPO, main: { sha: 'f'.repeat(40) }, sync });
  assert.equal(steps.length, 1, JSON.stringify(steps));
  return steps[0];
}

test('a failing sync prints the lex-brainstorm text with its count, time and first problem, and the unchanged sync command', () => {
  const step = failedSyncStep();
  assert.equal(step.kind, 'sync-failed');
  assert.equal(step.text, `sync failed ${SYNC_FAILURES} times since 09:05 (${SYNC_PROBLEM}): ${SYNC_TAIL}`);
  assert.equal(step.command, `node ${SYNC_SCRIPT} --repo ${SYNC_REPO}`);
});

/** A repository with `test/gap` holding one commit, checked out nowhere. */
function worldWithTestBranch(branch) {
  const world = makeWorld();
  git(world.repo, 'checkout', '-q', '-b', branch);
  commit(world.repo, `${branch.replaceAll(/\W/gu, '-')}.txt`);
  git(world.repo, 'checkout', '-q', 'main');
  return world;
}

const landCommand = (world, branch) => `node ~/.claude/tools/land/land.mjs ${branch} --repo ${world.repo} --test '<suite>'`;

test('a test branch left with commits prints the lex-brainstorm land text and the land command with the whole suite', () => {
  const world = worldWithTestBranch('test/gap');
  assert.deepEqual(doLines(tick(world, [])), [`do 1: land test/gap ${TEST_LINE_TEXT}: ${landCommand(world, 'test/gap')}`]);
});

test('a ready pool lane on a test branch prints the same lex-brainstorm land text and land command', () => {
  const repo = makeRepo();
  commit(repo, '.gitignore', '.claude/\n');
  const env = laneEnv();
  const claimed = claim(repo, 'test/lane', git(repo, 'rev-parse', 'HEAD'), env);
  assert.equal(claimed.status, 0, claimed.stderr);
  commit(lines(claimed)[0].replace(/^lane: /, ''), 'lane.txt');
  const world = { repo, env: { HOME: env.HOME, USERPROFILE: env.HOME } };
  assert.deepEqual(doLines(tick(world, [])), [`do 1: land test/lane ${TEST_LINE_TEXT}: ${landCommand(world, 'test/lane')}`]);
});

/** The README line that starts `do <n>: <opening>`, without that `do <n>: ` start. */
function readmeLineOf(opening) {
  const found = readFileSync(README, 'utf8').split('\n').filter((line) => line.startsWith(`do <n>: ${opening}`));
  assert.equal(found.length, 1, `exactly one README line starts "do <n>: ${opening}": ${found.length}`);
  return found[0].slice('do <n>: '.length).trimEnd(); // trailing blanks are no change of the line
}

/** The text of a printed `do N: <text>: node ...` line. */
const printedTextOf = (line) => line.slice(line.indexOf(': ') + 2, line.lastIndexOf(': node '));

/**
 * A printed `do N: ...` line, command included, with each value put back to the README's placeholder. A value the line does not
 * hold fails, so a wrong value never passes; each pair is replaced once, in order, so a later pair never matches inside an earlier one.
 */
function templateOf(line, pairs) {
  return pairs.reduce((text, [value, placeholder]) => {
    assert.ok(text.includes(value), `${JSON.stringify(value)} in ${text}`);
    return text.replace(value, () => placeholder);
  }, line.slice(line.indexOf(': ') + 2));
}

test('the README test-branch line, command included, is what the tick prints for a test branch left to land', () => {
  const world = worldWithTestBranch('test/gap');
  const printed = templateOf(doLines(tick(world, []))[0], [
    ['land test/gap with', 'land <test branch> with'],
    ['land.mjs test/gap', 'land.mjs <test branch>'],
    [`--repo ${world.repo}`, '--repo <repo>'],
  ]);
  assert.equal(printed, readmeLineOf('land <test branch> with the repository'));
});

test('the README sync-failed line, command included, is what the tick prints for a failing sync', () => {
  const step = failedSyncStep();
  const printed = templateOf(`do 1: ${step.text}: ${step.command}`, [
    [`sync failed ${SYNC_FAILURES} times since 09:05 (${SYNC_PROBLEM})`, 'sync failed <n> times since <HH:MM> (<first problem>)'],
    [`node ${SYNC_REPO}/scripts`, 'node <repo>/scripts'],
    [`--repo ${SYNC_REPO}`, '--repo <repo>'],
  ]);
  assert.equal(printed, readmeLineOf('sync failed <n> times since <HH:MM> (<first problem>)'));
});

test('a test branch name with invisible characters is cleaned in the printed land text', () => {
  const world = worldWithTestBranch(INVISIBLE_BRANCH);
  const [line] = doLines(tick(world, []));
  assert.equal(printedTextOf(line), `land ${CLEANED_BRANCH} ${TEST_LINE_TEXT}`);
});
