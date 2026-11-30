// Purpose: the `--reuse` step of `batch` (`run --reuse <earlier run folder>`): which of the states to run an earlier run already rendered
// with byte-identical inputs (lib/inputs.mjs); their folders are copied into this run's --out and their records kept, the rest render.
// Exports: reuseFrom, isInputsFile. Invariants: the earlier run folder is only read (two rounds may read one folder at once); its inputs.json
// files (`{key, inputs, nondeterministic?, randomSame?}`) are outside input, so a file this tool would not write counts as no earlier inputs;
// only GET requests to the state's own http(s) origin are replayed, one fetch per unique method, URL and headers across all states; when in
// doubt, a state renders.
// The earlier run's self-test (<from>/self-test) is read too: a state whose two captures differed there never reuses, its new inputs.json
// carries `nondeterministic: true` so the mark lasts through a chain of rounds, and an unreadable self-test ledger makes every state render.
import fs from 'node:fs';
import path from 'node:path';
import { stateKey } from './batch-schedule.mjs';
import { UsageError } from './errors.mjs';
import { keyOf, readLedger } from './ledger.mjs';
import { replay, replayedOf, reusedRecords, reuseVerdict } from './inputs.mjs';

const INPUTS_FILE = 'inputs.json';
const SELF_TEST_FOLDER = 'self-test';
const OWN_PROTOCOLS = ['http:', 'https:'];

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isStringList = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');
const isNumber = (value) => typeof value === 'number';
const isBoolean = (value) => typeof value === 'boolean';
const isAbsentOr = (value, check) => value === undefined || check(value);

/** The earlier run's records. @throws {UsageError} naming --reuse when results.json cannot be read or is not a JSON array */
function readOldRecords(from) {
  const file = path.join(from, 'results.json');
  let records;
  try {
    records = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new UsageError(`--reuse: cannot read ${file}: ${error.message}`);
  }
  if (!Array.isArray(records)) throw new UsageError(`--reuse: ${file} must be a JSON array of records`);
  return records;
}

/** A recorded request as inputsCollector writes it: string method, url, sha256 and headersSha, headers a plain object of string values. */
function isRecordedRequest(request) {
  return isPlainObject(request) && typeof request.method === 'string' && typeof request.url === 'string' && typeof request.sha256 === 'string'
    && typeof request.headersSha === 'string'
    && isPlainObject(request.headers) && Object.values(request.headers).every((value) => typeof value === 'string');
}

/**
 * True when a parsed inputs.json has the shape batch writes: `{key, inputs, nondeterministic?, randomSame?}` (randomSame added by
 * `run --random-proof`, lib/random-proof.mjs) with a requests list, the clockReads, workers and cookiesSet fields (a file without them was
 * written by an older ui-check) and, when present, booleans, numeric counts and string lists. The file is outside input (an older run, a
 * broken write, a hand edit): any other shape must make the state render, never pass the verdict on a guess.
 * @param {unknown} prev the parsed file
 * @returns {boolean}
 */
export function isInputsFile(prev) {
  if (!isPlainObject(prev) || typeof prev.key !== 'string' || !isPlainObject(prev.inputs) || !isAbsentOr(prev.nondeterministic, isBoolean)
    || !isAbsentOr(prev.randomSame, isBoolean)) return false;
  const { requests, failed, serviceWorkers, sockets, foreign, clockReads, workers, cookiesSet } = prev.inputs;
  return Array.isArray(requests) && requests.every(isRecordedRequest) && isAbsentOr(failed, isNumber) && isAbsentOr(serviceWorkers, isNumber)
    && isAbsentOr(sockets, isStringList) && isAbsentOr(foreign, isStringList)
    && isStringList(clockReads) && isNumber(workers) && isStringList(cookiesSet);
}

/** A state's inputs.json in the earlier run, or null when it is missing, cannot be parsed or has another shape. */
function readPrevInputs(file) {
  let prev;
  try {
    prev = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null; // a missing or unreadable file only makes the state render
  }
  return isInputsFile(prev) ? prev : null;
}

/** True for an http(s) URL of `origin`; a URL that does not parse is not. */
function isOwn(url, origin) {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return OWN_PROTOCOLS.includes(parsed.protocol) && parsed.origin === origin;
}

/**
 * The recorded requests a replay may send for a state: GET to the state's own http(s) origin only, checked again here because inputs.json
 * is outside input; a request the page sent cookies with gets the state's own cookie header (its value is never stored).
 */
function sendable(state, requests) {
  const origin = new URL(state.url).origin;
  const cookie = state.context.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  return requests.filter((r) => r.method === 'GET' && isOwn(r.url, origin))
    .map((r) => ({ method: r.method, url: r.url, headers: { ...r.headers, ...(r.cookie ? { cookie } : {}) } }));
}

