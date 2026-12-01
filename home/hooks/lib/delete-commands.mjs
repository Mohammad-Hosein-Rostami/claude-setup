// Judges the deletes in one shell command for the delete-guard hook (ADR 0054): rm, unlink and mv, also behind sudo, env, nohup,
// timeout and the other wrappers and inside `sh -c` and eval, are resolved to their real targets and refused when a target is a
// protected place (delete-targets.cjs, plus the home rules for a session HOME that is not the real home), a name that neither this
// command nor the environment sets (an export from an earlier Bash call is gone), or a recursive target the guard cannot place.
// Exports: judgeCommand(command, { cwd, env, depth }) -> { reason } | null.
// Words are resolved by delete-values.mjs and each resolved target judged by delete-places.mjs; this file walks the commands.
// cwd follows cd, pushd and popd; a cd inside ( ) or { } leaves it unknown.
// Invariants: the command is model text: lexed by shell-lexer.mjs, never evaluated or run. No error is caught to hide it: it
//   reaches the hook, which fails closed on delete words; nesting deeper than MAX_DEPTH throws for the same reason.
import { isAbsolute, resolve } from 'node:path';
import { firstFound, sessionHomesOf, targetReason } from './delete-places.mjs';
import { EMPTY, FRESH, MAX_VALUES, UNKNOWN, UNKNOWN_VALUE, joinValues, prepare, resolveWord, tildeValues,
  wordValues } from './delete-values.mjs';
import { lexShell } from './shell-lexer.mjs';
import { DECLARERS, MKTEMP_WORD, basenameOf, unquote, withoutRedirects } from './shell-words.mjs';

