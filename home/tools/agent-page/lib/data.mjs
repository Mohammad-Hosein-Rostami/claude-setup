// The JSON answers of the agent page: the sessions of the agent-tree store and the tree of one session, synced first when due.
// Exports: sessionsData(root, { nowMs }) -> the /api/sessions body or { problem }; treeData({ root, projectsDir, session, node,
//   nowMs }) -> { status, body } of /api/tree.
// Invariants:
// - Reads the store only (readCursors, readSessionFile, readEvents of `main` for the first prompt, buildTree; a stat walk for its
//   size); the one write is the page's sync, through syncSession, at most once per SYNC_EVERY_MS per session and only when the
//   session's transcript exists.
// - `stale` is the page's own mark (the CLI's tree has none): an agent in an open state with no record of its own or of a
//   descendant for over STALE_MS.
// - A session or node id reaches a path only after its regex check (isSessionId, NODE_ID).
// - A file-system error is "store unusable", never an empty store (P3); no link is followed (every check is an lstat).
// - No env and no clock: root, projectsDir and nowMs are passed in.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isSessionId, lstatOrNull, readSessionFile } from '../../../hooks/lib/session-store.mjs';
import { readCursors, readEvents } from '../../agent-tree/lib/store.mjs';
import { syncSession } from '../../agent-tree/lib/sync.mjs';
import { STATE, buildTree, msOf } from '../../agent-tree/lib/tree.mjs';
import { findTranscript } from '../../board/lib/refresh.mjs';

const SYNC_EVERY_MS = 2000;
const SYNC_BUDGET_MS = 1000; // the sync blocks this answer: no new pass starts after 1 s
const TIMELINE_SHOWN = 300;
const HISTORY_SHOWN = 500;
const ACTIVE_MS = 5 * 60 * 1000;
// Over the 2 h a background command may run (home/CLAUDE.md), so an agent waiting on one is not marked stale.
const STALE_MS = 3 * 60 * 60 * 1000;
const OPEN_STATES = new Set([STATE.RUNNING, STATE.WAITING, STATE.ASKING, STATE.REPORTING, STATE.SENT_BACK]);
const PROMPT_CHARS = 120;
const MAIN = 'main';
const LAST_SYNC = 'last-sync';
const LAST_SYNC_MAX_BYTES = 4096;
const CURSORS_SUFFIX = '.json';
const MAIN_FILE = 'main.jsonl';
const AUTHOR_FILE = /^[A-Za-z0-9]{1,40}\.jsonl$/;
const NODE_ID = /^[A-Za-z0-9]{1,40}$/; // `main` or an agent id
const UNREADABLE = Object.freeze({ unreadable: true });

const lastPageSyncMs = new Map(); // session -> nowMs of this page's last sync of it
// session -> { lastAt, prompt }: main.jsonl is read again only when lastAt moved and no prompt was found yet
const promptCache = new Map();

const unusableText = (path) => `store unusable: ${path}`;
const errorAnswer = (status, error) => ({ status, body: { error } });
const textOrNull = (value) => (typeof value === 'string' ? value : null);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFileSystemError = (error) => typeof error?.code === 'string';
const isFolder = (path) => lstatOrNull(path)?.isDirectory() === true; // from lstat: a link is no folder

// keyFoldersOf and the session lookup are copies of agent-tree.mjs's own (not exported there).
/** @returns {string[] | null} the project folders of the store (sorted); [] for a missing root; null when the root is no folder */
function keyFoldersOf(root) {
  const stat = lstatOrNull(root);
  if (stat === null) return [];
  if (!stat.isDirectory()) return null;
  return readdirSync(root).filter((key) => isSessionId(key) && isFolder(join(root, key))).sort();
}

/** @returns {number} the agent count of a session folder: its `<author>.jsonl` names but main's */
function agentCountOf(sessionDir) {
  return readdirSync(sessionDir).filter((name) => AUTHOR_FILE.test(name) && name !== MAIN_FILE).length;
}

/** @returns {string | null} the oldest non-empty owner message of the events on one line, cut to PROMPT_CHARS; null when none */
function firstPromptOf(events) {
  const prompts = events.filter((event) => event.kind === 'owner' && typeof event.text === 'string')
    .map((event) => ({ at: event.at, line: event.text.replace(/\s+/g, ' ').trim() }))
    .filter(({ line }) => line !== '')
    .sort((first, second) => msOf(first.at) - msOf(second.at)); // a store file is not in time order
  return prompts.length === 0 ? null : [...prompts[0].line].slice(0, PROMPT_CHARS).join(''); // whole characters, no half pair
}

