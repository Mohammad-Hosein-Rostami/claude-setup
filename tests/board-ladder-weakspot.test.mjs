// Tests of the weak-proof rule of the spot check (`board ladder --spot <run>`, home/tools/board/lib/ladder-spot.mjs): a layer-1 run
// whose first proof was weak, vacuous, failed or ungraded is always picked while the rate is above 0, any other run is drawn 1 in
// the rate, rate 0 picks nothing, and a run's first draw stands. The command runs as a child process on a throw-away repository with
// its own temp HOME, so the trust log and the land ledger go to <HOME>/.claude/state/ there and never to the real ~/.claude. A run
// is made the way the board makes it: a `layer` start event and `proof` events in the trust log, and a ledger line for its lane.
// The random cases use rate 10 and 30 runs: a build that picks every run picks 30, a clean build picks 15 or more with odds near 1e-9.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appendLandEntry } from '../home/tools/land/ledger.mjs';
import { appendTrust, readTrust } from '../home/tools/board/lib/trust-log.mjs';
import { cleanEnv } from './clean-env.mjs';
import { CLEAN_ENV, git, makeRepo } from './git-tidy-helpers.mjs';
import { makeTempDir } from './temp-dir-helpers.mjs';

const BOARD = fileURLToPath(new URL('../home/tools/board/board.mjs', import.meta.url));
const EXIT_RECORDED = 0;
const JOB = 'job1';
const RATE = 10;
const WEAK_RUNS = 8; // every weak run must be picked, so a few are enough: a rate-10 draw would miss one with odds 0.57
const RANDOM_RUNS = 30;
const MAX_RANDOM_PICKED = 14; // 30 draws at 1 in 10 pick 15 or more with odds near 1e-9; a build that picks every run picks 30
const WEAK_PROOF = 'weak proof';
const DUE = "a tess review of the run's feature is due";
const LANDED_AT = '2026-01-01T00:00:00.000Z';

const VACUOUS = { verdict: 'vacuous' };
const FAIL_STRONG = { verdict: 'fail', strength: 'strong' };
const PASS_WEAK = { verdict: 'pass', strength: 'weak' };
const PASS_UNGRADED = { verdict: 'pass' }; // a proof written before strengths were graded has no strength
const PASS_STRONG = { verdict: 'pass', strength: 'strong', wrong: 3, caught: 3, wrong2: 3, caught2: 3 }; // a strong grade now needs 3 caught wrong builds, and the scratch repository's sha may be drawn for a second grade
const UNRELATED_PIECE = 'other-piece';

const pickedWeakLine = (run) => `spot ${run}: picked (${WEAK_PROOF}): ${DUE}`;
const pickedRandomLine = (run) => `spot ${run}: picked (1 in ${RATE}): ${DUE}`;
const notPickedLine = (run) => `spot ${run}: not picked (1 in ${RATE})`;

/** A scratch repository, its own HOME and the env the board's own libraries and the child get. */
function scratch() {
  const repo = makeRepo();
  const home = makeTempDir('board-weakspot-home-');
  const libEnv = cleanEnv({ HOME: home, USERPROFILE: home });
  return { repo, libEnv, childEnv: { ...CLEAN_ENV, HOME: home, USERPROFILE: home } };
}

/** Runs `board.mjs <args>` and resolves with its status, stdout and stderr (async, so many draws can run at once). */
function board({ childEnv }, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BOARD, ...args], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

/** Sets the spot rate through the command, as the owner does. */
async function setRate(ctx, rate) {
  const result = await board(ctx, ['ladder', '--repo', ctx.repo, '--spot-rate', String(rate), '--why', 'weak-spot test']);
  assert.equal(result.status, EXIT_RECORDED, result.stderr);
}

