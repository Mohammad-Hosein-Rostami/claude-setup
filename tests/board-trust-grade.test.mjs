// Tests of the grade a `proof` event counts for (home/tools/board/lib/trust-log.mjs withGrades, gradeOf, readTrust): the events of one
// job, piece and sha are one group, a missed wrong build in any event of the group makes every event of it weak, and nothing raises a
// grade. They pin what a wrong build of withGrades would get wrong: a group key that drops the sha, the job or the piece, and a grade
// that is set on the first event of a group only. Each case is a list of events and the strength every proof event reads as, run as
// plain events (withGrades) and again through a real log (appendTrust, then readTrust, also with a torn line in the middle). The
// wiring runs in this process on a throw-away repository with its own temp HOME, so the log goes to <HOME>/.claude/state/ there.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { TRUST_FILE, appendTrust, drawsSecondGrade, readTrust, withGrades } from '../home/tools/board/lib/trust-log.mjs';
import { repoStateDir } from '../home/tools/board/lib/tick-jobs.mjs';
import { cleanEnv } from './clean-env.mjs';
import { makeRepo } from './git-tidy-helpers.mjs';
import { makeTempDir, removeTempDir } from './temp-dir-helpers.mjs';

const JOB = 'job1';
const OTHER_JOB = 'job2';
const PIECE = 'gh-grade';
const OTHER_PIECE = 'gh-other';
// Full shas by their last byte: a byte % 4 other than 0 draws no second breaker, byte 00 draws one (SECOND_GRADE_EVERY is 4).
const SHA_A = `${'a'.repeat(38)}01`;
const SHA_B = `${'b'.repeat(38)}02`;
const SHA_DRAWN = `${'d'.repeat(38)}00`;
const TORN_LINE = '{"v": 1, "at": "2026-01-01T00:00:00.000Z", "kind": "pro';

const STRONG_ALL_CAUGHT = { strength: 'strong', wrong: 3, caught: 3 };
const STRONG_MISSED = { strength: 'strong', wrong: 3, caught: 2 };
const STRONG_SECOND_SET_MISSED = { strength: 'strong', wrong: 3, caught: 3, wrong2: 3, caught2: 2 };
const STRONG_BOTH_SETS = { strength: 'strong', wrong: 3, caught: 3, wrong2: 3, caught2: 3 };
const STRONG_ONE_SET_ONLY = { strength: 'strong', wrong: 3, caught: 3 }; // on a drawn sha the second set is missing
const WEAK_ALL_CAUGHT = { strength: 'weak', wrong: 3, caught: 3 };
const STRONG_NO_COUNTS = { strength: 'strong' }; // written before wrong builds were run
const NO_STRENGTH = {}; // written before strengths were graded

const proof = (job, piece, sha, fields) => ({ kind: 'proof', job, piece, sha, verdict: 'pass', ...fields });
const atA = (fields) => proof(JOB, PIECE, SHA_A, fields);
const atB = (fields) => proof(JOB, PIECE, SHA_B, fields);
const atDrawn = (fields) => proof(JOB, PIECE, SHA_DRAWN, fields);
const NON_PROOF_BETWEEN = [
  { kind: 'proof-start', job: JOB, piece: PIECE, sha: SHA_A, strength: 'strong' }, // of the group's own key, but not a proof
  { kind: 'fix', job: JOB, feature: 'grade', piece: PIECE, found: 'tess' },
];

