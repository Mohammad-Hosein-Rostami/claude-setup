// Tests of the pending fix (home/tools/board/lib/ladder-cause.mjs isPendingFix and blameFixes, ladder-fixes.mjs attributeFixes,
// ladder-facts.mjs ladderFacts `pendingFixes`, ladder-lines.mjs ladderLines; plan-grade-honest gh-pending): a counted fix (finder in
// FOUND, no proofOf) that is under no run, whose plan piece is remembered and whose branch has no land at or after the fix started
// charges no one and is counted as pending, until its piece lands. Unit cases: isPendingFix on every edge of its rule (an older land
// is not the fix's land, a land at the fix's start is, each guard alone), blameFixes marking a pending fix as a copy and returning
// every other fix as the same object, attributeFixes counting it and charging no attempt, ladderLines printing `fixes not landed`
// only for a count above 0. Integration cases build a real throw-away repository in the OS temp folder (git-tidy-helpers.mjs),
// write the land ledger, trust log and remembered plans there with the board's own writers under a temp HOME, and read the facts with
// the real ladderFacts, and the view with `board ladder`, in child processes with no user git config.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { blameFixes, isPendingFix } from '../home/tools/board/lib/ladder-cause.mjs';
import { attributeFixes, pieceKey } from '../home/tools/board/lib/ladder-fixes.mjs';
import { ladderLines } from '../home/tools/board/lib/ladder-lines.mjs';
import { pieceBranch } from '../home/tools/board/lib/tick-features.mjs';
import { rememberPlans } from '../home/tools/board/lib/tick-jobs.mjs';
import { FOUND, appendTrust } from '../home/tools/board/lib/trust-log.mjs';
import { appendLandEntry } from '../home/tools/land/ledger.mjs';
import { cleanEnv } from './clean-env.mjs';
import { CLEAN_ENV, commit, git, makeRepo } from './git-tidy-helpers.mjs';
import { makeTempDir, removeTempDir } from './temp-dir-helpers.mjs';

const BOARD = fileURLToPath(new URL('../home/tools/board/board.mjs', import.meta.url));
const LIB = pathToFileURL(join(dirname(BOARD), 'lib')).href;
const REPO_MODULE = pathToFileURL(join(dirname(BOARD), '..', 'git-tidy', 'lib', 'repo.mjs')).href;
const CLEAN_ENV_MODULE = new URL('./clean-env.mjs', import.meta.url).href;
const EXIT_OK = 0;
const PENDING_LINE = 'fixes not landed: 1 (they charge no one until they land)';
const PENDING_PREFIX = 'fixes not landed';

// ---- unit cases: a fix is a trust log `fix` event, a plan piece is what rememberPlans keeps, a land is a ledger entry ----

const FIX_AT = '2026-03-01T12:00:00.000Z';
const FIX_MS = Date.parse(FIX_AT);
const UNIT_JOB = 'job-x';
const UNIT_PIECE = 'piece-x';
const PIECE_FILE = 'src/x.mjs';
const NOT_A_SHA = 'not-a-sha'; // a land with no full sha is never blamed, so blameFixes runs no git for it
const NO_REPO_DIR = 'no-repo-folder'; // blameFixes with no blame candidate never runs git, so no folder is needed
const OTHER_RUN = 'run-1';

const plannedPiece = (job = UNIT_JOB, id = UNIT_PIECE) => ({ id, job, files: [PIECE_FILE] });
const planOf = (...pieces) => new Map(pieces.map((piece) => [pieceKey(piece.job, piece.id), piece]));
const BRANCH = pieceBranch(plannedPiece());
const landAt = (offsetMs, branch = BRANCH) => ({ at: new Date(FIX_MS + offsetMs).toISOString(), branch, from: NOT_A_SHA, to: NOT_A_SHA });
const fixOf = (extra = {}) => ({ kind: 'fix', at: FIX_AT, job: UNIT_JOB, feature: 'f', piece: UNIT_PIECE, found: 'tess', ...extra });
const pendingFacts = (extra = {}) => ({ planPieces: planOf(plannedPiece()), entries: [], runs: new Set(), ...extra });

for (const found of FOUND) {
  test(`a counted fix found by ${found}, with its plan remembered and no land, is pending`, () => {
    assert.equal(isPendingFix(fixOf({ found }), pendingFacts()), true);
  });
}

test('a land of the fix\'s branch older than the fix is not the fix\'s land: the fix stays pending', () => {
  const entries = [landAt(-1), landAt(-24 * 60 * 60 * 1000)];
  assert.equal(isPendingFix(fixOf(), pendingFacts({ entries })), true);
});