/** A layer-1 run that has landed (the draw needs both), with `proofs` as its proof events in that order. */
function addRun(ctx, run, ...proofs) {
  const sha = git(ctx.repo, 'rev-parse', 'HEAD');
  assert.ok(appendTrust(ctx.repo, { kind: 'layer', run, layer: 1, stage: 'start', why: 'test run' }, ctx.libEnv));
  const warning = appendLandEntry(ctx.repo, { at: LANDED_AT, repo: ctx.repo, branch: `lane/${run}`, from: sha, to: sha, commits: 1 }, ctx.libEnv);
  assert.equal(warning, null);
  for (const proof of proofs) assert.ok(appendTrust(ctx.repo, { kind: 'proof', job: JOB, piece: run, sha, ...proof }, ctx.libEnv));
  return run;
}

const addRuns = (ctx, tag, count, ...proofs) => Array.from({ length: count }, (_, at) => addRun(ctx, `${tag}${at}`, ...proofs));

/** Draws each run's spot check through `board ladder --spot` at once; every draw must exit 0 and print one line on stdout. */
async function drawAll(ctx, runs) {
  const results = await Promise.all(runs.map((run) => board(ctx, ['ladder', '--repo', ctx.repo, '--spot', run])));
  return results.map((result, at) => {
    assert.equal(result.status, EXIT_RECORDED, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout.endsWith('\n'), true);
    return { run: runs[at], line: result.stdout.slice(0, -1) };
  });
}

/** The `spot` events of the scratch repository's trust log. */
const spotEvents = (ctx) => readTrust(ctx.repo, ctx.libEnv).events.filter((event) => event.kind === 'spot');
const spotOf = (ctx, run) => spotEvents(ctx).filter((event) => event.run === run);

/** Asserts each run's draw was picked with why `weak proof`, printed the weak-proof line and is the run's only draw. */
function assertAllPickedWeak(ctx, draws) {
  for (const { run, line } of draws) {
    assert.equal(line, pickedWeakLine(run));
    const events = spotOf(ctx, run);
    assert.equal(events.length, 1, `${run} has one draw`);
    assert.equal(events[0].picked, true, run);
    assert.equal(events[0].why, WEAK_PROOF, run);
    assert.equal(events[0].rate, RATE, run);
  }
}

/** Asserts the runs were drawn at random: fewer than half picked, some not, no `why`, each line saying what its event says. */
function assertRandomDraws(ctx, draws) {
  const picked = draws.filter(({ run }) => spotOf(ctx, run)[0].picked);
  assert.ok(picked.length <= MAX_RANDOM_PICKED, `${picked.length} of ${draws.length} picked at 1 in ${RATE}: the draw is forced`);
  assert.ok(picked.length < draws.length, 'at least one run is not picked');
  for (const { run, line } of draws) {
    const events = spotOf(ctx, run);
    assert.equal(events.length, 1, `${run} has one draw`);
    assert.equal(events[0].why, undefined, `${run} has no why`);
    assert.equal(events[0].rate, RATE, run);
    assert.equal(line, events[0].picked ? pickedRandomLine(run) : notPickedLine(run));
  }
}

for (const [name, proof] of Object.entries({ vacuous: VACUOUS, 'fail with a strong strength': FAIL_STRONG, 'pass with a weak strength': PASS_WEAK, 'pass with no strength': PASS_UNGRADED })) {
  test(`a run whose first proof is ${name} is always picked with why weak proof at rate ${RATE}`, async () => {
    const ctx = scratch();
    await setRate(ctx, RATE);
    const runs = addRuns(ctx, 'w', WEAK_RUNS, proof);
    assertAllPickedWeak(ctx, await drawAll(ctx, runs));
  });
}

test(`a proof recorded by board done --proof as weak makes the run always picked`, async () => {
  const ctx = scratch();
  await setRate(ctx, RATE);
  const sha = git(ctx.repo, 'rev-parse', 'HEAD');
  const runs = Array.from({ length: WEAK_RUNS }, (_, at) => addRun(ctx, `d${at}`));
  for (const run of runs) {
    // board done --proof takes a record only for a proof run board start --proof began, so the run gets that proof-start first
    assert.ok(appendTrust(ctx.repo, { kind: 'proof-start', job: JOB, piece: run, sha }, ctx.libEnv));
    const done = await board(ctx, ['done', '--repo', ctx.repo, '--job', JOB, '--proof', run, '--sha', sha, '--verdict', 'pass', '--strength', 'weak']);
    assert.equal(done.status, EXIT_RECORDED, done.stderr);
  }
  assertAllPickedWeak(ctx, await drawAll(ctx, runs));
});

