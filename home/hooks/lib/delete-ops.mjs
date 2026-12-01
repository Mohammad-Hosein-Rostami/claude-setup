// Reads the targets of one rm, unlink or mv call for the delete-guard hook (ADR 0054) and judges each of them: every value a
// target word resolves to (delete-values.mjs) is judged by delete-places.mjs. Used by delete-commands.mjs and delete-tools.mjs.
// Exports: judgeDelete(op, args, ctx) -> refusal text | null; removeTargets(args) -> { targets, recursive }.
// Invariants: the words are model text: read, never run. This file imports neither delete-commands.mjs nor delete-tools.mjs, so
//   both can import it without a cycle.
import { firstFound, targetReason } from './delete-places.mjs';
import { wordValues } from './delete-values.mjs';
import { unquote } from './shell-words.mjs';

/** rm and unlink: targets are the words that are not flags, and every word after `--`; recursive with -r, -R or --recursive. */
export function removeTargets(args) {
  const dashes = args.findIndex((word) => unquote(word) === '--');
  const options = dashes === -1 ? args : args.slice(0, dashes);
  const isFlag = (word) => /^-./.test(unquote(word));
  const flags = options.filter(isFlag).map(unquote);
  const recursive = flags.some((flag) => flag === '--recursive' || (!flag.startsWith('--') && /[rR]/.test(flag)));
  return { targets: [...options.filter((word) => !isFlag(word)), ...(dashes === -1 ? [] : args.slice(dashes + 1))], recursive };
}

/** mv: each source is judged as a recursive delete; the destination (the last word, or the `-t` folder) is not. */
function moveSources(args) {
  const words = [];
  let hasTargetFolder = false;
  for (let i = 0; i < args.length; i++) {
    const word = unquote(args[i]);
    if (word === '--') {
      words.push(...args.slice(i + 1));
      break;
    }
    if (!word.startsWith('-') || word === '-') words.push(args[i]);
    hasTargetFolder ||= /^-[^-]*t|^--target-directory/.test(word);
    if (/^-[^-]*[tS]$|^--(target-directory|suffix)$/.test(word)) i++; // the flag's value is the next word
  }
  return { targets: hasTargetFolder ? words : words.slice(0, -1), recursive: true };
}

/**
 * Judges the targets of one delete call.
 * @param {string} op the command a refusal names (`rm`, `unlink`, `mv`, or a form such as `find -delete`); only `mv` reads its
 *   words as mv does, every other op as rm does
 * @param {string[]} args the raw words after the command
 * @param {object} ctx the walk's context (judgeCommand in delete-commands.mjs)
 * @returns {string | null} the refusal text of the first target that must be refused, else null
 */
export function judgeDelete(op, args, ctx) {
  const { targets, recursive } = op === 'mv' ? moveSources(args) : removeTargets(args);
  const judgeWord = (word) => firstFound(wordValues(word, ctx), (value) => targetReason({ op, word, value, recursive }, ctx));
  return firstFound(targets, judgeWord);
}
