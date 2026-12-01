// Reads the command wrappers (sudo, env, nice, timeout, ionice, setsid, chrt, taskset, stdbuf and the like) for the delete-guard
// hook (ADR 0054): skips a wrapper and its own words to the command it runs, for delete-commands.mjs and delete-tools.mjs.
// Exports: ASSIGNMENT (the regex of a `NAME=value` word); commandStart(words, start, onAssign) -> the index of the command the
//   wrappers run, or of an `env` that has -S (the command is in its text); splitStringText(words, start) -> the text of that
//   env's -S for find -exec; judgeSplitString(words, prefix, ctx, walkers) -> the refusal for that text, as the walk judges it.
// Invariants: the words are model text: read, never run. Imports only shell-words.mjs, so both users can import this file.
//   Each -S inside a -S is one level deeper (shellContext), so the walk's MAX_DEPTH bounds it; commandStart never loops on env.
import { basenameOf, unquote } from './shell-words.mjs';

export const ASSIGNMENT = /^([A-Za-z_]\w*)(\+?)=/; // `NAME=value`, `NAME+=value`
const ANY_WORD = /./;
const SEPARATOR_ESCAPES = '_tnrvf'; // env -S splits on `\_`; the others make whitespace; read as spaces they judge more words, never fewer
const commandName = (raw) => basenameOf(unquote(raw ?? ''));

// Commands that run the words after their own options. `short` letters and `long` names take a value, glued (`-uroot`,
// `--user=root`) or as the next word. `assigns`: `NAME=value` words come before the command. `operand`: the one plain word before
// the command (timeout's duration, chrt's priority, taskset's mask) when it matches. Sources: the sudo.ws manual and the man7.org
// pages of each tool (ADR 0054 item 5).
const WRAPPERS = new Map([
  ['sudo', { short: 'aCcDghpRrTtUu', assigns: true, long: ['auth-type', 'chdir', 'chroot', 'close-from', 'command-timeout', 'group',
    'host', 'login-class', 'other-user', 'prompt', 'role', 'type', 'user'] }],
  ['env', { short: 'aCPSu', long: ['argv0', 'chdir', 'split-string', 'unset'], assigns: true }],
  ['command', {}], ['builtin', {}], ['nohup', {}], ['setsid', {}],
  ['exec', { short: 'a' }],
  ['time', { short: 'fo', long: ['format', 'output'] }],
  ['nice', { short: 'n', long: ['adjustment'] }],
  ['timeout', { short: 'ks', long: ['kill-after', 'signal'], operand: ANY_WORD }],
  ['ionice', { short: 'cnPpu', long: ['class', 'classdata', 'pgid', 'pid', 'uid'] }],
  // the priority is optional for some policies (util-linux 2.42), so only digits count: `chrt -b rm` reaches rm
  ['chrt', { short: 'DPTUX', operand: /^\d+$/,
    long: ['clamp-max', 'clamp-min', 'sched-deadline', 'sched-period', 'sched-runtime'] }],
  ['taskset', { operand: ANY_WORD }],
  ['stdbuf', { short: 'eio', long: ['error', 'input', 'output'] }],
]);
const ENV = WRAPPERS.get('env');
const SPLIT_STRING = 'split-string';
const SPLIT_LETTER = 'S';

/** Whether the option word takes the next word as its value: `-u`, `-nu` and `--user` do; `-uroot` and `--user=root` carry it. */
function takesNextWord(word, spec) {
  if (word.startsWith('--')) return (spec.long ?? []).includes(word.slice(2));
  const letters = word.slice(1);
  const valued = [...letters].findIndex((letter) => (spec.short ?? '').includes(letter));
  return valued !== -1 && valued === letters.length - 1;
}

/** The index after the wrapper at `start` and its own words; `onAssign` gets each `NAME=value` word an `assigns` wrapper has. */
function wrapperEnd(words, start, spec, onAssign) {
  let i = start + 1;
  let isOperandUsed = false;
  for (; i < words.length; i++) {
    const word = unquote(words[i]);
    if (word.startsWith('-')) i += takesNextWord(word, spec) ? 1 : 0;
    else if (spec.assigns && ASSIGNMENT.test(words[i])) onAssign(words[i]);
    else if (!isOperandUsed && spec.operand?.test(word)) isOperandUsed = true;
    else break;
  }
  return i;
}

