// Purpose: browser-free tests for the random proof of `run --random-proof` (lib/random-proof.mjs) and for the two places that read its
// result: reuseVerdict (lib/inputs.mjs) and isInputsFile (lib/reuse.mjs). The rule they defend: random reads (RANDOM_READS) are ignored for
// reuse only when a `--random-proof` run rendered the state twice with every capture identical (`randomSame` exactly the boolean true); a
// clock or date read always forces a render. The `w2`..`w7` prefixes name the rows of the proof table that an earlier check missed.
// Exports: none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { RANDOM_READS } from '../lib/clock-probe.mjs';
import { reuseVerdict } from '../lib/inputs.mjs';
import { provenUnderRandom, randomOnly, randomProofLine, wholeStates, writeRandomProof } from '../lib/random-proof.mjs';
import { isInputsFile } from '../lib/reuse.mjs';
import { isolateEach } from './isolated-env.mjs';

const root = isolateEach('random-proof');

const MATH_RANDOM = 'Math.random';
const RANDOM_UUID = 'crypto.randomUUID';
const CLOCK_READ = 'Date.now';
const PROBE_NOT_INSTALLED = 'probe not installed';
const WIDTHS = [320, 768];
const FRAME_WIDTH = 300; // the width of a compare (`states`) row's key: the Figma frame's, not one of the state's widths
const FIGMA = { file: 'FILE', node: '1:1' };
const DIFFERENT = 'changed';

// ---- the ledgers of a run and of its self-test ---------------------------------------------------------------------------------------

const STATE = { index: 0, surface: 's', state: 'a', widths: WIDTHS };
const FIGMA_STATE = { ...STATE, figma: FIGMA };

const keyAt = (state, width) => `${state.surface} / ${state.state} / default @${width}`;
const shaAt = (width) => `sha-${width}`;

/** One responsive capture row per width of the state, the same bytes, no findings and no page errors; `extra` overrides row fields. */
const captureRows = (state, extra = {}) => (state.widths ?? []).map((width) => ({ key: keyAt(state, width), sha256: shaAt(width), findings: [], pageErrors: [], ...extra }));

/** The compare row of a figma state. */
const compareRow = (state, extra = {}) => ({ key: keyAt(state, FRAME_WIDTH), surface: state.surface, state: state.state, sha256: 'sha-compare', pixels: 0, drift: 0, rows: 0, ...extra });

const ledger = ({ captures = [], states = [] } = {}) => ({ captures, states });

/** provenUnderRandom for STATE with identical ledgers and the same random read; `overrides` changes one fact. */
const proven = (overrides = {}) => provenUnderRandom({
  state: STATE,
  first: ledger({ captures: captureRows(STATE) }),
  second: ledger({ captures: captureRows(STATE) }),
  reads: [MATH_RANDOM],
  secondReads: [MATH_RANDOM],
  ...overrides,
});

/** provenUnderRandom for FIGMA_STATE: its widths and its compare row, identical in both ledgers unless `overrides` says otherwise. */
const provenWithFigma = (overrides = {}) => proven({
  state: FIGMA_STATE,
  first: ledger({ captures: captureRows(FIGMA_STATE), states: [compareRow(FIGMA_STATE)] }),
  second: ledger({ captures: captureRows(FIGMA_STATE), states: [compareRow(FIGMA_STATE)] }),
  ...overrides,
});

// ---- RANDOM_READS and randomOnly -----------------------------------------------------------------------------------------------------

test('RANDOM_READS names exactly the three random sources and is frozen', () => {
  assert.deepEqual([...RANDOM_READS], [MATH_RANDOM, 'crypto.getRandomValues', RANDOM_UUID]);
  assert.ok(Object.isFrozen(RANDOM_READS));
});

test('randomOnly is true for each random source alone and for all of them together', () => {
  for (const read of RANDOM_READS) assert.equal(randomOnly([read]), true, read);
  assert.equal(randomOnly([...RANDOM_READS]), true);
});

test('randomOnly is false for no reads, for a clock read, for a clock read among random ones and for the probe failing', () => {
  assert.equal(randomOnly([]), false, 'no reads');
  assert.equal(randomOnly([CLOCK_READ]), false, 'a clock read');
  assert.equal(randomOnly([MATH_RANDOM, CLOCK_READ]), false, 'a clock read among random reads');
  assert.equal(randomOnly([PROBE_NOT_INSTALLED]), false, 'the probe failing counts as a clock read');
});

