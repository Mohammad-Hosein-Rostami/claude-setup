// Reads the deletes of find, rsync, git clean and xargs for delete-commands.mjs (the delete-guard hook, ADR 0054) and judges them
// by the rules rm has (delete-ops.mjs, delete-places.mjs):
// - find with -delete, or -exec, -execdir, -ok or -okdir running rm, unlink, or `sh -c` or `env -S` text that may delete, also behind a
//   wrapper (delete-wrappers.mjs): free when a name or path test that keeps .git out picks each file the delete reaches, else each
//   root is judged as a recursive delete; each exec command too, a level deeper (`{}` a fresh path; -execdir, -okdir: any folder);
// - rsync --delete (and --del, --delete-*): the destination's contents as a recursive match-all; --remove-source-files: each
//   source's contents, not recursive; a remote path (`host:path`, `rsync://`) is not judged;
// - git clean with two or more -f: refused unless git works in a folder inside a temp root;
// - xargs [wrapper] rm: rm's own targets, then with -r the contents of the roots of a find that feeds it (free when find's tests narrow
//   what it prints), else an unknown recursive target; xargs with another command: that command, apart from the shell.
// Exports: judgeTool(name, args, ctx, judgeNested) -> refusal text | null | undefined.
// Invariants: the words are model text: read, never run. This file never imports delete-commands.mjs: its walkers and mayDelete
//   come in as judgeNested, so there is no import cycle.
import deleteTargets from './delete-targets.cjs';
import { judgeDelete, removeTargets } from './delete-ops.mjs';
import { firstFound, globTokens, targetReason, tokensMatch } from './delete-places.mjs';
import { FRESH, UNKNOWN, UNKNOWN_VALUE, wordValues } from './delete-values.mjs';
import { commandStart, splitStringText } from './delete-wrappers.mjs';
import { basenameOf, unquote, withoutRedirects } from './shell-words.mjs';

const { isInsideTemp } = deleteTargets;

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
const PRINT_ACTIONS = new Set(['-print', '-print0', '-printf', '-ls']);
const REMOVERS = new Set(['rm', 'unlink']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const GIT_FOLDER = '.git';
const GIT_PATHS = [GIT_FOLDER, `${GIT_FOLDER}/config`]; // .git and an entry every repository has, below a find root
const ONLY_STARS = /^\*+$/;
const ONLY_DOTS_AND_STARS = /^[.*]+$/; // a regex such as `.*`, which matches every path
const RSYNC_DELETE = /^--del(?:ete)?$|^--delete-/;
const RSYNC_VALUED = new RegExp('^-[^-]*[efBTM]$|^--(?:rsh|rsync-path|filter|exclude|include|exclude-from|include-from|files-from'
  + '|backup-dir|temp-dir|partial-dir|link-dest|compare-dest|copy-dest|log-file|password-file|chmod|chown|suffix)$');
const REMOTE = /^[^/]*:/; // `host:path`, `host::module`, `rsync://host/path`: a `:` before any `/`
const GIT_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const GIT_FOLDER_OPTIONS = new Set(['-C', '--work-tree']);
const WORK_TREE_GLUED = '--work-tree=';
const MAX_FOLDER = 120; // the folder a refusal names is cut as delete-places.mjs cuts a word
// a cluster whose last letter takes the next word (`-rn 1`); -i, -e and -l take only a glued value
const XARGS_VALUED = /^-[^-IJLnPsdEaRSiel]*[IJLnPsdEaRS]$|^--(?:max-args|max-procs|delimiter|arg-file|max-chars)$/;
const XARGS_OP = 'xargs rm';

const commandName = (raw) => basenameOf(unquote(raw ?? ''));
/** `<folder>/*` for a raw folder word, one trailing `/` dropped first (`"$D"/` -> `"$D"/*`: the glob stays unquoted). */
const contentsOf = (raw) => `${raw.endsWith('/') ? raw.slice(0, -1) : raw}/*`;
/** A copy of the walk's context for a command run apart from the shell: its cd or assignments do not reach the shell. */
const childContext = (ctx) => ({ ...ctx, vars: new Map(ctx.vars), exported: new Set(ctx.exported), groups: [] });
/** find's fnmatch: `*` and `?` also match a leading `.` and a `/`; an escaped character counts as live (matches more). */
const fnmatches = (pattern, path) => tokensMatch(globTokens(pattern.replace(/\\(.)/gs, '$1')), path);

/** find's roots (the words after its options up to the expression; `.` when none, as GNU find), expression, and -L or -follow. */
function findParts(args) {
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
function actsUnpicked({ roots, expression, follows }, isAction, ctx) {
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
 * it climbs out with `..`). -execdir and -okdir run in a match's folder: cwd unknown.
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
    if (reason !== null) return reason;
    at = end;
  }
  return null;
}

/** find: a delete that no name or path test narrows judges each root as a recursive delete; each exec command is judged too. */
function judgeFind(args, ctx, judgeNested) {
  const find = findParts(args);
  const op = find.expression.some((word) => unquote(word) === '-delete') ? 'find -delete' : 'find -exec rm';
  const roots = actsUnpicked(find, (words, at) => deletesAt(words, at, judgeNested.mayDelete), ctx) ? find.roots : [];
  return firstFound(roots, (root) => judgeDelete(op, ['-r', '--', root], ctx)) ?? judgeExecs(find.expression, ctx, judgeNested);
}

/** rsync's paths: the words that are not options, an option's separate value skipped; the last one is the destination. */
function rsyncPaths(args) {
  const paths = [];
  for (let i = 0; i < args.length; i++) {
    const word = unquote(args[i]);
    if (!word.startsWith('-')) paths.push(args[i]);
    else if (RSYNC_VALUED.test(word)) i++;
  }
  return paths;
}

