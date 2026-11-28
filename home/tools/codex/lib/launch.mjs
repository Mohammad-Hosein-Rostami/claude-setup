// Purpose: how every `codex` child of the codex tool is started, and the environment it gets.
// Exports: CODEX_DROPPED_ENV, codexEnv, codexLaunch.
// Invariants: a codex child never gets an API key, a base URL or a Claude or Anthropic variable (Codex must use the ChatGPT
// login, never per-use billing, and gets nothing of the Claude session); on win32 the npm install is `codex.cmd`, which Node
// can start only through a shell, so every argument is quoted there and no free text (a prompt) may be passed as an argument:
// callers send it on stdin or through a file.
// codexLaunch is the second copy of claudeLaunch (home/tools/account/lib/claude-child.mjs); a third copy extracts both (C2).
import { childEnv } from '../../account/lib/claude-child.mjs';

/** Names a codex child must not get: API-key login and endpoint variables (they bill per use), and every Claude variable. */
export const CODEX_DROPPED_ENV = /^(CLAUDE.*|ANTHROPIC_.*|OPENAI_API_KEY|CODEX_API_KEY|OPENAI_BASE_URL)$/;

const quoteForCmd = (arg) => `"${arg.replace(/"/g, '\\"')}"`;

/**
 * The environment of a `codex` child: the caller's env without the CODEX_DROPPED_ENV names (and claude-child's BILLING_ENV).
 * @param {object} env the parent environment; not changed.
 * @returns {object} a new object.
 */
export function codexEnv(env) {
  return childEnv(env, {}, CODEX_DROPPED_ENV);
}

/**
 * How to start `codex` with `args`: a plain `codex` without a shell elsewhere; on win32 `codex.cmd` through a shell with every
 * argument quoted (Node cannot spawn a .cmd directly).
 * @param {string} platform `process.platform`.
 * @param {string[]} args the arguments; none may hold free text on win32 (see the header).
 * @returns {{command: string, args: string[], shell: boolean}}
 */
export function codexLaunch(platform, args) {
  if (platform !== 'win32') return { command: 'codex', args: [...args], shell: false };
  return { command: 'codex.cmd', args: args.map(quoteForCmd), shell: true };
}