test('a land of another branch after the fix is not the fix\'s land: the fix stays pending', () => {
  const entries = [landAt(60 * 1000, pieceBranch(plannedPiece(UNIT_JOB, 'other-piece')))];
  assert.equal(isPendingFix(fixOf(), pendingFacts({ entries })), true);
});

const LAND_EDGES = [
  { name: 'exactly at the fix\'s start', offsetMs: 0, isPending: false },
  { name: '1 ms before the fix\'s start', offsetMs: -1, isPending: true },
  { name: '1 ms after the fix\'s start', offsetMs: 1, isPending: false },
  { name: 'an hour after the fix\'s start', offsetMs: 60 * 60 * 1000, isPending: false },
];
for (const { name, offsetMs, isPending } of LAND_EDGES) {
  test(`a land of the fix's branch ${name} makes the fix ${isPending ? 'pending' : 'not pending'}`, () => {
    assert.equal(isPendingFix(fixOf(), pendingFacts({ entries: [landAt(offsetMs)] })), isPending);
  });
}

test('a fix whose plan was forgotten is not pending, also with no land at all', () => {
  assert.equal(isPendingFix(fixOf(), pendingFacts({ planPieces: new Map(), entries: [] })), false);
  assert.equal(isPendingFix(fixOf(), pendingFacts({ planPieces: planOf(plannedPiece('other-job')) })), false);
});

const GUARDS = [
  { name: 'found none', fix: fixOf({ found: 'none' }) },
  { name: 'found unknown', fix: fixOf({ found: 'unknown' }) },
  { name: 'no found', fix: (({ found, ...rest }) => rest)(fixOf()) },
  { name: 'a proofOf piece', fix: fixOf({ proofOf: 'some-piece' }) },
];
for (const { name, fix } of GUARDS) {
  test(`a fix with ${name} is not pending although its plan is remembered and its branch never landed`, () => {
    assert.equal(isPendingFix(fix, pendingFacts()), false);
  });
}

test('a fix whose job is a finished run is not pending: the run rule charges it at once', () => {
  assert.equal(isPendingFix(fixOf(), pendingFacts({ runs: new Set([UNIT_JOB]) })), false);
  assert.equal(isPendingFix(fixOf(), pendingFacts({ runs: new Set([OTHER_RUN]) })), true);
});

test('blameFixes returns a pending fix as a copy with pending true and every other fix as the same object, in order', () => {
  const pending = fixOf({ piece: 'p-pending' });
  const foundNone = fixOf({ piece: 'p-none', found: 'none' });
  const proofFix = fixOf({ piece: 'p-proof', proofOf: 'some-piece' });
  const forgotten = fixOf({ piece: 'p-forgotten' });
  const landed = fixOf({ piece: 'p-landed' });
  const underRun = fixOf({ job: OTHER_RUN, piece: 'p-run' });
  const planPieces = planOf(...['p-pending', 'p-none', 'p-proof', 'p-landed'].map((id) => plannedPiece(UNIT_JOB, id)),
    plannedPiece(OTHER_RUN, 'p-run'));
  const entries = [landAt(0, pieceBranch(plannedPiece(UNIT_JOB, 'p-landed')))];
  const attempts = [{ run: OTHER_RUN }];
  const fixes = [foundNone, pending, proofFix, forgotten, landed, underRun];

  const result = blameFixes(NO_REPO_DIR, fixes, { planPieces, entries, attempts });

  assert.equal(result.length, fixes.length);
  assert.notEqual(result[1], pending);
  assert.deepEqual(result[1], { ...pending, pending: true });
  for (const index of [0, 2, 3, 4, 5]) {
    assert.equal(result[index], fixes[index], `fix ${index} is the same object`);
    assert.equal('pending' in result[index], false, `fix ${index} has no pending property`);
  }
  assert.equal('pending' in pending, false, 'the input fix is not changed');
});

test('blameFixes marks nothing when no fix is pending and returns the same fix objects', () => {
  const landed = fixOf();
  const result = blameFixes(NO_REPO_DIR, [landed], {
    planPieces: planOf(plannedPiece()), entries: [landAt(0)], attempts: [],
  });
  assert.equal(result.length, 1);
  assert.equal(result[0], landed);
});

