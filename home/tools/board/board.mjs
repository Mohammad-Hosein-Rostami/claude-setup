// The board tool. `refresh` is the status line's detached board refresh (spec-p5 `r9-board`): it rewrites the session's board
// file (lib/refresh.mjs), the agents and git facts the status line draws, and prints nothing. The status line starts it after
// claiming a due refresh (claimBoardRefresh). `show` prints the board file as plain lines (lib/show.mjs) and writes nothing unless
// asked to refresh first: `board <session> at <iso> <fresh|stale N s>`, then per agent
// `agent <id> <type> <running|done|quiet N min> branch <branch|-> folder <wt|-> <doing|->`; `--refresh` runs one forced
// refresh first, `--json` prints the board file's JSON instead. `tick` is the boss's read-only sync after every agent report and
// every land (lib/tick.mjs): main, the lanes in flight with their agents (from one forced refresh), overlaps, strays, the plan's
// queue and the suggested next steps. `done` is tess's record that it returned: its verdict goes into the feature's tess mark at
// that sha (lib/tick-marks.mjs writeDone; with `--at`, only the mark written then; a feature of a remembered plan with no mark
// gets one), and only an `ok` there checks the feature; a must-fix also writes a `spot-found` trust line for each picked spot run
// of the feature (lib/ladder-spot.mjs), so a later ok never clears it; with `--proof`, the verdict of a piece's proof run at that sha is
// appended to the trust log (lib/trust-log.mjs), no plan needed. `start` claims the
// lane of a startable plan piece, or a snapshot for tess (then its mark), and prints the brief to send (lib/start.mjs); `--proof`
// claims a snapshot at a landed piece's sha for tess's proof run (lib/start-proof.mjs builds its brief); `--fix`
// first adds an off-plan fix to a plan as a piece (lib/start-fix.mjs). `peers` prints a short read-only status of main, the lanes
// in flight with their agents and files, the newest lands, the open proofs and, with `--piece`, what touches that piece's files
// (lib/peers.mjs); it writes nothing of its own. `trust` prints the evidence view of the proofs and fixes of the remembered and
// forgotten jobs, and with `--review` an evidence review brief (lib/trust-view.mjs).
// `ladder` records a run's layer in the trust log (`--start`, `--move`; lib/ladder.mjs), prints the ladder view (with `--files`
// or `--run`), with `--reopen` ends a layer-1 pause and with `--spot` or `--spot-rate` draws a run's spot check or sets its rate. `set-proof` records a layer-1 fix's
// proof on its fix piece before the build (lib/set-proof.mjs).
// Usage: node board.mjs refresh --session <id> [--force]
//        node board.mjs show [--session <id>] [--refresh] [--json]   (session default CLAUDE_CODE_SESSION_ID)
//        node board.mjs tick --repo <abs> [--plan <abs pieces.json>] [--session <id>] [--json]
//        node board.mjs tick --repo <abs> --plan <abs> --mark-tess <feature> --sha <40-hex>
//        node board.mjs tick --repo <abs> --forget-plan <abs pieces.json>
//        node board.mjs done --repo <abs> --job <slug> --tess <feature> --sha <40-hex> [--at <ISO>] --verdict ok|must-fix
//        node board.mjs done --repo <abs> --job <slug> --proof <piece> --sha <40-hex> --verdict pass|fail|vacuous --strength strong|weak [--detail <abs path>]
//        node board.mjs start --repo <abs> --piece <id> [--job <slug>] [--session <id>]   |   --tess <feature> [--job <slug>] [--qa <level>] [--session <id>]   |   --proof <piece> [--job <slug>] [--session <id>]
//        node board.mjs start --repo <abs> --fix <id> --files <path,...> --spec <text> [--branch <branch>] [--job <slug> --feature <feature>] --found owner|tess|spot|codex|other|none [--proof-of <piece>] [--session <id>]
//        node board.mjs peers --repo <abs> [--job <slug>] [--piece <id>] [--since <40-hex>] [--session <id>]   (session default CLAUDE_CODE_SESSION_ID)
//        node board.mjs trust --repo <abs> [--job <slug>] [--review]
//        node board.mjs ladder --repo <abs> --start <run> --layer <1|2|3> --why <text>   |   --move <run> --layer <2|3> --stage entry|built|landed [--found owner|tess|spot|codex|other] --why <text>
//        node board.mjs ladder --repo <abs> [--files <path,...> | --run <id>]
//        node board.mjs ladder --repo <abs> --reopen --why <text>
//        node board.mjs ladder --repo <abs> --spot <run>   |   --spot-rate <0-10> --why <text>
//        node board.mjs set-proof --repo <abs> --piece <id> [--job <slug>] --proof <command> [--guard <command>] [--replace]
// Exit: refresh 0 after a refresh (written or not: a refresh never fails loudly); show 0 shown, 1 no board file for the session
// (it prints the refresh command to run); tick 0 shown, 1 findings, 2 usage or a bad plan (lib/tick.mjs); done 0 recorded, 1 the
// feature's mark is at another sha or `--at`, 2 usage (no mark and no remembered plan, a feature not in it, a sha not on the base)
// or marks that cannot be read or written, or a must-fix whose spot-found record is not written, done --proof 0 recorded, 2 usage
// (nothing written) or the record not written;
// start 0 started or brief again, 1 refused, 2 usage (lib/start.mjs); peers 0 shown, 2 usage (lib/peers.mjs); trust 0 shown, 2 usage (lib/trust-view.mjs);
// ladder 0 recorded or shown, 1 refused, 2 usage (lib/ladder.mjs); set-proof 0 recorded, 1 refused, 2 usage (lib/set-proof.mjs); 2 usage.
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
  + '       board.mjs done --repo <abs> --job <slug> --tess <feature> --sha <40-hex> [--at <ISO>] --verdict ok|must-fix\n'
  + '       board.mjs done --repo <abs> --job <slug> --proof <piece> --sha <40-hex> --verdict pass|fail|vacuous --strength strong|weak [--detail <abs path>]\n'
  + '       board.mjs start --repo <abs> --piece <id> [--job <slug>] [--session <id>] | --tess <feature> [--job <slug>] [--qa <level>] [--session <id>] | --proof <piece> [--job <slug>] [--session <id>]\n'
  + '       board.mjs start --repo <abs> --fix <id> --files <path,...> --spec <text> [--branch <branch>] [--job <slug> --feature <feature>] --found owner|tess|spot|codex|other|none [--proof-of <piece>] [--session <id>]\n'
  + '       board.mjs peers --repo <abs> [--job <slug>] [--piece <id>] [--since <40-hex>] [--session <id>]\n'
  + '       board.mjs trust --repo <abs> [--job <slug>] [--review]\n'
  + '       board.mjs ladder --repo <abs> --start <run> --layer <1|2|3> --why <text> | --move <run> --layer <2|3> --stage entry|built|landed [--found owner|tess|spot|codex|other] --why <text>\n'
  + '       board.mjs ladder --repo <abs> [--files <path,...> | --run <id>]\n'
  + '       board.mjs ladder --repo <abs> --reopen --why <text>\n'
  + '       board.mjs ladder --repo <abs> --spot <run> | --spot-rate <0-10> --why <text>\n'
  + '       board.mjs set-proof --repo <abs> --piece <id> [--job <slug>] --proof <command> [--guard <command>] [--replace]';
