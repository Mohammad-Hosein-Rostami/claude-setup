// Purpose: `board tick`, the boss's sync after every agent report and every land (boss-integrator design, section 3): the base's
//   state, the side findings to tidy, one line per lane in flight, the test branches not landed (tick-tests.mjs), the overlaps and
//   strays among their files, each open job's queue (tick-queue.mjs), and the steps to run next (tick-do.mjs; the lines:
//   tick-lines.mjs).
//   The jobs are every plan the repository's ticks remember (tick-jobs.mjs): each `--plan` is added to that list, only
//   `--forget-plan` removes one. `--mark-tess` records that tess was started on a feature.
// Exports: TICK_USAGE, runTick(args, loadBoard) -> exit code, syncFacts(repo) -> the sync facts | null (also land's sync after a
//   landing, land/sync-after.mjs).
// Facts: the base is git-tidy's (openRepo: the branch checked out in the main checkout, by its own name; the `main` key holds it);
//   its findings from git-tidy check (runCheck), split by kind: the base's own findings block new work, the side ones (other refs and
//   folders, SIDE_KINDS) only go on the `tidy` line; the lanes are the lane pool's folders that hold a branch (tick-lanes.mjs), each with
//   its commits and files against the base (git) plus the declared files of the plan piece on its branch, the base it was
//   claimed on (base-record.mjs readLaneBase; a lane of another base is never ready: land refuses it here) and
//   its agent from the session's board (tick-lanes.mjs agentOn: by branch or its dev's label, since the claim); landed pieces from the
//   land ledger (a land of the piece's branch made after the plan's base, tick-jobs.mjs landsOfPlan; an unreadable ledger is one
//   line, never exit 2); tess marks from tick-marks.mjs; features judged in tick-features.mjs (a mark covers the
//   lands its sha holds); the live tess agents and the pool folders their names name (`lane-<n>`, as `board start`
//   names them), and the board's agents (how many run, and for the agents line), from the board; each job's ledger lands
//   (for its pace on the job line, tick-pace.mjs); in the setup's own repository (trusted-repos.mjs) with its sync
//   script, the sync record and whether a sync runs (sync-record.mjs); the last agent-tree sync record (agent-tree README), read
//   only. When the board could not be read whole (`agentsProblem`, refresh.mjs tickBoard), no lane is ready and tick-do.mjs
//   prints only sync lines. Nothing comes from an agent's words.
//   The trust log and ledger (tick-proofs.mjs) give each landed piece with a proof its latest record, fix, `run`, `layer`, `movedAfter`,
//   linked test lands and re-grade state, and the fix pieces whose run moved up before their land (out of the queue, tick-queue.mjs).
//   An unreadable log feeds one `proof unknown` line and the rest of the tick prints.
//   `BOARD_PROOFS=off` disables proof lines and the job-done hold.
// Invariants: writes only the remembered plans list (an add or a forget; under its lock; a forget that removed a plan also appends
//   one `job` event to the trust log), with `--mark-tess` the job's
//   marks file (under its lock), and openRepo's one-time mark of the checked-out base (git config `branch.<base>.cs-base`,
//   repo.mjs), and nothing else. Every branch name, path and agent name is printed through clean-text.mjs cleanText, so no
//   control character reaches the terminal. `next:` only suggests: the boss decides. A remembered plan that
//   cannot be read, or a list that cannot be read, is a line and the rest still prints; a `--plan` given now is checked first.
//   Exit 0 shown, 1 findings (an overlap, a stray, a clash, a git-tidy check finding on the base or on the side, a plan or the
//   list that cannot be read), 2 usage (a bad flag, no repository, a bad `--plan` or marks file) and any unexpected failure (1
//   must only ever mean findings).
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { storeRoot } from '../../agent-tree/lib/store.mjs';
import { runCheck } from '../../git-tidy/lib/check.mjs';
import { UsageError, gitText } from '../../git-tidy/lib/git.mjs';
import { commonDirOf } from '../../git-tidy/lib/lane-slots.mjs';
import { openRepo } from '../../git-tidy/lib/repo.mjs';
import { readLandEntries } from '../../land/ledger.mjs';
import { readSessionFile } from '../../../hooks/lib/session-store.mjs';
import { readJobPlan } from './added-pieces.mjs';
import { jsonText } from './clean-text.mjs';
import { FIX_PREFIX } from './start-fix.mjs';
import { isSyncablePath, readSyncRecord, syncRunning } from './sync-record.mjs';
import { pieceBranch, planState } from './tick-features.mjs';
import { clashesOf, forgetPlan, landsOfPlan, readJobs, rememberPlans } from './tick-jobs.mjs';
import { agentOn, foldersOf, laneOf, liveTessOf, withDeclaredFiles } from './tick-lanes.mjs';
import { clean, isMainAgent, short, tickLines } from './tick-lines.mjs';
import { readMarks, writeMark } from './tick-marks.mjs';
import { isProofOpen, proofsOf, readTrustLog } from './tick-proofs.mjs';
import { queuesOf, straysOf } from './tick-queue.mjs';
import { testBranches } from './tick-tests.mjs';
import { jobPieces, trustCounts } from './trust-counts.mjs';
import { appendTrust } from './trust-log.mjs';
import { trustedRepos } from './trusted-repos.mjs';
import { jobEvent } from './trust-view.mjs';

