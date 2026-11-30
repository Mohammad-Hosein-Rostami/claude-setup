// Purpose: the render inputs of one `batch` state, and whether an earlier run's result for that state can be reused (`run --reuse`).
// A state's inputs are its key (sha256 of the normalised state, ui-check's own lib/ and commands/ source, the renderer, the comparator,
// the rule, the viewing conditions, the settle setting and the Figma baseline, spec, meta and map files) plus what its pages loaded:
// every finished request (method, URL, status, sha256 of the body, request headers), failed or unfinished requests, websockets,
// service workers and requests that are not the state's own.
// Exports: inputsCollector, toolSha, figmaSha, inputsKey, replay, replayedOf, reuseVerdict, reusedRecords.
// Invariants: inputs.json never holds a `cookie` or `authorization` value (a request that sent one beyond the state's own cookies makes
// the state not reusable); the collector records only requests to the state's own http(s) origin (the caller filters again before a
// replay) and replay sends only GET requests; a state with no recorded request (a file: page, a collector that was never attached)
// never reuses; a reused state's records point only into the new run folder, and the earlier run folder is only read.
// Pure apart from the listed I/O: Playwright listeners, file reads (toolSha, figmaSha), fetch (replay), the folder copy (reusedRecords).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { makeLimiter, stateKey } from './batch-schedule.mjs';
import { CACHE_FILES } from './cache.mjs';
import { CLOCK_MARKER, clockProbe, clockReadOf } from './clock-probe.mjs';

const SECRET_HEADERS = ['cookie', 'authorization'];
// Response headers left out of headersSha: `date` is each response's own clock; `connection`, `keep-alive` and `transfer-encoding` belong to
// the connection and never reach the page; `set-cookie` is handled on its own (cookiesSet).
const UNKEYED_RESPONSE_HEADERS = ['date', 'connection', 'keep-alive', 'transfer-encoding', 'set-cookie'];
// A data: or blob: URL's bytes come from the document or a script whose body is already recorded, so it is no input of its own.
const SKIPPED_SCHEMES = ['data:', 'blob:'];
const OWN_PROTOCOLS = ['http:', 'https:'];
const REPLAY_CONCURRENCY = 8;
const REPLAY_TIMEOUT_MS = 10_000; // one replayed request, its body included
const MISSING = 'missing';
const TOOL_DIR = path.dirname(import.meta.dirname); // ui-check's folder (this file is in its lib/)
const TOOL_FOLDERS = ['lib', 'commands'];
const DIFFERING = Object.freeze({ error: 'replays of one url differ' });
const NOTHING_RECORDED = Object.freeze({ requests: [], failed: 0, sockets: [], serviceWorkers: 0, foreign: [] });