const SCRIPT = fileURLToPath(import.meta.url);
const SHORT_SHA = 8;
const DONE_EXIT = Object.freeze({ recorded: 0, noMark: 1, usage: 2 });
const MAX_DETAIL_CHARS = 1024; // the detail path: macOS PATH_MAX; also keeps the trust line under 4 KB (one O_APPEND write)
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
 * The job's plan among the repository's remembered ones (tick-jobs.mjs readJobs), or null; a remembered plan that cannot be
 * read is skipped, as a done on an existing mark needs no plan.
 */
async function rememberedPlan(repo, job) {
  const [{ UsageError }, { readJobs }, { readPlan }] = await Promise.all([
    import('../git-tidy/lib/git.mjs'), import('./lib/tick-jobs.mjs'), import('./lib/tick-plan.mjs'),
  ]);
  for (const path of readJobs(repo.dir).plans) {
    try {
      const plan = readPlan(path, repo);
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

/**
 * The `done` command, tess's record that it returned: writes tess's verdict into the job's tess mark of the feature at
 * that sha (tick-marks.mjs writeDone, under the marks lock) and prints `done <feature> at <sha8>: <verdict>`. A feature with no
 * mark gets one with the verdict, when its job is a remembered plan. A must-fix then also appends a `spot-found` trust line for
 * each picked spot run of the feature (ladder-spot.mjs recordSpotFound), so a later `ok` never clears it. Imported only when run, as tick is: refresh must never fail
 * on a module only these commands need.
 * @param {string[]} args the arguments after `done`
 * @returns {Promise<number>} the exit code (DONE_EXIT): usage also when the `spot-found` record of a must-fix is not written
 */
async function done(args) {
  if (args.includes('--proof')) return doneProof(args);
  const [{ UsageError }, { openRepo }, { writeDone }, { recordSpotFound }] = await Promise.all([
    import('../git-tidy/lib/git.mjs'), import('../git-tidy/lib/repo.mjs'), import('./lib/tick-marks.mjs'), import('./lib/ladder-spot.mjs'),
  ]);
  const [repoDir, job, feature, sha, at, verdict] = ['--repo', '--job', '--tess', '--sha', '--at', '--verdict'].map((name) => flagValue(args, name));
  try {
    if (!isAbsolute(repoDir ?? '')) throw new UsageError(`done needs --repo <absolute path of the main checkout>. ${USAGE}`);
    if (args.includes('--at') && at === undefined) throw new UsageError(`--at needs the ISO time of the tess mark. ${USAGE}`);
    const repo = openRepo(repoDir, null);
    // writeDone checks job, feature, sha, at and verdict first, so the names printed below are plain ones
    const plan = await rememberedPlan(repo, job);
    const result = writeDone({ repo, job, plan, feature, sha, at: at ?? null, verdict });
    const sha8 = sha.slice(0, SHORT_SHA);
    if (result.file === null) {
      const why = result.markSha === sha
        ? `it was marked again at ${cleanText(result.markAt, PLAIN_LOOK)} (a later tess)`
        : `its mark is at ${result.markSha.slice(0, SHORT_SHA)}`;
      console.error(`no tess mark for ${feature} at ${sha8}: ${why}`);
      return DONE_EXIT.noMark;
    }
    if (verdict === 'must-fix' && !recordSpotFound(repo, { job, feature, sha, plan })) {
      console.error(`board done: the spot-found record of ${feature} at ${sha8} was not written (the trust log cannot be read or written)`);
      return DONE_EXIT.usage;
    }
    console.log(`done ${feature} at ${sha8}: ${verdict}${result.markedNow ? ' (marked now: no tess mark was there)' : ''}`);
    return DONE_EXIT.recorded;
  } catch (error) {
    return doneFailure(error, UsageError);
  }
}

/** The first problem with the arguments of `done --proof`, or null; `flags` are the values read by flagValue. */
function proofDoneProblem(args, flags, { FULL_SHA, isName, isPrintableLine, PROOF_VERDICTS, PROOF_STRENGTHS }) {
  const { repoDir, job, piece, sha, verdict, strength, detail } = flags;
  if (!isAbsolute(repoDir ?? '')) return 'done needs --repo <absolute path of the main checkout>';
  if (args.includes('--tess') || args.includes('--at')) return 'done --proof takes no --tess or --at';
  if (!isName(job) || !isName(piece)) return '--job and --proof need names of letters, digits, - and _';
  if (!FULL_SHA.test(sha ?? '')) return '--sha needs the full 40-hex sha the proof ran on (the landed commit)';
  if (!PROOF_VERDICTS.includes(verdict)) return `--verdict takes ${PROOF_VERDICTS.join(', ')}`;
  if (!PROOF_STRENGTHS.includes(strength)) return '--strength takes strong or weak (how much the proof shows: home/agents/tess.md Proof mode)';
  if (args.includes('--detail') && !(isAbsolute(detail ?? '') && isPrintableLine(detail, MAX_DETAIL_CHARS))) {
    return `--detail needs an absolute path of one line, at most ${MAX_DETAIL_CHARS} characters`;
  }
  return null;
}

/**
 * The `done --proof` command: appends a `proof` event, the verdict of a piece's proof run at a sha, to the repository's trust
 * log (trust-log.mjs) and prints `done proof <piece> at <sha8>: <verdict>`. It needs no plan.
 * @param {string[]} args the arguments after `done`
 * @returns {Promise<number>} the exit code (DONE_EXIT): recorded, or usage (nothing written, or the record not written)
 */
async function doneProof(args) {
  const [{ UsageError }, { openRepo }, tickPlan, trustLog] = await Promise.all([
    import('../git-tidy/lib/git.mjs'), import('../git-tidy/lib/repo.mjs'), import('./lib/tick-plan.mjs'), import('./lib/trust-log.mjs'),
  ]);
  const [repoDir, job, piece, sha, verdict, strength, detail] =
    ['--repo', '--job', '--proof', '--sha', '--verdict', '--strength', '--detail'].map((name) => flagValue(args, name));
  try {
    const problem = proofDoneProblem(args, { repoDir, job, piece, sha, verdict, strength, detail }, { ...tickPlan, ...trustLog });
    if (problem !== null) throw new UsageError(`${problem}. ${USAGE}`);
    const repo = openRepo(repoDir, null);
    const sha8 = sha.slice(0, SHORT_SHA);
    const event = { kind: 'proof', job, piece, sha, verdict, strength, ...(detail === undefined ? {} : { detail }) };
    if (!trustLog.appendTrust(repo.dir, event)) {
      console.error(`board done: the proof record of ${piece} at ${sha8} was not written (the trust log cannot be made or written)`);
      return DONE_EXIT.usage;
    }
    console.log(`done proof ${piece} at ${sha8}: ${verdict}`);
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
 * The `trust` command: prints the proof and fix numbers of the jobs (lib/trust-view.mjs runTrust). Imported only when run, as
 * tick is: refresh must never fail on a module only trust needs.
 */
async function trust(args) {
  const { runTrust } = await import('./lib/trust-view.mjs');
  return runTrust(args);
}

/**
 * The `ladder` command records a run's layer (lib/ladder.mjs runLadder). Imported only when run, as tick is: refresh must never
 * fail on a module only ladder needs.
 */
async function ladder(args) {
  const { runLadder } = await import('./lib/ladder.mjs');
  return runLadder(args);
}

/**
 * The `set-proof` command records a fix piece's proof (lib/set-proof.mjs runSetProof). Imported only when run, as tick is:
 * refresh must never fail on a module only set-proof needs.
 */
async function setProof(args) {
  const { runSetProof } = await import('./lib/set-proof.mjs');
  return runSetProof(args);
}

function main(args, session) {
  if (args[0] === 'show') return show(session, args);
  if (args[0] === 'tick') return tick(session, args.slice(1));
  if (args[0] === 'done') return done(args.slice(1));
  if (args[0] === 'start') return start(session, args.slice(1));
  if (args[0] === 'peers') return peers(session, args.slice(1));
  if (args[0] === 'trust') return trust(args.slice(1));
  if (args[0] === 'ladder') return ladder(args.slice(1));
  if (args[0] === 'set-proof') return setProof(args.slice(1));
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
