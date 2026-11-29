// The subagents of a session for the board (spec-tui rows 3 and 4): every agent, each with its type, what it is on, its folder (for
// the git rows) and what it does now. No progress estimate (plan 2026-11-24: estimates removed).
// Exports: sessionAgents({ sessionFolder, cursors, env, nowMs, catchUp }) -> { agents, cursors, behind }; MAX_LABEL_CHARS.
// An agent's `places` ({ worktree: its meta.worktreePath, else null; changed: the folders of the files it edited (agent-transcript.mjs);
// isolated: whether worktree is meta.worktreePath; cwd }) only match it to a trusted worktree by path prefix (repos.mjs placeAgents).
// Sources (Claude Code internal, observed 2.1.329; every parser fails soft): <session>/subagents/agent-<id>.jsonl and .meta.json
// (a `subagents/workflows/` folder left by an old session is not read). Whether an agent writes: hooks/lib/writer-agents.mjs.
// Rules: an agent is done when its turn ended (end_turn, an API error, a refusal or an interrupt: agent-transcript.mjs `endedBy`) with
// no call after it and no background task it started still open. Done agents stay DONE_KEEP_MS (counted as "done last 10 min"), running
// ones until their transcript has been silent LIVE_MS. An agent whose turn ended with a task open is `run` with `waiting` (the open
// tasks' count) and stays until its transcript has been silent WAIT_KEEP_MS. `quiet N min` from QUIET_MS of silence with no call
// waiting for its result and no open task.
// With catchUp, the tick reads toward each transcript's starting size. Between extra reads it checks MAX_CATCH_UP_BYTES per
// transcript and CATCH_UP_DEADLINE_MS across them all. `behind` counts transcripts left before their end by a limit or error.
// An entry's `name` is the shown label (the description cut to MAX_LABEL_CHARS); `endedBy` is how its turn ended (agent-transcript.mjs).
// Invariants: never throws; reads only plain files, capped; every name kept is stripped of control characters and cut.
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isWritingAgent } from '../../../hooks/lib/writer-agents.mjs';
import { advanceCursor } from './agent-transcript.mjs';
import { readPart } from './read-part.mjs';

const MS_PER_MIN = 60_000;
const LIVE_MS = 30 * MS_PER_MIN;
const DONE_KEEP_MS = 10 * MS_PER_MIN;
const WAIT_KEEP_MS = 2 * 60 * MS_PER_MIN; // an agent waiting on its own background task: the longest keep-alive (2 h)
const QUIET_MS = 3 * MS_PER_MIN;
const MAX_AGENTS = 40;
const META_BYTES = 4096;
const MAX_NAME_CHARS = 24;
export const MAX_LABEL_CHARS = 60; // the description whole enough for the render to cut it at a word (cells.mjs cutWords), not mid-word here
const MAX_CATCH_UP_BYTES = 64 * 1024 * 1024; // past the first read per transcript. Subagent transcripts reach 13 MB.
const CATCH_UP_DEADLINE_MS = 10_000; // half refresh.mjs LOCK_STALE_MS (20 s), so no other refresh breaks the lock meanwhile
const TRANSCRIPT = /^agent-([A-Za-z0-9]{1,40})\.jsonl$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

const clean = (text, max) => String(text ?? '').replace(CONTROL_CHARS, ' ').trim().slice(0, max);
const minutes = (ms) => Math.max(0, Math.floor(ms / MS_PER_MIN));

function namesIn(folder, catchUp) {
  try {
    return readdirSync(folder);
  } catch (error) {
    if (catchUp && error.code !== 'ENOENT') throw error; // the tick needs to know when the list of agents is unknown
    return [];
  }
}

function metaOf(file) {
  try {
    const meta = JSON.parse(readPart(file, META_BYTES, false)?.text ?? 'null');
    return meta !== null && typeof meta === 'object' ? meta : {};
  } catch {
    return {};
  }
}

/** The agent transcripts of one folder changed in LIVE_MS, or already in the cursors (to see them finish). */
function transcriptsIn(folder, cursors, nowMs, catchUp) {
  return namesIn(folder, catchUp).flatMap((name) => {
    const id = TRANSCRIPT.exec(name)?.[1];
    if (id === undefined) return [];
    const info = lstatSync(join(folder, name), { throwIfNoEntry: false });
    const recent = info?.isFile() && nowMs - info.mtimeMs < LIVE_MS;
    return recent || cursors[id] !== undefined
      ? [{ id, file: join(folder, name), meta: join(folder, `agent-${id}.meta.json`), size: info?.size ?? 0 }]
      : [];
  });
}

