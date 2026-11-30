// Tests of the `do` lines that open a fix with lex-brainstorm's rounds (bs-f2; home/tools/board/lib/tick-do.mjs proofFixStep and
// testSteps, tick-sync.mjs syncSteps) and of the README lines that mirror them (home/tools/board/README.md). The proof-fix and
// test-branch lines come from `board.mjs tick` run as a child process on a throw-away repository with a plan, a land ledger and a
// trust log of its own (a temp HOME, so nothing reaches the real ~/.claude); the sync-failed line is syncSteps on a failed sync record,
// since the tick builds a sync step only in the setup's own repository. The fix lines that start lex itself (layer 1, redesign) run
// their own rounds and must not mention lex-brainstorm.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appendTrust } from '../home/tools/board/lib/trust-log.mjs';
import { syncSteps } from '../home/tools/board/lib/tick-sync.mjs';
import { appendLandEntry } from '../home/tools/land/ledger.mjs';
import { cleanEnv } from './clean-env.mjs';
import { CLEAN_ENV, commit, git, lines, makeRepo } from './git-tidy-helpers.mjs';
import { claim, laneEnv } from './git-tidy-lane-pool-helpers.mjs';
import { makeTempDir } from './temp-dir-helpers.mjs';

const BOARD = fileURLToPath(new URL('../home/tools/board/board.mjs', import.meta.url));
const README = fileURLToPath(new URL('../home/tools/board/README.md', import.meta.url));
const EXIT_SHOWN = 0;
const SHORT_SHA = 8;
const LANDED_AT = '2026-01-01T00:00:00.000Z';
const JOB = 'job1';
const FEATURE = 'feat';
const ROOT_PIECE = 'gap-piece';
const FIRST_FIX = `${ROOT_PIECE}-f1`;
const SECOND_FIX = `${ROOT_PIECE}-f2`;
const ROOT_FILES = ['src/a.txt', 'src/b.txt'];
const FIX_FILES = ['src/c.txt'];
const TESS_DETAIL = 'details/tess-gap-piece.md'; // a path of at most 500 characters is the fix's --spec as it is
const BOARD_CLI = 'node ~/.claude/tools/board/board.mjs';
const WAKE_TEXT = "wake lex-brainstorm first (found: tess, with tess's detail), then on its aligned brief run this as printed"
  + ' and send its brief with an aligned: <its brief> line after it';
const TEST_LINE_TEXT = "with the repository's whole test command for <suite> if tess passed it (a failing repro gets lex-brainstorm's rounds, then a Fix: piece on its branch)";
const SYNC_TAIL = "tell the owner once, then lex-brainstorm's rounds and a Fix piece; retry";
const LEX_BRAINSTORM = 'lex-brainstorm';
const INVISIBLE_BRANCH = 'test/g\u200B\u202Eap'; // a zero-width space and a right-to-left override: git accepts both in a branch name
const CLEANED_BRANCH = 'test/g  ap'; // each one printed as a blank

const makeHome = () => realpathSync(makeTempDir('board-fix-lines-home-'));
const shortOf = (sha) => sha.slice(0, SHORT_SHA);
const doLines = (result) => lines(result).filter((line) => line.startsWith('do '));

/** A throw-away repository and its HOME; `env` is what the tick child and the in-process writers get. */
function makeWorld() {
  const repo = makeRepo();
  const home = makeHome();
  return { repo, home, env: { HOME: home, USERPROFILE: home }, planDir: makeTempDir('board-fix-lines-plan-'), lands: new Map() };
}

/** Commits a file as the land of piece `id` and writes its ledger line; remembers the landed sha in `world.lands`. */
function land(world, id) {
  const from = git(world.repo, 'rev-parse', 'HEAD');
  const to = commit(world.repo, `${id}.txt`);
  const entry = { at: LANDED_AT, repo: world.repo, branch: `lane/${id}`, from, to, commits: 1 };
  assert.equal(appendLandEntry(world.repo, entry, world.env), null);
  world.lands.set(id, to);
}

const record = (world, event) => assert.equal(appendTrust(world.repo, event, world.env), true);
const failedProof = (world, piece) => record(world, { kind: 'proof', job: JOB, piece, sha: world.lands.get(piece), verdict: 'fail', strength: 'strong', detail: TESS_DETAIL });
const fixEvent = (world, piece, proofOf) => record(world, { kind: 'fix', job: JOB, feature: FEATURE, piece, proofOf, sha: world.lands.get(proofOf), found: 'tess' });
const layerStart = (world, layer) => record(world, { kind: 'layer', run: JOB, layer, stage: 'start', why: 'test run' });

