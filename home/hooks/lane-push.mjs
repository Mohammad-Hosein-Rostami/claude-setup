// lane-push: after a Bash call that ran git commit, rebase, cherry-pick, am or revert, starts push-lane.mjs in the background for each repo folder the command names, so a lane branch's remote copy follows its commits (ADR 0051).
// PostToolUse(Bash) and PostToolUseFailure(Bash), registered with `async: true` and timeout 10 in settings/base.json (a Bash call
// that exits non-zero fires PostToolUseFailure instead of PostToolUse): for each folder the command names it starts
// `push-lane.mjs <folder>` (home/tools/land) as a detached process and exits at once. push-lane.mjs decides whether the folder is on
// a lane branch and has a remote, pushes, and logs.
// Exports: none (a hook script).
// Invariants: never prints (stdout or stderr), the exit code is always 0, and it never blocks or waits on a child: each child is
//   detached, its stdio ignored and unref'd. Input that is not JSON, over 4 MiB or not closed within 2 s, a command with no git
//   history word, a missing folder and a failed spawn all end silently. The command text is agent text: it is never run by a shell,
//   only matched by linear regexes, and its folder words only become argv items. A hostile `-C` folder only makes push-lane.mjs push
//   that repo's own `lane/*` branch to its own remote (accepted, plan rm-guard THREAT). No state, no lock, no log: push-lane.mjs logs.
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const READ_DEADLINE_MS = 2000; // below the 10 s timeout in settings/base.json, so a stdin that never closes ends here, silently
const MAX_FOLDERS = 4;
const TOOL = fileURLToPath(new URL('../tools/land/push-lane.mjs', import.meta.url));
const GIT_WORD = /\bgit\b/;
const HISTORY_WORD = /\b(commit|rebase|cherry-pick|am|revert)\b/;
// a `-C <word>` or `cd <word>`; group 1 is the word with its quotes
const FOLDER_WORD = /(?:^|[\s;&|(])(?:-C|cd)\s+("[^"]*"|'[^']*'|[^\s;&|()]+)/g;
const QUOTED_WORD = /^(["'])(.*)\1$/;

/**
 * The whole stdin as text.
 * @returns {Promise<string | null>} null when stdin fails, passes MAX_INPUT_BYTES or does not close within READ_DEADLINE_MS.
 */
function readInput() {
  return new Promise((resolveText) => {
    const chunks = [];
    let size = 0;
    const finish = (text) => {
      clearTimeout(deadline);
      process.stdin.destroy(); // releases a pipe that is still open, so the hook exits now
      resolveText(text);
    };
    const deadline = setTimeout(() => finish(null), READ_DEADLINE_MS);
    process.stdin.on('data', (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_INPUT_BYTES) finish(null);
    });
    process.stdin.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => finish(null)); // an unreadable stdin is no hook input: nothing to push
  });
}

/** @returns {{ cwd: string, command: string } | null} the working folder and Bash command of a hook input text, else null */
function commandOf(text) {
  let input;
  try {
    input = JSON.parse(text);
  } catch {
    return null; // not hook JSON: nothing to push
  }
  const { cwd, tool_input: toolInput } = input ?? {};
  return typeof cwd === 'string' && typeof toolInput?.command === 'string' ? { cwd, command: toolInput.command } : null;
}

/** @returns {boolean} whether the command text names git and one of the history words */
function isHistoryCommand(command) {
  return GIT_WORD.test(command) && HISTORY_WORD.test(command);
}

/** @returns {boolean} whether the path is an existing folder; stat never opens the path, so a FIFO cannot hold the hook */
function isFolder(path) {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false; // EACCES, ELOOP: a folder this hook cannot read is not one it names
  }
}

/** @returns {string | null} the absolute path a `-C` or `cd` word names, or null for a word with `$` (a shell value, unknown here) */
function pathOfWord(cwd, rawWord) {
  const word = rawWord.replace(QUOTED_WORD, '$2');
  if (word.includes('$')) return null;
  return resolve(cwd, word.startsWith('~/') ? join(homedir(), word.slice(2)) : word);
}

/** @returns {string[]} the existing folders among cwd and the command's `-C` and `cd` words, in order, without repeats, at most MAX_FOLDERS */
function foldersOf(cwd, command) {
  const words = [...command.matchAll(FOLDER_WORD)].map((match) => pathOfWord(cwd, match[1]));
  const candidates = new Set([cwd, ...words.filter((path) => path !== null)]);
  const folders = [];
  for (const path of candidates) {
    if (folders.length === MAX_FOLDERS) break;
    if (isFolder(path)) folders.push(path);
  }
  return folders;
}

/** Starts push-lane.mjs for one folder as a detached process that outlives this hook. */
function startPush(folder) {
  const child = spawn(process.execPath, [TOOL, folder], { detached: true, stdio: 'ignore', windowsHide: true });
  // A spawn that fails later (ENOENT, EAGAIN) emits 'error'; unheard it would crash the hook with a stack on stderr. The hook
  // must stay silent; a push that never started is tried again after the next history command.
  child.on('error', () => {});
  child.unref();
}

async function main() {
  const text = await readInput();
  const input = text === null ? null : commandOf(text);
  if (input === null || !isHistoryCommand(input.command)) return;
  for (const folder of foldersOf(input.cwd, input.command)) startPush(folder);
}

try {
  await main();
} catch {
  // Silent by design: any output would reach every session (home/ is live in all of them); push-lane.mjs keeps the log.
}
process.exitCode = 0;
