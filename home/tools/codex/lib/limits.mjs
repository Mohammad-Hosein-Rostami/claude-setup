// Purpose: the usage gate. Reads the live ChatGPT usage of the Codex login from OpenAI's server and says whether a Codex run may
//   start now. Past the plan limit, usage draws on credits automatically (no off switch, help.openai.com 12642688), so the gate
//   stops well before it.
// Exports: STOP_AT_PERCENT, USAGE_TIMEOUT_MS, readUsage, limitVerdict.
// Invariants (money, fail closed): only `ordinaryUsageAllowed === true`, no spend control, no reached limit, at least one window
//   and a finite `usedPercent` below the stop line in every window pass; a timeout, an error answer, a non-JSON stream, an early
//   exit, a null, missing or renamed field is "not ready", never "fine". The server's text is untrusted: only a capped first line
//   or a checked enum value of it reaches the output.
// Platform facts: `codex app-server` (0.172.0, marked experimental) speaks JSON lines on stdio without a `jsonrpc` field;
//   `account/rateLimits/read` returns GetAccountRateLimitsResponse (installed schema, `codex app-server generate-json-schema`;
//   learn.chatgpt.com/docs/app-server). Live probe 2026-11-28: `ordinaryUsageAllowed: true`, one weekly window.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { clockText, dayText, systemTimeZone } from '../../board/lib/local-clock.mjs';
import { endProcessTree } from '../../long-run/lib/process-tree.mjs';
import { codexEnv, codexLaunch } from './launch.mjs';

/** Codex stops at 90% of any usage window, so a run never takes the plan to its limit and onto credits (owner, 2026-11-28). */
export const STOP_AT_PERCENT = 90;
/** How long the usage read may take, app-server start included. */
export const USAGE_TIMEOUT_MS = 20 * 1000;
// More than any usage answer: a stream past it is not the server we expect, and is not buffered further.
const MAX_ANSWER_BYTES = 1024 * 1024;
const SECOND_MS = 1000;
const INITIALIZE_ID = 1;
const USAGE_ID = 2;
const REQUEST_TEXT = [
  { id: INITIALIZE_ID, method: 'initialize', params: { clientInfo: { name: 'claude-setup-codex-check', version: '1' } } },
  { method: 'initialized' },
  { id: USAGE_ID, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } },
].map((message) => `${JSON.stringify(message)}\n`).join('');
const WINDOW_NAMES = new Map([[300, '5-hour'], [10080, 'weekly']]);
// rateLimitReachedType is an enum of snake_case words in the schema; anything else is not shown.
const REACHED_TYPE = /^[a-z_]{1,60}$/;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const errorText = (error) => (isObject(error) && typeof error.message === 'string' ? error.message : 'no message');

/**
 * The usage answer in one stdout line of the app-server, or null for a line that is not it (a notification, a request of the
 * server's own, the initialize answer).
 * @throws {Error} for a line that is not a JSON object, an error answer, or a usage answer without a result object.
 */
function usageAnswerIn(line) {
  if (line.trim() === '') return null;
  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    throw new Error('codex app-server sent a line that is not JSON', { cause: error });
  }
  if (!isObject(message)) throw new Error('codex app-server sent a message that is not an object');
  if ('method' in message) return null;
  if (message.id === INITIALIZE_ID && message.error !== undefined) throw new Error(`initialize failed: ${errorText(message.error)}`);
  if (message.id !== USAGE_ID) return null;
  if (message.error !== undefined) throw new Error(`account/rateLimits/read failed: ${errorText(message.error)}`);
  if (!isObject(message.result)) throw new Error('account/rateLimits/read sent no result');
  return message.result;
}

/** Sends the three requests and resolves with the usage result; rejects on an error answer, a bad stream or an early end. */
function usageAnswer(child) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    child.once('error', reject);
    child.stdin.once('error', reject);
    child.once('close', (code, signal) => reject(new Error(`codex app-server ended (${signal ?? `exit ${code}`}) before it answered`)));
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_ANSWER_BYTES) reject(new Error(`codex app-server sent over ${MAX_ANSWER_BYTES} bytes without the answer`));
    });
    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const result = usageAnswerIn(line);
        if (result !== null) resolve(result);
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.write(REQUEST_TEXT);
  });
}

