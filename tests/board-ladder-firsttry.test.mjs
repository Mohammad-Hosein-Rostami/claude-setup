// Tests of the first-proof rule of the ladder (home/tools/board/lib/ladder-facts.mjs verdictOf and firstProofs; plan grade-honest
// gh-firsttry): a first proof that failed at ANY land of an attempt fails it, a later re-land that passes does not clear it, and a
// land with no proof result yet is `open`, never `fail`. The cases call the real functions in-process with hand-built attempt facts
// and proof maps (keyed by job, piece and sha, as firstProofs builds them); nothing reads the trust log, the ledger or a repo.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SETTLE_MS, firstProofs, verdictOf } from '../home/tools/board/lib/ladder-facts.mjs';

const SHA_X = 'a1'.repeat(20);
const SHA_Y = 'b2'.repeat(20);
const FIRST_AT = '2030-01-09T00:00:00.000Z';
const SECOND_AT = '2030-01-09T12:00:00.000Z';
const HOUR_MS = 3600000;
const NOW = Date.parse(SECOND_AT) + HOUR_MS;
const SETTLES_IN_MS = SETTLE_MS - HOUR_MS; // the newest land is one hour old at NOW
const FAIL = { verdict: 'fail', strength: 'strong' };
const PASS_STRONG = { verdict: 'pass', strength: 'strong' };
const PASS_WEAK = { verdict: 'pass', strength: 'weak' };
const PASS_UNGRADED = { verdict: 'pass', strength: null };
const VACUOUS = { verdict: 'vacuous', strength: 'strong' };

const piece = (job, id, hasProof = true) => ({ job, id, branch: `${job}/${id}`, hasProof });
// ladderFacts hands verdictOf pieces already placed by piecesAt: a piece that never landed has landedTo null.
const unlandedPiece = (job, id) => ({ ...piece(job, id), landedTo: null });
const land = (job, id, to, at) => ({ job, piece: id, to, at });
const proofKey = (job, id, sha) => JSON.stringify([job, id, sha]);
const proofsOf = (...entries) => new Map(entries.map(([job, id, sha, result]) => [proofKey(job, id, sha), result]));
const attemptOf = ({ pieces, lands, next = null, piecesUnknown = false }) => ({ next, pieces, lands, piecesUnknown });
const verdict = (facts, proofs) => verdictOf(attemptOf(facts), proofs, NOW);

/** One piece `p` of job `j` landed at X, then re-landed at Y. */
const reland = { pieces: [piece('j', 'p')], lands: [land('j', 'p', SHA_X, FIRST_AT), land('j', 'p', SHA_Y, SECOND_AT)] };

test('a first proof that failed at the first land fails the attempt although the re-land passed strong', () => {
  assert.deepEqual(verdict(reland, proofsOf(['j', 'p', SHA_X, FAIL], ['j', 'p', SHA_Y, PASS_STRONG])), { verdict: 'fail' });
});

test('a first proof that failed at the re-land fails the attempt although the first land passed strong', () => {
  assert.deepEqual(verdict(reland, proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['j', 'p', SHA_Y, FAIL])), { verdict: 'fail' });
});

test('the first-proof failure fails the attempt whatever the order of its lands array', () => {
  const newestFirst = { ...reland, lands: [...reland.lands].reverse() };
  assert.deepEqual(verdict(newestFirst, proofsOf(['j', 'p', SHA_X, FAIL], ['j', 'p', SHA_Y, PASS_STRONG])), { verdict: 'fail' });
});

test('a piece landed twice with a strong pass at both lands passes', () => {
  const proofs = proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['j', 'p', SHA_Y, PASS_STRONG]);
  assert.deepEqual(verdict(reland, proofs), { verdict: 'pass', settlesInMs: SETTLES_IN_MS });
});

