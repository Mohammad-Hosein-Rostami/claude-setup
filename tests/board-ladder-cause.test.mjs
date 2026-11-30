// Tests of the blame that charges a landed fix to the ladder attempts that wrote the lines it changed (home/tools/board/lib/ladder-cause.mjs
// blameFixes, called by ladder-facts.mjs ladderFacts, charged by ladder-fixes.mjs attributeFixes; plan-lower-layers ll-cause): which run a fix
// on one run's lines, the other run's lines or both charges; a fix that only inserts lines; a fix with no line to blame (binary file, mode
// only, deleted file) and the 72 h file rule it falls back to; a fix whose branch never landed; lines older than every recorded land; test
// files beside real changes or alone; a land sha git does not know. Each case has a twin on the other side of its edge. Every test builds a
// real throw-away repository in the OS temp folder (git-tidy-helpers.mjs), writes the land ledger, trust log and remembered plans there with
// the board's own writers under a temp HOME, and reads the facts with the real ladderFacts in a child process with no user git config.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rememberPlans } from '../home/tools/board/lib/tick-jobs.mjs';
import { appendTrust } from '../home/tools/board/lib/trust-log.mjs';
import { appendLandEntry } from '../home/tools/land/ledger.mjs';
import { CLEAN_ENV, commit, git, makeRepo } from './git-tidy-helpers.mjs';
import { makeTempDir, removeTempDir } from './temp-dir-helpers.mjs';

const BOARD = fileURLToPath(new URL('../home/tools/board/board.mjs', import.meta.url));
const LIB = pathToFileURL(join(dirname(BOARD), 'lib')).href;
const REPO_MODULE = pathToFileURL(join(dirname(BOARD), '..', 'git-tidy', 'lib', 'repo.mjs')).href;
const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.now();
const hoursAgo = (hours) => new Date(NOW - hours * HOUR_MS).toISOString();
// The timeline, in hours before now: the runs start long before their lands; both lands are inside the 72 h file window of the fix.
const LAYER_START_H = 200;
const RUN_A_LAND_H = 60;
const RUN_B_LAND_H = 50;
const FIX_AT_H = 10;
const FIX_LAND_H = 9;
const OLDER_THAN_WINDOW_H = 100; // a land this old is more than 72 h before the fix
const RUN_A = 'run-a';
const RUN_B = 'run-b';
const FIX_JOB = 'fixes';
const FIX_PIECE = 'fix-one';
const SHARED = 'app.txt';
const TEST_FILE = 'tests/app.test.mjs';
const UNKNOWN_SHA = 'f'.repeat(40); // a full sha no repository holds
const A_LINES = ['a1', 'a2', 'a3', 'a4', 'a5']; // run A writes lines 1-5 of the shared file
const B_LINES = ['b6', 'b7', 'b8', 'b9', 'b10']; // run B appends lines 6-10
const BINARY_OLD = Buffer.from([0, 1, 2, 3, 4, 5]);
const BINARY_APPENDED = Buffer.from([0, 9, 9]);
const BINARY_FIXED = Buffer.from([0, 7, 7, 7]);

// ladderFacts as the board's `ladder` command calls it, printed as JSON: each attempt's verdict and fixes, and the unattributed count.
const FACTS_SCRIPT = `
import { openRepo } from ${JSON.stringify(REPO_MODULE)};
import { ladderFacts } from ${JSON.stringify(`${LIB}/ladder-facts.mjs`)};
const facts = ladderFacts(openRepo(process.argv[1], null), { now: Date.now(), env: process.env });
console.log(JSON.stringify({
  attempts: facts.attempts.map(({ run, verdict, fixes }) => ({ run, verdict, fixes })), unattributed: facts.unattributed,
}));
`;

const textOf = (lines) => `${lines.join('\n')}\n`;
const withLine = (lines, number, text) => lines.map((line, at) => (at === number - 1 ? text : line));

/** A repository, a temp HOME with the board's state, and the scratch folders to remove. */
function makeWorld() {
  const repo = makeRepo();
  const home = realpathSync(makeTempDir('ladder-cause-home-'));
  return {
    repo,
    env: { HOME: home, USERPROFILE: home },
    plans: join(home, 'plans'),
    root: git(repo, 'rev-list', '--max-parents=0', 'HEAD'),
    dispose() {
      removeTempDir(home);
      removeTempDir(dirname(repo));
    },
  };
}

/** Builds a world, runs `body` on it and removes its folders, also when the body throws. */
function inWorld(body) {
  const world = makeWorld();
  try {
    return body(world);
  } finally {
    world.dispose();
  }
}

