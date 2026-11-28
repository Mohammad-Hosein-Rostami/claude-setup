// Purpose: one Codex run of `codex.mjs run`: the readiness check, the one fixed `codex exec` command with a mode's prompt, the
//   deadline, the result line and the runs log; also the run of a detached opinion in its own folder (`run --in-folder`).
// Exports: CODEX_MODEL, RUN_DEADLINE_MS, preparePrompt, runCodex, runInFolder.
// Out folder (mkdtemp, unique per run): prompt.md (what Codex got on stdin), events.jsonl (its --json events), stderr.txt,
//   answer.md (its last message). The tool never deletes it: the caller reads answer.md, and the folder is in the OS temp dir.
//   A detached opinion uses its opinion folder (opinions.mjs) in place of it, with the same files and result.txt.
// Invariants:
// - The command is fixed in codexArgs: model, effort and flags never come from the caller; the sandbox comes from the mode's
//   template (templates.mjs), so only read-only or workspace-write reach Codex. The env is codexEnv (no API key, no Claude
//   variable); the user's Codex config, with its MCP servers, plugins and hooks, is not loaded (auth still uses CODEX_HOME).
// - Codex runs in the tool's own process group (not detached), so a stop of the caller's group (TaskStop of the Bash task)
//   ends Codex too; for a detached opinion that group is the detached child's own (detach.mjs), which outlives its caller.
//   On the deadline the tool ends Codex's whole tree, not only its pid (a sandboxed command it runs included).
// - Codex's text is untrusted: only one line of it, control characters removed and capped at MAX_LINE_CHARS, reaches stdout.
// - A write mode (a `sandbox: workspace-write` template) starts Codex only in a clean worktree, and a `done` becomes built,
//   scope, important or no-change by the checks of after-write.mjs; the tool never stages, commits or discards.
// Platform facts: `codex exec` 0.172.0 flags (`codex exec --help`, probed 2026-11-29): `-c` takes a TOML value, `--sandbox`
//   names the sandbox policy, `-` reads the prompt from stdin, `-o` writes the last message. The JSON-lines
//   events `error` {message} and `turn.failed` {error: {message}} carry a failure, the usage-limit text "You've hit your usage
//   limit." among them (plan-codex-collab F4, F8; the field paths are from the source, not seen in a real failure here).
import { spawn } from 'node:child_process';
import {
  closeSync, createReadStream, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { TERM_GRACE_MS, endProcessTree, listDescendants, sweepDescendants } from '../../long-run/lib/process-tree.mjs';
import { WRITE_NEEDS, changedPaths, checkWrite, headOf } from './after-write.mjs';
import { readiness, reasonText } from './check.mjs';
import { codexEnv, codexLaunch } from './launch.mjs';
import { OPINION_FILES, preparedOpinion } from './opinions.mjs';
import { logRun } from './runs-log.mjs';
import { UsageError, fillTemplate, loadTemplate } from './templates.mjs';

/** The Codex model of every run (owner's choice for every mode, plan Decision 6). */
export const CODEX_MODEL = 'gpt-6.2-sol';
// Codex's reasoning effort, as the `-c` config override `codex exec` takes (Decision 6: the highest effort).
const CODEX_EFFORT_CONFIG = 'model_reasoning_effort="max"';
const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
/** How long one run may take before its tree is ended: Codex at the highest effort may take long, but never an hour. */
export const RUN_DEADLINE_MS = 60 * MINUTE_MS;
// After the deadline's SIGKILL a child closes at once; one that does not (stuck in the kernel, a failed taskkill) is let go
// after this long, so the tool still prints its line and exits.
const CLOSE_WAIT_MS = 10 * SECOND_MS;
const MAX_LINE_CHARS = 200;
const WRITE_SANDBOX = 'workspace-write';
// Codex's last stderr lines are all a failure line needs; the tail bounds the read of a stderr that grew large.
const STDERR_TAIL_BYTES = 64 * 1024;
const USAGE_LIMIT = /usage limit/i;
const OUT_FILES = { prompt: 'prompt.md', events: 'events.jsonl', stderr: 'stderr.txt', answer: 'answer.md' };

/** Untrusted text as one line: control characters (newlines, terminal escapes) become spaces, capped at MAX_LINE_CHARS. */
const oneLine = (text) => text.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LINE_CHARS);

