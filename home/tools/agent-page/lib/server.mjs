// The agent page's web server on 127.0.0.1: the four page files (web/) and the read-only JSON routes of lib/data.mjs, plus the
// start of the default browser at it.
// Exports: startPageServer({ root, projectsDir, port }) -> Promise<{ url, close }>, openBrowser(url, { onError }).
// Invariants (guards as in ADR 0028, sha 348223b9):
// - Binds 127.0.0.1 only; a Host header other than 127.0.0.1:<port> or localhost:<port> (the bound port) gets 403, so a
//   DNS-rebinding page cannot read the tree; then any method but GET and HEAD gets 405.
// - The page files are read once at start from a fixed map, so no URL path reaches the file system; every route is a Map key.
// - Every answer carries SECURITY_HEADERS (a strict CSP, no-store); no CORS header ever.
// - A route that throws answers 500 with a fixed text (no message or stack reaches the page) and the server keeps running.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { sessionsData, treeData } from './data.mjs';

const LOOPBACK = '127.0.0.1';
const WEB_DIR = new URL('../web/', import.meta.url);
// URL path -> [file in web/, content type]. Only these paths serve a file.
const PAGE_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/page.js': ['page.js', 'text/javascript; charset=utf-8'],
  '/filters.js': ['filters.js', 'text/javascript; charset=utf-8'],
  '/page.css': ['page.css', 'text/css; charset=utf-8'],
};
const JSON_TYPE = 'application/json; charset=utf-8';
const TEXT_TYPE = 'text/plain; charset=utf-8';
const READ_METHODS = new Set(['GET', 'HEAD']);
const INTERNAL_ERROR_TEXT = JSON.stringify({ error: 'internal error' });
const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
// The command that opens a URL in the default browser; any other platform uses xdg-open.
const BROWSER_COMMANDS = { darwin: 'open', win32: 'explorer.exe' };

/** @returns {{ status: number, body: object }} the /api/sessions answer; a store problem is 500 `{ error }` */
function sessionsAnswer({ root }) {
  const body = sessionsData(root, { nowMs: Date.now() });
  return body.problem === undefined ? { status: 200, body } : { status: 500, body: { error: body.problem } };
}

/** @returns {{ status: number, body: object }} the /api/tree answer; `searchParams.get` gives the first of a repeated param */
function treeAnswer({ root, projectsDir, url }) {
  const query = new URL(url, `http://${LOOPBACK}`).searchParams;
  return treeData({ root, projectsDir, session: query.get('session'), node: query.get('node'), nowMs: Date.now() });
}

const ROUTES = new Map([['/api/sessions', sessionsAnswer], ['/api/tree', treeAnswer]]);

function send(response, status, type, body) {
  response.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type });
  response.end(body); // Node sends no body for HEAD
}

/** Sends the route's JSON answer; a throw is logged here and answered 500 with a fixed text. */
function sendJson(response, route, request) {
  try {
    const { status, body } = route(request);
    return send(response, status, JSON_TYPE, JSON.stringify(body));
  } catch (error) {
    console.error('agent-page: internal error:', error);
    return send(response, 500, JSON_TYPE, INTERNAL_ERROR_TEXT);
  }
}

/** One answer: the Host check first, then the method, then the fixed routes and page files. */
function answer({ request, response, port, pages, store }) {
  const host = request.headers.host;
  if (host !== `${LOOPBACK}:${port}` && host !== `localhost:${port}`) return send(response, 403, TEXT_TYPE, 'forbidden host\n');
  if (!READ_METHODS.has(request.method)) return send(response, 405, TEXT_TYPE, 'only GET and HEAD\n');
  const path = request.url.split('?')[0];
  const route = ROUTES.get(path);
  if (route !== undefined) return sendJson(response, route, { ...store, url: request.url });
  const page = pages.get(path); // a Map: a path like `__proto__` finds nothing
  if (page === undefined) return send(response, 404, TEXT_TYPE, 'not found\n');
  return send(response, 200, page.type, page.body);
}

/** The page files, read once (a URL path only picks a key of PAGE_FILES). */
function readPages() {
  return new Map(Object.entries(PAGE_FILES).map(([path, [file, type]]) => [path, { type, body: readFileSync(new URL(file, WEB_DIR)) }]));
}

/**
 * Starts the page server on 127.0.0.1.
 * @param {{ root: string, projectsDir: string, port: number }} options the store root, Claude Code's projects folder (for the
 *   page's sync) and the port (0 picks a free one)
 * @returns {Promise<{ url: string, close: () => Promise<void> }>} `url`: `http://127.0.0.1:<port>/`; `close` ends open
 *   connections too (a browser keeps one open between polls)
 * @throws the read error of a missing page file (at once); the listen error as a rejection (its `syscall` is `listen`)
 */
export function startPageServer({ root, projectsDir, port }) {
  const pages = readPages();
  const store = { root, projectsDir };
  const server = createServer((request, response) => answer({ request, response, port: server.address().port, pages, store }));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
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
 * Opens `url` in the default browser, detached and unref'd, so the browser never keeps this process running.
 * @param {string} url the page
 * @param {{ onError: (error: Error) => void }} options onError: the opener could not start (the server keeps running)
 */
export function openBrowser(url, { onError }) {
  const child = spawn(BROWSER_COMMANDS[process.platform] ?? 'xdg-open', [url], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', onError);
  child.unref();
}
