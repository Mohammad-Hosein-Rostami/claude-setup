#!/usr/bin/env node
// Purpose: land one lane on its base branch with one command: rebase the lane onto the base, optionally test the rebased tip,
//   fast-forward the base checkout to it and record that in the land ledger (ledger.mjs), then clear the lane away (a pool folder
//   of `git-tidy lane claim` is kept for the next lane, any other worktree is removed) and delete its branch, then every other
//   branch whose content is all on the base, and print what is left and why (sweep.mjs; the steps after the fast-forward are in
//   after-landing.mjs), then moves free old-place lane folders into the lane home and removes idle ones (git-tidy reclaim, 60 s
//   budget), then, in the setup's own repository, starts the machine sync in the background (sync-after.mjs), then the tick of the base checkout (tick-after.mjs:
//   `board tick` with the remembered plans), so the next round shows at once. It runs no review.
// Usage: node ~/.claude/tools/land/land.mjs <branch> [--repo <path>] [--test <command>] [--test-timeout <seconds>] [--no-tick]
//   [--no-sync]
//   --repo is the base checkout (the folder where the base branch is checked out), default the current folder; the base is the
//   branch checked out there, never a lane (a branch with a lane record, ../git-tidy/lib/base-record.mjs). --test runs
//   <command> in the lane's worktree at the rebased tip; a failing test refuses the land. --no-tick prints no tick. --no-sync
//   starts no machine sync.
// Exports: none (a CLI). Exit codes: 0 landed, 1 refused or stopped (the message says why and what to do), 2 usage error.
// Invariants:
// - Nothing changes before every check passed: an unknown branch, a dirty or half-merged base checkout or lane worktree, or a
//   lane checked out in the main worktree is refused with the reason; so is a lane with no commit in common with the base,
//   which a rebase would replay whole onto it, and a lane claimed on another base than the one checked out (its record
//   `branch.<lane>.cs-lane-base`), which could bring that base's commits along. A lane with no record lands as before.
// - With no --test the lane is rebased and lands, whatever files both sides changed. With --test the rebased tip must pass it
//   first, and the lane's branch moves only once it passed (test-gate.mjs); only a base that moves in the last step leaves the
//   lane at the tested sha.
// - History stays one line: the base moves only by `git merge --ff-only` of the full sha the rebase produced (never a moving
//   ref), and with --test that is the sha that was tested. The base's sha is read once: the rebase and the fast-forward both use
//   it, and a base that moved meanwhile is refused. A rebase that stops is aborted, so the lane is left as it was.
// - After the fast-forward the base is marked as a base (`branch.<base>.cs-base`), so no later sweep deletes it once the owner
//   works on another branch; a mark that cannot be written is one stderr warning, and the landing goes on and exits 0.
// - After the land, push.mjs pushes the base to its remote (never forced) and deletes the landed lane/* branch's remote copy; a
//   failed push prints one line and changes neither the landing nor the exit code.
// - Never forces: a pool folder (`.cs-lanes/<name>-<8 hex>/lane-<n>`, or an old-place `.claude/worktrees/lane-<n>`) is detached and unlocked by git-tidy's
//   detachLandedSlot (../git-tidy/lib/lane-pool.mjs) under the pool lock; the detach never removes or unlocks it (the lane folder
//   step after the sweep moves or removes free ones, below); one it cannot free stays locked and land exits 1 naming the `lane release`
//   step. A worktree outside the pool that holds the branch (read under that lock) is unlocked when locked, then removed with
//   `git worktree remove`; the branch goes with `git branch -d`, and a branch already gone (a `lane release` during the land) is a
//   line, not a stop. Git runs without a shell and without the variables that pick a repository (../git-tidy/lib/git.mjs).
// - The land ledger gets one line per landing, written only after the fast-forward. A base that moved always gets its line. A
//   base that did not move gets none when the ledger already has a line for the branch at the lane's tip from before this run:
//   that is a re-run after a clean-up stop, also when other lanes moved the base before it (an older job's line of the same
//   branch name never matches, so its re-run is recorded). Otherwise (a lane with no new commit) it gets
//   a line with 0 commits, so a reader sees the lane as landed. A ledger that cannot be checked is one stderr warning, and the
//   landing goes on. A line that cannot be written is a warning and stops the landing before the clean-up: the lane's branch and
//   folder are kept (without the line the tick would show the piece as still waiting) and land exits 1 with `landed but not
//   recorded`; a re-run lands nothing new and writes the line.
// - The clean-up after the landing runs `git-tidy prune --apply` over the repository: a branch goes only when its tip is on
//   the base or merging it would change nothing, and only after it is written to the deletion log. A clean-up that fails (a
//   deletion log that is not a regular file) is printed on stderr and removes nothing more; the landing stands and exits 0.
// - After the sweep, the lane folder step (after-landing.mjs, git-tidy reclaimLanes with a 60 s budget) moves the repository's free
//   old-place lane folders into the lane home and removes its free folders idle 24 h, one pool-lock hold each, and prints
//   `lane folder <path> moved to <path> (<why>)`, `lane folder <path> removed (<why>)`, `lane folder <path> kept, not moved|removed: <why>`,
//   `lane folder <path> not moved|removed: <why>` and `lane folders: <n> left for the next land (<why>)`; a failure is one stderr line
//   and never changes the exit. When the lane home cannot be read (a bad HOME), land's detach treats a `lane-<n>` worktree outside the
//   old place as a pool folder (detached and kept), and this step prints the problem.
// - The tick prints whenever `landed ...` was printed (the base moved), also when land then exits 1, and only when the base that
//   moved is the base the tick reads (the main checkout's branch); else one `tick skipped:` line. It never changes land's exit: a
//   tick that fails is one `tick failed:` line on stderr. A refusal before the fast-forward prints no tick.
// - The machine sync starts under the same rule as the tick (`landed ...` printed), before it, so the tick shows it running; one
//   line says it started, runs already (one more is then queued to start once it ended) or did not start and why (none outside
//   the setup's own repository). It never changes land's exit, and land never waits for the sync to end.
import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { LANE_BASE_KEY, readLaneBase } from '../git-tidy/lib/base-record.mjs';
import { UsageError, gitFlag, gitText, runGit } from '../git-tidy/lib/git.mjs';
import { listWorktrees } from '../git-tidy/lib/repo.mjs';
import { shellWord } from '../git-tidy/lib/shell-word.mjs';
import { finishLanding } from './after-landing.mjs';
import { LandRefusal, firstLine, refuseUnclean } from './refusal.mjs';
import { MAX_TIMEOUT_SECONDS } from './run-test.mjs';
import { testRebasedTip } from './test-gate.mjs';

