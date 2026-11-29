// The agent page (temporary: plan agent-tree L1 removes this folder; the store and the agent-tree CLI stay): a read-only web page
// of the agent tree on 127.0.0.1 (lib/server.mjs), fed from the agent-tree store (lib/data.mjs), until Ctrl-C.
// Usage: node agent-page.mjs [--port <n>] [--no-open] [--state-dir <dir>]
//   --port: a whole number from 0 to 65535 (0 picks a free port), default 4791; --no-open: start no browser; --state-dir: default
//   <home>/.claude/state/agent-tree/v1 (<home>: HOME, else USERPROFILE). The page's sync reads $CLAUDE_CONFIG_DIR/projects, else
//   <home>/.claude/projects.
// Output: one line `agent-page at http://127.0.0.1:<port>/ (read-only; Ctrl-C stops it)`; stderr
//   `agent-page: could not start a browser; open <url>` when the browser fails to start (the page keeps running).
// Exit: 0 stopped by Ctrl-C (SIGINT) or SIGTERM; 1 a listen problem (stderr `agent-page: port <n> is in use: pass --port`, or
//   `agent-page: cannot listen on 127.0.0.1:<n>: <code>`); 2 usage.
// The environment is read here only; lib/ gets it passed in.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { storeRoot } from '../agent-tree/lib/store.mjs';
import { openBrowser, startPageServer } from './lib/server.mjs';

const USAGE = 'usage: agent-page.mjs [--port <n>] [--no-open] [--state-dir <dir>]';
const EXIT = Object.freeze({ ok: 0, problem: 1, usage: 2 });
const OPTIONS = { port: { type: 'string' }, 'no-open': { type: 'boolean' }, 'state-dir': { type: 'string' } };
const DEFAULT_PORT = 4791;
const MAX_PORT = 65535;
const WHOLE_NUMBER = /^(?:0|[1-9][0-9]{0,4})$/;
const STOP_SIGNALS = ['SIGINT', 'SIGTERM'];

/** @returns {{ values: object } | null} the parsed arguments, or null for an unknown or incomplete flag or a positional */
function parseFlags(argv) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: false, strict: true });
  } catch {
    return null; // parseArgs names the flag in its message; the usage line says the same for every bad argument
  }
}

/** @returns {number | null} the port (DEFAULT_PORT when not given), null when it is not a whole number from 0 to MAX_PORT */
function portOf(value) {
  if (value === undefined) return DEFAULT_PORT;
  return WHOLE_NUMBER.test(value) && Number(value) <= MAX_PORT ? Number(value) : null;
}

const projectsDirOf = (env) => (env.CLAUDE_CONFIG_DIR
  ? join(env.CLAUDE_CONFIG_DIR, 'projects')
  : join(env.HOME || env.USERPROFILE || homedir(), '.claude', 'projects'));

/** @returns {{ port: number, isOpen: boolean, root: string, projectsDir: string } | null} the request, null for a usage error */
function requestOf(argv, env) {
  const values = parseFlags(argv)?.values;
  const port = portOf(values?.port);
  if (values === undefined || port === null || values['state-dir'] === '') return null;
  return { port, isOpen: values['no-open'] !== true, root: storeRoot(env, values['state-dir']), projectsDir: projectsDirOf(env) };
}

/** Prints the page's line, starts the browser unless --no-open, and stops the server (exit 0) on Ctrl-C or SIGTERM. */
function serve({ url, close }, isOpen) {
  console.log(`agent-page at ${url} (read-only; Ctrl-C stops it)`);
  if (isOpen) openBrowser(url, { onError: () => console.error(`agent-page: could not start a browser; open ${url}`) });
  // close fails only when the server is closed already: the stop is done either way
  const stop = () => close().finally(() => process.exit(EXIT.ok));
  for (const signal of STOP_SIGNALS) process.once(signal, stop);
}

/** @returns {string} the stderr line of a listen error */
function listenProblemOf(error, port) {
  if (error.code === 'EADDRINUSE') return `agent-page: port ${port} is in use: pass --port`;
  return `agent-page: cannot listen on 127.0.0.1:${port}: ${error.code}`;
}

async function main(argv, env) {
  const request = requestOf(argv, env);
  if (request === null) {
    console.error(USAGE);
    return EXIT.usage;
  }
  const { root, projectsDir, port } = request;
  try {
    serve(await startPageServer({ root, projectsDir, port }), request.isOpen);
    return EXIT.ok;
  } catch (error) {
    if (error.syscall !== 'listen') throw error;
    console.error(listenProblemOf(error, port));
    return EXIT.problem;
  }
}

process.exitCode = await main(process.argv.slice(2), process.env);