/** rsync --delete: the destination's contents as a recursive match-all; --remove-source-files: each source's contents. */
function judgeRsync(args, ctx) {
  const words = args.map(unquote);
  const paths = rsyncPaths(args);
  const isLocal = (raw) => !REMOTE.test(unquote(raw));
  const destination = paths.at(-1);
  const deletes = destination !== undefined && isLocal(destination) && words.some((word) => RSYNC_DELETE.test(word));
  const deleted = deletes ? judgeDelete('rsync --delete', ['-r', '--', contentsOf(destination)], ctx) : null;
  if (deleted !== null || !words.includes('--remove-source-files')) return deleted;
  const judgeSource = (raw) => judgeDelete('rsync --remove-source-files', ['--', contentsOf(raw)], ctx);
  return firstFound(paths.slice(0, -1).filter(isLocal), judgeSource);
}

/** git's options before the subcommand: the raw folders -C and --work-tree name, in order, and the subcommand's index. */
function gitStart(args) {
  const folders = [];
  let i = 0;
  for (; i < args.length && unquote(args[i]).startsWith('-'); i++) {
    const option = unquote(args[i]);
    if (option.startsWith(WORK_TREE_GLUED)) folders.push(args[i].slice(args[i].indexOf('=') + 1));
    else if (GIT_VALUED.has(option) && i + 1 < args.length) {
      i++;
      if (GIT_FOLDER_OPTIONS.has(option)) folders.push(args[i]);
    }
  }
  return { folders, at: i };
}

/** The force of a git clean: each `f` in a short option cluster (`-dff` has two) and each --force. */
function forceCount(words) {
  let count = 0;
  for (const word of words.map(unquote)) {
    if (word === '--force') count++;
    else if (/^-[^-]/.test(word)) count += word.split('f').length - 1;
  }
  return count;
}

/** git clean with two or more -f: refused unless git works in a folder inside a temp root; other git commands are not its form. */
function judgeGit(args, ctx, { judgeCall }) {
  const { folders, at } = gitStart(args);
  if (unquote(args[at] ?? '') !== 'clean') return undefined;
  if (forceCount(args.slice(at + 1)) < 2) return null;
  const moved = childContext(ctx);
  for (const folder of folders) judgeCall(['cd', folder], [], moved); // git moves there as cd does
  if (moved.cwd === FRESH || (moved.cwd !== null && isInsideTemp(moved.cwd))) return null;
  const where = moved.cwd === null ? 'an unknown folder' : moved.cwd.slice(0, MAX_FOLDER);
  return `delete guard: refused git clean with double force in ${where}: it also deletes nested git repositories (such as lane`
    + ' worktrees and clones) there. Use one -f, or delete the folder you mean by its full path.';
}

/** The words xargs runs: those after its options, a valued option's separate value skipped; none means echo. */
function xargsCommand(args) {
  for (let i = 0; i < args.length; i++) {
    const word = unquote(args[i]);
    if (word === '--') return args.slice(i + 1);
    if (!word.startsWith('-')) return args.slice(i);
    if (XARGS_VALUED.test(word)) i++;
  }
  return [];
}

/**
 * xargs rm: its written targets as rm's; with -r the words xargs appends: the contents of the roots of a find that feeds it (free
 * when find's tests narrow what it prints), else an unknown recursive target. Another command is judged on a copy of the context.
 */
function judgeXargs(args, ctx, { judgeCall, unwrap }) {
  const words = xargsCommand(args);
  const [command, ...rmArgs] = unwrap(words, [], ctx);
  if (command === undefined) return null;
  if (!REMOVERS.has(commandName(command))) return judgeCall(words, [], childContext(ctx));
  const written = judgeDelete(XARGS_OP, rmArgs, ctx);
  if (written !== null || !removeTargets(rmArgs).recursive) return written;
  const feeder = withoutRedirects(ctx.pipedFrom ?? []);
  if (commandName(feeder[0]) !== 'find') {
    return targetReason({ op: XARGS_OP, word: words.join(' '), value: UNKNOWN_VALUE, recursive: true }, ctx);
  }
  const find = findParts(feeder.slice(1));
  const printed = { ...find, expression: ['(', ...find.expression, ')', '-print'] }; // find prints what its expression keeps
  if (!actsUnpicked(printed, (all, at) => PRINT_ACTIONS.has(unquote(all[at])), ctx)) return null;
  return firstFound(find.roots, (root) => judgeDelete(XARGS_OP, ['-r', '--', contentsOf(root)], ctx));
}

/**
 * Judges a find, rsync, git or xargs call.
 * @param {string} name the command's name (its base name, quotes removed)
 * @param {string[]} args the raw words after it, redirects dropped
 * @param {object} ctx the walk's context (judgeCommand in delete-commands.mjs); xargs reads ctx.pipedFrom
 * @param {{ judgeText: Function, judgeCall: Function, mayDelete: Function, unwrap: Function }} judgeNested delete-commands.mjs's
 *   walkers, its prefilter and its wrapper skipper, passed in to avoid an import cycle
 * @returns {string | null | undefined} a refusal text, null when the call is free, undefined when it is none of these forms
 *   (another command, or a git command other than clean: judgeCall then goes on)
 */
export function judgeTool(name, args, ctx, judgeNested) {
  if (name === 'find') return judgeFind(args, ctx, judgeNested);
  if (name === 'rsync') return judgeRsync(args, ctx);
  if (name === 'git') return judgeGit(args, ctx, judgeNested);
  if (name === 'xargs') return judgeXargs(args, ctx, judgeNested);
  return undefined;
}