/** Writes the plan of the chain's pieces (each with a proof command, so tess's proof counts) and returns its path. */
function writePlan(world, pieces) {
  const path = join(world.planDir, 'pieces.json');
  const base = git(world.repo, 'rev-list', '--max-parents=0', 'HEAD');
  const plan = {
    job: JOB, repo: world.repo, base, features: [{ id: FEATURE, risk: 'none' }],
    pieces: pieces.map(([id, files]) => ({ id, feature: FEATURE, files, proof: ['node --test t.test.mjs'] })),
  };
  mkdirSync(world.planDir, { recursive: true });
  writeFileSync(path, JSON.stringify(plan));
  return path;
}

/** Runs `board.mjs tick` as a child with the world's HOME and a clean environment. */
function tick(world, args) {
  const result = spawnSync(process.execPath, [BOARD, 'tick', '--repo', world.repo, ...args], { encoding: 'utf8', env: cleanEnv({ ...CLEAN_ENV, ...world.env }) });
  assert.equal(result.status, EXIT_SHOWN, result.stdout + result.stderr);
  return result;
}

/** The failed proof of the root piece, landed once (round 1); `layer` adds a ladder run at that layer. */
function worldWithFailedRound1({ layer = null } = {}) {
  const world = makeWorld();
  land(world, ROOT_PIECE);
  if (layer !== null) layerStart(world, layer);
  failedProof(world, ROOT_PIECE);
  world.plan = writePlan(world, [[ROOT_PIECE, ROOT_FILES]]);
  return world;
}

/** The root piece fixed once and the fix's proof failed (round 2). */
function worldWithFailedRound2() {
  const world = makeWorld();
  land(world, ROOT_PIECE);
  failedProof(world, ROOT_PIECE);
  fixEvent(world, FIRST_FIX, ROOT_PIECE);
  land(world, FIRST_FIX);
  failedProof(world, FIRST_FIX);
  world.plan = writePlan(world, [[ROOT_PIECE, ROOT_FILES], [FIRST_FIX, FIX_FILES]]);
  return world;
}

/** Two fixes landed and the second one's proof failed (round 3), the run at `layer`. */
function worldWithFailedRound3(layer) {
  const world = makeWorld();
  layerStart(world, layer);
  land(world, ROOT_PIECE);
  failedProof(world, ROOT_PIECE);
  fixEvent(world, FIRST_FIX, ROOT_PIECE);
  land(world, FIRST_FIX);
  failedProof(world, FIRST_FIX);
  fixEvent(world, SECOND_FIX, FIRST_FIX);
  land(world, SECOND_FIX);
  failedProof(world, SECOND_FIX);
  world.plan = writePlan(world, [[ROOT_PIECE, ROOT_FILES], [FIRST_FIX, FIX_FILES], [SECOND_FIX, FIX_FILES]]);
  return world;
}

/** The one `do` line of the tick that is about the failed proof. */
function proofLineOf(world) {
  const found = doLines(tick(world, ['--plan', world.plan])).filter((line) => line.includes('proof'));
  assert.equal(found.length, 1, found.join('\n'));
  return found[0];
}

/** The start command a round's failed proof prints, from the fixture's values. */
const startCommand = (world, { fix, files, proofOf }) => `${BOARD_CLI} start --repo ${world.repo} --fix ${fix} --files ${files.join(',')}`
  + ` --spec ${TESS_DETAIL} --found tess --proof-of ${proofOf} --job ${JOB} --feature ${FEATURE}`;

test('a failed round-1 proof prints the wake-lex-brainstorm text and the unchanged start command', () => {
  const world = worldWithFailedRound1();
  const sha = shortOf(world.lands.get(ROOT_PIECE));
  const command = startCommand(world, { fix: FIRST_FIX, files: ROOT_FILES, proofOf: ROOT_PIECE });
  assert.equal(proofLineOf(world), `do 1: proof failed on ${ROOT_PIECE} at ${sha} (round 1): ${WAKE_TEXT}: ${command}`);
});

test('a failed round-2 proof prints the same wake-lex-brainstorm text with the next fix id and the fix piece as --proof-of', () => {
  const world = worldWithFailedRound2();
  const sha = shortOf(world.lands.get(FIRST_FIX));
  const command = startCommand(world, { fix: SECOND_FIX, files: FIX_FILES, proofOf: FIRST_FIX });
  assert.equal(proofLineOf(world), `do 1: proof failed on ${FIRST_FIX} at ${sha} (round 2): ${WAKE_TEXT}: ${command}`);
});

test('the layer-1 move-up line starts lex and never mentions lex-brainstorm', () => {
  const world = worldWithFailedRound1({ layer: 1 });
  const sha = shortOf(world.lands.get(ROOT_PIECE));
  const move = `${BOARD_CLI} ladder --repo ${world.repo} --move ${JOB} --layer 2 --stage landed --found tess --why 'proof failed on ${ROOT_PIECE} at ${sha}'`;
  const line = proofLineOf(world);
  assert.equal(line, `do 1: proof failed on ${ROOT_PIECE} at ${sha} (layer 1): move it up to layer 2, then start lex with Job: ${JOB} and ${TESS_DETAIL}: ${move}`);
  assert.equal(line.includes(LEX_BRAINSTORM), false, line);
});

