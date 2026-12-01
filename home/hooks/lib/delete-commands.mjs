// Judges the deletes in one shell command for the delete-guard hook (ADR 0054): rm, unlink and mv, also behind sudo, env, nohup,
// timeout and the other wrappers and inside `sh -c` and eval, are resolved to their real targets and refused when a target is a
// protected place (delete-targets.cjs, plus the home rules for a session HOME that is not the real home), a name that neither this
// command nor the environment sets (an export from an earlier Bash call is gone), or a recursive target the guard cannot place.
// Exports: judgeCommand(command, { cwd, env, depth }) -> { reason } | null.
// Values: literal words; assignments earlier in the command (`X=`, export/local/declare/readonly/typeset, `for x in`; read and
// mapfile names are unknown); `$(mktemp ..)` is FRESH (free); `$(pwd)` the cwd; `$(git rev-parse --show-toplevel)` the nearest
// folder with .git; `${X:-word}`; `${X:?}` stops the shell when X is unset (free); `~` and `$HOME` from env unless the command
// sets HOME; other substitutions are an unknown tail. cwd follows cd, pushd and popd; a cd inside ( ) or { } leaves it unknown.
// Invariants: the command is model text: lexed by shell-lexer.mjs, never evaluated or run. The only fs calls are lstat, realpath,
//   existsSync and folder listings (MAX_NAMES names per word), so judging is bounded. No error is caught to hide it: it reaches
//   the hook, which fails closed on delete words; nesting deeper than MAX_DEPTH throws for the same reason.
import { existsSync, lstatSync, opendirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { ANSI_C_WORD, decodeAnsiC } from './ansi-c.mjs';
import { expandRawBraces } from './braces.mjs';
import deleteTargets from './delete-targets.cjs';
import { lexShell } from './shell-lexer.mjs';
import { DECLARERS, GIT_TOPLEVEL, GIT_TOPLEVEL_WORD, MKTEMP_WORD, basenameOf, unquote, withoutRedirects } from './shell-words.mjs';

const { homePlaceReason, protectedReason, realHome } = deleteTargets;

const MAX_DEPTH = 3; // sh -c, eval and $(..) bodies judged inside each other; deeper throws, so the hook fails closed
const MAX_NAMES = 5000; // folder names listed for one word; past it a glob counts as match-all on its known prefix
const MAX_VALUES = 64; // values one word may resolve to (braces, for-loop names), the cap braces.mjs uses; more is unknown
const MAX_REASON = 600;
const MAX_WORD = 120;
const UNKNOWN = '\uE000'; // marks a part of a resolved text the guard cannot know (a private-use character)
const FRESH = '\uE001'; // marks a fresh mktemp folder at the start of a resolved text: any path under it is free
const UNKNOWN_TEXT = '$RANDOM'; // an unknown part, written back into the text a nested shell reads
const MKTEMP_NAME = MKTEMP_WORD.slice(1);
const GIT_TOPLEVEL_NAME = GIT_TOPLEVEL_WORD.slice(1);
const DELETERS = new Set(['rm', 'unlink', 'mv']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const CWD_MOVERS = new Set(['cd', 'pushd', 'popd']);
const READERS = new Set(['read', 'mapfile', 'readarray']);
const LEADING_WORDS = new Set(['{', '}', '!', 'if', 'then', 'do', 'else', 'elif', 'while', 'until']);
const HINT_NAMES = new Set(['HOME', 'TMPDIR', 'TMP', 'TEMP', 'USERPROFILE']);
// names bash sets by itself: missing from the hook's env, they are unknown, not LOST
const SHELL_SET_NAMES = new Set(['RANDOM', 'SRANDOM', 'SECONDS', 'LINENO', 'BASHPID', 'PPID', 'UID', 'EUID', 'EPOCHSECONDS',
  'EPOCHREALTIME', 'HOSTNAME', 'OLDPWD', 'REPLY', 'OPTARG', 'OPTIND']);
// commands that run the words after their own: `valued` flags take the next word, `operands` plain words come first
const WRAPPERS = new Map([
  ['sudo', { valued: /^-[^-]*[ugCDhprtUT]$/ }],
  ['env', { valued: /^-[^-]*[uCS]$/, assigns: true }],
  ['command', {}], ['builtin', {}], ['exec', { valued: /^-[^-]*a$/ }], ['nohup', {}], ['time', {}],
  ['nice', { valued: /^-[^-]*n$/ }],
  ['timeout', { valued: /^-[^-]*[sk]$/, operands: 1 }],
]);
const ABSENT = new Set(['ENOENT', 'ENOTDIR']);
const DENIED = new Set(['EACCES', 'EPERM']);
const MISSING = 'missing';
const UNREADABLE = 'unreadable';
const OVER_CAP = 'over cap';
const ANY_RUN = Symbol('any run of characters');
const NAME = /^[A-Za-z_]\w*$/;
const NAME_AT = /[A-Za-z_]\w*|[\d@*#?$!-]/y;
const ASSIGNMENT = /^([A-Za-z_]\w*)(\+?)=/;
const BRACED = /^([A-Za-z_]\w*|\d+)(?:(:?[-?])([\s\S]*))?$/;
const GLOB_CHAR = /[*?[]/;
const MATCH_ALL = /^[.?]?[*\uE000]+$/; // `*`, `?*`, `.*`, an unknown tail
const ANSI_C_AT = new RegExp(ANSI_C_WORD, 'y');
const DOUBLE_QUOTE_ESCAPABLE = '\\"$`\n';
// what shell-words.mjs's prepare() does (not exported); a backtick pair becomes `$(..)` first, since the lexer splits a
// top-level backtick body off and leaves no trace of it in the outer word
const BACKTICK_PAIR = /(?<!\\)`([^`\n]*)`/g;
const PWD_SUBSTITUTION = /\$\(\s*pwd\s*\)/g;
// mktemp always makes a new unique path, wherever its template points, so every `$(mktemp ..)` is FRESH
const MKTEMP_SUBSTITUTION = /\$\(\s*mktemp\b[^)]*\)/g;
const HINT = ' A HOME or TMPDIR exported in an earlier Bash call is gone: each call starts a new shell.'
  + ' Set it in this same command, or delete your scratch folder by its full path.';
const DETAILS = {
  path: ({ path, what }) => ` -> ${path}: ${what}.`,
  match: ({ path, what }) => `: it matches ${path}, ${what}.`,
  all: ({ path, what }) => `: it deletes everything in ${path}, ${what}.`,
  unknown: () => ': the guard cannot tell where it points, and this delete is recursive. Write the full path.',
  lost: ({ name }) => `: $${name} is not set in this command or the environment, so it expands to nothing. An export from an`
    + ' earlier Bash call is gone: each call starts a new shell. Set it in this same command, or write the full path.',
};

/** A resolved word: its text (with UNKNOWN and FRESH marks), whether it globs, the unset name it used, whether it used env HOME. */
const EMPTY = Object.freeze({ text: '', glob: false, lost: null, homeVar: false });
const literal = (text) => ({ ...EMPTY, text });
const UNKNOWN_VALUE = literal(UNKNOWN);
const commandName = (raw) => basenameOf(unquote(raw ?? ''));

const prepare = (command) =>
  command
    .replace(BACKTICK_PAIR, (_, body) => `$(${body})`)
    .replace(GIT_TOPLEVEL, () => GIT_TOPLEVEL_WORD)
    .replace(PWD_SUBSTITUTION, () => '$PWD')
    .replace(MKTEMP_SUBSTITUTION, () => MKTEMP_WORD);

/** The first non-null result of `judge` over `items`, in order; later items are not judged. */
function firstFound(items, judge) {
  for (const item of items) {
    const found = judge(item);
    if (found !== null) return found;
  }
  return null;
}

/** Every result so far followed by every value; quoted text never globs. More than MAX_VALUES is one unknown value. */
function joinValues(results, values, quoted) {
  const joined = results.flatMap((result) =>
    values.map((value) => ({
      text: result.text + value.text,
      glob: result.glob || value.glob || (!quoted && GLOB_CHAR.test(value.text)),
      lost: result.lost ?? value.lost,
      homeVar: result.homeVar || value.homeVar,
    })));
  return joined.length > MAX_VALUES ? [UNKNOWN_VALUE] : joined;
}

/** The index after the `close` matching the `open` at `from`, past escapes and single-quoted text; the end when there is none. */
function matchingEnd(raw, from, open, close) {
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

/** A name's values: the special words, the command's own names, positional words, then the environment; null when unset. */
function lookup(name, ctx) {
  if (name === MKTEMP_NAME) return [literal(FRESH)];
  if (name === GIT_TOPLEVEL_NAME) return [placeValue(gitTopLevel(ctx.cwd))];
  if (name === 'PWD') return [placeValue(ctx.cwd)];
  if (ctx.vars.has(name)) return ctx.vars.get(name);
  if (/^\d+$/.test(name)) return ctx.positional?.[Number(name)] ?? [UNKNOWN_VALUE];
  if (SHELL_SET_NAMES.has(name)) return [UNKNOWN_VALUE];
  const value = ctx.env[name];
  return typeof value === 'string' ? [{ ...literal(value), homeVar: HINT_NAMES.has(name) }] : null;
}

/** `$NAME` or a `${..}` body: `${X:-w}`/`${X-w}` give w when X is unset; `${X:?}`/`${X?}` stop the shell first (free). */
function referenceValues(ref, ctx) {
  const match = BRACED.exec(ref);
  if (match === null) return [UNKNOWN_VALUE];
  const [, name, operator, word] = match;
  const values = lookup(name, ctx);
  if (operator === undefined) return values ?? [{ ...EMPTY, text: `$${name}`, lost: name }];
  const isUnset = values === null || (operator.startsWith(':') && values.every((value) => value.text === ''));
  if (!isUnset) return values;
  return operator.endsWith('?') ? [literal(FRESH)] : resolveWord(word, ctx);
}

/** `~` is HOME (the command's, else env, else the account's); `~user` is unknown. */
function tildeValues(user, ctx) {
  if (user !== '') return [UNKNOWN_VALUE];
  if (ctx.vars.has('HOME')) return ctx.vars.get('HOME');
  const home = typeof ctx.env.HOME === 'string' ? ctx.env.HOME : realHome();
  return [home === null ? UNKNOWN_VALUE : { ...literal(home), homeVar: true }];
}

/** The values one brace-free raw word resolves to (more than one through a `for` name). */
function resolveWord(raw, ctx) {
  const slash = raw.indexOf('/');
  const tildeEnd = !raw.startsWith('~') ? 0 : slash === -1 ? raw.length : slash;
  let results = tildeEnd === 0 ? [EMPTY] : tildeValues(raw.slice(1, tildeEnd), ctx);
  for (const part of wordParts(raw.slice(tildeEnd))) {
    results = joinValues(results, part.ref === undefined ? [literal(part.text)] : referenceValues(part.ref, ctx), part.quoted);
  }
  return results;
}

/** The values of one raw word after brace expansion; a word whose braces cannot be listed is unknown. */
function wordValues(raw, ctx) {
  const words = expandRawBraces(raw);
  const values = words === null ? [UNKNOWN_VALUE] : words.flatMap((word) => resolveWord(word, ctx));
  return values.length > MAX_VALUES ? [UNKNOWN_VALUE] : values;
}

/** A test for folder names against one glob segment, as bash matches: `*` and `?` skip a leading `.` unless the pattern has one. */
function globMatcher(pattern) {
  const tokens = globTokens(pattern);
  const matchesDot = pattern.startsWith('.') || pattern.startsWith(UNKNOWN);
  return (name) => (matchesDot || !name.startsWith('.')) && tokensMatch(tokens, name);
}

function globTokens(pattern) {
  const tokens = [];
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    const close = c === '[' ? pattern.indexOf(']', i + 2) : -1;
    if (c === '*' || c === UNKNOWN) tokens.push(ANY_RUN);
    else if (c === '?') tokens.push(() => true);
    else if (close === -1) tokens.push((ch) => ch === c);
    else {
      const body = pattern.slice(i + 1, close);
      const negated = body[0] === '!' || body[0] === '^';
      const members = negated ? body.slice(1) : body;
      tokens.push((ch) => inClass(members, ch) !== negated);
      i = close;
    }
  }
  return tokens;
}

function inClass(members, ch) {
  for (let k = 0; k < members.length; k++) {
    const isRange = members[k + 1] === '-' && k + 2 < members.length;
    if (isRange ? members[k] <= ch && ch <= members[k + 2] : members[k] === ch) return true;
    if (isRange) k += 2;
  }
  return false;
}

/** Wildcard match that backtracks only to the last `*` (at most name x pattern steps; a RegExp could backtrack without end). */
function tokensMatch(tokens, name) {
  let [t, n, starT, starN] = [0, 0, -1, 0];
  while (n < name.length) {
    if (tokens[t] === ANY_RUN) [starT, starN, t] = [t, n, t + 1];
    else if (t < tokens.length && tokens[t](name[n])) [t, n] = [t + 1, n + 1];
    else if (starT === -1) return false;
    else [t, n, starN] = [starT + 1, starN + 1, starN + 1];
  }
  while (tokens[t] === ANY_RUN) t++;
  return t === tokens.length;
}

/** Runs a file-system read; a missing or unreadable path gives `fallback` (the lexical rules judge it), other errors are thrown. */
function readOr(fallback, read) {
  try {
    return read();
  } catch (error) {
    if (ABSENT.has(error.code) || DENIED.has(error.code)) return fallback;
    throw error;
  }
}

const isLink = (target) => readOr(false, () => lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() === true);
const realPathOf = (target) => readOr(null, () => realpathSync(target));

/** A path as written and as `<real path of its parent>/<name>` (`/tmp/x` is also `/private/tmp/x`). */
function spellingsOf(full) {
  const real = realPathOf(dirname(full));
  const spelled = real === null ? full : join(real, basename(full));
  return spelled === full ? [full] : [full, spelled];
}

/** The session HOME's spellings when it is an absolute path other than the real home; its home rules apply too (owner). */
function sessionHomesOf(env) {
  if (typeof env.HOME !== 'string' || !isAbsolute(env.HOME)) return [];
  const home = resolve(env.HOME);
  return home === realHome() ? [] : [...new Set([home, realPathOf(home) ?? home])];
}

/** The protected place a delete of `full` would hit, in either spelling, or null. A symlink gets the lexical rules only. */
function placeReason(full, { recursive, trailingSlash }, ctx) {
  const strict = trailingSlash || !isLink(full); // `link/` reaches the folder the link points to
  return firstFound(spellingsOf(full), (path) => {
    const fromHome = () => firstFound(ctx.sessionHomes, (home) => homePlaceReason(path, home, { strict }));
    const what = protectedReason(path, { strict, recursive }) ?? fromHome();
    return what === null ? null : { path, what };
  });
}

/** Up to budget.names names of a folder: MISSING when it is not there, UNREADABLE when it cannot be listed, OVER_CAP past it. */
function listNames(folder, budget) {
  let dir;
  try {
    dir = opendirSync(folder);
  } catch (error) {
    if (ABSENT.has(error.code)) return MISSING;
    if (DENIED.has(error.code)) return UNREADABLE;
    throw error;
  }
  try {
    const names = [];
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
      if (--budget.names < 0) return OVER_CAP;
      names.push(entry.name);
    }
    return names;
  } finally {
    dir.closeSync();
  }
}

const isPatternSegment = (segment, glob) => segment.includes(UNKNOWN) || (glob && GLOB_CHAR.test(segment));
const withKind = (kind, found) => (found === null ? null : { kind, ...found });

/**
 * Judges the path `base`/`segments`. The first segment with a glob or an unknown part is matched against its folder's names and
 * each match judged with the rest; a recursive match-all in the last segment, or a listing past the cap, refuses when the folder
 * itself is protected.
 * @returns {{ kind: 'path' | 'match' | 'all' | 'unknown', path?: string, what?: string } | null}
 */
function patternReason({ base, segments, kind }, target, budget, ctx) {
  const at = segments.findIndex((segment) => isPatternSegment(segment, target.value.glob));
  if (at === -1) return withKind(kind, placeReason(join(base, ...segments), target, ctx));
  const folder = join(base, ...segments.slice(0, at));
  const names = listNames(folder, budget);
  if (names === UNREADABLE) return target.recursive ? { kind: 'unknown' } : null;
  if (names === MISSING) return null;
  const isAll = names === OVER_CAP || (at === segments.length - 1 && MATCH_ALL.test(segments[at]));
  const all = target.recursive && isAll ? placeReason(folder, { recursive: true, trailingSlash: true }, ctx) : null;
  if (all !== null || names === OVER_CAP) return withKind('all', all);
  const rest = segments.slice(at + 1);
  const judgeMatch = (name) => patternReason({ base: join(folder, name), segments: rest, kind: 'match' }, target, budget, ctx);
  return firstFound(names.filter(globMatcher(segments[at])), judgeMatch);
}

function refusal(target, found) {
  const hint = target.value.homeVar && found.kind !== 'lost' ? HINT : '';
  const reason = `delete guard: refused ${target.op} of ${target.word.slice(0, MAX_WORD)}${DETAILS[found.kind](found)}${hint}`;
  return reason.slice(0, MAX_REASON);
}

/** The refusal for one resolved target of a delete, or null when it is free. */
function targetReason(target, ctx) {
  const { value } = target;
  if (value.lost !== null) return refusal(target, { kind: 'lost', name: value.lost });
  const text = value.text.startsWith(FRESH) ? FRESH : value.text.replaceAll(FRESH, UNKNOWN);
  const root = isAbsolute(text) ? parse(text).root : '';
  const base = root === '' ? ctx.cwd : root;
  if (text === '' || text === FRESH || base === FRESH) return null;
  if (base === null || text.startsWith(UNKNOWN)) return target.recursive ? refusal(target, { kind: 'unknown' }) : null;
  const segments = text.slice(root.length).split('/').filter(Boolean);
  const place = { ...target, trailingSlash: text.endsWith('/') };
  const found = patternReason({ base, segments, kind: 'path' }, place, { names: MAX_NAMES }, ctx);
  return found === null ? null : refusal(target, found);
}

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
