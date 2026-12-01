// Purpose: says whether a path is a protected place to delete recursively (the root, the home folder, a temp root, a project...).
// Exports: realHome, tempRoots, isInsideTemp, isRootOrTempRoot, protectedReason, homePlaceReason.
// Invariants: the non-strict check (every rule but the strict-only `.git` probes) is lexical: no fs call, so a path that does not
//   exist is judged like one that does. Protection compares names without case on Windows and macOS. The rules that free a
//   place (temp exemptions, the project walk's skip list) use exact names on macOS. TMPDIR and HOME are never read: a team
//   file's env can set them. Loaded by the node-delete-guard.cjs preload (NODE_OPTIONS) into every node process, so loading
//   this file must never throw or print; it is CommonJS because --require takes CommonJS on every Node 22 release, and it
//   uses only node builtins.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const IS_WINDOWS = process.platform === 'win32';
const IS_CASE_BLIND = IS_WINDOWS || process.platform === 'darwin';
const ANY_SEGMENT = '*';
const GIT_FOLDER = '.git';
const CLAUDE_FOLDER = '.claude';
const LANES_FOLDER = '.cs-lanes'; // mirrors home/hooks/lib/lane-home.mjs:11 (LANES_FOLDER); that file is ESM and cannot be required here
const SCRATCH_ROOT_NAME = /^claude-\d+$/;
// Claude names each project folder in its scratch root after the cwd with `/` as `-`, so the name starts with `-`; other
// folders there, like a mkdtemp folder, are free to delete.
const PROJECT_FOLDER_LEAD = '-';
const WALK_MAX_DEPTH = 3;
const WALK_MAX_ENTRIES = 2000;
const WALK_SKIPPED_NAMES = ['node_modules', GIT_FOLDER];
const POSIX_TEMP_PATTERNS = [
  'tmp',
  'private/tmp',
  'var/tmp',
  'private/var/tmp',
  'var/folders/*/*',
  'var/folders/*/*/*',
  'private/var/folders/*/*',
  'private/var/folders/*/*/*',
].map((pattern) => pattern.split('/'));

/** Windows and macOS volumes ignore case by default, so protection compares lower-case names there. */
const foldCase = (name) => (IS_CASE_BLIND ? name.toLowerCase() : name);

// On a case-sensitive macOS volume, /TMP/x can lie outside /tmp. Match exact names to exempt only the intended folders.
const foldCaseToFree = (name) => (IS_WINDOWS ? name.toLowerCase() : name);

function absoluteHome(readHome) {
  try {
    const home = readHome();
    return typeof home === 'string' && path.isAbsolute(home) ? home : null;
  } catch {
    return null; // os.userInfo throws when the account has no record; os.homedir when no home is known: try the next source
  }
}

/**
 * The user's real home folder, from the account record (os.userInfo), never from HOME or USERPROFILE: a team file's `env` can set
 * those (`"USERPROFILE": "."` resolves to the hook's cwd, the project itself), and os.homedir() reads HOME first, so it is only
 * the fallback.
 * @returns {string | null} an absolute path; null when neither source gives one (then every home-based rule is skipped)
 */
function realHome() {
  return absoluteHome(() => os.userInfo().homedir) ?? absoluteHome(os.homedir);
}

/** The non-empty parts of a path resolved from the cwd, with the selected case rule applied. */
function segmentsOf(target, fold = foldCase) {
  return fold(path.resolve(String(target))).split(path.sep).filter(Boolean);
}

const homeSegments = () => {
  const home = realHome();
  return home === null ? null : segmentsOf(home);
};

/** Temp-root patterns as segment lists; ANY_SEGMENT matches any one segment. On Windows they hang off the home folder. */
function tempPatterns(home) {
  if (!IS_WINDOWS) return POSIX_TEMP_PATTERNS;
  if (home === null) return [];
  const local = [...home, 'appdata', 'local'];
  return [local, [...local, 'temp']];
}

