// lane-push: after a Bash call that really ran git commit, rebase, cherry-pick, am, revert or merge, starts push-lane.mjs in the
// background for each repo folder the command names, so a lane branch's remote copy follows its commits (ADR 0051).
// PostToolUse(Bash) and PostToolUseFailure(Bash), registered with `async: true` and timeout 10 in settings/base.json (a Bash call
// that exits non-zero fires PostToolUseFailure instead of PostToolUse): for each folder the command names it starts
// `push-lane.mjs <folder>` (home/tools/land) as a detached process and exits at once. push-lane.mjs decides whether the folder is on
// a lane branch and has a remote, pushes, and logs. It pushes only a lane that a board `start` claimed (its
// `branch.<lane>.cs-lane-base` record), never a helper branch.
// Trigger: a simple command that runs `git`, after any `VAR=val`, `env`, `command` or shell keyword and git's global options
//   (`-C dir`, `-c k=v`), with one of those subcommands. The words in a quote, a comment or a heredoc, and another program's
//   arguments, never trigger it. The parse is quote-aware and linear; a `bash -c "..."` or `$(...)` body may be missed, and the
//   next real commit then pushes.
// Exports: none (a hook script).
// Invariants: never prints (stdout or stderr), the exit code is always 0, and it never blocks or waits on a child: each child is
//   detached, its stdio ignored and unref'd. Input that is not JSON, over 4 MiB or not closed within 2 s, a command that runs no
//   git history command, a missing folder and a failed spawn all end silently. The command text is agent text: it is never run by
//   a shell, only scanned once from start to end and matched by linear regexes, and its folder words only become argv items. A
//   hostile `-C` folder only makes push-lane.mjs push that repo's own claimed lane branch to its own remote (accepted, plan
//   rm-guard THREAT). No state, no lock, no log: push-lane.mjs logs.
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const READ_DEADLINE_MS = 2000; // below the 10 s timeout in settings/base.json, so a stdin that never closes ends here, silently
const MAX_FOLDERS = 4;
const TOOL = fileURLToPath(new URL('../tools/land/push-lane.mjs', import.meta.url));
const HISTORY_COMMANDS = new Set(['commit', 'rebase', 'cherry-pick', 'am', 'revert', 'merge']);
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path']);
const ASSIGNMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;
// words that may stand before `git` in a simple command without changing what it runs
const LEADING_WORDS = new Set(['env', 'command', '!', '{', 'if', 'then', 'elif', 'else', 'do', 'while', 'until', 'time']);
const NEWLINE = '\n';
const COMMAND_ENDS = new Set([';', '&', '|', '(', ')', NEWLINE]);
const BLANKS = new Set([' ', '\t', '\r']);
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

/**
 * @typedef {object} Scan the state of one pass over a command text
 * @property {string} text the command
 * @property {number} pos the next character to read
 * @property {string[][]} commands the finished simple commands, each as its words
 * @property {string[]} words the words of the simple command being read
 * @property {string} word the word being read, quotes removed
 * @property {boolean} isWordOpen whether a word is being read (an empty `''` is a word too)
 * @property {{ isTabStripped: boolean } | null} pendingHeredoc set after `<<`: the next word is its delimiter
 * @property {{ delimiter: string, isTabStripped: boolean }[]} heredocs delimiters read on this line, whose bodies follow it
 */

/** Adds text to the word being read. */
function addToWord(scan, text) {
  scan.word += text;
  scan.isWordOpen = true;
}

/** Ends the word being read: it is the delimiter of a pending heredoc, else a word of the current simple command. */
function endWord(scan) {
  if (!scan.isWordOpen) return;
  const word = scan.word;
  scan.word = '';
  scan.isWordOpen = false;
  if (scan.pendingHeredoc === null) {
    scan.words.push(word);
    return;
  }
  scan.heredocs.push({ delimiter: word, isTabStripped: scan.pendingHeredoc.isTabStripped });
  scan.pendingHeredoc = null;
}

/** Ends the current simple command; an empty one (`&&`, `;;`) is dropped. */
function endCommand(scan) {
  if (scan.words.length > 0) scan.commands.push(scan.words);
  scan.words = [];
}

/** Reads a single-quoted part: everything is literal up to the next `'`, or to the end when it never closes. */
function readSingleQuoted(scan) {
  const start = scan.pos + 1;
  const close = scan.text.indexOf("'", start);
  const end = close === -1 ? scan.text.length : close;
  addToWord(scan, scan.text.slice(start, end));
  scan.pos = end + 1;
}

/** Reads a double-quoted part: a backslash makes the next character literal; it ends at the next `"` or at the end. */
function readDoubleQuoted(scan) {
  scan.pos++;
  scan.isWordOpen = true;
  while (scan.pos < scan.text.length) {
    const char = scan.text[scan.pos++];
    if (char === '"') return;
    if (char === '\\' && scan.pos < scan.text.length) addToWord(scan, scan.text[scan.pos++]);
    else addToWord(scan, char);
  }
}

