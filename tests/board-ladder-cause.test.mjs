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
import { pieceKey } from '../home/tools/board/lib/ladder-fixes.mjs';
import { appendLandEntry } from '../home/tools/land/ledger.mjs';
import { CLEAN_ENV, commit, git, makeRepo } from './git-tidy-helpers.mjs';
import { makeTempDir, removeTempDir } from './temp-dir-helpers.mjs';

const BOARD = fileURLToPath(new URL('../home/tools/board/board.mjs', import.meta.url));
const LIB = pathToFileURL(join(dirname(BOARD), 'lib')).href;
const REPO_MODULE = pathToFileURL(join(dirname(BOARD), '..', 'git-tidy', 'lib', 'repo.mjs')).href;
const CLEAN_ENV_MODULE = new URL('./clean-env.mjs', import.meta.url).href;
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
// Its env is cleanEnv() so the child never reads a CLAUDE_* switch, whatever the spawn gave it.
const FACTS_SCRIPT = `
import { cleanEnv } from ${JSON.stringify(CLEAN_ENV_MODULE)};
import { openRepo } from ${JSON.stringify(REPO_MODULE)};
import { ladderFacts } from ${JSON.stringify(`${LIB}/ladder-facts.mjs`)};
const facts = ladderFacts(openRepo(process.argv[1], null), { now: Date.now(), env: cleanEnv() });
console.log(JSON.stringify({
  attempts: facts.attempts.map(({ run, verdict, owner, fixes }) => ({ run, verdict, owner, fixes })), unattributed: facts.unattributed,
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
  git(repo, '--literal-pathspecs', 'add', '--', name); // a name with `*` or a leading `:` is one file
}

/** Runs `change` (which stages what it changes), commits on main and writes the ledger line of that land; returns { from, to }. */
function land(world, branch, landedHoursAgo, change, ledger = {}) {
  const from = git(world.repo, 'rev-parse', 'HEAD');
  change();
  git(world.repo, 'commit', '-q', '-m', `land ${branch}`);
  return recordLand(world, branch, landedHoursAgo, { from, to: git(world.repo, 'rev-parse', 'HEAD'), ...ledger });
}

/** Writes the ledger line of a land of `branch` from `from` to `to`; returns { from, to } as the repository holds them. */
function recordLand(world, branch, landedHoursAgo, { from, to, ...ledger }) {
  const entry = { at: hoursAgo(landedHoursAgo), repo: world.repo, branch, from, to, commits: 1, ...ledger };
  assert.equal(appendLandEntry(world.repo, entry, world.env), null);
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
  startRun(world, run, files);
  return land(world, `lane/${run}`, landedHoursAgo, change);
}

/** Records the layer-1 start of `run` and its plan (one piece, the run's id, declaring `files`), with no land yet. */
function startRun(world, run, files) {
  const started = { kind: 'layer', at: hoursAgo(LAYER_START_H), run, layer: 1, stage: 'start', why: 'test run' };
  assert.equal(appendTrust(world.repo, started, world.env), true);
  rememberPlan(world, run, [{ id: run, files }]);
}

/**
 * A counted fix of job `job` (default FIX_JOB), found by `found` (default tess), started `startedHoursAgo` hours ago, for the files
 * `files`; it lands `change` at `landedHoursAgo` when `change` is given, else it never lands. Returns the land or null.
 */
function addFix(world, {
  files, change = null, ledger = {}, job = FIX_JOB, piece = FIX_PIECE, found = 'tess', startedHoursAgo = FIX_AT_H, landedHoursAgo = FIX_LAND_H,
}) {
  const event = { kind: 'fix', at: hoursAgo(startedHoursAgo), job, feature: 'f', piece, found };
  assert.equal(appendTrust(world.repo, event, world.env), true);
  rememberPlan(world, job, [{ id: piece, files }]);
  return change === null ? null : land(world, `lane/${piece}`, landedHoursAgo, change, ledger);
}

/** Run A writes lines 1-5 of the shared file and run B appends lines 6-10, both inside the fix's file window. */
function addRunsOnSharedFile(world, file = SHARED) {
  addRun(world, RUN_A, {
    files: [file], landedHoursAgo: RUN_A_LAND_H, change: () => put(world, file, textOf(A_LINES)),
  });
  addRun(world, RUN_B, {
    files: [file], landedHoursAgo: RUN_B_LAND_H, change: () => put(world, file, textOf([...A_LINES, ...B_LINES])),
  });
}

/** The shared file's lines once a fix has changed them. */
const fixChange = (world, lines, file = SHARED) => () => put(world, file, textOf(lines));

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
/** The shared file's ten lines with lines `first` to `last` (1-based) changed. */
const withLines = (first, last) => A_LINES.concat(B_LINES).map((line, at) => (at + 1 >= first && at + 1 <= last ? `${line} fixed` : line));
const LINE_EDITS = [
  { name: 'only the lines run A wrote', lines: withLine(A_LINES.concat(B_LINES), 2, 'a2 fixed'), charged: [RUN_A] },
  { name: 'only the lines run B wrote', lines: withLine(A_LINES.concat(B_LINES), 8, 'b8 fixed'), charged: [RUN_B] },
  { name: 'the lines of both runs', lines: withLine(withLine(A_LINES.concat(B_LINES), 2, 'a2 fixed'), 8, 'b8 fixed'), charged: BOTH_RUNS },
  { name: 'the last two lines run A wrote, at the edge of run B', lines: withLines(4, 5), charged: [RUN_A] },
  { name: 'the last three lines run A wrote, at the edge of run B', lines: withLines(3, 5), charged: [RUN_A] },
  { name: 'the first two lines run B wrote, at the edge of run A', lines: withLines(6, 7), charged: [RUN_B] },
  { name: 'the two lines on both sides of the edge', lines: withLines(5, 6), charged: BOTH_RUNS },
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
  { name: 'right after the last line run A wrote, where run B starts', at: 5, charged: [RUN_A] },
  { name: 'right after the first line run B wrote, where run A ends one line before', at: 6, charged: [RUN_B] },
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

const ALL_LINES = A_LINES.concat(B_LINES);
const MULTI_LAND = {
  oldFixLandH: 20, // before the fix started: a land of the fix's own branch that holds other, earlier lines
  otherBranchLandH: 9.5, // between the fix start and its land, but of another branch
  laterFixLandH: 8, // after the fix's land, same branch
};

test('a fix charges the lines of its first land at or after its start, not an older land, another branch or a later one', () => inWorld((world) => {
  addRunsOnSharedFile(world);
  const fixBranch = `lane/${FIX_PIECE}`;
  let lines = ALL_LINES;
  const edit = (number) => () => {
    lines = withLine(lines, number, `edited ${number}`);
    put(world, SHARED, textOf(lines));
  };
  land(world, fixBranch, MULTI_LAND.oldFixLandH, edit(7)); // run B's line
  land(world, 'lane/other', MULTI_LAND.otherBranchLandH, edit(9)); // run B's line
  addFix(world, { files: [SHARED], change: edit(2) }); // run A's line, the fix's own land
  land(world, fixBranch, MULTI_LAND.laterFixLandH, edit(10)); // run B's line
  assert.deepEqual(chargedRuns(ladderFacts(world)), [RUN_A]);
}));

test('a fix whose land has the very time the fix started takes that land (not the next one)', () => inWorld((world) => {
  addRunsOnSharedFile(world);
  addFix(world, { files: [SHARED], landedHoursAgo: FIX_AT_H, change: fixChange(world, withLine(ALL_LINES, 2, 'a2 fixed')) });
  assert.deepEqual(chargedRuns(ladderFacts(world)), [RUN_A]);
}));

test('two fixes of different jobs each charge the run whose lines their own land changed', () => inWorld((world) => {
  addRunsOnSharedFile(world);
  const firstFixLines = withLine(ALL_LINES, 2, 'a2 fixed');
  addFix(world, {
    files: [SHARED], job: 'fixes-1', piece: 'fix-1', startedHoursAgo: 12, landedHoursAgo: 11.5, change: fixChange(world, firstFixLines),
  });
  addFix(world, {
    files: [SHARED], job: 'fixes-2', piece: 'fix-2', startedHoursAgo: 8, landedHoursAgo: 7.5,
    change: fixChange(world, withLine(firstFixLines, 8, 'b8 fixed')),
  });
  const facts = ladderFacts(world);
  assert.deepEqual(chargedRuns(facts), BOTH_RUNS);
  assert.deepEqual(facts.attempts.map(({ fixes }) => fixes.all), [1, 1]);
}));

// The cap is written here as a number, not read from the code: a changed cap must fail this test.
const BLAME_CAP = 20;
const CAPPED_FIX_COUNT = BLAME_CAP + 1;
const CAPPED_A_LINES = Array.from({ length: CAPPED_FIX_COUNT }, (_, at) => `a${at + 1}`); // run A's lines come first
const CAPPED_B_LINES = Array.from({ length: CAPPED_FIX_COUNT }, (_, at) => `b${at + 1}`); // run B appends these
const FIRST_CAPPED_FIX_H = 45; // the oldest fix starts here, each later one an hour after the one before
const CAPPED_B_LAND_H = 35.5; // run B's land is dated after the first ten fixes started, so only the newer fixes' file window holds it

test('only the newest 20 landed fixes are blamed by lines; the oldest keeps the 72 h file rule', () => inWorld((world) => {
  const base = [...CAPPED_A_LINES, ...CAPPED_B_LINES];
  addRun(world, RUN_A, { files: [SHARED], landedHoursAgo: RUN_A_LAND_H, change: () => put(world, SHARED, textOf(CAPPED_A_LINES)) });
  addRun(world, RUN_B, { files: [SHARED], landedHoursAgo: CAPPED_B_LAND_H, change: () => put(world, SHARED, textOf(base)) });
  let lines = base;
  for (let index = 0; index < CAPPED_FIX_COUNT; index += 1) {
    const startedHoursAgo = FIRST_CAPPED_FIX_H - index;
    lines = withLine(lines, CAPPED_FIX_COUNT + index + 1, `b${index + 1} fixed`); // each fix changes a line of run B the others leave alone
    addFix(world, {
      files: [SHARED], job: `fixes-${index}`, piece: `fix-${index}`, startedHoursAgo, landedHoursAgo: startedHoursAgo - 0.5,
      change: fixChange(world, lines),
    });
  }
  // Blamed, a fix charges run B. The oldest fix has no blame, and run B landed after it started: the file rule charges run A.
  const [a, b] = ladderFacts(world).attempts;
  assert.deepEqual([a.run, a.fixes.all, b.run, b.fixes.all], [RUN_A, 1, RUN_B, BLAME_CAP]);
}));

const SIDE_FILE = 'side.txt';

/** Run A's lines are one commit on a side branch, merged into main with a merge commit; the ledger land is base -> merge commit. */
function addRunLandedBySideBranch(world) {
  const { repo } = world;
  startRun(world, RUN_A, [SIDE_FILE]);
  const from = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'side');
  put(world, SIDE_FILE, textOf(A_LINES));
  git(repo, 'commit', '-q', '-m', 'run A on a side branch');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '--no-ff', '-q', '-m', 'merge the side branch', 'side');
  recordLand(world, `lane/${RUN_A}`, RUN_A_LAND_H, { from, to: git(repo, 'rev-parse', 'HEAD') });
  addRun(world, RUN_B, {
    files: [SIDE_FILE], landedHoursAgo: RUN_B_LAND_H, change: () => put(world, SIDE_FILE, textOf([...A_LINES, ...B_LINES])),
  });
}

test('a fix on a line that came in by a side branch charges no run (blame names a commit off the first-parent line)', () => inWorld((world) => {
  addRunLandedBySideBranch(world);
  addFix(world, { files: [SIDE_FILE], change: fixChange(world, withLine(ALL_LINES, 2, 'a2 fixed'), SIDE_FILE) });
  assert.deepEqual(chargedRuns(ladderFacts(world)), []);
}));

test('a fix on a line run B committed on the first-parent line, in a repository with a merged side branch, charges run B', () => inWorld((world) => {
  addRunLandedBySideBranch(world);
  addFix(world, { files: [SIDE_FILE], change: fixChange(world, withLine(ALL_LINES, 8, 'b8 fixed'), SIDE_FILE) });
  assert.deepEqual(chargedRuns(ladderFacts(world)), [RUN_B]);
}));

// Windows cannot hold a file name with `*` or a leading `:`.
const POSIX_ONLY = { skip: process.platform === 'win32' && 'Windows has no file name with * or a leading colon' };

test('a fix of a file named with a leading colon charges the writer of its line, the name read literally', POSIX_ONLY, () => inWorld((world) => {
  const COLON_FILE = ':c.txt';
  addRunsOnSharedFile(world, COLON_FILE);
  addFix(world, { files: [COLON_FILE], change: fixChange(world, withLine(ALL_LINES, 2, 'a2 fixed'), COLON_FILE) });
  assert.deepEqual(chargedRuns(ladderFacts(world)), [RUN_A]);
}));

test('a fix of a file named with * charges the writers of its line and of the line of the file the name would match', POSIX_ONLY, () => inWorld((world) => {
  const STAR_FILE = 'a*b.txt'; // run A writes it, 5 lines
  const LOOKALIKE = 'axb.txt'; // the name as a pattern matches this file; run B writes it, 10 lines
  addRun(world, RUN_A, { files: [STAR_FILE], landedHoursAgo: RUN_A_LAND_H, change: () => put(world, STAR_FILE, textOf(A_LINES)) });
  addRun(world, RUN_B, { files: [LOOKALIKE], landedHoursAgo: RUN_B_LAND_H, change: () => put(world, LOOKALIKE, textOf(ALL_LINES)) });
  addFix(world, {
    files: [STAR_FILE, LOOKALIKE],
    change: () => {
      put(world, STAR_FILE, textOf(withLine(A_LINES, 5, 'a5 fixed')));
      put(world, LOOKALIKE, textOf(withLine(ALL_LINES, 9, 'b9 fixed')));
    },
  });
  assert.deepEqual(chargedRuns(ladderFacts(world)), BOTH_RUNS);
}));

test('a repository whose config fuses nearby hunks still charges only the writers of the lines the fix changed', () => inWorld((world) => {
  const lines = ['x1', 'x2', 'x3'];
  git(world.repo, 'config', 'diff.context', '5');
  git(world.repo, 'config', 'diff.interHunkContext', '4');
  addRun(world, RUN_A, { files: [SHARED], landedHoursAgo: RUN_A_LAND_H, change: () => put(world, SHARED, textOf(lines)) });
  addRun(world, RUN_B, { files: [SHARED], landedHoursAgo: RUN_B_LAND_H, change: () => put(world, SHARED, textOf(withLine(lines, 2, 'x2 by B'))) });
  // lines 1 and 3 are two hunks with run B's line 2 between them
  addFix(world, { files: [SHARED], change: fixChange(world, ['x1 fixed', 'x2 by B', 'x3 fixed']) });
  assert.deepEqual(chargedRuns(ladderFacts(world)), [RUN_A]);
}));

const FINDERS = [
  { found: 'tess', ownerFixes: 0 },
  { found: 'owner', ownerFixes: 1 },
  { found: 'spot', ownerFixes: 1 },
];
for (const { found, ownerFixes } of FINDERS) {
  test(`a fix found by ${found} counts ${ownerFixes} owner-found fix for the run it charges and none for the other`, () => inWorld((world) => {
    addRunsOnSharedFile(world);
    addFix(world, { files: [SHARED], found, change: fixChange(world, withLine(ALL_LINES, 2, 'a2 fixed')) });
    const [a, b] = ladderFacts(world).attempts;
    assert.deepEqual(
      [a.run, a.fixes, a.owner, b.run, b.fixes, b.owner],
      [RUN_A, { all: 1, owner: ownerFixes }, ownerFixes > 0, RUN_B, { all: 0, owner: 0 }, false],
    );
  }));
}

test('a fix found by the owner that changes the lines of both runs counts one owner-found fix for each', () => inWorld((world) => {
  addRunsOnSharedFile(world);
  addFix(world, { files: [SHARED], found: 'owner', change: fixChange(world, withLine(withLine(ALL_LINES, 2, 'a2 fixed'), 8, 'b8 fixed')) });
  assert.deepEqual(ladderFacts(world).attempts.map(({ fixes }) => fixes), [{ all: 1, owner: 1 }, { all: 1, owner: 1 }]);
}));

// blameFixes as ladderFacts calls it, with the ledger entries given directly (the ledger reader would drop a line whose sha is no
// hex), printed as JSON: per fix, the runs it names, or null when the fix came back unchanged.
const BLAME_SCRIPT = `
import { blameFixes } from ${JSON.stringify(`${LIB}/ladder-cause.mjs`)};
const { repo, fixes, planPieces, entries, attempts } = JSON.parse(process.argv[1]);
const blamed = blameFixes(repo, fixes, { planPieces: new Map(planPieces), entries, attempts });
console.log(JSON.stringify(blamed.map((fix, at) => (fix === fixes[at] ? null : fix.causes.map(({ run }) => run)))));
`;
const NOT_HEX_SHA = 'g'.repeat(40); // 40 characters, no hex sha

/** The runs two landed fixes (the second one newer) are blamed for; `secondLand` replaces the second fix's land when it is given. */
function blameTwoFixes(world, secondLand = null) {
  const attempts = [];
  const track = (run, { from, to }) => attempts.push({ run, lands: [{ from, to }] });
  const { repo } = world;
  track(RUN_A, addRun(world, RUN_A, { files: [SHARED], landedHoursAgo: RUN_A_LAND_H, change: () => put(world, SHARED, textOf(A_LINES)) }));
  const fixLines = withLine(A_LINES, 2, 'a2 fixed');
  const fixes = [];
  const entries = [];
  const planPieces = [];
  for (const [index, startedHoursAgo] of [12, 8].entries()) {
    const job = `fixes-${index}`;
    const piece = `fix-${index}`;
    const landed = addFix(world, {
      files: [SHARED], job, piece, startedHoursAgo, landedHoursAgo: startedHoursAgo - 0.5,
      change: fixChange(world, withLine(fixLines, 3 + index, `fixed ${index}`)),
    });
    fixes.push({ kind: 'fix', at: hoursAgo(startedHoursAgo), job, piece, found: 'tess' });
    entries.push({ at: hoursAgo(startedHoursAgo - 0.5), branch: `lane/${piece}`, ...(index === 1 && secondLand !== null ? secondLand : landed) });
    planPieces.push([pieceKey(job, piece), { id: piece, feature: 'f', files: [SHARED] }]);
  }
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', BLAME_SCRIPT, JSON.stringify({ repo, fixes, planPieces, entries, attempts })], {
    encoding: 'utf8', env: { ...CLEAN_ENV, ...world.env },
  });
  assert.equal(result.status, 0, `blameFixes failed: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

test('two landed fixes whose shas are real are both blamed by lines', () => inWorld((world) => {
  assert.deepEqual(blameTwoFixes(world), [[RUN_A], [RUN_A]]);
}));

test('a land whose shas are 40 characters but not hex is left to the file rule and does not stop the older fix from being blamed', () => inWorld((world) => {
  assert.deepEqual(blameTwoFixes(world, { from: NOT_HEX_SHA, to: NOT_HEX_SHA }), [[RUN_A], null]);
}));
