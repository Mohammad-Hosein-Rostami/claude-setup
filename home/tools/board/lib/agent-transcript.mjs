// What one subagent transcript shows so far, read incrementally from a stored byte offset (research-tui 3.4 and 3.5): times, tool
// calls by kind (the milestones of the progress formula), the brief's numbered steps, the last tool call in words ("doing now"),
// whether a call is still waiting for its result, whether and how the agent ended its turn, and its open background tasks.
// Exports: advanceCursor(cursor, file) -> cursor | null; emptyCursor(ino).
// Cursor: { version, ino, offset, startMs, lastMs, mtimeMs, calls, reads, edits, writes, checks, commits, reports, steps, tokens,
// lastTool: { name, text, atMs } | null, pending, endedMs, endedBy, reported, openTasks, pendingStops, stopped, lastTextChars, cwd,
// changedDirs, pendingDirs, shownPct, stepsSeen }; a cached cursor of another version is read again from offset 0 (one cached
// before `stopped` and `reported` reads as none of them, so the long lead transcript is not replayed).
// endedBy: `turn` (end_turn), `api-error`, `refusal` or `interrupt` (a user text starting `[Request interrupted by user`; it also
// clears pending and openTasks); a later call or task notice (it wakes the agent) clears it. reported: a `turn` end with a finished
// report line (REPORT_LINE) and no call since. openTasks (at most MAX_OPEN_TASKS, oldest dropped): opened only by a structured
// start (`toolUseResult.backgroundTaskId`, `async_launched` `agentId`), closed by its non-interim ending notice, a stop without error or a stop answered that the task is gone (STOP_GONE). stopped:
// { taskId: atMs } of the stops without error (at most MAX_STOPS, oldest dropped), only from a result to a stop call held here.
// changedDirs: the folders (newest first, at most MAX_DIRS) of the files the agent changed (Edit, Write, MultiEdit, NotebookEdit;
// not Bash: its cwd says nothing of where it writes, review C-1), counted only once the call's result came back without an error
// (a denied or failed call names nothing); pendingDirs holds them until then. They only MATCH an agent to a worktree of a repository
// the board already trusts (refresh.mjs); git never runs in them (review SEC-1 of 9ac483c3). A UNC or device path (`\\host`,
// `//host`) is never kept, so nothing ever touches another host. shownPct and stepsSeen belong to progress.mjs (they travel here).
// Format read (Claude Code 2.1.330, internal, observed): JSON lines with `timestamp`, `type` (user | assistant | attachment
// `queued_command`; others give only time and cwd), `cwd`, `message.content` (a string for the brief; blocks `tool_use` {name,
// input}, `text`, `tool_result`), user `toolUseResult`, assistant `message.stop_reason`, `message.usage`, `isApiErrorMessage`.
// Tokens (spec-tui-2 stat 3) = the last call's input, cache-write, cache-read and output tokens: the context so far (no sum).
// Invariants: never throws (a file gone or unreadable returns the old cursor); opens the transcript once, without waiting or
// following a link, and reads it only when that open file is a plain file (hooks/lib/plain-file.mjs: no FIFO swapped in after a
// look can block the refresh); reads at most MAX_READ_BYTES per call and only whole
// lines (the offset stops after the last newline, so a line being written is read next time); a line over MAX_PARSE_CHARS is not
// parsed, only its timestamp is taken; every text kept is stripped of control characters and cut.
import { fstatSync, readSync } from 'node:fs';
import { basename, dirname, isAbsolute } from 'node:path';
import { NOT_PLAIN_FILE, readPlainFileWith } from '../../../hooks/lib/plain-file.mjs';
import { NOTICE_TAG, noticeOf } from '../../agent-tree/lib/notice.mjs';

