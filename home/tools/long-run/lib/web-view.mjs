// Purpose: `long-run view`: a small web server on 127.0.0.1 that serves one page (web/), the runs as JSON (runsData()), a
//   step's last readable log lines (`/api/log`) and the owner's control actions (`POST /api/control`: answer, tell, approve,
//   pause, stop, resume, through the same functions as the CLI), and starts the default browser at it with a per-launch key.
// Exports: VIEW_PORT_DEFAULT, LOG_TAIL_MAX, startViewServer, openBrowser, viewCommand.
// Invariants: binds 127.0.0.1 only; answers GET and HEAD, and POST on `/api/control` only (405 else); a Host header other than
//   127.0.0.1:<port> or localhost:<port> gets 403, so a DNS-rebinding page cannot read the runs; the three page files are read
//   once at start from a fixed name map, so no URL path reaches the file system; `/api/log` reaches a log only through a run id
//   that openRun accepts, a step or item of that run's job (findUnit) and the log name its journal records; no CORS header and
//   a strict CSP on every answer; GET and HEAD read only (runsData and the log) and never touch a run's driver, lock or
//   checkpoint database. A control action runs only after every check, in this order: a launch key is set (403, controls off),
//   `Origin` is this server (403), media type application/json (415), `X-Long-Run-Key` equals the key by timingSafeEqual (403),
//   a body of at most BODY_MAX_BYTES (413) within BODY_READ_MS (408), JSON of CONTROL_REQUEST (400); only `now` becomes a flag,
//   so a request never names a file or runs a driver in this process (a resume starts a detached driver, as from the CLI).
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { z } from 'zod';
import { NotFound, Refusal, UsageError, openRun } from './cli-common.mjs';
import { answerCommand, approveCommand, pauseOrStop, tellCommand } from './cli-control.mjs';
import { resumeCommand } from './cli-run.mjs';
import { JobError, findUnit } from './job.mjs';
import { clean } from './live.mjs';
import { AccountRefusal } from './run-account.mjs';
import { RunBusy, readJournal, readRunJob } from './run-store.mjs';
import { readableLines } from './watch.mjs';
import { runsData } from './web-data.mjs';

/** The port `view` listens on without --port. */
export const VIEW_PORT_DEFAULT = 4790;
const LOOPBACK = '127.0.0.1';
const MAX_PORT = 65535;
const WEB_DIR = new URL('./web/', import.meta.url);
// URL path -> [file in web/, content type]. Only these paths serve a file.
const PAGE_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/view.js': ['view.js', 'text/javascript; charset=utf-8'],
  '/view.css': ['view.css', 'text/css; charset=utf-8'],
};
const RUNS_PATH = '/api/runs';
const LOG_PATH = '/api/log';
/** `/api/log` returns at most this many lines; LOG_TAIL_SHOWN without `tail`. */
export const LOG_TAIL_MAX = 200;
const LOG_TAIL_SHOWN = 40;
const JSON_TYPE = 'application/json; charset=utf-8';
const TEXT_TYPE = 'text/plain; charset=utf-8';
const READ_METHODS = new Set(['GET', 'HEAD']);
const CONTROL_PATH = '/api/control';
// A control request is a few short fields: 16 KB holds a tell of TELL_MAX_BYTES (8 KB) with JSON escapes to spare.
const BODY_MAX_BYTES = 16 * 1024;
const BODY_READ_MS = 10 * 1000;
// The header that carries the launch key; a custom header also forces a CORS preflight, which gets no CORS answer here.
const KEY_HEADER = 'x-long-run-key';
const KEY_BYTES = 32;
// Each action and the CLI function it runs, with the CLI context controlAnswer builds from the request.
const CONTROL_ACTIONS = {
  answer: answerCommand,
  tell: ({ now, ...context }) => tellCommand({ ...context, flags: { now } }),
  approve: approveCommand,
  pause: (context) => pauseOrStop('pause', context),
  stop: (context) => pauseOrStop('stop', context),
  resume: resumeCommand,
};
const CONTROL_REQUEST = z.strictObject({ action: z.enum(Object.keys(CONTROL_ACTIONS)), run: z.string().min(1), step: z.string().min(1).optional(), text: z.string().optional(), now: z.boolean().optional() });
const CONTROL_SHAPE = `a control request is JSON {action, run, step?, text?, now?} with action one of ${Object.keys(CONTROL_ACTIONS).join(', ')}`;
const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
// The command that opens a URL in the default browser; any other platform uses xdg-open.
const BROWSER_COMMANDS = { darwin: 'open', win32: 'explorer.exe' };

