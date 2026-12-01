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
//          With --detach (a read-only mode only) it prints `opinion: <folder>` within seconds while Codex runs on in a
//          detached child (lib/detach.mjs), or `codex: not run (<why>)`.
//        node ~/.claude/tools/codex/codex.mjs opinions --repo <abs> [--claim <folder>]
//          lists the repository's unclaimed detached opinions, one `opinion: <state> age <n>m|h|d <landed|not landed>
//          <branch|no branch> <folder>` line each, oldest first, or `opinions: none`; --claim prints `claimed
//          <folder>/answer.md` (or `claimed <folder> (<state>: no answer)`), `already claimed`, `not finished` or `not an
//          opinion of this repo` (lib/opinions.mjs).
//        `run --in-folder <folder>` is internal: the detached child of --detach (lib/run.mjs runInFolder).
// Exports: none (a CLI). Exit codes: check 0 Codex can run now, 1 not now (or the check failed); run 0 done, built or
//   started (--detach), 1 any other result; opinions 0 listed or claimed, 1 not claimed (or a tool error); 2 usage error.
// Invariants: an unexpected error is "not ready" or "failed" (exit 1), never ready or done; every `run` option is checked
//   here, before the usage check or Codex start, so a wrong call costs nothing.
import { isAbsolute, win32 } from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { gitText } from '../git-tidy/lib/git.mjs';
import { checkLine, reasonText } from './lib/check.mjs';
import { startDetached } from './lib/detach.mjs';
import { claimOpinion, listOpinions } from './lib/opinions.mjs';
import { runCodex, runInFolder } from './lib/run.mjs';
import { UsageError, loadTemplate } from './lib/templates.mjs';

const USAGE = 'usage: node ~/.claude/tools/codex/codex.mjs check | run --mode <name> --dir <abs> --brief <abs file> '
  + '[--base <40-hex>] [--tip <40-hex>] [--file <path>]... [--detach] | opinions --repo <abs> [--claim <folder>]';
// 0: check ready, run done (or started), opinions listed (or claimed); 1: any other result of them.
const EXIT_OK = 0;
const EXIT_NOT_OK = 1;
const EXIT_USAGE = 2;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// The run outcomes the caller may use: a read mode's answer, a write mode's checked edits (lib/run.mjs), a started opinion.
const USABLE_OUTCOMES = new Set(['done', 'built', 'started']);
const RUN_OPTIONS = {
  mode: { type: 'string' },
  dir: { type: 'string' },
  brief: { type: 'string' },
  base: { type: 'string' },
  tip: { type: 'string' },
  file: { type: 'string', multiple: true },
  detach: { type: 'boolean' },
  'in-folder': { type: 'string' },
};
const OPINIONS_OPTIONS = { repo: { type: 'string' }, claim: { type: 'string' } };
const READ_ONLY_SANDBOX = 'read-only';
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

/** The parsed options of a subcommand; a parse error (an unknown option, a missing value) is a UsageError. */
function parsedOptions(args, options) {
  try {
    return parseArgs({ args, options, strict: true }).values;
  } catch (error) {
    throw new UsageError(reasonText(error));
  }
}

/** Checks `--in-folder`: alone, and an absolute path; run.mjs runInFolder checks that it is a prepared opinion folder. */
function inFolderRequest(values) {
  const inFolder = values['in-folder'];
  if (Object.keys(values).length !== 1) throw new UsageError('--in-folder takes no other option');
  if (!isAbsolute(inFolder) || CONTROL_CHARACTER.test(inFolder)) throw new UsageError('--in-folder must be an absolute path');
  return { inFolder };
}

/**
 * The checked options of `run`, in the order a caller's mistake is reported: the mode (a template must exist, a read-only one
 * for --detach), then the folders and files, then the shas.
 * @param {string[]} args the arguments after `run`.
 * @returns {{mode: string, dir: string, brief: string, base?: string, tip?: string, files: string[], detach: boolean} |
 *   {inFolder: string}} the second for the internal `--in-folder`.
 * @throws {UsageError} for any option that fails its check.
 */
