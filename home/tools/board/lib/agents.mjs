// The subagents of a session for the board (spec-tui rows 3 and 4): every agent, each with its type, what it is on, its folder (for
// the git rows) and what it does now. No progress estimate (plan 2026-11-24: estimates removed).
// Exports: sessionAgents({ sessionFolder, cursors, env, nowMs, catchUp, stops }) -> { agents, cursors, behind }; MAX_LABEL_CHARS.
// An agent's `places` ({ worktree: its meta.worktreePath, else null; changed: the folders of the files it edited (agent-transcript.mjs);
// isolated: whether worktree is meta.worktreePath; cwd }) only match it to a trusted worktree by path prefix (repos.mjs placeAgents).
// Sources (Claude Code internal, observed 2.1.329; every parser fails soft): <session>/subagents/agent-<id>.jsonl and .meta.json
// (a `subagents/workflows/` folder left by an old session is not read). Whether an agent writes: hooks/lib/writer-agents.mjs.
// Rules (lex-agent-liveness.md): an agent is done (doneMs, endedBy) when a stop of it without error came at or after its last line
// (any read transcript's or the lead's `stopped`, agent-transcript.mjs: endedBy `task-stop`, a later line voids it), or when its run
// ended with a finished report (`reported`, a main agent only) or with no open task still live. Its run ended at its turn end
// (end_turn, an API error, a refusal or an interrupt, with no call after it) or, without one, when its meta says `finished` and no
// line came META_GRACE_MS after the meta was written (endedBy `run-ended`; a later line means a revival the flag missed). An open task is live unless it names an
// agent of this folder that was stopped, or is done and silent CHILD_GRACE_MS (the time its parent takes to revive). Done agents stay
// DONE_KEEP_MS (counted as "done last 10 min"), running ones until their transcript has been silent LIVE_MS. An agent whose run
// ended with a live task open is `run` with `waiting` (the live tasks' count) and stays until its transcript has been silent
// WAIT_KEEP_MS. `quiet N min` from QUIET_MS of silence with no call waiting for its result and no open task. `main`: started by the
// main session (meta `spawnDepth` 1, or neither `spawnDepth` nor `parentAgentId`, as in older metas and a missing meta); the tess
// count takes only those (tick-lanes.mjs liveTessOf).
// With catchUp, the tick reads toward each transcript's starting size. Between extra reads it checks MAX_CATCH_UP_BYTES per
// transcript and CATCH_UP_DEADLINE_MS across them all. `behind` counts transcripts left before their end by a limit or error.
// An entry's `name` is the shown label (the description cut to MAX_LABEL_CHARS); `endedBy` is how it ended (agent-transcript.mjs, or
// `task-stop` and `run-ended` above).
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
const META_GRACE_MS = 5_000; // a line this long after the meta's write: the agent was revived and the `finished` flag is stale
const CHILD_GRACE_MS = 2 * MS_PER_MIN; // a parent revives seconds after its child's end; until then the child still holds it
const TASK_STOP = 'task-stop';
const RUN_ENDED = 'run-ended';
const MAX_AGENTS = 40;
const META_BYTES = 4096;
const MAX_NAME_CHARS = 24;
export const MAX_LABEL_CHARS = 60; // the description whole enough for the render to cut it at a word (clean-text.mjs cutWords), not mid-word here
const MAX_CATCH_UP_BYTES = 64 * 1024 * 1024; // past the first read per transcript. Subagent transcripts reach 13 MB.
const CATCH_UP_DEADLINE_MS = 10_000; // half refresh.mjs LOCK_STALE_MS (20 s), so no other refresh breaks the lock meanwhile
const TRANSCRIPT = /^agent-([A-Za-z0-9]{1,40})\.jsonl$/;
const AGENT_ID = /^[A-Za-z0-9]{1,40}$/; // TRANSCRIPT's id: an open task's id reaches a path only through it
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

/** An agent's meta and when it was last written (null when there is no plain meta file). */
function metaFactsOf(file) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  return { meta: metaOf(file), metaMs: info?.isFile() ? info.mtimeMs : null };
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

/** Started by the main session: meta `spawnDepth` 1, or an older (or missing) meta with neither field. */
const isMain = (meta) => meta.spawnDepth === 1 || (meta.spawnDepth === undefined && meta.parentAgentId === undefined);

