// Tells an agent that ran the same Bash command 5 times in a row to stop polling or retrying it; never blocks.
// PostToolUse(Bash) and PostToolUseFailure(Bash), run synchronously (no `async` in settings/base.json): Claude Code adds its
// `hookSpecificOutput.additionalContext` next to that call's result, in the conversation of the agent that made the call, a
// subagent included (hooks reference, "Add context for Claude"). An async hook's note reached only the main session (Claude Code
// 2.1.330: async replies are collected only on a turn with no agent id; tess cn-12 smoke). A Bash call that fails, as a
// non-zero exit does, fires PostToolUseFailure instead of PostToolUse (hooks reference, "PostToolUseFailure input": its
// `error` starts `Exit code N`), so both count, in one run per command.
// Each agent of a session counts on its own: the key is the session id, plus `-<agent_id>` inside a subagent.
// Exports: none (a hook script).
// Invariants: never blocks a tool call: the exit code is always 0 and the output is one JSON line; each Bash call waits for it
//   (about 30 ms, at most the 5 s timeout). No model call, no network. State: ~/.claude/state/loop-note/<key>.json through
//   lib/session-store.mjs (no link or FIFO followed, files older than 7 days swept), read and written inside withSessionLock
//   (lib/session-lock.mjs; at most 1 s wait, then nothing is stored or said). It keeps only sha256 hashes of the last 5 commands
//   and the hash already noted, never a command's text. One note per run of repeats: a 6th identical call says nothing, a
//   different command ends the run. Input up to 4 MiB (MAX_INPUT_BYTES; a large tool_response or error included) is parsed
//   whole, so its fields may come in any order. Input over 4 MiB, input that is not Bash hook JSON of these events or that is
//   not closed within 2 s, and any error, print nothing.
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { withSessionLock } from './lib/session-lock.mjs';
import { isSessionId, readSessionFile, writeSessionFile } from './lib/session-store.mjs';

// one hard cap on the whole input, so a huge one cannot stall the hook; over it, no note
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const READ_DEADLINE_MS = 2000; // below the 5 s timeout in settings/base.json, so a stdin that never closes ends here, silently
const REPEAT_LIMIT = 5; // identical calls in a row that get the note (research: 3 gave notes on legitimate repeats)
const MAX_STORE_BYTES = 4096; // 5 hashes and one more are about 420 bytes; a bigger file was not written here
const HASH = /^[0-9a-f]{64}$/;
const EVENTS = new Set(['PostToolUse', 'PostToolUseFailure']);
const NOTE_TEXT = `The same Bash command ran ${REPEAT_LIMIT} times in a row. Do not poll or retry it again: wait on the background `
  + "task's notice, use Monitor with an until-loop, change the approach, or report.";

const stateDir = (env) => join(env.HOME || env.USERPROFILE || homedir(), '.claude', 'state', 'loop-note');
const isFilled = (value) => typeof value === 'string' && value !== '';
// hookSpecificOutput needs hookEventName set to the event that fired (hooks reference, "JSON output")
const noteFor = (event) => ({ hookSpecificOutput: { hookEventName: event, additionalContext: NOTE_TEXT } });

/**
 * The store key, command hash and event of one hook input.
 * @param {unknown} input - the parsed hook JSON (hook_event_name, tool_name, session_id, agent_id, tool_input.command).
 * @returns {{key: string, hash: string, event: string} | null} null for any input that is not a PostToolUse or
 *   PostToolUseFailure Bash call with a safe key.
 */
function callOf(input) {
  if (!EVENTS.has(input?.hook_event_name) || input.tool_name !== 'Bash') return null;
  const command = input.tool_input?.command;
  if (typeof input.session_id !== 'string' || typeof command !== 'string') return null;
  const key = isFilled(input.agent_id) ? `${input.session_id}-${input.agent_id}` : input.session_id;
  if (!isSessionId(key)) return null;
  return { key, hash: createHash('sha256').update(JSON.stringify(command)).digest('hex'), event: input.hook_event_name };
}

/** The stored record {last: hashes, noted: hash | null}; empty when the file is missing or odd. */
function parseRecord(text) {
  try {
    const record = text === null ? {} : JSON.parse(text);
    const last = Array.isArray(record?.last) ? record.last.filter((hash) => HASH.test(hash)) : [];
    return { last, noted: HASH.test(record?.noted) ? record.noted : null };
  } catch {
    return { last: [], noted: null }; // a file cut or changed by hand: start the count again
  }
}

/**
 * Records one call and says whether it completes a new run of REPEAT_LIMIT identical commands.
 * @param {string} dir the store folder
 * @param {{key: string, hash: string}} call the store key and the command's hash
 * @returns {boolean} true when the note is due and the record is stored; false otherwise (store unusable, lock busy, no run)
 */
function recordCall(dir, { key, hash }) {
  const due = withSessionLock(dir, key, () => {
    const text = readSessionFile(dir, key, MAX_STORE_BYTES);
    if (text === undefined) return undefined;
    const record = parseRecord(text);
    const last = [...record.last, hash].slice(-REPEAT_LIMIT);
    const repeated = last.length === REPEAT_LIMIT && last.every((seen) => seen === hash);
    // a different command ends the run, so the next 5 identical calls get the note again
    const stored = writeSessionFile(dir, key, JSON.stringify({ last, noted: repeated ? hash : null }));
    return stored && repeated && record.noted !== hash;
  });
  return due === true;
}

/**
 * The whole stdin as text.
 * @returns {Promise<string | null>} null when stdin is over MAX_INPUT_BYTES, fails or does not close within READ_DEADLINE_MS
 */
function readInput() {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    const finish = (read) => {
      clearTimeout(deadline);
      process.stdin.destroy(); // releases a pipe or FIFO that is still open, so the hook exits now
      resolve(read);
    };
    const deadline = setTimeout(() => finish(null), READ_DEADLINE_MS);
    process.stdin.on('data', (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_INPUT_BYTES) finish(null); // too big to parse whole: nothing to count
    });
    process.stdin.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => finish(null)); // an unreadable stdin is no hook input: nothing to count
  });
}

/** The hook JSON of one whole input; null when it is not JSON. */
function parseInput(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null; // not hook JSON: nothing to count
  }
}

async function main() {
  const text = await readInput();
  if (text === null) return;
  const call = callOf(parseInput(text));
  if (call && recordCall(stateDir(process.env), call)) process.stdout.write(`${JSON.stringify(noteFor(call.event))}\n`);
}

// ~/.claude/hooks is a symlink into this repo and import.meta.url is the resolved path, so compare real paths.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`loop-note hook: ${error.message}\n`); // stdout stays empty, so the agent gets no note
  }
  process.exitCode = 0;
}
