// delete-guard: PreToolUse for Bash and Monitor; denies a delete whose real target is a protected place or a variable an earlier call set, and says the safe way to write it (ADR 0054).
// PreToolUse(Bash|Monitor), timeout 10 and onFailure block in settings/base.json: reads the hook JSON; when the command holds a
// word that may delete (the prefilter), lib/delete-commands.mjs judges it, and a refusal prints a `deny` answer with its
// `delete guard:` reason. Every other command is allowed with no output and no prompt.
// Exports: none (a hook script).
// Invariants: never answers `ask` (an ask on a removal turns Claude Code's rm waiver off) and prints nothing on allow; the exit code
//   is 0. Input that is not JSON, another tool or no string tool_input.command is allowed. An error while judging, input over 1 MiB
//   or a stdin still open after 4 s denies only when the text holds a delete word, else allows. The 4 s timer covers reading stdin
//   only: judging is synchronous, so no timer can cut it short; the caps in delete-commands.mjs bound it, and Claude Code's 10 s
//   timeout with onFailure block is the backstop. The command is model text: judged, never run by a shell.
import { judgeCommand } from './lib/delete-commands.mjs';

const MAX_INPUT_BYTES = 1024 * 1024;
const READ_DEADLINE_MS = 4000; // well below the 10 s hook timeout, so the guard answers before Claude Code blocks the call
const GUARDED_TOOLS = new Set(['Bash', 'Monitor']);
// a word that may start a delete the guard reads (now or later); a command without one is allowed at once
const MAY_DELETE = /\b(rm|unlink|mv|find|rsync|clean|xargs|eval|trap|ssh|source|sh|bash|zsh|dash)\b|(^|[;&|(\s])\.\s|\.(sh|bash|zsh)\b/;
const DELETE_WORD = /\b(rm|unlink|mv|find|rsync|xargs)\b|\bgit\s+clean\b/;

/**
 * The whole stdin as text, with why the read stopped early (the pattern of compact-note.mjs readInput).
 * @returns {Promise<{ text: string, why: string | null }>} why is null for a whole input; text is what arrived before the stop
 */
function readInput() {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    const finish = (why) => {
      clearTimeout(deadline);
      process.stdin.destroy(); // releases a pipe or FIFO that is still open, so the hook exits now
      resolve({ text: Buffer.concat(chunks).toString('utf8'), why });
    };
    const deadline = setTimeout(() => finish('stdin did not close within 4 s'), READ_DEADLINE_MS);
    process.stdin.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_INPUT_BYTES) finish('input over 1 MiB');
      else chunks.push(chunk);
    });
    process.stdin.on('end', () => finish(null));
    process.stdin.on('error', (error) => finish(`stdin failed: ${error.message}`));
  });
}

function deny(reason) {
  const answer = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}

/** Fails closed only on deletes: denies when the text holds a delete word, else allows with no output. */
function failClosed(text, why) {
  if (DELETE_WORD.test(text)) deny(`delete guard: could not check this command (${why}); write the delete on its own with full paths.`);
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
  const { text, why } = await readInput();
  if (why !== null) {
    failClosed(text, why);
    return;
  }
  const input = commandOf(text);
  if (input === null || !MAY_DELETE.test(input.command)) return;
  try {
    const verdict = judgeCommand(input.command, { cwd: input.cwd, env: process.env });
    if (verdict !== null) deny(verdict.reason);
  } catch (error) {
    failClosed(input.command, error.message);
  }
}

await main();
process.exitCode = 0;
