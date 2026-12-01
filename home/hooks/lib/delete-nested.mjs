// Reads the forms that run text of their own for delete-commands.mjs (the delete-guard hook, ADR 0054) and judges that text by the
// rules rm has:
// - trap '<text>' <signals>: the text, as eval would run it;
// - ssh <host> <words>: the remote words, judged in a context that makes no file-system read (ctx.remote) and starts in the home;
// - a script run by name (`bash x.sh`, `source x.sh`, `. x.sh`, `./x` with a shell shebang line): its text, read with readPlainFile
//   (at most MAX_SCRIPT_BYTES, a missing, linked or oversize file is not judged), judged one level deeper. A script read in a remote
//   command is not judged: its file is on the other host.
// Exports: judgeNestedForm(words, prefix, ctx, walkers) -> refusal text | null | undefined, judgeShellInput(args, prefix, ctx,
//   walkers) -> refusal text | null (a shell without -c) and MAX_SCRIPTS.
// Invariants: the words are model text: read, never run. This file never imports delete-commands.mjs: its walkers come in as
//   `walkers`, so there is no import cycle. At most MAX_SCRIPTS scripts are read per judged command (ctx.budget, one object every
//   copy of the context shares), so a script that runs itself stops, and no error but the read's own is caught or thrown.
import { isAbsolute, resolve } from 'node:path';
import { firstFound } from './delete-places.mjs';
import { FRESH, UNKNOWN, tildeValues, wordValues } from './delete-values.mjs';
import { readPlainFile } from './plain-file.mjs';
import { basenameOf, unquote } from './shell-words.mjs';

export const MAX_SCRIPTS = 16; // script reads (files and heredoc bodies written earlier) one command may cause
const MAX_SCRIPT_BYTES = 256 * 1024;
const SHELL_SHEBANG = /^#!\s*\S*\/(?:env\s+(?:-\S+\s+)*)?(?:sh|bash|zsh|dash)\b/;
const SOURCERS = new Set(['source', '.']);

/** `trap <text> <signals..>`: the text is judged one level deeper; `trap`, `trap -p` and `trap - EXIT` read nothing. */
function judgeTrap(args, ctx, { judgeText, textsOf }) {
  if (args.length === 0 || unquote(args[0]).startsWith('-')) return null;
  return firstFound(textsOf([args[0]], ctx), (text) => judgeText(text, { ...ctx, depth: ctx.depth + 1 }));
}

const SSH_VALUED = new Set('bcDEeFIiJLlmOopQRSWwB'); // ssh options whose value is the next word

/** Whether an ssh option word takes the next word: its first valued letter is its last (`-tp 22`; `-p22` and `-oUser=me` are glued). */
function takesNextWord(flag) {
  const at = [...flag].findIndex((letter, index) => index > 0 && SSH_VALUED.has(letter));
  return at === flag.length - 1;
}

/** The words after ssh's options and its host: the remote command. */
function remoteWordsOf(args) {
  let i = 0;
  for (; i < args.length && unquote(args[i]).startsWith('-'); i++) {
    if (takesNextWord(unquote(args[i]))) i++;
  }
  return args.slice(i + 1);
}

/** A remote shell starts in its home and sees only HOME (the local HOME stands in for the remote one), no names of this command. */
function remoteContext(ctx) {
  const [home] = tildeValues('', ctx);
  const cwd = home.text.includes(UNKNOWN) ? null : home.text;
  return { ...ctx, depth: ctx.depth + 1, remote: true, env: { HOME: ctx.env.HOME }, vars: new Map(), exported: new Set(), groups: [],
    positional: null, cwd };
}

/** `ssh [options] <host> <words>`: the words, as the local shell passes them on, judged by their own text only; no words, no read. */
function judgeSsh(args, ctx, { judgeText, textsOf }) {
  const words = remoteWordsOf(args);
  if (words.length === 0) return null;
  const remote = remoteContext(ctx);
  return firstFound(textsOf(words, ctx), (text) => judgeText(text, remote));
}

