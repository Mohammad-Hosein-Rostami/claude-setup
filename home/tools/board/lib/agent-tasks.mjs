// The open background tasks and the confirmed stops of an agent-transcript.mjs cursor: a task opens from a structured start, closes
// on its non-interim ending notice or on a stop, and a notice wakes the agent.
// Exports: closeTask(cursor, id), closeEndedTasks(cursor, text), openStarted(cursor, result), holdStop(cursor, call),
// recordStop(cursor, taskId, atMs).
// Cursor fields changed: openTasks, pendingStops, stopped, and endedMs / endedBy in closeEndedTasks.
// Invariants: pure (no fs, env or clock); changes only the cursor being built; a task id is kept only when it matches TASK_ID;
// openTasks holds at most MAX_OPEN_TASKS, pendingStops MAX_PENDING_STOPS and stopped MAX_STOPS, the oldest dropped first.
import { NOTICE_TAG, noticeOf } from '../../agent-tree/lib/notice.mjs';

const MAX_OPEN_TASKS = 16; // Bound the cache size per agent.
const MAX_PENDING_STOPS = 16; // Bound the cache size per agent (agent-transcript.mjs MAX_PENDING for edits).
const MAX_STOPS = 64; // Bound the cache size per cursor (the lead stops many agents in a long session).
const TASK_ID = /^\w{1,64}$/;
const STOP_TOOLS = new Set(['TaskStop', 'KillShell']);
const ENDED_STATUSES = new Set(['completed', 'failed', 'killed']);

/** Keep the latest start for each task so repeats count once. */
function openTask(cursor, id) {
  if (typeof id !== 'string' || !TASK_ID.test(id)) return;
  cursor.openTasks = [...cursor.openTasks.filter((task) => task !== id), id].slice(-MAX_OPEN_TASKS);
}

/** Remove the ended task while keeping the remaining order. */
export const closeTask = (cursor, id) => { cursor.openTasks = cursor.openTasks.filter((task) => task !== id); };

/** Read each notice on its own because one text can carry several. */
export function closeEndedTasks(cursor, text) {
  if (!text.includes(NOTICE_TAG)) return;
  // Claude Code wakes the agent with the notice: its earlier turn end is over, so it never reads done before its next end
  Object.assign(cursor, { endedMs: null, endedBy: null });
  for (const part of text.split(NOTICE_TAG).slice(1)) {
    const notice = noticeOf(NOTICE_TAG + part);
    if (notice !== null && !notice.interim && ENDED_STATUSES.has(notice.status) && notice.childId !== null) closeTask(cursor, notice.childId);
  }
}

/** Read starts from structured results since result text can quote a file. */
export function openStarted(cursor, result) {
  if (result === null || typeof result !== 'object') return;
  if (typeof result.backgroundTaskId === 'string') openTask(cursor, result.backgroundTaskId);
  if (result.status === 'async_launched' && typeof result.agentId === 'string') openTask(cursor, result.agentId);
}

/** Hold a stop call until its result confirms it. */
export function holdStop(cursor, call) {
  if (!STOP_TOOLS.has(String(call.name ?? '')) || typeof call.id !== 'string') return;
  const taskId = call.input?.task_id ?? call.input?.shell_id;
  if (typeof taskId !== 'string' || !TASK_ID.test(taskId)) return;
  const ids = Object.keys(cursor.pendingStops);
  if (ids.length >= MAX_PENDING_STOPS) delete cursor.pendingStops[ids[0]];
  cursor.pendingStops[call.id] = taskId;
}

/** Record a confirmed stop, newest last, so the oldest goes first past MAX_STOPS. */
export function recordStop(cursor, taskId, atMs) {
  delete cursor.stopped[taskId];
  const ids = Object.keys(cursor.stopped);
  if (ids.length >= MAX_STOPS) delete cursor.stopped[ids[0]];
  cursor.stopped[taskId] = atMs;
}
