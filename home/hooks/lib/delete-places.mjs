// Judges one resolved delete target for delete-commands.mjs (the delete-guard hook, ADR 0054): a target is refused when it is a
// protected place (delete-targets.cjs, plus the home rules for a session HOME that is not the real home, the root folder or a temp
// root), a name that neither this command nor the environment sets (an export from an earlier Bash call is gone), or a recursive
// target the guard cannot place (a `mv` source it cannot place is allowed).
// Without -r, and for mv, a top-level home file or a ~/.claude entry that is not a folder is refused only when its path came
// through `~`, a `$` reference or substitution, a glob or a cd that did (ADR 0054 item 6); a written-out path is allowed.
// Exports: targetReason(target, ctx) -> refusal text | null, sessionHomesOf(env), firstFound(items, judge), globTokens(pattern) and
//   tokensMatch(tokens, name) (a glob match with no leading-dot rule).
// Invariants: the only fs calls are lstat, realpath and folder listings (MAX_NAMES names per word), so judging is bounded; a remote
//   command (ctx.remote, an ssh command) makes none and gets the lexical rules, a glob counting as match-all on its folder. No error
//   is caught to hide it: it reaches the hook, which allows the call (ADR 0054 item 4). Imports delete-values.mjs, never the
//   reverse.
import { lstatSync, opendirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path';
import deleteTargets from './delete-targets.cjs';
import { FRESH, GLOB_CHAR, isUnderFresh, UNKNOWN } from './delete-values.mjs';

const { homePlaceReason, isRootOrTempRoot, protectedReason, realHome } = deleteTargets;

const MAX_NAMES = 5000; // folder names listed for one word; past it a glob counts as match-all on its known prefix
const MAX_REASON = 600;
const MAX_WORD = 120;
const ABSENT = new Set(['ENOENT', 'ENOTDIR']);
const DENIED = new Set(['EACCES', 'EPERM']);
const MISSING = 'missing';
const UNREADABLE = 'unreadable';
const OVER_CAP = 'over cap';
const ANY_RUN = Symbol('any run of characters');
const MATCH_ALL = /^[.?]?[*\uE000]+$/; // `*`, `?*`, `.*`, an unknown tail
const HINT = ' A HOME or TMPDIR exported in an earlier Bash call is gone: each call starts a new shell.'
  + ' Set it in this same command, or delete your scratch folder by its full path.';
// delete-targets.cjs's texts for the two places a written-out path may reach without -r or with mv (not exported there)
const HOME_ENTRY = 'a top-level entry of your home folder';
const CLAUDE_ENTRY = 'an entry of your Claude folder (~/.claude)';
const ENTRY_REASONS = new Set([HOME_ENTRY, CLAUDE_ENTRY]);
const OWNER_CLEANED = new Set([HOME_ENTRY, 'your home folder']); // delete-targets.cjs's texts, as HOME_ENTRY's comment says
const OWNER_CLEANS = ' The owner cleans home folders and caches by hand: ask the owner, who cleans them or names exactly what to'
  + ' remove.';
const SUBSTITUTION = '$(..)';
const GLOB = 'a glob';
const DETAILS = {
  path: ({ path, what }) => ` -> ${path}: ${what}.`,
  match: ({ path, what }) => `: it matches ${path}, ${what}.`,
  all: ({ path, what }) => `: it deletes everything in ${path}, ${what}.`,
  unknown: () => ': the guard cannot tell where it points, and this delete is recursive. Write the full path.',
  lost: ({ name }) => `: $${name} is not set in this command or the environment, so it expands to nothing. An export from an`
    + ' earlier Bash call is gone: each call starts a new shell. Set it in this same command, or write the full path.',
};
const THROUGH = ({ through, path }) => ` It came through ${through}; if you mean this file, write its full path, e.g. ${path}.`;

/** The first non-null result of `judge` over `items`, in order; later items are not judged. */
export function firstFound(items, judge) {
  for (const item of items) {
    const found = judge(item);
    if (found !== null) return found;
  }
  return null;
}

/** A test for folder names against one glob segment, as bash matches: `*` and `?` skip a leading `.` unless the pattern has one. */
function globMatcher(pattern) {
  const tokens = globTokens(pattern);
  const matchesDot = pattern.startsWith('.') || pattern.startsWith(UNKNOWN);
  return (name) => (matchesDot || !name.startsWith('.')) && tokensMatch(tokens, name);
}

// bash's bracket classes as Unicode-aware tests: bash matches letters of any script in a UTF-8 locale; matching more protects more
const CLASS_TESTS = new Map(Object.entries({
  alpha: /\p{L}/u, upper: /\p{Lu}/u, lower: /\p{Ll}/u, digit: /[0-9]/, alnum: /[\p{L}\p{Nd}]/u, xdigit: /[0-9A-Fa-f]/, space: /\s/,
  blank: /[ \t]/, punct: /[\p{P}\p{S}]/u, cntrl: /\p{Cc}/u, graph: /[^\s\p{Cc}]/u, print: /[^\p{Cc}]/u, word: /[\p{L}\p{Nd}_]/u,
}));
const ANY_CHAR = () => true;
const BRACKET_PART = /\[([:=.])(.+?)\1\]/y; // `[:name:]`, `[=c=]` or `[.c.]` inside a bracket expression
const BRACKET_MEMBER = /\[([:=.])(.+?)\1\]|(.)-(.)|(.)/gs; // a class, a range `a-z` or one character

/** One glob segment as match tokens for tokensMatch: `*` (and an unknown part) any run, `?` any character, `[..]` a class. */
export function globTokens(pattern) {
  const tokens = [];
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    const close = c === '[' ? bracketEnd(pattern, i) : -1;
    if (c === '*' || c === UNKNOWN) tokens.push(ANY_RUN);
    else if (c === '?') tokens.push(ANY_CHAR);
    else if (close === -1) tokens.push((ch) => ch === c);
    else {
      tokens.push(bracketToken(pattern.slice(i + 1, close)));
      i = close;
    }
  }
  return tokens;
}