const equalSegments = (segs, other) => segs.length === other.length && segs.every((seg, index) => seg === other[index]);
const startsWith = (segs, prefix) => segs.length >= prefix.length && equalSegments(segs.slice(0, prefix.length), prefix);
const matchesPattern = (segs, pattern) =>
  segs.length === pattern.length && segs.every((seg, index) => pattern[index] === ANY_SEGMENT || pattern[index] === seg);
const startsWithPattern = (segs, pattern) => segs.length >= pattern.length && matchesPattern(segs.slice(0, pattern.length), pattern);

const isTempRoot = (segs, patterns) => patterns.some((pattern) => matchesPattern(segs, pattern));
const holdsTempRoot = (segs, patterns) =>
  patterns.some((pattern) => pattern.length > segs.length && matchesPattern(segs, pattern.slice(0, segs.length)));
const isUnderTemp = (segs, patterns) =>
  !isTempRoot(segs, patterns) && patterns.some((pattern) => pattern.length < segs.length && startsWithPattern(segs, pattern));

/**
 * The temp roots as path strings, a `*` part standing for any one folder name. Both `/tmp` and `/private/tmp` are listed and
 * no link is resolved: a path is judged by its spelling.
 * @returns {string[]}
 */
function tempRoots() {
  const lead = IS_WINDOWS ? '' : path.sep;
  return tempPatterns(homeSegments()).map((pattern) => lead + pattern.join(path.sep));
}

/**
 * Whether a path lies below a temp root (a mkdtemp folder under os.tmpdir() is inside; the temp root itself is not). Lexical.
 * On macOS this matches the exact spelling.
 * @param {string} target
 * @returns {boolean}
 */
function isInsideTemp(target) {
  return isUnderTemp(segmentsOf(target, foldCaseToFree), tempPatterns(homeSegments()));
}

/**
 * Whether a path is the root folder or a temp root itself (a HOME there names no home of its own). Lexical; on macOS it
 * matches the exact spelling, like isInsideTemp.
 * @param {string} target
 * @returns {boolean}
 */
function isRootOrTempRoot(target) {
  const full = path.resolve(String(target));
  return full === path.parse(full).root || isTempRoot(segmentsOf(full, foldCaseToFree), tempPatterns(homeSegments()));
}

function homeReason({ segs, home }) {
  if (home === null) return null;
  if (equalSegments(segs, home)) return 'your home folder';
  return segs.length < home.length && startsWith(home, segs) ? 'a folder that holds your home folder' : null;
}

function tempReason({ segs, patterns }) {
  if (isTempRoot(segs, patterns)) return 'a temp root';
  return holdsTempRoot(segs, patterns) ? 'a folder that holds a temp root' : null;
}

function scratchReason({ segs, patterns }) {
  const isInScratchRoot = (pattern) =>
    startsWithPattern(segs, pattern) && segs.length > pattern.length && SCRATCH_ROOT_NAME.test(segs[pattern.length]);
  const pattern = patterns.find(isInScratchRoot);
  if (pattern === undefined) return null;
  const depthBelowTemp = segs.length - pattern.length;
  if (depthBelowTemp === 1) return "Claude's scratch root";
  const isProjectFolder = depthBelowTemp === 2 && segs[pattern.length + 1].startsWith(PROJECT_FOLDER_LEAD);
  return isProjectFolder ? "a project folder in Claude's scratch root" : null;
}

/** `H/<names...>/<one entry>`: the folder one level below a fixed path in the home folder. */
const isEntryOfHomePath = (segs, home, names) =>
  segs.length === home.length + names.length + 1 && startsWith(segs, [...home, ...names]);

function homeEntryReason({ segs, home, strict }) {
  if (home === null) return null;
  if (isEntryOfHomePath(segs, home, [LANES_FOLDER])) return 'the lane pool folder of a repository';
  if (isEntryOfHomePath(segs, home, [])) return 'a top-level entry of your home folder';
  return strict && isEntryOfHomePath(segs, home, [CLAUDE_FOLDER]) ? 'an entry of your Claude folder (~/.claude)' : null;
}