export const TICK_USAGE = 'usage: board.mjs tick --repo <abs main checkout> [--plan <abs pieces.json>]... [--session <id>] [--json]\n'
  + '       board.mjs tick --repo <abs> --plan <abs> --mark-tess <feature> --sha <40-hex>\n'
  + '       board.mjs tick --repo <abs> --forget-plan <abs pieces.json>';
const EXIT = Object.freeze({ shown: 0, findings: 1, usage: 2 });
// `--session` is board.mjs's (the board it loads); taken here only so it is no unknown argument. `--plan` may repeat (a list).
const VALUE_FLAGS = Object.freeze({
  '--repo': 'repo', '--plan': 'plans', '--forget-plan': 'forgetPlan', '--mark-tess': 'markTess', '--sha': 'sha', '--session': 'session',
});
const ABSOLUTE_PATH = /^(\/|[A-Za-z]:[\\/])/;
const FULL_SHA = /^[0-9a-f]{40}$/;
const SYNC_SCRIPT = join('scripts', 'sync-machines.mjs'); // the setup's own sync: the tick shows its record only there
const TREE_SYNC_RECORD = 'last-sync'; // `<agent-tree store>/last-sync.json`, written by agent-tree's sync (lib/sync.mjs)
const TREE_SYNC_MAX_BYTES = 4096; // that record is one short JSON object: a bigger file was not written by it
const PROOFS_OFF = 'off'; // plan v3 Decision 5: BOARD_PROOFS=off in the boss's environment stops proof lines and the job-done hold
// git-tidy check kinds about other refs and folders, not main: a leftover there must not stop the round, so they go on the `tidy`
// line. Every other kind (dirty-base, merge-commit, stale-checkout, and any kind check.mjs adds later) counts as main: fail safe.
const SIDE_KINDS = new Set(['tangled-ref', 'merged-branch', 'merged-tag', 'merged-worktree', 'stale-worktree', 'superseded-copy', 'agent-leftover']);

function parseTickArgs(args) {
  const options = { repo: null, plans: [], forgetPlan: null, markTess: null, sha: null, session: null, json: false };
  for (let at = 0; at < args.length; at++) {
    const name = VALUE_FLAGS[args[at]];
    if (args[at] === '--json') options.json = true;
    else if (name === undefined) throw new UsageError(`unknown argument ${JSON.stringify(args[at])} for tick. ${TICK_USAGE}`);
    else if (args[at + 1] === undefined || args[at + 1].startsWith('--')) throw new UsageError(`${args[at]} needs a value. ${TICK_USAGE}`);
    else if (Array.isArray(options[name])) options[name].push(args[++at]);
    else options[name] = args[++at];
  }
  checkTickOptions(options);
  return options;
}

/**
 * The checks across flags (S6): --repo always and absolute, each plan path absolute, --sha only with --mark-tess, a mark with
 * exactly one --plan and a full sha, --forget-plan with --repo alone.
 */