/** Reads a backslash outside quotes: the next character is literal; a backslash and a newline are a line join and vanish. */
function readEscape(scan) {
  scan.pos++;
  if (scan.pos >= scan.text.length) return;
  const char = scan.text[scan.pos++];
  if (char !== '\n') addToWord(scan, char);
}

/** Skips a `#` comment up to its newline; the newline itself is left to end the command. */
function skipComment(scan) {
  const newline = scan.text.indexOf('\n', scan.pos);
  scan.pos = newline === -1 ? scan.text.length : newline;
}

/** @returns {boolean} whether the `<` at pos starts `<<` or `<<-` and is not part of `<<<` */
function isHeredocOperator(scan) {
  const { text, pos } = scan;
  return text.startsWith('<<', pos) && text[pos + 2] !== '<' && text[pos - 1] !== '<';
}

/** Reads `<<` or `<<-`: it ends the word before it and makes the next word the heredoc delimiter. */
function openHeredoc(scan) {
  endWord(scan);
  scan.pos += 2;
  const isTabStripped = scan.text[scan.pos] === '-';
  if (isTabStripped) scan.pos++;
  scan.pendingHeredoc = { isTabStripped };
}

/** Skips whole lines of one heredoc body, up to and including the line that equals its delimiter, or to the end. */
function skipHeredocBody(scan, { delimiter, isTabStripped }) {
  while (scan.pos < scan.text.length) {
    const newline = scan.text.indexOf('\n', scan.pos);
    const end = newline === -1 ? scan.text.length : newline;
    const line = scan.text.slice(scan.pos, end);
    scan.pos = end + 1;
    if ((isTabStripped ? line.replace(/^\t+/, '') : line) === delimiter) return;
  }
}

/** Reads a character that ends the simple command (`;`, `&`, `|`, `(`, `)` or a newline); a newline is followed by heredoc bodies. */
function readCommandEnd(scan) {
  const isNewline = scan.text[scan.pos] === NEWLINE;
  endWord(scan);
  endCommand(scan);
  scan.pos++;
  if (isNewline) {
    for (const heredoc of scan.heredocs.splice(0)) skipHeredocBody(scan, heredoc);
  }
}

/** Reads the next piece of the command text, by what the character at pos starts. */
function readNext(scan) {
  const char = scan.text[scan.pos];
  if (char === "'") return readSingleQuoted(scan);
  if (char === '"') return readDoubleQuoted(scan);
  if (char === '\\') return readEscape(scan);
  if (char === '#' && !scan.isWordOpen) return skipComment(scan);
  if (char === '<' && isHeredocOperator(scan)) return openHeredoc(scan);
  if (COMMAND_ENDS.has(char)) return readCommandEnd(scan);
  if (BLANKS.has(char)) endWord(scan);
  else addToWord(scan, char);
  scan.pos++;
}

/**
 * Splits a Bash command text into its simple commands, as bash does and without running it: one linear pass that removes
 * quotes, drops comments and heredoc bodies, and leaves out the heredoc operator and its delimiter. A quote or heredoc that
 * never closes ends the scan; what was read before it counts. The body of `bash -c "..."` stays one word, so it is not split.
 * @returns {string[][]} the words of each simple command
 */
function simpleCommandsOf(command) {
  /** @type {Scan} */
  const scan = { text: command, pos: 0, commands: [], words: [], word: '', isWordOpen: false, pendingHeredoc: null, heredocs: [] };
  while (scan.pos < scan.text.length) readNext(scan);
  endWord(scan);
  endCommand(scan);
  return scan.commands;
}

/** @returns {string | undefined} the first word at or after `from` that is not a git global option or its value */
function gitSubcommandOf(words, from) {
  for (let index = from; index < words.length; index++) {
    if (!words[index].startsWith('-')) return words[index];
    if (GIT_OPTIONS_WITH_VALUE.has(words[index])) index++; // `-C dir`; a `--git-dir=dir` word carries its value
  }
  return undefined;
}

/** @returns {boolean} whether one simple command runs git with a history subcommand, after any `VAR=val`, `env` or shell keyword */
function isGitHistoryRun(words) {
  const gitIndex = words.findIndex((word) => !LEADING_WORDS.has(word) && !ASSIGNMENT_WORD.test(word));
  if (gitIndex === -1 || !(words[gitIndex] === 'git' || words[gitIndex].endsWith('/git'))) return false;
  return HISTORY_COMMANDS.has(gitSubcommandOf(words, gitIndex + 1));
}

/** @returns {boolean} whether the command text really runs git commit, rebase, cherry-pick, am, revert or merge */
function isHistoryCommand(command) {
  return simpleCommandsOf(command).some(isGitHistoryRun);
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
