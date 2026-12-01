// The board tool. `refresh` is the status line's detached board refresh (spec-p5 `r9-board`): it rewrites the session's board
// file (lib/refresh.mjs), the agents and git facts the status line draws, and prints nothing. The status line starts it after
// claiming a due refresh (claimBoardRefresh). `show` prints the board file as plain lines (lib/show.mjs) and writes nothing unless
// asked to refresh first: `board <session> at <iso> <fresh|stale N s>`, then per agent
// `agent <id> <type> <running|done|quiet N min> branch <branch|-> folder <wt|-> <doing|->`; `--refresh` runs one forced
// refresh first, `--json` prints the board file's JSON instead. `tick` is the boss's read-only sync after every agent report and
// every land (lib/tick.mjs): main, the lanes in flight with their agents (from one forced refresh), overlaps, strays, the plan's
// queue and the suggested next steps. `done` is tess's record that it returned: its verdict goes into the feature's tess mark at
// that sha (lib/tick-marks.mjs writeDone; with `--at`, only the mark written then; a feature of a remembered plan with no mark
// gets one), and only an `ok` there checks the feature;
// with `--tests <piece>`, tess's tests-first result for a piece (`ready` on its `test/*` branch, or `none` with why) is checked and
// printed (lib/done-tests.mjs), for a piece of a remembered plan; `--tess` with `--tests <test/a,test/b>` also checks the branches.
// `start` claims the lane of a startable plan piece, or a snapshot for tess (then its mark), and prints the brief to send (lib/start.mjs); `--fix`
// first adds an off-plan fix to a plan as a piece (lib/start-fix.mjs). `peers` prints a short read-only status of main, the lanes
// in flight with their agents and files, the newest lands and, with `--piece`, what touches that piece's files
// (lib/peers.mjs); it writes nothing of its own.
// `ladder` records a job's layer (`--start`, `--move`; lib/ladder.mjs). `start --check` prints lex's check brief for a layer-1
// branch or a layer-2 job, and `done --check` records lex's verdict in the layer record (lib/start-check.mjs).
// Usage: node board.mjs refresh --session <id> [--force]
//        node board.mjs show [--session <id>] [--refresh] [--json]   (session default CLAUDE_CODE_SESSION_ID)
//        node board.mjs tick --repo <abs> [--plan <abs pieces.json>] [--session <id>] [--json]
//        node board.mjs tick --repo <abs> --plan <abs> --mark-tess <feature> --sha <40-hex>
//        node board.mjs tick --repo <abs> --forget-plan <abs pieces.json>
//        node board.mjs done --repo <abs> --job <slug> --tess <feature> --sha <40-hex> [--at <ISO>] --verdict ok|must-fix [--tests <test/a,test/b>]
//        node board.mjs done --repo <abs> --job <slug> --tests <piece> (--branch test/<topic> --verdict ready | --verdict none --why <text>) [--why <text>]
//        node board.mjs start --repo <abs> --piece <id> [--job <slug>] [--session <id>]   |   --tess <feature> [--job <slug>] [--qa <level>] [--session <id>]
//        node board.mjs done --repo <abs> --check <branch> --sha <tip 40-hex> --verdict land|layer2 --why <text>   |   --check <job> --verdict go|stop --why <text>
//        node board.mjs start --repo <abs> --check <branch|job> [--session <id>]
//        node board.mjs start --repo <abs> --fix <id> --files <path,...> --spec <text> [--branch <branch>] [--job <slug> --feature <feature>] [--found <who>] [--proof-of <piece>] [--session <id>]
//        node board.mjs peers --repo <abs> [--job <slug>] [--piece <id>] [--since <40-hex>] [--session <id>]   (session default CLAUDE_CODE_SESSION_ID)
//        node board.mjs ladder --repo <abs> --start <job> --layer <1|2|3> --why <text>   |   --move <job> --layer <2|3> --why <text>
// Exit: refresh 0 after a refresh (written or not: a refresh never fails loudly); show 0 shown, 1 no board file for the session
// (it prints the refresh command to run); tick 0 shown, 1 findings, 2 usage or a bad plan (lib/tick.mjs); done 0 recorded, 1 the
// feature's mark is at another sha or `--at`, 2 usage (no mark and no remembered plan, a feature not in it, a sha not on the base)
// or marks that cannot be read or written (2), done --tests 0 recorded, 1 refused (no remembered plan of the job, the piece not in it,
// a branch that is no test branch), 2 usage (nothing written); done --check 0 recorded, 1 refused, 2 usage;
// start 0 started or brief again, 1 refused, 2 usage (lib/start.mjs); peers 0 shown, 2 usage (lib/peers.mjs);
// ladder 0 recorded or shown, 1 refused, 2 usage (lib/ladder.mjs); 2 usage.
import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isSessionId } from '../../hooks/lib/session-store.mjs';
import { cleanText } from './lib/clean-text.mjs';
import { findTranscript, readBoard, refreshBoard, tickBoard } from './lib/refresh.mjs';
import { showLines } from './lib/show.mjs';

