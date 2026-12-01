// Reads the forms that run text of their own for delete-commands.mjs (the delete-guard hook, ADR 0054) and judges that text by the
// rules rm has:
// - trap '<text>' <signals>: the text, as eval would run it;
// - ssh <host> <words>: the remote words, judged in a context that makes no file-system read (ctx.remote) and starts in the home;
// - a script run by name (`bash x.sh`, `source x.sh`, `. x.sh`, `./x` with a shell shebang line): its text, read with readPlainFile
//   (at most MAX_SCRIPT_BYTES, a missing, linked or oversize file is not judged), judged one level deeper. A script read in a remote
//   command is not judged: its file is on the other host;
// - a heredoc fed to a shell (`bash <<EOF`, `bash -s <<EOF`): its body, one level deeper (a quoted heredoc in a new shell, an unquoted
//   one as eval, since the outer shell expands it first); one that `cat` or `tee` writes to a file is kept in ctx.written, so a
//   `bash <file>` later in the same command reads that body, not the file (a `>>` or `tee -a` adds it to the file's text). A heredoc
//   reaches a shell that reads stdin also through a `|` from a `cat` with no file operands (ctx.pipedHeredoc), and reaches the
//   remote shell of an ssh with no command or a shell that reads stdin. Any other heredoc is data and is not judged.
// Exports: judgeNestedForm(words, prefix, ctx, walkers) -> refusal text | null | undefined, judgeShellInput(args, prefix, ctx,
//   walkers) -> refusal text | null (a shell without -c), redirectsOf(words, ctx) -> { heredoc, outputs, feeds } and MAX_SCRIPTS.
// Invariants: the words are model text: read, never run. This file never imports delete-commands.mjs: its walkers come in as
//   `walkers`, so there is no import cycle. At most MAX_SCRIPTS scripts are read per judged command (ctx.budget, one object every
//   copy of the context shares; ctx.written is shared the same way), so a script that runs itself stops, and no error but the read's
//   own is caught or thrown. ctx.heredocs holds the heredocs of the text being judged that no operator has taken yet.
import { isAbsolute, resolve } from 'node:path';
import { firstFound } from './delete-places.mjs';
import { FRESH, UNKNOWN, tildeValues, wordValues } from './delete-values.mjs';
import { readPlainFile } from './plain-file.mjs';
import { basenameOf, unquote } from './shell-words.mjs';

export const MAX_SCRIPTS = 16; // script reads (files and heredoc bodies written earlier) one command may cause
const MAX_SCRIPT_BYTES = 256 * 1024;
const SHELL_SHEBANG = /^#!\s*\S*\/(?:env\s+(?:-\S+\s+)*)?(?:sh|bash|zsh|dash)\b/;
const SOURCERS = new Set(['source', '.']);
const STDIN_ZERO = 'bash'; // $0 of a shell that reads its commands from a heredoc
const HEREDOC_OPERATOR = /^<<(?!<)-?/; // `<<` and `<<-`, not the here-string `<<<`
const OUTPUT_OPERATOR = /^(>{1,2})(?![>&|!])([\s\S]*)$/; // `>` and `>>` with the file glued on or in the next word, not `>&2` or `>|`
const TEE_APPEND = /^-[^-]*a|^--append$/;
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);

