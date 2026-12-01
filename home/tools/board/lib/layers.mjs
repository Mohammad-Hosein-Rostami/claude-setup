// Purpose: the per-repository layer record: which layer (1 fast, 2 planned, 3 deep) a job stands at. `board ladder --start` and
//   `--move` append `start` and `move` lines, and a new claim by `board start --piece` or `--fix` a `start` line at the job's
//   current layer; a `check` line is kept for the readers of the check step.
// Exports: LAYERS_FILE, appendLayer, readLayers, currentLayer, jobLayer, layerLines.
// File: <repoStateDir>/layers.jsonl, that is <HOME>/.claude/state/board/repos/<repo-key>/layers.jsonl.
// Line: {"kind", "job", "piece", "branch", "sha", "layer", "verdict", "why", "at"}; a field the event does not give is null.
// Invariants:
// - One JSON line per event. Append only, no lock: one append of one line under 4 KB with O_APPEND, so two writers never
//   interleave, as the land ledger (land/ledger.mjs) relies on. The file is opened without following a link or waiting on a
//   FIFO, never through a second hard link, and never grows past MAX_LAYERS_BYTES, the most a read takes too
//   (hooks/lib/plain-file.mjs). A last line with no newline (a torn write) gets one before the new line.
// - An append never throws.
// - A read skips, and counts, every line that does not parse or lacks kind, job or at. The record holds no counts and no scores.
import { mkdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { appendPlainFile, readPlainFile, readPlainFileWith } from '../../../hooks/lib/plain-file.mjs';
import { repoStateDir } from './tick-jobs.mjs';
import { clean } from './tick-lines.mjs';

export const LAYERS_FILE = 'layers.jsonl';

const KINDS = Object.freeze(['start', 'move', 'check']);
/** Display names of the layers the ladder records. */
const LAYER_NAMES = Object.freeze({ 1: 'fast', 2: 'planned', 3: 'deep' });
const NO_RECORD_LAYER = Object.freeze({ layer: 1, why: 'no layer record' });
const FOLDER_MODE = 0o700;
// One cap for the writer and the reader, so a read never fails on size; a line is about 150 bytes, so it holds some 200,000 events.
const MAX_LAYERS_BYTES = 32 * 1024 * 1024;
const NEWLINE = '\n';

/** NEWLINE when the file's last byte is not one (a torn last line), else '' (also for an empty or missing file). */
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
 * Appends one event to the layer record of the repository that holds `repoDir`, creating its folder when missing.
 * @param {string} repoDir any folder of the repository
 * @param {{ kind: string, job: string, piece?: string, branch?: string, sha?: string, layer?: number, verdict?: string, why?: string }} event
 *   the event; a field it lacks is written as null
 * @param {Record<string, string | undefined>} [env] HOME
 * @returns {boolean} true when the line was written, false when not (git cannot name the repository, the folder or file cannot be
 *   made or opened, a link, FIFO or folder at the path, a second hard link, the cap); never throws
 */
export function appendLayer(repoDir, event, env = process.env) {
  try {
    const { kind, job, piece = null, branch = null, sha = null, layer = null, verdict = null, why = null } = event;
    const dir = repoStateDir(repoDir, env);
    mkdirSync(dir, { recursive: true, mode: FOLDER_MODE }); // appendPlainFile makes no folder
    const path = join(dir, LAYERS_FILE);
    const line = JSON.stringify({ kind, job, piece, branch, sha, layer, verdict, why, at: new Date().toISOString() });
    return appendPlainFile(path, `${lineBreakBefore(path)}${line}${NEWLINE}`, { maxBytes: MAX_LAYERS_BYTES });
  } catch {
    // a layer record never stops the command it records: the caller says on stderr that it was not written
    return false;
  }
}

/** The layer record's text; '' when the file does not exist yet. */
function textOf(path) {
  try {
    return readPlainFile(path, MAX_LAYERS_BYTES);
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

/** One line as an event, or null when it does not parse or lacks kind, job or at. */
function parseEvent(line) {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return null; // a torn or hand-edited line: the caller skips and counts it
  }
  const isEvent = value !== null && typeof value === 'object' && !Array.isArray(value) && KINDS.includes(value.kind)
    && typeof value.job === 'string' && typeof value.at === 'string';
  return isEvent ? value : null;
}

/**
 * The events in the layer record of the repository that holds `repoDir`, in file order.
 * @param {string} repoDir any folder of the repository
 * @param {Record<string, string | undefined>} [env] HOME
 * @returns {{ events: object[], unreadable: number }} no events for a missing file; `unreadable` counts the lines that do not parse
 *   or lack kind, job or at (blank lines are not counted)
 * @throws {Error} when git cannot name the repository, or the file cannot be read (a link, FIFO or folder, past MAX_LAYERS_BYTES)
 */
export function readLayers(repoDir, env = process.env) {
  const events = [];
  let unreadable = 0;
  for (const line of textOf(join(repoStateDir(repoDir, env), LAYERS_FILE)).split(NEWLINE).filter((text) => text.trim() !== '')) {
    const event = parseEvent(line);
    if (event === null) unreadable += 1;
    else events.push(event);
  }
  return { events, unreadable };
}

/** Whether `event` is a `start` or `move` line with a layer the ladder knows (an integer 1-3). */
function isLayerEvent({ kind, layer }) {
  return (kind === 'start' || kind === 'move') && Number.isInteger(layer) && Object.hasOwn(LAYER_NAMES, layer);
}

/**
 * The layer a job stands at now. Events are applied in file order: a `start` counts only while the job has no `move` line, and a
 * `move` only when it is above the current layer, so two `--move` at once may both append and the reader keeps the higher.
 * @param {object[]} events readLayers's events
 * @param {string} job the job id
 * @returns {{ layer: number, why: string } | null} null when the job has no `start` or `move` line with a usable layer
 */
export function currentLayer(events, job) {
  let current = null;
  let hasMoved = false;
  for (const event of events) {
    if (event.job !== job || !isLayerEvent(event)) continue;
    const { layer, why } = event;
    if (event.kind === 'start') {
      if (!hasMoved) current = { layer, why };
      continue;
    }
    hasMoved = true;
    if (current === null || layer > current.layer) current = { layer, why };
  }
  return current;
}

/**
 * The layer a job stands at, 1 when it has no record.
 * @param {string} repoDir any folder of the repository
 * @param {string} job the job id
 * @param {Record<string, string | undefined>} [env] HOME
 * @returns {{ layer: number, why: string }}
 * @throws {Error} what readLayers throws
 */
export function jobLayer(repoDir, job, env = process.env) {
  return currentLayer(readLayers(repoDir, env).events, job) ?? NO_RECORD_LAYER;
}

/**
 * The job's layer as the line of dev's brief.
 * @param {string} repoDir any folder of the repository
 * @param {string} job the job id
 * @returns {string[]} one cleaned line; no catch, so a record that cannot be read stops the start before it claims
 * @throws {Error} what readLayers throws
 */
export function layerLines(repoDir, job) {
  const { layer, why } = jobLayer(repoDir, job);
  return [`layer: ${layer} (${LAYER_NAMES[layer]}): ${clean(why)}`];
}
