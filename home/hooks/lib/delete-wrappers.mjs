// Reads the command wrappers (sudo, env, nice, timeout, ionice, setsid, chrt, taskset, stdbuf and the like) for the delete-guard
// hook (ADR 0054): skips a wrapper and its own words to the command it runs, for delete-commands.mjs and delete-tools.mjs.
// Exports: ASSIGNMENT (the regex of a `NAME=value` word); commandStart(words, start, onAssign) -> the index of the command the
//   wrappers run.
// Invariants: the words are model text: read, never run. Imports only shell-words.mjs, so both users can import this file.
import { basenameOf, unquote } from './shell-words.mjs';

export const ASSIGNMENT = /^([A-Za-z_]\w*)(\+?)=/; // `NAME=value`, `NAME+=value`
const ANY_WORD = /./;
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
 * Skips the wrappers (and their own words) that start at `start`.
 * @param {string[]} words the raw words of one command
 * @param {number} start the index to read from
 * @param {(word: string) => void} [onAssign] gets each raw `NAME=value` word of an `assigns` wrapper (sudo, env)
 * @returns {number} the index of the command the wrappers run; it equals or passes `words.length` when they run none
 */
export function commandStart(words, start, onAssign = () => {}) {
  let i = start;
  for (let spec = WRAPPERS.get(commandName(words[i])); spec !== undefined; spec = WRAPPERS.get(commandName(words[i]))) {
    i = wrapperEnd(words, i, spec, onAssign);
  }
  return i;
}