const CURSOR_VERSION = 2; // Replay from byte 0 to count task starts from before the upgrade.
const MAX_READ_BYTES = 4 * 1024 * 1024;
const MAX_PARSE_CHARS = 256 * 1024;
const MAX_TEXT_CHARS = 60;
const MAX_STEPS = 20;
const MAX_PATH_CHARS = 1024;
const MAX_DIRS = 4;
const MAX_PENDING = 16;
const MAX_OPEN_TASKS = 16; // Bound the cache size per agent.
const MAX_STOPS = 64; // Bound the cache size per cursor (the lead stops many agents in a long session).
const TASK_ID = /^\w{1,64}$/;
const INTERRUPTED = '[Request interrupted by user'; // Matches both plain and tool-use interrupts.
const STOP_TOOLS = new Set(['TaskStop', 'KillShell']);
// TaskStop's error for a task already ended or gone (observed 2.1.330); `cannot stop it` (the task still runs) is no such error.
const STOP_GONE = /^<tool_use_error>(?:Task \w+ is not running|No task found)/;
// A finished report (home/CLAUDE.md; it counts even while the agent waits on its own work), by its values only, so a quoted helper
// line (`verdict: pass`) is none: dev's `verdict:`, tess's `main:` and `done <feature> at <sha8>:` or `done failed:` (tess.md).
const REPORT_LINE = /^(?:verdict: (?:done|partial|blocked)\b|main: (?:ok|must-fix)\b|done (?:\S+ at [0-9a-f]{7,40}|failed):)/m;
const ENDED_STATUSES = new Set(['completed', 'failed', 'killed']);
const NOT_PLAIN_CODES = new Set(['ENOENT', 'ELOOP', 'ENOTDIR', 'EISDIR', NOT_PLAIN_FILE]); // not a plain file: no cursor
const REMOTE_PATH = /^[\\/]{2}/; // UNC `\\host\share`, `//host/share` and the mixed `/\host`, `\/host` (review SEC-8): never a folder of this machine
const NEWLINE = 0x0a;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
const TIMESTAMP = /"timestamp":"([0-9T:.\-]+Z?)"/;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const COMMIT = /\bgit\b[^|;&\n]*?\bcommit\b/g; // every commit of a chained command counts (writers commit after each step)
const CHECK = /\b(test|tests|vitest|jest|pytest|tsc|eslint|lint|typecheck|node --check|bash -n)\b/;
const REPORT_FILE = /report|-build\.md$|handover|handoff/i;
const NUMBERED_STEP = /^\s{0,3}(\d{1,2})[.)]\s+\S/gm;

const clean = (text) => String(text ?? '').replace(CONTROL_CHARS, ' ').trim().slice(0, MAX_TEXT_CHARS);

/** @returns {object} an empty cursor at byte 0 for the transcript with inode `ino` */
export const emptyCursor = (ino) => ({
  version: CURSOR_VERSION, ino, offset: 0, startMs: null, lastMs: null, mtimeMs: 0, calls: 0, reads: 0, edits: 0, writes: 0,
  checks: 0, commits: 0, reports: 0, steps: null, tokens: 0, lastTool: null, pending: false, endedMs: null, endedBy: null,
  reported: false, openTasks: [], pendingStops: {}, stopped: {}, lastTextChars: 0, cwd: null, changedDirs: [], pendingDirs: {}, shownPct: 0, stepsSeen: 0,
});

const USAGE_KEYS = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'];

/** @returns {number | null} the tokens of one call's usage, or null when the line has none */
function tokensOf(usage) {
  if (usage === null || typeof usage !== 'object') return null;
  const sum = USAGE_KEYS.reduce((acc, key) => acc + (Number.isFinite(usage[key]) ? usage[key] : 0), 0);
  return sum > 0 ? sum : null;
}

/** The brief's steps: the longest run 1..n of numbered lines (`1. ...`, `2) ...`), 0 when it has none. */
function stepsOf(brief) {
  const seen = new Set([...brief.matchAll(NUMBERED_STEP)].map((match) => Number(match[1])));
  let count = 0;
  while (count < MAX_STEPS && seen.has(count + 1)) count += 1;
  return count;
}

