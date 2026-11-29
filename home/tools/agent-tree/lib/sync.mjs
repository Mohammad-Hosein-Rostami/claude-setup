// The agent-tree sync: copies the new lines of a session's transcripts, as events, into the store (lib/store.mjs).
// Exports: syncSession({ projectsDir, root, session, budgetMs, skipTemp }), syncAll({ projectsDir, root, sinceMs, budgetMs }),
//   each -> { events, files, sessions, more, problem, skipped }.
// A pass: read the cursors without the lock; derive the events (lib/events.mjs) of the whole new lines of each changed
// transcript; then, under one withSessionLock, read the cursors again, append the events of each file whose cursor nobody moved
// in between and write the cursors. Passes repeat while bytes are left and the budget allows.
// Invariants:
// - The locked turn only re-reads the cursors, appends prepared lines and writes the cursors (milliseconds; session-lock takes a
//   lock held over 5 s from its holder). Two passes at once append each file's lines once: the second sees a moved cursor.
// - A crash between the append and the cursor write repeats the append with the same event ids; readers keep the last one.
// - Transcripts are read without following a link or waiting on a FIFO (plain-file.mjs). A file that shrank or got a new inode
//   is read again from 0; a deleted one keeps its cursor and its events. Nothing in the store is deleted.
// - Paths are built only from checked names: a session id (isSessionId), an agent id (AGENT_TRANSCRIPT) and projectKey(slug).
// - No problem text holds transcript text: only ids, counts, error codes and paths built here.
import { fstatSync, lstatSync, readdirSync, readSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { NOT_PLAIN_FILE, readPlainFileWith } from '../../../hooks/lib/plain-file.mjs';
import { withSessionLock } from '../../../hooks/lib/session-lock.mjs';
import { isSessionId, writeSessionFile } from '../../../hooks/lib/session-store.mjs';
import { findTranscript } from '../../board/lib/refresh.mjs';
import { readPart } from '../../board/lib/read-part.mjs';
import { TEMP_PROJECT_SLUG } from '../../disk-free/lib/clean-rules.mjs';
import { eventsOf } from './events.mjs';
import { appendEvents, projectKey, readCursors, sessionFolders, writeCursors } from './store.mjs';

const MAX_READ_BYTES = 4 * 1024 * 1024; // per file and pass, as board/lib/agent-transcript.mjs
const PASS_MAX_FILES = 100; // files with new lines per pass: keeps one locked turn far under session-lock's 5 s
const META_BYTES = 4096;
const NEWLINE = 0x0a;
const MAIN = 'main';
const SUBAGENTS = 'subagents';
const LAST_SYNC = 'last-sync';
const AGENT_TRANSCRIPT = /^agent-([A-Za-z0-9]{1,40})\.jsonl$/; // board/lib/agents.mjs TRANSCRIPT
const SESSION_TRANSCRIPT = /^(.+)\.jsonl$/;
const NOT_PLAIN_CODES = new Set(['ENOENT', 'ELOOP', 'ENOTDIR', 'EISDIR', NOT_PLAIN_FILE]); // gone, a link, a FIFO: not read
const EMPTY = Object.freeze({ events: 0, files: 0, sessions: 0, more: false, problem: null, skipped: false });

// The folders read here belong to Claude Code: one that vanished or cannot be read holds nothing to sync (as board/lib/agents.mjs).
const namesIn = (folder) => { try { return readdirSync(folder); } catch { return []; } };
const statOf = (path) => { try { return lstatSync(path); } catch { return null; } };
const deadlineOf = (startMs, budgetMs) => (budgetMs === undefined ? Infinity : startMs + budgetMs);
const unusableCursors = ({ projectDir, session }) => `store unusable: ${join(projectDir, `${session}.json`)}`;
const earliest = (first, second) => (first === null || (second !== null && second < first) ? second : first);
const latest = (first, second) => (first === null || (second !== null && second > first) ? second : first);

/** @returns {boolean} true when both cursor entries are missing, or both hold the same ino, offset and lastMessageId */
function sameEntry(first, second) {
  if (first === undefined || second === undefined) return first === second;
  return first.ino === second.ino && first.offset === second.offset && first.lastMessageId === second.lastMessageId;
}

/** The session's transcripts: main first, then the agents by id (`main` is never an agent id; other names are not read). */
function transcriptsOf(slugPath, session) {
  const subagentsDir = join(slugPath, session, SUBAGENTS);
  const agentIds = namesIn(subagentsDir).map((name) => AGENT_TRANSCRIPT.exec(name)?.[1])
    .filter((id) => id !== undefined && id !== MAIN).sort();
  return [
    { author: MAIN, path: join(slugPath, `${session}.jsonl`), metaPath: null },
    ...agentIds.map((id) => ({
      author: id, path: join(subagentsDir, `agent-${id}.jsonl`), metaPath: join(subagentsDir, `agent-${id}.meta.json`) })),
  ];
}

/** @returns {boolean} true when the plain file at path differs from its cursor entry (new bytes, shrank, a new inode) */
function hasNewBytes(path, entry) {
  const stats = statOf(path);
  if (!stats?.isFile()) return false;
  return entry === undefined ? stats.size > 0 : stats.ino !== entry.ino || stats.size !== entry.offset;
}

function readAt(fd, position, length) {
  const buffer = Buffer.alloc(length);
  return buffer.subarray(0, readSync(fd, buffer, 0, length, position));
}

/** @returns {{ offset: number, text: string }[]} the non-empty lines of buffer up to its last newline at `end` */
function splitLines(buffer, start, end) {
  const lines = [];
  for (let from = 0; from <= end;) {
    const to = buffer.indexOf(NEWLINE, from);
    if (to > from) lines.push({ offset: start + from, text: buffer.toString('utf8', from, to) });
    from = to + 1;
  }
  return lines;
}

/** @returns {number} the file position of the first newline at or after `from`, or -1 when the line is still being written */
function findNewline(fd, from, size) {
  for (let at = from; at < size;) {
    const window = readAt(fd, at, Math.min(size - at, MAX_READ_BYTES));
    if (window.length === 0) break;
    const found = window.indexOf(NEWLINE);
    if (found >= 0) return at + found;
    at += window.length;
  }
  return -1;
}

/** The whole new lines of an open transcript after its cursor entry: { ino, fresh, startOffset, offset (the new cursor), lines,
 * more (lines may be left past the window) }. A line alone over the window comes as `text: null`; one being written comes later. */
function readWindow(fd, size, entry) {
  const { ino } = fstatSync(fd);
  const fresh = entry === undefined || entry.ino !== ino || size < entry.offset;
  const startOffset = fresh ? 0 : entry.offset;
  const unchanged = { ino, fresh, startOffset, offset: startOffset, lines: [], more: false };
  if (size === startOffset) return unchanged;
  const buffer = readAt(fd, startOffset, Math.min(size - startOffset, MAX_READ_BYTES));
  const end = buffer.lastIndexOf(NEWLINE);
  if (end >= 0) return { ...unchanged, offset: startOffset + end + 1, lines: splitLines(buffer, startOffset, end),
    more: startOffset + buffer.length < size };
  if (buffer.length < MAX_READ_BYTES) return unchanged;
  const lineEnd = findNewline(fd, startOffset + buffer.length, size);
  if (lineEnd < 0) return unchanged;
  return { ...unchanged, offset: lineEnd + 1, lines: [{ offset: startOffset, text: null }], more: lineEnd + 1 < size };
}

/** @returns {object | null} readWindow's result, or null when the transcript is gone, a link, a FIFO or a folder */
function readNewLines(path, entry) {
  try {
    return readPlainFileWith(path, (fd, size) => readWindow(fd, size, entry));
  } catch (error) {
    if (NOT_PLAIN_CODES.has(error?.code)) return null;
    throw error;
  }
}

/** An agent's meta file as agents.mjs metaOf reads it: {} when missing or not a JSON object. */
function metaOf(metaPath) {
  try {
    const meta = JSON.parse(readPart(metaPath, META_BYTES, false)?.text ?? 'null');
    return meta !== null && typeof meta === 'object' ? meta : {};
  } catch {
    return {}; // unreadable or not JSON: the agent's self event has no meta fields
  }
}

/**
 * Without the lock: { author, before, after, events, firstAt, lastAt, cwd, more } of a transcript's new whole lines, or null when
 * it has none (a file that shrank or got a new inode with no whole line yet is read from 0 again next time, so it needs no entry).
 */
function prepareFile(transcript, cursors) {
  const before = cursors?.files[transcript.author];
  const read = readNewLines(transcript.path, before);
  if (read === null || read.lines.length === 0) return null;
  const meta = read.startOffset === 0 && transcript.metaPath !== null ? metaOf(transcript.metaPath) : {};
  const lastMessageId = read.fresh ? null : before.lastMessageId;
  const derived = eventsOf(transcript.author, read.lines, { meta, startOffset: read.startOffset, lastAt: cursors?.lastAt ?? null, lastMessageId });
  const self = transcript.author === MAIN ? derived.events.find((event) => event.kind === 'self') : undefined;
  return { author: transcript.author, before, after: { ino: read.ino, offset: read.offset, lastMessageId: derived.lastMessageId ?? null },
    events: derived.events, firstAt: derived.firstAt, lastAt: derived.lastAt, cwd: self?.cwd ?? null, more: read.more };
}

/** The cursors after the applied files: their entries, main's cwd, and firstAt/lastAt widened. */
function nextCursors(current, files, applied) {
  return {
    v: 1, files,
    cwd: applied.find((item) => item.cwd !== null)?.cwd ?? current?.cwd ?? null,
    firstAt: applied.reduce((at, item) => earliest(at, item.firstAt), current?.firstAt ?? null),
    lastAt: applied.reduce((at, item) => latest(at, item.lastAt), current?.lastAt ?? null),
  };
}

/** The locked turn: re-read the cursors, append each file whose entry is still the one read before, write the cursors.
 * @returns {{ applied, raced, failed } | { problem } | undefined} undefined when the lock stayed busy (session-lock) */
function commitPass(context, prepared) {
  const { projectDir, sessionDir, session } = context;
  return withSessionLock(projectDir, session, () => {
    const current = readCursors(projectDir, session);
    if (current === undefined) return { problem: unusableCursors(context) };
    const files = { ...current?.files };
    const outcome = { applied: [], raced: false, failed: false };
    for (const item of prepared) {
      if (!sameEntry(files[item.author], item.before)) outcome.raced = true; // another pass read this file first
      else if (!appendEvents(sessionDir, item.author, item.events)) outcome.failed = true;
      else {
        files[item.author] = item.after;
        outcome.applied.push(item);
      }
    }
    if (outcome.applied.length > 0 && !writeCursors(projectDir, session, nextCursors(current, files, outcome.applied))) {
      return { problem: `cursor write failed for session ${session}` };
    }
    return outcome;
  });
}

/** One pass over the session (see the header). @returns {{ applied: object[], more: boolean, busy: boolean, problem: string | null }} */
function runPass(context) {
  const cursors = readCursors(context.projectDir, context.session);
  if (cursors === undefined) return { applied: [], more: false, busy: false, problem: unusableCursors(context) };
  const changed = transcriptsOf(context.slugPath, context.session)
    .filter((transcript) => hasNewBytes(transcript.path, cursors?.files[transcript.author]));
  const prepared = [];
  let next = 0;
  for (; next < changed.length && prepared.length < PASS_MAX_FILES; next += 1) {
    const item = prepareFile(changed[next], cursors);
    if (item !== null) prepared.push(item);
  }
  const isCut = next < changed.length;
  if (prepared.length === 0) return { applied: [], more: isCut, busy: false, problem: null };
  const outcome = commitPass(context, prepared);
  // a busy lock is no problem: these events are dropped, and the next run reads the same lines again
  if (outcome === undefined) return { applied: [], more: true, busy: true, problem: null };
  if ('problem' in outcome) return { applied: [], more: false, busy: false, problem: outcome.problem };
  const more = isCut || outcome.raced || outcome.applied.some((item) => item.more);
  return { applied: outcome.applied, more, busy: false, problem: outcome.failed ? `append failed for session ${context.session}` : null };
}

/** Passes over one session folder until no bytes are left, a problem, a busy lock or the deadline. */
function syncFolder({ root, slugPath, session, deadline }) {
  const folders = sessionFolders(root, projectKey(basename(slugPath)), session);
  if ('problem' in folders) return { ...EMPTY, problem: folders.problem };
  const context = { ...folders, slugPath, session };
  const authors = new Set();
  let events = 0;
  let pass = { more: false, problem: null };
  try {
    do {
      pass = runPass(context);
      for (const item of pass.applied) authors.add(item.author);
      events += pass.applied.reduce((sum, item) => sum + item.events.length, 0);
    } while (pass.more && !pass.busy && pass.problem === null && Date.now() < deadline);
  } catch (error) {
    // an unreadable transcript or folder (EACCES, EIO ...): the code only, never a message that could quote a line
    pass = { more: false, problem: `sync failed for session ${session}: ${error?.code ?? error?.name}` };
  }
  return { ...EMPTY, events, files: authors.size, more: pass.more, problem: pass.problem };
}

/** Writes `<root>/last-sync.json`, the record of this run, and returns the result. */
function finish(root, startMs, result) {
  const record = { at: new Date().toISOString(), ok: result.problem === null, problem: result.problem, sessions: result.sessions,
    events: result.events, ms: Date.now() - startMs };
  // a failed write adds no problem: this file is only the run's record, and the printed line still tells
  writeSessionFile(root, LAST_SYNC, JSON.stringify(record), { sweep: false });
  return result;
}

/**
 * Syncs one session: its main transcript and every agent transcript under it.
 * @param {{ projectsDir: string, root: string, session: string, budgetMs?: number, skipTemp?: boolean }} request budgetMs: no
 *   new pass starts after it (undefined: no deadline); skipTemp: a throwaway project (TEMP_PROJECT_SLUG) writes nothing
 * @returns {{ events, files, sessions, more, problem, skipped }} files: authors whose cursor moved; sessions: 1 when synced
 *   without a problem; more: bytes are left for another run
 */
export function syncSession({ projectsDir, root, session, budgetMs, skipTemp }) {
  const startMs = Date.now();
  const transcript = findTranscript(session, projectsDir);
  if (transcript === null) return finish(root, startMs, { ...EMPTY, problem: `no transcript for session ${session}` });
  const slugPath = dirname(transcript);
  if (skipTemp && TEMP_PROJECT_SLUG.test(basename(slugPath))) return { ...EMPTY, skipped: true };
  const synced = syncFolder({ root, slugPath, session, deadline: deadlineOf(startMs, budgetMs) });
  return finish(root, startMs, { ...synced, sessions: synced.problem === null ? 1 : 0 });
}

/** @returns {boolean} true when the session's transcript, or one of its agent transcripts, changed at or after sinceMs */
function changedSince(slugPath, session, sinceMs) {
  const main = statOf(join(slugPath, `${session}.jsonl`));
  if (!main?.isFile()) return false;
  if (main.mtimeMs >= sinceMs) return true;
  const subagentsDir = join(slugPath, session, SUBAGENTS);
  return namesIn(subagentsDir).some((name) => AGENT_TRANSCRIPT.test(name) && (statOf(join(subagentsDir, name))?.mtimeMs ?? -1) >= sinceMs);
}

/** @returns {{ slugPath: string, session: string }[]} every session of every project folder (not a temp one) changed since sinceMs */
function sessionsSince(projectsDir, sinceMs) {
  return namesIn(projectsDir).filter((slug) => !TEMP_PROJECT_SLUG.test(slug)).flatMap((slug) => {
    const slugPath = join(projectsDir, slug);
    if (!statOf(slugPath)?.isDirectory()) return [];
    return namesIn(slugPath).map((name) => SESSION_TRANSCRIPT.exec(name)?.[1])
      .filter((session) => isSessionId(session) && changedSince(slugPath, session, sinceMs))
      .map((session) => ({ slugPath, session }));
  });
}

/**
 * Syncs every session of every project folder but the temp ones, one after another; a session's problem does not stop the rest.
 * @param {{ projectsDir: string, root: string, sinceMs: number, budgetMs?: number }} request sinceMs: sessions changed at or after
 *   it (0: all); budgetMs: no new session or pass starts after it (undefined: no deadline)
 * @returns {object} as syncSession; problem `<n> of <m> sessions failed: <first problem>`
 */
export function syncAll({ projectsDir, root, sinceMs, budgetMs }) {
  const startMs = Date.now();
  const deadline = deadlineOf(startMs, budgetMs);
  const sessions = sessionsSince(projectsDir, sinceMs);
  const total = { ...EMPTY };
  const problems = [];
  let tried = 0;
  for (; tried < sessions.length && Date.now() < deadline; tried += 1) {
    const synced = syncFolder({ root, ...sessions[tried], deadline });
    total.events += synced.events;
    total.files += synced.files;
    total.more ||= synced.more;
    if (synced.problem === null) total.sessions += 1;
    else problems.push(synced.problem);
  }
  total.more ||= tried < sessions.length;
  const problem = problems.length === 0 ? null : `${problems.length} of ${tried} sessions failed: ${problems[0]}`;
  return finish(root, startMs, { ...total, problem });
}