/**
 * For an unquoted env option word, the length of the -S option at its start (`-S`, `-iS`, `--split-string=`, the abbreviation
 * `--split`), or -1 when it is none. As man env (FreeBSD and GNU coreutils): long options accept any unique abbreviation, and
 * the first short letter that takes a value decides (`-uS` is -u with the value `S`).
 */
function splitCut(word) {
  if (word.startsWith('--')) {
    const name = word.slice(2).split('=')[0];
    if (name === '' || !SPLIT_STRING.startsWith(name)) return -1;
    return word.includes('=') ? word.indexOf('=') + 1 : word.length;
  }
  for (let i = 1; i < word.length; i++) {
    if (ENV.short.includes(word[i])) return word[i] === SPLIT_LETTER ? i + 1 : -1;
  }
  return -1;
}

/**
 * Where the text of the -S of the env at `start` begins: `at` is the index of the word that holds it and `cut` the characters
 * of that word before it (0 when the text is the next word); null when the word is no env or has no -S.
 */
function splitStringOf(words, start) {
  if (commandName(words[start]) !== 'env') return null;
  for (let i = start + 1; i < words.length; i++) {
    const word = unquote(words[i]);
    if (word.startsWith('-')) {
      const cut = splitCut(word);
      if (cut !== -1) return cut === word.length ? { at: i + 1, cut: 0 } : { at: i, cut };
      i += takesNextWord(word, ENV) ? 1 : 0;
    } else if (!ASSIGNMENT.test(words[i])) return null;
  }
  return null;
}

/** The escapes of env's -S text that split or make whitespace, as one space each; pairs read left to right, so `\\_` stays. */
const envSeparators = (text) => text.replace(/\\(.)/gs, (pair, char) => (SEPARATOR_ESCAPES.includes(char) ? ' ' : pair));

/**
 * The unquoted -S text of the env at `start`, for find -exec (no context to resolve values in).
 * @param {string[]} words the raw words of the exec's own command
 * @param {number} start the index to read from
 * @returns {string | null} the text, or null when the word at `start` is no env with -S
 */
export function splitStringText(words, start) {
  const found = splitStringOf(words, start);
  if (found === null) return null;
  return envSeparators(words.slice(found.at).map(unquote).join(' ').slice(found.cut));
}

/**
 * Judges the text of `env -S '<text>'`: env runs the words it splits as its own arguments (options, `NAME=value` words and the
 * command), so each text is judged as `env <text>` one level deeper, like `sh -c` text.
 * @param {string[]} words the raw words from the env (the walk's unwrapped words)
 * @param {Array} prefix the call's `NAME=value` words, resolved
 * @param {object} ctx the walk's context
 * @param {{ judgeText: Function, shellContext: Function, textsOf: Function }} walkers delete-commands.mjs's walkers
 * @returns {string | null} the first refusal, else null
 */
export function judgeSplitString(words, prefix, ctx, walkers) {
  const { at, cut } = splitStringOf(words, 0);
  const inner = walkers.shellContext([], prefix, ctx);
  // the resolved values, not the unquoted text: `env -S "rm -rf '$HOME'"` hands env the home path inside single quotes
  for (const text of walkers.textsOf(words.slice(at), ctx)) {
    const reason = walkers.judgeText(`env ${envSeparators(text.slice(cut))}`, inner);
    if (reason !== null) return reason;
  }
  return null;
}

/**
 * Skips the wrappers (and their own words) that start at `start`.
 * @param {string[]} words the raw words of one command
 * @param {number} start the index to read from
 * @param {(word: string) => void} [onAssign] gets each raw `NAME=value` word of an `assigns` wrapper (sudo, env)
 * @returns {number} the index of the command the wrappers run; it equals or passes `words.length` when they run none. It is the
 *   index of an `env` that has -S when the walk reaches one: its text names the command (judgeSplitString).
 */
export function commandStart(words, start, onAssign = () => {}) {
  let i = start;
  for (let spec = WRAPPERS.get(commandName(words[i])); spec !== undefined; spec = WRAPPERS.get(commandName(words[i]))) {
    if (splitStringOf(words, i) !== null) break; // env -S runs the command its text names; delete-commands.mjs judges it
    i = wrapperEnd(words, i, spec, onAssign);
  }
  return i;
}