/** A tool call in words: Bash by its description, a file tool by the file's name, an agent by its description, the web by host. */
function toolText(name, input) {
  const file = typeof input?.file_path === 'string' ? basename(input.file_path) : typeof input?.notebook_path === 'string' ? basename(input.notebook_path) : null;
  if (name === 'Bash') return `Bash: ${clean(input?.description || String(input?.command ?? '').split(/\s+/).slice(0, 3).join(' '))}`;
  if (file !== null) return `${name} ${clean(file)}`;
  if (name === 'Agent' || name === 'Task') return `agent: ${clean(input?.description)}`;
  if (name === 'WebFetch') { try { return `web ${new URL(input.url).host}`; } catch { return 'web'; } }
  if (name === 'WebSearch') return `search ${clean(input?.query)}`;
  if (typeof input?.pattern === 'string') return `${name} ${clean(input.pattern)}`;
  return clean(name);
}

/** Counts one tool call into the cursor (mutates the cursor being built). */
function countCall(cursor, name, input, atMs) {
  cursor.calls += 1;
  const file = String(input?.file_path ?? '');
  if (name === 'Read') cursor.reads += 1;
  if (EDIT_TOOLS.has(name)) {
    cursor.edits += 1;
    if (name === 'Write') cursor.writes += 1;
    if (REPORT_FILE.test(file)) cursor.reports += 1;
  }
  if (name === 'Bash') {
    const command = String(input?.command ?? '');
    const commits = command.match(COMMIT)?.length ?? 0;
    if (commits > 0) cursor.commits += commits;
    else if (CHECK.test(command)) cursor.checks += 1;
  }
  cursor.lastTool = { name: clean(name), text: toolText(name, input), atMs };
  cursor.pending = true;
  cursor.endedMs = null;
  cursor.endedBy = null;
  cursor.reported = false;
}

/** @returns {string | null} a local absolute folder (not UNC, not too long), else null */
const localDir = (path) => (typeof path === 'string' && path.length <= MAX_PATH_CHARS && isAbsolute(path) && !REMOTE_PATH.test(path) ? path : null);

/** The folder of the file an edit call changes, held until its result. */
function holdDir(cursor, call) {
  if (!EDIT_TOOLS.has(String(call.name ?? '')) || typeof call.id !== 'string') return;
  const path = call.input?.file_path ?? call.input?.notebook_path;
  const dir = localDir(typeof path === 'string' ? dirname(path) : null);
  if (dir === null) return;
  const ids = Object.keys(cursor.pendingDirs);
  if (ids.length >= MAX_PENDING) delete cursor.pendingDirs[ids[0]];
  cursor.pendingDirs[call.id] = dir;
}

/** Keep the latest start for each task so repeats count once. */
function openTask(cursor, id) {
  if (typeof id !== 'string' || !TASK_ID.test(id)) return;
  cursor.openTasks = [...cursor.openTasks.filter((task) => task !== id), id].slice(-MAX_OPEN_TASKS);
}

/** Remove the ended task while keeping the remaining order. */
const closeTask = (cursor, id) => { cursor.openTasks = cursor.openTasks.filter((task) => task !== id); };

/** Read each notice on its own because one text can carry several. */
function closeEndedTasks(cursor, text) {
  if (!text.includes(NOTICE_TAG)) return;
  // Claude Code wakes the agent with the notice: its earlier turn end is over, so it never reads done before its next end
  Object.assign(cursor, { endedMs: null, endedBy: null });
  for (const part of text.split(NOTICE_TAG).slice(1)) {
    const notice = noticeOf(NOTICE_TAG + part);
    if (notice !== null && !notice.interim && ENDED_STATUSES.has(notice.status) && notice.childId !== null) closeTask(cursor, notice.childId);
  }
}

/** Read starts from structured results since result text can quote a file. */
function openStarted(cursor, result) {
  if (result === null || typeof result !== 'object') return;
  if (typeof result.backgroundTaskId === 'string') openTask(cursor, result.backgroundTaskId);
  if (result.status === 'async_launched' && typeof result.agentId === 'string') openTask(cursor, result.agentId);
}