function send(response, status, type, body) {
  response.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type });
  response.end(body); // Node sends no body for HEAD
}

/** `tail` of `/api/log`: a whole number from 1 to LOG_TAIL_MAX, LOG_TAIL_SHOWN when absent, null for anything else. */
function tailOf(value) {
  if (value === null) return LOG_TAIL_SHOWN;
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > LOG_TAIL_MAX) return null;
  return Number(value);
}

/** The run `/api/log` names, or null: openRun throws only UsageError (no id) and NotFound, and both mean no such run here. */
function runOf(root, runId) {
  try {
    return openRun(root, runId);
  } catch (error) {
    if (error instanceof UsageError || error instanceof NotFound) return null;
    throw error;
  }
}

/**
 * The answer of `/api/log?run=<id>&step=<id>&tail=<n>`: the last `tail` readable lines (watch.mjs) of the step's or item's last
 * start, each cleaned with clean(), as `{ lines }`; an empty list before its first start. Only the last start's log is read,
 * whole (at most 50 MB, the log cap); a half-written last line waits for the next poll.
 * @returns {{status: number, body: object}} 200 `{ lines }`, 400 for a bad `tail`, 404 for an unknown run or step (a group too:
 *   it has no log of its own), each error as `{ error }`.
 */
function logAnswer(root, query) {
  const tail = tailOf(query.get('tail'));
  if (tail === null) return { status: 400, body: { error: `tail takes a whole number from 1 to ${LOG_TAIL_MAX}` } };
  const paths = runOf(root, query.get('run'));
  if (!paths) return { status: 404, body: { error: 'no such run' } };
  const unit = findUnit(readRunJob(paths), query.get('step')); // null for a missing step: no job id is null
  if (!unit || unit.kind === 'group') return { status: 404, body: { error: 'no such step or item in this run' } };
  const log = readJournal(paths, unit.id)?.startsLog?.at(-1)?.log;
  const file = log ? join(paths.dir, log) : null;
  if (!file || !existsSync(file)) return { status: 200, body: { lines: [] } };
  const text = readFileSync(file, 'utf8');
  const lines = readableLines(text.slice(0, text.lastIndexOf('\n') + 1));
  return { status: 200, body: { lines: lines.slice(-tail).map(clean) } };
}

/** One answer of a JSON route; an error the route throws is a 500 the page shows, and the server keeps running. */
function sendJson(response, route) {
  try {
    const { status, body } = route();
    return send(response, status, JSON_TYPE, JSON.stringify(body));
  } catch (error) {
    return send(response, 500, JSON_TYPE, JSON.stringify({ error: clean(error.message) }));
  }
}

/** Whether `given` (the request's key header, maybe absent) is the launch key, compared in constant time. */
function keyMatches(given, key) {
  const givenBytes = Buffer.from(given ?? '');
  const keyBytes = Buffer.from(key);
  return givenBytes.length === keyBytes.length && timingSafeEqual(givenBytes, keyBytes);
}