const USAGE = 'usage: node ~/.claude/tools/land/land.mjs <branch> [--repo <path>] [--test <command>] [--test-timeout <seconds>] [--no-tick] [--no-sync]';
const HEADS = 'refs/heads/';
const EXIT_LANDED = 0;
const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;
// A whole test suite may take a while; past this a test counts as hung, and its processes are killed.
const DEFAULT_TEST_TIMEOUT_SECONDS = 30 * 60;
// The options that take a value, and what each value is (for the usage error when it is missing).
const OPTION_VALUES = { '--repo': 'a folder', '--test': 'a command', '--test-timeout': 'a number of seconds' };
const NO_TICK = '--no-tick';
const NO_SYNC = '--no-sync';

/** The --test-timeout value as whole seconds; anything but a whole number from 1 to MAX_TIMEOUT_SECONDS is a UsageError. */
function parseSeconds(text) {
  if (!/^[1-9][0-9]*$/.test(text)) throw new UsageError(`--test-timeout needs a whole number of seconds above 0, not "${text}"\n${USAGE}`);
  const seconds = Number(text);
  if (seconds > MAX_TIMEOUT_SECONDS) throw new UsageError(`--test-timeout can be at most ${MAX_TIMEOUT_SECONDS} seconds (about 24 days), not ${text}\n${USAGE}`);
  return seconds;
}

/**
 * The parsed command line: `{ branch, repo, test, testTimeoutSeconds, tick, sync }` (`repo` defaults to the current folder,
 * `test` to null, `tick` and `sync` to true). Anything else is a UsageError.
 */