/** @returns {string | null} the session's first prompt; null when main's file has none or cannot be read (still listed) */
function promptOf(sessionDir, session, lastAt) {
  const cached = promptCache.get(session);
  if (cached !== undefined && (cached.prompt !== null || cached.lastAt === lastAt)) return cached.prompt;
  const events = readEvents(sessionDir, MAIN);
  const prompt = events === null ? null : firstPromptOf(events);
  promptCache.set(session, { lastAt, prompt });
  return prompt;
}

/** @returns {object} one /api/sessions entry; unreadable cursors give nulls, the entry stays listed (P3) */
function entryOf({ root, key, session, nowMs }) {
  const projectDir = join(root, key);
  const sessionDir = join(projectDir, session);
  const cursors = readCursors(projectDir, session) ?? {};
  const lastAt = textOrNull(cursors.lastAt);
  return {
    session, project: key, cwd: textOrNull(cursors.cwd), firstAt: textOrNull(cursors.firstAt), lastAt,
    active: lastAt !== null && nowMs - msOf(lastAt) < ACTIVE_MS, nodes: agentCountOf(sessionDir),
    prompt: promptOf(sessionDir, session, lastAt),
  };
}

/** @returns {object[]} the entries of one project folder: each `<session>.json` whose `<session>/` folder exists */
function entriesOf(root, key, nowMs) {
  return readdirSync(join(root, key))
    .map((name) => (name.endsWith(CURSORS_SUFFIX) ? name.slice(0, -CURSORS_SUFFIX.length) : ''))
    .filter((session) => isSessionId(session) && isFolder(join(root, key, session)))
    .map((session) => entryOf({ root, key, session, nowMs }));
}

const lastAtRankOf = (entry) => (entry.lastAt === null ? -1 : msOf(entry.lastAt)); // a null lastAt sorts last

/** Active first, then lastAt newest first, then the session id. */
function byShownOrder(first, second) {
  const byIds = first.session < second.session ? -1 : Number(first.session > second.session);
  return Number(second.active) - Number(first.active) || lastAtRankOf(second) - lastAtRankOf(first) || byIds;
}

/** @returns {number} the bytes of the plain files under path; a link or another special file adds 0 and is never followed */
function bytesUnder(path) {
  const stat = lstatOrNull(path);
  if (stat === null) return 0;
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) return 0;
  return readdirSync(path).reduce((sum, name) => sum + bytesUnder(join(path, name)), 0);
}

/** @returns {object | null} the last sync's record; null when there is none yet; UNREADABLE when it cannot be read or parsed */
function lastSyncOf(root) {
  const text = readSessionFile(root, LAST_SYNC, LAST_SYNC_MAX_BYTES);
  if (text === null) return null;
  if (text === undefined) return UNREADABLE;
  try {
    const record = JSON.parse(text);
    return isRecord(record) ? record : UNREADABLE;
  } catch {
    return UNREADABLE; // not JSON: not written by the sync
  }
}

/**
 * The /api/sessions body: every stored session with its cursors' times, the store's size and the last sync's record.
 * @param {string} root the store root (storeRoot)
 * @param {{ nowMs: number }} options now (epoch ms), for `active`
 * @returns {{ sessions: object[], storeBytes: number, lastSync: object | null } | { problem: string }} the body (a missing root
 *   gives no sessions, 0 bytes and a null lastSync); `{ problem }` when the root is no folder or a folder cannot be read
 * @throws any error that is not a file-system error (no string `code`)
 */
export function sessionsData(root, { nowMs }) {
  try {
    const keys = keyFoldersOf(root);
    if (keys === null) return { problem: unusableText(root) };
    const sessions = keys.flatMap((key) => entriesOf(root, key, nowMs)).sort(byShownOrder);
    return { sessions, storeBytes: bytesUnder(root), lastSync: lastSyncOf(root) };
  } catch (error) {
    if (!isFileSystemError(error)) throw error;
    return { problem: unusableText(root) };
  }
}

