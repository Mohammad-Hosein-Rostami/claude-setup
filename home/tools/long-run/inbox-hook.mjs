#!/usr/bin/env node
// Purpose: the message hook of long-run's step sessions: after each tool call of a step's boss or of one of its agents, it puts
//   the owner's queued messages for that step into the session as context, each session once. A PostToolUse hook that only
//   long-run's own `claude -p` children run (the driver writes `<run>/hooks.json` and the child gets `--settings` with it),
//   never the owner's own sessions.
// Usage: run by Claude Code with the hook JSON on stdin and LONG_RUN_DIR (the run folder) and LONG_RUN_STEP (the step or item)
//   in the env (step-start.mjs sets both).
// Exports: none (a hook script).
// Invariants: never blocks or breaks a tool call: the exit code is always 0, and the output is one JSON line or nothing; every
//   error, a stdin over 64 MB, bad JSON, a bad env or an unsafe `agent_id` print nothing; one 5 s deadline for all of it, under
//   the hook's 10 s timeout, and on it the markers this call claimed are removed, so those messages wait for the next call;
//   reads only `<run>/control/` (no link followed, no FIFO waited on, every file capped, lib/inbox.mjs); the boss gets `tell` and
//   `answer` messages, an agent only a `tell` the boss has not read yet, so agents stop getting it once the boss has it; the
//   context stays at or under 9,000 characters (Claude Code caps it at 10,000), and what does not fit waits for the next call;
//   the first call of a run makes `control/hook-ok`, so `tell` can say the hook runs.
import { closeSync, openSync, rmSync, writeSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { ID_PATTERN } from './lib/ids.mjs';
import {
  BOSS_KEY, HOOK_OK, agentText, answerText, bossText, claim, keyOf, markerPath, messageFiles, readByBoss, readMessages,
} from './lib/inbox.mjs';

const DEADLINE_MS = 5 * 1000;
const STDIN_MAX_BYTES = 64 * 1024 * 1024; // the input holds the whole tool_response
const CONTEXT_MAX_CHARS = 9000; // one message (8 KB, its 500-byte question and the wrapper text) always fits
const SEPARATOR = '\n\n';

const claimed = []; // the markers this call made, removed again when it prints nothing

/** Ends the hook without output: the claimed messages count as unread again. */
function quietExit() {
  for (const path of claimed) rmSync(path, { force: true });
  process.exit(0);
}

/** The whole stdin as text; null when it is over STDIN_MAX_BYTES or fails. */
function readInput() {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    const finish = (text) => {
      process.stdin.destroy();
      resolve(text);
    };
    process.stdin.on('data', (chunk) => {
      size += chunk.length;
      if (size > STDIN_MAX_BYTES) finish(null);
      else chunks.push(chunk);
    });
    process.stdin.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => finish(null)); // an unreadable stdin is no hook input: nothing to deliver
  });
}

/** The text session `key` gets from one message file ('' when nothing in it is for that session). */
function textFor(messages, unitId, key) {
  const isBoss = key === BOSS_KEY;
  return messages.flatMap((one) => {
    if (one.kind === 'tell') return [isBoss ? bossText(one.message) : agentText(unitId, one.message)];
    if (one.kind === 'answer' && isBoss) return [answerText(one.question, one.message)];
    return []; // an answer is the boss's alone; any other kind reaches no session
  }).join(SEPARATOR);
}

/** The texts of the messages this call claims for `key`, oldest first, within CONTEXT_MAX_CHARS. */
function claimTexts(control, unitId, key) {
  const texts = [];
  let size = 0;
  for (const file of messageFiles(control, unitId)) {
    if (key !== BOSS_KEY && readByBoss(file)) continue;
    const text = textFor(readMessages(file), unitId, key);
    if (text === '') continue;
    if (size + text.length > CONTEXT_MAX_CHARS) break; // the rest keeps its order for the next tool call
    if (!claim(file, key)) continue; // another hook call of this session has it
    claimed.push(markerPath(file, key));
    texts.push(text);
    size += text.length + SEPARATOR.length;
  }
  return texts;
}

/** Makes `control/hook-ok` once per run (it already existing is fine). */
function markHookRan(control) {
  try {
    closeSync(openSync(join(control, HOOK_OK), 'wx'));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

async function main() {
  const raw = await readInput();
  if (raw === null) return;
  const key = keyOf(JSON.parse(raw));
  const { LONG_RUN_DIR: runDir, LONG_RUN_STEP: unitId } = process.env;
  if (key === null || !runDir || !isAbsolute(runDir) || !unitId || !ID_PATTERN.test(unitId)) return;
  const control = join(runDir, 'control');
  markHookRan(control);
  const texts = claimTexts(control, unitId, key);
  if (texts.length === 0) return;
  const output = { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: texts.join(SEPARATOR) } };
  // One line written synchronously (multi-line hook JSON was once ignored); after it the claims stand.
  writeSync(1, `${JSON.stringify(output)}\n`);
  claimed.length = 0;
}

setTimeout(quietExit, DEADLINE_MS).unref();
try {
  await main();
} catch (error) {
  process.stderr.write(`long-run inbox hook: ${error.message}\n`); // stdout stays empty, so the session gets nothing
}
quietExit();
