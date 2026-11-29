// Purpose: the owner's messages to a step as files in `<run>/control/`, shared by the driver (control.mjs) and the message hook
//   (../inbox-hook.mjs), which puts them into a running step's session after a tool call: the message files, the read markers,
//   the texts a session gets, and the settings file that adds the hook to a step's `claude` child; and the questions a running
//   step asks the owner with `long-run ask` (ask files), which its boss works on past.
// Exports: TELL_MAX_BYTES, QUESTION_MAX_BYTES, MESSAGE_FILE_MAX_BYTES, HOOK_OK, BOSS_KEY, AGENT_ID_PATTERN, cutToBytes,
//   questionLine, writeMessage, messageFiles, readMessages, markerPath, readByBoss, unreadCount, claim, removeMessage, keyOf,
//   answerText, bossText, agentText, reviewText, writeHookSettings, writeAsk, openAsks, removeAsks.
// Invariants: imports only node:, ids.mjs, private-fs.mjs and read-regular-file.mjs, so the hook loads no zod and no run store;
//   a message file is `<unit>.<ms15>-<seq6>-<uuid>.tell`, one JSON line `{at, message, kind, question?, now?}` (kind `tell`,
//   `answer`, or `approve`: the owner's approval of a step that waits for it, which reaches no session) written whole
//   by rename (two writers never share a name); an older runner's `<unit>.tell` of JSON lines is read too; writer and reader share one
//   byte cap (MESSAGE_FILE_MAX_BYTES); a file is read without following a link or blocking on a FIFO; a session K (`boss`, or
//   `agent-<agent_id>`) has read a message once the marker `<file>.to-<K>` exists, made with `wx`, so of two hook calls racing
//   for one message exactly one gets it; removing a message removes its markers; an ask file is `<unit>.<ms15>-<seq6>-<uuid>.ask`,
//   one JSON line `{at, question}` written whole by rename, its question one line of at most QUESTION_MAX_BYTES (cleaned again
//   when read, since a step's own agents can write the file too); the hook never reads ask files.
import { closeSync, existsSync, openSync, readdirSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRIVATE_FILE_MODE, writeFileAtomic } from '../../account/lib/private-fs.mjs';
import { readRegularFile } from '../../env-names/lib/read-regular-file.mjs';
import { ID_PATTERN } from './ids.mjs';

/** The largest owner message `tell` queues (spec 19.2). */
export const TELL_MAX_BYTES = 8 * 1024;
/** The question an `answer` message repeats to the step, so its text stays short whatever the step asked. */
export const QUESTION_MAX_BYTES = 500;
/** The largest message file written or read: one message, its question and the JSON around them (one cap for both, P6). */
export const MESSAGE_FILE_MAX_BYTES = TELL_MAX_BYTES + 2 * 1024;
/** Made once by the first hook call of a run, so `tell` can say whether the hook runs in this run's steps. */
export const HOOK_OK = 'hook-ok';
/** The session key of a step's boss (a subagent's is `agent-<agent_id>`). */
export const BOSS_KEY = 'boss';
/** An `agent_id` that may become part of a marker name. */
export const AGENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const TELL_TIME_DIGITS = 15; // milliseconds since 1970, zero-padded so the names sort in time order
const TELL_SEQ_DIGITS = 6; // then this process's count, so two messages of one millisecond keep their order
const MARKER = '.to-';
// A question is one line: control characters, line breaks included, become spaces.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
// An ask file: its question (JSON may escape each byte of it to two) and the record around it.
const ASK_FILE_MAX_BYTES = 2 * QUESTION_MAX_BYTES + 1024;
// The hook's command may wait this long (seconds) before Claude Code cancels it; the hook's own deadline is 5 s.
const HOOK_TIMEOUT_SECONDS = 10;
const HOOK_SCRIPT = fileURLToPath(new URL('../inbox-hook.mjs', import.meta.url));
let tellSeq = 0;

function checkId(unitId) {
  if (!ID_PATTERN.test(unitId)) throw new Error(`not a step id: ${String(unitId).slice(0, 60)}`);
}

/** A new file name of a step, `<unit>.<ms15>-<seq6>-<uuid>.<ext>`: names sort in time order and two writers never share one. */
function newFileName(unitId, ext) {
  tellSeq += 1;
  return `${unitId}.${String(Date.now()).padStart(TELL_TIME_DIGITS, '0')}-${String(tellSeq).padStart(TELL_SEQ_DIGITS, '0')}-${randomUUID()}.${ext}`;
}