/** Writes `content` to `name` in the repo and stages it. */
function put({ repo }, name, content) {
  mkdirSync(dirname(join(repo, name)), { recursive: true });
  writeFileSync(join(repo, name), content);
  git(repo, 'add', '--', name);
}

/** Runs `change` (which stages what it changes), commits on main and writes the ledger line of that land; returns { from, to }. */
function land(world, branch, landedHoursAgo, change, ledger = {}) {
  const { repo, env } = world;
  const from = git(repo, 'rev-parse', 'HEAD');
  change();
  git(repo, 'commit', '-q', '-m', `land ${branch}`);
  const to = git(repo, 'rev-parse', 'HEAD');
  const entry = { at: hoursAgo(landedHoursAgo), repo, branch, from, to, commits: 1, ...ledger };
  assert.equal(appendLandEntry(repo, entry, env), null);
  return { from, to };
}

/** Remembers a plan of job `job` with one feature and the pieces `{ id, files }`. */
function rememberPlan(world, job, pieces) {
  const { repo, env, plans, root } = world;
  mkdirSync(plans, { recursive: true });
  const path = join(plans, `${job}.json`);
  const plan = {
    job, repo, base: root, features: [{ id: 'f', risk: 'none' }],
    pieces: pieces.map(({ id, files }) => ({ id, feature: 'f', files })),
  };
  writeFileSync(path, JSON.stringify(plan));
  rememberPlans(repo, [path], env);
}

/** A layer-1 run whose one piece (id = the run) landed `change` at `landedHoursAgo` hours ago. */
function addRun(world, run, { files, change, landedHoursAgo }) {
  const started = { kind: 'layer', at: hoursAgo(LAYER_START_H), run, layer: 1, stage: 'start', why: 'test run' };
  assert.equal(appendTrust(world.repo, started, world.env), true);
  rememberPlan(world, run, [{ id: run, files }]);
  return land(world, `lane/${run}`, landedHoursAgo, change);
}

/** A counted fix (found by tess) of job FIX_JOB for the files `files`; it lands `change` when `change` is given, else it never lands. */
function addFix(world, { files, change = null, ledger = {} }) {
  const found = { kind: 'fix', at: hoursAgo(FIX_AT_H), job: FIX_JOB, feature: 'f', piece: FIX_PIECE, found: 'tess' };
  assert.equal(appendTrust(world.repo, found, world.env), true);
  rememberPlan(world, FIX_JOB, [{ id: FIX_PIECE, files }]);
  if (change !== null) land(world, `lane/${FIX_PIECE}`, FIX_LAND_H, change, ledger);
}

/** Run A writes lines 1-5 of the shared file and run B appends lines 6-10, both inside the fix's file window. */
function addRunsOnSharedFile(world) {
  addRun(world, RUN_A, {
    files: [SHARED], landedHoursAgo: RUN_A_LAND_H, change: () => put(world, SHARED, textOf(A_LINES)),
  });
  addRun(world, RUN_B, {
    files: [SHARED], landedHoursAgo: RUN_B_LAND_H, change: () => put(world, SHARED, textOf([...A_LINES, ...B_LINES])),
  });
}

/** The shared file's lines once a fix has changed them. */
const fixChange = (world, lines) => () => put(world, SHARED, textOf(lines));