test('the round-3 redesign line starts lex and never mentions lex-brainstorm', () => {
  const world = worldWithFailedRound3(2);
  const move = `${BOARD_CLI} ladder --repo ${world.repo} --move ${JOB} --layer 3 --stage landed --found tess --why 'proof of ${ROOT_PIECE} failed 3 times'`;
  const line = proofLineOf(world);
  assert.equal(line, `do 1: proof of ${ROOT_PIECE} failed 3 times: start lex to redesign it: ${move}`);
  assert.equal(line.includes(LEX_BRAINSTORM), false, line);
});

test('a round-3 proof at layer 3 tells the boss to stop and ask the owner, with no command and no lex-brainstorm', () => {
  const world = worldWithFailedRound3(3);
  const line = proofLineOf(world);
  assert.equal(line, `do 1: proof of ${ROOT_PIECE} failed 3 times at layer 3, the top: stop and ask the owner`);
  assert.equal(line.includes(LEX_BRAINSTORM), false, line);
});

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

const PROOF_PLACEHOLDER = 'proof failed on <piece> at <sha8> (round <n>)';
const SPEC_PLACEHOLDER = "<tess's detail path when it is at most 500 characters, else a one-line note>";

/** The README placeholders of a round's proof-fix line: the piece and sha, then each flag of its start command. */
const proofFixPairs = (world, { piece, round, fix, files }) => [
  [`proof failed on ${piece} at ${shortOf(world.lands.get(piece))} (round ${round})`, PROOF_PLACEHOLDER],
  [`--repo ${world.repo}`, '--repo <repo>'],
  [`--fix ${fix}`, '--fix <root>-f<n>'],
  [`--files ${files.join(',')}`, "--files <the piece's files, comma-joined>"],
  [`--spec ${TESS_DETAIL}`, `--spec ${SPEC_PLACEHOLDER}`],
  [`--proof-of ${piece}`, '--proof-of <piece>'],
  [`--job ${JOB}`, '--job <slug>'],
  [`--feature ${FEATURE}`, '--feature <feature>'],
];

test('the README proof-fix line, command included, is what the tick prints for a failed round-1 and round-2 proof', () => {
  const readme = readmeLineOf(PROOF_PLACEHOLDER);
  const round1 = worldWithFailedRound1();
  assert.equal(templateOf(proofLineOf(round1), proofFixPairs(round1, { piece: ROOT_PIECE, round: 1, fix: FIRST_FIX, files: ROOT_FILES })), readme);
  const round2 = worldWithFailedRound2();
  assert.equal(templateOf(proofLineOf(round2), proofFixPairs(round2, { piece: FIRST_FIX, round: 2, fix: SECOND_FIX, files: FIX_FILES })), readme);
});

test('the README layer-1 line, command included, is what the tick prints for a failed proof at layer 1', () => {
  const world = worldWithFailedRound1({ layer: 1 });
  const sha = shortOf(world.lands.get(ROOT_PIECE));
  const printed = templateOf(proofLineOf(world), [
    [`proof failed on ${ROOT_PIECE} at ${sha} (layer 1)`, 'proof failed on <piece> at <sha8> (layer 1)'],
    [`Job: ${JOB} and ${TESS_DETAIL}`, 'Job: <run> and <detail>'],
    [`--repo ${world.repo}`, '--repo <repo>'],
    [`--move ${JOB}`, '--move <run>'],
    [`'proof failed on ${ROOT_PIECE} at ${sha}'`, "'proof failed on <piece> at <sha8>'"],
  ]);
  assert.equal(printed, readmeLineOf('proof failed on <piece> at <sha8> (layer 1)'));
});

test('the README round-3 lines are what the tick prints for a third failed proof at layer 2 and at layer 3', () => {
  const layer2 = worldWithFailedRound3(2);
  const printed = templateOf(proofLineOf(layer2), [
    [`proof of ${ROOT_PIECE} failed 3 times`, 'proof of <root> failed <n> times'],
    [`--repo ${layer2.repo}`, '--repo <repo>'],
    [`--move ${JOB}`, '--move <run>'],
    [`'proof of ${ROOT_PIECE} failed 3 times'`, "'proof of <root> failed <n> times'"],
  ]);
  assert.equal(printed, readmeLineOf('proof of <root> failed <n> times: start lex to redesign it: node'));
  const layer3 = worldWithFailedRound3(3);
  const printedTop = templateOf(proofLineOf(layer3), [[`proof of ${ROOT_PIECE} failed 3 times`, 'proof of <root> failed <n> times']]);
  assert.equal(printedTop, readmeLineOf('proof of <root> failed <n> times at layer 3'));
});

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
