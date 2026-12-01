// delete-guard: PreToolUse for Bash and Monitor; denies a delete whose real target is a protected place or a variable an earlier call set, and says the safe way to write it (ADR 0054).
// PreToolUse(Bash|Monitor), timeout 10 in settings/base.json: reads the hook JSON; when the command holds a word that may delete
// (mayDelete, the prefilter), lib/delete-commands.mjs judges it, and a refusal prints a `deny` answer with its `delete guard:`
// reason. Every other command is allowed with no output and no prompt.
// Exports: none (a hook script).
// Invariants: never answers `ask` (an ask on a removal turns Claude Code's rm waiver off) and prints nothing on allow; the exit code
//   is 0. Input that is not JSON, another tool or no string tool_input.command is allowed. The guard never blocks a call by
//   failing (ADR 0054 item 4): an error while judging, input over 1 MiB or a stdin still open after 4 s allows the call. The
//   settings entry has no onFailure, so a crash or Claude Code's 10 s timeout lets the call run too: a blocking failure would stop
//   every Bash and Monitor call, with no Bash left to repair it. The 4 s timer covers reading stdin only: judging is synchronous,
//   and the caps in delete-commands.mjs bound it. The command is model text: judged, never run by a shell.
import { judgeCommand, mayDelete } from './lib/delete-commands.mjs';

const MAX_INPUT_BYTES = 1024 * 1024;
const READ_DEADLINE_MS = 4000; // well below the 10 s hook timeout, so the guard answers before Claude Code gives up on it
const GUARDED_TOOLS = new Set(['Bash', 'Monitor']);

/**
 * The whole stdin as text (the pattern of compact-note.mjs readInput).
 * @returns {Promise<string | null>} null when the read stopped early: input over 1 MiB, a stdin still open after 4 s, or a
 *   stdin error; the hook then allows the call
 */
function readInput() {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    const finish = (text) => {
      clearTimeout(deadline);
      process.stdin.destroy(); // releases a pipe or FIFO that is still open, so the hook exits now
      resolve(text);
    };
    const deadline = setTimeout(() => finish(null), READ_DEADLINE_MS);
    process.stdin.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_INPUT_BYTES) finish(null);
      else chunks.push(chunk);
    });
    process.stdin.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => finish(null));
  });
}

function deny(reason) {
  const answer = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}

/** @returns {{ command: string, cwd: unknown } | null} the command and cwd of a Bash or Monitor hook input, else null */
function commandOf(text) {
  let input;
  try {
    input = JSON.parse(text);
  } catch {
    return null; // not hook JSON: nothing to judge, so the call is allowed
  }
  const command = input?.tool_input?.command;
  return GUARDED_TOOLS.has(input?.tool_name) && typeof command === 'string' ? { command, cwd: input.cwd } : null;
}

async function main() {
  const text = await readInput();
  const input = text === null ? null : commandOf(text);
  if (input === null || !mayDelete(input.command)) return;
  try {
    const verdict = judgeCommand(input.command, { cwd: input.cwd, env: process.env });
    if (verdict !== null) deny(verdict.reason);
  } catch {
    // allows on purpose: a guard that blocks on its own error would stop every Bash and Monitor call, with no Bash left to
    // repair it (ADR 0054 item 4)
  }
}

await main();
process.exitCode = 0;
