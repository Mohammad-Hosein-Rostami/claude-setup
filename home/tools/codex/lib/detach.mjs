// Purpose: `codex.mjs run --detach`: prepares a Codex opinion in its own folder, on its own snapshot of the tip, and starts it
//   in a detached child, so the caller goes on at once and tess weighs the answer in a later round (plan Decisions 15-17).
// Exports: startDetached.
// The folder (opinions.mjs has the layout): meta.json, brief.md (a copy of --brief), tree/ (the snapshot), prompt.md (the
//   template filled with tree/ and brief.md), child.log (the child's stdout and stderr); the child (run.mjs runInFolder) adds
//   Codex's files and result.txt.
// Invariants:
// - Only a read-only mode runs detached (codex.mjs refuses a write mode before this is called).
// - Everything is checked before anything is made: the options and the prompt (UsageError), then readiness; not ready makes
//   nothing. A failure after the folder was made removes it, and only a folder this call made.
// - The snapshot is a shared clone (objects through alternates, no copy) of the repository's git common dir, checked out at
//   the tip, so the run never reads the caller's worktree, which a land may remove while Codex reads; no hook or program the
//   repository names runs (gated-folder.mjs runGit).
// - The child has its own process group (`detached: true`), so a stop of the caller does not end it; its 60-minute deadline
//   (run.mjs) does.
// Platform facts: `git clone -q --shared --no-checkout <common dir> <dst>` then `checkout -q --detach <sha>`: under 1 s on this
//   repo, the source's worktree list unchanged (plan F15; probed again 2026-11-29 with the hardened flags, git 2.54.0, a bare
//   source included); `symbolic-ref --quiet` exits 1 on a detached HEAD (probed); a node child with `detached: true`, log fds
//   and `unref()` outlives the Bash call that started it (F16; the pattern of long-run/lib/cli-common.mjs startDriver).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, constants, copyFileSync, lstatSync, mkdirSync, openSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGit } from '../../../hooks/lib/gated-folder.mjs';
import { privateFolder } from '../../../hooks/lib/session-store.mjs';
import { headOf } from './after-write.mjs';
import { readiness, reasonText } from './check.mjs';
import { codexEnv } from './launch.mjs';
import { OPINION_FILES, opinionName, repoOpinionsDir } from './opinions.mjs';
import { preparePrompt } from './run.mjs';
import { logRun } from './runs-log.mjs';

const CODEX_TOOL = fileURLToPath(new URL('../codex.mjs', import.meta.url));
const NAME_HEX_BYTES = 3; // 6 hex: two opinions of one mode in one second still get two names
// One clone or checkout; the shared clone copies no objects, so only a very large checkout comes near this.
const GIT_TIMEOUT_MS = 2 * 60 * 1000;
const FOLDER_MODE = 0o700;
const FILE_MODE = 0o600;
const NEW_FILE = { flag: 'wx', mode: FILE_MODE };

/** git's trimmed stdout in `cwd`; `allowed` exit codes other than 0 give null, any other failure throws. */
function git(cwd, args, allowed = []) {
  const result = runGit(cwd, args, GIT_TIMEOUT_MS);
  if (result.status === 0) return result.stdout.trim();
  if (allowed.includes(result.status)) return null;
  const message = String(result.stderr || result.error?.message || `exit ${result.status}`).trim().split('\n')[0];
  throw new Error(`git ${args[0]} failed: ${message}`);
}

