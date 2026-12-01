// The agent-tree tool. `sync` copies each agent's facts from Claude Code's transcripts into its own store file (lib/sync.mjs,
// lib/store.mjs), safe with parallel runs: one session (default CLAUDE_CODE_SESSION_ID), or every session with `--all`.
// `tree` and `events` read one session of the store (lib/tree.mjs) and write nothing.
// Usage: node agent-tree.mjs sync [--session <id> | --all] [--since <ISO>] [--budget-ms <n>] [--skip-temp] [--projects <dir>]
//          [--state-dir <dir>]
//        node agent-tree.mjs tree [--session <id>] [--json] [--state-dir <dir>]
//        node agent-tree.mjs events [--session <id>] [--node <id>] [--kind <k>[,<k>]] [--since <ISO>] [--state-dir <dir>]
//   --since: with --all only, the sessions changed at or after that time; --budget-ms: no new pass starts after it (default
//   20000 for one session, none with --all); --skip-temp: write nothing for a throwaway project (--all always skips them);
//   --projects: default $CLAUDE_CONFIG_DIR/projects, else <home>/.claude/projects; --state-dir: default
//   <home>/.claude/state/agent-tree/v1 (<home>: HOME, else USERPROFILE).
//   tree and events: --session defaults to CLAUDE_CODE_SESSION_ID, else the newest session of the store; --node: one agent's file
//   (`main` or an agent id); --kind: store event kinds (EVENT_KINDS); --json: the whole tree on one line.
// Output: sync prints one line `synced <n> events from <f> files in <s> sessions`, plus ` (more left: run again)` when bytes are
//   left; tree prints one line per agent (root first, depth-first), or its JSON; events prints store events as JSON lines.
// Exit: 0 synced (or a skipped temp project) or shown; 1 a problem (stderr `agent-tree: <problem>`, after the counts line when
// anything was synced, after the output for tree and events); 2 usage.
// The environment is read here only; lib/ gets it passed in. `sync` prints no transcript text; `tree` and `events` print store text
// (the tree's names go through cleanText, so no control character reaches the terminal).
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { isSessionId, lstatOrNull } from '../../hooks/lib/session-store.mjs';
import { durationText } from '../board/lib/cells.mjs';
import { cleanText } from '../board/lib/clean-text.mjs';
import { storeRoot } from './lib/store.mjs';
import { syncAll, syncSession } from './lib/sync.mjs';
import { buildTree, msOf, readSessionEvents } from './lib/tree.mjs';

const USAGE = [
  'usage: agent-tree.mjs sync [--session <id> | --all] [--since <ISO>] [--budget-ms <n>] [--skip-temp] [--projects <dir>] [--state-dir <dir>]',
  '       agent-tree.mjs tree [--session <id>] [--json] [--state-dir <dir>]',
  '       agent-tree.mjs events [--session <id>] [--node <id>] [--kind <k>[,<k>]] [--since <ISO>] [--state-dir <dir>]',
].join('\n');
const EXIT = Object.freeze({ ok: 0, problem: 1, usage: 2 });
const SESSION_BUDGET_MS = 20000; // one session: no new pass starts after 20 s (the hook passes the same)
const COMMAND_OPTIONS = {
  sync: {
    session: { type: 'string' },
    all: { type: 'boolean' },
    since: { type: 'string' },
    'budget-ms': { type: 'string' },
    'skip-temp': { type: 'boolean' },
    projects: { type: 'string' },
    'state-dir': { type: 'string' },
  },
  tree: { session: { type: 'string' }, json: { type: 'boolean' }, 'state-dir': { type: 'string' } },
  events: {
    session: { type: 'string' },
    node: { type: 'string' },
    kind: { type: 'string' },
    since: { type: 'string' },
    'state-dir': { type: 'string' },
  },
};
const ALL_OPTIONS = Object.assign({}, ...Object.values(COMMAND_OPTIONS)); // one name has one type in every command
const EVENT_KINDS = ['self', 'start', 'started', 'send', 'sent', 'receive', 'owner', 'notice', 'stop', 'stopped', 'decision', 'report',
  'usage'];
const NODE_ID = /^[A-Za-z0-9]{1,40}$/;
const TREE_LOOK = { ascii: false }; // cleanText reads only `ascii`: names keep non-ASCII characters, no control character is printed
const UNREADABLE_SHOWN = 5;
const MS_PER_MIN = 60000;
const TOKENS_PER_K = 1000;
const SYNC_COMMAND = 'node ~/.claude/tools/agent-tree/agent-tree.mjs sync';
const POSITIVE_INTEGER = /^[1-9][0-9]{0,15}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/** @returns {{ values: object, positionals: string[] } | null} the parsed arguments, or null for an unknown or incomplete flag */
function parseFlags(argv, options, strict) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, strict });
  } catch {
    return null; // parseArgs names the flag in its message; the usage line says the same for every bad argument
  }
}