/**
 * The states the earlier run's self-test found nondeterministic (run.mjs selfTest: a compared row whose second capture differs or is missing).
 * A state the earlier run itself reused has no self-test row, so it is left out of the comparison, as selfTest does.
 * @param {string} from the earlier run folder
 * @param {object[]} oldRecords its results.json records
 * @returns {{unreadable: boolean, keys: Set<string>}} unreadable = the self-test folder exists but its ledger cannot be read; keys = stateKey of each nondeterministic state
 * @throws {UsageError} naming --reuse when the earlier run's own ledger.json cannot be read; any other error from reading the self-test ledger
 */
function nondeterministicStates(from, oldRecords) {
  const none = { unreadable: false, keys: new Set() };
  const selfTestDir = path.join(from, SELF_TEST_FOLDER);
  if (!fs.existsSync(selfTestDir)) return none;
  const first = readLedger(from, 'reuse');
  let second;
  try {
    second = readLedger(selfTestDir, 'reuse');
  } catch (error) {
    if (error instanceof UsageError) return { ...none, unreadable: true };
    throw error;
  }
  const reusedKeys = new Set(oldRecords.filter((record) => record.reused).map(keyOf));
  const shaOf = new Map(second.states.map((row) => [row.key, row.sha256]));
  const differ = first.states.filter((row) => !reusedKeys.has(row.key) && shaOf.get(row.key) !== row.sha256);
  return { unreadable: false, keys: new Set(differ.map(stateKey)) };
}

/**
 * Decide which states an earlier run's result stands for: copy their folders into this run and keep their records; the others render.
 * @param {{from: string, todo: object[], keys: Map<number, string>, outDir: string, dirOf: (state: object) => string}} reuse from = the earlier
 *   run folder (run.mjs has refused one equal to --out or without ledger.json and results.json); todo = the states to run; keys = each todo
 *   state's inputs key (state index -> key); outDir = this run's --out; dirOf = a state's folder name inside a run folder
 * @returns {Promise<{kept: Map<number, object[]>, todo: object[], nondeterministic: Set<number>, summary: {from: string, reused: number, rendered: number, whys: {why: string, count: number}[], indexes: number[]}}>}
 *   kept = the reused records per state index; todo = the states to render, in their order; whys = why states render, in first-seen order;
 *   indexes = the reused state indexes;
 *   nondeterministic = the indexes of the states the earlier self-test (or an earlier round's mark) found nondeterministic, for their new inputs.json
 * @throws {UsageError} naming --reuse when <from>/results.json is not a readable JSON array
 */
export async function reuseFrom({ from, todo, keys, outDir, dirOf }) {
  const oldRecords = readOldRecords(from);
  const { unreadable, keys: unstable } = nondeterministicStates(from, oldRecords);
  const checks = todo.map((state) => {
    const key = keys.get(state.index);
    const prev = readPrevInputs(path.join(from, dirOf(state), INPUTS_FILE));
    return { state, key, prev, sent: prev?.key === key ? sendable(state, prev.inputs.requests) : [] };
  });
  const results = await replay(checks.flatMap((check) => check.sent));
  const kept = new Map();
  const whys = new Map();
  const nondeterministic = new Set();
  for (const { state, key, prev, sent } of checks) {
    // Kept also without earlier inputs (an older inputs.json shape): the self-test finding must reach this round's inputs.json.
    const marked = unstable.has(stateKey(state)) || prev?.nondeterministic === true;
    if (marked) nondeterministic.add(state.index);
    const verdict = unreadable && prev !== null
      ? { reuse: false, why: 'earlier self-test unreadable' }
      : reuseVerdict({ prev: prev && marked ? { ...prev, nondeterministic: true } : prev, key, replayed: replayedOf(sent, results), devSockets: state.devSockets });
    const dirName = dirOf(state);
    const records = verdict.reuse ? reusedRecords({ state, oldRecords, oldDir: path.join(from, dirName), newDir: path.join(outDir, dirName), from }) : null;
    if (records) {
      kept.set(state.index, records);
      continue;
    }
    const why = verdict.reuse ? 'no earlier records' : verdict.why;
    whys.set(why, (whys.get(why) ?? 0) + 1);
  }
  const rendered = todo.filter((state) => !kept.has(state.index));
  const summary = { from, reused: kept.size, rendered: rendered.length, whys: [...whys].map(([why, count]) => ({ why, count })), indexes: [...kept.keys()] };
  return { kept, todo: rendered, nondeterministic, summary };
}