const hashHex = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const isSkipped = (url) => SKIPPED_SCHEMES.some((scheme) => url.startsWith(scheme));
const withoutQuery = (url) => url.split(/[?#]/, 1)[0];
const withoutSecrets = (headers) => Object.fromEntries(Object.entries(headers).filter(([name]) => !SECRET_HEADERS.includes(name)));
const withoutIndex = ({ index, ...rest }) => rest;
const sameValue = (a, b) => (a ?? null) === (b ?? null);
const refused = (why) => ({ reuse: false, why });

/** Code-unit order, the same on every machine (localeCompare follows the machine's locale). */
function compareText(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** True for an http(s) URL of `origin` (a file: state's origin is 'null', so none of its requests is its own). */
function isOwn(url, origin) {
  const parsed = new URL(url);
  return OWN_PROTOCOLS.includes(parsed.protocol) && parsed.origin === origin;
}

/** True when a request sent no cookie, or exactly the state's own cookies (compared as sets of `name=value`). */
function hasOnlyOwnCookies(header, ownCookies) {
  if (header === undefined) return true;
  const sent = header.split('; ').sort();
  return sent.length === ownCookies.length && sent.every((pair, i) => pair === ownCookies[i]);
}

/**
 * sha256 (hex) of the response headers that can change a render (Content-Type, Content-Security-Policy, Link ...), so a replay with the same
 * body but other headers is seen as changed.
 * @param {Record<string, string>} headers a Playwright allHeaders() object, or a fetch Headers object as plain entries
 * @returns {string} the hash of the JSON of `[name, value]` pairs, names lowercased and in code-unit order, UNKEYED_RESPONSE_HEADERS left out
 */
function headersShaOf(headers) {
  const pairs = Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]).filter(([name]) => !UNKEYED_RESPONSE_HEADERS.includes(name));
  return hashHex(JSON.stringify(pairs.sort(([a], [b]) => compareText(a, b))));
}

/**
 * Read one finished request into `seen`: an own request with its status and the hashes of its body and response headers, or the URL of a
 * request that is not the state's own. An own response that sets a cookie also adds its URL to `seen.cookiesSet`; the cookie is never kept.
 */
async function recordFinished(request, seen, { origin, ownCookies }) {
  const response = await request.response();
  const headers = await request.allHeaders();
  if (!isOwn(request.url(), origin) || headers.authorization !== undefined || !hasOnlyOwnCookies(headers.cookie, ownCookies)) {
    seen.foreign.push(request.url());
    return;
  }
  if (response === null) {
    seen.failed += 1;
    return;
  }
  const body = await response.body();
  const responseHeaders = await response.allHeaders();
  // A cookie the server sets can change what later requests get, and a replay never sees it: the state renders.
  if (responseHeaders['set-cookie'] !== undefined) seen.cookiesSet.add(request.url());
  // `cookie: true` tells the replay to send the state's own cookies: without them it could miss a cookie-dependent change. The value is never stored.
  const cookie = headers.cookie === undefined ? {} : { cookie: true };
  seen.requests.push({
    method: request.method(), url: request.url(), status: response.status(), sha256: hashHex(body), headers: withoutSecrets(headers),
    headersSha: headersShaOf(responseHeaders), ...cookie,
  });
}

/** Record what one page does beyond its requests: its websockets, its web workers and the clock probe's console lines. */
function watchPage(page, seen) {
  page.on('websocket', (socket) => seen.sockets.push(withoutQuery(socket.url())));
  page.on('console', (message) => {
    const api = clockReadOf(message.text());
    if (api !== null) seen.clockReads.add(api);
  });
  page.on('worker', () => { seen.workers += 1; });
}

/**
 * Collect the render inputs of one state from every browser context its parts open (its compare and responsive parts share one collector).
 * @param {{origin: string, stateCookies?: {name: string, value: string}[]}} state origin = the origin of the state's URL; stateCookies = the cookies the state sets
 * @returns {{attach: (context: object) => Promise<void>, done: () => Promise<{requests: object[], failed: number, sockets: string[], serviceWorkers: number,
 *   foreign: string[], clockReads: string[], workers: number, cookiesSet: string[]}>}} attach = await right after a context is made, before its
 *   first page: it adds the listeners, then the clock probe (lib/clock-probe.mjs) as an init script, and rejects when that cannot be added;
 *   done = call once every context of the state is closed; clockReads = the APIs the probe reported, cookiesSet = the URLs whose response
 *   set a cookie (both sorted, unique); workers = web workers started
 */
export function inputsCollector({ origin, stateCookies = [] }) {
  const own = { origin, ownCookies: stateCookies.map((c) => `${c.name}=${c.value}`).sort() };
  const seen = { open: new Set(), pending: [], requests: [], foreign: [], sockets: [], failed: 0, serviceWorkers: 0, clockReads: new Set(), workers: 0, cookiesSet: new Set() };
  const attach = async (context) => {
    context.on('request', (request) => { if (!isSkipped(request.url())) seen.open.add(request); });
    context.on('requestfinished', (request) => {
      if (isSkipped(request.url())) return;
      seen.open.delete(request);
      // A body that cannot be read (a redirect, a context closed mid-read) is an input we cannot prove unchanged, so the state renders:
      // it is counted, never hidden.
      seen.pending.push(recordFinished(request, seen, own).catch(() => { seen.failed += 1; }));
    });
    context.on('requestfailed', (request) => {
      if (isSkipped(request.url())) return;
      seen.open.delete(request);
      seen.failed += 1;
    });
    context.on('page', (page) => watchPage(page, seen));
    // Counted on the event, not with context.serviceWorkers() in done(): done() runs after every context of the state is closed
    // (auditWidth and guarded close them), when that list is gone.
    context.on('serviceworker', () => { seen.serviceWorkers += 1; });
    await context.addInitScript(clockProbe, CLOCK_MARKER); // last: every listener is in place before the only wait
  };
  const done = async () => {
    await Promise.all(seen.pending);
    return {
      requests: seen.requests.toSorted((a, b) => compareText(`${a.method} ${a.url}`, `${b.method} ${b.url}`)),
      // A request that started and never finished or failed (a stream still open at capture) may have painted: counted as failed.
      failed: seen.failed + seen.open.size,
      sockets: [...new Set(seen.sockets)].sort(),
      serviceWorkers: seen.serviceWorkers,
      foreign: [...new Set(seen.foreign)].sort(),
      clockReads: [...seen.clockReads].sort(),
      workers: seen.workers,
      cookiesSet: [...seen.cookiesSet].sort(),
    };
  };
  return { attach, done };
}

/** sha256 (hex) of ui-check's own source: every `*.mjs` file of its `lib/` and `commands/`, named `lib/x.mjs`, in name order. */
export function toolSha() {
  const names = TOOL_FOLDERS.flatMap((folder) => fs.readdirSync(path.join(TOOL_DIR, folder)).filter((name) => name.endsWith('.mjs')).map((name) => `${folder}/${name}`));
  const hash = crypto.createHash('sha256');
  for (const name of names.sort()) hash.update(name).update('\0').update(fs.readFileSync(path.join(TOOL_DIR, name))).update('\0');
  return hash.digest('hex');
}

/** A file's bytes, or the text `missing` when a file-system error (ENOENT, EACCES ...) stops the read; any other error is thrown. */
function bytesOrMissing(file) {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if (typeof error.code === 'string') return MISSING;
    throw error;
  }
}

/**
 * sha256 (hex) of the Figma files a state's compare reads: baseline.png, spec.json and meta.json of its cache, then its map file when set.
 * @param {object} state normalised state
 * @returns {string} '' for a state without `figma`; a file that cannot be read counts as the text `missing` (the compare then fails on it,
 *   so no inputs.json is written for that run)
 * @throws any error that is not a file-system error
 */
export function figmaSha(state) {
  if (!state.figma) return '';
  const files = CACHE_FILES.map((name) => ({ name, file: path.join(state.figma.cache, name) }));
  if (state.figma.map) files.push({ name: state.figma.map, file: state.figma.map });
  const hash = crypto.createHash('sha256');
  for (const { name, file } of files) hash.update(name).update('\0').update(bytesOrMissing(file)).update('\0');
  return hash.digest('hex');
}

/** A copy with object keys sorted at every depth (arrays keep their order), so equal data always gives the same JSON text. */
function sortedKeys(value) {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((name) => [name, sortedKeys(value[name])]));
}

