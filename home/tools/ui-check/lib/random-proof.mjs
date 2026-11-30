// Purpose: the random proof of `run --random-proof`: which states whose page read only random values (lib/clock-probe.mjs RANDOM_READS)
// rendered identically at every capture in both batches of the self-test, so a later `run --reuse` may copy them (lib/inputs.mjs
// reuseVerdict reads the `randomSame: true` written here into their inputs.json).
// Exports: randomOnly, provenUnderRandom, wholeStates, writeRandomProof, randomProofLine.
// Invariants: a state that read the clock is never proven; a missing row, a sha256 null, a missing or unreadable second inputs.json, other
// second reads, or other findings or page errors leave a state unproven. Only this run's own <outDir>/<state folder>/inputs.json of a
// proven state is written (read, `randomSame: true` added, written back); the self-test folder is only read. A crash before the write
// leaves no proof, so the state renders in the next round.
import fs from 'node:fs';
import path from 'node:path';
import { RANDOM_READS } from './clock-probe.mjs';
import { keyOf, sameCapture } from './ledger.mjs';
import { isInputsFile } from './reuse.mjs';

const INPUTS_FILE = 'inputs.json';
const SELF_TEST_FOLDER = 'self-test'; // run.mjs writes the self-test's second batch to <out>/self-test

/**
 * A state's inputs.json when it has the shape batch writes (lib/reuse.mjs isInputsFile); null when it is missing, unreadable, not JSON or
 * of another shape. @throws any other error
 */
function readInputs(file) {
  let content;
  try {
    content = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (typeof error.code === 'string' || error instanceof SyntaxError) return null; // ENOENT, EACCES, broken JSON ...: no proof
    throw error;
  }
  return isInputsFile(content) ? content : null;
}

/**
 * True when a page read random values and nothing else.
 * @param {unknown} reads an inputs.json `inputs.clockReads`
 * @returns {boolean} true for a non-empty list whose names are all in RANDOM_READS
 */
export function randomOnly(reads) {
  return Array.isArray(reads) && reads.length > 0 && reads.every((read) => RANDOM_READS.includes(read));
}

/** The row of `key` in a ledger's rows; a missing list has none. */
const rowOf = (rows, key) => (rows ?? []).find((row) => row.key === key);

/** Condition 1: both renders read only random values, and the same names (as sets); secondReads null = no second inputs.json. */
function sameRandomReads(reads, secondReads) {
  if (!randomOnly(reads) || !Array.isArray(secondReads)) return false;
  const names = new Set(reads);
  const secondNames = new Set(secondReads);
  return names.size === secondNames.size && [...names].every((name) => secondNames.has(name));
}

/**
 * Condition 2: the first ledger's rows of a state, or null when one is missing or has no sha256: a `captures` row per width and, with
 * `figma`, its `states` rows (same surface, state and locale), at least one. A state with no widths and no `figma` has none: null.
 */
function firstRows(state, first) {
  const captures = (state.widths ?? []).map((width) => rowOf(first.captures, keyOf({ ...state, width })));
  const isOwn = (row) => row.surface === state.surface && row.state === state.state && (row.locale ?? null) === (state.locale ?? null);
  const compares = state.figma ? (first.states ?? []).filter(isOwn) : [];
  const rows = [...captures, ...compares];
  // A missing width row is undefined here; a capture that could not be read has sha256 null: neither proves anything.
  if ((state.figma && compares.length === 0) || rows.length === 0 || rows.some((row) => typeof row?.sha256 !== 'string')) return null;
  return { captures, compares };
}

/**
 * Condition 3: the second ledger has each row (same kind and key) with the same sha256; `states` rows also the same counts (sameCapture),
 * `captures` rows also the same finding ids and page errors (JSON-equal).
 */