function parseArgs(argv) {
  const positional = [];
  const values = {};
  let tick = true;
  let sync = true;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === NO_TICK) {
      tick = false;
    } else if (arg === NO_SYNC) {
      sync = false;
    } else if (Object.hasOwn(OPTION_VALUES, arg)) {
      if (argv[i + 1] === undefined) throw new UsageError(`${arg} needs ${OPTION_VALUES[arg]}\n${USAGE}`);
      values[arg] = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new UsageError(`unknown option ${arg}\n${USAGE}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 1) throw new UsageError(USAGE);
  if (values['--test']?.trim() === '') throw new UsageError(`--test needs a command\n${USAGE}`);
  return {
    branch: positional[0],
    repo: resolve(values['--repo'] ?? process.cwd()),
    test: values['--test'] ?? null,
    testTimeoutSeconds: values['--test-timeout'] === undefined ? DEFAULT_TEST_TIMEOUT_SECONDS : parseSeconds(values['--test-timeout']),
    tick,
    sync,
  };
}

/**
 * The base checkout `{ dir, base }`: the top folder of the checkout at `repo` and the branch checked out there. A branch with a
 * lane record is a lane, never a base: it is refused with the step that switches back.
 */
function openBase(repo) {
  if (!statSync(repo, { throwIfNoEntry: false })?.isDirectory()) throw new LandRefusal(`${repo} is not a folder; pass the base checkout with --repo <path>`);
  const top = runGit(repo, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0) throw new LandRefusal(`${repo} is not inside a git checkout; pass the base checkout with --repo <path>`);
  const dir = realpathSync(top.stdout.trim());
  const head = runGit(dir, ['symbolic-ref', '-q', 'HEAD']);
  if (head.status !== 0) throw new LandRefusal(`${dir} has no branch checked out (detached HEAD); check out the base branch there first`);
  const base = head.stdout.trim().slice(HEADS.length);
  const claimedOn = readLaneBase(dir, base);
  if (claimedOn !== null) throw new LandRefusal(`${dir} has the lane ${base} checked out (claimed on ${claimedOn}), not a base: switch it back (git switch ${shellWord(claimedOn)} there), then land again`);
  return { dir, base };
}

/** The lane's worktree entry (git-tidy listWorktrees), or null when the branch is not checked out anywhere. */
function findLane({ dir, base }, branch) {
  if (runGit(dir, ['check-ref-format', '--branch', branch]).status !== 0) throw new LandRefusal(`"${branch}" is not a valid branch name`);
  if (branch === base) throw new LandRefusal(`${branch} is the base checked out in ${dir}; name the lane branch to land`);
  if (runGit(dir, ['rev-parse', '--verify', '--quiet', `${HEADS}${branch}`]).status !== 0) throw new LandRefusal(`there is no branch ${branch} in ${dir}`);
  const worktree = listWorktrees({ dir }).find((entry) => entry.branch === branch) ?? null;
  if (worktree?.main) throw new LandRefusal(`${branch} is checked out in the main worktree ${worktree.path}; switch that folder to another branch first`);
  if (worktree?.missing) throw new LandRefusal(`the worktree folder of ${branch} (${worktree.path}) is gone; run git worktree unlock and git worktree prune, then land again`);
  return worktree;
}

/**
 * Refuses a lane claimed on another base than the one checked out: rebasing it here could bring commits of that other base the
 * checked-out one lacks. A lane with no record (an old lane, a `git worktree add` branch) passes.
 */
function refuseOtherBase({ dir, base }, branch) {
  const claimedOn = readLaneBase(dir, branch);
  if (claimedOn === null || claimedOn === base) return;
  const move = `git config ${shellWord(`branch.${branch}.${LANE_BASE_KEY}`)} ${shellWord(base)}`;
  throw new LandRefusal(`${branch} was claimed on ${claimedOn}, but ${dir} has ${base} checked out; nothing changed. Landing it here could bring commits of ${claimedOn} that ${base} lacks. Switch back (git switch ${shellWord(claimedOn)} in ${shellWord(dir)}) and land again, or move the lane on purpose: ${move}, then land again`);
}

/** Refuses a lane with no commit in common with the base: a rebase would replay all its history onto the base. */
function refuseUnrelated({ dir, base }, branch, baseSha) {
  if (runGit(dir, ['merge-base', baseSha, `${HEADS}${branch}`]).status === 0) return;
  throw new LandRefusal(`${branch} has no commit in common with ${base}: a rebase would replay its whole history onto ${base}; rebase it onto ${base} by hand, then land again`);
}

/**
 * Rebases the lane onto `baseSha`, in its own worktree, or in the base checkout (switched back to the base after) when it has
 * none. Used when no test runs. A rebase that stops is aborted, so the lane is left as it was. Returns the lane's full tip sha.
 */
function rebaseLane({ dir, base }, branch, worktree, baseSha) {
  const laneRef = `${HEADS}${branch}`;
  if (!gitFlag(dir, ['merge-base', '--is-ancestor', baseSha, laneRef])) {
    const where = worktree?.path ?? dir;
    // --reapply-cherry-picks: git's default drops a commit whose patch id pairs with a base commit, though its change (at another
    // place in a file) may not be on the base; a commit whose change is already there becomes empty and is still dropped.
    const rebase = ['rebase', '-q', '--reapply-cherry-picks', baseSha];
    const result = runGit(where, worktree ? rebase : [...rebase, branch]);
    if (result.status !== 0) {
      const aborted = runGit(where, ['rebase', '--abort']).status === 0;
      const back = worktree || runGit(dir, ['switch', '-q', base]).status === 0;
      const state = aborted && back ? `it was aborted, so ${branch} is as it was` : `finish or abort it by hand in ${where}, and check out ${base} in ${dir}`;
      throw new LandRefusal(`the rebase of ${branch} onto ${base} stopped (${firstLine(result.stderr || result.stdout)}); ${state}. Rebase it by hand (git rebase --reapply-cherry-picks ${base} in ${where}), then land again`);
    }
    if (!worktree) gitText(dir, ['switch', '-q', base]);
  }
  return gitText(dir, ['rev-parse', '--verify', `${laneRef}^{commit}`]);
}

/** Fast-forwards the base checkout from `baseSha` to `tip`. A base that moved meanwhile refuses. */
function fastForward({ dir, base }, branch, { baseSha, tip }) {
  const now = gitText(dir, ['rev-parse', '--verify', `${HEADS}${base}^{commit}`]);
  if (now !== baseSha) throw new LandRefusal(`${base} moved while landing (from ${baseSha} to ${now}); nothing landed, land again`);
  const result = runGit(dir, ['merge', '--ff-only', '-q', tip]);
  if (result.status !== 0) throw new LandRefusal(`git merge --ff-only of ${branch} (${tip}) into ${base} failed (${firstLine(result.stderr)}); nothing landed, land again`);
}

/**
 * Lands `branch` on the base checked out at `repo` up to the fast-forward and its `landed ...` line. Throws LandRefusal when it
 * refuses or stops; nothing has moved then. Returns the landing for finishLanding (after-landing.mjs).
 */
async function fastForwardLane({ branch, repo, test, testTimeoutSeconds }) {
  const checkout = openBase(repo);
  refuseUnclean('the base checkout', checkout.dir);
  const worktree = findLane(checkout, branch);
  refuseOtherBase(checkout, branch);
  if (worktree !== null) refuseUnclean(`the worktree of ${branch}`, worktree.path);
  const baseSha = gitText(checkout.dir, ['rev-parse', '--verify', `${HEADS}${checkout.base}^{commit}`]);
  refuseUnrelated(checkout, branch, baseSha);
  // read before the rebase moves it: the ledger check tells a re-run of this landing by it (after-landing.mjs isLandedBefore)
  const laneTip = gitText(checkout.dir, ['rev-parse', '--verify', `${HEADS}${branch}^{commit}`]);
  const tip = test === null
    ? rebaseLane(checkout, branch, worktree, baseSha)
    : await testRebasedTip(checkout, branch, worktree, { baseSha, command: test, timeoutSeconds: testTimeoutSeconds });
  // counted before the fast-forward: a git failure after it would leave a landing with no ledger line
  const count = gitText(checkout.dir, ['rev-list', '--count', `${baseSha}..${tip}`]);
  fastForward(checkout, branch, { baseSha, tip });
  console.log(`landed ${branch} on ${checkout.base} at ${tip} (${count} commit(s))`);
  return { checkout, branch, baseSha, laneTip, tip, count };
}

/**
 * Prints the tick after a landing (tick-after.mjs printTickAfterLand). Never throws, so land's exit stays its own: a tick that
 * fails, or a board module that fails to load (imported only here for that reason), is one `tick failed:` line on stderr.
 */
async function printTick(checkout) {
  try {
    const { printTickAfterLand } = await import('./tick-after.mjs');
    printTickAfterLand(checkout);
  } catch (error) {
    console.error(`tick failed: ${firstLine(String(error?.message ?? error))}`);
  }
}

/**
 * Starts the machine sync after a landing and prints its line (sync-after.mjs startSyncAfterLand, which never throws). A module
 * that fails to load (imported only here, as the tick's) is one `sync not started:` line, so land's exit stays its own.
 */
async function startSync(checkout) {
  try {
    const { startSyncAfterLand } = await import('./sync-after.mjs');
    const line = await startSyncAfterLand(checkout);
    if (line !== '') console.log(line);
  } catch (error) {
    console.log(`sync not started: ${firstLine(String(error?.message ?? error))}`);
  }
}

/**
 * Pushes the base after a landing and prints its lines (push.mjs pushAfterLand, which never throws). A module that fails to load
 * (imported only here, as the tick's) is one `not pushed:` line, so land's exit stays its own.
 */
async function pushAfter(landing) {
  try {
    const { pushAfterLand } = await import('./push.mjs');
    await pushAfterLand(landing);
  } catch (error) {
    console.log(`not pushed: ${firstLine(String(error?.message ?? error))}`);
  }
}

async function main(argv) {
  let options = null;
  let landing = null;
  try {
    options = parseArgs(argv);
    landing = await fastForwardLane(options);
    finishLanding(landing);
    return EXIT_LANDED;
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      return EXIT_USAGE;
    }
    console.error(error instanceof LandRefusal ? `land: ${error.message}` : error);
    return EXIT_REFUSED;
  } finally {
    // once `landed ...` printed, the base moved: the machines follow it and the tick shows the next round, also after a stop in
    // the clean-up (exit 1); the push goes first, also after such a stop, then the sync starts, so the tick shows it running
    if (landing !== null) await pushAfter(landing);
    if (landing !== null && options.sync) await startSync(landing.checkout);
    if (landing !== null && options.tick) await printTick(landing.checkout);
  }
}

process.exitCode = await main(process.argv.slice(2));