/** The pattern of the names newFileName() gives a step for `ext` (the id is checked first: it goes into the pattern). */
const ownNames = (unitId, ext) => new RegExp(`^${unitId}\\.\\d{${TELL_TIME_DIGITS}}-\\d{${TELL_SEQ_DIGITS}}-[0-9a-f-]{36}\\.${ext}$`);

/** `text` cut to at most `maxBytes` UTF-8 bytes, never inside a character. */
export function cutToBytes(text, maxBytes) {
  let kept = '';
  let used = 0;
  for (const char of text) {
    used += Buffer.byteLength(char);
    if (used > maxBytes) break;
    kept += char;
  }
  return kept;
}

/** `text` as a question line: control characters (line breaks too) as spaces, trimmed, cut to QUESTION_MAX_BYTES. */
export const questionLine = (text) => cutToBytes(String(text).replace(CONTROL_CHARS, ' ').trim(), QUESTION_MAX_BYTES);

/**
 * Writes one message for a step as a file of its own.
 * @param {string} controlDir the run's control folder.
 * @param {string} unitId the step or item.
 * @param {{at: string, message: string, kind: 'tell' | 'answer' | 'approve', question?: string, now?: true}} record the
 *   message (control.mjs queueTell checks it; `now`: `tell --now`).
 * @throws {Error} for a bad step id, or a record over MESSAGE_FILE_MAX_BYTES.
 */
export function writeMessage(controlDir, unitId, record) {
  checkId(unitId);
  const line = `${JSON.stringify(record)}\n`;
  if (Buffer.byteLength(line) > MESSAGE_FILE_MAX_BYTES) throw new Error(`the message is over ${MESSAGE_FILE_MAX_BYTES} bytes as stored (quotes, backslashes and line breaks count twice)`);
  writeFileAtomic(join(controlDir, newFileName(unitId, 'tell')), line);
}

/**
 * The message files of a step, oldest first: an older runner's `<id>.tell`, then its own files in name (time) order.
 * @returns {string[]} full paths; none when the control folder is missing.
 */
export function messageFiles(controlDir, unitId) {
  checkId(unitId); // the id goes into a pattern below
  if (!existsSync(controlDir)) return [];
  const legacy = `${unitId}.tell`;
  const own = ownNames(unitId, 'tell');
  const names = readdirSync(controlDir);
  const ordered = [...names.filter((name) => name === legacy), ...names.filter((name) => own.test(name)).sort()];
  return ordered.map((name) => join(controlDir, name));
}

/**
 * The messages of one file as `{message, kind, question, now}`; a line without a kind (an older runner's) is a `tell`, one
 * without `now: true` is no `tell --now`. A link, a FIFO, a file over MESSAGE_FILE_MAX_BYTES and a line that is torn or holds
 * no message text give nothing.
 * @throws {Error} with the system's code when the file cannot be opened (ENOENT, EACCES, ...).
 */
export function readMessages(path) {
  const read = readRegularFile(path, MESSAGE_FILE_MAX_BYTES);
  if (!read.bytes) return [];
  return read.bytes.toString('utf8').split('\n').filter(Boolean).flatMap((line) => {
    try {
      const record = JSON.parse(line);
      return typeof record.message === 'string' ? [{ message: record.message, kind: record.kind ?? 'tell', question: record.question ?? null, now: record.now === true }] : [];
    } catch {
      return []; // a line torn by a killed writer of an older runner's file, or not a record
    }
  });
}

/** The marker that says session `key` has read message `file`. */
export const markerPath = (file, key) => `${file}${MARKER}${key}`;

/** Whether the step's boss has read message `file`. */
export const readByBoss = (file) => existsSync(markerPath(file, BOSS_KEY));

/** How many message files of a step its boss has not read (an older runner's `<id>.tell` counts as one; 0 with no control folder). */
export const unreadCount = (controlDir, unitId) => messageFiles(controlDir, unitId).filter((file) => !readByBoss(file)).length;

/**
 * Claims message `file` for session `key`: true when this call made the marker, false when it existed already.
 * @throws {Error} for any failure but EEXIST.
 */
