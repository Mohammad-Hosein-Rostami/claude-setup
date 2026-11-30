#!/usr/bin/env node
// CLI of `text-check`: checks rule text by meaning. A claim is a set of key words that must (or must not) appear within
// one sentence of a file or of one section of it; see README.md for the claim grammar and the sentence rules.
// Usage: text-check.mjs --file <path> [--section <heading words> | --whole] (--has|--once|--none <claim> | --sentences <n>)...
//        [--file <path> ...]
// Exit codes: 0 every check held, 1 any check failed, 2 usage error or unreadable file.
// Invariants: reads only the files named, each at most 1 MiB; runs nothing; writes only stdout and stderr. Logic lives in
// lib/claims.mjs; this file parses arguments, reads files, prints and sets the exit code.
import { readFileSync, statSync } from 'node:fs';
import { ClaimError, checkText, parseClaim } from './lib/claims.mjs';

const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const MAX_FILE_BYTES = 1024 * 1024;
const USAGE =
  'usage: text-check.mjs --file <path> [--section <heading words> | --whole] (--has|--once|--none <claim> | --sentences <n>)... [--file <path> ...]';
const CLAIM_HELP =
  'claim: terms joined by &, each term one or more wordings joined by |; a term starting with ! must be absent from the sentence';
const HELP = 'help';
const CHECK_FLAGS = new Set(['--section', '--whole', '--has', '--once', '--none', '--sentences']);

class UsageError extends Error {}

function takeValue(flag, rest) {
  if (rest.length === 0) throw new UsageError(`${flag} needs a value`);
  return rest.shift();
}

function parseClaimCheck(kind, claim) {
  try {
    parseClaim(claim);
  } catch (error) {
    if (!(error instanceof ClaimError)) throw error;
    throw new UsageError(error.message, { cause: error });
  }
  return { kind, spec: claim };
}

function parseSentencesCheck(value) {
  if (!/^\d+$/.test(value)) throw new UsageError(`--sentences needs a whole number 0 or more: ${value}`);
  return { kind: 'sentences', count: Number(value) };
}

function parseCheck(flag, rest) {
  if (flag === '--whole') return { kind: 'whole' };
  const value = takeValue(flag, rest);
  if (flag === '--section') return { kind: 'section', words: value };
  if (flag === '--sentences') return parseSentencesCheck(value);
  return parseClaimCheck(flag.slice(2), value);
}

// A file whose checks are only `--whole` (or none) checks nothing, so it is a usage error.
function requireChecks(files) {
  if (files.length === 0) throw new UsageError('no --file given');
  for (const { path, checks } of files) {
    if (checks.every((check) => check.kind === 'whole')) throw new UsageError(`no check for ${path}`);
  }
}

// Returns the list of files with their checks, or HELP when `--help` is met before any error.
function parseArgs(argv) {
  const rest = [...argv];
  const files = [];
  while (rest.length > 0) {
    const flag = rest.shift();
    if (flag === '--help') return HELP;
    if (flag === '--file') {
      files.push({ path: takeValue(flag, rest), checks: [] });
    } else if (CHECK_FLAGS.has(flag)) {
      if (files.length === 0) throw new UsageError(`${flag} comes before any --file`);
      files.at(-1).checks.push(parseCheck(flag, rest));
    } else {
      throw new UsageError(`unknown flag ${flag}`);
    }
  }
  requireChecks(files);
  return files;
}

function readOrFail(path, read) {
  try {
    return read();
  } catch (error) {
    throw new UsageError(`cannot read ${path}: ${error.message}`, { cause: error });
  }
}

function readMarkdown(path) {
  const stats = readOrFail(path, () => statSync(path, { throwIfNoEntry: false }));
  if (stats === undefined) throw new UsageError(`cannot read ${path}: no such file`);
  if (!stats.isFile()) throw new UsageError(`cannot read ${path}: not a file`);
  if (stats.size > MAX_FILE_BYTES) throw new UsageError(`cannot read ${path}: over 1 MiB`);
  return readOrFail(path, () => readFileSync(path, 'utf8'));
}

function runChecks(sources) {
  let okCount = 0;
  let failedCount = 0;
  for (const { path, checks, markdown } of sources) {
    console.log(`file: ${path}`);
    for (const { ok, line } of checkText(markdown, checks)) {
      console.log(line);
      if (ok) okCount += 1;
      else failedCount += 1;
    }
  }
  console.log(`text-check: ${okCount} ok, ${failedCount} failed`);
  return failedCount > 0 ? EXIT_FAILED : 0;
}

function main(argv) {
  try {
    const files = parseArgs(argv);
    if (files === HELP) {
      console.log(USAGE);
      console.log(CLAIM_HELP);
      return 0;
    }
    // Every file is read before the first line is printed, so a usage error leaves stdout empty.
    const sources = files.map((file) => ({ ...file, markdown: readMarkdown(file.path) }));
    return runChecks(sources);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`text-check: ${error.message}`);
    console.error(USAGE);
    return EXIT_USAGE;
  }
}

process.exitCode = main(process.argv.slice(2));
