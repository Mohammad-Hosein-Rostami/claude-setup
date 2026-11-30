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
const SHA_DRAWN_04 = `${'e'.repeat(38)}04`; // 4 is a multiple of 4, not of 8
const SHA_DRAWN_0C = `${'f'.repeat(38)}0c`; // 12 is a multiple of 4, not of 8
const SHA_UNDRAWN_05 = `${'c'.repeat(38)}05`;
const SHA_UPPER = `${'A'.repeat(38)}AC`; // the last byte 0xAC = 172 would draw, but an uppercase sha is not a full lowercase one
const TORN_LINE = '{"v": 1, "at": "2026-01-01T00:00:00.000Z", "kind": "pro';

const STRONG_ALL_CAUGHT = { strength: 'strong', wrong: 3, caught: 3 };
const STRONG_MISSED = { strength: 'strong', wrong: 3, caught: 2 };
const STRONG_SECOND_SET_MISSED = { strength: 'strong', wrong: 3, caught: 3, wrong2: 3, caught2: 2 };
const STRONG_BOTH_SETS = { strength: 'strong', wrong: 3, caught: 3, wrong2: 3, caught2: 3 };
const STRONG_ONE_SET_ONLY = { strength: 'strong', wrong: 3, caught: 3 }; // on a drawn sha the second set is missing
const WEAK_ALL_CAUGHT = { strength: 'weak', wrong: 3, caught: 3 };
const STRONG_NO_COUNTS = { strength: 'strong' }; // written before wrong builds were run
const STRONG_TWO_CAUGHT = { strength: 'strong', wrong: 2, caught: 2 }; // below MIN_WRONG_BUILDS
const STRONG_NONE_SHOWN = { strength: 'strong', wrong: 0, caught: 0 };
const STRONG_SECOND_SET_ZERO = { strength: 'strong', wrong: 3, caught: 3, wrong2: 0 }; // 0 is a count, and caught2 is missing
const WEAK_NO_COUNTS = { strength: 'weak' };
const NO_STRENGTH = {}; // written before strengths were graded

const proof = (job, piece, sha, fields) => ({ kind: 'proof', job, piece, sha, verdict: 'pass', ...fields });
const atA = (fields) => proof(JOB, PIECE, SHA_A, fields);
const atB = (fields) => proof(JOB, PIECE, SHA_B, fields);
const atDrawn = (fields) => proof(JOB, PIECE, SHA_DRAWN, fields);
const atSha = (sha, fields) => proof(JOB, PIECE, sha, fields);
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
  { name: 'a single strong proof with 3 wrong builds all caught is strong', events: [atA(STRONG_ALL_CAUGHT)], expected: ['strong'] },
  { name: 'a strong proof with only 2 wrong builds shown is weak', events: [atA(STRONG_TWO_CAUGHT)], expected: ['weak'] },
  { name: 'a later event written weak without counts does not lower a strong first proof', events: [atA(STRONG_ALL_CAUGHT), atA(WEAK_NO_COUNTS)], expected: ['strong', 'strong'] },
  { name: 'on a drawn sha the first proof lacking the second set is weak though a later one has it', events: [atDrawn(STRONG_ONE_SET_ONLY), atDrawn(STRONG_BOTH_SETS)], expected: ['weak', 'weak'] },
  { name: 'a first proof with 2 wrong builds is weak though a later one shows 3', events: [atA(STRONG_TWO_CAUGHT), atA(STRONG_ALL_CAUGHT)], expected: ['weak', 'weak'] },
  { name: 'a strong proof with 0 wrong builds shown is weak: 0 is a count', events: [atA(STRONG_NONE_SHOWN)], expected: ['weak'] },
  { name: 'a strong proof with a negative wrong count reads old', events: [atA({ strength: 'strong', wrong: -1, caught: -1 })], expected: ['old'] },
  { name: 'a strong proof with a fractional wrong count reads old', events: [atA({ strength: 'strong', wrong: 3.5, caught: 3.5 })], expected: ['old'] },
  { name: 'a strong proof with a text wrong count reads old', events: [atA({ strength: 'strong', wrong: '3', caught: '3' })], expected: ['old'] },
  { name: 'a second set of 0 wrong builds with no caught2 is a missed build on an undrawn sha', events: [atA(STRONG_SECOND_SET_ZERO)], expected: ['weak'] },
  { name: 'a strong proof with caught but no wrong count reads old, not weak', events: [atA({ strength: 'strong', caught: 2 })], expected: ['old'] },
  { name: 'a strong proof with caught 0 and no wrong count reads old, not weak', events: [atA({ strength: 'strong', caught: 0 })], expected: ['old'] },
  { name: 'a sha ending 04 draws a second grade: one set only is weak', events: [atSha(SHA_DRAWN_04, STRONG_ONE_SET_ONLY)], expected: ['weak'] },
  { name: 'a sha ending 04 draws a second grade: both sets caught is strong', events: [atSha(SHA_DRAWN_04, STRONG_BOTH_SETS)], expected: ['strong'] },
  { name: 'a sha ending 0c draws a second grade: one set only is weak', events: [atSha(SHA_DRAWN_0C, STRONG_ONE_SET_ONLY)], expected: ['weak'] },
  { name: 'a sha ending 05 draws no second grade: one set only is strong', events: [atSha(SHA_UNDRAWN_05, STRONG_ONE_SET_ONLY)], expected: ['strong'] },
  { name: 'an uppercase sha draws no second grade even when its last byte would: one set only is strong', events: [atSha(SHA_UPPER, STRONG_ONE_SET_ONLY)], expected: ['strong'] },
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
  assert.equal(drawsSecondGrade(SHA_UNDRAWN_05), false);
  assert.equal(drawsSecondGrade(SHA_DRAWN), true);
  assert.equal(drawsSecondGrade(SHA_DRAWN_04), true);
  assert.equal(drawsSecondGrade(SHA_DRAWN_0C), true);
});

test('drawsSecondGrade draws every fourth last byte: 00, 04, 08 and 0c, and not 01, 02, 03 or 05', () => {
  const lastBytes = ['00', '01', '02', '03', '04', '05', '08', '0c', '0d', 'ac', 'fc', 'ff'];
  const drawn = lastBytes.filter((byte) => drawsSecondGrade(`${'1'.repeat(38)}${byte}`));
  assert.deepEqual(drawn, ['00', '04', '08', '0c', 'ac', 'fc']);
});

test('drawsSecondGrade is false for anything but a full lowercase 40-hex sha, whatever its last byte', () => {
  assert.equal(drawsSecondGrade(`${'1'.repeat(37)}00`), false, '39 chars');
  assert.equal(drawsSecondGrade(`${'1'.repeat(39)}00`), false, '41 chars');
  assert.equal(drawsSecondGrade(SHA_UPPER), false, 'uppercase hex ending 0xAC');
  assert.equal(drawsSecondGrade(`${'g'.repeat(38)}00`), false, 'not hex');
  assert.equal(drawsSecondGrade(undefined), false);
  assert.equal(drawsSecondGrade(0), false);
  assert.equal(drawsSecondGrade(null), false);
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
    writeLog(ctx, events, Math.max(0, Math.floor(events.length / 2) - 1)); // after the middle event; a one-event case gets it after that event
    const { events: read, unreadable } = readTrust(ctx.repo, ctx.env);
    assert.equal(unreadable, 1);
    assert.deepEqual(strengthsOfProofs(read), expected);
    assertGradedAndRestUntouched(events, read);
  });
}
