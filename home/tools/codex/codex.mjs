#!/usr/bin/env node
// Purpose: the one way the setup's agents use Codex. Agents call it only on a brief with `codex: yes` (the owner's chat ask).
// Usage: node ~/.claude/tools/codex/codex.mjs check
//   `check` prints one line: `codex: ready (<window> <p>% used, resets <time>)` or `codex: not ready (<why>)` (lib/check.mjs).
//   `run` is planned (cx-2); until then it prints the usage, as any other call does.
// Exports: none (a CLI). Exit codes: 0 Codex can run now, 1 not now (or the check failed), 2 usage error.
// Invariants: an unexpected error is "not ready" (exit 1), never ready; the check reads, it never changes Codex's login or files.
import { checkLine, reasonText } from './lib/check.mjs';

const USAGE = 'usage: node ~/.claude/tools/codex/codex.mjs check | run --mode <name> --dir <abs> --brief <abs file> '
  + '[--base <sha>] [--tip <sha>] [--file <path>]...';
const EXIT_NOT_READY = 1;
const EXIT_USAGE = 2;

/** Runs the subcommand the arguments name and prints its line; returns the exit code. */
async function main(argv) {
  if (argv.length !== 1 || argv[0] !== 'check') {
    console.error(USAGE);
    return EXIT_USAGE;
  }
  try {
    const { text, exit } = await checkLine({ env: process.env, now: Date.now() });
    console.log(text);
    return exit;
  } catch (error) {
    console.log(`codex: not ready (check failed: ${reasonText(error)})`);
    return EXIT_NOT_READY;
  }
}

process.exitCode = await main(process.argv.slice(2));