/** The fixed `codex exec` arguments: the prompt comes on stdin (`-`), never as an argument (launch.mjs, win32). */
function codexArgs(sandbox, dir, answerPath) {
  return [
    'exec', '-m', CODEX_MODEL, '-c', CODEX_EFFORT_CONFIG, '--sandbox', sandbox, '--ignore-user-config', '--color', 'never',
    '--json', '-C', dir, '-o', answerPath, '-',
  ];
}

/** Throws a UsageError for each option of the template's `needs:` line that the run did not get. */
function checkNeeds(mode, needs, { base, tip, files }) {
  const given = { base: base !== undefined, tip: tip !== undefined, file: files.length > 0 };
  const missing = needs.filter((option) => !given[option]);
  if (missing.length > 0) throw new UsageError(`mode ${mode} needs ${missing.map((option) => `--${option}`).join(' ')}`);
}

/**
 * Ends Codex and everything it started. POSIX: Codex shares the tool's process group, so no group signal can single it out;
 * the tree is read from the tool's own pid (Codex is its only child now) and swept, SIGTERM then SIGKILL (process-tree.mjs).
 * Windows: `taskkill /T /F` walks Codex's tree.
 */
async function endCodexTree(child, platform) {
  if (platform === 'win32') {
    await endProcessTree(child, { platform });
    return;
  }
  await sweepDescendants(listDescendants(process.pid, { platform }), { platform, graceMs: TERM_GRACE_MS });
}

/**
 * Starts Codex with the prompt file on stdin and its output in the folder, and waits for it or the deadline.
 * @returns {Promise<{code?: number | null, signal?: string | null, error?: Error, timedOut?: boolean}>}
 */
async function startAndWait({ sandbox, dir, folder, env, platform }) {
  const path = (name) => join(folder, OUT_FILES[name]);
  const launch = codexLaunch(platform, codexArgs(sandbox, dir, path('answer')));
  const stdio = [openSync(path('prompt'), 'r'), openSync(path('events'), 'w'), openSync(path('stderr'), 'w')];
  let child;
  try {
    child = spawn(launch.command, launch.args, { env: codexEnv(env), shell: launch.shell, windowsHide: true, stdio });
  } finally {
    for (const fd of stdio) closeSync(fd); // the child has its own copies
  }
  const ended = new Promise((resolve) => {
    child.once('error', (error) => resolve({ error }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve({ timedOut: true }), RUN_DEADLINE_MS); });
  const first = await Promise.race([ended, deadline]);
  clearTimeout(timer);
  if (!first.timedOut) return first;
  await endCodexTree(child, platform);
  let graceTimer;
  const grace = new Promise((resolve) => { graceTimer = setTimeout(() => resolve({ stuck: true }), CLOSE_WAIT_MS); });
  const closed = await Promise.race([ended, grace]);
  clearTimeout(graceTimer);
  if (closed.stuck) child.unref(); // the tool exits without it; its 'close' never comes
  return first;
}

/** The message of one --json event line when it is a failure event (`error`, `turn.failed`), else null. */
function failureMessage(line) {
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return null; // not an event: a torn last line of a stopped run
  }
  if (event?.type === 'error' && typeof event.message === 'string') return event.message;
  if (event?.type === 'turn.failed' && typeof event.error?.message === 'string') return event.error.message;
  return null;
}

/** Every failure message of the run's events, in order. */
async function failureMessages(eventsPath) {
  const messages = [];
  for await (const line of createInterface({ input: createReadStream(eventsPath), crlfDelay: Infinity })) {
    const message = failureMessage(line);
    if (message !== null) messages.push(message);
  }
  return messages;
}

/** The non-blank lines of the last STDERR_TAIL_BYTES of Codex's stderr. */
function stderrLines(stderrPath) {
  const fd = openSync(stderrPath, 'r');
  try {
    const size = fstatSync(fd).size;
    const tail = Buffer.alloc(Math.min(size, STDERR_TAIL_BYTES));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    return tail.toString('utf8').split(/\r?\n/).filter((line) => line.trim() !== '');
  } finally {
    closeSync(fd);
  }
}