export function claim(file, key) {
  try {
    closeSync(openSync(markerPath(file, key), 'wx', PRIVATE_FILE_MODE));
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}

/** Removes message `file` and every read marker of it. */
export function removeMessage(file) {
  const prefix = `${basename(file)}${MARKER}`;
  for (const name of readdirSync(dirname(file))) {
    if (name.startsWith(prefix)) rmSync(join(dirname(file), name), { force: true });
  }
  rmSync(file, { force: true });
}

/**
 * The session a hook call runs in: `boss` without an `agent_id` (only a subagent's input has one), `agent-<id>` for a safe id.
 * @param {unknown} input the parsed hook JSON.
 * @returns {string | null} null for input that is no object, or an `agent_id` unfit for a file name.
 */
export function keyOf(input) {
  if (input === null || typeof input !== 'object') return null;
  const agentId = input.agent_id;
  if (typeof agentId !== 'string' || agentId === '') return BOSS_KEY;
  return AGENT_ID_PATTERN.test(agentId) ? `agent-${agentId}` : null;
}

/** The owner's answer to the question the step waited on (step.mjs waitForOwner); a question kept empty is left out. */
export const answerText = (question, message) => `The owner answered your question${question ? ` ("${question}")` : ''}: ${message}. Continue the step and end with your STEP-RESULT line.`;

/** A `tell` for a running boss, put after one of its tool calls. */
export const bossText = (message) => `Message from the owner, sent while you worked: ${message}. Your running agents may have seen it too. Take it into account, continue the step, and tell any agent you start or resume about it.`;

/** A `tell` for an agent of a running step, put after one of its tool calls. */
export const agentText = (unitId, message) => `Message from the owner to long-run step ${unitId}, sent while you work: ${message}. Your lead gets it too. Apply it to your own task where it fits; your lead decides the rest.`;

/** The owner's change request (an `answer` or a `tell`) to a step that waited for approval after its `done` (step.mjs gate). */
export const reviewText = (message) => `The owner reviewed this step and asks for changes: ${message}. Make them, then end with your STEP-RESULT line.`;

/**
 * Writes `<runDir>/hooks.json`, the settings a step's child loads with `--settings`: the message hook after every tool call.
 * The command quotes both paths (a space in a folder stays one argument) and uses forward slashes on Windows.
 * @param {string} runDir the run folder.
 * @param {string} platform process.platform or a stand-in.
 * @returns {string} the file's path.
 */
export function writeHookSettings(runDir, platform) {
  const slashed = (path) => (platform === 'win32' ? path.replace(/\\/g, '/') : path);
  const command = `"${slashed(process.execPath)}" "${slashed(HOOK_SCRIPT)}"`;
  const settings = { hooks: { PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_SECONDS }] }] } };
  const path = join(runDir, 'hooks.json');
  writeFileAtomic(path, `${JSON.stringify(settings, null, 2)}\n`);
  return path;
}

/**
 * Writes one question a running step asks the owner (`long-run ask`) as a file of its own.
 * @param {string} controlDir the run's control folder.
 * @param {string} unitId the step or item that asks.
 * @param {string} question the question, stored as questionLine() of it (cli-control.mjs askCommand refuses an empty one).
 * @throws {Error} for a bad step id.
 */
export function writeAsk(controlDir, unitId, question) {
  checkId(unitId);
  writeFileAtomic(join(controlDir, newFileName(unitId, 'ask')), `${JSON.stringify({ at: new Date().toISOString(), question: questionLine(question) })}\n`);
}

/** The record of an ask file, or null for a link, a FIFO, a file over ASK_FILE_MAX_BYTES, no JSON, or a file gone since the listing. */
function readAsk(file) {
  let read;
  try {
    read = readRegularFile(file, ASK_FILE_MAX_BYTES);
  } catch (error) {
    if (error.code === 'ENOENT') return null; // an `answer` or the unit's final removed it after the listing
    throw error;
  }
  if (!read.bytes) return null;
  try {
    return JSON.parse(read.bytes.toString('utf8'));
  } catch {
    return null; // no ask record (ours are written whole by rename, so this is a file someone else put here)
  }
}

/**
 * The open questions of a step, oldest first.
 * @returns {{file: string, at: string | null, question: string}[]} `file`: the full path; `question`: questionLine() of the
 *   stored one; a file readAsk() gives nothing for, or with no question text, is left out; none with no control folder.
 * @throws {Error} with the system's code when an ask file cannot be read for another reason than being gone (EACCES, ...).
 */
export function openAsks(controlDir, unitId) {
  checkId(unitId); // the id goes into a pattern below
  if (!existsSync(controlDir)) return [];
  const own = ownNames(unitId, 'ask');
  const files = readdirSync(controlDir).filter((name) => own.test(name)).sort().map((name) => join(controlDir, name));
  return files.flatMap((file) => {
    const record = readAsk(file);
    const question = typeof record?.question === 'string' ? questionLine(record.question) : '';
    return question ? [{ file, at: typeof record.at === 'string' ? record.at : null, question }] : [];
  });
}

/** Removes ask files (one already gone is fine: an `answer` and the unit's final may both remove it). */
export function removeAsks(files) {
  for (const file of files) rmSync(file, { force: true });
}
