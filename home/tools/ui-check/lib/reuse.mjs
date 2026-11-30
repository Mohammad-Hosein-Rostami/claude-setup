// Purpose: the `--reuse` step of `batch` (`run --reuse <earlier run folder>`): which of the states to run an earlier run already rendered
// with byte-identical inputs (lib/inputs.mjs); their folders are copied into this run's --out and their records kept, the rest render.
// Exports: reuseFrom. Invariants: the earlier run folder is only read (two rounds may read one folder at once); its inputs.json files are
// outside input, so a file this tool would not write counts as no earlier inputs; only GET requests to the state's own http(s) origin
// are replayed, one fetch per unique method, URL and headers across all states; when in doubt, a state renders.
import fs from 'node:fs';
import path from 'node:path';
import { UsageError } from './errors.mjs';
import { replay, replayedOf, reusedRecords, reuseVerdict } from './inputs.mjs';

const INPUTS_FILE = 'inputs.json';
const OWN_PROTOCOLS = ['http:', 'https:'];

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isStringList = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');
const isNumber = (value) => typeof value === 'number';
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

/** A recorded request as inputsCollector writes it: string method, url and sha256, headers a plain object of string values. */
function isRecordedRequest(request) {
  return isPlainObject(request) && typeof request.method === 'string' && typeof request.url === 'string' && typeof request.sha256 === 'string'
    && isPlainObject(request.headers) && Object.values(request.headers).every((value) => typeof value === 'string');
}

/**
 * True when a parsed inputs.json has the shape batch writes: `{key, inputs}` with a requests list and, when present, numeric counts and
 * string lists. The file is outside input (an older run, a broken write, a hand edit): any other shape must make the state render, never
 * pass the verdict on a guess.
 */
function isInputsFile(prev) {
  if (!isPlainObject(prev) || typeof prev.key !== 'string' || !isPlainObject(prev.inputs)) return false;
  const { requests, failed, serviceWorkers, sockets, foreign } = prev.inputs;
  return Array.isArray(requests) && requests.every(isRecordedRequest) && isAbsentOr(failed, isNumber) && isAbsentOr(serviceWorkers, isNumber)
    && isAbsentOr(sockets, isStringList) && isAbsentOr(foreign, isStringList);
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
 * Decide which states an earlier run's result stands for: copy their folders into this run and keep their records; the others render.
 * @param {{from: string, todo: object[], keys: Map<number, string>, outDir: string, dirOf: (state: object) => string}} reuse from = the earlier
 *   run folder (run.mjs has refused one equal to --out or without ledger.json and results.json); todo = the states to run; keys = each todo
 *   state's inputs key (state index -> key); outDir = this run's --out; dirOf = a state's folder name inside a run folder
 * @returns {Promise<{kept: Map<number, object[]>, todo: object[], summary: {from: string, reused: number, rendered: number, whys: {why: string, count: number}[], indexes: number[]}}>}
 *   kept = the reused records per state index; todo = the states to render, in their order; whys = why states render, in first-seen order;
 *   indexes = the reused state indexes
 * @throws {UsageError} naming --reuse when <from>/results.json is not a readable JSON array
 */
export async function reuseFrom({ from, todo, keys, outDir, dirOf }) {
  const oldRecords = readOldRecords(from);
  const checks = todo.map((state) => {
    const key = keys.get(state.index);
    const prev = readPrevInputs(path.join(from, dirOf(state), INPUTS_FILE));
    return { state, key, prev, sent: prev?.key === key ? sendable(state, prev.inputs.requests) : [] };
  });
  const results = await replay(checks.flatMap((check) => check.sent));
  const kept = new Map();
  const whys = new Map();
  for (const { state, key, prev, sent } of checks) {
    const verdict = reuseVerdict({ prev, key, replayed: replayedOf(sent, results), devSockets: state.devSockets });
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
  return { kept, todo: rendered, summary };
}
