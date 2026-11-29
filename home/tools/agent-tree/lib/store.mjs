// The agent-tree store: where each agent's facts are kept for good, one file per transcript, and the cursors that say how far
// each transcript was read.
// Exports: storeRoot(env, override), projectKey(slug), CURSOR_MAX_BYTES, sessionFolders(root, key, session),
//   readCursors(projectDir, session), writeCursors(projectDir, session, cursors), appendEvents(sessionDir, author, events),
//   readEvents(sessionDir, author).
// Layout under the root (default ~/.claude/state/agent-tree/v1): `<key>/<session>.json` the cursors, `<key>/<session>.lock` the
// lock of a sync pass, `<key>/<session>/<author>.jsonl` the events of one transcript (author `main` or an agent id).
// Invariants:
// - Folders 0700 and files 0600, checked with session-store's rules (no link followed, this user's own) before any write.
// - Nothing here deletes or prunes: every session-store write passes { sweep: false }, and events are only appended.
// - The writer and the reader share EVENT_MAX_BYTES (UTF-8 bytes of one line): a longer line is never written and never read.
// - An author name or a session id reaches a path only after its regex check.
import { createHash } from 'node:crypto';
import { readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { appendPlainFile, readPlainFileWith } from '../../../hooks/lib/plain-file.mjs';
import {
  isPrivateFile, isSessionId, lstatOrNull, privateFolder, readSessionFile, writeSessionFile,
} from '../../../hooks/lib/session-store.mjs';
import { EVENT_MAX_BYTES } from './events.mjs';

/** The most bytes a cursor file may hold, on write and on read. */
export const CURSOR_MAX_BYTES = 256 * 1024;
const CURSOR_VERSION = 1;
const AUTHOR = /^[A-Za-z0-9]{1,40}$/; // `main` or an agent id (board's TRANSCRIPT rule, board/lib/agents.mjs)
const PROJECT_HASH_CHARS = 16;
const NEWLINE = 0x0a;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The store's root folder.
 * @param {Record<string, string | undefined>} env the environment (HOME, else USERPROFILE on Windows)
 * @param {string | undefined} override the `--state-dir` folder, used as it is
 * @returns {string} the root path (not created here)
 */
export function storeRoot(env, override) {
  return override ?? join(env.HOME || env.USERPROFILE || homedir(), '.claude', 'state', 'agent-tree', 'v1');
}

/**
 * The store folder name of a project. A Claude Code slug is a safe name already; any other (over 100 chars, odd characters) is
 * hashed, so an untrusted slug never reaches a path.
 * @param {string} slug the project folder name under the projects folder
 * @returns {string} the slug when it passes isSessionId, else `p-` and the first 16 hex of its sha256
 */
export function projectKey(slug) {
  if (isSessionId(slug)) return slug;
  return `p-${createHash('sha256').update(slug).digest('hex').slice(0, PROJECT_HASH_CHARS)}`;
}

/** @returns {boolean} true when path is a private folder (made 0700 when missing); false for a link, a file or another owner */
function isUsableFolder(path) {
  try {
    return privateFolder(path) !== undefined;
  } catch {
    return false; // the folder could not be made or checked: unusable, as a link is
  }
}

/**
 * The folders of one session's store, checked top-down (root, project, session) so a planted link anywhere in the chain fails
 * closed before anything is written.
 * @param {string} root the store root (storeRoot)
 * @param {string} key the project key (projectKey)
 * @param {string} session the session id
 * @returns {{ projectDir: string, sessionDir: string } | { problem: string }} the folders, or the first unusable one as a problem
 */
export function sessionFolders(root, key, session) {
  if (!isSessionId(key) || !isSessionId(session)) return { problem: 'store unusable: bad project key or session id' };
  const projectDir = join(root, key);
  const sessionDir = join(projectDir, session);
  for (const path of [root, projectDir, sessionDir]) if (!isUsableFolder(path)) return { problem: `store unusable: ${path}` };
  return { projectDir, sessionDir };
}

const isCursorEntry = (entry) => isObject(entry) && Number.isSafeInteger(entry.offset) && entry.offset >= 0
  && typeof entry.ino === 'number' && (entry.lastMessageId === null || typeof entry.lastMessageId === 'string');

const isCursors = (value) => isObject(value) && value.v === CURSOR_VERSION && isObject(value.files)
  && Object.values(value.files).every(isCursorEntry);

/**
 * The cursors of a session: `{ v: 1, files: { <author>: { ino, offset, lastMessageId } }, cwd, firstAt, lastAt }`.
 * @param {string} projectDir the project's store folder
 * @param {string} session the session id
 * @returns {object | null | undefined} the cursors; null when none are stored yet; undefined when the file is unusable, over
 *   CURSOR_MAX_BYTES, not JSON or not the v1 shape
 */
export function readCursors(projectDir, session) {
  const text = readSessionFile(projectDir, session, CURSOR_MAX_BYTES);
  if (text === null || text === undefined) return text;
  try {
    const cursors = JSON.parse(text);
    return isCursors(cursors) ? cursors : undefined;
  } catch {
    return undefined; // not JSON: not written by this store
  }
}

/**
 * Stores the cursors of a session (temp file and rename, never swept).
 * @param {string} projectDir the project's store folder
 * @param {string} session the session id
 * @param {object} cursors the v1 cursors
 * @returns {boolean} false when over CURSOR_MAX_BYTES, the store is unusable or the write failed
 */
export function writeCursors(projectDir, session, cursors) {
  const text = JSON.stringify(cursors);
  if (Buffer.byteLength(text) > CURSOR_MAX_BYTES) return false;
  return writeSessionFile(projectDir, session, text, { sweep: false });
}

/** @returns {boolean} true when the plain file at path is empty or ends with a newline */
function endsWithNewline(path) {
  return readPlainFileWith(path, (fd, size) => {
    if (size === 0) return true;
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, size - 1);
    return last[0] === NEWLINE;
  });
}