/**
 * The index of the `]` that closes the bracket expression opened at `open`, or -1 (the `[` is then a literal character). As in
 * bash, after an optional `!` or `^` a leading `]` is a member, and a `[:..:]`, `[=..=]` or `[...]` inside holds its own `]`.
 */
function bracketEnd(pattern, open) {
  let i = open + 1;
  if (pattern[i] === '!' || pattern[i] === '^') i++;
  if (pattern[i] === ']') i++;
  while (i < pattern.length) {
    BRACKET_PART.lastIndex = i;
    const part = BRACKET_PART.exec(pattern);
    if (pattern[i] === ']' && part === null) return i;
    i += part === null ? 1 : part[0].length;
  }
  return -1;
}

function bracketToken(body) {
  const negated = body[0] === '!' || body[0] === '^';
  const tests = [...(negated ? body.slice(1) : body).matchAll(BRACKET_MEMBER)].map(memberTest);
  return (ch) => tests.some((test) => test(ch)) !== negated;
}

/** The test of one bracket member; an unknown class name matches any character (matching more protects more). */
function memberTest([, kind, text, from, to, single]) {
  if (kind === ':') return CLASS_TESTS.has(text) ? (ch) => CLASS_TESTS.get(text).test(ch) : ANY_CHAR;
  if (kind !== undefined) return (ch) => ch === text;
  return from === undefined ? (ch) => ch === single : (ch) => from <= ch && ch <= to;
}