test('randomOnly is false for a value that is not a list', () => {
  for (const reads of [undefined, null, MATH_RANDOM, { length: 1, 0: MATH_RANDOM }]) assert.equal(randomOnly(reads), false, JSON.stringify(reads));
});

// ---- provenUnderRandom: the proof itself ---------------------------------------------------------------------------------------------

test('provenUnderRandom proves a state whose two renders read the same random source and captured the same bytes at every width', () => {
  assert.equal(proven(), true);
});

test('provenUnderRandom proves a state with a figma part when its compare row is also the same in both ledgers', () => {
  assert.equal(provenWithFigma(), true);
});

test('provenUnderRandom proves a figma-only state with no widths', () => {
  const state = { ...FIGMA_STATE, widths: undefined };
  const rows = ledger({ states: [compareRow(state)] });
  assert.equal(proven({ state, first: rows, second: rows }), true);
});

test('provenUnderRandom does not prove a state when one capture has other bytes in the second ledger', () => {
  const second = ledger({ captures: captureRows(STATE).map((row, index) => (index === 0 ? { ...row, sha256: DIFFERENT } : row)) });
  assert.equal(proven({ second }), false);
});

test('provenUnderRandom does not prove a state when the second ledger lacks the capture of one width', () => {
  assert.equal(proven({ second: ledger({ captures: captureRows({ ...STATE, widths: [WIDTHS[0]] }) }) }), false);
});

test('provenUnderRandom does not prove a state when the first ledger lacks the capture of one width', () => {
  assert.equal(proven({ first: ledger({ captures: captureRows({ ...STATE, widths: [WIDTHS[0]] }) }) }), false);
});

test('provenUnderRandom does not prove a state whose captures have a null sha256 in both ledgers', () => {
  const unreadable = ledger({ captures: captureRows(STATE, { sha256: null }) });
  assert.equal(proven({ first: unreadable, second: unreadable }), false);
});

test('provenUnderRandom does not prove a state without a first or a second ledger', () => {
  assert.equal(proven({ first: null }), false, 'no first ledger');
  assert.equal(proven({ second: null }), false, 'no second ledger');
});

test('provenUnderRandom does not prove a state when a finding differs between the two renders', () => {
  const second = ledger({ captures: captureRows(STATE, { findings: [{ check: 'overflow', element: 'body' }] }) });
  assert.equal(proven({ second }), false);
});

test('provenUnderRandom does not prove a figma state whose second compare row has other pixels', () => {
  const second = ledger({ captures: captureRows(FIGMA_STATE), states: [compareRow(FIGMA_STATE, { pixels: 3 })] });
  assert.equal(provenWithFigma({ second }), false);
});

test('provenUnderRandom does not prove a figma state whose second ledger has no compare row', () => {
  assert.equal(provenWithFigma({ second: ledger({ captures: captureRows(FIGMA_STATE) }) }), false);
});

test('provenUnderRandom does not prove a figma state whose first ledger has only the compare row of another state', () => {
  const otherState = compareRow({ ...FIGMA_STATE, state: 'other' });
  assert.equal(provenWithFigma({ first: ledger({ captures: captureRows(FIGMA_STATE), states: [otherState] }) }), false);
});

// ---- the rows the earlier proof missed: w3, w4, w5 ------------------------------------------------------------------------------------

test('w3: provenUnderRandom does not prove a state whose second render has a page error the first did not', () => {
  const second = ledger({ captures: captureRows(STATE, { pageErrors: ['boom'] }) });
  assert.equal(proven({ second }), false);
});

test('w3: provenUnderRandom does not prove a state whose first render has a page error the second did not', () => {
  const first = ledger({ captures: captureRows(STATE, { pageErrors: ['boom'] }) });
  assert.equal(proven({ first }), false);
});

test('w3: provenUnderRandom proves a state whose two renders have the same page error', () => {
  const both = ledger({ captures: captureRows(STATE, { pageErrors: ['boom'] }) });
  assert.equal(proven({ first: both, second: both }), true);
});

test('w4: provenUnderRandom does not prove a state whose second render lost one of its random reads', () => {
  assert.equal(proven({ reads: [MATH_RANDOM, RANDOM_UUID], secondReads: [MATH_RANDOM] }), false);
});

test('w4: provenUnderRandom does not prove a state whose second render read a random source the first did not', () => {
  assert.equal(proven({ reads: [MATH_RANDOM], secondReads: [MATH_RANDOM, RANDOM_UUID] }), false);
});