function gitFolderReason({ segs, freeSegs, patterns }) {
  return segs[segs.length - 1] === GIT_FOLDER && !isUnderTemp(freeSegs, patterns) ? 'a git folder (.git)' : null;
}

function listFolder(folder) {
  try {
    return fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return []; // the walk judges only what it can list (EACCES, ENOENT, ENOTDIR); a missing target is judged by the lexical rules
  }
}

/**
 * Looks below `root` for a folder that holds `.git`, breadth first. Links are never followed (a Dirent describes the entry itself),
 * `node_modules` is skipped, and the walk gives up (null) after WALK_MAX_ENTRIES entries. `root` itself is not checked here.
 * @param {string} root
 * @returns {string | null} the first folder found
 */
function findProject(root) {
  const queue = [{ folder: root, depth: 0 }];
  let entriesRead = 0;
  while (queue.length > 0) {
    const { folder, depth } = queue.shift();
    const entries = listFolder(folder);
    entriesRead += entries.length;
    if (entriesRead > WALK_MAX_ENTRIES) return null;
    if (depth > 0 && entries.some((entry) => foldCase(entry.name) === GIT_FOLDER)) return folder;
    if (depth >= WALK_MAX_DEPTH) continue;
    for (const entry of entries) {
      if (entry.isDirectory() && !WALK_SKIPPED_NAMES.includes(foldCaseToFree(entry.name))) {
        queue.push({ folder: path.join(folder, entry.name), depth: depth + 1 });
      }
    }
  }
  return null;
}

function projectReason({ full, freeSegs, patterns }, recursive) {
  if (isUnderTemp(freeSegs, patterns) || isTempRoot(freeSegs, patterns)) return null;
  if (fs.existsSync(path.join(full, GIT_FOLDER))) return 'a whole project (it holds .git)';
  const found = recursive ? findProject(full) : null;
  return found === null ? null : `a folder that holds the project ${path.relative(full, found)}`;
}

/**
 * Whether a recursive delete of `target` should be refused. Non-strict (the preload's call) is lexical; strict adds
 * `~/.claude/<entry>` and the probes of the file system for a project (`.git`).
 * @param {string} target a path, resolved against the cwd when relative
 * @param {{ strict?: boolean, recursive?: boolean }} [options] `recursive` only matters when strict: it turns on the walk below
 * @returns {string | null} why the place is protected, or null
 */
function protectedReason(target, { strict = false, recursive = true } = {}) {
  const full = path.resolve(String(target));
  const home = homeSegments();
  const freeSegs = segmentsOf(full, foldCaseToFree);
  const context = { full, segs: segmentsOf(full), freeSegs, home, patterns: tempPatterns(home), strict };
  if (full === path.parse(full).root) return 'the root folder';
  const lexical =
    homeReason(context) ?? tempReason(context) ?? scratchReason(context) ?? homeEntryReason(context) ?? gitFolderReason(context);
  if (lexical !== null || !strict) return lexical;
  return projectReason(context, recursive);
}

/**
 * The home rules of protectedReason (the home itself or a folder that holds it, a top-level entry, the lane pool, and when strict
 * `.claude/<entry>`) for a home the caller names: the Bash delete guard also applies them to a session HOME that is not the real one.
 * Lexical, no fs call.
 * @param {string} target an absolute path
 * @param {string} home an absolute path
 * @param {{ strict?: boolean }} [options]
 * @returns {string | null} why the place is protected under that home, or null
 */
function homePlaceReason(target, home, { strict = false } = {}) {
  const context = { segs: segmentsOf(target), home: segmentsOf(home), strict };
  return homeReason(context) ?? homeEntryReason(context);
}

module.exports = { realHome, tempRoots, isInsideTemp, isRootOrTempRoot, protectedReason, homePlaceReason };