/**
 * Appends events to `<sessionDir>/<author>.jsonl` in one write, one JSON line each. A torn last line left by a crash gets its
 * newline first, so the new lines stay whole. A line over EVENT_MAX_BYTES is not written.
 * @param {string} sessionDir the session's store folder (sessionFolders)
 * @param {string} author `main` or an agent id
 * @param {object[]} events the events to add
 * @returns {boolean} true when written (or nothing to write); false for a bad author, an unusable file or a failed write
 */
export function appendEvents(sessionDir, author, events) {
  try {
    if (!AUTHOR.test(author)) return false;
    const path = join(sessionDir, `${author}.jsonl`);
    const existing = lstatOrNull(path);
    if (existing !== null && !isPrivateFile(existing)) return false;
    const lines = events.map((event) => JSON.stringify(event)).filter((line) => Buffer.byteLength(line) <= EVENT_MAX_BYTES);
    if (lines.length === 0) return true;
    const tornFix = existing !== null && !endsWithNewline(path) ? '\n' : '';
    return appendPlainFile(path, `${tornFix}${lines.join('\n')}\n`);
  } catch {
    return false; // a link, a FIFO or a failed write: nothing appended, and the caller keeps its cursor
  }
}

/** @returns {object | null} the event of one stored line, or null for a line over the cap, a torn line or no id */
function parseLine(line) {
  if (line === '' || Buffer.byteLength(line) > EVENT_MAX_BYTES) return null;
  try {
    const event = JSON.parse(line);
    return isObject(event) && typeof event.id === 'string' ? event : null;
  } catch {
    return null; // a line torn by a crash
  }
}

/**
 * The stored events of one transcript, each id once: the last line of an id wins (a pass repeated after a crash writes a longer
 * `usage`), at the place of its first line.
 * @param {string} sessionDir the session's store folder
 * @param {string} author `main` or an agent id
 * @returns {object[] | null} the events in file order; [] when the file is missing; null when the author is bad or the file is
 *   unusable or unreadable, so a caller never reads a broken store as "no events" (P3)
 */
export function readEvents(sessionDir, author) {
  if (!AUTHOR.test(author)) return null;
  const path = join(sessionDir, `${author}.jsonl`);
  try {
    const file = lstatOrNull(path);
    if (file === null) return [];
    if (!isPrivateFile(file)) return null;
    const text = readPlainFileWith(path, (fd, size) => {
      const buffer = Buffer.alloc(size);
      return buffer.toString('utf8', 0, readSync(fd, buffer, 0, size, 0));
    });
    const byId = new Map(); // Map.set on a known key keeps its first place
    for (const event of text.split('\n').map(parseLine)) if (event !== null) byId.set(event.id, event);
    return [...byId.values()];
  } catch {
    return null; // unreadable (a link, a FIFO, EACCES): not the same as nothing stored
  }
}