test('a piece landed once with a strong pass passes', () => {
  const once = { pieces: [piece('j', 'p')], lands: [land('j', 'p', SHA_X, SECOND_AT)] };
  assert.deepEqual(verdict(once, proofsOf(['j', 'p', SHA_X, PASS_STRONG])), { verdict: 'pass', settlesInMs: SETTLES_IN_MS });
});

test('a re-land with no proof result yet is open with "proof not run yet", not fail', () => {
  const proofs = proofsOf(['j', 'p', SHA_X, PASS_STRONG]);
  assert.deepEqual(verdict(reland, proofs), { verdict: 'open', openReason: 'proof not run yet' });
});

test('a re-land whose first proof event is unreadable (a null result) is open with "proof not run yet", not fail', () => {
  const proofs = proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['j', 'p', SHA_Y, null]);
  assert.deepEqual(verdict(reland, proofs), { verdict: 'open', openReason: 'proof not run yet' });
});

test('a landed piece with no proof planned and no result is unproved, not fail and not open', () => {
  const noProof = { pieces: [piece('j', 'p', false)], lands: [land('j', 'p', SHA_X, SECOND_AT)] };
  assert.deepEqual(verdict(noProof, proofsOf()), { verdict: 'unproved', settlesInMs: SETTLES_IN_MS });
});

test('a vacuous first proof at the re-land makes the attempt unproved, not fail', () => {
  const proofs = proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['j', 'p', SHA_Y, VACUOUS]);
  assert.deepEqual(verdict(reland, proofs), { verdict: 'unproved', settlesInMs: SETTLES_IN_MS });
});

test('a weak pass at the re-land makes the attempt unproved, not pass', () => {
  const proofs = proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['j', 'p', SHA_Y, PASS_WEAK]);
  assert.deepEqual(verdict(reland, proofs), { verdict: 'unproved', settlesInMs: SETTLES_IN_MS });
});

test('an ungraded pass at the re-land makes the attempt unproved, not pass', () => {
  const proofs = proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['j', 'p', SHA_Y, PASS_UNGRADED]);
  assert.deepEqual(verdict(reland, proofs), { verdict: 'unproved', settlesInMs: SETTLES_IN_MS });
});

test('a failed first proof fails the attempt although the re-land has no result yet (fail wins over open)', () => {
  assert.deepEqual(verdict(reland, proofsOf(['j', 'p', SHA_X, FAIL])), { verdict: 'fail' });
});

test('a failed first proof fails the attempt although another piece has not landed (fail wins over "not all landed")', () => {
  const twoPieces = { pieces: [piece('j', 'p'), unlandedPiece('j', 'q')], lands: [land('j', 'p', SHA_X, FIRST_AT)] };
  assert.deepEqual(verdict(twoPieces, proofsOf(['j', 'p', SHA_X, FAIL])), { verdict: 'fail' });
  assert.deepEqual(verdict(twoPieces, proofsOf(['j', 'p', SHA_X, PASS_STRONG])), { verdict: 'open', openReason: 'not all landed' });
});

test('a failed first proof fails the attempt although its pieces are unknown (fail wins over "pieces unknown")', () => {
  const unknown = { ...reland, piecesUnknown: true };
  assert.deepEqual(verdict(unknown, proofsOf(['j', 'p', SHA_X, FAIL], ['j', 'p', SHA_Y, PASS_STRONG])), { verdict: 'fail' });
  assert.deepEqual(verdict(unknown, proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['j', 'p', SHA_Y, PASS_STRONG])),
    { verdict: 'open', openReason: 'pieces unknown' });
});

test('a failed first proof fails the attempt whatever its grade: strong, weak or ungraded', () => {
  const once = { pieces: [piece('j', 'p')], lands: [land('j', 'p', SHA_X, SECOND_AT)] };
  for (const strength of ['strong', 'weak', null]) {
    assert.deepEqual(verdict(once, proofsOf(['j', 'p', SHA_X, { verdict: 'fail', strength }])), { verdict: 'fail' }, String(strength));
  }
});