const USAGE = 'usage: board.mjs refresh --session <id> [--force]\n       board.mjs show [--session <id>] [--refresh] [--json]\n'
  + '       board.mjs tick --repo <abs> [--plan <abs pieces.json>] [--session <id>] [--json] (run `board.mjs tick` for all of it)\n'
  + '       board.mjs tick --repo <abs> --forget-plan <abs pieces.json>\n'
  + '       board.mjs done --repo <abs> --job <slug> --tess <feature> --sha <40-hex> [--at <ISO>] --verdict ok|must-fix [--tests <test/a,test/b>]\n'
  + '       board.mjs done --repo <abs> --job <slug> --tests <piece> (--branch test/<topic> --verdict ready | --verdict none --why <text>) [--why <text>]\n'
  + '       board.mjs start --repo <abs> --piece <id> [--job <slug>] [--session <id>] | --tess <feature> [--job <slug>] [--qa <level>] [--session <id>]\n'
  + '       board.mjs done --repo <abs> --check <branch> --sha <tip 40-hex> --verdict land|layer2 --why <text> | --check <job> --verdict go|stop --why <text>\n'
  + '       board.mjs start --repo <abs> --check <branch|job> [--session <id>]\n'
  + '       board.mjs start --repo <abs> --fix <id> --files <path,...> --spec <text> [--branch <branch>] [--job <slug> --feature <feature>] [--found <who>] [--proof-of <piece>] [--session <id>]\n'
  + '       board.mjs peers --repo <abs> [--job <slug>] [--piece <id>] [--since <40-hex>] [--session <id>]\n'
  + '       board.mjs ladder --repo <abs> --start <job> --layer <1|2|3> --why <text> | --move <job> --layer <2|3> --why <text>';
const SCRIPT = fileURLToPath(import.meta.url);
const SHORT_SHA = 8;
const DONE_EXIT = Object.freeze({ recorded: 0, noMark: 1, usage: 2 });
// cleanText reads only `ascii` from a look: plain lines keep non-ASCII names as they are and carry no colour
const PLAIN_LOOK = { ascii: false };

