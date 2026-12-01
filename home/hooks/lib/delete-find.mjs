// Reads the deletes of find for delete-tools.mjs (the delete-guard hook, ADR 0054) and judges them by the rules rm has
// (delete-ops.mjs, delete-places.mjs):
// - find with -delete, or -exec, -execdir, -ok or -okdir running rm, unlink, or `sh -c` or `env -S` text that may delete, also behind a
//   wrapper (delete-wrappers.mjs): free when a name or path test that keeps .git out picks each file the delete reaches, else each
//   root is judged as a recursive delete; each exec command too, a level deeper (`{}` a fresh path; -execdir, -okdir: any folder).
// Exports: judgeFind(args, ctx, judgeNested) -> refusal text | null; findParts(args) and actsUnpicked(find, isAction, ctx), which
//   delete-tools.mjs also uses for the find that feeds an xargs; commandName, childContext and REMOVERS, shared with delete-tools.mjs.
// Invariants: the words are model text: read, never run. This file imports neither delete-tools.mjs nor delete-commands.mjs: their
//   walkers and mayDelete come in as judgeNested, so there is no import cycle.
import { judgeDelete } from './delete-ops.mjs';
import { firstFound, globTokens, tokensMatch } from './delete-places.mjs';
import { FRESH, UNKNOWN, wordValues } from './delete-values.mjs';
import { commandStart, splitStringText } from './delete-wrappers.mjs';
import { basenameOf, unquote } from './shell-words.mjs';

