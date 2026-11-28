// Purpose: whether Codex can run now on this machine: installed, logged in with ChatGPT, and under the usage stop line.
// Exports: COMMAND_TIMEOUT_MS, reasonText, readiness, checkLine.
// Invariants: the checks run in a fixed order and stop at the first failure; every child gets codexEnv and a deadline that
//   ends its whole process tree; the `codex login status` text is never echoed (another login's line may hold a key).
// Platform facts (probed 2026-11-29, codex-cli 0.172.0 on macOS): `codex login status` prints `Logged in using ChatGPT` on
//   stderr with an empty stdout and exits 0; a missing binary is ENOENT on POSIX, and a non-zero exit of the shell on win32.
import { spawn } from 'node:child_process';
import { endProcessTree } from '../../long-run/lib/process-tree.mjs';
import { codexEnv, codexLaunch } from './launch.mjs';
import { STOP_AT_PERCENT, limitVerdict, readUsage } from './limits.mjs';

/** How long `codex --version` and `codex login status` may each take. */
export const COMMAND_TIMEOUT_MS = 10 * 1000;
const SECOND_MS = 1000;
const LOGGED_IN_LINE = 'Logged in using ChatGPT';
// What of a short command's output is kept: the login line is its first line, so a little is plenty.
const MAX_OUTPUT_CHARS = 4096;
const MAX_REASON_CHARS = 120;
const EXIT_READY = 0;
const EXIT_NOT_READY = 1;

const firstLine = (text) => text.split(/\r?\n/)[0];
// A reason may quote the server's text: one line, no control characters (no terminal escapes), capped.
export const reasonText = (error) => firstLine(String(error?.message ?? error)).replace(/\p{Cc}/gu, ' ').slice(0, MAX_REASON_CHARS);

/**
 * Runs `codex <args>` with no stdin, up to COMMAND_TIMEOUT_MS; on the deadline its whole process tree is ended.
 * @returns {Promise<{status?: number | null, error?: Error, timedOut?: boolean, stdout: string, stderr: string}>}
 */
async function runCodexCommand(args, { env, platform }) {
  const launch = codexLaunch(platform, args);
  const child = spawn(launch.command, launch.args, {
    env: codexEnv(env), shell: launch.shell, detached: platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr']) {
    child[stream].on('data', (chunk) => { output[stream] = `${output[stream]}${chunk}`.slice(0, MAX_OUTPUT_CHARS); });
  }
  const ended = new Promise((resolve) => {
    child.once('error', (error) => resolve({ error }));
    child.once('close', (status) => resolve({ status }));
  });
  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve({ timedOut: true }), COMMAND_TIMEOUT_MS); });
  const outcome = await Promise.race([ended, deadline]);
  clearTimeout(timer);
  if (outcome.timedOut) await endProcessTree(child, { platform });
  return { ...outcome, ...output };
}

const notReady = (why) => ({ ready: false, why, worst: null });
const timeoutWhy = (command) => `${command} did not answer within ${COMMAND_TIMEOUT_MS / SECOND_MS} s`;

/**
 * Whether Codex can run now, checked in this order: the binary (`codex --version`), the ChatGPT login (`codex login status`),
 * the usage gate (limits.mjs).
 * @param {{env: object, now: number, platform?: string}} options `env` the caller's environment; `now` in ms since the epoch.
 * @returns {Promise<{ready: boolean, why: string | null, worst: object | null}>} as limitVerdict; `why` names the first failure.
 */
export async function readiness({ env, now, platform = process.platform }) {
  const version = await runCodexCommand(['--version'], { env, platform });
  if (version.timedOut) return notReady(timeoutWhy('codex --version'));
  if (version.error !== undefined || version.status !== 0) return notReady('codex not installed');
  const login = await runCodexCommand(['login', 'status'], { env, platform });
  if (login.timedOut) return notReady(timeoutWhy('codex login status'));
  const loggedIn = login.status === 0 && [login.stdout, login.stderr].some((text) => firstLine(text) === LOGGED_IN_LINE);
  if (!loggedIn) return notReady('not logged in with ChatGPT (run codex login)');
  let usage;
  try {
    usage = await readUsage({ env, platform });
  } catch (error) {
    return notReady(`usage read failed: ${reasonText(error)}`);
  }
  return limitVerdict(usage, STOP_AT_PERCENT, Math.floor(now / SECOND_MS));
}

/**
 * The one line `codex.mjs check` prints, and its exit code.
 * @param {{env: object, now: number}} options as readiness.
 * @returns {Promise<{text: string, exit: number}>} `codex: ready (<window> <p>% used, resets <time>)` exit 0, or
 *   `codex: not ready (<why>)` exit 1.
 */
export async function checkLine({ env, now }) {
  const verdict = await readiness({ env, now });
  if (!verdict.ready) return { text: `codex: not ready (${verdict.why})`, exit: EXIT_NOT_READY };
  const { name, percent, resets } = verdict.worst;
  return { text: `codex: ready (${name} ${percent}% used, resets ${resets})`, exit: EXIT_READY };
}