function sameInSecond({ captures, compares }, second) {
  const sameResponsive = (row) => {
    const other = rowOf(second.captures, row.key);
    return other !== undefined && other.sha256 === row.sha256 && JSON.stringify(other.findings) === JSON.stringify(row.findings)
      && JSON.stringify(other.pageErrors) === JSON.stringify(row.pageErrors);
  };
  const sameCompare = (row) => {
    const other = rowOf(second.states, row.key);
    return other !== undefined && sameCapture(row, other);
  };
  return captures.every(sameResponsive) && compares.every(sameCompare);
}

/**
 * Whether a state that read only random values rendered identically in both batches of `run --random-proof`: the same random reads,
 * every capture of the first ledger present with a sha256, and the same capture in the second ledger (conditions 1-3 above).
 * @param {{state: object, first: object|null, second: object|null, reads: unknown, secondReads: string[]|null}} proof state = a batch state;
 *   first, second = the ledgers of the run and of its self-test; reads, secondReads = the `inputs.clockReads` of the state's inputs.json in
 *   each (secondReads null when that file is missing or unreadable)
 * @returns {boolean}
 */
export function provenUnderRandom({ state, first, second, reads, secondReads }) {
  if (!first || !second || !sameRandomReads(reads, secondReads)) return false;
  const rows = firstRows(state, first);
  return rows !== null && sameInSecond(rows, second);
}

/** The states whose inputs.json under `outDir` reads only random values, each with that file's path and parsed content. */
function randomCandidates({ outDir, states, dirOf }) {
  return states.map((state) => {
    const file = path.join(outDir, dirOf(state), INPUTS_FILE);
    return { state, file, content: readInputs(file) };
  }).filter(({ content }) => randomOnly(content?.inputs.clockReads));
}

/**
 * The states `run --random-proof` captures again whole in its self-test: those whose inputs.json in this run has the shape batch writes and
 * lists only random reads (a state with an `error` finding has no inputs.json, so it is never one).
 * @param {{outDir: string, states: object[], dirOf: (state: object) => string}} run outDir = this run's --out; states = the states this run
 *   rendered (run.mjs selfTest leaves the reused ones out); dirOf = a state's folder name inside a run folder (commands/batch.mjs stateDirName)
 * @returns {Set<number>} their `index`
 * @throws an error reading an inputs.json other than a file-system error or bad JSON
 */
export function wholeStates({ outDir, states, dirOf }) {
  return new Set(randomCandidates({ outDir, states, dirOf }).map(({ state }) => state.index));
}

/**
 * After the self-test's second batch, add `"randomSame": true` to this run's inputs.json of each wholeStates state that provenUnderRandom
 * proves, so a later `run --reuse` may copy it (lib/inputs.mjs reuseVerdict).
 * @param {{outDir: string, states: object[], first: object|null, second: object|null, dirOf: (state: object) => string}} run outDir, states,
 *   dirOf as wholeStates (the same rendered states); first, second = the ledgers of the run and of its self-test (<outDir>/self-test)
 * @returns {{proven: number, of: number}} proven = the states written; of = the wholeStates candidates
 * @throws the file-system error when an inputs.json cannot be written; as wholeStates when one cannot be read
 */
export function writeRandomProof({ outDir, states, first, second, dirOf }) {
  const candidates = randomCandidates({ outDir, states, dirOf });
  const proven = candidates.filter(({ state, content }) => provenUnderRandom({
    state, first, second, reads: content.inputs.clockReads,
    secondReads: readInputs(path.join(outDir, SELF_TEST_FOLDER, dirOf(state), INPUTS_FILE))?.inputs.clockReads ?? null,
  }));
  for (const { file, content } of proven) fs.writeFileSync(file, JSON.stringify({ ...content, randomSame: true }, null, 2)); // as batch writes it
  return { proven: proven.length, of: candidates.length };
}

/**
 * The line `run --random-proof` prints after the self-test line.
 * @param {{proven: number, of: number}} proof writeRandomProof's result
 * @returns {string}
 */
export function randomProofLine({ proven, of }) {
  if (of === 0) return 'random proof: no state read only random values';
  return `random proof: ${proven} of ${of} states that read only random values were identical at every capture (they may reuse in the next round)`;
}