const FIND_OPTION = /^-(?:[HLPEXdsx]+|[HLPEXdsx]*f|O\d*|D)$/; // GNU -H -L -P -O<n> -D <arg>; BSD -E -X -d -s -x -f <root>
const EXPRESSION_START = /^[-(!,]/;
const NAME_TESTS = new Set(['-name', '-iname']);
const REGEX_TESTS = new Set(['-regex', '-iregex']);
const TESTS = new Set([...NAME_TESTS, ...REGEX_TESTS, '-path', '-ipath', '-wholename', '-iwholename']);
const NEGATIONS = new Set(['!', '-not']);
const BRANCH_STARTS = new Set(['-o', '-or', ',']); // a -o branch runs on the files the one before did not take, `,` on all
const EXEC_ACTIONS = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const IN_MATCH_FOLDER = new Set(['-execdir', '-okdir']);
const MATCH = '{}'; // where find puts the path it picked
export const REMOVERS = new Set(['rm', 'unlink']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const GIT_FOLDER = '.git';
const GIT_PATHS = [GIT_FOLDER, `${GIT_FOLDER}/config`]; // .git and an entry every repository has, below a find root
const ONLY_STARS = /^\*+$/;
const ONLY_DOTS_AND_STARS = /^[.*]+$/; // a regex such as `.*`, which matches every path

export const commandName = (raw) => basenameOf(unquote(raw ?? ''));
/** A copy of the walk's context for a command run apart from the shell: its cd or assignments do not reach the shell. */
export const childContext = (ctx) => ({ ...ctx, vars: new Map(ctx.vars), exported: new Set(ctx.exported), groups: [] });
/** find's fnmatch: `*` and `?` also match a leading `.` and a `/`; an escaped character counts as live (matches more). */
const fnmatches = (pattern, path) => tokensMatch(globTokens(pattern.replace(/\\(.)/gs, '$1')), path);

/** find's roots (the words after its options up to the expression; `.` when none, as GNU find), expression, and -L or -follow. */
export function findParts(args) {
  const roots = [];
  let follows = false;
  let i = 0;
  for (; i < args.length && FIND_OPTION.test(unquote(args[i])); i++) {
    const option = unquote(args[i]);
    follows ||= option.includes('L');
    if (option === '-D') i++;
    else if (option.endsWith('f') && i + 1 < args.length) roots.push(args[++i]);
  }
  for (; i < args.length && !EXPRESSION_START.test(unquote(args[i])); i++) roots.push(args[i]);
  const expression = args.slice(i);
  follows ||= expression.some((word) => unquote(word) === '-follow');
  return { roots: roots.length === 0 ? ['.'] : roots, expression, follows };
}

/** The text of `sh [options] -c <text>` from the word after the shell; '' without -c (as judgeShell in delete-commands.mjs). */
function shellText(words, from) {
  let hasText = false;
  let i = from;
  for (; i < words.length && /^[-+]./.test(unquote(words[i])); i++) {
    const flag = unquote(words[i]);
    if (/^[-+][oO]$/.test(flag)) i++;
    else hasText ||= /^-[^-]*c/.test(flag);
  }
  return hasText ? (words[i] ?? '') : '';
}

/** Whether the expression word at `at` deletes: -delete, or an exec action of rm, unlink, `sh -c` or `env -S` text that may delete. */
function deletesAt(words, at, mayDelete) {
  const word = unquote(words[at]);
  if (word === '-delete') return true;
  if (!EXEC_ACTIONS.has(word)) return false;
  const start = commandStart(words, at + 1);
  const end = execEnd(words, at);
  const command = commandName(words[start]);
  return REMOVERS.has(command) || (SHELLS.has(command) && mayDelete(shellText(words, start + 1)))
    || (command === 'env' && mayDelete(splitStringText(words.slice(0, end), start) ?? ''));
}

/** The index of the `;`, or of a `+` right after a `{}`, that ends the exec action at `at` (the words between are its command's). */
function execEnd(words, at) {
  let end = at + 1; // a scan from `at`, not from 0: a find with very many exec actions stays linear
  const isEnd = () => unquote(words[end]) === ';' || (unquote(words[end]) === '+' && unquote(words[end - 1]) === MATCH);
  while (end < words.length && !isEnd()) end++;
  return end;
}

/** The one known text a raw word resolves to; null for a missing word, more than one value, an unset name or an unknown part. */
function knownText(raw, ctx) {
  const values = raw === undefined ? [] : wordValues(raw, ctx);
  if (values.length !== 1) return null;
  const { text, lost } = values[0];
  return lost !== null || text.includes(UNKNOWN) || text.includes(FRESH) ? null : text;
}

/**
 * Whether a name or path test keeps .git out: its pattern is one known value that does not match `.git`; a path test's does not
 * hold `.git`, is not only `*` and matches neither `<root>/.git` nor `<root>/.git/config`; a regex is not only `.` and `*`.
 */
function picksNarrowly(test, raw, roots, ctx) {
  const text = knownText(raw, ctx);
  if (text === null) return false;
  const fold = (path) => (test.startsWith('-i') ? path.toLowerCase() : path);
  const pattern = fold(text);
  if (NAME_TESTS.has(test)) return !fnmatches(pattern, GIT_FOLDER);
  if (ONLY_STARS.test(pattern) || pattern.includes(GIT_FOLDER)) return false;
  if (REGEX_TESTS.has(test)) return !ONLY_DOTS_AND_STARS.test(pattern);
  const rootTexts = roots.flatMap((root) => wordValues(root, ctx)).map((value) => fold(value.text));
  return !rootTexts.some((root) => GIT_PATHS.some((path) => fnmatches(pattern, `${root}/${path}`)));
}

/**
 * Follows `(`, `)`, `-o` and `,` in find's expression; false for any other word. A group keeps what was picked before it,
 * whether it is negated, and whether each of its branches picked; a new branch starts from what was picked before its group.
 */
function followGroups(word, isNegated, state) {
  const group = state.groups.at(-1);
  if (word === '(') state.groups.push({ isNegated, before: state.picked, all: true });
  else if (word === ')' && group !== undefined) state.picked = state.groups.pop().before || (group.all && state.picked);
  else if (BRANCH_STARTS.has(word) && group !== undefined) [group.all, state.picked] = [group.all && state.picked, group.before];
  else if (BRANCH_STARTS.has(word)) state.picked = false;
  else return false;
  return true;
}

/** Whether the expression word at `at` follows `!` or `-not`, or sits in a negated group. */
const isNegatedAt = (words, at, groups) => NEGATIONS.has(unquote(words[at - 1] ?? '')) || groups.at(-1)?.isNegated === true;

/**
 * Whether an action of find's expression (isAction) can run on a file that no name or path test picked: each -o branch needs its
 * own test before the action; a test after `!` or `-not`, or in a negated group, picks nothing; with -L or -follow nothing does.
 */
export function actsUnpicked({ roots, expression, follows }, isAction, ctx) {
  const state = { groups: [], picked: false };
  for (let at = 0; at < expression.length; at++) {
    const word = unquote(expression[at]);
    const isNegated = isNegatedAt(expression, at, state.groups);
    if (followGroups(word, isNegated, state)) continue;
    if (TESTS.has(word)) {
      state.picked ||= !follows && !isNegated && picksNarrowly(word, expression[at + 1], roots, ctx);
      at++; // the test's pattern
    } else if (!state.picked && isAction(expression, at)) return true;
    else if (EXEC_ACTIONS.has(word)) at = execEnd(expression, at);
  }
  return false;
}

/**
 * Judges each exec action's command that may delete one level deeper (judgeText stops at MAX_DEPTH). find puts each path it picks
 * where `{}` stands, in any word and whatever the quotes; the roots say where those lie, so FRESH stands for a match (free unless
 * it climbs out with `..`). -execdir and -okdir run in a match's folder: cwd unknown. A refusal names `{}` for the match.
 */
function judgeExecs(expression, ctx, { judgeText, mayDelete }) {
  for (let at = 0; at < expression.length; at++) {
    const word = unquote(expression[at]);
    if (TESTS.has(word)) at++; // the test's pattern
    if (!EXEC_ACTIONS.has(word)) continue;
    const end = execEnd(expression, at);
    const text = expression.slice(at + 1, end).map((raw) => raw.replaceAll(MATCH, FRESH)).join(' ');
    const where = IN_MATCH_FOLDER.has(word) ? { cwd: null, cwdThrough: null } : {};
    const reason = mayDelete(text) ? judgeText(text, { ...childContext(ctx), ...where, depth: ctx.depth + 1 }) : null;
    if (reason !== null) return reason.replaceAll(FRESH, MATCH); // a refusal names `{}`, not the marker
    at = end;
  }
  return null;
}

/** find: a delete that no name or path test narrows judges each root as a recursive delete; each exec command is judged too. */
export function judgeFind(args, ctx, judgeNested) {
  const find = findParts(args);
  const op = find.expression.some((word) => unquote(word) === '-delete') ? 'find -delete' : 'find -exec rm';
  const roots = actsUnpicked(find, (words, at) => deletesAt(words, at, judgeNested.mayDelete), ctx) ? find.roots : [];
  return firstFound(roots, (root) => judgeDelete(op, ['-r', '--', root], ctx)) ?? judgeExecs(find.expression, ctx, judgeNested);
}
