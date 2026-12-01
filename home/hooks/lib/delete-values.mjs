// Resolves one raw shell word to the values it can have, for delete-commands.mjs (the delete-guard hook, ADR 0054).
// Exports: wordValues(raw, ctx) -> values, resolveWord, tildeValues, joinValues, prepare, matchingEnd, isUnderFresh(text); the
//   markers UNKNOWN and FRESH; the shared constants EMPTY, UNKNOWN_VALUE, MAX_VALUES and GLOB_CHAR.
// Values: literal words; assignments earlier in the command (`X=`, export/local/declare/readonly/typeset, `for x in`; read and
// mapfile names are unknown); `$(mktemp ..)` is FRESH (free, unless a path climbs out of it with `..`); `$(pwd)` the cwd;
// `$(git rev-parse --show-toplevel)` the nearest folder with .git; `${X:-word}`; `${X:?}` stops the shell when X is unset (free);
// `~` and `$HOME` from env unless the command sets HOME; other substitutions are an unknown tail. A value reached through `~` or a
// `$` reference names it in `through`.
// Invariants: the command is model text: lexed by shell-lexer.mjs, never evaluated or run. The only fs call is existsSync (the
//   .git lookup), not made for a remote command (ctx.remote). This file imports no other delete-*.mjs file.
import { existsSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { ANSI_C_WORD, decodeAnsiC } from './ansi-c.mjs';
import { expandRawBraces } from './braces.mjs';
import deleteTargets from './delete-targets.cjs';
import { GIT_TOPLEVEL, GIT_TOPLEVEL_WORD, MKTEMP_WORD } from './shell-words.mjs';

const { realHome } = deleteTargets;

export const MAX_VALUES = 64; // values one word may resolve to (braces, for-loop names), the cap braces.mjs uses; more is unknown
export const UNKNOWN = '\uE000'; // marks a part of a resolved text the guard cannot know (a private-use character)
export const FRESH = '\uE001'; // marks a fresh mktemp folder at the start of a resolved text: any path under it is free

/** Whether a resolved text is a mktemp folder (FRESH) or a path below it that does not climb out of it with `..`. */
export function isUnderFresh(text) {
  if (!text.startsWith(FRESH)) return false;
  return posix.normalize(`./${text.slice(FRESH.length)}`).split('/')[0] !== '..';
}

const MKTEMP_NAME = MKTEMP_WORD.slice(1);
const GIT_TOPLEVEL_NAME = GIT_TOPLEVEL_WORD.slice(1);
const HINT_NAMES = new Set(['HOME', 'TMPDIR', 'TMP', 'TEMP', 'USERPROFILE']);
// names bash sets by itself: missing from the hook's env, they are unknown, not LOST
const SHELL_SET_NAMES = new Set(['RANDOM', 'SRANDOM', 'SECONDS', 'LINENO', 'BASHPID', 'PPID', 'UID', 'EUID', 'EPOCHSECONDS',
  'EPOCHREALTIME', 'HOSTNAME', 'OLDPWD', 'REPLY', 'OPTARG', 'OPTIND']);
const NAME_AT = /[A-Za-z_]\w*|[\d@*#?$!-]/y;
const BRACED = /^([A-Za-z_]\w*|\d+)(?:(:?[-?])([\s\S]*))?$/;
export const GLOB_CHAR = /[*?[]/;
const ANSI_C_AT = new RegExp(ANSI_C_WORD, 'y');
const DOUBLE_QUOTE_ESCAPABLE = '\\"$`\n';
// what shell-words.mjs's prepare() does (not exported); a backtick pair becomes `$(..)` first, since the lexer splits a
// top-level backtick body off and leaves no trace of it in the outer word
const BACKTICK_PAIR = /(?<!\\)`([^`\n]*)`/g;
const PWD_SUBSTITUTION = /\$\(\s*pwd\s*\)/g;
// mktemp always makes a new unique path, wherever its template points, so every `$(mktemp ..)` is FRESH
const MKTEMP_SUBSTITUTION = /\$\(\s*mktemp\b[^)]*\)/g;

/**
 * A resolved word: its text (with UNKNOWN and FRESH marks), whether it globs, the unset name it used, whether it used env HOME,
 * and the first `~` or `$NAME` it came through (null when written out), for the written-out rule of ADR 0054 item 6.
 */
export const EMPTY = Object.freeze({ text: '', glob: false, lost: null, homeVar: false, through: null });
const literal = (text) => ({ ...EMPTY, text });
export const UNKNOWN_VALUE = literal(UNKNOWN);
const cameThrough = (values, through) => values.map((value) => ({ ...value, through }));

/**
 * Every `$(mktemp ..)` in the command as MKTEMP_WORD. Each match ends at a `)`, so the regex runs only up to the last one:
 * past it, a try at each unclosed `$(mktemp` rescanned to the end of the command (quadratic near the hook's 1 MiB input cap).
 */
function replaceMktemp(command) {
  const end = command.lastIndexOf(')') + 1;
  return command.slice(0, end).replace(MKTEMP_SUBSTITUTION, () => MKTEMP_WORD) + command.slice(end);
}

export const prepare = (command) =>
  replaceMktemp(
    command
      .replace(BACKTICK_PAIR, (_, body) => `$(${body})`)
      .replace(GIT_TOPLEVEL, () => GIT_TOPLEVEL_WORD)
      .replace(PWD_SUBSTITUTION, () => '$PWD'),
  );

/** Every result so far followed by every value; quoted text never globs. More than MAX_VALUES is one unknown value. */
export function joinValues(results, values, quoted) {
  const joined = results.flatMap((result) =>
    values.map((value) => ({
      text: result.text + value.text,
      glob: result.glob || value.glob || (!quoted && GLOB_CHAR.test(value.text)),
      lost: result.lost ?? value.lost,
      homeVar: result.homeVar || value.homeVar,
      through: result.through ?? value.through,
    })));
  return joined.length > MAX_VALUES ? [UNKNOWN_VALUE] : joined;
}

/** The index after the `close` matching the `open` at `from`, past escapes and single-quoted text; the end when there is none. */
export function matchingEnd(raw, from, open, close) {
  let depth = 0;
  for (let i = from; i < raw.length; i++) {
    if (raw[i] === '\\') i++;
    else if (raw[i] === "'") i = raw.includes("'", i + 1) ? raw.indexOf("'", i + 1) : raw.length;
    else if (raw[i] === open) depth++;
    else if (raw[i] === close && --depth === 0) return i + 1;
  }
  return raw.length;
}

function ansiCAt(raw, i) {
  ANSI_C_AT.lastIndex = i;
  const match = ANSI_C_AT.exec(raw)?.[0];
  const body = match === undefined ? raw.slice(i + 2) : match.slice(2, -1);
  return { part: { text: decodeAnsiC(body), quoted: true }, end: match === undefined ? raw.length : i + match.length };
}

/** The part a `$` at `i` starts: a reference (`$NAME`, `${..}`, `$1`), unknown text (`$(..)`), decoded `$'..'` or a plain `$`. */
function referenceAt(raw, i, double) {
  const next = raw[i + 1];
  if (!double && next === "'") return ansiCAt(raw, i);
  if (!double && next === '"') return { part: { text: '', quoted: false }, end: i + 1 }; // `$"..."` reads as "..."
  if (next === '(') return { part: { text: UNKNOWN, quoted: double }, end: matchingEnd(raw, i + 1, '(', ')') };
  if (next === '{') {
    const end = matchingEnd(raw, i + 1, '{', '}');
    return { part: { ref: raw.slice(i + 2, raw[end - 1] === '}' ? end - 1 : end), quoted: double }, end };
  }
  NAME_AT.lastIndex = i + 1;
  const name = NAME_AT.exec(raw)?.[0];
  if (name !== undefined) return { part: { ref: name, quoted: double }, end: i + 1 + name.length };
  // shell-lexer.mjs splits an unquoted `$(..)` body off and leaves its `$` at the end of the outer word
  return { part: { text: !double && next === undefined ? UNKNOWN : '$', quoted: double }, end: i + 1 };
}

function literalAt(raw, i, double) {
  const c = raw[i];
  if (c === '\\') {
    const next = raw[i + 1] ?? '';
    const text = next === '\n' ? '' : double && !DOUBLE_QUOTE_ESCAPABLE.includes(next) ? c + next : next;
    return { part: { text, quoted: true }, end: i + 2 };
  }
  if (c !== "'" || double) return { part: { text: c, quoted: double }, end: i + 1 };
  const close = raw.includes("'", i + 1) ? raw.indexOf("'", i + 1) : raw.length;
  return { part: { text: raw.slice(i + 1, close), quoted: true }, end: close + 1 };
}

/** A raw word as text parts and `$` references, each marked quoted or not (only unquoted text globs). */
function wordParts(raw) {
  const parts = [];
  let double = false;
  for (let i = 0; i < raw.length; ) {
    if (raw[i] === '"') {
      double = !double;
      i++;
      continue;
    }
    const { part, end } = raw[i] === '$' ? referenceAt(raw, i, double) : literalAt(raw, i, double);
    const last = parts.at(-1);
    if (part.text !== undefined && last?.text !== undefined && last.quoted === part.quoted) last.text += part.text;
    else parts.push(part);
    i = end;
  }
  return parts;
}

const placeValue = (place) => (place === null ? UNKNOWN_VALUE : literal(place));

/** The nearest folder from cwd up that holds `.git`, as git finds the top level; null when there is none or cwd is not a path. */
function gitTopLevel(cwd) {
  if (cwd === null || cwd === FRESH) return null;
  for (let folder = cwd; ; folder = dirname(folder)) {
    if (existsSync(join(folder, '.git'))) return folder;
    if (dirname(folder) === folder) return null;
  }
}

/**
 * A name's values: the special words, the command's own names, positional words, then the environment; null when unset. In a
 * remote command (ctx.remote) a name it does not set may be set on that host, so it is unknown, never null; no folder is read.
 */
function lookup(name, ctx) {
  if (name === MKTEMP_NAME) return [literal(FRESH)];
  if (name === GIT_TOPLEVEL_NAME) return [placeValue(ctx.remote === true ? null : gitTopLevel(ctx.cwd))];
  if (name === 'PWD') return [placeValue(ctx.cwd)];
  if (ctx.vars.has(name)) return ctx.vars.get(name);
  if (/^\d+$/.test(name)) return ctx.positional?.[Number(name)] ?? [UNKNOWN_VALUE];
  if (SHELL_SET_NAMES.has(name)) return [UNKNOWN_VALUE];
  const value = ctx.env[name];
  if (typeof value === 'string') return [{ ...literal(value), homeVar: HINT_NAMES.has(name) }];
  return ctx.remote === true ? [UNKNOWN_VALUE] : null;
}

/** `$NAME` or a `${..}` body: `${X:-w}`/`${X-w}` give w when X is unset; `${X:?}`/`${X?}` stop the shell first (free). */
function referenceValues(ref, ctx) {
  const match = BRACED.exec(ref);
  if (match === null) return [UNKNOWN_VALUE];
  const [, name, operator, word] = match;
  const values = lookup(name, ctx);
  const through = `$${name}`; // the outermost name: `$F` for an F that holds `~/x`
  if (operator === undefined) return values === null ? [{ ...EMPTY, text: `$${name}`, lost: name }] : cameThrough(values, through);
  const isUnset = values === null || (operator.startsWith(':') && values.every((value) => value.text === ''));
  if (!isUnset) return cameThrough(values, through);
  return operator.endsWith('?') ? [literal(FRESH)] : cameThrough(resolveWord(word, ctx), through);
}

/** `~` is HOME (the command's, else env, else the account's); `~user` is unknown. */
export function tildeValues(user, ctx) {
  if (user !== '') return [UNKNOWN_VALUE];
  if (ctx.vars.has('HOME')) return cameThrough(ctx.vars.get('HOME'), '~');
  const home = typeof ctx.env.HOME === 'string' ? ctx.env.HOME : realHome();
  return [home === null ? UNKNOWN_VALUE : { ...literal(home), homeVar: true, through: '~' }];
}

/** The values one brace-free raw word resolves to (more than one through a `for` name). */
export function resolveWord(raw, ctx) {
  const slash = raw.indexOf('/');
  const tildeEnd = !raw.startsWith('~') ? 0 : slash === -1 ? raw.length : slash;
  let results = tildeEnd === 0 ? [EMPTY] : tildeValues(raw.slice(1, tildeEnd), ctx);
  for (const part of wordParts(raw.slice(tildeEnd))) {
    results = joinValues(results, part.ref === undefined ? [literal(part.text)] : referenceValues(part.ref, ctx), part.quoted);
  }
  return results;
}

/** The values of one raw word after brace expansion; a word whose braces cannot be listed is unknown. */
export function wordValues(raw, ctx) {
  const words = expandRawBraces(raw);
  const values = words === null ? [UNKNOWN_VALUE] : words.flatMap((word) => resolveWord(word, ctx));
  return values.length > MAX_VALUES ? [UNKNOWN_VALUE] : values;
}
