// Reads the deletes of find (delete-find.mjs), rsync, git clean and xargs for delete-commands.mjs (the delete-guard hook, ADR 0054) and
// judges them by the rules rm has (delete-ops.mjs, delete-places.mjs):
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
import { actsUnpicked, childContext, commandName, findParts, judgeFind, REMOVERS } from './delete-find.mjs';
import { firstFound, targetReason } from './delete-places.mjs';
import { FRESH, UNKNOWN_VALUE } from './delete-values.mjs';
import { unquote, withoutRedirects } from './shell-words.mjs';

const { isInsideTemp } = deleteTargets;

const PRINT_ACTIONS = new Set(['-print', '-print0', '-printf', '-ls']);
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

/** `<folder>/*` for a raw folder word, one trailing `/` dropped first (`"$D"/` -> `"$D"/*`: the glob stays unquoted). */
const contentsOf = (raw) => `${raw.endsWith('/') ? raw.slice(0, -1) : raw}/*`;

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
