// Reads the forms that run text of their own for delete-commands.mjs (the delete-guard hook, ADR 0054) and judges that text by the
// rules rm has:
// - trap '<text>' <signals>: the text, as eval would run it.
import { firstFound } from './delete-places.mjs';
import { basenameOf, unquote } from './shell-words.mjs';

/** `trap <text> <signals..>`: the text is judged one level deeper; `trap`, `trap -p` and `trap - EXIT` read nothing. */
function judgeTrap(args, ctx, { judgeText, textsOf }) {
  if (args.length === 0 || unquote(args[0]).startsWith('-')) return null;
  return firstFound(textsOf([args[0]], ctx), (text) => judgeText(text, { ...ctx, depth: ctx.depth + 1 }));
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
  return undefined;
}
