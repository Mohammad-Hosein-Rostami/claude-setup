// Purpose: the store of detached Codex opinions (`codex.mjs run --detach`): where each one's folder is, and how tess lists,
//   claims and prunes them (`codex.mjs opinions`).
// Exports: OPINION_KEEP_DAYS, LOST_AFTER_MINUTES, OPINION_FILES, OPINION_NAME, opinionsRoot, repoOpinionsDir, opinionName,
//   preparedOpinion, listOpinions, claimOpinion.
// meta.json (detach.mjs writes it): {mode, branch (null for a detached HEAD), tip, base (or null), started (ISO), used (the
//   most-used usage window's percent at the check), commonDir (the real path of the repository's git common dir)}.
// Layout: <HOME>/.claude/state/codex/opinions/<repoKey>/<UTC yyyymmddThhmmssZ>-<mode>-<6 hex>/, each folder 0700 holding
//   meta.json, brief.md, prompt.md, tree/ (the snapshot, gone once the run ended), child.log, events.jsonl, stderr.txt,
//   answer.md, result.txt (the result line, written last) and, once a tess took it, claimed.
// Invariants:
// - Only real directories (lstat: a link is never one) whose name matches OPINION_NAME, directly under the repository's own
//   key folder, are listed, claimed or pruned; anything else there is left alone.
// - A claim is one exclusive create (O_EXCL), so of two tess that claim one opinion, one wins.
// - The files are read without following a link or waiting on a FIFO, under a byte cap; a missing or torn meta.json or an
//   unknown result line is `broken`, never a result (P16).
import { closeSync, openSync, readdirSync, rmSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { readPlainFile } from '../../../hooks/lib/plain-file.mjs';
import { lstatOrNull } from '../../../hooks/lib/session-store.mjs';
import { readLandEntries, repoKey } from '../../land/ledger.mjs';

/** How long a finished (or lost) opinion is kept before the next `opinions` call removes it. */
export const OPINION_KEEP_DAYS = 14;
/** A run with no result after this long is lost (a kill, a sleep, a reboot): the 60-minute deadline plus room. */
export const LOST_AFTER_MINUTES = 75;
export const OPINION_FILES = Object.freeze({
  meta: 'meta.json', brief: 'brief.md', prompt: 'prompt.md', tree: 'tree', childLog: 'child.log', answer: 'answer.md',
  result: 'result.txt', claimed: 'claimed',
});
/** An opinion folder's name: its UTC start, its mode (templates.mjs MODE_NAME) and 6 random hex. */
export const OPINION_NAME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-([a-z][a-z-]{0,31})-[0-9a-f]{6}$/;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// meta.json and result.txt are a few hundred bytes; a bigger one is not ours.
const MAX_SMALL_FILE_BYTES = 64 * 1024;
// A repository key (land/ledger.mjs repoKey): 16 hex.
const REPO_KEY_NAME = /^[0-9a-f]{16}$/;
const RESULT_STATE = /^codex: (done|limit|failed|timeout|not run)\b/;
// A git branch name holds no space or control character (git-check-ref-format(1)); anything else in meta.json is not ours.
const BRANCH_NAME = /^[^\s\p{Cc}]+$/u;
const ownedByMe = (stats) => typeof process.getuid !== 'function' || stats.uid === process.getuid();
const isOurFolder = (stats) => stats !== null && stats.isDirectory() && ownedByMe(stats);

/** `<HOME>/.claude/state/codex/opinions` (a smoke run passes a scratch HOME, P8). */
export const opinionsRoot = (env) => join(env.HOME || homedir(), '.claude', 'state', 'codex', 'opinions');

/** The folder that holds the opinions of the repository of `repo` (any folder of it: every worktree gives one key). */
export const repoOpinionsDir = (repo, env) => join(opinionsRoot(env), repoKey(repo));

/** A new folder name for an opinion of `mode` started at `now` (ms), ending in `hex` (6 random hex). */
export function opinionName(mode, now, hex) {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `${stamp}-${mode}-${hex}`;
}

/** The start time (ms) and mode a pattern-named folder name holds. */
function nameParts(name) {
  const [, year, month, day, hour, minute, second, mode] = OPINION_NAME.exec(name);
  return { startedMs: Date.UTC(year, month - 1, day, hour, minute, second), mode };
}

/** The pattern-named real directories of this user in `dir`, oldest first; none when `dir` does not exist. */
function opinionFolders(dir) {
  const stats = lstatOrNull(dir);
  if (stats === null) return [];
  if (!isOurFolder(stats)) throw new Error(`${dir} is not a folder of this user`);
  return readdirSync(dir)
    .filter((name) => OPINION_NAME.test(name) && isOurFolder(lstatOrNull(join(dir, name))))
    .sort();
}

/** A small file of an opinion folder as text; null when it does not exist. */
function smallFile(path) {
  try {
    return readPlainFile(path, MAX_SMALL_FILE_BYTES);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** The branch meta.json names (null for a detached HEAD), or undefined when meta.json is missing, torn or not ours. */
function metaBranch(folder) {
  let meta;
  try {
    meta = JSON.parse(smallFile(join(folder, OPINION_FILES.meta)));
  } catch {
    return undefined; // no meta.json (JSON.parse(null) is null), a torn one, or one past the cap: broken
  }
  if (meta?.branch === null) return null;
  return typeof meta?.branch === 'string' && BRANCH_NAME.test(meta.branch) ? meta.branch : undefined;
}

/** The state of an opinion: the result line's word, else running, or lost once LOST_AFTER_MINUTES passed. */
function opinionState(folder, startedMs, now) {
  const result = smallFile(join(folder, OPINION_FILES.result));
  if (result === null) return now - startedMs > LOST_AFTER_MINUTES * MINUTE_MS ? 'lost' : 'running';
  const word = RESULT_STATE.exec(result)?.[1];
  if (word === undefined) return 'broken';
  return word === 'not run' ? 'not-run' : word;
}

/**
 * The meta.json of a folder detach.mjs prepared, for `codex.mjs run --in-folder`.
 * @param {string} folder the folder the parent passed.
 * @param {object} env HOME.
 * @returns {{mode: string, used: number | null, commonDir: string} | null} null when `folder` is not a pattern-named real
 *   directory of this user in a key folder under opinionsRoot, has no prompt.md or tree/ (a finished run removed it), or its
 *   meta.json lacks these fields.
 */
export function preparedOpinion(folder, env) {
  const name = basename(folder);
  const keyFolder = dirname(folder);
  const isOurs = dirname(keyFolder) === opinionsRoot(env) && REPO_KEY_NAME.test(basename(keyFolder)) && OPINION_NAME.test(name);
  // The snapshot is removed when the run ends, so a finished opinion never runs again.
  const isReady = isOurs && isOurFolder(lstatOrNull(folder)) && isOurFolder(lstatOrNull(join(folder, OPINION_FILES.tree)))
    && lstatOrNull(join(folder, OPINION_FILES.prompt))?.isFile() === true;
  if (!isReady) return null;
  let meta;
  try {
    meta = JSON.parse(smallFile(join(folder, OPINION_FILES.meta)));
  } catch {
    return null; // a torn or missing meta.json: not a folder detach.mjs finished preparing
  }
  const isMeta = meta?.mode === nameParts(name).mode && typeof meta.commonDir === 'string'
    && (meta.used === null || typeof meta.used === 'number');
  return isMeta ? meta : null;
}

/** Removes the opinion folders in `dir` started more than OPINION_KEEP_DAYS ago; returns the names still there. */
function pruneOld(dir, names, now) {
  return names.filter((name) => {
    if (now - nameParts(name).startedMs <= OPINION_KEEP_DAYS * DAY_MS) return true;
    rmSync(join(dir, name), { recursive: true, force: true }); // a real directory (opinionFolders); rm never follows a link in it
    return false;
  });
}

/**
 * The repository's opinions no tess has claimed, oldest first, after removing those older than OPINION_KEEP_DAYS.
 * @param {{repo: string, now: number, env?: object}} options `repo` any folder of the repository; `now` ms since the epoch;
 *   `env` HOME.
 * @returns {Array<{folder: string, mode: string, branch: string | null, started: string, state: string, landed: boolean}>}
 *   `state` done | limit | failed | timeout | not-run (the result line), running, lost or broken; `landed` whether the land
 *   ledger has a landing of `branch` after the start (never for a detached HEAD or a broken opinion).
 * @throws {Error} when git cannot name the repository, the key folder is not this user's, or a file or the ledger cannot be read.
 */
export function listOpinions({ repo, now, env = process.env }) {
  const dir = repoOpinionsDir(repo, env);
  let landings;
  const landsOf = (branch, startedMs) => {
    landings ??= readLandEntries(repo, env).entries; // read only when an opinion names a branch
    return landings.some((entry) => entry.branch === branch && Date.parse(entry.at) > startedMs);
  };
  const opinions = [];
  for (const name of pruneOld(dir, opinionFolders(dir), now)) {
    const folder = join(dir, name);
    if (lstatOrNull(join(folder, OPINION_FILES.claimed)) !== null) continue;
    const { startedMs, mode } = nameParts(name);
    const branch = metaBranch(folder);
    const state = branch === undefined ? 'broken' : opinionState(folder, startedMs, now);
    const landed = typeof branch === 'string' && landsOf(branch, startedMs);
    opinions.push({ folder, mode, branch: branch ?? null, started: new Date(startedMs).toISOString(), state, landed });
  }
  return opinions;
}

/**
 * Claims a finished opinion for one tess: creates `<folder>/claimed` (exclusive) holding the time, so no later list shows it.
 * @param {{repo: string, folder: string, now: number, env?: object}} options `folder` as `opinions` printed it.
 * @returns {{claimed: boolean, line: string}} `claimed <folder>/answer.md` (a `done` one), `claimed <folder> (<state>: no
 *   answer)`, or not claimed: `not an opinion of this repo`, `not finished` or `already claimed`.
 * @throws {Error} when git cannot name the repository, or a file cannot be read or made.
 */
export function claimOpinion({ repo, folder, now, env = process.env }) {
  const name = basename(folder);
  const isOurs = dirname(folder) === repoOpinionsDir(repo, env) && OPINION_NAME.test(name) && isOurFolder(lstatOrNull(folder));
  if (!isOurs) return { claimed: false, line: 'not an opinion of this repo' };
  const state = opinionState(folder, nameParts(name).startedMs, now);
  if (state === 'running') return { claimed: false, line: 'not finished' };
  let fd;
  try {
    // 'wx' is O_CREAT | O_EXCL: it fails on any existing name, a link included (open(2)), so one claim wins.
    fd = openSync(join(folder, OPINION_FILES.claimed), 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') return { claimed: false, line: 'already claimed' };
    throw error;
  }
  try {
    writeSync(fd, `${new Date(now).toISOString()}\n`);
  } finally {
    closeSync(fd);
  }
  const line = state === 'done' ? `claimed ${join(folder, OPINION_FILES.answer)}` : `claimed ${folder} (${state}: no answer)`;
  return { claimed: true, line };
}