/** How an agent's run ended ({ by, atMs }), or null while it runs: its turn end, else its meta's `finished` with no newer line. */
function runEndOf({ cursor, meta, metaMs }) {
  if (cursor.endedMs !== null && !cursor.pending) return { by: cursor.endedBy, atMs: cursor.endedMs };
  const isFinished = meta.finished === true && metaMs !== null && (cursor.lastMs ?? 0) <= metaMs + META_GRACE_MS;
  return isFinished ? { by: RUN_ENDED, atMs: metaMs } : null;
}

/** A child agent of this folder that no read reached (silent past LIVE_MS): its meta and transcript times only; null for none. */
function unreadChild(folder, id) {
  const facts = metaFactsOf(join(folder, `agent-${id}.meta.json`));
  if (facts.metaMs === null) return null; // no agent of this folder: a bash task or a Codex job
  const writeMs = lstatSync(join(folder, `agent-${id}.jsonl`), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return { ...facts, cursor: { endedMs: null, pending: false, reported: false, lastMs: writeMs, mtimeMs: writeMs, openTasks: [] } };
}

/** Whether an open task still holds its agent: yes, unless it names an agent of this folder stopped, or done and silent CHILD_GRACE_MS. */
function holdsParent(taskId, scan) {
  if (!AGENT_ID.test(taskId)) return true;
  const child = settle(taskId, scan);
  if (child === null || child.end === null) return true;
  return child.end.by !== TASK_STOP && scan.nowMs - child.writeMs < CHILD_GRACE_MS;
}

/** How one agent ended (see settle), from its facts. */
function settleFact(id, { cursor, meta, metaMs }, scan) {
  const writeMs = cursor.mtimeMs;
  const stopMs = scan.stops.get(id);
  if (stopMs !== undefined && stopMs >= (cursor.lastMs ?? 0)) return { end: { by: TASK_STOP, atMs: stopMs }, waiting: 0, writeMs };
  const open = cursor.openTasks ?? []; // a cursor from an older board cache has no openTasks
  const run = runEndOf({ cursor, meta, metaMs });
  if (run === null) return { end: null, waiting: open.length, writeMs };
  // the boss takes a main agent's finished report though it still waits (home/CLAUDE.md); a helper's parent waits for its end
  if (cursor.reported === true && isMain(meta)) return { end: run, waiting: 0, writeMs };
  const live = open.filter((taskId) => holdsParent(taskId, scan)).length;
  return { end: live === 0 ? run : null, waiting: live, writeMs };
}

/**
 * How agent `id` ended, memoised in `scan.ends`: a stop at or after its last line, else its run's end with a finished report or
 * with no open task still live. Child lookups (unreadChild) happen only for an ended run with open tasks.
 * @param {string} id the agent's id (TRANSCRIPT's id part)
 * @param {{ folder: string, reads: Map<string, object>, stops: Map<string, number>, nowMs: number, ends: Map }} scan this refresh's reads
 * @returns {{ end: { by: string, atMs: number } | null, waiting: number, writeMs: number } | null} null when no agent has that id
 */
function settle(id, scan) {
  if (scan.ends.has(id)) return scan.ends.get(id);
  const fact = scan.reads.get(id) ?? unreadChild(scan.folder, id);
  if (fact === null) {
    scan.ends.set(id, null);
    return null;
  }
  scan.ends.set(id, { end: null, waiting: 0, writeMs: fact.cursor.mtimeMs }); // a cycle of open tasks reads as running, never done early
  const settled = settleFact(id, fact, scan);
  scan.ends.set(id, settled);
  return settled;
}

/** One agent's board entry from its cursor, meta and how it ended (settle). */
function agentEntry({ id, cursor, meta, settled, env, nowMs }) {
  const type = clean(meta.agentType ?? '?', MAX_NAME_CHARS);
  const { end, waiting } = settled;
  const writer = cursor.edits > 0 || isWritingAgent(meta.agentType, env);
  const silentMs = nowMs - cursor.mtimeMs;
  const state = end !== null ? 'done' : silentMs >= QUIET_MS && !cursor.pending && waiting === 0 ? 'quiet' : 'run';
  return {
    id, name: clean(meta.description, MAX_LABEL_CHARS) || type, type, main: isMain(meta),
    places: { worktree: typeof meta.worktreePath === 'string' ? meta.worktreePath : null,
      isolated: typeof meta.worktreePath === 'string', changed: cursor.changedDirs ?? [], cwd: cursor.cwd },
    state, waiting, writer, doing: cursor.lastTool?.text ?? null, calls: cursor.calls,
    tokens: Number.isFinite(cursor.tokens) && cursor.tokens > 0 ? cursor.tokens : null,
    quietMin: state === 'quiet' ? minutes(silentMs) : 0, pendingMin: cursor.pending && cursor.lastTool ? minutes(nowMs - cursor.lastTool.atMs) : 0,
    doneMs: end?.atMs ?? null, endedBy: end?.by ?? cursor.endedBy, startMs: cursor.startMs,
  };
}

const kept = (entry, nowMs, mtimeMs) => (entry.state === 'done' ? nowMs - entry.doneMs < DONE_KEEP_MS : nowMs - mtimeMs < (entry.waiting > 0 ? WAIT_KEEP_MS : LIVE_MS));

/** Every agent transcript of the folder read (readTranscript), with its meta facts, and how many reads fell short. */
function readAll(folder, cursors, nowMs, catchUp) {
  const deadlineMs = Date.now() + CATCH_UP_DEADLINE_MS;
  let behind = 0;
  const reads = new Map();
  for (const { id, file, meta, size } of transcriptsIn(folder, cursors, nowMs, catchUp)) {
    const { cursor, isBehind } = readTranscript(cursors[id], file, catchUp ? { size, deadlineMs } : null);
    if (isBehind) behind += 1;
    if (cursor === null || cursor.startMs === null) continue;
    reads.set(id, { cursor, isBehind, ...metaFactsOf(meta) });
  }
  return { reads, behind };
}

/** Each stopped id with its newest stop time, from the lead's stops and every read transcript's (agent-transcript.mjs `stopped`). */
function newestStops(stops, reads) {
  const newest = new Map();
  for (const source of [stops, ...[...reads.values()].map(({ cursor }) => cursor.stopped)]) {
    for (const [id, atMs] of Object.entries(source ?? {})) {
      if (Number.isFinite(atMs)) newest.set(id, Math.max(newest.get(id) ?? atMs, atMs));
    }
  }
  return newest;
}

/**
 * @param {{ sessionFolder: string, cursors: Record<string, object>, env: object, nowMs: number, catchUp?: boolean,
 *   stops?: Record<string, number> }} source the session's folder (refresh.mjs), stored cursors, whether to read past the first
 *   chunk, and the lead's stops (`{ taskId: atMs }`, the lead cursor's `stopped`)
 * @returns {{ agents: object[], cursors: Record<string, object>, behind: number | null }} agents running first, then newest,
 *   with cursors for shown agents and unfinished reads. `behind` counts transcripts left before their end, is null when a
 *   folder error aborts the scan, and is otherwise 0 without catch-up.
 */
export function sessionAgents({ sessionFolder, cursors, env, nowMs, catchUp = false, stops = {} }) {
  try {
    const folder = join(sessionFolder, 'subagents');
    const { reads, behind } = readAll(folder, cursors, nowMs, catchUp);
    // All transcripts are read first: a stop of one agent can stand in any other's transcript.
    const scan = { folder, reads, stops: newestStops(stops, reads), nowMs, ends: new Map() };
    const entries = [];
    const nextCursors = {};
    for (const [id, read] of reads) {
      const entry = agentEntry({ id, ...read, settled: settle(id, scan), env, nowMs });
      if (!kept(entry, nowMs, read.cursor.mtimeMs)) {
        // Keep the offset so the next refresh can resume without replaying from byte 0.
        if (read.isBehind) nextCursors[id] = read.cursor;
        continue;
      }
      entries.push(entry);
      nextCursors[id] = read.cursor;
    }
    entries.sort((a, b) => (a.state === 'done') - (b.state === 'done') || b.startMs - a.startMs);
    return { agents: entries.slice(0, MAX_AGENTS), cursors: nextCursors, behind };
  } catch {
    return { agents: [], cursors, behind: null }; // the tick needs to distinguish an unreadable folder from an empty one
  }
}
