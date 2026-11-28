// Tells an agent that ran the same Bash command 5 times in a row to stop polling or retrying it; never blocks.
// PostToolUse(Bash) and PostToolUseFailure(Bash), registered with `async: true` in settings/base.json: Claude Code runs it beside
// the session and turns its `hookSpecificOutput.additionalContext` into a note for the model on the next turn (Claude Code
// 2.1.330, plan lean-pass, Contract facts). A Bash call that fails, as a non-zero exit does, fires PostToolUseFailure instead of
// PostToolUse (hooks reference, "PostToolUseFailure input": its `error` starts `Exit code N`), so both count, in one run per
// command.
// Each agent of a session counts on its own: the key is the session id, plus `-<agent_id>` inside a subagent.
// Exports: none (a hook script).
// Invariants: never blocks a tool call: the exit code is always 0 and the output is one JSON line (multi-line JSON from an async
//   hook was once ignored, changelog). No model call, no network. State: ~/.claude/state/loop-note/<key>.json through
//   lib/session-store.mjs (no link or FIFO followed, files older than 7 days swept), read and written inside withSessionLock
//   (lib/session-lock.mjs; at most 1 s wait, then nothing is stored or said). It keeps only sha256 hashes of the last 5 commands
//   and the hash already noted, never a command's text. One note per run of repeats: a 6th identical call says nothing, a
//   different command ends the run. Input over 64 KiB (a large tool_response or error) is cut there and counted when its
//   command is whole before the cut (closeAtLastMember). Input that is not Bash hook JSON of these events, whose command is
//   cut, or that is not closed within 2 s, and any error, print nothing.
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { withSessionLock } from './lib/session-lock.mjs';
import { isSessionId, readSessionFile, writeSessionFile } from './lib/session-store.mjs';

const MAX_INPUT_BYTES = 64 * 1024;
const READ_DEADLINE_MS = 2000; // below the 5 s timeout in settings/base.json, so a stdin that never closes ends here, silently
const REPEAT_LIMIT = 5; // identical calls in a row that get the note (research: 3 gave notes on legitimate repeats)
const MAX_STORE_BYTES = 4096; // 5 hashes and one more are about 420 bytes; a bigger file was not written here
const HASH = /^[0-9a-f]{64}$/;
const EVENTS = new Set(['PostToolUse', 'PostToolUseFailure']);
const DEPTH_CHANGE = new Map([['{', 1], ['[', 1], ['}', -1], [']', -1]]);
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
 * The stdin as text, cut to its first MAX_INPUT_BYTES when it is longer.
 * @returns {Promise<{text: string, isCut: boolean} | null>} null when stdin fails or does not close within READ_DEADLINE_MS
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
      if (size > MAX_INPUT_BYTES) {
        finish({ text: Buffer.concat(chunks).subarray(0, MAX_INPUT_BYTES).toString('utf8'), isCut: true });
      }
    });
    process.stdin.on('end', () => finish({ text: Buffer.concat(chunks).toString('utf8'), isCut: false }));
    process.stdin.on('error', () => finish(null)); // an unreadable stdin is no hook input: nothing to count
  });
}

/**
 * A JSON object text that was cut, ended after its last whole top-level member and closed again.
 * Claude Code 2.1.330 writes the hook input as the common fields (session_id ... agent_id), hook_event_name, tool_name and
 * tool_input, then tool_response (PostToolUse) or error (PostToolUseFailure), so only that large field is lost in a cut input.
 * @param {string} text the first MAX_INPUT_BYTES of the input
 * @returns {string} the closed object text; '' (no JSON) when the text holds no whole member
 */
function closeAtLastMember(text) {
  let depth = 0;
  let inString = false;
  let lastComma = -1;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (inString) {
      if (char === '\\') at += 1; // the escaped character cannot end the string
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (DEPTH_CHANGE.has(char)) depth += DEPTH_CHANGE.get(char);
    else if (char === ',' && depth === 1) lastComma = at; // a comma between two top-level members
  }
  return lastComma === -1 ? '' : `${text.slice(0, lastComma)}}`;
}

/** The hook JSON of one read (a cut one closed by closeAtLastMember); null when it is not JSON. */
function parseInput({ text, isCut }) {
  try {
    return JSON.parse(isCut ? closeAtLastMember(text) : text);
  } catch {
    return null; // not hook JSON: nothing to count
  }
}

async function main() {
  const read = await readInput();
  if (read === null) return;
  const call = callOf(parseInput(read));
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