// attributeFixes: an attempt is what finishAttempt makes of a run; its land touches PIECE_FILE inside the fix's 72 h window.
const ATTEMPT_LAND_AGE_MS = 60 * 60 * 1000;
const attemptOf = (run = OTHER_RUN) => ({
  run, next: null, verdict: 'unproved', owner: false, settlesInMs: 5, openReason: null, fixes: { all: 0, owner: 0 },
  lands: [{ at: new Date(FIX_MS - ATTEMPT_LAND_AGE_MS).toISOString(), files: [PIECE_FILE] }],
});
const NO_FIRST_LAYER = -Infinity;

test('a pending-marked fix under no run is counted pending and charges no attempt, though an attempt landed its file', () => {
  const attempt = attemptOf();
  const result = attributeFixes([attempt], [fixOf({ pending: true })], planOf(plannedPiece()), NO_FIRST_LAYER);
  assert.deepEqual(result, { unattributed: 0, pending: 1 });
  assert.deepEqual(attempt.fixes, { all: 0, owner: 0 });
  assert.equal(attempt.verdict, 'unproved');
});

test('two pending-marked fixes are counted as 2 pending', () => {
  const fixes = [fixOf({ pending: true }), fixOf({ pending: true, piece: 'p-two', found: 'owner' })];
  const result = attributeFixes([attemptOf()], fixes, planOf(plannedPiece()), NO_FIRST_LAYER);
  assert.deepEqual(result, { unattributed: 0, pending: 2 });
});

test('the same fix without the pending mark is charged by the file rule: the mark is what spares the attempt', () => {
  const attempt = attemptOf();
  const result = attributeFixes([attempt], [fixOf()], planOf(plannedPiece()), NO_FIRST_LAYER);
  assert.deepEqual(result, { unattributed: 0, pending: 0 });
  assert.equal(attempt.verdict, 'fail');
  assert.equal(attempt.fixes.all, 1);
});

test('a fix with no mark and no remembered plan is unattributed, not pending', () => {
  const attempt = attemptOf();
  const result = attributeFixes([attempt], [fixOf()], new Map(), NO_FIRST_LAYER);
  assert.deepEqual(result, { unattributed: 1, pending: 0 });
  assert.equal(attempt.fixes.all, 0);
});

test('a pending-marked fix whose job is a run charges the run\'s last attempt and is not counted pending', () => {
  const attempt = attemptOf(UNIT_JOB);
  const result = attributeFixes([attempt], [fixOf({ pending: true, found: 'owner' })], new Map(), NO_FIRST_LAYER);
  assert.deepEqual(result, { unattributed: 0, pending: 0 });
  assert.equal(attempt.verdict, 'fail');
  assert.deepEqual(attempt.fixes, { all: 1, owner: 1 });
});

test('a pending-marked fix that is not counted (found none, or a proofOf) is neither pending nor unattributed', () => {
  const fixes = [fixOf({ pending: true, found: 'none' }), fixOf({ pending: true, proofOf: 'some-piece' })];
  assert.deepEqual(attributeFixes([attemptOf()], fixes, new Map(), NO_FIRST_LAYER), { unattributed: 0, pending: 0 });
});

// A fix from before the trust log's first `layer` event belongs to no attempt: it is never counted, not even as pending.
const FIRST_LAYER_AT = FIX_MS;
const FIX_BEFORE_FIRST_LAYER_MS = 1;

test('a pending-marked fix older than the first layer event is not counted, pending or unattributed', () => {
  const fix = fixOf({ pending: true, at: new Date(FIRST_LAYER_AT - FIX_BEFORE_FIRST_LAYER_MS).toISOString() });
  const result = attributeFixes([attemptOf()], [fix], planOf(plannedPiece()), FIRST_LAYER_AT);
  assert.deepEqual(result, { unattributed: 0, pending: 0 });
});

test('a pending-marked fix exactly at the first layer event, or after it, is counted pending', () => {
  for (const offsetMs of [0, FIX_BEFORE_FIRST_LAYER_MS]) {
    const fix = fixOf({ pending: true, at: new Date(FIRST_LAYER_AT + offsetMs).toISOString() });
    const result = attributeFixes([attemptOf()], [fix], planOf(plannedPiece()), FIRST_LAYER_AT);
    assert.deepEqual(result, { unattributed: 0, pending: 1 }, `${offsetMs} ms after the first layer event`);
  }
});

// ladderLines: the smallest facts the view needs.
const viewFacts = (extra = {}) => ({
  attempts: [], unreadable: 0, skippedLedger: 0, unattributed: 0, reopenAt: null, spotRate: { rate: 0, why: null, at: null }, ...extra,
});
const viewOf = (facts) => ladderLines(facts, { files: null, run: null, now: FIX_MS });