test('a weak failed first proof at the re-land fails the attempt although the first land passed strong', () => {
  const proofs = proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['j', 'p', SHA_Y, { verdict: 'fail', strength: 'weak' }]);
  assert.deepEqual(verdict(reland, proofs), { verdict: 'fail' });
});

test('a failed first proof fails the attempt although no piece is known to be landed (not open "pieces unknown")', () => {
  const noPieces = { pieces: [], piecesUnknown: true, lands: [land('j', 'p', SHA_X, SECOND_AT)] };
  assert.deepEqual(verdict(noPieces, proofsOf(['j', 'p', SHA_X, { verdict: 'fail', strength: null }])), { verdict: 'fail' });
});

test('a failed first proof of a fix piece of another job fails the attempt, whichever land comes first', () => {
  const pieces = [piece('j', 'p'), piece('k', 'q')];
  const proofs = proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['k', 'q', SHA_Y, FAIL]);
  assert.deepEqual(verdict({ pieces, lands: [land('j', 'p', SHA_X, FIRST_AT), land('k', 'q', SHA_Y, SECOND_AT)] }, proofs), { verdict: 'fail' });
  assert.deepEqual(verdict({ pieces, lands: [land('k', 'q', SHA_Y, FIRST_AT), land('j', 'p', SHA_X, SECOND_AT)] }, proofs), { verdict: 'fail' });
});

test('the same piece id in two jobs: the failed first proof of the second job fails the attempt', () => {
  const sameId = { pieces: [piece('j', 'p'), piece('k', 'p')], lands: [land('j', 'p', SHA_X, FIRST_AT), land('k', 'p', SHA_Y, SECOND_AT)] };
  assert.deepEqual(verdict(sameId, proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['k', 'p', SHA_Y, FAIL])), { verdict: 'fail' });
});

test('a failed proof of the same piece id and sha under another job than the land fails no one', () => {
  const sameId = { pieces: [piece('j', 'p'), piece('k', 'p')], lands: [land('j', 'p', SHA_X, FIRST_AT), land('k', 'p', SHA_Y, SECOND_AT)] };
  const proofs = proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['j', 'p', SHA_Y, FAIL], ['k', 'p', SHA_Y, PASS_STRONG]);
  assert.deepEqual(verdict(sameId, proofs), { verdict: 'pass', settlesInMs: SETTLES_IN_MS });
});

test('a failed proof of the same job and piece at another sha than the land fails no one', () => {
  const once = { pieces: [piece('j', 'p')], lands: [land('j', 'p', SHA_X, SECOND_AT)] };
  assert.deepEqual(verdict(once, proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['j', 'p', SHA_Y, FAIL])),
    { verdict: 'pass', settlesInMs: SETTLES_IN_MS });
});

test('a failed proof of the same job and sha under another piece id than the land fails no one', () => {
  const once = { pieces: [piece('j', 'p')], lands: [land('j', 'p', SHA_X, SECOND_AT)] };
  assert.deepEqual(verdict(once, proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['j', 'q', SHA_X, FAIL])),
    { verdict: 'pass', settlesInMs: SETTLES_IN_MS });
});

test('a move to layer 2 from the entry stage is a bounce, whatever the proofs or lands say', () => {
  const failing = proofsOf(['j', 'p', SHA_X, FAIL], ['j', 'p', SHA_Y, FAIL]);
  assert.deepEqual(verdict({ ...reland, next: { stage: 'entry', found: null } }, failing), { verdict: 'bounce', owner: false });
  assert.deepEqual(verdict({ pieces: [], lands: [], next: { stage: 'entry', found: 'codex' } }, proofsOf()), { verdict: 'bounce', owner: false });
});

