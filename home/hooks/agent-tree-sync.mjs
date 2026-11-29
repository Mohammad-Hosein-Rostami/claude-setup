// Starts a detached agent-tree sync of the session at each turn end, agent end and session end; never blocks.
// Stop and SubagentStop, registered with `async: true` in settings/base.json, and SessionEnd, registered without it (in
// `claude -p` a still-running async hook is killed at teardown, plan agent-tree F19): it starts
// `agent-tree sync --session <id> --skip-temp --budget-ms 20000` (home/tools/agent-tree) as a detached process and exits at once,
// so the history store fills while the session goes on, and the sync outlives the session's own end.
// Exports: none (a hook script).
// Invariants: never blocks or slows a session: the exit code is always 0 and nothing is printed, on stdout or stderr, whatever
//   happens (input that is not JSON, over 64 KiB or not closed within 2 s, another event, a bad session id, a failed spawn).
//   The session id passes isSessionId (lib/session-store.mjs) and reaches the child as one argv item, with no shell. It never
//   waits on the sync: the child is detached, its stdio ignored and unref'd. The sync records its own result in the store's
//   last-sync.json. Many agent ends at once start one sync each and take no lock here: the store's session lock orders them
//   (home/tools/agent-tree/README.md), and a run that finds it busy leaves its bytes to the next one.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isSessionId } from './lib/session-store.mjs';

const MAX_INPUT_BYTES = 64 * 1024;
const READ_DEADLINE_MS = 2000; // below the 5 s timeout in settings/base.json, so a stdin that never closes ends here, silently
const SYNC_BUDGET_MS = '20000'; // the sync starts no new pass after 20 s, so no run lasts long past the agent end it follows
const EVENTS = new Set(['Stop', 'SubagentStop', 'SessionEnd']);
const TOOL = fileURLToPath(new URL('../tools/agent-tree/agent-tree.mjs', import.meta.url));

/**
 * The whole stdin as text.
 * @returns {Promise<string | null>} null when stdin fails, passes MAX_INPUT_BYTES or does not close within READ_DEADLINE_MS.
 *   A Stop or SubagentStop input that long (its `last_assistant_message`) starts no sync; the next event's sync covers the
 *   whole session again.
 */
function readInput() {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    const finish = (text) => {
      clearTimeout(deadline);
      process.stdin.destroy(); // releases a pipe that is still open, so the hook exits now
      resolve(text);
    };
    const deadline = setTimeout(() => finish(null), READ_DEADLINE_MS);
    process.stdin.on('data', (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_INPUT_BYTES) finish(null);
    });
    process.stdin.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => finish(null)); // an unreadable stdin is no hook input: nothing to sync
  });
}

/** @returns {string | null} the session id of a Stop, SubagentStop or SessionEnd hook input text with a safe id, else null */
function sessionOf(text) {
  let input;
  try {
    input = JSON.parse(text);
  } catch {
    return null; // not hook JSON: nothing to sync
  }
  return EVENTS.has(input?.hook_event_name) && isSessionId(input.session_id) ? input.session_id : null;
}

/** Starts the sync of one session as a detached process that outlives this hook. */
function startSync(session) {
  const child = spawn(process.execPath, [TOOL, 'sync', '--session', session, '--skip-temp', '--budget-ms', SYNC_BUDGET_MS], {
    detached: true, stdio: 'ignore', windowsHide: true,
  });
  // A spawn that fails later (ENOENT, EAGAIN) emits 'error'; unheard it would crash the hook with a stack on stderr. The hook
  // must stay silent; a sync that never started leaves last-sync.json as the last run wrote it, and the next event tries again.
  child.on('error', () => {});
  child.unref();
}

async function main() {
  const text = await readInput();
  const session = text === null ? null : sessionOf(text);
  if (session !== null) startSync(session);
}

try {
  await main();
} catch {
  // Silent by design: any output would reach every session (home/ is live in all of them); the store's last-sync.json is the record.
}
process.exitCode = 0;