/** The ladder facts of the world's repository, read by a child process; its exit must be 0. */
function ladderFacts({ repo, env }) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', FACTS_SCRIPT, repo], {
    encoding: 'utf8', env: { ...CLEAN_ENV, ...env },
  });
  assert.equal(result.status, 0, `ladderFacts failed: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

/** The runs a fix charged, sorted; a run is charged when its verdict is fail and its fixes count is 1, never one without the other. */
function chargedRuns(facts) {
  for (const { run, verdict, fixes } of facts.attempts) {
    assert.equal(verdict === 'fail', fixes.all > 0, `${run}: verdict ${verdict} with ${fixes.all} fixes`);
    assert.ok(fixes.all <= 1, `${run} is charged ${fixes.all} times by one fix`);
  }
  return facts.attempts.filter(({ fixes }) => fixes.all > 0).map(({ run }) => run).sort();
}

const BOTH_RUNS = [RUN_A, RUN_B];
const LINE_EDITS = [
  { name: 'only the lines run A wrote', lines: withLine(A_LINES.concat(B_LINES), 2, 'a2 fixed'), charged: [RUN_A] },
  { name: 'only the lines run B wrote', lines: withLine(A_LINES.concat(B_LINES), 8, 'b8 fixed'), charged: [RUN_B] },
  { name: 'the lines of both runs', lines: withLine(withLine(A_LINES.concat(B_LINES), 2, 'a2 fixed'), 8, 'b8 fixed'), charged: BOTH_RUNS },
];
for (const { name, lines, charged } of LINE_EDITS) {
  test(`a landed fix that changes ${name} charges ${charged.join(' and ')} and no other run`, () => inWorld((world) => {
    addRunsOnSharedFile(world);
    addFix(world, { files: [SHARED], change: fixChange(world, lines) });
    assert.deepEqual(chargedRuns(ladderFacts(world)), charged);
  }));
}

const INSERTIONS = [
  { name: 'after a line run A wrote', at: 3, charged: [RUN_A] },
  { name: 'after a line run B wrote', at: 8, charged: [RUN_B] },
  { name: 'at the top of the file, charged to the writer of line 1', at: 0, charged: [RUN_A] },
  { name: 'at the end of the file, charged to the writer of the last line', at: 10, charged: [RUN_B] },
];
for (const { name, at, charged } of INSERTIONS) {
  test(`a fix that only inserts a line ${name} charges ${charged.join(' and ')}`, () => inWorld((world) => {
    addRunsOnSharedFile(world);
    const all = A_LINES.concat(B_LINES);
    const inserted = [...all.slice(0, at), 'inserted', ...all.slice(at)];
    addFix(world, { files: [SHARED], change: fixChange(world, inserted) });
    assert.deepEqual(chargedRuns(ladderFacts(world)), charged);
  }));
}

const OLD_FILE = 'old.dat';
const OLD_LINES = ['o1', 'o2', 'o3'];

/**
 * A file that is in the repository before every land, then run A appends to it `landedHoursAgo` hours before now, and run B lands an
 * unrelated file. The file rule would charge A for any fix of the file, so a run charged or not shows which rule decided.
 */
function addRunsOnOldFile(world, { content, appended, landedHoursAgo = RUN_A_LAND_H, file = OLD_FILE }) {
  commit(world.repo, file, content);
  addRun(world, RUN_A, {
    files: [file], landedHoursAgo, change: () => put(world, file, Buffer.concat([Buffer.from(content), Buffer.from(appended)])),
  });
  addRun(world, RUN_B, {
    files: ['other.txt'], landedHoursAgo: RUN_B_LAND_H, change: () => put(world, 'other.txt', 'other\n'),
  });
}

const OLD_TEXT = textOf(OLD_LINES);
const APPENDED_TEXT = textOf(['a4']);

test('a fix that changes a text file by lines older than every land charges no run, though run A landed that file within 72 h', () => inWorld((world) => {
  addRunsOnOldFile(world, { content: OLD_TEXT, appended: APPENDED_TEXT });
  addFix(world, { files: [OLD_FILE], change: () => put(world, OLD_FILE, textOf(['o1 fixed', 'o2', 'o3', 'a4'])) });
  const facts = ladderFacts(world);
  assert.deepEqual(chargedRuns(facts), []);
  assert.equal(facts.unattributed, 0);
}));

test('a fix that changes a line run A appended to an old file charges run A', () => inWorld((world) => {
  addRunsOnOldFile(world, { content: OLD_TEXT, appended: APPENDED_TEXT });
  addFix(world, { files: [OLD_FILE], change: () => put(world, OLD_FILE, textOf(['o1', 'o2', 'o3', 'a4 fixed'])) });
  assert.deepEqual(chargedRuns(ladderFacts(world)), [RUN_A]);
}));

const FILE_RULE_CASES = [
  {
    name: 'changes a binary file', file: 'old.bin', content: BINARY_OLD, appended: BINARY_APPENDED,
    fix: (world) => () => put(world, 'old.bin', BINARY_FIXED),
  },
  {
    name: 'only changes the mode of a file', file: 'old.sh', content: OLD_TEXT, appended: APPENDED_TEXT,
    fix: ({ repo }) => () => git(repo, 'update-index', '--chmod=+x', '--', 'old.sh'),
  },
  {
    name: 'only deletes a file', file: 'old.txt', content: OLD_TEXT, appended: APPENDED_TEXT,
    fix: ({ repo }) => () => git(repo, 'rm', '-q', '--', 'old.txt'),
  },
];
for (const { name, file, content, appended, fix } of FILE_RULE_CASES) {
  test(`a fix that ${name} has no line to blame, so run A that landed the file within 72 h is charged and run B is not`, () => inWorld((world) => {
    addRunsOnOldFile(world, { content, appended, file });
    addFix(world, { files: [file], change: fix(world) });
    assert.deepEqual(chargedRuns(ladderFacts(world)), [RUN_A]);
  }));

  test(`a fix that ${name} charges no run when the one that landed the file did it more than 72 h before the fix`, () => inWorld((world) => {
    addRunsOnOldFile(world, { content, appended, file, landedHoursAgo: OLDER_THAN_WINDOW_H });
    addFix(world, { files: [file], change: fix(world) });
    assert.deepEqual(chargedRuns(ladderFacts(world)), []);
  }));
}

test('a fix whose branch never landed charges no run that landed other lines of its files (audit must-fix 3)', () => inWorld((world) => {
  addRunsOnOldFile(world, { content: OLD_TEXT, appended: APPENDED_TEXT });
  addFix(world, { files: [OLD_FILE] });
  assert.deepEqual(chargedRuns(ladderFacts(world)), []);
}));

test('the same fix, once landed on a line older than every land, charges no run either', () => inWorld((world) => {
  addRunsOnOldFile(world, { content: OLD_TEXT, appended: APPENDED_TEXT });
  addFix(world, { files: [OLD_FILE], change: () => put(world, OLD_FILE, textOf(['o1 fixed', 'o2', 'o3', 'a4'])) });
  assert.deepEqual(chargedRuns(ladderFacts(world)), []);
}));

test('a fix of a source file charges the writer of its lines and drops its changed test lines, written by run B', () => inWorld((world) => {
  const SOURCE = 'src.txt';
  const sourceLines = ['s1', 's2', 's3'];
  const testLines = ['t1', 't2', 't3'];
  addRun(world, RUN_A, { files: [SOURCE], landedHoursAgo: RUN_A_LAND_H, change: () => put(world, SOURCE, textOf(sourceLines)) });
  addRun(world, RUN_B, { files: [TEST_FILE], landedHoursAgo: RUN_B_LAND_H, change: () => put(world, TEST_FILE, textOf(testLines)) });
  addFix(world, {
    files: [SOURCE, TEST_FILE],
    change: () => {
      put(world, SOURCE, textOf(withLine(sourceLines, 2, 's2 fixed')));
      put(world, TEST_FILE, textOf(withLine(testLines, 2, 't2 fixed')));
    },
  });
  assert.deepEqual(chargedRuns(ladderFacts(world)), [RUN_A]);
}));

test('a fix that changes only a test file charges the writer of the test lines it changed', () => inWorld((world) => {
  const writtenByA = ['t1', 't2', 't3'];
  addRun(world, RUN_A, { files: [TEST_FILE], landedHoursAgo: RUN_A_LAND_H, change: () => put(world, TEST_FILE, textOf(writtenByA)) });
  addRun(world, RUN_B, {
    files: [TEST_FILE], landedHoursAgo: RUN_B_LAND_H, change: () => put(world, TEST_FILE, textOf([...writtenByA, 't4'])),
  });
  addFix(world, { files: [TEST_FILE], change: () => put(world, TEST_FILE, textOf(['t1', 't2 fixed', 't3', 't4'])) });
  assert.deepEqual(chargedRuns(ladderFacts(world)), [RUN_A]);
}));

const UNKNOWN_LAND_ENDS = [{ name: 'base', ledger: { from: UNKNOWN_SHA } }, { name: 'landed commit', ledger: { to: UNKNOWN_SHA } }];
for (const { name, ledger } of UNKNOWN_LAND_ENDS) {
  test(`a fix land whose ${name} sha is no commit of the repository falls back to the 72 h file rule and does not throw`, () => inWorld((world) => {
    addRunsOnOldFile(world, { content: OLD_TEXT, appended: APPENDED_TEXT });
    addFix(world, {
      files: [OLD_FILE], change: () => put(world, OLD_FILE, textOf(['o1 fixed', 'o2', 'o3', 'a4'])), ledger,
    });
    assert.deepEqual(chargedRuns(ladderFacts(world)), [RUN_A]);
  }));
}

test('`board ladder --run` prints the fail for the run whose lines the fix changed and none for the other', () => inWorld((world) => {
  addRunsOnSharedFile(world);
  addFix(world, { files: [SHARED], change: fixChange(world, withLine(A_LINES.concat(B_LINES), 2, 'a2 fixed')) });
  const view = (run) => {
    const result = spawnSync(process.execPath, [BOARD, 'ladder', '--repo', world.repo, '--run', run], {
      encoding: 'utf8', env: { ...CLEAN_ENV, ...world.env },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  assert.match(view(RUN_A), /-> fail;.*fixes after land 1 /);
  assert.match(view(RUN_B), /-> (?!fail)\w+.*fixes after land 0 /);
}));