/** @returns {string | null} the command (the first positional, wherever the flags stand), null when it is none we know */
function commandOf(argv) {
  const command = parseFlags(argv, ALL_OPTIONS, false)?.positionals[0];
  return Object.hasOwn(COMMAND_OPTIONS, command) ? command : null;
}

/** @returns {{ values: object, positionals: string[] } | null} the strict parse of a command's arguments, null for a usage error */
function parsedFor(argv, command) {
  const parsed = parseFlags(argv, COMMAND_OPTIONS[command], true);
  return parsed?.positionals.length === 1 ? parsed : null;
}

/** @returns {boolean} true when the day of a `YYYY-MM-DD...` time exists (Date.parse turns 2026-02-31 into March 3) */
function isRealDay(since) {
  const [year, month, day] = since.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDate() === day;
}

/** @returns {number | null} the ms of an ISO time, 0 when none is given, null when it is not one */
function sinceMsOf(since) {
  if (since === undefined) return 0;
  const ms = ISO_TIME.test(since) && isRealDay(since) ? Date.parse(since) : Number.NaN;
  return Number.isNaN(ms) ? null : ms;
}

/** @returns {number | undefined | null} the budget (default per mode, undefined: no deadline), null when not a positive integer */
function budgetMsOf(budget, isAll) {
  if (budget === undefined) return isAll ? undefined : SESSION_BUDGET_MS;
  return POSITIVE_INTEGER.test(budget) ? Number(budget) : null;
}

const projectsDirOf = (env) => (env.CLAUDE_CONFIG_DIR
  ? join(env.CLAUDE_CONFIG_DIR, 'projects')
  : join(env.HOME || env.USERPROFILE || homedir(), '.claude', 'projects'));

/** @returns {object | null} the sync request of the arguments, or null when they are a usage error */
function syncRequest(argv, env) {
  const parsed = parsedFor(argv, 'sync');
  if (parsed === null) return null;
  const { values } = parsed;
  const isAll = values.all === true;
  const session = values.session ?? env.CLAUDE_CODE_SESSION_ID;
  if (isAll ? values.session !== undefined : values.since !== undefined || !isSessionId(session)) return null;
  if (values.projects === '' || values['state-dir'] === '') return null;
  const sinceMs = sinceMsOf(values.since);
  const budgetMs = budgetMsOf(values['budget-ms'], isAll);
  if (sinceMs === null || budgetMs === null) return null;
  return {
    isAll, session, sinceMs, budgetMs, skipTemp: values['skip-temp'] === true,
    projectsDir: values.projects ?? projectsDirOf(env), root: storeRoot(env, values['state-dir']),
  };
}

/** Prints the result; returns the exit code. */
function report(result) {
  if (result.skipped) {
    console.log('agent-tree: skipped (a temp project)');
    return EXIT.ok;
  }
  const isAnySynced = result.events > 0 || result.files > 0;
  if (result.problem === null || isAnySynced) {
    const more = result.more ? ' (more left: run again)' : '';
    console.log(`synced ${result.events} events from ${result.files} files in ${result.sessions} sessions${more}`);
  }
  if (result.problem === null) return EXIT.ok;
  console.error(`agent-tree: ${result.problem}`);
  return EXIT.problem;
}

/** Prints the usage; returns the exit code. */
function usageError() {
  console.error(USAGE);
  return EXIT.usage;
}

function runSync(argv, env) {
  const request = syncRequest(argv, env);
  if (request === null) return usageError();
  const { isAll, session, sinceMs, budgetMs, skipTemp, projectsDir, root } = request;
  return report(isAll ? syncAll({ projectsDir, root, sinceMs, budgetMs }) : syncSession({ projectsDir, root, session, budgetMs, skipTemp }));
}

/** @returns {{ values: object, session: string | undefined, root: string } | null} the store and session to read, null for a usage error */
function readRequest(argv, env, command) {
  const parsed = parsedFor(argv, command);
  if (parsed === null) return null;
  const { values } = parsed;
  const session = values.session ?? env.CLAUDE_CODE_SESSION_ID;
  if ((session !== undefined && !isSessionId(session)) || values['state-dir'] === '') return null;
  return { values, session, root: storeRoot(env, values['state-dir']) };
}

const isFolder = (path) => lstatOrNull(path)?.isDirectory() === true; // from lstat: a link is no folder

/** @returns {string[] | null} the project folders of the store (sorted); [] for a missing root; null when the root is no folder */
function keyFoldersOf(root) {
  const stat = lstatOrNull(root);
  if (stat === null) return [];
  if (!stat.isDirectory()) return null;
  return readdirSync(root).filter((key) => isSessionId(key) && isFolder(join(root, key))).sort();
}

/** @returns {string | null} the session with the newest cursors file whose folder exists */
function newestSessionOf(root, keys) {
  let newest = { session: null, mtimeMs: -1 };
  for (const key of keys) {
    for (const name of readdirSync(join(root, key))) {
      const session = name.endsWith('.json') ? name.slice(0, -'.json'.length) : '';
      if (!isSessionId(session) || !isFolder(join(root, key, session))) continue;
      const mtimeMs = lstatOrNull(join(root, key, name))?.mtimeMs ?? -1;
      if (mtimeMs > newest.mtimeMs) newest = { session, mtimeMs };
    }
  }
  return newest.session;
}

