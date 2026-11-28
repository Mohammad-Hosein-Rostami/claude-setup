#!/usr/bin/env node
// Purpose: the one way the setup's agents use Codex. Agents call it only on a brief with `codex: yes` (the owner's chat ask).
// Usage: node ~/.claude/tools/codex/codex.mjs check
//          prints one line: `codex: ready (<window> <p>% used, resets <time>)` or `codex: not ready (<why>)` (lib/check.mjs).
//        node ~/.claude/tools/codex/codex.mjs run --mode <name> --dir <abs> --brief <abs file> [--base <40-hex>]
//          [--tip <40-hex>] [--file <path>]...
//          runs Codex once with the mode's prompt (prompts/<mode>.md, lib/run.mjs); prints `folder: <out>` when Codex
//          started, then one line: `codex: done <out>/answer.md`, `codex: not run (<why>)`, `codex: limit (<line>)`,
//          `codex: failed (exit <n>): <line>` or `codex: timeout (60 min)`; a write mode prints `codex: built <n> files:
//          <paths>`, `codex: scope (<why>)`, `codex: important (<why>)` or `codex: no change` in place of done.
// Exports: none (a CLI). Exit codes: check 0 Codex can run now, 1 not now (or the check failed); run 0 done or built, 1 any
//   other result; 2 usage error.
// Invariants: an unexpected error is "not ready" or "failed" (exit 1), never ready or done; every `run` option is checked
//   here, before the usage check or Codex start, so a wrong call costs nothing.
import { isAbsolute, win32 } from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { gitText } from '../git-tidy/lib/git.mjs';
import { checkLine, reasonText } from './lib/check.mjs';
import { runCodex } from './lib/run.mjs';
import { UsageError, loadTemplate } from './lib/templates.mjs';

const USAGE = 'usage: node ~/.claude/tools/codex/codex.mjs check | run --mode <name> --dir <abs> --brief <abs file> '
  + '[--base <40-hex>] [--tip <40-hex>] [--file <path>]...';
// 0: check ready, run done; 1: any other result of either.
const EXIT_OK = 0;
const EXIT_NOT_OK = 1;
const EXIT_USAGE = 2;
// The run outcomes the caller may use: a read mode's answer, a write mode's checked edits (lib/run.mjs).
const USABLE_OUTCOMES = new Set(['done', 'built']);
const RUN_OPTIONS = {
  mode: { type: 'string' },
  dir: { type: 'string' },
  brief: { type: 'string' },
  base: { type: 'string' },
  tip: { type: 'string' },
  file: { type: 'string', multiple: true },
};
const FULL_SHA = /^[0-9a-f]{40}$/;
// A path holding a newline or another control character could forge lines in the prompt or the output.
const CONTROL_CHARACTER = /\p{Cc}/u;

/** The real path of an existing path; a missing one is a UsageError naming the option. */
function realPathOf(option, path) {
  try {
    return realpathSync.native(path);
  } catch (error) {
    throw new UsageError(`--${option} does not exist (${error.code})`);
  }
}

/** Checks `--dir`: absolute, and the top folder of a git worktree (a main checkout or a linked worktree). */
function checkDir(dir) {
  if (!isAbsolute(dir) || CONTROL_CHARACTER.test(dir)) throw new UsageError('--dir must be an absolute path');
  const real = realPathOf('dir', dir);
  let top;
  try {
    top = realpathSync.native(gitText(real, ['rev-parse', '--show-toplevel']));
  } catch (error) {
    throw new UsageError('--dir is not in a git worktree', { cause: error });
  }
  if (top !== real) throw new UsageError('--dir must be the top folder of its git worktree');
}

/** Checks `--brief`: an absolute path of a regular file. */
function checkBrief(brief) {
  if (!isAbsolute(brief) || CONTROL_CHARACTER.test(brief)) throw new UsageError('--brief must be an absolute path');
  if (!statSync(realPathOf('brief', brief)).isFile()) throw new UsageError('--brief must be a regular file');
}

/** Checks a `--file`: relative (also not a Windows drive or UNC path), no `..` part. */
function checkFile(file) {
  const parts = file.split(/[\\/]/);
  const bad = file === '' || isAbsolute(file) || win32.isAbsolute(file) || parts.includes('..') || CONTROL_CHARACTER.test(file);
  if (bad) throw new UsageError('each --file must be a relative path inside --dir, with no .. part');
}

/**
 * The checked options of `run`, in the order a caller's mistake is reported: the mode (a template must exist), then the
 * folders and files, then the shas.
 * @param {string[]} args the arguments after `run`.
 * @returns {{mode: string, dir: string, brief: string, base?: string, tip?: string, files: string[]}}
 * @throws {UsageError} for any option that fails its check.
 */
function runRequest(args) {
  let values;
  try {
    ({ values } = parseArgs({ args, options: RUN_OPTIONS, strict: true }));
  } catch (error) {
    throw new UsageError(reasonText(error));
  }
  const { mode, dir, brief, base, tip, file: files = [] } = values;
  if (mode === undefined) throw new UsageError('run needs --mode');
  loadTemplate(mode);
  if (dir === undefined || brief === undefined) throw new UsageError('run needs --dir and --brief');
  checkDir(dir);
  checkBrief(brief);
  for (const [option, sha] of [['base', base], ['tip', tip]]) {
    if (sha !== undefined && !FULL_SHA.test(sha)) throw new UsageError(`--${option} must be a full 40-hex commit sha`);
  }
  files.forEach(checkFile);
  return { mode, dir, brief, base, tip, files };
}

/** `check`: prints the readiness line. */
async function check() {
  try {
    const { text, exit } = await checkLine({ env: process.env, now: Date.now() });
    console.log(text);
    return exit;
  } catch (error) {
    console.log(`codex: not ready (check failed: ${reasonText(error)})`);
    return EXIT_NOT_OK;
  }
}

/** `run`: runs Codex once and prints the folder and the result line. */
async function run(args) {
  const request = runRequest(args);
  try {
    const result = await runCodex(request);
    if (result.folder !== null) console.log(`folder: ${result.folder}`);
    console.log(result.line);
    return USABLE_OUTCOMES.has(result.outcome) ? EXIT_OK : EXIT_NOT_OK;
  } catch (error) {
    if (error instanceof UsageError) throw error;
    console.log(`codex: failed (tool error): ${reasonText(error)}`);
    return EXIT_NOT_OK;
  }
}

/** Runs the subcommand the arguments name; returns the exit code. */
async function main(argv) {
  try {
    if (argv.length === 1 && argv[0] === 'check') return await check();
    if (argv[0] === 'run') return await run(argv.slice(1));
    console.error(USAGE);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`codex: ${error.message}`);
    console.error(USAGE);
  }
  return EXIT_USAGE;
}

process.exitCode = await main(process.argv.slice(2));