/** The real path of the git common dir of the repository that holds `dir` (every worktree of it gives the same). */
const commonDirOf = (dir) => realpathSync.native(git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']));

/**
 * Fills a new opinion folder: meta.json, the brief copy, the snapshot and the prompt.
 * @returns {void}
 * @throws {Error} on any git or file failure.
 */
function fillFolder(folder, { mode, dir, brief, base, tip, used, prompt, now }) {
  const commonDir = commonDirOf(dir);
  const snapshotTip = tip ?? headOf(dir);
  const branch = git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD'], [1]); // exit 1: a detached HEAD
  const meta = { mode, branch, tip: snapshotTip, base: base ?? null, started: new Date(now).toISOString(), used, commonDir };
  writeFileSync(join(folder, OPINION_FILES.meta), `${JSON.stringify(meta)}\n`, NEW_FILE);
  copyFileSync(brief, join(folder, OPINION_FILES.brief), constants.COPYFILE_EXCL);
  const tree = join(folder, OPINION_FILES.tree);
  git(folder, ['clone', '-q', '--shared', '--no-checkout', commonDir, tree]);
  git(tree, ['checkout', '-q', '--detach', snapshotTip]);
  writeFileSync(join(folder, OPINION_FILES.prompt), prompt, NEW_FILE);
}

/** Starts the detached child that runs the opinion, and waits only until it has started. */
async function startChild(folder, env) {
  const log = openSync(join(folder, OPINION_FILES.childLog), 'wx', FILE_MODE);
  try {
    const child = spawn(process.execPath, [CODEX_TOOL, 'run', '--in-folder', folder], {
      detached: true, windowsHide: true, stdio: ['ignore', log, log], env: codexEnv(env),
    });
    await once(child, 'spawn'); // rejects with the start error, so no `opinion:` line names a child that never ran
    child.unref();
  } finally {
    closeSync(log); // the child has its own copy
  }
}

/** Removes a folder this call made; a failure is one stderr line (the 14-day prune removes it later). */
function removeMadeFolder(folder) {
  try {
    if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) rmSync(folder, { recursive: true, force: true });
  } catch (error) {
    console.error(`codex: opinion folder not removed (${reasonText(error)})`);
  }
}

/**
 * Prepares a detached opinion and starts it: the caller waits seconds, not for Codex.
 * @param {{mode: string, dir: string, brief: string, base?: string, tip?: string, files?: string[]}} request checked by
 *   codex.mjs as for `run`, the mode a read-only one. Without `--tip` the snapshot is the HEAD of `dir`.
 * @param {{env?: object, platform?: string}} [options] stand-ins for process.env and process.platform.
 * @returns {Promise<{outcome: 'started' | 'not-run', line: string, folder: string | null}>} `opinion: <folder>` when the
 *   child started, else `codex: not run (<why>)` with no folder left; a refusal is logged (runs-log.mjs).
 * @throws {UsageError} for a bad mode or a missing option; an Error when git cannot name the repository of `dir`.
 */
export async function startDetached(request, { env = process.env, platform = process.platform } = {}) {
  const { mode, dir, brief, base, tip, files = [] } = request;
  const now = Date.now();
  const folder = join(repoOpinionsDir(dir, env), opinionName(mode, now, randomBytes(NAME_HEX_BYTES).toString('hex')));
  const fields = { mode, dir: join(folder, OPINION_FILES.tree), brief: join(folder, OPINION_FILES.brief), base, tip, files };
  const { prompt } = preparePrompt(fields, env);
  const verdict = await readiness({ env, now, platform });
  const used = verdict.worst?.percent ?? null;
  const refuse = (why) => {
    logRun({ mode, outcome: 'not-run', seconds: 0, used, dir }, env);
    return { outcome: 'not-run', line: `codex: not run (${why})`, folder: null };
  };
  if (!verdict.ready) return refuse(verdict.why);
  let isMade = false;
  try {
    const keyFolder = dirname(folder);
    if (privateFolder(keyFolder) === undefined) throw new Error(`${keyFolder} is not a private folder of this user`);
    mkdirSync(folder, { mode: FOLDER_MODE }); // not recursive: a taken name fails here, and stays another run's
    isMade = true;
    fillFolder(folder, { mode, dir, brief, base, tip, used, prompt, now });
    await startChild(folder, env);
  } catch (error) {
    if (isMade) removeMadeFolder(folder);
    return refuse(reasonText(error));
  }
  return { outcome: 'started', line: `opinion: ${folder}`, folder };
}