/** `trap [--] <text> <signals..>`: the text is judged one level deeper; `trap`, `trap -p` and `trap - EXIT` read nothing. */
function judgeTrap(args, ctx, { judgeText, textsOf }) {
  const text = (args.length > 0 && unquote(args[0]) === '--' ? args.slice(1) : args)[0];
  if (text === undefined || unquote(text).startsWith('-')) return null;
  return firstFound(textsOf([text], ctx), (nested) => judgeText(nested, { ...ctx, depth: ctx.depth + 1 }));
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

/** Whether the remote words leave the remote shell reading stdin: no command (the login shell), or a shell with -s or no script. */
function readsRemoteStdin(words) {
  return words.length === 0 || (SHELLS.has(basenameOf(unquote(words[0]))) && shellOperands(words.slice(1)).readsStdin);
}

/**
 * `ssh [options] <host> <words>`: the words, as the local shell passes them on, judged by their own text only. A heredoc that feeds
 * a remote shell reading stdin is judged as that shell's commands: an unquoted one is expanded here first, so it sees this
 * command's names, but its paths stay remote.
 */
function judgeSsh(args, ctx, { judgeText, textsOf }) {
  const words = remoteWordsOf(args);
  const remote = remoteContext(ctx);
  const fromWords = words.length === 0 ? null : firstFound(textsOf(words, ctx), (text) => judgeText(text, remote));
  const heredoc = stdinHeredocOf(ctx);
  if (fromWords !== null || heredoc === null || !readsRemoteStdin(words)) return fromWords;
  const inner = heredoc.quoted ? remoteContext(ctx) : { ...remoteContext(ctx), vars: new Map(ctx.vars), env: ctx.env };
  return judgeText(heredoc.body, inner);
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

/**
 * The text of the script a raw word names, or null: no path, the budget spent, or a file that cannot be read (not judged). A file
 * that `cat` or `tee` wrote earlier in the same command reads as the body they wrote.
 */
function readScript(raw, ctx) {
  const path = scriptPath(raw, ctx);
  return path === null ? null : readPath(path, ctx);
}

/** The text at a known path, within the budget: what `cat` or `tee` wrote earlier in this command, else the file; null when unread. */
function readPath(path, ctx) {
  if (ctx.budget.scripts <= 0) return null;
  ctx.budget.scripts--;
  if (ctx.written.has(path)) return ctx.written.get(path);
  try {
    return readPlainFile(path, MAX_SCRIPT_BYTES);
  } catch {
    return null; // missing, a link, a FIFO or device, a folder, over the cap or unreadable: ADR 0054 item 5 says it is not judged
  }
}

/** The heredoc a command reads as its stdin: its own, else the one a `cat` before a `|` feeds it; null when it reads none. */
const stdinHeredocOf = (ctx) => ctx.redirects.heredoc ?? ctx.pipedHeredoc ?? null;

/** A shell's words split into its operands (script, then $1 ..) and whether it reads its commands from stdin: -s or no script, not -c. */
function shellOperands(args) {
  let i = 0;
  const flags = { hasText: false, hasStdinFlag: false };
  for (; i < args.length && /^[-+]./.test(unquote(args[i])); i++) {
    const flag = unquote(args[i]);
    if (/^[-+][oO]$/.test(flag)) i++;
    else if (/^-[^-]*c/.test(flag)) flags.hasText = true;
    else if (/^-[^-]*s/.test(flag)) flags.hasStdinFlag = true;
  }
  const operands = args.slice(i);
  return { operands, readsStdin: !flags.hasText && (flags.hasStdinFlag || operands.length === 0) };
}

/** A shell that reads its commands from a heredoc: the body judged one level deeper; from another pipe or a terminal, nothing. */
function judgeStdin(operands, prefix, ctx, { judgeText, shellContext }) {
  const heredoc = stdinHeredocOf(ctx);
  if (heredoc === null) return null;
  const inner = heredoc.quoted ? shellContext([STDIN_ZERO, ...operands], prefix, ctx) : { ...ctx, depth: ctx.depth + 1 };
  return judgeText(heredoc.body, inner);
}

/**
 * Judges `bash|sh|zsh|dash [options] [-s] [script [$1 ..]]`, a shell without -c: the script, or with -s (or no script) the heredoc
 * that feeds it, judged one level deeper in a new shell.
 * @param {string[]} args the raw words after the shell, redirects dropped
 * @param {Array} prefix the call's own `NAME=value` words
 * @param {object} ctx the walk's context (judgeCommand in delete-commands.mjs)
 * @param {{ judgeText: Function, shellContext: Function }} walkers delete-commands.mjs's walkers
 * @returns {string | null} a refusal text, or null when the shell runs nothing the guard can read
 */
export function judgeShellInput(args, prefix, ctx, walkers) {
  const { operands, readsStdin } = shellOperands(args);
  if (readsStdin) return judgeStdin(operands, prefix, ctx, walkers);
  const text = readScript(operands[0], ctx);
  return text === null ? null : walkers.judgeText(text, walkers.shellContext(operands, prefix, ctx));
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
 * `cat` or `tee` writing a heredoc to files: each file that is one known path keeps the body (nothing is judged here); one that
 * is appended to keeps its current text, unread as ''.
 */
function recordWritten(files, ctx) {
  const { heredoc } = ctx.redirects;
  if (heredoc === null) return;
  for (const { raw, append } of files) {
    const path = scriptPath(raw, ctx);
    if (path !== null) ctx.written.set(path, (append ? (readPath(path, ctx) ?? '') : '') + heredoc.body);
  }
}

/** The heredoc a `<<` word opens: the first one of the text with its delimiter that no operator took yet (taken now), or null. */
function takeHeredoc(word, next, ctx) {
  const glued = word.replace(HEREDOC_OPERATOR, '');
  const delimiter = unquote(glued === '' ? (next ?? '') : glued);
  const at = ctx.heredocs.findIndex((entry) => entry.delimiter === delimiter);
  return at === -1 ? null : ctx.heredocs.splice(at, 1)[0];
}

/**
 * Reads the redirects of one command's raw words, before they are dropped: the heredoc that feeds it (the last one, as in a shell;
 * each `<<` takes one from ctx.heredocs), the raw words of the files its `>` and `>>` write and whether each appends, and `feeds`
 * (set by judgeNestedForm for a `cat` whose output goes to a pipe).
 * @param {string[]} words the segment's raw words, redirects included
 * @param {{ heredocs: object[] }} ctx the context of the text being judged
 * @returns {{ heredoc: { quoted: boolean, body: string } | null, outputs: { raw: string, append: boolean }[], feeds: object | null }}
 */
export function redirectsOf(words, ctx) {
  const redirects = { heredoc: null, outputs: [], feeds: null };
  for (const [index, word] of words.entries()) {
    const output = OUTPUT_OPERATOR.exec(word);
    if (output !== null) {
      const target = output[2] === '' ? words[index + 1] : output[2];
      if (target !== undefined) redirects.outputs.push({ raw: target, append: output[1] === '>>' });
    } else if (HEREDOC_OPERATOR.test(word)) {
      redirects.heredoc = takeHeredoc(word, words[index + 1], ctx) ?? redirects.heredoc;
    }
  }
  return redirects;
}

/** `cat` and `tee` judge nothing: they record the heredoc they write, and a `cat` with no file operands and no output file feeds a pipe. */
function judgeHeredocWriter(name, args, ctx) {
  const operands = args.filter((word) => !unquote(word).startsWith('-'));
  const { outputs, heredoc } = ctx.redirects;
  if (name === 'cat' && operands.length === 0 && outputs.length === 0) ctx.redirects.feeds = heredoc;
  const append = args.some((word) => TEE_APPEND.test(unquote(word)));
  recordWritten(name === 'cat' ? outputs : operands.map((raw) => ({ raw, append })), ctx);
  return null;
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
  const spelled = unquote(command ?? '');
  const name = basenameOf(spelled);
  if (name === 'trap') return judgeTrap(args, ctx, walkers);
  if (name === 'ssh') return judgeSsh(args, ctx, walkers);
  if (SOURCERS.has(name)) return judgeSource(args, ctx, walkers);
  if (name === 'cat' || name === 'tee') return judgeHeredocWriter(name, args, ctx);
  if (spelled.includes('/')) return judgeScriptByPath(words, prefix, ctx, walkers);
  return undefined;
}
