// Tells every compaction what its summary must keep (goal, constraints, decisions, files, last failure, next step); never blocks.
// PreCompact(manual, auto), main session and subagents: Claude Code adds the stdout of a hook that exits 0 to the compaction
// instructions (Claude Code 2.1.330, plan lean-pass, Contract facts), so this prints a fixed keep-list. Inside a subagent (the
// input has agent_id and agent_type) a second line asks it to keep its brief's fields, its helpers still out and its report format.
// Exports: none (a hook script).
// Invariants: never blocks a compaction: the exit code is always 0 (exit 2 or a `{"decision":"block"}` would block) and the
//   output is plain text. No model call, no state file, no network. Input that is not PreCompact hook JSON, is over 64 KiB or is
//   not closed within 2 s prints nothing. custom_instructions is never repeated (Claude Code passes it already). The agent type is
//   escaped and cut to 64 characters (lib/shown-name.mjs), so the output stays under 1,000 characters.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { escapedEnd } from './lib/shown-name.mjs';

const MAX_INPUT_BYTES = 64 * 1024;
const READ_DEADLINE_MS = 2000; // below the 5 s timeout in settings/base.json, so a stdin that never closes ends here, silently
const AGENT_TYPE_MAX_CHARS = 64;
const KEEP_LIST = "Keep in the summary: the goal; the owner's constraints and the language the owner writes in; the decisions taken; "
  + 'the files and paths in play; the last failure with its exact message; the next step.';

const isFilled = (value) => typeof value === 'string' && value !== '';

/**
 * The compaction note for one hook input.
 * @param {unknown} input - the parsed hook JSON (hook_event_name, agent_id, agent_type).
 * @returns {string} the keep-list, plus the subagent line inside a subagent; '' for any input that is not PreCompact.
 */
function noteFor(input) {
  if (input?.hook_event_name !== 'PreCompact') return '';
  // agent_type alone also comes with a main session started by `--agent` (changelog: "agent_type (for subagents and --agent)");
  // only agent_id says this is a subagent.
  if (!isFilled(input.agent_id) || !isFilled(input.agent_type)) return KEEP_LIST;
  const type = escapedEnd(input.agent_type, AGENT_TYPE_MAX_CHARS);
  return `${KEEP_LIST}\nThis is a ${type} subagent: keep its brief's fields (worktree, BRANCH, BASE, piece or feature, job, spec), `
    + 'the helpers it started that have not returned (their ids), and its report format.';
}

/** The whole stdin as text; null when it is over MAX_INPUT_BYTES, fails, or does not close within READ_DEADLINE_MS. */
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
    process.stdin.on('error', () => finish(null)); // an unreadable stdin is no hook input: nothing to add
  });
}

async function main() {
  const raw = await readInput();
  if (raw === null) return;
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return; // not hook JSON: nothing to add to the compaction
  }
  const note = noteFor(input);
  if (note) process.stdout.write(`${note}\n`);
}

// ~/.claude/hooks is a symlink into this repo and import.meta.url is the resolved path, so compare real paths.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`compact-note hook: ${error.message}\n`); // stdout stays empty, so the compaction goes on unchanged
  }
  process.exitCode = 0;
}