/** Hold a stop call until its result confirms it. */
function holdStop(cursor, call) {
  if (!STOP_TOOLS.has(String(call.name ?? '')) || typeof call.id !== 'string') return;
  const taskId = call.input?.task_id ?? call.input?.shell_id;
  if (typeof taskId !== 'string' || !TASK_ID.test(taskId)) return;
  const ids = Object.keys(cursor.pendingStops);
  if (ids.length >= MAX_PENDING) delete cursor.pendingStops[ids[0]];
  cursor.pendingStops[call.id] = taskId;
}

/** Record a confirmed stop, newest last, so the oldest goes first past MAX_STOPS. */
function recordStop(cursor, taskId, atMs) {
  delete cursor.stopped[taskId];
  const ids = Object.keys(cursor.stopped);
  if (ids.length >= MAX_STOPS) delete cursor.stopped[ids[0]];
  cursor.stopped[taskId] = atMs;
}

/** Clear pending calls on their result, since edits and stops can fail; a stop's result also says whether the task is gone. */
function settleResults(cursor, content, atMs) {
  for (const block of content.filter((part) => part?.type === 'tool_result')) {
    const callId = block.tool_use_id;
    cursor.pending = false;
    if (typeof callId !== 'string') continue;
    const dir = cursor.pendingDirs[callId];
    const taskId = cursor.pendingStops[callId];
    delete cursor.pendingDirs[callId];
    delete cursor.pendingStops[callId];
    if (block.is_error === true) {
      if (typeof taskId === 'string' && textsOf(block.content).some((text) => STOP_GONE.test(text))) closeTask(cursor, taskId);
      continue;
    }
    if (typeof dir === 'string') cursor.changedDirs = [dir, ...cursor.changedDirs.filter((held) => held !== dir)].slice(0, MAX_DIRS);
    if (typeof taskId !== 'string') continue;
    closeTask(cursor, taskId);
    if (Number.isFinite(atMs)) recordStop(cursor, taskId, atMs);
  }
}

/** Read message text blocks and strings since tool results can quote files. */
function textsOf(content) {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => (block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []));
}

/** Prefer the API error marker because a synthetic error can use stop_sequence. */
function endOf(line) {
  if (line.isApiErrorMessage === true) return 'api-error';
  const reason = line.message?.stop_reason;
  if (reason === 'end_turn') return 'turn';
  return reason === 'refusal' ? 'refusal' : null;
}

/** Read brief steps, results and user text in transcript order. */
function foldUser(cursor, line, endMs) {
  const content = line.message?.content;
  if (typeof content === 'string' && cursor.steps === null) cursor.steps = stepsOf(content);
  if (Array.isArray(content)) settleResults(cursor, content, endMs);
  openStarted(cursor, line.toolUseResult);
  const texts = textsOf(content);
  for (const text of texts) closeEndedTasks(cursor, text);
  if (!texts.some((text) => text.startsWith(INTERRUPTED))) return;
  Object.assign(cursor, { endedMs: endMs, endedBy: 'interrupt', reported: false, pending: false, openTasks: [], pendingStops: {} });
}

/** Count assistant calls and record a turn ending when there is no tool call. */
function foldAssistant(cursor, line, endMs) {
  const content = line.message?.content;
  if (!Array.isArray(content)) return;
  cursor.tokens = tokensOf(line.message.usage) ?? cursor.tokens ?? 0;
  const calls = content.filter((block) => block?.type === 'tool_use');
  for (const call of calls) {
    countCall(cursor, String(call.name ?? '?'), call.input, endMs);
    holdDir(cursor, call);
    holdStop(cursor, call);
  }
  const texts = textsOf(content);
  const textChars = texts.reduce((sum, text) => sum + text.length, 0);
  if (textChars > 0) cursor.lastTextChars = textChars;
  const endedBy = calls.length === 0 ? endOf(line) : null;
  // a report stands through a woken turn that only answers (no call since it)
  const reported = endedBy === 'turn' && (cursor.reported || texts.some((text) => REPORT_LINE.test(text)));
  if (endedBy !== null) Object.assign(cursor, { endedMs: endMs, endedBy, reported });
}

/** Read queued notices since other attachments can quote files. */
function foldAttachment(cursor, line) {
  if (line.attachment?.type !== 'queued_command') return;
  const { prompt } = line.attachment;
  closeEndedTasks(cursor, typeof prompt === 'string' ? prompt : JSON.stringify(prompt ?? null));
}

