// Purpose: the per-repository trust log: one JSON line per event, read later by the trust view. `board start --fix` appends a
//   `fix` event for each new fix piece; `board done --proof` appends a `proof` event; `board start --proof` a `proof-start`,
//   `board tick --forget-plan` a `job`, `board trust --review` a `review`, `board ladder` a `layer`, `board ladder --spot` a `spot`,
//   `board ladder --spot-rate` a `spot-rate`, `board done --verdict must-fix` a `spot-found` event,
//   `board done --tests` and `board done --tess --tests` a `tests` event, `board start --proof --regrade` a `regrade-start` and
//   `board done --proof --regrade` a `regrade` event.
// Exports: TRUST_FILE, FOUND, UNKNOWN_FOUND, NO_DEFECT, PROOF_VERDICTS, PROOF_STRENGTHS, OLD_GRADE, MIN_WRONG_BUILDS,
//   SECOND_GRADE_EVERY, PROOF_STALE_MS, LAYER_STAGES, TEST_VERDICTS, appendTrust, readTrust, latestProof, testLinks, currentLayer, runOf,
//   drawsSecondGrade, gradeOf, withGrades.
// File: <repoStateDir>/trust.jsonl, that is <HOME>/.claude/state/board/repos/<repo-key>/trust.jsonl.
// Line: {"v": 1, "at": "<ISO time>", "kind": "<kind>", ...}. The kinds:
//   `fix` = { job, feature, piece, found, proofOf?, sha? }, written by `board start --fix` for a new fix piece (`found` one of FOUND,
//   NO_DEFECT, or `unknown` for records written before plan final-round; proofOf and sha, the newest landed sha of that piece or
//   null, only with `--proof-of`);
//   `proof` = { job, piece, sha, verdict, strength, wrong?, caught?, wrong2?, caught2?, detail? }, written by `board done --proof`
//   (verdict one of PROOF_VERDICTS, strength one of PROOF_STRENGTHS (events written before plan final-round have none and read as
//   ungraded), `wrong`, `caught` (the wrong builds the first breaker showed and how many a command caught), `wrong2`, `caught2`
//   (the second breaker's, on a sha drawsSecondGrade draws), detail an absolute path, only when given);
//   `proof-start` = { job, piece, sha, runAt? }, a proof run's start, written by `board start --proof` once it claims the snapshot
//   (latestProof reads it); runAt is the sha the snapshot is at: the newest linked test land after the piece, else sha (absent
//   in older events);
//   `job` = { job, path, base, pieces }, written by `board tick --forget-plan` when it forgets a plan (job and pieces null when the
//   plan could not be read; trust-view.mjs jobEvent);
//   `review` = {}, written by `board trust --review` (trust-view.mjs);
//   `layer` = { run, layer, stage, why, found? }, written by `board ladder --start` (stage `start`) and `--move` (stage `entry`,
//   `built` or `landed`; `found`, one of FOUND, only from `--move --found`) (ladder.mjs);
//   `ladder-open` = { why }, written by `board ladder --reopen` (ladder.mjs);
//   `spot` = { run, picked, rate, why? }, written by `board ladder --spot` (ladder-spot.mjs drawSpot): a layer-1 run's spot-check draw
//   at the rate in force (0 = off, never picked); `why` is `weak proof` only when the draw picked the run because its first proof was
//   weak, old, vacuous or ungraded; readers take the run's first one, so a later draw never replaces it;
//   `spot-rate` = { rate, why }, written by `board ladder --spot-rate` (ladder-spot.mjs; rate 0-10, the newest valid one is in
//   force, 1 in 3 without one);
//   `spot-found` = { run, job, feature, sha }, written by `board done --tess ... --verdict must-fix` (ladder-spot.mjs
//   recordSpotFound) for each run of that feature whose spot draw was picked: tess found a must-fix, and a later `ok` mark never
//   clears it;
//   `tests` = { job, piece, feature, branch, verdict, why? }, written by `board done --tests` (piece set, feature null; branch a
//   `test/*` name or null; verdict one of TEST_VERDICTS; why only when given) and by `board done --tess --tests` (feature set, piece
//   null, one event per branch, verdict `ready`); many per piece or feature, and the newest per (piece or feature, branch) counts
//   (testLinks);
//   `regrade-start` = { job, piece, sha, runAt }, a re-grade run's start, written by `board start --proof --regrade` once it
//   claims the snapshot at runAt;
//   `regrade` = { job, piece, sha, runAt, verdict (pass or fail), strength, wrong?, caught?, wrong2?, caught2?, detail? }, written
//   by `board done --proof --regrade` (the fields as in `proof`); withGrades does not grade it.
// Invariants:
// - Append only, no lock: one append of one line under 4 KB per event with O_APPEND, so two writers never interleave, as the land
//   ledger (land/ledger.mjs) relies on. The file is opened without following a link or waiting on a FIFO, never through a second
//   hard link, and never grows past MAX_TRUST_BYTES, the most a read takes too (hooks/lib/plain-file.mjs).
//   A last line with no newline (a torn write) gets one before the new line, so it never swallows the next event.
// - An append never throws.
// - A read skips, and counts, every line that does not parse or lacks v, at or kind, so it is never read as a pass.
// - readTrust gives each `proof` event `graded` (its written strength) and `strength`, the grade it counts for (gradeOf: `old` for
//   strong without counts, `weak` once any event of its job, piece and sha shows a missed wrong build; nothing raises a grade).
import { mkdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { appendPlainFile, readPlainFile, readPlainFileWith } from '../../../hooks/lib/plain-file.mjs';
import { repoStateDir } from './tick-jobs.mjs';

export const TRUST_FILE = 'trust.jsonl';
/** Who found a defect (`start --fix --found`, `ladder --move --found`); `spot` = the board's spot check, `board ladder --spot`. */
export const FOUND = Object.freeze(['owner', 'tess', 'spot', 'codex', 'other']);
/** A fix piece that repairs no defect (new work or a planned follow-up): `start --fix --found none`. */
export const NO_DEFECT = 'none';
/** The `found` of a fix recorded before plan final-round, when `--found` was optional. */
export const UNKNOWN_FOUND = 'unknown';
/** The verdicts of `board done --proof`. */
export const PROOF_VERDICTS = Object.freeze(['pass', 'fail', 'vacuous']);
/** How much a proof run showed (board done --proof --strength), graded by tess (home/agents/tess.md Proof mode). */
export const PROOF_STRENGTHS = Object.freeze(['strong', 'weak']);
/** The grade of a strong proof written before wrong builds were run (no `wrong` count); it is not strong. */
export const OLD_GRADE = 'old';
/** The fewest wrong builds a breaker shows, all caught, for strong. */
export const MIN_WRONG_BUILDS = 3;
/** A second, blind breaker grades 1 in this many shas (owner decision 2026-11-30, ADR 0045 Decision 3). */
export const SECOND_GRADE_EVERY = 4;
/** The verdicts of `board done --tests`: tests-first tests are on a branch, or there are none. */
export const TEST_VERDICTS = Object.freeze(['ready', 'none']);
/** The stages of a `layer` event: `start` comes from `board ladder --start`, the others from `--move`. */
export const LAYER_STAGES = Object.freeze(['start', 'entry', 'built', 'landed']);
// A proof-start younger than this may still have a live tess; an older one with no verdict is a tess that died.
export const PROOF_STALE_MS = 20 * 60 * 1000;

// tick-plan.mjs FULL_SHA's form; not imported, since tick-plan.mjs imports this file
const FULL_SHA = /^[0-9a-f]{40}$/;
const PROOF_KINDS = Object.freeze(['proof', 'proof-start']);
const VERSION = 1;
const FOLDER_MODE = 0o700;
// One cap for the writer and the reader, so a read never fails on size; a line is about 150 bytes, so it holds some 200,000 events.
const MAX_TRUST_BYTES = 32 * 1024 * 1024;
const NEWLINE = '\n';
// A proofOf chain is short; the cap makes a loop in hand-edited data end.
const MAX_RUN_STEPS = 5;

/** NEWLINE when the log's last byte is not one (a torn last line), else '' (also for an empty or missing file). */
function lineBreakBefore(path) {
  try {
    return readPlainFileWith(path, (fd, size) => {
      if (size === 0) return '';
      const last = Buffer.alloc(1);
      readSync(fd, last, 0, 1, size - 1);
      return last.toString() === NEWLINE ? '' : NEWLINE;
    });
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

/**
 * Appends one event to the trust log of the repository that holds `repoDir`, creating the log's folder when missing.
 * @param {string} repoDir any folder of the repository
 * @param {{ kind: string }} event the event: `kind` and its fields (see the header)
 * @param {Record<string, string | undefined>} [env] HOME
 * @returns {boolean} true when the line was written, false when not (git cannot name the repository, the folder or file cannot be
 *   made or opened, a link, FIFO or folder at the path, a second hard link, the cap); never throws
 */
export function appendTrust(repoDir, event, env = process.env) {
  try {
    const dir = repoStateDir(repoDir, env);
    mkdirSync(dir, { recursive: true, mode: FOLDER_MODE }); // appendPlainFile makes no folder
    const path = join(dir, TRUST_FILE);
    const line = `${lineBreakBefore(path)}${JSON.stringify({ v: VERSION, at: new Date().toISOString(), ...event })}${NEWLINE}`;
    return appendPlainFile(path, line, { maxBytes: MAX_TRUST_BYTES });
  } catch {
    // a trust record never stops the command it records: the caller says on stderr that it was not written
    return false;
  }
}

/** The trust log's text; '' when the file does not exist yet. */
function textOf(path) {
  try {
    return readPlainFile(path, MAX_TRUST_BYTES);
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

/** One log line as an event, or null when it does not parse or lacks v, at or kind. */
function parseEvent(line) {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return null; // a torn or hand-edited line: the caller skips and counts it
  }
  const isEvent = value !== null && typeof value === 'object' && !Array.isArray(value) && typeof value.v === 'number'
    && typeof value.at === 'string' && !Number.isNaN(Date.parse(value.at)) && typeof value.kind === 'string' && value.kind !== '';
  return isEvent ? value : null;
}

const isCount = (value) => Number.isInteger(value) && value >= 0;

/** True when a breaker showed wrong builds that a command did not all catch, in either set. */
function hasMissedBuild(event) {
  return (isCount(event.wrong) && event.caught !== event.wrong) || (isCount(event.wrong2) && event.caught2 !== event.wrong2);
}

/**
 * Whether a second, blind breaker grades the proof at `sha`: 1 in SECOND_GRADE_EVERY shas, by the sha's last byte.
 * @param {string} sha the full 40-hex sha
 * @returns {boolean} false for anything that is not a full lowercase sha
 */
export function drawsSecondGrade(sha) {
  return typeof sha === 'string' && FULL_SHA.test(sha) && Number.parseInt(sha.slice(-2), 16) % SECOND_GRADE_EVERY === 0;
}

/**
 * The grade a proof key counts for. Only a strong grade with shown wrong builds, all caught, stays strong; nothing raises a grade.
 * @param {object[]} atKey the `proof` events of one job, piece and sha in file order, each with `graded` (the written strength)
 * @returns {'strong' | 'weak' | 'old' | null} null when the first event's `graded` is not one of PROOF_STRENGTHS (ungraded)
 */
export function gradeOf(atKey) {
  const [first] = atKey;
  if (!PROOF_STRENGTHS.includes(first?.graded)) return null;
  if (atKey.some(hasMissedBuild) || first.graded === 'weak') return 'weak';
  if (!isCount(first.wrong)) return OLD_GRADE;
  const isSecondGradeDone = !drawsSecondGrade(first.sha) || first.wrong2 >= MIN_WRONG_BUILDS;
  return first.wrong >= MIN_WRONG_BUILDS && isSecondGradeDone ? 'strong' : 'weak';
}

/**
 * Gives each `proof` event `graded` (its written strength, as written) and sets its `strength` to the grade its job, piece and
 * sha counts for (gradeOf). It changes the events in place and returns the same array: they are readTrust's fresh parse.
 * @param {object[]} events the log's events in file order
 * @returns {object[]} `events`
 */
export function withGrades(events) {
  const groups = new Map();
  for (const event of events) {
    if (event.kind !== 'proof') continue;
    event.graded = event.strength;
    const key = JSON.stringify([event.job, event.piece, event.sha]);
    const group = groups.get(key) ?? [];
    group.push(event);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const grade = gradeOf(group);
    for (const event of group) event.strength = grade;
  }
  return events;
}

/**
 * The events in the trust log of the repository that holds `repoDir`, in file order.
 * @param {string} repoDir any folder of the repository
 * @param {Record<string, string | undefined>} [env] HOME
 * @returns {{ events: object[], unreadable: number }} no events for a missing file; each `proof` event carries `graded` (its written
 *   strength) and `strength` (the grade it counts for, withGrades); `unreadable` counts the lines that do not parse
 *   or lack v, at or kind (blank lines are not counted)
 * @throws {Error} when git cannot name the repository, or the file cannot be read (a link, FIFO or folder, past MAX_TRUST_BYTES)
 */
export function readTrust(repoDir, env = process.env) {
  const events = [];
  let unreadable = 0;
  for (const line of textOf(join(repoStateDir(repoDir, env), TRUST_FILE)).split('\n').filter((text) => text.trim() !== '')) {
    const event = parseEvent(line);
    if (event === null) unreadable += 1;
    else events.push(event);
  }
  return { events: withGrades(events), unreadable };
}

/**
 * The newest proof record of a piece at a sha: the log is append-only, so file order is time order. The caller reads its
 * `kind` and `verdict`.
 * @param {object[]} events readTrust's events
 * @param {string} job the job's slug
 * @param {string} piece the piece's id
 * @param {string} sha the full 40-hex sha
 * @returns {object | null} the newest `proof` or `proof-start` event of that job, piece and sha, or null
 */
export function latestProof(events, job, piece, sha) {
  return events.findLast((event) => PROOF_KINDS.includes(event.kind) && event.job === job && event.piece === piece && event.sha === sha) ?? null;
}

/**
 * The test links tess recorded for a job, the newest per (piece or feature, branch): the log is append-only, so file order is
 * time order, and a link written again replaces the older one.
 * @param {object[]} events readTrust's events
 * @param {string} job the job's slug
 * @returns {object[]} the `tests` events of that job with a verdict in TEST_VERDICTS, one per key, in the order of each one's
 *   newest write; never throws
 */
export function testLinks(events, job) {
  const newest = new Map();
  for (const event of events) {
    if (event.kind !== 'tests' || event.job !== job || !TEST_VERDICTS.includes(event.verdict)) continue;
    const key = JSON.stringify([event.piece ?? null, event.feature ?? null, event.branch ?? null]);
    newest.delete(key);
    newest.set(key, event);
  }
  return [...newest.values()];
}

/**
 * The layer a run stands at now. Events are applied in file order: two `--move` at once may both append, and the reader applies
 * the first and ignores the second (it is not above the first).
 * @param {object[]} events readTrust's events
 * @param {string} run the run id
 * @returns {{ layer: number, stage: string, why: string, from: number | null, at: string } | null} null when the run has no
 *   usable `start`; never throws
 */
export function currentLayer(events, run) {
  let current = null;
  let hasMoved = false;
  for (const event of events) {
    if (event.kind !== 'layer' || event.run !== run || typeof event.layer !== 'number' || typeof event.stage !== 'string') continue;
    const { layer, stage, why, at } = event;
    if (stage === 'start') {
      if (!hasMoved) current = { layer, stage, why, from: null, at };
    } else if (current !== null && layer > current.layer) {
      current = { layer, stage, why, from: current.layer, at };
      hasMoved = true;
    }
  }
  return current;
}

/**
 * The run a fix belongs to, for the tick: the job when it has a `layer` event, else the piece, else the piece the fix is a
 * proof of (`proofOf`), followed at most MAX_RUN_STEPS times.
 * @param {object[]} events readTrust's events
 * @param {{ job: string, piece: string }} where the job's slug and the piece's id
 * @returns {string | null} the run id, or null when no step has a `layer` event; never throws
 */
export function runOf(events, { job, piece }) {
  const hasLayer = (run) => events.some((event) => event.kind === 'layer' && event.run === run);
  if (hasLayer(job)) return job;
  let step = piece;
  for (let steps = 0; steps < MAX_RUN_STEPS; steps += 1) {
    if (hasLayer(step)) return step;
    const fix = events.findLast((event) => event.kind === 'fix' && event.piece === step);
    if (typeof fix?.proofOf !== 'string') return null;
    step = fix.proofOf;
  }
  return null;
}