test(`a run whose first proof is a strong pass is drawn 1 in ${RATE}, with no why`, async () => {
  const ctx = scratch();
  await setRate(ctx, RATE);
  // a weak proof of another piece must not make these runs weak
  addRun(ctx, UNRELATED_PIECE, VACUOUS);
  const runs = addRuns(ctx, 's', RANDOM_RUNS, PASS_STRONG);
  assertRandomDraws(ctx, await drawAll(ctx, runs));
});

test(`a run with no proof event is drawn 1 in ${RATE}, with no why`, async () => {
  const ctx = scratch();
  await setRate(ctx, RATE);
  addRun(ctx, UNRELATED_PIECE, VACUOUS);
  const runs = addRuns(ctx, 'n', RANDOM_RUNS);
  assertRandomDraws(ctx, await drawAll(ctx, runs));
});

test('a weak first proof followed by a strong pass is still always picked', async () => {
  const ctx = scratch();
  await setRate(ctx, RATE);
  const runs = addRuns(ctx, 'f', WEAK_RUNS, VACUOUS, PASS_STRONG);
  assertAllPickedWeak(ctx, await drawAll(ctx, runs));
});

test(`a strong first proof followed by a weak one is drawn 1 in ${RATE}`, async () => {
  const ctx = scratch();
  await setRate(ctx, RATE);
  const runs = addRuns(ctx, 'g', RANDOM_RUNS, PASS_STRONG, VACUOUS);
  assertRandomDraws(ctx, await drawAll(ctx, runs));
});

test('with spot checks off no run is picked, a weak one too, and the line says so', async () => {
  const ctx = scratch();
  await setRate(ctx, 0);
  const weak = addRuns(ctx, 'ow', WEAK_RUNS / 2, VACUOUS);
  const strong = addRuns(ctx, 'os', WEAK_RUNS / 2, PASS_STRONG);
  for (const { run, line } of await drawAll(ctx, [...weak, ...strong])) {
    assert.equal(line, `spot ${run}: not picked (spot checks off)`);
    const [event] = spotOf(ctx, run);
    assert.equal(event.picked, false, run);
    assert.equal(event.why, undefined, run);
    assert.equal(event.rate, 0, run);
  }
});

test('a second draw of a picked weak run keeps the first, also after the rate is turned off', async () => {
  const ctx = scratch();
  await setRate(ctx, RATE);
  const [run] = addRuns(ctx, 'k', 1, VACUOUS);
  assertAllPickedWeak(ctx, await drawAll(ctx, [run]));
  await setRate(ctx, 0);
  const [second] = await drawAll(ctx, [run]);
  assert.equal(second.line, pickedWeakLine(run));
  assert.equal(spotOf(ctx, run).length, 1);
});

test('a second draw of a run drawn while spot checks were off keeps the first, also after the rate is turned on', async () => {
  const ctx = scratch();
  await setRate(ctx, 0);
  const [run] = addRuns(ctx, 'q', 1, VACUOUS);
  const [first] = await drawAll(ctx, [run]);
  assert.equal(first.line, `spot ${run}: not picked (spot checks off)`);
  await setRate(ctx, RATE);
  const [second] = await drawAll(ctx, [run]);
  assert.equal(second.line, first.line);
  assert.equal(spotOf(ctx, run).length, 1);
});

// A guard of the fixtures: the command refuses a run that never landed, so a weak run that is picked is one the draw really read.
test('a run that has not landed is refused and no draw is written', () => {
  const ctx = scratch();
  assert.ok(appendTrust(ctx.repo, { kind: 'layer', run: 'x1', layer: 1, stage: 'start', why: 'test run' }, ctx.libEnv));
  const result = spawnSync(process.execPath, [BOARD, 'ladder', '--repo', ctx.repo, '--spot', 'x1'], { encoding: 'utf8', env: ctx.childEnv });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trimEnd(), 'spot x1 refused: nothing of it has landed yet');
  assert.equal(spotEvents(ctx).length, 0);
});