test('w4: provenUnderRandom proves a state whose two renders read the same random sources in another order', () => {
  assert.equal(proven({ reads: [MATH_RANDOM, RANDOM_UUID], secondReads: [RANDOM_UUID, MATH_RANDOM] }), true);
});

test('w5: provenUnderRandom never proves a state with no widths and no figma part, whatever the ledgers hold', () => {
  const full = ledger({ captures: captureRows(STATE), states: [compareRow(FIGMA_STATE)] });
  const cases = [
    ['widths absent, empty ledgers', { surface: 's', state: 'a' }, ledger()],
    ['widths empty, empty ledgers', { surface: 's', state: 'a', widths: [] }, ledger()],
    ['widths absent, full ledgers', { surface: 's', state: 'a' }, full],
    ['widths empty, full ledgers', { surface: 's', state: 'a', widths: [] }, full],
  ];
  for (const [label, state, rows] of cases) assert.equal(proven({ state, first: rows, second: rows }), false, label);
});

// ---- a clock read: w7 on the proof --------------------------------------------------------------------------------------------------

const CLOCK_READ_LISTS = [[MATH_RANDOM, CLOCK_READ], [CLOCK_READ], [PROBE_NOT_INSTALLED]];

for (const reads of CLOCK_READ_LISTS) {
  test(`w7: provenUnderRandom does not prove a state that read ${reads.join(' and ')}, even when both renders agree`, () => {
    assert.equal(proven({ reads, secondReads: reads }), false);
  });
}

test('provenUnderRandom does not prove a state with no reads, or whose second inputs.json is missing', () => {
  assert.equal(proven({ reads: [], secondReads: [] }), false, 'no reads');
  assert.equal(proven({ secondReads: null }), false, 'no second inputs.json');
});

// ---- wholeStates and writeRandomProof on inputs.json files in a temp folder -----------------------------------------------------------

const dirOf = (state) => `${state.index}-${state.state}`;
const SELF_TEST_FOLDER = 'self-test';

const outDir = () => path.join(root(), 'out');
const inputsPath = (state, { secondBatch = false } = {}) => path.join(outDir(), ...(secondBatch ? [SELF_TEST_FOLDER] : []), dirOf(state), 'inputs.json');

/** The shape batch writes into every rendered state's inputs.json (lib/reuse.mjs isInputsFile). */
const inputsFile = (clockReads, extra = {}) => ({ key: 'state-key', inputs: { requests: [], clockReads, workers: 0, cookiesSet: [] }, ...extra });

