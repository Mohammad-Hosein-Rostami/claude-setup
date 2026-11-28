// Purpose: the runs log of `codex.mjs run`: one JSON line per run, so how much the setup uses Codex, and how it ends, can be
//   counted later without asking an agent.
// Exports: MAX_LOG_BYTES (a reader's cap too, P6), logRun.
// File: <HOME>/.claude/state/codex/runs-<YYYY-MM>.jsonl (the UTC month of the run).
// Line: {"t": "<ISO time>", "mode": "<mode>", "outcome": "<done|built|scope|important|no-change|limit|failed|timeout|not-run>",
//   "seconds": <n>, "used": <percent of the most-used usage window at the check, or null>, "head": "<the dir's HEAD sha, or null>",
//   "repo": "<repoKey of the dir, or null>"}.
// Invariants: logging never changes a run's result or exit code: a line that cannot be written is one stderr line. A line is
//   one O_APPEND write of a regular file with one link, never through a link, and the file never grows past MAX_LOG_BYTES
//   (hooks/lib/plain-file.mjs); the folder is a private one of this user (hooks/lib/session-store.mjs). A crash mid-write can
//   leave a torn line: a reader skips every line that does not parse.
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { appendPlainFile } from '../../../hooks/lib/plain-file.mjs';
import { privateFolder } from '../../../hooks/lib/session-store.mjs';
import { gitText } from '../../git-tidy/lib/git.mjs';
import { repoKey } from '../../land/ledger.mjs';

/** The most a month's runs log may hold: about 7,000 lines of some 150 bytes; past it a line is not written (stderr says so). */
export const MAX_LOG_BYTES = 1024 * 1024;
const MONTH_CHARS = 'YYYY-MM'.length;

/**
 * The runs log of the month of `isoTime`.
 * @param {string} isoTime an ISO time (`Date.prototype.toISOString`), so its first 7 characters are the UTC month.
 * @param {Record<string, string | undefined>} env HOME (a smoke run passes a scratch home).
 * @returns {string} `<HOME>/.claude/state/codex/runs-<YYYY-MM>.jsonl`
 */
function runsLogPath(isoTime, env) {
  return join(env.HOME || homedir(), '.claude', 'state', 'codex', `runs-${isoTime.slice(0, MONTH_CHARS)}.jsonl`);
}

/** `read(dir)`, or null when git cannot say (the line is still worth writing without it). */
function orNull(read, dir) {
  try {
    return read(dir);
  } catch {
    return null; // git failed in the dir: the field is unknown, which null says
  }
}

/**
 * Appends one line for a finished (or refused) run to the month's runs log. Never throws: a line it cannot write is one stderr
 * line, and the run's result stands.
 * @param {{mode: string, outcome: string, seconds: number, used: number | null, dir: string}} run what to log; `dir` is the
 *   `--dir` of the run, from which `head` and `repo` are read.
 * @param {Record<string, string | undefined>} [env] HOME.
 * @returns {void}
 */
export function logRun({ mode, outcome, seconds, used, dir }, env = process.env) {
  const t = new Date().toISOString();
  const path = runsLogPath(t, env);
  try {
    const head = orNull((cwd) => gitText(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']), dir);
    const line = `${JSON.stringify({ t, mode, outcome, seconds, used, head, repo: orNull(repoKey, dir) })}\n`;
    const folder = dirname(path);
    if (privateFolder(folder) === undefined) {
      console.error(`codex: runs log not written: ${folder} is not a private folder of this user`);
    } else if (!appendPlainFile(path, line, { maxBytes: MAX_LOG_BYTES })) {
      console.error(`codex: runs log not written: ${path} is full (${MAX_LOG_BYTES} bytes) or not a plain file with one link`);
    }
  } catch (error) {
    console.error(`codex: runs log not written: ${String(error?.message ?? error).split('\n')[0]}`);
  }
}