/** @returns {{ session: string, dir: string } | { problem: string }} the session's store folder, or why there is none */
function locateSession(root, given) {
  try {
    const keys = keyFoldersOf(root);
    if (keys === null) return { problem: `store unusable: ${root}` };
    const session = given ?? newestSessionOf(root, keys);
    if (session === null) return { problem: `no session in the store ${root}; run: ${SYNC_COMMAND} --all` };
    const dir = keys.map((key) => join(root, key, session)).find(isFolder);
    if (dir !== undefined) return { session, dir };
    return { problem: `no session ${session} in the store ${root}; run: ${SYNC_COMMAND} --session ${session}` };
  } catch (error) {
    if (typeof error.code !== 'string') throw error;
    return { problem: `store unusable: ${root}` }; // a file-system error: the store cannot be trusted, never read as empty
  }
}

/** Runs `show` (prints, returns the unreadable authors) on the session of the request; returns the exit code. */
function showSession(request, show) {
  const found = locateSession(request.root, request.session);
  if (found.problem !== undefined) {
    console.error(`agent-tree: ${found.problem}`);
    return EXIT.problem;
  }
  try {
    const unreadable = show(found);
    if (unreadable.length === 0) return EXIT.ok;
    console.error(`agent-tree: ${unreadable.length} store files unreadable: ${unreadable.slice(0, UNREADABLE_SHOWN).join(', ')}`);
  } catch (error) {
    if (typeof error.code !== 'string') throw error;
    console.error(`agent-tree: store unusable: ${found.dir}`); // the session folder could not be listed
  }
  return EXIT.problem;
}

const clean = (text) => cleanText(text, TREE_LOOK);

/** @returns {string} one line of the text tree: the state (then its silence), type, short id, model/effort, description, tokens and age */
function lineOf(node, nowMs) {
  const { input, cacheWrite, output } = node.tokens; // cache reads re-count the same context on every call: left out
  const age = node.lastAt === null ? '?' : durationText((nowMs - msOf(node.lastAt)) / MS_PER_MIN); // null: no record (no main.jsonl)
  const state = node.silentMin >= 1 ? `${node.state}, silent ${node.silentMin} min` : node.state; // null: not open, or no record
  const parts = [
    state, clean(node.type), node.id.slice(0, 8),
    `${clean(node.model ?? '?')}/${clean(node.effort ?? '?')}`, `"${clean(node.description)}"`,
    `${Math.round((input + cacheWrite + output) / TOKENS_PER_K)}k`, age,
  ];
  return `${'  '.repeat(node.depth)}${parts.join(' ')}${node.parentUnknown ? ' (parent unknown)' : ''}`;
}

function runTree(argv, env) {
  const request = readRequest(argv, env, 'tree');
  if (request === null) return usageError();
  return showSession(request, ({ session, dir }) => {
    const nowMs = Date.now();
    const tree = buildTree(dir, { nowMs, session });
    console.log(request.values.json ? JSON.stringify(tree) : [tree.root, ...tree.nodes].map((node) => lineOf(node, nowMs)).join('\n'));
    return tree.unreadable;
  });
}

/** @returns {{ node: string | undefined, kinds: string[] | null, sinceMs: number } | null} the events filter, null for a usage error */
function eventFilterOf({ node, kind, since }) {
  const kinds = kind === undefined ? null : kind.split(',');
  const sinceMs = sinceMsOf(since);
  const isValid = sinceMs !== null && (node === undefined || NODE_ID.test(node)) && (kinds ?? []).every((one) => EVENT_KINDS.includes(one));
  return isValid ? { node, kinds, sinceMs } : null;
}

function runEvents(argv, env) {
  const request = readRequest(argv, env, 'events');
  const filter = request === null ? null : eventFilterOf(request.values);
  if (filter === null) return usageError();
  const isWanted = (author) => filter.node === undefined || author === filter.node;
  return showSession(request, ({ dir }) => {
    const { files, unreadable } = readSessionEvents(dir);
    const lines = [...files].filter(([author]) => isWanted(author)).flatMap(([, events]) => events)
      .filter((event) => (filter.kinds === null || filter.kinds.includes(event.kind)) && msOf(event.at) >= filter.sinceMs)
      .sort((first, second) => msOf(first.at) - msOf(second.at)).map((event) => JSON.stringify(event));
    if (lines.length > 0) console.log(lines.join('\n'));
    return unreadable.filter(isWanted);
  });
}

const RUNNERS = { sync: runSync, tree: runTree, events: runEvents };

function main(argv, env) {
  const command = commandOf(argv);
  return command === null ? usageError() : RUNNERS[command](argv, env);
}

process.exitCode = main(process.argv.slice(2), process.env);