/** Whether Codex wrote a last message with any text; no answer.md is no answer. */
function hasAnswer(answerPath) {
  try {
    return readFileSync(answerPath, 'utf8').trim() !== '';
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/** The outcome and result line of a run that ended before the deadline. */
async function classify(ended, folder) {
  const path = (name) => join(folder, OUT_FILES[name]);
  if (ended.error !== undefined) return { outcome: 'not-run', line: `codex: not run (codex did not start: ${reasonText(ended.error)})` };
  if (ended.code === 0 && hasAnswer(path('answer'))) return { outcome: 'done', line: `codex: done ${path('answer')}` };
  const events = await failureMessages(path('events'));
  const stderr = stderrLines(path('stderr'));
  const limit = events.findLast((text) => USAGE_LIMIT.test(text)) ?? stderr.findLast((text) => USAGE_LIMIT.test(text));
  if (limit !== undefined) return { outcome: 'limit', line: `codex: limit (${oneLine(limit)})` };
  const why = events.at(-1) ?? stderr.at(-1) ?? (ended.code === 0 ? 'answer.md is empty' : 'no error message');
  return { outcome: 'failed', line: `codex: failed (exit ${ended.code ?? ended.signal}): ${oneLine(why)}` };
}

/** `files` as the {{files}} text, each path in backticks; undefined when there is none (a template needing it then fails). */
const fileList = (files) => (files.length === 0 ? undefined : files.map((file) => `\`${file}\``).join(', '));

/**
 * The mode's template and its filled prompt, after the options the template (or a write mode) needs were checked.
 * @param {{mode: string, dir: string, brief: string, base?: string, tip?: string, files?: string[]}} request as runCodex;
 *   `dir` and `brief` are the paths the prompt names (a detached opinion's snapshot and brief copy).
 * @param {Record<string, string | undefined>} env HOME, for {{claude_home}}.
 * @returns {{template: {sandbox: string, needs: string[], body: string}, isWriteMode: boolean, prompt: string}}
 * @throws {UsageError} for a bad mode or template, or a missing option.
 */
export function preparePrompt({ mode, dir, brief, base, tip, files = [] }, env) {
  const template = loadTemplate(mode);
  const isWriteMode = template.sandbox === WRITE_SANDBOX;
  const needs = isWriteMode ? [...new Set([...template.needs, ...WRITE_NEEDS])] : template.needs;
  checkNeeds(mode, needs, { base, tip, files });
  const claudeHome = join(env.HOME || homedir(), '.claude');
  const prompt = fillTemplate(template.body, { dir, brief, base, tip, files: fileList(files), claude_home: claudeHome });
  return { template, isWriteMode, prompt };
}

/**
 * Runs Codex once in a mode: checks the template and its options, then readiness (check.mjs), then Codex with the filled
 * prompt, and logs the run (a refused one too). A write mode also needs a clean `dir` before Codex starts, and checks a `done`
 * run's edits (after-write.mjs checkWrite).
 * @param {{mode: string, dir: string, brief: string, base?: string, tip?: string, files?: string[]}} request checked by
 *   codex.mjs: `dir` the absolute top of a git worktree, `brief` an absolute regular file, `base` and `tip` full shas, `files`
 *   relative paths. A write mode needs `base` and at least one of `files` (WRITE_NEEDS).
 * @param {{env?: object, platform?: string}} [options] stand-ins for process.env and process.platform.
 * @returns {Promise<{outcome: string, line: string, folder: string | null, seconds: number, used: number | null}>} `outcome`
 *   done | limit | failed | timeout | not-run, and for a write mode built | scope | important | no-change in place of done;
 *   `line` the result line; `folder` the out folder (null when Codex was not started); `seconds` Codex's wall time; `used`
 *   the most-used usage window's percent at the check (null when unread).
 * @throws {UsageError} for a bad mode, template or a missing option the template (or a write mode) needs; any other error,
 *   a git failure in `dir` included, is the tool's own.
 */
export async function runCodex({ mode, dir, brief, base, tip, files = [] }, { env = process.env, platform = process.platform } = {}) {
  const { template, isWriteMode, prompt } = preparePrompt({ mode, dir, brief, base, tip, files }, env);
  const verdict = await readiness({ env, now: Date.now(), platform });
  const used = verdict.worst?.percent ?? null;
  const finish = (result) => {
    logRun({ mode, outcome: result.outcome, seconds: result.seconds, used, dir }, env);
    return { ...result, used };
  };
  if (!verdict.ready) return finish({ outcome: 'not-run', line: `codex: not run (${verdict.why})`, folder: null, seconds: 0 });
  // A clean start makes every change git lists afterwards Codex's: checkWrite reads them, the caller discards them.
  if (isWriteMode && changedPaths(dir).length > 0) {
    return finish({ outcome: 'not-run', line: 'codex: not run (dir not clean)', folder: null, seconds: 0 });
  }
  const headBefore = isWriteMode ? headOf(dir) : null;
  // The real temp root: on macOS os.tmpdir() is a link (/var -> /private/var), and Codex's sandbox sees real paths.
  const folder = mkdtempSync(join(realpathSync.native(tmpdir()), `codex-${mode}.`));
  writeFileSync(join(folder, OUT_FILES.prompt), prompt, { mode: 0o600 });
  const started = Date.now();
  const ended = await startAndWait({ sandbox: template.sandbox, dir, folder, env, platform });
  const seconds = Math.round((Date.now() - started) / SECOND_MS);
  const result = ended.timedOut
    ? { outcome: 'timeout', line: `codex: timeout (${RUN_DEADLINE_MS / MINUTE_MS} min)` }
    : await classify(ended, folder);
  const checked = isWriteMode && result.outcome === 'done' ? checkWrite({ dir, headBefore, base, files }) : result;
  return finish({ ...checked, folder, seconds });
}

/** The result of a detached opinion's Codex run; a tool error is `failed`, so result.txt is still written. */
async function opinionResult({ sandbox, tree, folder, env, platform }) {
  try {
    const ended = await startAndWait({ sandbox, dir: tree, folder, env, platform });
    if (ended.timedOut) return { outcome: 'timeout', line: `codex: timeout (${RUN_DEADLINE_MS / MINUTE_MS} min)` };
    return await classify(ended, folder);
  } catch (error) {
    return { outcome: 'failed', line: `codex: failed (tool error): ${reasonText(error)}` };
  }
}

/**
 * Runs a detached opinion that detach.mjs prepared (`codex.mjs run --in-folder`, in the detached child): Codex with the
 * folder's prompt.md in its snapshot `tree/`, the out files in the folder, and the deadline; then it removes `tree/`, writes
 * the result line to result.txt last, and logs the run. The usage gate was read by the parent seconds before, so it is not
 * read again here.
 * @param {string} folder the opinion folder (opinions.mjs preparedOpinion checks it).
 * @param {{env?: object, platform?: string}} [options] stand-ins for process.env and process.platform.
 * @returns {Promise<{outcome: string, line: string, folder: string, seconds: number, used: number | null}>} `outcome` done |
 *   limit | failed | timeout | not-run, as runCodex.
 * @throws {UsageError} when `folder` is not a prepared opinion folder, or its mode is not a read-only one.
 */
export async function runInFolder(folder, { env = process.env, platform = process.platform } = {}) {
  const meta = preparedOpinion(folder, env);
  if (meta === null) throw new UsageError('--in-folder must be an opinion folder that run --detach prepared');
  const template = loadTemplate(meta.mode);
  if (template.sandbox === WRITE_SANDBOX) throw new UsageError(`mode ${meta.mode} is a write mode, which never runs detached`);
  const tree = join(folder, OPINION_FILES.tree);
  const started = Date.now();
  const result = await opinionResult({ sandbox: template.sandbox, tree, folder, env, platform });
  const seconds = Math.round((Date.now() - started) / SECOND_MS);
  try {
    // A real directory this run's parent made; rm never follows a link inside it.
    if (lstatSync(tree, { throwIfNoEntry: false })?.isDirectory()) rmSync(tree, { recursive: true, force: true });
  } catch (error) {
    console.error(`codex: snapshot not removed (${reasonText(error)}); the prune removes it with the folder`);
  }
  writeFileSync(join(folder, OPINION_FILES.result), `${result.line}\n`, { flag: 'wx', mode: 0o600 });
  // The log names the repository by its common dir: the caller's worktree may be gone, and the snapshot is another repo.
  logRun({ mode: meta.mode, outcome: result.outcome, seconds, used: meta.used, dir: meta.commonDir }, env);
  return { ...result, folder, seconds, used: meta.used };
}