/** Why a control request is refused before its body is read, as `{ status, body }`, or null when it may go on. */
function headerRefusal(request, { key, port }) {
  const refuse = (status, error) => ({ status, body: { error } });
  if (!key) return refuse(403, 'controls are off: start the page with long-run view');
  if (request.headers.origin !== `http://${LOOPBACK}:${port}` && request.headers.origin !== `http://localhost:${port}`) return refuse(403, 'forbidden origin');
  const mediaType = (request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') return refuse(415, 'a control request is sent as application/json');
  if (!keyMatches(request.headers[KEY_HEADER], key)) return refuse(403, 'wrong or missing key: open the page from long-run view');
  return null;
}

/**
 * The body of a control request, at most BODY_MAX_BYTES (a larger Content-Length is not read) within BODY_READ_MS; never rejects.
 * @returns {Promise<{text: string} | {status: number, error: string}>} the body as text, or the answer that refuses it.
 */
function readBody(request) {
  const tooLarge = { status: 413, error: `a control request is at most ${BODY_MAX_BYTES} bytes` };
  if (Number(request.headers['content-length']) > BODY_MAX_BYTES) return Promise.resolve(tooLarge);
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    const settle = (result) => {
      clearTimeout(timer);
      request.off('data', onData); // later chunks are dropped: the answer closes the connection (sendControl)
      resolve(result);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > BODY_MAX_BYTES) settle(tooLarge);
      else chunks.push(chunk);
    };
    const timer = setTimeout(() => settle({ status: 408, error: `the request body did not arrive within ${BODY_READ_MS / 1000} s` }), BODY_READ_MS);
    request.on('data', onData);
    request.on('end', () => settle({ text: Buffer.concat(chunks).toString('utf8') }));
    request.on('error', () => settle({ status: 400, error: 'the request body broke off' }));
  });
}

/** The checked control request in `text`, or null for text that is not JSON of CONTROL_REQUEST. */
function parseControl(text) {
  try {
    const parsed = CONTROL_REQUEST.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null; // not JSON: the caller answers 400
  }
}

// The HTTP status of each CLI error kind a control action throws; anything else is 500 (statusOf).
const ERROR_STATUSES = [[UsageError, 400], [NotFound, 404], [RunBusy, 409], [Refusal, 409], [AccountRefusal, 409], [JobError, 409]];
const statusOf = (error) => ERROR_STATUSES.find(([kind]) => error instanceof kind)?.[1] ?? 500;

/**
 * The answer of `POST /api/control`: the checks, then the action's CLI function with the lines it writes collected.
 * @returns {Promise<{status: number, body: object}>} 200 `{ ok: true, lines }`, or a check's refusal as `{ error }`.
 * @throws whatever the CLI function throws (sendControl maps it with statusOf).
 */
async function controlAnswer(request, { key, port, root, env }) {
  const refusal = headerRefusal(request, { key, port });
  if (refusal) return refusal;
  const read = await readBody(request);
  if (read.error) return { status: read.status, body: { error: read.error } };
  const control = parseControl(read.text);
  if (!control) return { status: 400, body: { error: CONTROL_SHAPE } };
  const { action, run, step, text, now } = control;
  const lines = [];
  await CONTROL_ACTIONS[action]({ runId: run, stepId: step, positional: text === undefined ? [] : [text], now, flags: {}, env, root, write: (line) => lines.push(clean(line)) });
  return { status: 200, body: { ok: true, lines } };
}

/** Sends the answer of `POST /api/control`, closing the connection so an unread body (a refusal, a cut-off read) is not drained. */
function sendControl(request, response, options) {
  response.setHeader('Connection', 'close');
  return controlAnswer(request, options)
    .catch((error) => ({ status: statusOf(error), body: { error: clean(error.message) } }))
    .then(({ status, body }) => send(response, status, JSON_TYPE, JSON.stringify(body)));
}

/** One answer: the Host check first, then the control route, then the method, then the fixed read routes. */
function answer({ request, response, port, pages, root, now, key, env }) {
  const host = request.headers.host;
  if (host !== `${LOOPBACK}:${port}` && host !== `localhost:${port}`) return send(response, 403, TEXT_TYPE, 'forbidden host\n');
  const path = request.url.split('?')[0];
  if (request.method === 'POST' && path === CONTROL_PATH) return sendControl(request, response, { key, port, root, env });
  if (!READ_METHODS.has(request.method)) return send(response, 405, TEXT_TYPE, 'only GET and HEAD\n');
  if (path === RUNS_PATH) return sendJson(response, () => ({ status: 200, body: runsData(root, { now: now() }) }));
  if (path === LOG_PATH) return sendJson(response, () => logAnswer(root, new URL(request.url, `http://${host}`).searchParams));
  const page = pages.get(path); // a Map: a path like `__proto__` finds nothing
  if (!page) return send(response, 404, TEXT_TYPE, 'not found\n');
  return send(response, 200, page.type, page.body);
}