function checkTickOptions(options) {
  if (!ABSOLUTE_PATH.test(options.repo ?? '')) throw new UsageError(`tick needs --repo <absolute path of the main checkout>. ${TICK_USAGE}`);
  const relative = [...options.plans, options.forgetPlan ?? '/'].find((path) => !ABSOLUTE_PATH.test(path));
  if (relative !== undefined) throw new UsageError(`a plan path must be absolute, got ${JSON.stringify(relative)}`);
  if (options.markTess === null && options.sha !== null) throw new UsageError(`--sha goes with --mark-tess. ${TICK_USAGE}`);
  const isMarkComplete = options.plans.length === 1 && FULL_SHA.test(options.sha ?? '');
  if (options.markTess !== null && !isMarkComplete) throw new UsageError(`--mark-tess needs one --plan <abs pieces.json> and --sha <full 40-character main sha>. ${TICK_USAGE}`);
  const isForgetAlone = options.plans.length === 0 && options.markTess === null && !options.json;
  if (options.forgetPlan !== null && !isForgetAlone) throw new UsageError(`--forget-plan goes with --repo alone. ${TICK_USAGE}`);
}

/** The land ledger, or no entries and why when it cannot be read: a broken ledger must not hide main and the lanes. */
function landLedger(repoDir) {
  try {
    return { ...readLandEntries(repoDir), unreadable: null };
  } catch (error) {
    return { entries: [], skipped: 0, unreadable: error.message.split('\n')[0] };
  }
}

/**
 * Whether `repo` is the setup's own repository: the one holding this running code (trusted-repos.mjs, by the file system). A
 * lookup that fails (a git folder gone or not readable, git that cannot name the common dir) means it is not: only the sync line
 * is lost then, never the rest of the tick.
 */
function isSetupRepo(repo) {
  const setup = trustedRepos({ sessionFolder: null }).repos[0];
  if (setup === undefined) return false;
  try {
    return realpathSync.native(setup.common) === realpathSync.native(commonDirOf(repo));
  } catch {
    return false; // see above: the sync line is optional, so no lookup of it may stop the tick (exit 2)
  }
}

/**
 * The sync facts, null outside the setup's own repository or without its sync script: the script, whether sync takes the
 * repository's path, its last record (`{ unreadable }` when it cannot be read) and whether a sync runs; a run lock that cannot
 * be read (a link, a folder: sync refuses to run then too) is `lockProblem`, and the rest of the tick still prints. Only
 * `repo.dir` is read, so land (land/sync-after.mjs) passes `{ dir }` and opens no repository outside the setup's own.
 */
export function syncFacts(repo) {
  const script = join(repo.dir, SYNC_SCRIPT);
  if (!existsSync(script) || !isSetupRepo(repo)) return null;
  const facts = { script, isSyncable: isSyncablePath(repo.dir), record: readSyncRecord(repo.dir) };
  try {
    return { ...facts, isRunning: syncRunning(), lockProblem: null };
  } catch (error) {
    return { ...facts, isRunning: false, lockProblem: error.message.split('\n')[0] };
  }
}

/** The record's JSON, or undefined when the text is not JSON. */
function parsedOrUndefined(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined; // not JSON: the caller reports the record as unreadable
  }
}

/**
 * The last agent-tree sync, read only (the hook starts the syncs, never the tick): null when there is no record yet or it says
 * ok; `{ at, problem }` (each a string or null) when it says the sync failed; `{ unreadable: true }` when the store or the file
 * cannot be read (a link, another owner, too big) or is not a record, so an error is never shown as ok.
 */
function treeSyncOf(env) {
  const text = readSessionFile(storeRoot(env), TREE_SYNC_RECORD, TREE_SYNC_MAX_BYTES);
  if (text === null) return null;
  const record = text === undefined ? undefined : parsedOrUndefined(text);
  if (record?.ok === true) return null;
  if (record?.ok !== false) return { unreadable: true };
  const stringOrNull = (value) => (typeof value === 'string' ? value : null);
  return { at: stringOrNull(record.at), problem: stringOrNull(record.problem) };
}

/** The remembered list, after adding the plans given now: on a list that cannot be changed, those plans alone and why. */
function rememberedPlans(repo, givenPaths) {
  if (givenPaths.length === 0) return readJobs(repo.dir);
  try {
    return { plans: rememberPlans(repo.dir, givenPaths), problem: null };
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return { plans: givenPaths, problem: error.message };
  }
}