/** Folds one parsed line into the cursor. */
function foldLine(cursor, line) {
  const atMs = Date.parse(line.timestamp ?? '');
  if (Number.isFinite(atMs)) {
    cursor.startMs ??= atMs;
    cursor.lastMs = Math.max(cursor.lastMs ?? atMs, atMs);
  }
  if (typeof line.cwd === 'string') cursor.cwd = line.cwd;
  const endMs = Number.isFinite(atMs) ? atMs : cursor.lastMs;
  if (line.type === 'user') foldUser(cursor, line, endMs);
  else if (line.type === 'assistant') foldAssistant(cursor, line, endMs);
  else if (line.type === 'attachment') foldAttachment(cursor, line);
}

/** Folds one raw line: parsed when small enough, else only its timestamp. */
function foldRaw(cursor, raw) {
  if (raw.length > MAX_PARSE_CHARS) {
    const atMs = Date.parse(TIMESTAMP.exec(raw.slice(0, MAX_PARSE_CHARS))?.[1] ?? '');
    if (Number.isFinite(atMs)) { cursor.startMs ??= atMs; cursor.lastMs = Math.max(cursor.lastMs ?? atMs, atMs); }
    return;
  }
  try {
    const line = JSON.parse(raw);
    if (line !== null && typeof line === 'object') foldLine(cursor, line);
  } catch {
    // not JSON (a line cut by a skip): nothing to count
  }
}

/** The new bytes of the open file from `offset`, at most MAX_READ_BYTES. */
function readFrom(fd, offset, size) {
  const length = Math.min(size - offset, MAX_READ_BYTES);
  const buffer = Buffer.alloc(length);
  return buffer.subarray(0, readSync(fd, buffer, 0, length, offset));
}

/** The cursor after the new whole lines of the open transcript `fd` (a plain file, `info` its fstat). */
function advanceOpen(cursor, fd, info) {
  const fresh = cursor === undefined || cursor === null || cursor.version !== CURSOR_VERSION
    || cursor.ino !== info.ino || info.size < cursor.offset;
  const base = fresh ? emptyCursor(info.ino) : cursor;
  // Copy the mutable collections so a cursor read from the cache is never changed in place.
  const next = { ...base, lastTool: fresh ? null : cursor.lastTool, mtimeMs: info.mtimeMs, changedDirs: [...(base.changedDirs ?? [])],
    pendingDirs: { ...(base.pendingDirs ?? {}) }, openTasks: [...(base.openTasks ?? [])], pendingStops: { ...(base.pendingStops ?? {}) },
    stopped: { ...(base.stopped ?? {}) }, reported: base.reported === true };
  delete next.fileDir; // fields of older cursor shapes
  delete next.readDirs;
  if (info.size === next.offset) return next;
  const buffer = readFrom(fd, next.offset, info.size);
  const end = buffer.lastIndexOf(NEWLINE);
  if (end < 0) {
    if (buffer.length === MAX_READ_BYTES) next.offset += buffer.length; // one giant line: skip it, its rest is not JSON
    return next;
  }
  for (const raw of buffer.subarray(0, end).toString('utf8').split('\n')) if (raw) foldRaw(next, raw);
  next.offset += end + 1;
  return next;
}

/**
 * The cursor after the file's new whole lines.
 * @param {object | undefined} cursor the stored cursor (read from byte 0 when missing or for another version, inode or a shorter file)
 * @param {string} file the transcript (a plain file; a link is refused)
 * @returns {object | null} the new cursor (a copy), or null when the file is not a plain file
 */
export function advanceCursor(cursor, file) {
  try {
    return readPlainFileWith(file, (fd) => advanceOpen(cursor, fd, fstatSync(fd)));
  } catch (error) {
    if (NOT_PLAIN_CODES.has(error?.code)) return null; // missing, a link, a FIFO or a folder: no transcript here
    return cursor ?? null; // unreadable while reading: the old facts stay
  }
}