/**
 * The path a raw word names: one known path, relative to the cwd; null when the word is unknown, lost, fresh, a glob or empty, the cwd
 * is unknown, or the command is remote (a path there is on another host).
 */
function scriptPath(raw, ctx) {
  if (ctx.remote === true) return null;
  const values = wordValues(raw, ctx);
  const [value] = values;
  const isKnown = values.length === 1 && value.lost === null && !value.glob && value.text !== ''
    && !value.text.includes(UNKNOWN) && !value.text.includes(FRESH);
  if (!isKnown) return null;
  if (isAbsolute(value.text)) return resolve(value.text);
  return ctx.cwd === null || ctx.cwd === FRESH ? null : resolve(ctx.cwd, value.text);
}

/** The text of the script a raw word names, or null: no path, the budget spent, or a file that cannot be read (not judged). */
function readScript(raw, ctx) {
  const path = scriptPath(raw, ctx);
  if (path === null || ctx.budget.scripts <= 0) return null;
  ctx.budget.scripts--;
  try {
    return readPlainFile(path, MAX_SCRIPT_BYTES);
  } catch {
    return null; // missing, a link, a FIFO or device, a folder, over the cap or unreadable: ADR 0054 item 5 says it is not judged
  }
}

/** `bash|sh|zsh|dash [options] [-s] [script [$1 ..]]`: the script judged one level deeper in a new shell; stdin is not read. */
export function judgeShellInput(args, prefix, ctx, { judgeText, shellContext }) {
  let i = 0;
  let readsStdin = false;
  for (; i < args.length && /^[-+]./.test(unquote(args[i])); i++) {
    const flag = unquote(args[i]);
    if (/^[-+][oO]$/.test(flag)) i++;
    else if (/^-[^-]*s/.test(flag)) readsStdin = true;
  }
  const operands = args.slice(i);
  if (readsStdin || operands.length === 0) return null;
  const text = readScript(operands[0], ctx);
  return text === null ? null : judgeText(text, shellContext(operands, prefix, ctx));
}

/** `source <file> [args]` and `. <file> [args]`: the file runs in the current shell, one level deeper, with the args as $1 ... */
function judgeSource(args, ctx, { judgeText }) {
  const [file, ...rest] = args;
  const text = file === undefined ? null : readScript(file, ctx);
  if (text === null) return null;
  const positional = rest.length === 0 ? ctx.positional : [ctx.positional?.[0], ...rest.map((word) => wordValues(word, ctx))];
  return judgeText(text, { ...ctx, depth: ctx.depth + 1, positional });
}

/** A command whose name holds a `/`: read, and judged as a script only when its first line is a shell shebang. */
function judgeScriptByPath(words, prefix, ctx, { judgeText, shellContext }) {
  const text = readScript(words[0], ctx);
  if (text === null || !SHELL_SHEBANG.test(text.split('\n', 1)[0])) return null;
  return judgeText(text, shellContext(words, prefix, ctx));
}

/**
 * Judges a trap, ssh, script-by-name or heredoc form.
 * @param {string[]} words the call's raw words after any wrappers: the command, then its arguments (redirects dropped)
 * @param {Array} prefix the call's own `NAME=value` words, as delete-commands.mjs reads them
 * @param {object} ctx the walk's context (judgeCommand in delete-commands.mjs)
 * @param {{ judgeText: Function, shellContext: Function, textsOf: Function }} walkers delete-commands.mjs's walkers, passed in to
 *   avoid an import cycle
 * @returns {string | null | undefined} a refusal text, null when the call is free, undefined when it is none of these forms
 */
export function judgeNestedForm(words, prefix, ctx, walkers) {
  const [command, ...args] = words;
  const written = unquote(command ?? '');
  const name = basenameOf(written);
  if (name === 'trap') return judgeTrap(args, ctx, walkers);
  if (name === 'ssh') return judgeSsh(args, ctx, walkers);
  if (SOURCERS.has(name)) return judgeSource(args, ctx, walkers);
  if (written.includes('/')) return judgeScriptByPath(words, prefix, ctx, walkers);
  return undefined;
}