/**
 * Reads the live usage of the Codex login: starts `codex app-server` (no other argument), asks `account/rateLimits/read`, then
 * ends the app-server's whole process tree, also after a deadline or an error.
 * @param {{env: object, timeoutMs?: number, platform?: string}} options `env` the caller's environment (reduced by codexEnv).
 * @returns {Promise<object>} the GetAccountRateLimitsResponse, unchecked (limitVerdict checks it).
 * @throws {Error} (as a rejection) on the deadline, an error answer, a non-JSON stream, an early exit or a spawn error.
 */
export async function readUsage({ env, timeoutMs = USAGE_TIMEOUT_MS, platform = process.platform }) {
  const launch = codexLaunch(platform, ['app-server']);
  const child = spawn(launch.command, launch.args, {
    env: codexEnv(env), shell: launch.shell, detached: platform !== 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  let timer;
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`codex app-server did not answer within ${timeoutMs / SECOND_MS} s`)), timeoutMs);
  });
  try {
    return await Promise.race([usageAnswer(child), deadline]);
  } finally {
    clearTimeout(timer);
    child.stdin.destroy();
    if (child.pid !== undefined) await endProcessTree(child, { platform });
  }
}

/** A window's name from its length: `5-hour`, `weekly`, `<n>-minute`, or `unknown-length`. */
function windowName(minutes) {
  if (WINDOW_NAMES.has(minutes)) return WINDOW_NAMES.get(minutes);
  return Number.isSafeInteger(minutes) && minutes > 0 ? `${minutes}-minute` : 'unknown-length';
}

/** The local day and clock of a reset (unix seconds), or `unknown` when there is no valid time. */
function resetText(resetsAt) {
  const ms = resetsAt === null ? Number.NaN : resetsAt * SECOND_MS;
  if (Number.isNaN(new Date(ms).getTime())) return 'unknown';
  const zone = systemTimeZone();
  return `${dayText(ms, zone)} ${clockText(ms, zone)}`;
}

/** One reported window as `{name, percent, resets}`, or null when it has no finite usedPercent. A past reset counts as 0%. */
function usageWindow(window, nowSec) {
  if (!isObject(window) || !Number.isFinite(window.usedPercent)) return null;
  const resetsAt = Number.isFinite(window.resetsAt) ? window.resetsAt : null;
  const percent = resetsAt !== null && resetsAt <= nowSec ? 0 : window.usedPercent;
  return { name: windowName(window.windowDurationMins), percent, resets: resetText(resetsAt) };
}

const notReady = (why) => ({ ready: false, why, worst: null });

/**
 * Whether a Codex run may start, from a usage answer (pure apart from reading the system time zone for the reset text).
 * The bucket is the `codex` one of `rateLimitsByLimitId`, else the single-bucket `rateLimits`.
 * @param {unknown} response the GetAccountRateLimitsResponse from readUsage.
 * @param {number} stopAt the stop line in percent (STOP_AT_PERCENT).
 * @param {number} nowSec now, in unix seconds.
 * @returns {{ready: boolean, why: string | null, worst: {name: string, percent: number, resets: string} | null}} `why` is
 *   null when ready; `worst` is the most-used window when every window was read, else null.
 */
export function limitVerdict(response, stopAt, nowSec) {
  if (!isObject(response)) return notReady('usage read failed: the answer is not an object');
  if (response.ordinaryUsageAllowed === false) return notReady('OpenAI reports included usage not allowed');
  // Null means the server could not say: the schema tells clients not to infer it from the percentages.
  if (response.ordinaryUsageAllowed !== true) return notReady('OpenAI did not say whether included usage is allowed');
  const bucket = response.rateLimitsByLimitId?.codex ?? response.rateLimits;
  if (!isObject(bucket)) return notReady('usage read failed: the answer has no rateLimits');
  if (bucket.spendControlReached === true) return notReady('spend control reached');
  if (bucket.rateLimitReachedType != null) {
    const type = REACHED_TYPE.test(String(bucket.rateLimitReachedType)) ? bucket.rateLimitReachedType : 'an unknown kind';
    return notReady(`OpenAI reports a reached limit (${type})`);
  }
  const reported = [bucket.primary, bucket.secondary].filter((window) => window != null);
  if (reported.length === 0) return notReady('no usage window reported');
  const windows = reported.map((window) => usageWindow(window, nowSec));
  if (windows.includes(null)) return notReady('usage read failed: a usage window has no numeric usedPercent');
  const worst = windows.reduce((most, window) => (window.percent > most.percent ? window : most));
  if (worst.percent >= stopAt) {
    return { ready: false, why: `limit: ${worst.name} ${worst.percent}% used, stops at ${stopAt}%, resets ${worst.resets}`, worst };
  }
  return { ready: true, why: null, worst };
}