/** Each case: the events in file order and the strength each `proof` event reads as, in that order. */
const CASES = [
  { name: 'the same job and piece at two shas grade apart: the missed build weakens only its own sha', events: [atA(STRONG_MISSED), atB(STRONG_ALL_CAUGHT)], expected: ['weak', 'strong'] },
  { name: 'the same two shas in the other file order grade apart too', events: [atB(STRONG_ALL_CAUGHT), atA(STRONG_MISSED)], expected: ['strong', 'weak'] },
  { name: 'a drawn sha stays strong with both sets caught beside an undrawn sha that missed a build', events: [atA(STRONG_MISSED), atDrawn(STRONG_BOTH_SETS)], expected: ['weak', 'strong'] },
  { name: 'a drawn sha with both sets caught is not weakened by a missed build at an undrawn sha written after it', events: [atDrawn(STRONG_BOTH_SETS), atA(STRONG_MISSED)], expected: ['strong', 'weak'] },
  { name: 'a drawn sha with one set only is weak beside an undrawn sha that is strong', events: [atDrawn(STRONG_ONE_SET_ONLY), atB(STRONG_ALL_CAUGHT)], expected: ['weak', 'strong'] },
  { name: 'the same piece and sha in two jobs grade apart: the missed build weakens only its own job', events: [proof(JOB, PIECE, SHA_A, STRONG_MISSED), proof(OTHER_JOB, PIECE, SHA_A, STRONG_ALL_CAUGHT)], expected: ['weak', 'strong'] },
  { name: 'the same two jobs in the other file order grade apart too', events: [proof(OTHER_JOB, PIECE, SHA_A, STRONG_ALL_CAUGHT), proof(JOB, PIECE, SHA_A, STRONG_MISSED)], expected: ['strong', 'weak'] },
  { name: 'two pieces of one job at one sha grade apart', events: [proof(JOB, PIECE, SHA_A, STRONG_MISSED), proof(JOB, OTHER_PIECE, SHA_A, STRONG_ALL_CAUGHT)], expected: ['weak', 'strong'] },
  { name: 'two strong proofs of one key are both strong', events: [atA(STRONG_ALL_CAUGHT), atA(STRONG_ALL_CAUGHT)], expected: ['strong', 'strong'] },
  { name: 'a later missed build weakens the earlier strong proof of its key too', events: [atA(STRONG_ALL_CAUGHT), atA(STRONG_MISSED)], expected: ['weak', 'weak'] },
  { name: 'a later missed second set weakens every event of its key', events: [atA(STRONG_ALL_CAUGHT), atA(STRONG_SECOND_SET_MISSED)], expected: ['weak', 'weak'] },
  { name: 'a missed build in the middle of three events weakens all three', events: [atA(STRONG_ALL_CAUGHT), atA(STRONG_MISSED), atA(STRONG_ALL_CAUGHT)], expected: ['weak', 'weak', 'weak'] },
  { name: 'a missed build in the last of three events weakens all three', events: [atA(STRONG_ALL_CAUGHT), atA(STRONG_ALL_CAUGHT), atA(STRONG_MISSED)], expected: ['weak', 'weak', 'weak'] },
  { name: 'a first proof written weak is not raised by a later strong one', events: [atA(WEAK_ALL_CAUGHT), atA(STRONG_ALL_CAUGHT)], expected: ['weak', 'weak'] },
  { name: 'a first strong proof without counts is not raised by a later strong one: both read old', events: [atA(STRONG_NO_COUNTS), atA(STRONG_ALL_CAUGHT)], expected: ['old', 'old'] },
  { name: 'three events whose first is old all read old', events: [atA(STRONG_NO_COUNTS), atA(STRONG_NO_COUNTS), atA(STRONG_ALL_CAUGHT)], expected: ['old', 'old', 'old'] },
  { name: 'a first proof with no strength leaves every event of its key ungraded', events: [atA(NO_STRENGTH), atA(STRONG_ALL_CAUGHT)], expected: [null, null] },
  { name: 'a first proof with no strength stays ungraded even when a later one missed a build', events: [atA(NO_STRENGTH), atA(STRONG_MISSED)], expected: [null, null] },
  { name: 'events of one key apart in the file, with other keys and non-proof events between, are graded together', events: [
    atA(STRONG_ALL_CAUGHT), NON_PROOF_BETWEEN[0], atB(STRONG_ALL_CAUGHT), NON_PROOF_BETWEEN[1], proof(OTHER_JOB, PIECE, SHA_A, STRONG_ALL_CAUGHT), atA(STRONG_MISSED),
  ], expected: ['weak', 'strong', 'strong', 'weak'] },
  { name: 'events of one key apart in the file stay strong when none missed a build', events: [
    atA(STRONG_ALL_CAUGHT), NON_PROOF_BETWEEN[0], atB(STRONG_MISSED), NON_PROOF_BETWEEN[1], atA(STRONG_ALL_CAUGHT),
  ], expected: ['strong', 'weak', 'strong'] },
];