test('a move from any later stage is a fail, flagged for the owner only when the owner or the spot check found the defect', () => {
  const passing = proofsOf(['j', 'p', SHA_X, PASS_STRONG], ['j', 'p', SHA_Y, PASS_STRONG]);
  const moved = (stage, found) => verdict({ ...reland, next: { stage, found } }, passing);
  assert.deepEqual(moved('built', null), { verdict: 'fail', owner: false });
  assert.deepEqual(moved('built', 'tess'), { verdict: 'fail', owner: false });
  assert.deepEqual(moved('built', 'owner'), { verdict: 'fail', owner: true });
  assert.deepEqual(moved('landed', 'spot'), { verdict: 'fail', owner: true });
});

test('firstProofs keeps the first proof event of each job, piece and sha, so a later rerun never replaces it', () => {
  const proofEvent = (sha, verdictName, strength) => ({ kind: 'proof', job: 'j', piece: 'p', sha, verdict: verdictName, strength });
  const events = [
    proofEvent(SHA_X, 'fail', 'strong'),
    proofEvent(SHA_X, 'pass', 'strong'),
    proofEvent(SHA_Y, 'pass', 'strong'),
    proofEvent(SHA_Y, 'fail', 'strong'),
  ];
  const proofs = firstProofs(events);
  assert.deepEqual(proofs.get(proofKey('j', 'p', SHA_X)), FAIL);
  assert.deepEqual(proofs.get(proofKey('j', 'p', SHA_Y)), PASS_STRONG);
  assert.deepEqual(verdict(reland, proofs), { verdict: 'fail' });
});

test('firstProofs: a later passing rerun at the failing land leaves the attempt failed, a later failing rerun at a passing land leaves it passed', () => {
  const proofEvent = (sha, verdictName) => ({ kind: 'proof', job: 'j', piece: 'p', sha, verdict: verdictName, strength: 'strong' });
  const failedThenPassedAtY = firstProofs([proofEvent(SHA_X, 'pass'), proofEvent(SHA_Y, 'fail'), proofEvent(SHA_Y, 'pass')]);
  assert.deepEqual(verdict(reland, failedThenPassedAtY), { verdict: 'fail' });
  const passedThenFailedAtY = firstProofs([proofEvent(SHA_X, 'pass'), proofEvent(SHA_Y, 'pass'), proofEvent(SHA_Y, 'fail')]);
  assert.deepEqual(verdict(reland, passedThenFailedAtY), { verdict: 'pass', settlesInMs: SETTLES_IN_MS });
});

test('firstProofs: an unreadable first event stays null (the land is open) even when a later event is readable', () => {
  const events = [
    { kind: 'proof', job: 'j', piece: 'p', sha: SHA_X, verdict: 'pass', strength: 'strong' },
    { kind: 'proof', job: 'j', piece: 'p', sha: SHA_Y, verdict: 'maybe', strength: 'strong' },
    { kind: 'proof', job: 'j', piece: 'p', sha: SHA_Y, verdict: 'pass', strength: 'strong' },
  ];
  const proofs = firstProofs(events);
  assert.equal(proofs.get(proofKey('j', 'p', SHA_Y)), null);
  assert.deepEqual(verdict(reland, proofs), { verdict: 'open', openReason: 'proof not run yet' });
});

test('firstProofs reads an unknown strength as ungraded and skips events that are no proof or lack a job, piece or sha', () => {
  const events = [
    { kind: 'proof-start', job: 'j', piece: 'p', sha: SHA_X, verdict: 'fail', strength: 'strong' },
    { kind: 'proof', piece: 'p', sha: SHA_X, verdict: 'fail', strength: 'strong' },
    { kind: 'proof', job: 'j', sha: SHA_X, verdict: 'fail', strength: 'strong' },
    { kind: 'proof', job: 'j', piece: 'p', verdict: 'fail', strength: 'strong' },
    { kind: 'proof', job: 'j', piece: 'p', sha: SHA_Y, verdict: 'pass', strength: 'old' },
  ];
  const proofs = firstProofs(events);
  assert.deepEqual([...proofs.keys()], [proofKey('j', 'p', SHA_Y)]);
  assert.deepEqual(proofs.get(proofKey('j', 'p', SHA_Y)), PASS_UNGRADED);
});