function flagValue(args, name) {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

const refreshNow = (session, force) => refreshBoard({ session, transcriptPath: findTranscript(session), cwd: process.cwd() }, { force });

/** The `show` command: prints the session's board; returns the exit code. */
function show(session, args) {
  if (!isSessionId(session)) {
    console.error(USAGE);
    return 2;
  }
  if (args.includes('--refresh')) refreshNow(session, true);
  const board = readBoard(session);
  if (board === null) {
    console.error(`no board file for session ${session}; write one with: node ${SCRIPT} refresh --session ${session} --force`);
    return 1;
  }
  console.log(args.includes('--json') ? JSON.stringify(board) : showLines(board, Date.now()).join('\n'));
  return 0;
}

/**
 * The `tick` command; returns the exit code. Imported only when run: tick reads the land ledger (../land/ledger.mjs), and
 * `refresh`, which the status line starts every few seconds, must never fail on a module only tick needs.
 */
async function tick(session, args) {
  const { runTick } = await import('./lib/tick.mjs');
  return runTick(args, () => tickBoard(session));
}

/**
 * The job's plan among the repository's remembered ones (tick-jobs.mjs readJobs), with the board's added fix pieces
 * (lib/added-pieces.mjs), or null; a remembered plan that cannot be read is skipped, as a done on an existing mark needs no plan.
 */
async function rememberedPlan(repo, job) {
  const [{ UsageError }, { readJobs }, { readJobPlan }] = await Promise.all([
    import('../git-tidy/lib/git.mjs'), import('./lib/tick-jobs.mjs'), import('./lib/added-pieces.mjs'),
  ]);
  for (const path of readJobs(repo.dir).plans) {
    try {
      const plan = readJobPlan(path, repo);
      if (plan.job === job) return plan;
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
    }
  }
  return null;
}

/** What `done` prints for a failure, and its exit code; a git message may quote a path, so each line is cleaned, as tick does. */
function doneFailure(error, UsageError) {
  const why = error.message.split('\n').map((line) => cleanText(line, PLAIN_LOOK)).join('\n');
  console.error(`board done: ${error instanceof UsageError ? '' : 'unexpected failure: '}${why}`);
  return DONE_EXIT.usage;
}

/** Why the feature has no tess mark at `sha`: marked again by a later tess, or its mark is at another sha. */
function noMarkReason(result, sha) {
  if (result.markSha === sha) return `it was marked again at ${cleanText(result.markAt, PLAIN_LOOK)} (a later tess)`;
  return `its mark is at ${result.markSha.slice(0, SHORT_SHA)}`;
}

/**
 * `done --check`: lex's verdict of a part or a first check (lib/start-check.mjs doneCheck); same imports-when-run rule as `done`.
 * @param {string[]} args the arguments after `done`
 * @returns {Promise<number>} the exit code (DONE_EXIT)
 */
async function doneCheck(args) {
  const [{ UsageError }, { openRepo }, { doneCheck: record }] = await Promise.all([
    import('../git-tidy/lib/git.mjs'), import('../git-tidy/lib/repo.mjs'), import('./lib/start-check.mjs'),
  ]);
  const [repoDir, target, sha, verdict, why] = ['--repo', '--check', '--sha', '--verdict', '--why'].map((name) => flagValue(args, name));
  try {
    if (!isAbsolute(repoDir ?? '')) throw new UsageError(`done needs --repo <absolute path of the main checkout>. ${USAGE}`);
    const result = record(openRepo(repoDir, null), { target, sha, verdict, why });
    (result.exit === DONE_EXIT.recorded ? console.log : console.error)(result.lines.join('\n'));
    return result.exit;
  } catch (error) {
    return doneFailure(error, UsageError);
  }
}

/**
 * The `done` command, tess's record that it returned: writes tess's verdict into the job's tess mark of the feature at
 * that sha (tick-marks.mjs writeDone, under the marks lock) and prints `done <feature> at <sha8>: <verdict>`. A feature with no
 * mark gets one with the verdict, when its job is a remembered plan. `--tests` without `--tess` is lib/done-tests.mjs
 * runDoneTests, and `--tess` with `--tests` checks the feature's test branches (parseTestBranches). Imported only when run, as tick is: refresh must never fail on a module only these commands need.
 * @param {string[]} args the arguments after `done`
 * @returns {Promise<number>} the exit code (DONE_EXIT)
 */
async function done(args) {
  if (args.includes('--check')) return doneCheck(args);
  if (args.includes('--tests') && !args.includes('--tess')) {
    return (await import('./lib/done-tests.mjs')).runDoneTests(args, { flagValue, usage: USAGE, doneFailure, rememberedPlan });
  }
  const [{ UsageError }, { openRepo }, { writeDone }, { parseTestBranches }] = await Promise.all([
    import('../git-tidy/lib/git.mjs'), import('../git-tidy/lib/repo.mjs'), import('./lib/tick-marks.mjs'),
    import('./lib/done-tests.mjs'),
  ]);
  const [repoDir, job, feature, sha, at, verdict] = ['--repo', '--job', '--tess', '--sha', '--at', '--verdict'].map((name) => flagValue(args, name));
  try {
    if (!isAbsolute(repoDir ?? '')) throw new UsageError(`done needs --repo <absolute path of the main checkout>. ${USAGE}`);
    if (args.includes('--at') && at === undefined) throw new UsageError(`--at needs the ISO time of the tess mark. ${USAGE}`);
    const repo = openRepo(repoDir, null);
    if (args.includes('--tests')) parseTestBranches(repo, flagValue(args, '--tests'));
    // writeDone checks job, feature, sha, at and verdict first, so the names printed below are plain ones
    const plan = await rememberedPlan(repo, job);
    const result = writeDone({ repo, job, plan, feature, sha, at: at ?? null, verdict });
    const sha8 = sha.slice(0, SHORT_SHA);
    if (result.file === null) {
      console.error(`no tess mark for ${feature} at ${sha8}: ${noMarkReason(result, sha)}`);
      return DONE_EXIT.noMark;
    }
    console.log(`done ${feature} at ${sha8}: ${verdict}${result.markedNow ? ' (marked now: no tess mark was there)' : ''}`);
    return DONE_EXIT.recorded;
  } catch (error) {
    return doneFailure(error, UsageError);
  }
}

/**
 * The `start` command: claims a piece's lane or a tess snapshot and prints the brief (lib/start.mjs runStart). Imported only
 * when run, as tick is: refresh must never fail on a module only start needs.
 */
async function start(session, args) {
  const { runStart } = await import('./lib/start.mjs');
  return runStart(args, session);
}

/**
 * The `peers` command: prints the short read-only status around a piece (lib/peers.mjs runPeers). Imported only when run, as
 * tick is: refresh must never fail on a module only peers needs.
 */
async function peers(session, args) {
  const { runPeers } = await import('./lib/peers.mjs');
  return runPeers(args, session);
}

/**
 * The `ladder` command records a run's layer (lib/ladder.mjs runLadder). Imported only when run, as tick is: refresh must never
 * fail on a module only ladder needs.
 */
async function ladder(args) {
  const { runLadder } = await import('./lib/ladder.mjs');
  return runLadder(args);
}

function main(args, session) {
  if (args[0] === 'show') return show(session, args);
  if (args[0] === 'tick') return tick(session, args.slice(1));
  if (args[0] === 'done') return done(args.slice(1));
  if (args[0] === 'start') return start(session, args.slice(1));
  if (args[0] === 'peers') return peers(session, args.slice(1));
  if (args[0] === 'ladder') return ladder(args.slice(1));
  if (args[0] !== 'refresh') {
    console.error(USAGE);
    return 2;
  }
  refreshNow(session, args.includes('--force'));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  // the session is resolved here, not in main, so main's dispatch stays within the complexity cap of 10
  const session = flagValue(args, '--session') ?? process.env.CLAUDE_CODE_SESSION_ID;
  process.exitCode = await main(args, session);
}
