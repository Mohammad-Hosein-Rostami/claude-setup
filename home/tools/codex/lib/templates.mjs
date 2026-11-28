// Purpose: the prompt templates of `codex.mjs run`: one file per mode in ../prompts, holding the sandbox the mode runs in, the
//   options it needs and the prompt Codex gets.
// Exports: UsageError, loadTemplate, fillTemplate.
// Template format: line 1 `sandbox: read-only` or `sandbox: workspace-write`; an optional line `needs: <base tip file>` (the run
//   options the mode cannot do without); a line `---`; then the prompt, with `{{dir}} {{brief}} {{base}} {{tip}} {{files}}
//   {{claude_home}}` placeholders.
// Invariants: the sandbox comes only from the template file, never from the caller, and only the two values above pass (the
//   setup never gives Codex a sandbox with full access); a mode name is checked before it names a file, so it cannot leave the
//   prompts folder; a prompt never goes to Codex with a placeholder left in it.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A mistake of the caller (options, mode, template): the CLI prints it and exits 2. */
export class UsageError extends Error {}

const PROMPTS_DIR = fileURLToPath(new URL('../prompts/', import.meta.url));
const MODE_NAME = /^[a-z][a-z-]{0,31}$/;
const SANDBOXES = new Set(['read-only', 'workspace-write']);
const NEEDABLE = new Set(['base', 'tip', 'file']);
const SEPARATOR = '---';
const PLACEHOLDER = /\{\{([a-z_]+)\}\}/g;
const PLACEHOLDERS = new Set(['dir', 'brief', 'base', 'tip', 'files', 'claude_home']);

/** The template text of `mode`; a missing file is a UsageError, any other read error is thrown as it is. */
function templateText(mode) {
  if (!MODE_NAME.test(mode)) throw new UsageError('no prompt template: a mode name is a-z and -, at most 32 characters');
  try {
    return readFileSync(`${PROMPTS_DIR}${mode}.md`, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new UsageError(`no prompt template ${mode}`);
    throw error;
  }
}

/** The words of a `needs:` line, each one of NEEDABLE. */
function neededOptions(mode, line) {
  const words = line.slice('needs:'.length).trim().split(/\s+/).filter((word) => word !== '');
  const unknown = words.filter((word) => !NEEDABLE.has(word));
  if (unknown.length > 0) throw new UsageError(`prompt template ${mode}: needs: takes base, tip and file, not ${unknown.join(' ')}`);
  return words;
}

/**
 * Reads and checks the prompt template of a mode.
 * @param {string} mode the `--mode` value, e.g. `diff-opinion`.
 * @returns {{sandbox: 'read-only' | 'workspace-write', needs: string[], body: string}} `needs` holds `base`, `tip` and `file`
 *   words; `body` is the prompt with its placeholders still in it.
 * @throws {UsageError} for a bad mode name, a missing template, or a template not in the format of the header.
 */
export function loadTemplate(mode) {
  const lines = templateText(mode).split(/\r?\n/);
  const sandbox = lines[0].startsWith('sandbox: ') ? lines[0].slice('sandbox: '.length) : '';
  if (!SANDBOXES.has(sandbox)) throw new UsageError(`prompt template ${mode}: line 1 must be sandbox: read-only or sandbox: workspace-write`);
  const hasNeeds = lines[1]?.startsWith('needs:') === true;
  const needs = hasNeeds ? neededOptions(mode, lines[1]) : [];
  const separatorAt = hasNeeds ? 2 : 1;
  if (lines[separatorAt] !== SEPARATOR) throw new UsageError(`prompt template ${mode}: line ${separatorAt + 1} must be ${SEPARATOR}`);
  return { sandbox, needs, body: lines.slice(separatorAt + 1).join('\n') };
}

/**
 * Fills a template's placeholders.
 * @param {string} body the prompt from loadTemplate.
 * @param {{dir: string, brief: string, base?: string, tip?: string, files?: string, claude_home: string}} fields the values;
 *   one that is undefined or '' was not given.
 * @returns {string} the prompt with every placeholder replaced.
 * @throws {UsageError} for a placeholder with no value, or a name not in PLACEHOLDERS.
 */
export function fillTemplate(body, fields) {
  return body.replace(PLACEHOLDER, (_match, name) => {
    if (!PLACEHOLDERS.has(name)) throw new UsageError(`the prompt template uses an unknown placeholder {{${name}}}`);
    const value = fields[name];
    if (value === undefined || value === '') throw new UsageError(`the prompt template needs {{${name}}}, which no option gave`);
    return value;
  });
}