const strengthsOfProofs = (events) => events.filter((event) => event.kind === 'proof').map((event) => event.strength);

/** Case 4: a proof event keeps its written strength as `graded`, and every other event is left as written. */
function assertGradedAndRestUntouched(written, read) {
  assert.equal(read.length, written.length);
  written.forEach((was, at) => {
    const now = read[at];
    if (was.kind === 'proof') {
      assert.equal(now.graded, was.strength, `graded of event ${at}`);
    } else {
      assert.equal(Object.hasOwn(now, 'graded'), false, `a ${was.kind} event gets no graded (event ${at})`);
      assert.equal(now.strength, was.strength, `strength of the ${was.kind} event ${at}`);
    }
  });
}

test('the shas the cases use are undrawn or drawn as their names say', () => {
  assert.equal(drawsSecondGrade(SHA_A), false);
  assert.equal(drawsSecondGrade(SHA_B), false);
  assert.equal(drawsSecondGrade(SHA_DRAWN), true);
});

for (const { name, events, expected } of CASES) {
  test(`withGrades: ${name}`, () => {
    const read = withGrades(structuredClone(events));
    assert.deepEqual(strengthsOfProofs(read), expected);
    assertGradedAndRestUntouched(events, read);
  });
}

test('withGrades returns the array it was given and changes its events in place', () => {
  const events = [atA(STRONG_MISSED), atA(STRONG_ALL_CAUGHT)];
  const [first, second] = events;
  assert.equal(withGrades(events), events);
  assert.equal(events[0], first);
  assert.equal(events[1], second);
  assert.deepEqual(events.map((event) => event.strength), ['weak', 'weak']);
});

test('withGrades keeps the written strength as graded when the strength reads old, weak or ungraded', () => {
  const events = withGrades([
    atA(STRONG_NO_COUNTS), // old
    atB(WEAK_ALL_CAUGHT), // weak
    atDrawn(STRONG_ONE_SET_ONLY), // weak: the second set is missing
    proof(OTHER_JOB, PIECE, SHA_A, NO_STRENGTH), // ungraded
  ]);
  assert.deepEqual(events.map((event) => event.graded), ['strong', 'weak', 'strong', undefined]);
  assert.deepEqual(events.map((event) => event.strength), ['old', 'weak', 'weak', null]);
});

/** A scratch repository, its own HOME, and the env the board's library gets; the folders go when the test ends. */
function scratch(t) {
  const repo = makeRepo();
  const home = makeTempDir('board-trust-grade-home-');
  t.after(() => {
    removeTempDir(home);
    removeTempDir(dirname(repo));
  });
  return { repo, env: cleanEnv({ HOME: home, USERPROFILE: home }) };
}

/** Appends `events` to the scratch repository's log; a torn line goes in after the event at `tornAfter`, when given. */
function writeLog({ repo, env }, events, tornAfter = null) {
  events.forEach((event, at) => {
    assert.equal(appendTrust(repo, event, env), true, `event ${at} was written`);
    if (at === tornAfter) appendFileSync(join(repoStateDir(repo, env), TRUST_FILE), TORN_LINE);
  });
}

for (const { name, events, expected } of CASES) {
  test(`readTrust: ${name}`, (t) => {
    const ctx = scratch(t);
    writeLog(ctx, events);
    const { events: read, unreadable } = readTrust(ctx.repo, ctx.env);
    assert.equal(unreadable, 0);
    assert.deepEqual(strengthsOfProofs(read), expected);
    assertGradedAndRestUntouched(events, read);
  });

  test(`readTrust with a torn line in the middle of the log: ${name}`, (t) => {
    const ctx = scratch(t);
    writeLog(ctx, events, Math.floor(events.length / 2) - 1); // every case has two events or more, so the torn line is never last
    const { events: read, unreadable } = readTrust(ctx.repo, ctx.env);
    assert.equal(unreadable, 1);
    assert.deepEqual(strengthsOfProofs(read), expected);
    assertGradedAndRestUntouched(events, read);
  });
}
