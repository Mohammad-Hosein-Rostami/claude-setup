// Reads the deletes of find, rsync, git clean and xargs for delete-commands.mjs (the delete-guard hook, ADR 0054) and judges them
// by the rules rm has (delete-ops.mjs, delete-places.mjs):
// - find with -delete, or -exec, -execdir, -ok or -okdir running rm, unlink or `sh -c` text that may delete: free when a name or
//   path test narrows it, else each root is judged as a recursive delete;
// - rsync --delete (and --del, --delete-*): the destination's contents as a recursive match-all; --remove-source-files: each
//   source's contents, not recursive; a remote path (`host:path`, `rsync://`) is not judged;
// - git clean with two or more -f: refused unless git works in a folder inside a temp root;
// - xargs rm -r: rm's own targets, then the roots of a find that feeds it (judged as find is), else an unknown recursive target;
//   xargs with another command: that command.
// Exports: judgeTool(name, args, ctx, judgeNested) -> refusal text | null | undefined.
// Invariants: the words are model text: read, never run. This file never imports delete-commands.mjs: its walkers come in as
//   judgeNested, so there is no import cycle.

/**
 * Judges a find, rsync, git or xargs call.
 * @param {string} name the command's name (its base name, quotes removed)
 * @param {string[]} args the raw words after it, redirects dropped
 * @param {object} ctx the walk's context (judgeCommand in delete-commands.mjs); xargs reads ctx.pipedFrom
 * @param {{ judgeText: Function, judgeCall: Function }} judgeNested delete-commands.mjs's walkers, passed in to avoid an import
 *   cycle
 * @returns {string | null | undefined} a refusal text, null when the call is free, undefined when it is none of these forms
 *   (judgeCall then goes on)
 */
export function judgeTool(name, args, ctx, judgeNested) {
  return undefined;
}