const MAX_DEPTH = 3; // sh -c, eval and $(..) bodies judged inside each other; deeper throws, so the hook fails closed
const UNKNOWN_TEXT = '$RANDOM'; // an unknown part, written back into the text a nested shell reads
const DELETERS = new Set(['rm', 'unlink', 'mv']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const CWD_MOVERS = new Set(['cd', 'pushd', 'popd']);
const READERS = new Set(['read', 'mapfile', 'readarray']);
const LEADING_WORDS = new Set(['{', '}', '!', 'if', 'then', 'do', 'else', 'elif', 'while', 'until']);
// commands that run the words after their own: `valued` flags take the next word, `operands` plain words come first
const WRAPPERS = new Map([
  ['sudo', { valued: /^-[^-]*[ugCDhprtUT]$/ }],
  ['env', { valued: /^-[^-]*[uCS]$/, assigns: true }],
  ['command', {}], ['builtin', {}], ['exec', { valued: /^-[^-]*a$/ }], ['nohup', {}], ['time', {}],
  ['nice', { valued: /^-[^-]*n$/ }],
  ['timeout', { valued: /^-[^-]*[sk]$/, operands: 1 }],
]);
const NAME = /^[A-Za-z_]\w*$/;
const ASSIGNMENT = /^([A-Za-z_]\w*)(\+?)=/;
const commandName = (raw) => basenameOf(unquote(raw ?? ''));

/** rm and unlink: targets are the words that are not flags, and every word after `--`; recursive with -r, -R or --recursive. */
function removeTargets(args) {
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

function judgeDelete(op, args, ctx) {
  const { targets, recursive } = op === 'mv' ? moveSources(args) : removeTargets(args);
  const judgeWord = (word) => firstFound(wordValues(word, ctx), (value) => targetReason({ op, word, value, recursive }, ctx));
  return firstFound(targets, judgeWord);
}

/** `NAME=value` -> [name, values]; an assignment never globs, and `+=` is unknown. */
function assignmentOf(raw, ctx) {
  const [whole, name, append] = ASSIGNMENT.exec(raw);
  const values = append === '+' ? [UNKNOWN_VALUE] : resolveWord(raw.slice(whole.length), ctx);
  return [name, values.map((value) => ({ ...value, glob: false }))];
}

/** The words after any wrappers (sudo, env, nohup, timeout ...); `env NAME=value` words join `prefix`. */
function unwrap(words, prefix, ctx) {
  let rest = words;
  for (let spec = WRAPPERS.get(commandName(rest[0])); spec !== undefined; spec = WRAPPERS.get(commandName(rest[0]))) {
    let i = 1;
    let operands = spec.operands ?? 0;
    for (; i < rest.length; i++) {
      const word = unquote(rest[i]);
      if (word.startsWith('-') && word !== '-') i += spec.valued?.test(word) ? 1 : 0;
      else if (spec.assigns && ASSIGNMENT.test(rest[i])) prefix.push(assignmentOf(rest[i], ctx));
      else if (operands-- <= 0) break;
    }
    rest = rest.slice(i);
  }
  return rest;
}

/** The texts a nested shell reads from these words, joined by spaces; unknown parts become UNKNOWN_TEXT, FRESH the mktemp word. */
function textsOf(words, ctx) {
  let results = [EMPTY];
  for (const [index, word] of words.entries()) {
    const values = wordValues(word, ctx);
    results = joinValues(results, index === 0 ? values : values.map((value) => ({ ...value, text: ` ${value.text}` })), true);
  }
  return results.map(({ text }) => text.replaceAll(UNKNOWN, UNKNOWN_TEXT).replaceAll(FRESH, MKTEMP_WORD));
}

/** A `sh -c` shell sees exported and environment names and the call's own `NAME=value` words; `$0`, `$1`.. are its words. */
function shellContext(args, prefix, ctx) {
  const vars = new Map([...ctx.vars].filter(([name]) => ctx.exported.has(name) || typeof ctx.env[name] === 'string'));
  for (const [name, values] of prefix) vars.set(name, values);
  const positional = args.map((word) => wordValues(word, ctx));
  return { ...ctx, depth: ctx.depth + 1, vars, exported: new Set(vars.keys()), positional, groups: [] };
}

/** `sh|bash|zsh|dash [options] -c '<text>' [$0 $1 ..]`: the text judged one level deeper (a script by name is not read here). */
function judgeShell(args, prefix, ctx) {
  let hasText = false;
  let i = 0;
  for (; i < args.length && /^[-+]./.test(unquote(args[i])); i++) {
    const flag = unquote(args[i]);
    if (/^[-+][oO]$/.test(flag)) i++;
    else if (/^-[^-]*c/.test(flag)) hasText = true;
  }
  if (!hasText || i >= args.length) return null;
  const inner = shellContext(args.slice(i + 1), prefix, ctx);
  return firstFound(textsOf([args[i]], ctx), (text) => judgeText(text, inner));
}

/** The folder a cd, pushd or popd word leads to: FRESH under a mktemp folder, null when the guard cannot place it. */
function placeOf(text, cwd) {
  if (text.startsWith(FRESH)) return FRESH;
  if (text === '') return cwd;
  if (text.includes(UNKNOWN) || text.includes(FRESH)) return null;
  if (isAbsolute(text)) return resolve(text);
  return cwd === null || cwd === FRESH ? cwd : resolve(cwd, text);
}

function moveCwd(name, args, ctx) {
  const word = args.find((arg) => !/^-[LPe@]+$/.test(unquote(arg)));
  const isUnknown = name === 'popd' || (word === undefined ? name === 'pushd' : /^[-+]/.test(unquote(word)));
  const values = isUnknown ? [UNKNOWN_VALUE] : word === undefined ? tildeValues('', ctx) : wordValues(word, ctx);
  const [value] = values;
  ctx.cwd = values.length === 1 && value.lost === null && !value.glob ? placeOf(value.text, ctx.cwd) : null;
  if (ctx.groups.length > 0) ctx.groups[ctx.groups.length - 1] = true;
}

function declare(name, args, ctx) {
  const isExport = name === 'export' || args.some((word) => /^-\w*x/.test(word));
  for (const word of args.filter((arg) => !arg.startsWith('-'))) {
    const [varName, values] = ASSIGNMENT.test(word) ? assignmentOf(word, ctx) : [unquote(word), null];
    if (values !== null) ctx.vars.set(varName, values);
    if (isExport) ctx.exported.add(varName);
  }
}

function loopOver([name = '', keyword = '', ...words], ctx) {
  if (!NAME.test(unquote(name))) return;
  const values = unquote(keyword) === 'in' ? words.flatMap((word) => wordValues(word, ctx)) : [UNKNOWN_VALUE];
  ctx.vars.set(unquote(name), values.length > MAX_VALUES ? [UNKNOWN_VALUE] : values);
}

/** read, mapfile and readarray set their names from input the guard cannot see: unknown. */
function readInto(args, ctx) {
  for (const name of args.map(unquote).filter((word) => NAME.test(word))) ctx.vars.set(name, [UNKNOWN_VALUE]);
}

function judgeCall(words, prefix, ctx) {
  const [command, ...args] = unwrap(words, prefix, ctx);
  const name = commandName(command);
  if (DELETERS.has(name)) return judgeDelete(name, args, ctx);
  if (SHELLS.has(name)) return judgeShell(args, prefix, ctx);
  if (name === 'eval') return firstFound(textsOf(args, ctx), (text) => judgeText(text, { ...ctx, depth: ctx.depth + 1 }));
  if (CWD_MOVERS.has(name)) moveCwd(name, args, ctx);
  else if (DECLARERS.has(name)) declare(name, args, ctx);
  else if (name === 'for') loopOver(args, ctx);
  else if (READERS.has(name)) readInto(args, ctx);
  return null;
}

/** Opens a group for `(` or `{`; closing one after a cd inside it leaves cwd unknown (the plan's rule). */
function moveGroup(mark, ctx) {
  if (mark === '(' || mark === '{') ctx.groups.push(false);
  else if (ctx.groups.pop() === true) ctx.cwd = null;
}

/** Follows the ( ) and { } around a segment and drops its leading reserved words (`if`, `do`, `{` ...). */
function enterGroups(seg, ctx) {
  for (const mark of seg.joinedBy ?? '') {
    if (mark === '(' || mark === ')') moveGroup(mark, ctx);
  }
  let start = 0;
  for (; start < seg.length && LEADING_WORDS.has(seg[start]); start++) {
    if (seg[start] === '{' || seg[start] === '}') moveGroup(seg[start], ctx);
  }
  return seg.slice(start);
}

function judgeSegment(seg, ctx) {
  const words = withoutRedirects(enterGroups(seg, ctx));
  if (seg.arrayList === true) {
    const name = ASSIGNMENT.exec(seg.gluedTo ?? '')?.[1]; // `X=(a b)`: an array, its elements unknown here
    if (name !== undefined) ctx.vars.set(name, [UNKNOWN_VALUE]);
    return null;
  }
  const first = words.findIndex((word) => !ASSIGNMENT.test(word));
  const assignments = words.slice(0, first === -1 ? words.length : first).map((word) => assignmentOf(word, ctx));
  if (first !== -1) return judgeCall(words.slice(first), assignments, ctx);
  for (const [name, values] of assignments) ctx.vars.set(name, values);
  return null;
}

/** Judges each command of a text in order; `$(..)` bodies inside double quotes run in a copy of the context. */
function judgeText(command, ctx) {
  if (ctx.depth > MAX_DEPTH) throw new Error(`shell nesting deeper than ${MAX_DEPTH}`);
  const { rawSegs, nested } = lexShell(prepare(command));
  const subshell = () => ({ ...ctx, depth: ctx.depth + 1, vars: new Map(ctx.vars), groups: [] });
  return firstFound(nested, (body) => judgeText(body, subshell())) ?? firstFound(rawSegs, (seg) => judgeSegment(seg, ctx));
}

/**
 * Judges the deletes of one shell command.
 * @param {string} command the Bash command text (model text: lexed, never run)
 * @param {{ cwd: unknown, env: Record<string, string | undefined>, depth?: number }} options cwd from the hook input (unknown
 *   unless an absolute path), env the hook's environment (process.env), depth the nesting already judged
 * @returns {{ reason: string } | null} a `delete guard:` reason when a delete must be refused, else null
 * @throws {Error} when the text nests deeper than MAX_DEPTH, or a file-system read fails in an unexpected way
 */
export function judgeCommand(command, { cwd, env, depth = 0 }) {
  const ctx = {
    cwd: typeof cwd === 'string' && isAbsolute(cwd) ? cwd : null,
    env,
    depth,
    vars: new Map(),
    exported: new Set(),
    positional: null,
    groups: [],
    sessionHomes: sessionHomesOf(env),
  };
  const reason = judgeText(command, ctx);
  return reason === null ? null : { reason };
}