/** Wildcard match that backtracks only to the last `*` (at most name x pattern steps; a RegExp could backtrack without end). */
export function tokensMatch(tokens, name) {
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
const isFolder = (target) => readOr(false, () => lstatSync(target, { throwIfNoEntry: false })?.isDirectory() === true);
const realPathOf = (target) => readOr(null, () => realpathSync(target));

/** A path as written and as `<real path of its parent>/<name>` (`/tmp/x` is also `/private/tmp/x`). */
function spellingsOf(full) {
  const real = realPathOf(dirname(full));
  const spelled = real === null ? full : join(real, basename(full));
  return spelled === full ? [full] : [full, spelled];
}

/**
 * The session HOME's spellings when it is an absolute path other than the real home; its home rules apply too (owner). A HOME that
 * is the root folder or a temp root names no home of its own.
 */
export function sessionHomesOf(env) {
  if (typeof env.HOME !== 'string' || !isAbsolute(env.HOME)) return [];
  const home = resolve(env.HOME);
  if (home === realHome()) return [];
  return [...new Set([home, realPathOf(home) ?? home])].filter((spelled) => !isRootOrTempRoot(spelled));
}

/** The HOME a remote command runs with, the local one standing in for the remote one (none when it is not an absolute path). */
const remoteHomesOf = (env) =>
  (typeof env.HOME === 'string' && isAbsolute(env.HOME) ? [resolve(env.HOME)] : []).filter((home) => !isRootOrTempRoot(home));

/**
 * The protected place a delete of `full` would hit, in either spelling, or null. A symlink gets the lexical rules only, and so does
 * a remote command's path, which is read only as written (the `~/.claude/<entry>` rule included, its probes of files not).
 */
function placeReason(full, { recursive, trailingSlash }, ctx) {
  const isRemote = ctx.remote === true;
  const strict = isRemote || trailingSlash || !isLink(full); // `link/` reaches the folder the link points to
  const homes = isRemote ? remoteHomesOf(ctx.env) : ctx.sessionHomes;
  return firstFound(isRemote ? [full] : spellingsOf(full), (path) => {
    const fromHome = () => firstFound(homes, (home) => homePlaceReason(path, home, { strict }));
    const what = protectedReason(path, { strict: strict && !isRemote, recursive }) ?? fromHome();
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
  const names = ctx.remote === true ? OVER_CAP : listNames(folder, budget);
  if (names === UNREADABLE) return target.recursive ? { kind: 'unknown' } : null;
  if (names === MISSING) return null;
  const isAll = names === OVER_CAP || (at === segments.length - 1 && MATCH_ALL.test(segments[at]));
  const all = target.recursive && isAll ? placeReason(folder, { recursive: true, trailingSlash: true }, ctx) : null;
  if (all !== null || names === OVER_CAP) return withKind('all', all);
  const rest = segments.slice(at + 1);
  const judgeMatch = (name) => patternReason({ base: join(folder, name), segments: rest, kind: 'match' }, target, budget, ctx);
  return firstFound(names.filter(globMatcher(segments[at])), judgeMatch);
}

function refusal(target, found, ctx) {
  const hint = target.value.homeVar && found.kind !== 'lost' && ctx.remote !== true ? HINT : '';
  const via = found.through === undefined ? '' : THROUGH(found);
  const word = target.word.slice(0, MAX_WORD);
  const isCleaning = target.recursive && target.op !== 'mv' && OWNER_CLEANED.has(found.what); // a mv moves, it does not clean
  const owner = isCleaning ? OWNER_CLEANS : '';
  const reason = `delete guard: refused ${target.op} of ${word}${DETAILS[found.kind](found)}${owner}${via}${hint}`;
  return reason.slice(0, MAX_REASON);
}

/** What a path came through when it is not written out in full (`~`, `$NAME`, `$(..)`, a glob, `cd ~`), else null. */
function indirectionOf(value, text, ctx) {
  if (value.through !== null) return value.through;
  if (text.includes(UNKNOWN)) return SUBSTITUTION;
  if (value.glob) return GLOB;
  return isAbsolute(text) ? null : ctx.cwdThrough;
}

/**
 * The refusal for one resolved target of a delete, or null when it is free. Without -r, and for mv, a top-level home entry or a
 * ~/.claude entry that is not a folder (a file, a link or a missing path) is refused only when its path is not written out in
 * full (ADR 0054 item 6); an existing folder there is always refused.
 */
export function targetReason(target, ctx) {
  const { value } = target;
  if (value.lost !== null) return refusal(target, { kind: 'lost', name: value.lost }, ctx);
  const text = isUnderFresh(value.text) ? FRESH : value.text.replaceAll(FRESH, UNKNOWN);
  const root = isAbsolute(text) ? parse(text).root : '';
  const base = root === '' ? ctx.cwd : root;
  if (text === '' || text === FRESH || base === FRESH) return null;
  const isUnplaced = base === null || text.startsWith(UNKNOWN);
  if (isUnplaced) return target.recursive && target.op !== 'mv' ? refusal(target, { kind: 'unknown' }, ctx) : null;
  const segments = text.slice(root.length).split('/').filter(Boolean);
  const place = { ...target, trailingSlash: text.endsWith('/') };
  const found = patternReason({ base, segments, kind: 'path' }, place, { names: MAX_NAMES }, ctx);
  if (found === null) return null;
  const isEntry = ENTRY_REASONS.has(found.what) && (!target.recursive || target.op === 'mv');
  const mayBeWrittenOut = isEntry && (ctx.remote === true || !isFolder(found.path)); // a remote folder cannot be told from a file
  if (!mayBeWrittenOut) return refusal(target, found, ctx);
  const through = indirectionOf(value, text, ctx);
  return through === null ? null : refusal(target, { ...found, through }, ctx);
}
