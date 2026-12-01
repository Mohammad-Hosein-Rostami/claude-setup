#!/usr/bin/env node
// Purpose: undo the last land with one command: revert the last land of the land ledger (ledger.mjs) as one new commit on the
//   base branch, push the base like land does (push.mjs) and start the machine sync (sync-after.mjs).
// Usage: node ~/.claude/tools/land/undo.mjs [--repo <path>]
//   --repo is the base checkout (the folder where the base branch is checked out), default the current folder.
// Exports: none (a CLI; it runs only when executed directly, an import does nothing). Exit codes: 0 undone and pushed (or no
//   remote), 1 refused, or the revert is committed but not pushed (the message says why and what to do), 2 usage error.
// Invariants:
// - One new commit, `revert: land <branch> (<from7>..<to7>)`, made by `git revert --no-commit <from>..<to>`. Never a reset, never an
//   amend, never a force-push, never a history rewrite.
// - Nothing changes before every check passed: no land in the ledger, a checkout other than the one the land was made in, a base
//   that moved since, a dirty or half-merged checkout, or a lane built on the land is refused with the reason. A revert or commit
//   that fails is aborted with `git revert --abort`, so the checkout is left as it was.
// - Only the last ledger land can be undone. A second undo refuses because the base moved (the revert commit is on it).
// - Undo writes no ledger line.
// - A revert that is committed stays when the push fails: one stderr line names the commit and undo exits 1. The machine sync
//   starts either way, as after a land.
import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { UsageError, gitText, runGit } from '../git-tidy/lib/git.mjs';
import { readLandEntries } from './ledger.mjs';
import { pushAfterLand } from './push.mjs';
import { LandRefusal, firstLine, refuseUnclean } from './refusal.mjs';
import { startSyncAfterLand } from './sync-after.mjs';

const USAGE = 'usage: node ~/.claude/tools/land/undo.mjs [--repo <path>]';
const HEADS = 'refs/heads/';
const LANES = 'refs/heads/lane/';
const REPO_OPTION = '--repo';
const SHORT_SHA_LENGTH = 7;
const EXIT_UNDONE = 0;
const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;

const shortSha = (sha) => sha.slice(0, SHORT_SHA_LENGTH);

/** The parsed command line: `{ repo }` (the current folder by default). Anything but `--repo <path>` is a UsageError. */
function parseArgs(argv) {
  let repo = process.cwd();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === REPO_OPTION) {
      if (argv[i + 1] === undefined) throw new UsageError(`${REPO_OPTION} needs a folder\n${USAGE}`);
      repo = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new UsageError(`unknown option ${arg}\n${USAGE}`);
    } else {
      throw new UsageError(USAGE);
    }
  }
  return { repo: resolve(repo) };
}

/** The base checkout `{ dir, base }`: the top folder of the checkout at `repo` and the branch checked out there. */
function openBase(repo) {
  if (!statSync(repo, { throwIfNoEntry: false })?.isDirectory()) throw new LandRefusal(`${repo} is not a folder; pass the base checkout with --repo <path>`);
  const top = runGit(repo, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0) throw new LandRefusal(`${repo} is not inside a git checkout; pass the base checkout with --repo <path>`);
  const dir = realpathSync(top.stdout.trim());
  const head = runGit(dir, ['symbolic-ref', '-q', 'HEAD']);
  if (head.status !== 0) throw new LandRefusal(`${dir} has no branch checked out (detached HEAD); check out the base branch there first`);
  return { dir, base: head.stdout.trim().slice(HEADS.length) };
}

/**
 * The last land of the ledger of the repository that holds `dir`.
 * @throws {LandRefusal} when the ledger has no land
 * @throws {Error} when the ledger cannot be read (readLandEntries)
 */
function lastLand(dir) {
  const last = readLandEntries(dir).entries.at(-1);
  if (last === undefined) throw new LandRefusal(`no land in the ledger of ${dir}; nothing to undo`);
  return last;
}

/**
 * The first open lane branch that contains the landed tip. The landed branch itself is no such lane: it stays when its clean-up
 * stopped, and it is the land being undone.
 */
function laneBuiltOn(dir, last) {
  const lanes = gitText(dir, ['for-each-ref', '--contains', last.to, '--format=%(refname:short)', LANES]).split('\n');
  return lanes.find((lane) => lane !== '' && lane !== last.branch);
}

/** Refuses unless `last` is the land the base checkout is on and nothing else depends on it. Changes nothing. */
function refuseUnlessUndoable({ dir, base }, last) {
  if (last.repo !== dir) throw new LandRefusal(`${dir} is not the checkout ${last.branch} landed in; run undo with --repo ${last.repo}`);
  if (gitText(dir, ['rev-parse', 'HEAD']) !== last.to) throw new LandRefusal(`not the last land: ${base} moved since ${last.branch} landed`);
  refuseUnclean(base, dir);
  const lane = laneBuiltOn(dir, last);
  if (lane !== undefined) throw new LandRefusal(`lane ${lane} is built on that land; land or drop it first`);
}

/** Aborts the revert, so the checkout is as it was, and refuses with `why`. */
function abortRevert(dir, why) {
  runGit(dir, ['revert', '--abort']);
  throw new LandRefusal(`${why}; nothing changed`);
}

/**
 * Reverts the commits of `last` as one new commit on the base checkout.
 * @returns {string} the sha of the revert commit
 * @throws {LandRefusal} when the revert or its commit fails; the checkout is left as it was
 */
function revertLand(dir, last) {
  const reverted = runGit(dir, ['revert', '--no-commit', `${last.from}..${last.to}`]);
  if (reverted.status !== 0) abortRevert(dir, `revert of ${last.branch} failed: ${firstLine(reverted.stderr)}`);
  const message = `revert: land ${last.branch} (${shortSha(last.from)}..${shortSha(last.to)})`;
  const committed = runGit(dir, ['commit', '-m', message]);
  if (committed.status !== 0) abortRevert(dir, `commit of the revert failed: ${firstLine(committed.stderr || committed.stdout)}`);
  return gitText(dir, ['rev-parse', 'HEAD']);
}

/**
 * Pushes the base and starts the machine sync, whether or not the push worked, as land does.
 * @returns {Promise<number>} the exit code: undone, or refused when the revert commit is not pushed
 */
async function publishRevert(checkout, tip) {
  // the base is passed as the branch: only a `lane/*` branch has a remote copy to delete, and undo has no lane
  const pushed = await pushAfterLand({ checkout, branch: checkout.base, tip });
  const line = await startSyncAfterLand(checkout);
  if (line !== '') console.log(line);
  if (pushed) return EXIT_UNDONE;
  console.error(`undo: the revert ${shortSha(tip)} is committed on ${checkout.base} here but not pushed (above); push it with the next land`);
  return EXIT_REFUSED;
}

async function main(argv) {
  try {
    const checkout = openBase(parseArgs(argv).repo);
    const last = lastLand(checkout.dir);
    refuseUnlessUndoable(checkout, last);
    const tip = revertLand(checkout.dir, last);
    console.log(`undone ${last.branch}: ${checkout.base} at ${shortSha(tip)} reverts ${shortSha(last.from)}..${shortSha(last.to)}`);
    return await publishRevert(checkout, tip);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      return EXIT_USAGE;
    }
    console.error(error instanceof LandRefusal ? `undo: ${error.message}` : error);
    return EXIT_REFUSED;
  }
}

// Run only when executed directly, so an import (the builders' smoke run) does nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