/**
 * The plans this tick reads, in the list's order: the ones given now (already read) and every other remembered one that reads;
 * each remembered one that does not is a problem `{ path, problem }`, and so is a list that cannot be read (`listProblem`).
 */
function openPlans(repo, given) {
  const remembered = rememberedPlans(repo, given.map(({ path }) => path));
  const plans = [];
  const problems = [];
  for (const path of remembered.plans) {
    const known = given.find((entry) => entry.path === path);
    try {
      plans.push(known ?? { path, plan: readJobPlan(path, repo) });
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      problems.push({ path, problem: error.message });
    }
  }
  return { plans, problems, listProblem: remembered.problem };
}

const MOVED_STAGES = new Set(['entry', 'built']); // plan strong-checks Decision 13: a move before the land takes a fix out of the queue (a `landed` move does not)

/** The ids of the plan's fix pieces whose ladder run moved up (a `layer` event of stage entry or built). */
const movedFixes = (plan, events) => new Set(plan.pieces.filter((piece) => piece.acceptance?.startsWith(FIX_PREFIX)
  && events.some((event) => event.kind === 'layer' && event.run === piece.id && MOVED_STAGES.has(event.stage))).map((piece) => piece.id));

/**
 * One job's facts: its queue, features and ledger lands (`lands`), and whether it is done: every piece landed, no feature tess
 * (not a proof tess) running on a feature whose mark has no `done`, no must-fix waiting for its fix, and a result for each landed
 * piece with a proof (pass, vacuous, or fail with its fix started or its run moved up), no re-grade due, running or failed unfixed,
 * at layer 1 its spot draw and a picked draw's verdict (isProofOpen) unless `BOARD_PROOFS=off`. A done job is kept until `--forget-plan`.
 * A feature tess that started and has not returned only holds the job while a feature tess runs: with none running, it died.
 */
function jobOf({ path, plan, work, entries, proofs, counts }, queue, featureTessRunning, isProofsOn) {
  const isEveryPieceLanded = work.features.every((feature) => feature.landed === feature.pieces);
  const isTessWorking = work.features.some((feature) => feature.tessOn !== null && featureTessRunning > 0);
  const isFixWaiting = work.features.some((feature) => feature.verdict !== null && !feature.isChecked);
  const hasOpenProof = isProofsOn && proofs.some(isProofOpen);
  const isDone = isEveryPieceLanded && !isTessWorking && !isFixWaiting && !hasOpenProof;
  return { job: plan.job, path, queue, features: work.features, lands: entries, isDone, proofs, counts, isProofOpen: hasOpenProof };
}