function runRequest(args) {
  const values = parsedOptions(args, RUN_OPTIONS);
  if (values['in-folder'] !== undefined) return inFolderRequest(values);
  const { mode, dir, brief, base, tip, file: files = [], detach = false } = values;
  if (mode === undefined) throw new UsageError('run needs --mode');
  // A write mode's edits need the caller's own worktree and its checks right away, so only an opinion runs detached.
  if (loadTemplate(mode).sandbox !== READ_ONLY_SANDBOX && detach) {
    throw new UsageError(`--detach runs only a read-only mode, not ${mode}`);
  }
  if (dir === undefined || brief === undefined) throw new UsageError('run needs --dir and --brief');
  checkDir(dir);
  checkBrief(brief);
  for (const [option, sha] of [['base', base], ['tip', tip]]) {
    if (sha !== undefined && !FULL_SHA.test(sha)) throw new UsageError(`--${option} must be a full 40-hex commit sha`);
  }
  files.forEach(checkFile);
  return { mode, dir, brief, base, tip, files, detach };
}

/** Runs what the request asks: a detached child's opinion, a detached start, or one run that waits for Codex. */
function runOf(request) {
  if (request.inFolder !== undefined) return runInFolder(request.inFolder);
  const { detach, ...options } = request;
  return detach ? startDetached(options) : runCodex(options);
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

/** `run`: runs Codex once and prints the folder and the result line (--detach: the `opinion:` line, which names the folder). */
async function run(args) {
  const request = runRequest(args);
  try {
    const result = await runOf(request);
    if (result.folder !== null && result.outcome !== 'started') console.log(`folder: ${result.folder}`);
    console.log(result.line);
    return USABLE_OUTCOMES.has(result.outcome) ? EXIT_OK : EXIT_NOT_OK;
  } catch (error) {
    if (error instanceof UsageError) throw error;
    console.log(`codex: failed (tool error): ${reasonText(error)}`);
    return EXIT_NOT_OK;
  }
}

/** Checks `--repo`: absolute, existing, in a git repository; returns its real path. */
function checkRepo(repo) {
  if (repo === undefined) throw new UsageError('opinions needs --repo');
  if (!isAbsolute(repo) || CONTROL_CHARACTER.test(repo)) throw new UsageError('--repo must be an absolute path');
  const real = realPathOf('repo', repo);
  try {
    gitText(real, ['rev-parse', '--git-common-dir']);
  } catch (error) {
    throw new UsageError('--repo is not in a git repository', { cause: error });
  }
  return real;
}

/**
 * An opinion's age at `now` (ms) from its ISO `started`: whole minutes under an hour, whole hours under a day, else whole
 * days (`42m`, `5h`, `15d`); a start in the future (clock skew) is `0m`.
 */
function ageText(started, now) {
  const age = Math.max(0, now - Date.parse(started));
  if (age < HOUR_MS) return `${Math.floor(age / MINUTE_MS)}m`;
  if (age < DAY_MS) return `${Math.floor(age / HOUR_MS)}h`;
  return `${Math.floor(age / DAY_MS)}d`;
}

/** One `opinions` line of a listed opinion at `now` (ms): its state, age, landing, branch and folder. */
const opinionLine = ({ state, started, landed, branch, folder }, now) =>
  `opinion: ${state} age ${ageText(started, now)} ${landed ? 'landed' : 'not landed'} ${branch ?? 'no branch'} ${folder}`;

/** `opinions`: lists the repository's unclaimed detached opinions, or claims one with --claim. */
function opinions(args) {
  const values = parsedOptions(args, OPINIONS_OPTIONS);
  const repo = checkRepo(values.repo);
  try {
    if (values.claim !== undefined) {
      const { claimed, line } = claimOpinion({ repo, folder: values.claim, now: Date.now() });
      console.log(line);
      return claimed ? EXIT_OK : EXIT_NOT_OK;
    }
    const now = Date.now();
    const listed = listOpinions({ repo, now });
    console.log(listed.length === 0 ? 'opinions: none' : listed.map((opinion) => opinionLine(opinion, now)).join('\n'));
    return EXIT_OK;
  } catch (error) {
    console.log(`opinions: failed (tool error): ${reasonText(error)}`);
    return EXIT_NOT_OK;
  }
}

/** Runs the subcommand the arguments name; returns the exit code. */
async function main(argv) {
  try {
    if (argv.length === 1 && argv[0] === 'check') return await check();
    if (argv[0] === 'run') return await run(argv.slice(1));
    if (argv[0] === 'opinions') return opinions(argv.slice(1));
    console.error(USAGE);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`codex: ${error.message}`);
    console.error(USAGE);
  }
  return EXIT_USAGE;
}

process.exitCode = await main(process.argv.slice(2));