/** The page files, read once (a URL path only picks a key of PAGE_FILES). */
function readPages() {
  return new Map(Object.entries(PAGE_FILES).map(([path, [file, type]]) => [path, { type, body: readFileSync(new URL(file, WEB_DIR)) }]));
}

/**
 * Starts the view server on 127.0.0.1.
 * @param {{root: string, port?: number, now?: () => Date, key?: string | null, env?: object}} options `root`: the state
 *   folder; `port`: 0 picks a free one; `key`: the launch key of `POST /api/control` (null: controls off, every POST 403);
 *   `env`: the environment of a control action (a resume's driver gets it).
 * @returns {Promise<{url: string, close: () => Promise<void>}>} `url`: `http://127.0.0.1:<port>/`; `close` ends open
 *   connections too (a browser keeps one open between polls).
 * @throws {Refusal} when the port is in use; any other listen error as it is.
 */
export function startViewServer({ root, port = VIEW_PORT_DEFAULT, now = () => new Date(), key = null, env = process.env }) {
  const pages = readPages();
  const server = createServer((request, response) => answer({ request, response, port: server.address().port, pages, root, now, key, env }));
  return new Promise((resolve, reject) => {
    server.once('error', (error) => {
      if (error.code !== 'EADDRINUSE') return reject(error);
      return reject(new Refusal(`port ${port} is in use (another long-run view? open http://${LOOPBACK}:${port}/); try --port <n>`));
    });
    server.listen({ host: LOOPBACK, port }, () => {
      const close = () => new Promise((done, fail) => {
        server.close((error) => (error ? fail(error) : done()));
        server.closeAllConnections();
      });
      resolve({ url: `http://${LOOPBACK}:${server.address().port}/`, close });
    });
  });
}

/**
 * Opens `url` in the default browser, detached; it never fails the view: the URL is printed already.
 * @param {string} url the page.
 * @param {{platform?: string, spawner?: typeof spawn}} options for tests.
 */
export function openBrowser(url, { platform = process.platform, spawner = spawn } = {}) {
  const child = spawner(BROWSER_COMMANDS[platform] ?? 'xdg-open', [url], { detached: true, stdio: 'ignore' });
  child.on('error', () => {
    // No opener on this machine (say xdg-open on a server): the printed URL opens the page by hand.
  });
  child.unref();
}

/** `--port`: a whole number from 0 to 65535, or VIEW_PORT_DEFAULT when not given. */
function portOf(value) {
  if (value === undefined) return VIEW_PORT_DEFAULT;
  if (!/^\d+$/.test(String(value)) || Number(value) > MAX_PORT) throw new UsageError('--port takes a whole number from 0 to 65535');
  return Number(value);
}

/**
 * `long-run view [<run>] [--port N] [--no-open]`: serves the screen until `signal` aborts (Ctrl-C), then closes the server.
 * Each launch makes a new key for the page's controls and prints the URL that carries it (`?k=`), for `--no-open` too.
 * @param {{positional: string[], flags: object, env: object, root: string, write: (line: string) => void, signal: AbortSignal}} context
 * @returns {Promise<void>} after the server closed.
 * @throws {UsageError} for a bad --port; {NotFound} for an unknown run; {Refusal} for a port in use.
 */
export async function viewCommand({ positional, flags, env, root, write, signal }) {
  const port = portOf(flags.port);
  const runId = positional[0] ? openRun(root, positional[0]).runId : null;
  const key = randomBytes(KEY_BYTES).toString('base64url'); // base64url: no `+`, `/` or `=` to escape in a URL
  const { url, close } = await startViewServer({ root, port, key, env });
  const keyedUrl = `${url}?k=${key}`;
  write(`long-run view at ${keyedUrl} (Ctrl-C ends the view only; the runs go on)`);
  if (!flags['no-open']) openBrowser(runId ? `${keyedUrl}#${runId}` : keyedUrl);
  if (!signal.aborted) await new Promise((resolve) => { signal.addEventListener('abort', resolve, { once: true }); });
  await close();
}