/**
 * The key of a state's render: sha256 (hex) of the canonical JSON of everything apart from the page's requests that decides its records.
 * @param {{state?: object, toolSha?: string, renderer?: object, comparator?: object, rule?: string, conditions?: object|null, settle?: unknown, figmaSha?: string}} parts
 *   state = the normalised state, its `index` left out (a state that moves in the states file keeps its key); settle = the settle setting,
 *   when batch has one; a field left out counts as null, and undefined object values are dropped as JSON.stringify drops them
 * @returns {string}
 */
export function inputsKey({ state, toolSha, renderer, comparator, rule, conditions, settle, figmaSha }) {
  const fields = {
    state: state ? withoutIndex(state) : null, toolSha: toolSha ?? null, renderer: renderer ?? null, comparator: comparator ?? null,
    rule: rule ?? null, conditions: conditions ?? null, settle: settle ?? null, figmaSha: figmaSha ?? null,
  };
  return hashHex(JSON.stringify(sortedKeys(fields)));
}

/** The identity of one replay: method, URL and the headers in name order. */
const replayKey = (request) => JSON.stringify([request.method, request.url, Object.entries(request.headers).sort(([a], [b]) => compareText(a, b))]);

/** Send one recorded request again; `redirect: 'manual'` gives a 3xx its own status, never the body of the page it points to. */
async function replayOne(request, timeoutMs) {
  if (request.method !== 'GET') return { error: `not replayed: ${request.method}` };
  try {
    const response = await fetch(request.url, { method: 'GET', headers: request.headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    return { status: response.status, sha256: hashHex(Buffer.from(await response.arrayBuffer())) };
  } catch (error) {
    // A refused, timed-out or invalid request proves nothing unchanged: it is kept as an error, so the state renders.
    return { error: error.message };
  }
}

/**
 * Send the recorded requests again and hash each body: one fetch per unique method, URL and headers (two states that send other headers,
 * such as Accept-Language per locale, can get other bodies, so one replay never stands for both).
 * @param {{method: string, url: string, headers: Record<string, string>}[]} requests
 * @param {{concurrency?: number, timeoutMs?: number}} [limits] fetches at once; ms per fetch, its body included
 * @returns {Promise<Map<string, {status: number, sha256: string}|{error: string}>>} keyed by the replay identity; only GET is ever sent,
 *   any other method gets `{error: 'not replayed: <METHOD>'}`
 */
export async function replay(requests, { concurrency = REPLAY_CONCURRENCY, timeoutMs = REPLAY_TIMEOUT_MS } = {}) {
  const unique = new Map(requests.map((request) => [replayKey(request), request]));
  const limit = makeLimiter(concurrency);
  const results = new Map();
  await Promise.all([...unique].map(async ([key, request]) => {
    results.set(key, await limit(() => replayOne(request, timeoutMs)));
  }));
  return results;
}

const isSameResult = (a, b) => ['status', 'sha256', 'error'].every((field) => sameValue(a[field], b[field]));

/**
 * The replay results of one state's requests, keyed `<METHOD> <url>` (one space) as reuseVerdict reads them.
 * @param {object[]} requests the state's requests, the same objects given to replay
 * @param {Map<string, object>} results what replay returned
 * @returns {Map<string, object>} two requests of one URL whose replays differ give `{error: 'replays of one url differ'}`, so a recorded
 *   copy is only reused when every replay of that URL agrees
 */
export function replayedOf(requests, results) {
  const replayed = new Map();
  for (const request of requests) {
    const name = `${request.method} ${request.url}`;
    const result = results.get(replayKey(request));
    replayed.set(name, replayed.has(name) && !isSameResult(replayed.get(name), result) ? DIFFERING : result);
  }
  return replayed;
}

/** The first recorded fact that makes the state render whatever the replay says, or null. */
function recordedWhy({ requests, failed, sockets, serviceWorkers, foreign }, devSockets) {
  const notGet = requests.find((request) => request.method !== 'GET');
  if (notGet) return `${notGet.method} ${notGet.url}`;
  if (foreign.length > 0) return `outside request ${foreign[0]}`;
  if (failed > 0) return 'a request failed';
  const live = sockets.find((url) => !devSockets.some((entry) => url.includes(entry)));
  if (live !== undefined) return `websocket ${live}`;
  if (serviceWorkers > 0) return 'service worker';
  return null;
}

/** `changed <url>` for the first request whose replay is missing, failed, or gave another status or body; else null. */
function changedWhy(requests, replayed) {
  const changed = requests.find((request) => {
    const now = replayed.get(`${request.method} ${request.url}`);
    return now === undefined || 'error' in now || !sameValue(now.status, request.status) || !sameValue(now.sha256, request.sha256);
  });
  return changed ? `changed ${changed.url}` : null;
}

/**
 * Whether a state can reuse its earlier run's result; the first reason found, in this order, makes it render.
 * @param {{prev: {key: string, inputs?: object}|null, key: string, replayed: Map<string, object>, devSockets?: string[]}} facts prev = the
 *   earlier inputs.json (a field missing in its `inputs` counts as nothing recorded); replayed = replayedOf for this state;
 *   devSockets = parts of a dev server's reload socket URL, the only websockets that do not stop a reuse
 * @returns {{reuse: boolean, why: string}} why = what makes the state render, or 'unchanged'
 */
export function reuseVerdict({ prev, key, replayed, devSockets = [] }) {
  if (!prev) return refused('no earlier inputs');
  if (prev.key !== key) return refused('state, tool, renderer or design changed');
  const recorded = { ...NOTHING_RECORDED, ...prev.inputs };
  // An http(s) render always records its document request: none means a file: page or a collector that was never attached.
  if (recorded.requests.length === 0) return refused('no recorded requests');
  const why = recordedWhy(recorded, devSockets) ?? changedWhy(recorded.requests, replayed);
  return why === null ? { reuse: true, why: 'unchanged' } : refused(why);
}

/** True when `file` is `dir` or inside it; anything but a string is not. */
const isInside = (dir, file) => typeof file === 'string' && (file === dir || file.startsWith(dir + path.sep));

/**
 * Copy a reused state's folder from the earlier run into this run, and point the state's earlier records at the copy.
 * @param {{state: object, oldRecords: object[], oldDir: string, newDir: string, from: string}} reuse oldRecords = the earlier results.json;
 *   oldDir, newDir = the state's folder in the earlier run and in this run's --out; from = the earlier run folder (stored as `reused`)
 * @returns {object[]|null} null when no earlier record belongs to the state (same surface, state and locale, and evidence inside oldDir, which
 *   keeps a diagnostic state with the same names apart); else those records with evidence, capture, images.actual and images.diff moved
 *   into newDir when they were inside oldDir (images.baseline points into the Figma cache and stays)
 */
export function reusedRecords({ state, oldRecords, oldDir, newDir, from }) {
  const own = oldRecords.filter((r) => stateKey(r) === stateKey(state) && isInside(oldDir, r.evidence));
  if (own.length === 0) return null;
  fs.rmSync(newDir, { recursive: true, force: true }); // inside this run's own --out: run.mjs refuses a --reuse equal to --out before anything is deleted
  fs.cpSync(oldDir, newDir, { recursive: true });
  const moved = (file) => (isInside(oldDir, file) ? path.join(newDir, path.relative(oldDir, file)) : file);
  return own.map((r) => ({
    ...r,
    evidence: moved(r.evidence),
    ...(r.capture === undefined ? {} : { capture: moved(r.capture) }),
    ...(r.images ? { images: { ...r.images, actual: moved(r.images.actual), diff: moved(r.images.diff) } } : {}),
    reused: from,
  }));
}