test('the ladder view prints the fixes not landed line for 1 pending fix', () => {
  const lines = viewOf(viewFacts({ pendingFixes: 1 }));
  assert.equal(lines.filter((line) => line === PENDING_LINE).length, 1);
});

test('the ladder view prints the pending count it is given', () => {
  assert.ok(viewOf(viewFacts({ pendingFixes: 3 })).includes('fixes not landed: 3 (they charge no one until they land)'));
});

test('the ladder view prints no fixes not landed line for 0 pending fixes or for none given', () => {
  for (const facts of [viewFacts({ pendingFixes: 0 }), viewFacts()]) {
    assert.deepEqual(viewOf(facts).filter((line) => line.startsWith(PENDING_PREFIX)), []);
  }
});

// ---- integration cases: a real repository, ledger, trust log and remembered plans, read by the real ladderFacts ----

const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.now();
const hoursAgo = (hours) => new Date(NOW - hours * HOUR_MS).toISOString();
// The timeline, in hours before now: the run starts long before its land, and its land is inside the 72 h file window of the fix.
const LAYER_START_H = 200;
const RUN_LAND_H = 60;
const FIX_AT_H = 10;
const FIX_LAND_H = 9;
const OLDER_LAND_H = 20; // before the fix started, after the run's land
const RUN = 'run-a';
const FIX_JOB = 'fixes';
const FIX_PIECE = 'fix-one';
const SHARED = 'app.txt';
const OTHER_FILE = 'other.txt';
const RUN_LINES = ['a1', 'a2', 'a3'];

// ladderFacts as `board ladder` calls it, printed as JSON: each attempt's verdict and fixes, the unattributed and pending counts.
// Its env is cleanEnv() so the child never reads a CLAUDE_* switch, whatever the spawn gave it.
const FACTS_SCRIPT = `
import { cleanEnv } from ${JSON.stringify(CLEAN_ENV_MODULE)};
import { openRepo } from ${JSON.stringify(REPO_MODULE)};
import { ladderFacts } from ${JSON.stringify(`${LIB}/ladder-facts.mjs`)};
const facts = ladderFacts(openRepo(process.argv[1], null), { now: Date.now(), env: cleanEnv() });
console.log(JSON.stringify({
  attempts: facts.attempts.map(({ run, verdict, owner, fixes }) => ({ run, verdict, owner, fixes })),
  unattributed: facts.unattributed, pendingFixes: facts.pendingFixes,
}));
`;

const textOf = (lines) => `${lines.join('\n')}\n`;

