// Purpose: the checks around a write-mode run of `codex.mjs run` (a `sandbox: workspace-write` template), so Codex's edits
//   reach the caller only when they stay inside its part: the dir is clean before Codex starts, and after a `done` HEAD did not
//   move, every changed path is one of the run's `--file` paths, none is steering text, and the risk tool says `risk: none`.
// Exports: WRITE_NEEDS, headOf, changedPaths, checkWrite.
// Invariants:
// - Read-only: nothing here stages, commits, restores or deletes. The caller (dev-part, tess-write) commits a `built` part and
//   discards every change `git status` lists after any other result; the dir was clean when Codex started, so all are Codex's.
// - Fail closed: a git or risk.mjs failure throws or is `important`, never `built`.
// - Paths come from Codex (it names the files it creates): a result line shows them without control characters, capped.
// Platform facts: `git status --porcelain=v1 -z` (git-status(1), git 2.54.0): `XY <path>` then NUL per entry, no quoting; a
//   rename or copy (R or C in X or Y) is `XY <to>` NUL `<from>` NUL; paths use `/` on every OS. Untracked files are listed one
//   by one with `--untracked-files=all`; ignored files are not listed.
import { spawnSync } from 'node:child_process';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGit } from '../../../hooks/lib/gated-folder.mjs';

/** The run options a write template needs whatever its `needs:` line says: checkWrite reads the base and the files. */
export const WRITE_NEEDS = ['base', 'file'];
// Steering text: files that set how Claude or Codex agents behave. Any agent's rules (CLAUDE.md, AGENTS.md, .claude/, .codex/,
// .agents/), and this repo's own agent files, skills, rules and settings. Codex never edits them (plan Decision 5).
const STEERING = /(^|\/)(CLAUDE|AGENTS)(\.local)?\.md$|(^|\/)\.(claude|codex|agents)\/|^home\/(agents|skills|rules)\/|^settings\/[^/]+\.json$/i;
const RISK_TOOL = fileURLToPath(new URL('../../risk/risk.mjs', import.meta.url));
const RISK_NONE = 'risk: none (';
const GIT_TIMEOUT_MS = 30 * 1000; // one git call; normally a few ms
const RISK_TIMEOUT_MS = 2 * 60 * 1000; // risk.mjs runs a few git calls; normally under a second
const MAX_PATHS_CHARS = 300;
const RENAME_OR_COPY = /[RC]/;

/** git's stdout in `dir` (hardened: no program the repository names runs); a failure or a timeout throws. */
function git(dir, args) {
  const result = runGit(dir, args, GIT_TIMEOUT_MS);
  if (result.status === 0) return result.stdout;
  const message = String(result.stderr || result.error?.message || `exit ${result.status}`).trim().split('\n')[0];
  throw new Error(`git ${args[0]} failed: ${message}`);
}

/** Text from Codex or a tool as part of one result line: control characters become `?`, at most MAX_PATHS_CHARS. */
function shown(text) {
  const line = text.replace(/\p{Cc}/gu, '?');
  return line.length <= MAX_PATHS_CHARS ? line : `${line.slice(0, MAX_PATHS_CHARS - ' ...'.length)} ...`;
}

/**
 * The commit HEAD names in `dir`.
 * @param {string} dir the top of a git worktree.
 * @returns {string} a full sha.
 * @throws {Error} when git fails (no commit yet, not a repository).
 */
export function headOf(dir) {
  return git(dir, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
}

/**
 * Every path `git status` lists in `dir`: changed, deleted, untracked (each file of a new folder), and both names of a rename.
 * @param {string} dir the top of a git worktree.
 * @returns {string[]} paths relative to `dir`, with `/`; empty for a clean worktree.
 * @throws {Error} when git fails.
 */
export function changedPaths(dir) {
  const fields = git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).split('\0');
  const paths = [];
  for (let at = 0; at < fields.length; at += 1) {
    const entry = fields[at];
    if (entry === '') continue; // the empty field after the last NUL
    paths.push(entry.slice('XY '.length));
    if (RENAME_OR_COPY.test(entry.slice(0, 2))) {
      at += 1; // the next field is the rename's or copy's old name
      paths.push(fields[at]);
    }
  }
  return paths;
}

/** The risk tool's verdict on the change from the merge base of `base` to the worktree, untracked files included. */
function riskVerdict(dir, base) {
  const run = spawnSync(process.execPath, [RISK_TOOL, '--base', base, '--repo', dir], { encoding: 'utf8', timeout: RISK_TIMEOUT_MS });
  const line = String(run.stdout ?? '').split('\n')[0].trim();
  if (run.status === 0 && line.startsWith(RISK_NONE)) return null;
  return line !== '' ? line : `risk.mjs ended without a verdict (${run.error?.code ?? `exit ${run.status ?? run.signal}`})`;
}

/**
 * Checks a write-mode run that ended `done`: Codex stayed inside its part and its change is not important work.
 * @param {{dir: string, headBefore: string, base: string, files: string[]}} run `dir` the worktree Codex wrote in, clean when
 *   Codex started; `headBefore` its HEAD then (headOf); `base` the change's base sha; `files` the run's `--file` paths.
 * @returns {{outcome: 'built' | 'scope' | 'important' | 'no-change', line: string}} the first check that fails, in this
 *   order: HEAD moved (scope), no change (no-change), a path outside `files` (scope), steering text (important), a risk class
 *   or an unknown risk (important); else built.
 * @throws {Error} when git fails in `dir`.
 */
export function checkWrite({ dir, headBefore, base, files }) {
  if (headOf(dir) !== headBefore) return { outcome: 'scope', line: 'codex: scope (Codex moved HEAD)' };
  const paths = changedPaths(dir);
  if (paths.length === 0) return { outcome: 'no-change', line: 'codex: no change' };
  // `./a.js` and a Windows `a\b.js` name the paths git prints as `a.js` and `a/b.js`.
  const allowed = new Set(files.map((file) => posix.normalize(file.replaceAll('\\', '/'))));
  const outside = paths.filter((path) => !allowed.has(path));
  if (outside.length > 0) return { outcome: 'scope', line: `codex: scope (outside its files: ${shown(outside.join(', '))})` };
  const steering = paths.filter((path) => STEERING.test(path));
  if (steering.length > 0) return { outcome: 'important', line: `codex: important (steering text: ${shown(steering.join(', '))})` };
  const risk = riskVerdict(dir, base);
  if (risk !== null) return { outcome: 'important', line: `codex: important (${shown(risk)})` };
  return { outcome: 'built', line: `codex: built ${paths.length} files: ${shown(paths.join(', '))}` };
}
