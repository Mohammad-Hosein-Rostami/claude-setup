// Purpose: the per-repository trust log: one JSON line per event. `board ladder --start` and `--move` append a `layer` event.
//   Older kinds in the log are ignored.
// Exports: TRUST_FILE, FOUND, LAYER_STAGES, TEST_VERDICTS, appendTrust, readTrust, currentLayer.
// File: <repoStateDir>/trust.jsonl, that is <HOME>/.claude/state/board/repos/<repo-key>/trust.jsonl.
// Line: {"v": 1, "at": "<ISO time>", "kind": "<kind>", ...}. The kind read:
//   `layer` = { run, layer, stage, why, found? }, written by `board ladder --start` (stage `start`) and `--move` (stage `entry`,
//   `built` or `landed`; `found`, one of FOUND, only from `--move --found`) (ladder.mjs).
// Invariants:
// - Append only, no lock: one append of one line under 4 KB per event with O_APPEND, so two writers never interleave, as the land
//   ledger (land/ledger.mjs) relies on. The file is opened without following a link or waiting on a FIFO, never through a second
//   hard link, and never grows past MAX_TRUST_BYTES, the most a read takes too (hooks/lib/plain-file.mjs).
//   A last line with no newline (a torn write) gets one before the new line, so it never swallows the next event.
// - An append never throws.
// - A read skips, and counts, every line that does not parse or lacks v, at or kind, so it is never read as a pass. A line of
//   another kind is kept and left to the reader that wants it.
import { mkdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { appendPlainFile, readPlainFile, readPlainFileWith } from '../../../hooks/lib/plain-file.mjs';
import { repoStateDir } from './tick-jobs.mjs';

export const TRUST_FILE = 'trust.jsonl';
/** Who found a defect (`ladder --move --found`). */
export const FOUND = Object.freeze(['owner', 'tess', 'spot', 'codex', 'other']);
/** The verdicts of `board done --tests`: tests-first tests are on a branch, or there are none. */
export const TEST_VERDICTS = Object.freeze(['ready', 'none']);
/** The stages of a `layer` event: `start` comes from `board ladder --start`, the others from `--move`. */
export const LAYER_STAGES = Object.freeze(['start', 'entry', 'built', 'landed']);

const VERSION = 1;
const FOLDER_MODE = 0o700;
// One cap for the writer and the reader, so a read never fails on size; a line is about 150 bytes, so it holds some 200,000 events.
const MAX_TRUST_BYTES = 32 * 1024 * 1024;
const NEWLINE = '\n';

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

/**
 * The events in the trust log of the repository that holds `repoDir`, in file order.
 * @param {string} repoDir any folder of the repository
 * @param {Record<string, string | undefined>} [env] HOME
 * @returns {{ events: object[], unreadable: number }} no events for a missing file; `unreadable` counts the lines that do not parse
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
  return { events, unreadable };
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