function writeInputs(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

/** A state with its inputs.json in the run and, when `second` is given, in the self-test folder (`second` defaults to the same reads). */
function stateWithReads(index, name, reads, second = reads) {
  const state = { index, surface: 's', state: name, widths: WIDTHS };
  writeInputs(inputsPath(state), inputsFile(reads));
  if (second !== null) writeInputs(inputsPath(state, { secondBatch: true }), inputsFile(second));
  return state;
}

const wholeOf = (states) => wholeStates({ outDir: outDir(), states, dirOf });
const readInputs = (state, options) => JSON.parse(fs.readFileSync(inputsPath(state, options), 'utf8'));

/** The ledger of a batch that captured every state in `states` at its widths, identically; `changed` states get other bytes. */
function ledgerOf(states, changed = []) {
  const captures = states.flatMap((state) => captureRows(state, changed.includes(state) ? { sha256: DIFFERENT } : {}));
  return ledger({ captures });
}

const writeProof = (states, { second = ledgerOf(states), first = ledgerOf(states) } = {}) => writeRandomProof({ outDir: outDir(), states, first, second, dirOf });

test('wholeStates lists the index of each state whose inputs.json reads random values only', () => {
  const one = stateWithReads(4, 'one', [MATH_RANDOM]);
  const all = stateWithReads(7, 'all', [...RANDOM_READS]);
  assert.deepEqual(wholeOf([one, all]), new Set([4, 7]));
});

for (const reads of CLOCK_READ_LISTS) {
  test(`w7: wholeStates leaves out a state whose inputs.json lists ${reads.join(' and ')}`, () => {
    const clock = stateWithReads(0, 'clock', reads);
    const random = stateWithReads(1, 'random', [MATH_RANDOM]);
    assert.deepEqual(wholeOf([clock, random]), new Set([random.index]));
  });
}

test('wholeStates leaves out a state with no reads, with no inputs.json, or with an inputs.json that is broken or of another shape', () => {
  const noReads = stateWithReads(0, 'none', []);
  const missing = { index: 1, surface: 's', state: 'missing', widths: WIDTHS };
  const broken = stateWithReads(2, 'broken', [MATH_RANDOM]);
  writeInputs(inputsPath(broken), '{ not json');
  const otherShape = stateWithReads(3, 'shape', [MATH_RANDOM]);
  writeInputs(inputsPath(otherShape), { key: 'state-key', inputs: { clockReads: [MATH_RANDOM] } });
  assert.deepEqual(wholeOf([noReads, missing, broken, otherShape]), new Set());
});

test('wholeStates looks only at the states it is given', () => {
  const listed = stateWithReads(0, 'listed', [MATH_RANDOM]);
  stateWithReads(1, 'reused', [MATH_RANDOM]);
  assert.deepEqual(wholeOf([listed]), new Set([listed.index]));
});

test('writeRandomProof adds randomSame true to the inputs.json of a proven state and keeps everything else in it', () => {
  const state = stateWithReads(0, 'proven', [MATH_RANDOM, RANDOM_UUID]);
  const before = readInputs(state);
  assert.deepEqual(writeProof([state]), { proven: 1, of: 1 });
  assert.deepEqual(readInputs(state), { ...before, randomSame: true });
});

test('writeRandomProof writes a file that reuseVerdict honours for random reads and refuses without it', () => {
  const state = stateWithReads(0, 'proven', [MATH_RANDOM]);
  const request = { method: 'GET', url: 'http://localhost/', status: 200, sha256: 'body', headersSha: 'headers', headers: {} };
  const withRequest = (content) => ({ ...content, inputs: { ...content.inputs, requests: [request] } });
  const verdictOf = (prev) => reuseVerdict({ prev, key: prev.key, replayed: new Map([['GET http://localhost/', request]]) });
  const unproven = withRequest(readInputs(state));
  writeProof([state]);
  const proofWritten = withRequest(readInputs(state));
  assert.equal(isInputsFile(proofWritten), true);
  assert.equal(verdictOf(proofWritten).reuse, true);
  assert.equal(verdictOf(unproven).reuse, false);
});

test('writeRandomProof leaves the inputs.json of a state whose capture differs in the second batch as it was, and counts it as a candidate', () => {
  const same = stateWithReads(0, 'same', [MATH_RANDOM]);
  const differs = stateWithReads(1, 'differs', [MATH_RANDOM]);
  const before = fs.readFileSync(inputsPath(differs), 'utf8');
  const states = [same, differs];
  assert.deepEqual(writeProof(states, { second: ledgerOf(states, [differs]) }), { proven: 1, of: 2 });
  assert.equal(fs.readFileSync(inputsPath(differs), 'utf8'), before);
  assert.equal(readInputs(same).randomSame, true);
});

test('writeRandomProof leaves a state whose second inputs.json is missing, or lists other reads, unproven', () => {
  const missing = stateWithReads(0, 'missing', [MATH_RANDOM], null);
  const other = stateWithReads(1, 'other', [MATH_RANDOM], [RANDOM_UUID]);
  assert.deepEqual(writeProof([missing, other]), { proven: 0, of: 2 });
  assert.equal(readInputs(missing).randomSame, undefined);
  assert.equal(readInputs(other).randomSame, undefined);
});

for (const reads of CLOCK_READ_LISTS) {
  test(`w7: writeRandomProof never writes randomSame for a state that read ${reads.join(' and ')}, nor counts it`, () => {
    const clock = stateWithReads(0, 'clock', reads);
    const random = stateWithReads(1, 'random', [MATH_RANDOM]);
    const before = fs.readFileSync(inputsPath(clock), 'utf8');
    assert.deepEqual(writeProof([clock, random]), { proven: 1, of: 1 });
    assert.equal(fs.readFileSync(inputsPath(clock), 'utf8'), before, 'the clock state keeps its file byte for byte');
    assert.equal(readInputs(random).randomSame, true);
  });
}

test('writeRandomProof only reads the self-test folder', () => {
  const state = stateWithReads(0, 'proven', [MATH_RANDOM]);
  const before = fs.readFileSync(inputsPath(state, { secondBatch: true }), 'utf8');
  writeProof([state]);
  assert.equal(fs.readFileSync(inputsPath(state, { secondBatch: true }), 'utf8'), before);
});

test('writeRandomProof with no state that read random values writes nothing and counts none', () => {
  const clock = stateWithReads(0, 'clock', [CLOCK_READ]);
  assert.deepEqual(writeProof([clock]), { proven: 0, of: 0 });
});

test('randomProofLine says how many of the random-only states were proven, or that none read only random values', () => {
  assert.equal(randomProofLine({ proven: 1, of: 2 }), 'random proof: 1 of 2 states that read only random values were identical at every capture (they may reuse in the next round)');
  assert.equal(randomProofLine({ proven: 0, of: 0 }), 'random proof: no state read only random values');
});

// ---- reuseVerdict and isInputsFile: who may reuse ------------------------------------------------------------------------------------

const STATE_KEY = 'key-1';
const PAGE_URL = 'http://localhost:5173/';
const PAGE_REQUEST = { method: 'GET', url: PAGE_URL, status: 200, sha256: 'body', headersSha: 'headers' };
const REPLAYED = new Map([[`GET ${PAGE_URL}`, { status: 200, sha256: 'body', headersSha: 'headers' }]]);

/** The verdict for an earlier inputs.json that recorded `clockReads` (and `prevExtra`: randomSame, nondeterministic) and a page whose replay is unchanged. */
function verdictFor(clockReads, prevExtra = {}, recorded = {}) {
  const prev = { key: STATE_KEY, inputs: { requests: [PAGE_REQUEST], clockReads, ...recorded }, ...prevExtra };
  return reuseVerdict({ prev, key: STATE_KEY, replayed: REPLAYED });
}

test('reuseVerdict lets a state reuse that read each random source, or all of them, when randomSame is true', () => {
  for (const read of RANDOM_READS) assert.equal(verdictFor([read], { randomSame: true }).reuse, true, read);
  assert.equal(verdictFor([...RANDOM_READS], { randomSame: true }).reuse, true);
});

test('reuseVerdict refuses random reads without randomSame, naming the missing self-test proof', () => {
  for (const prevExtra of [{}, { randomSame: false }]) {
    const verdict = verdictFor([MATH_RANDOM], prevExtra);
    assert.equal(verdict.reuse, false, JSON.stringify(prevExtra));
    assert.match(verdict.why, /no self-test proof/);
  }
});

test('w2: reuseVerdict refuses random reads when randomSame is truthy but not the boolean true', () => {
  for (const randomSame of [1, 'yes', 'true', {}, []]) {
    const verdict = verdictFor([MATH_RANDOM], { randomSame });
    assert.equal(verdict.reuse, false, JSON.stringify(randomSame));
    assert.match(verdict.why, /no self-test proof/, JSON.stringify(randomSame));
  }
});

test('w7: reuseVerdict refuses a state that read the clock even when randomSame is true', () => {
  for (const reads of CLOCK_READ_LISTS) {
    const verdict = verdictFor(reads, { randomSame: true });
    assert.equal(verdict.reuse, false, reads.join(','));
    assert.match(verdict.why, /reads the clock or random values/, reads.join(','));
  }
});

test('reuseVerdict refuses a state an earlier self-test found nondeterministic even when randomSame is true', () => {
  const verdict = verdictFor([MATH_RANDOM], { randomSame: true, nondeterministic: true });
  assert.equal(verdict.reuse, false);
  assert.match(verdict.why, /nondeterministic/);
});

test('randomSame does not excuse a web worker, a cookie, a failed request or a request that is not a GET', () => {
  const facts = { worker: { workers: 1 }, cookie: { cookiesSet: ['sid'] }, failed: { failed: 1 }, post: { requests: [{ ...PAGE_REQUEST, method: 'POST' }] } };
  for (const [name, recorded] of Object.entries(facts)) assert.equal(verdictFor([MATH_RANDOM], { randomSame: true }, recorded).reuse, false, name);
});

test('isInputsFile accepts randomSame true, false or absent', () => {
  for (const extra of [{ randomSame: true }, { randomSame: false }, {}]) assert.equal(isInputsFile(inputsFile([MATH_RANDOM], extra)), true, JSON.stringify(extra));
});

test('w2: isInputsFile rejects an inputs.json whose randomSame is not a boolean, so such a state has no earlier inputs', () => {
  for (const randomSame of [1, 0, 'yes', 'true', {}, [], null]) assert.equal(isInputsFile(inputsFile([MATH_RANDOM], { randomSame })), false, JSON.stringify(randomSame));
});
