// Reads the forms that run text of their own for delete-commands.mjs (the delete-guard hook, ADR 0054) and judges that text by the
// rules rm has:
// - trap '<text>' <signals>: the text, as eval would run it;
// - ssh <host> <words>: the remote words, judged in a context that makes no file-system read (ctx.remote) and starts in the home.
import { firstFound } from './delete-places.mjs';
import { UNKNOWN, tildeValues } from './delete-values.mjs';
import { basenameOf, unquote } from './shell-words.mjs';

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
  const name = basenameOf(unquote(command ?? ''));
  if (name === 'trap') return judgeTrap(args, ctx, walkers);
  if (name === 'ssh') return judgeSsh(args, ctx, walkers);
  return undefined;
}
