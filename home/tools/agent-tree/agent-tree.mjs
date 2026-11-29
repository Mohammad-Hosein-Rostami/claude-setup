// The agent-tree tool. `sync` copies each agent's facts from Claude Code's transcripts into its own store file (lib/sync.mjs,
// lib/store.mjs), safe with parallel runs: one session (default CLAUDE_CODE_SESSION_ID), or every session with `--all`.
// Usage: node agent-tree.mjs sync [--session <id> | --all] [--since <ISO>] [--budget-ms <n>] [--skip-temp] [--projects <dir>]
//          [--state-dir <dir>]
//   --since: with --all only, the sessions changed at or after that time; --budget-ms: no new pass starts after it (default
//   20000 for one session, none with --all); --skip-temp: write nothing for a throwaway project (--all always skips them);
//   --projects: default $CLAUDE_CONFIG_DIR/projects, else <home>/.claude/projects; --state-dir: default
//   <home>/.claude/state/agent-tree/v1 (<home>: HOME, else USERPROFILE).
// Output: one line `synced <n> events from <f> files in <s> sessions`, plus ` (more left: run again)` when bytes are left.
// Exit: 0 synced (or a skipped temp project); 1 a problem (stderr `agent-tree: <problem>`, after the counts line when anything
// was synced); 2 usage.
// The environment is read here only; lib/ gets it passed in. No printed text holds transcript text.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { isSessionId } from '../../hooks/lib/session-store.mjs';
import { storeRoot } from './lib/store.mjs';
import { syncAll, syncSession } from './lib/sync.mjs';

const USAGE = 'usage: agent-tree.mjs sync [--session <id> | --all] [--since <ISO>] [--budget-ms <n>] [--skip-temp] [--projects <dir>] [--state-dir <dir>]';
const EXIT = Object.freeze({ ok: 0, problem: 1, usage: 2 });
const SESSION_BUDGET_MS = 20000; // one session: no new pass starts after 20 s (the hook passes the same)
const OPTIONS = {
  session: { type: 'string' },
  all: { type: 'boolean' },
  since: { type: 'string' },
  'budget-ms': { type: 'string' },
  'skip-temp': { type: 'boolean' },
  projects: { type: 'string' },
  'state-dir': { type: 'string' },
};
const POSITIVE_INTEGER = /^[1-9][0-9]{0,15}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/** @returns {{ values: object, positionals: string[] } | null} the parsed arguments, or null for an unknown or incomplete flag */
function parseFlags(argv) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch {
    return null; // parseArgs names the flag in its message; the usage line says the same for every bad argument
  }
}

/** @returns {number | null} the ms of an ISO time, 0 when none is given, null when it is not one */
function sinceMsOf(since) {
  if (since === undefined) return 0;
  const ms = ISO_TIME.test(since) ? Date.parse(since) : Number.NaN;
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
  const parsed = parseFlags(argv);
  if (parsed === null || parsed.positionals.length !== 1 || parsed.positionals[0] !== 'sync') return null;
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

function main(argv, env) {
  const request = syncRequest(argv, env);
  if (request === null) {
    console.error(USAGE);
    return EXIT.usage;
  }
  const { isAll, session, sinceMs, budgetMs, skipTemp, projectsDir, root } = request;
  return report(isAll ? syncAll({ projectsDir, root, sinceMs, budgetMs }) : syncSession({ projectsDir, root, session, budgetMs, skipTemp }));
}

process.exitCode = main(process.argv.slice(2), process.env);