/**
 * Reads from the cached cursor. Catch-up continues toward the sampled size so the tick sees recent agent activity.
 * @param {object | undefined} cached the stored cursor
 * @param {string} file the transcript path
 * @param {{ size: number, deadlineMs: number } | null} catchUp the starting size and shared deadline, or null for one read
 * @returns {{ cursor: object | null, isBehind: boolean }} the latest cursor and whether catch-up fell short
 */
function readTranscript(cached, file, catchUp) {
  let cursor = advanceCursor(cached, file);
  if (catchUp === null || cursor === null) return { cursor, isBehind: false };
  const fromOffset = cursor.offset;
  while (cursor.offset < catchUp.size) {
    if (cursor.offset - fromOffset >= MAX_CATCH_UP_BYTES || Date.now() >= catchUp.deadlineMs) return { cursor, isBehind: true };
    const next = advanceCursor(cursor, file);
    // The same cursor means a failed read. A null cursor means the transcript is gone.
    if (next === null || next === cursor) return { cursor, isBehind: true };
    if (next.offset === cursor.offset) return { cursor: next, isBehind: false }; // only a line still being written is left
    cursor = next;
  }
  return { cursor, isBehind: false };
}

/** One agent's board entry from its cursor and meta. */
function agentEntry({ id, cursor, meta, env, nowMs }) {
  const type = clean(meta.agentType ?? '?', MAX_NAME_CHARS);
  const waiting = cursor.openTasks?.length ?? 0; // a cursor from an older board cache has no openTasks
  const done = cursor.endedMs !== null && !cursor.pending && waiting === 0;
  const doneMs = done ? (cursor.endedMs ?? cursor.lastMs ?? cursor.mtimeMs) : null;
  const writer = cursor.edits > 0 || isWritingAgent(meta.agentType, env);
  const silentMs = nowMs - cursor.mtimeMs;
  const state = done ? 'done' : silentMs >= QUIET_MS && !cursor.pending && waiting === 0 ? 'quiet' : 'run';
  return {
    entry: {
      id, name: clean(meta.description, MAX_LABEL_CHARS) || type, type,
      places: { worktree: typeof meta.worktreePath === 'string' ? meta.worktreePath : null,
        isolated: typeof meta.worktreePath === 'string', changed: cursor.changedDirs ?? [], cwd: cursor.cwd },
      state, waiting, writer, doing: cursor.lastTool?.text ?? null, calls: cursor.calls,
      tokens: Number.isFinite(cursor.tokens) && cursor.tokens > 0 ? cursor.tokens : null,
      quietMin: state === 'quiet' ? minutes(silentMs) : 0, pendingMin: cursor.pending && cursor.lastTool ? minutes(nowMs - cursor.lastTool.atMs) : 0,
      doneMs, endedBy: cursor.endedBy, startMs: cursor.startMs,
    },
    cursor,
  };
}

const kept = (entry, nowMs, mtimeMs) => (entry.state === 'done' ? nowMs - entry.doneMs < DONE_KEEP_MS : nowMs - mtimeMs < (entry.waiting > 0 ? WAIT_KEEP_MS : LIVE_MS));

/**
 * @param {{ sessionFolder: string, cursors: Record<string, object>, env: object, nowMs: number, catchUp?: boolean }} source
 *   the session's folder (refresh.mjs), stored cursors and whether to read past the first chunk
 * @returns {{ agents: object[], cursors: Record<string, object>, behind: number | null }} agents running first, then newest,
 *   with cursors for shown agents and unfinished reads. `behind` counts transcripts left before their end, is null when a
 *   folder error aborts the scan, and is otherwise 0 without catch-up.
 */
export function sessionAgents({ sessionFolder, cursors, env, nowMs, catchUp = false }) {
  try {
    const deadlineMs = Date.now() + CATCH_UP_DEADLINE_MS;
    let behind = 0;
    const entries = [];
    const nextCursors = {};
    for (const { id, file, meta, size } of transcriptsIn(join(sessionFolder, 'subagents'), cursors, nowMs, catchUp)) {
      const read = readTranscript(cursors[id], file, catchUp ? { size, deadlineMs } : null);
      const { cursor } = read;
      if (read.isBehind) behind += 1;
      if (cursor === null || cursor.startMs === null) continue;
      const built = agentEntry({ id, cursor, meta: metaOf(meta), env, nowMs });
      if (!kept(built.entry, nowMs, cursor.mtimeMs)) {
        // Keep the offset so the next refresh can resume without replaying from byte 0.
        if (read.isBehind) nextCursors[id] = cursor;
        continue;
      }
      entries.push(built.entry);
      nextCursors[id] = built.cursor;
    }
    entries.sort((a, b) => (a.state === 'done') - (b.state === 'done') || b.startMs - a.startMs);
    return { agents: entries.slice(0, MAX_AGENTS), cursors: nextCursors, behind };
  } catch {
    return { agents: [], cursors, behind: null }; // the tick needs to distinguish an unreadable folder from an empty one
  }
}