/** A repository, a temp HOME with the board's state, and the scratch folders to remove. */
function makeWorld() {
  const repo = makeRepo();
  const home = realpathSync(makeTempDir('ladder-pending-home-'));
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

/** Commits `content` as `name` on main and writes the ledger line of that land of `branch`, `landedHoursAgo` hours ago. */
function land(world, branch, landedHoursAgo, name, content) {
  const from = git(world.repo, 'rev-parse', 'HEAD');
  const to = commit(world.repo, name, content, `land ${branch}`);
  const entry = { at: hoursAgo(landedHoursAgo), repo: world.repo, branch, from, to, commits: 1 };
  assert.equal(appendLandEntry(world.repo, entry, world.env), null);
}

/** The layer-1 run RUN: its start, its plan (one piece, the run's id, declaring SHARED) and its land of SHARED. */
function addRun(world) {
  const started = { kind: 'layer', at: hoursAgo(LAYER_START_H), run: RUN, layer: 1, stage: 'start', why: 'test run' };
  assert.equal(appendTrust(world.repo, started, world.env), true);
  rememberPlan(world, RUN, [{ id: RUN, files: [SHARED] }]);
  land(world, `lane/${RUN}`, RUN_LAND_H, SHARED, textOf(RUN_LINES));
}

/**
 * A fix of job FIX_JOB found by `found` (default tess), started FIX_AT_H hours ago, for the file SHARED. It records the fix event
 * and, unless `isForgotten`, remembers its plan; `event` adds fields to the event. When `landedHoursAgo` is given its branch lands
 * then, changing `change` (a file name and its content, default the shared file's second line).
 */
function addFix(world, { found = 'tess', isForgotten = false, event = {}, landedHoursAgo = null, change = [SHARED, textOf(['a1', 'a2 fixed', 'a3'])] } = {}) {
  const fix = { kind: 'fix', at: hoursAgo(FIX_AT_H), job: FIX_JOB, feature: 'f', piece: FIX_PIECE, found, ...event };
  assert.equal(appendTrust(world.repo, fix, world.env), true);
  if (!isForgotten) rememberPlan(world, FIX_JOB, [{ id: FIX_PIECE, files: [SHARED] }]);
  if (landedHoursAgo !== null) land(world, `lane/${FIX_PIECE}`, landedHoursAgo, ...change);
}

/** Runs the board's own code in a child with cleanEnv and the world's HOME; its exit must be 0. */
function runChild(world, args) {
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', env: cleanEnv({ ...CLEAN_ENV, ...world.env }) });
  assert.equal(result.status, EXIT_OK, `${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

const ladderFacts = (world) => JSON.parse(runChild(world, ['--input-type=module', '-e', FACTS_SCRIPT, world.repo]));
/** The lines of `board ladder --repo <repo>`. */
const ladderView = (world) => runChild(world, [BOARD, 'ladder', '--repo', world.repo]).split('\n').filter((line) => line !== '');

const chargedRuns = (facts) => facts.attempts.filter(({ fixes }) => fixes.all > 0).map(({ run }) => run);
const pendingLines = (lines) => lines.filter((line) => line.startsWith(PENDING_PREFIX));

test('a counted fix of another job whose branch never landed is pending: it charges no run and the view says so', () => inWorld((world) => {
  addRun(world);
  addFix(world);

  const facts = ladderFacts(world);

  assert.equal(facts.pendingFixes, 1);
  assert.equal(facts.unattributed, 0);
  assert.deepEqual(chargedRuns(facts), []);
  assert.notEqual(facts.attempts.find(({ run }) => run === RUN).verdict, 'fail');
  assert.deepEqual(pendingLines(ladderView(world)), [PENDING_LINE]);
}));

test('once the fix\'s branch lands at or after its start, it is no longer pending and the blame charges the run that wrote its lines', () => inWorld((world) => {
  addRun(world);
  addFix(world, { landedHoursAgo: FIX_LAND_H });

  const facts = ladderFacts(world);

  assert.equal(facts.pendingFixes, 0);
  assert.equal(facts.unattributed, 0);
  assert.deepEqual(chargedRuns(facts), [RUN]);
  assert.equal(facts.attempts.find(({ run }) => run === RUN).verdict, 'fail');
  assert.deepEqual(pendingLines(ladderView(world)), []);
}));

test('a fix whose plan was forgotten is unattributed, not pending, and charges no run', () => inWorld((world) => {
  addRun(world);
  addFix(world, { isForgotten: true });

  const facts = ladderFacts(world);

  assert.equal(facts.pendingFixes, 0);
  assert.equal(facts.unattributed, 1);
  assert.deepEqual(chargedRuns(facts), []);
  assert.deepEqual(pendingLines(ladderView(world)), []);
}));

test('a land of the fix\'s branch older than the fix does not end its pending state', () => inWorld((world) => {
  addRun(world);
  addFix(world, { landedHoursAgo: OLDER_LAND_H, change: [OTHER_FILE, 'older land'] });

  const facts = ladderFacts(world);

  assert.equal(facts.pendingFixes, 1);
  assert.equal(facts.unattributed, 0);
  assert.deepEqual(chargedRuns(facts), []);
}));

test('a fix found none is neither pending nor unattributed, and charges no run', () => inWorld((world) => {
  addRun(world);
  addFix(world, { found: 'none' });

  const facts = ladderFacts(world);

  assert.equal(facts.pendingFixes, 0);
  assert.equal(facts.unattributed, 0);
  assert.deepEqual(chargedRuns(facts), []);
  assert.deepEqual(pendingLines(ladderView(world)), []);
}));

test('a proofOf fix is neither pending nor unattributed, and charges no run', () => inWorld((world) => {
  addRun(world);
  addFix(world, { event: { proofOf: 'unrelated-piece' } });

  const facts = ladderFacts(world);

  assert.equal(facts.pendingFixes, 0);
  assert.equal(facts.unattributed, 0);
  assert.deepEqual(chargedRuns(facts), []);
}));

test('an unlanded fix recorded before the run\'s layer start is never counted pending and the view shows no line for it', () => inWorld((world) => {
  addRun(world);
  addFix(world, { event: { at: hoursAgo(LAYER_START_H + FIX_AT_H) } });

  const facts = ladderFacts(world);

  assert.equal(facts.pendingFixes, 0);
  assert.equal(facts.unattributed, 0);
  assert.deepEqual(chargedRuns(facts), []);
  assert.deepEqual(pendingLines(ladderView(world)), []);
}));