/** Every fact of one tick, as the `--json` output (`treeSync` is added by runTick). */
function tickFacts(repo, { plans, problems, listProblem }, { board, problem }) {
  const findings = runCheck(repo).findings.map(({ kind, subject }) => ({ kind, subject }));
  const main = { branch: repo.base, sha: gitText(repo.dir, ['rev-parse', repo.baseRef]), findings: findings.filter(({ kind }) => !SIDE_KINDS.has(kind)) };
  const tidy = findings.filter(({ kind }) => SIDE_KINDS.has(kind));
  const slots = foldersOf(repo);
  const agents = board?.agents ?? [];
  const pieces = plans.flatMap(({ plan }) => plan.pieces.map((piece) => ({ ...piece, job: plan.job }))); // job: for laneOf's dev label
  const pieceOn = (branch) => pieces.find((piece) => pieceBranch(piece) === branch) ?? null;
  const lanes = slots.filter((slot) => slot.branch !== null).map((slot) => withDeclaredFiles(laneOf(repo, main.sha, slot, agents, pieceOn(slot.branch)), pieces));
  const tests = testBranches(repo, main.sha, { lanes, tidy, plan: plans.length === 0 ? null : { pieces } }).map((test) => ({ ...test, agent: agentOn(agents, test.branch) }));
  const ledger = landLedger(repo.dir);
  const trust = readTrustLog(repo.dir);
  const isProofsOn = process.env.BOARD_PROOFS !== PROOFS_OFF;
  const liveTess = liveTessOf(agents);
  const tessRunning = liveTess.length;
  const works = plans.map(({ path, plan }) => {
    const entries = landsOfPlan(repo, plan, ledger.entries);
    const marks = readMarks(repo, plan.job);
    return { path, plan, entries, work: planState(repo, plan, { lanes, entries, marks, moved: movedFixes(plan, trust.events) }),
      proofs: proofsOf(plan, entries, trust.events, marks, ledger.entries),
      counts: trustCounts({ job: plan.job, pieces: jobPieces(plan), entries, events: trust.events, isPending: isProofsOn, jobs: plans.map(({ plan: each }) => each.job) }),
    };
  });
  const clashes = clashesOf(plans.map(({ plan }) => plan));
  const clashed = new Set(clashes.map(({ branch }) => branch));
  const { queues, overlaps } = queuesOf({ works, lanes, entries: ledger.entries, clashed });
  // a lane is never ready while the agents are unknown: its agent may still run
  const readyLanes = lanes.map((lane) => (problem === null ? lane : { ...lane, isReady: false }));
  return {
    repo: repo.dir, main, tidy, folders: slots, lanes: readyLanes, tests, overlaps,
    strays: straysOf(lanes, pieces), clashes,
    jobs: works.map((entry, at) => jobOf(entry, queues[at], liveTess.filter(({ isProof }) => !isProof).length, isProofsOn)), planProblems: problems, listProblem,
    ledgerSkipped: ledger.skipped, ledgerUnreadable: ledger.unreadable, tessRunning, liveTess, agents, agentsProblem: problem,
    isProofsOn, trustSkipped: trust.skipped, trustUnreadable: trust.problem,
    agentsRunning: agents.filter((agent) => isMainAgent(agent) && agent.state !== 'done').length, sync: syncFacts(repo),
  };
}

/** How many findings make exit 1: the base's and the side ones, overlaps, strays, clashes, plans and lists that cannot be read. */
function findingsOf(tick) {
  return tick.main.findings.length + tick.tidy.length + tick.overlaps.length + tick.strays.length + tick.clashes.length
    + tick.planProblems.length + (tick.listProblem === null ? 0 : 1);
}

/**
 * Runs `board tick <args>` and prints its result.
 * @param {string[]} args the arguments after `tick`
 * @param {() => { board: object | null, problem: string | null }} loadBoard the session's board (refresh.mjs tickBoard) and why its
 *   agents are unknown (null: read whole; no session: no board and no problem); called only for a tick, after the arguments are checked
 * @returns {number} the exit code (see the header)
 */
export function runTick(args, loadBoard) {
  try {
    const options = parseTickArgs(args);
    const repo = openRepo(options.repo, null);
    if (options.forgetPlan !== null) {
      const event = jobEvent(options.forgetPlan, repo); // read before the plan leaves the list
      const isForgotten = forgetPlan(repo.dir, options.forgetPlan);
      if (isForgotten && !appendTrust(repo.dir, event)) {
        console.error(`board tick: trust record not written for the forget of ${clean(options.forgetPlan)}; the forget stands`);
      }
      console.log(isForgotten ? `forgot ${clean(options.forgetPlan)}` : `${clean(options.forgetPlan)} was not remembered`);
      return EXIT.shown;
    }
    // a plan given now is read before anything is written: a bad one is exit 2, never remembered
    const given = [...new Set(options.plans)].map((path) => ({ path, plan: readJobPlan(path, repo) }));
    if (options.markTess !== null) {
      const file = writeMark({ repo, plan: given[0].plan, feature: options.markTess, sha: options.sha });
      console.log(`marked ${options.markTess} for tess at ${short(options.sha)} (${clean(file)})`);
      return EXIT.shown;
    }
    const facts = tickFacts(repo, openPlans(repo, given), loadBoard());
    const tick = { ...facts, treeSync: treeSyncOf(process.env) };
    console.log(options.json ? jsonText(tick) : tickLines(tick).join('\n'));
    return findingsOf(tick) > 0 ? EXIT.findings : EXIT.shown;
  } catch (error) {
    // a git message may quote a branch name: clean each line, keep the usage's line breaks
    console.error(`board tick: ${error instanceof UsageError ? '' : 'unexpected failure: '}${error.message.split('\n').map(clean).join('\n')}`);
    return EXIT.usage;
  }
}