/** Syncs the session when this page has not synced it for SYNC_EVERY_MS and its transcript exists. */
function syncWhenDue({ root, projectsDir, session, nowMs }) {
  const lastMs = lastPageSyncMs.get(session);
  if (lastMs !== undefined && nowMs - lastMs < SYNC_EVERY_MS) return;
  // no transcript (the 30-day cleanup deleted it): no sync, so the page never records a failed sync the tick would show
  if (findTranscript(session, projectsDir) === null) return;
  lastPageSyncMs.set(session, nowMs);
  // the result is not read here: the sync writes it to last-sync.json, which /api/sessions shows
  syncSession({ projectsDir, root, session, budgetMs: SYNC_BUDGET_MS, skipTemp: true });
}

const withoutDetail = ({ brief, history, ...node }) => node; // brief and history only come with `selected`
const newestOf = (items, count) => items.slice(-count); // oldest first, as given

/** @returns {object} the full node with its newest history and its own timeline items, each with the full count */
function selectedOf(node, timeline) {
  const own = timeline.filter((item) => item.from === node.id || item.to === node.id);
  return {
    ...node, history: newestOf(node.history, HISTORY_SHOWN), historyTotal: node.history.length,
    timeline: newestOf(own, TIMELINE_SHOWN), timelineTotal: own.length,
  };
}

/** @returns {Set<string>} the agents in an OPEN_STATES state whose newest record, own or a descendant's, is over STALE_MS old */
function staleIdsOf(nodes, nowMs) {
  const newestMs = new Map();
  const staleIds = new Set();
  for (const node of [...nodes].reverse()) { // depth-first order reversed: every child comes before its parent
    const ms = Math.max(msOf(node.lastAt), ...node.children.map((id) => newestMs.get(id) ?? 0));
    newestMs.set(node.id, ms);
    if (OPEN_STATES.has(node.state) && nowMs - ms > STALE_MS) staleIds.add(node.id);
  }
  return staleIds;
}

/** @returns {object} the 200 body of /api/tree: the tree without briefs and histories, the named node in full, all with `stale` */
function treeBody(tree, { session, node, nowMs }) {
  const staleIds = staleIdsOf(tree.nodes, nowMs);
  const [root, ...nodes] = [tree.root, ...tree.nodes].map((one) => ({ ...one, stale: staleIds.has(one.id) }));
  const picked = node === null ? undefined : [root, ...nodes].find((one) => one.id === node);
  return {
    session, root: withoutDetail(root), nodes: nodes.map(withoutDetail),
    timeline: newestOf(tree.timeline, TIMELINE_SHOWN), timelineTotal: tree.timeline.length, counts: tree.counts,
    unreadable: tree.unreadable, selected: picked === undefined ? null : selectedOf(picked, tree.timeline),
  };
}

/** @returns {{ status: number, body: object }} what read returns; a file-system error gives 500 `store unusable: <path>` (P3) */
function readOrUnusable(path, read) {
  try {
    return read();
  } catch (error) {
    if (!isFileSystemError(error)) throw error;
    return errorAnswer(500, unusableText(path));
  }
}

/**
 * The /api/tree answer: syncs the session when due, then builds its tree from the store.
 * @param {{ root: string, projectsDir: string, session: string | null, node: string | null, nowMs: number }} request the store
 *   root, Claude Code's projects folder, the query's `session` and `node` (null when absent) and now (epoch ms)
 * @returns {{ status: number, body: object }} 200 the tree body; 400 a bad session or node id (checked before any path is
 *   built); 404 no folder of the session in the store; 500 `store unusable: <path>`
 * @throws any error that is not a file-system error (no string `code`)
 */
export function treeData({ root, projectsDir, session, node, nowMs }) {
  if (!isSessionId(session)) return errorAnswer(400, 'session must be a session id');
  if (node !== null && !NODE_ID.test(node)) return errorAnswer(400, 'node must be main or an agent id');
  syncWhenDue({ root, projectsDir, session, nowMs });
  return readOrUnusable(root, () => {
    const keys = keyFoldersOf(root);
    if (keys === null) return errorAnswer(500, unusableText(root));
    const dir = keys.map((key) => join(root, key, session)).find(isFolder);
    if (dir === undefined) return errorAnswer(404, `no session ${session} in the store and no transcript for it`);
    const bodyOf = () => treeBody(buildTree(dir, { nowMs, session }), { session, node, nowMs });
    return readOrUnusable(dir, () => ({ status: 200, body: bodyOf() }));
  });
}
