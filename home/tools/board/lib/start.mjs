// Purpose: `board start` (plan-core-best cb-start-1): claims the pool lane of a startable plan piece, or a snapshot for tess, and
//   prints the brief to send whole, so the boss never writes a claim, a tess mark or a brief by hand. `--fix` first adds an
//   off-plan fix to a plan as a piece (start-fix.mjs addFix), then starts that piece; a fix piece's brief starts `Fix: <spec>`.
//   A new fix piece also gets a `fix` event in the trust log (trust-log.mjs), with `--found` (owner, tess, codex or other; unknown
//   when not given), and with `--proof-of <piece>` the piece it proves and that piece's landed sha: the new fix piece gets that
//   piece's `proof` and `guard`. `--proof` claims a snapshot at the sha a piece landed at and gives tess's brief for its proof run.
//   start-tess.mjs builds the brief for tess, start-proof.mjs the brief for a proof run.
// Exports: START_USAGE, runStart(args, session) -> exit code, startPiece({ repo, tick, pieceId, job }), startTess({ repo, tick,
//   featureId, job, qa }) and startProof({ repo, tick, pieceId, job }) -> { lines, exit }.
// Facts: the tick's own: `board tick --json` runs as a child process, so the queue, the lanes and their agents are the
//   ones the tick prints, from the one tick code; the pieces and features of the job's plan from tick-plan.mjs readPlan. The claim
//   is git-tidy's (lane-cli.mjs claimPrepared: claimLane under the pool lock, then the deps prep), at the base's tip: the base is
//   the branch checked out in the main checkout, so no `--base` is given.
// Invariants: a piece is claimed only when the tick calls it startable (after, waits, overlap, clash), the base has no finding
//   of its own and the ledger reads (an unread ledger hides every land); the pool lock lets two starts of one piece make one claim.
//   A piece whose branch a pool lane holds gets no second claim: its brief prints again when no live agent is on it, its
//   `BASE:` the commit the lane's branch is on (its fork point), not the base's tip now. `--tess` claims the
//   snapshot first, then writes the mark, so a crash between leaves a spare snapshot (released by its printed command), never a
//   mark with no folder. `--proof` likewise claims the snapshot first, then appends `proof-start` to the trust log (trust-log.mjs):
//   a crash between leaves a spare snapshot, freed by its printed release command or the tick's release line; two `--proof` starts of
//   one piece at once may both claim and both record (no lock; the newest verdict at that sha wins).
//   Two `--tess` starts of one feature at once may both claim and mark (TODO(F3): the refusal check is not under the marks lock).
//   While the tick reads the agents as unknown (`agentsProblem`), a claimed piece's brief again and `--tess` are
//   refused (`start refused: agents unknown (<why>); run it again`). Every name and path printed goes through cleanText, and every path through
//   shellWord. Exit 0 started or brief again, 1 refused (`start refused: <why>` on stderr; a fix start refused after its add says
//   it is queued), 2 usage (a bad flag, an unknown or ambiguous id, no remembered plan, a tick that failed) and any unexpected failure.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { UsageError, gitText } from '../../git-tidy/lib/git.mjs';
import { claimPrepared, laneExit } from '../../git-tidy/lib/lane-cli.mjs';
import { openRepo } from '../../git-tidy/lib/repo.mjs';
import { shellWord } from '../../git-tidy/lib/shell-word.mjs';
import { FIX_PREFIX, FixRefusal, addFix } from './start-fix.mjs';
import { proofBrief, proofDetail, proofRunningWhy } from './start-proof.mjs';
import { NO_SPEC, QUICK, isFirstFull, notDueWhy, releaseCommand, tessBrief } from './start-tess.mjs';
import { pieceBranch } from './tick-features.mjs';
import { devDescription } from './tick-lanes.mjs';
import { clean, short } from './tick-lines.mjs';
import { writeMark } from './tick-marks.mjs';
import { isName, readPlan } from './tick-plan.mjs';
import { queueLine } from './tick-queue.mjs';
import { FOUND, UNKNOWN_FOUND, appendTrust } from './trust-log.mjs';

export const START_USAGE = 'usage: board.mjs start --repo <abs main checkout> --piece <id> [--job <slug>] [--session <id>]\n'
  + '       board.mjs start --repo <abs main checkout> --tess <feature> [--job <slug>] [--qa <level>] [--session <id>]\n'
  + '       board.mjs start --repo <abs main checkout> --proof <piece> [--job <slug>] [--session <id>]\n'
  + '       board.mjs start --repo <abs main checkout> --fix <id> --files <path,...> --spec <text> [--branch <branch>] [--job <slug> --feature <feature>] [--found owner|tess|codex|other] [--proof-of <piece>] [--session <id>]';
const EXIT = Object.freeze({ started: 0, refused: 1, usage: 2 });
// `--session` is the board the tick loads; board.mjs resolves it (the flag, else CLAUDE_CODE_SESSION_ID)
const VALUE_FLAGS = Object.freeze({ '--repo': 'repo', '--piece': 'piece', '--tess': 'tess', '--fix': 'fix', '--files': 'files', '--spec': 'spec',
  '--proof': 'proof', '--proof-of': 'proofOf', '--branch': 'branch', '--feature': 'feature', '--job': 'job', '--qa': 'qa', '--found': 'found', '--session': 'session' });
const ABSOLUTE_PATH = /^(\/|[A-Za-z]:[\\/])/;
const BOARD_SCRIPT = fileURLToPath(new URL('../board.mjs', import.meta.url));
const TICK_SHOWN = new Set([0, 1]); // tick.mjs: 0 shown, 1 findings (still the whole tick); 2 usage or a failure
const TICK_TIMEOUT_MS = 10 * 60 * 1000; // a tick takes seconds; git on a large repository may take longer
const TICK_MAX_BYTES = 64 * 1024 * 1024;
// tess's qa levels (tess.md Brief, qa-plan's smoke row); quick is the quick look, the default
const QA_LEVELS = new Set(['quick', 'smoke', 'checks', 'full', 'review', 'tests', 'edge', 'deps', 'ui', 'repro', 'e2e']);
const DONE = 'done'; // an agent state of the board: every other state (run, quiet) is a live agent
const AGENT_ID_CHARS = 7;
// the owner's no-test rule and dev.md's report, so a dev started from this brief needs no other words
const DEV_RULES = Object.freeze([
  'tests: none (owner rule): write and run no tests; where your change alters text a test pins, update only that expectation, by reading, and name it as a stale pin',
  'report: starts with `verdict:` (dev.md, Report)',
]);

const firstLine = (text) => clean(text.split('\n')[0]);
const refused = (why) => ({ lines: [`start refused: ${why}`], exit: EXIT.refused });
/** The refusal while the tick could not read the session's agents (tick.mjs agentsProblem), or null. */
const agentsUnknown = (tick) => (tick.agentsProblem === null ? null : refused(`agents unknown (${clean(tick.agentsProblem)}); run it again`));

/** `--qa`'s words (spaces or commas between them) as one space-joined level; `quick` when it is not given. */
function qaLevel(value) {
  if (value === null) return QUICK;
  const words = value.split(/[\s,]+/).filter((word) => word !== '');
  if (words.length === 0 || !words.every((word) => QA_LEVELS.has(word))) throw new UsageError(`--qa takes tess's levels (${[...QA_LEVELS].join(' ')}), got ${JSON.stringify(value)}`);
  return words.join(' ');
}

/** `--found`'s value, `unknown` when it is not given. */
function foundOf(value) {
  if (value === null) return UNKNOWN_FOUND;
  if (!FOUND.includes(value)) throw new UsageError(`--found takes ${FOUND.join(', ')}, got ${JSON.stringify(value)}. ${START_USAGE}`);
  return value;
}

function parseStartArgs(args) {
  const options = { repo: null, piece: null, tess: null, fix: null, proof: null, proofOf: null, files: null, spec: null, branch: null, feature: null, job: null, qa: null, found: null, session: null };
  for (let at = 0; at < args.length; at++) {
    const name = VALUE_FLAGS[args[at]];
    if (name === undefined) throw new UsageError(`unknown argument ${JSON.stringify(args[at])} for start. ${START_USAGE}`);
    if (args[at + 1] === undefined || args[at + 1].startsWith('--')) throw new UsageError(`${args[at]} needs a value. ${START_USAGE}`);
    options[name] = args[++at];
  }
  if (!ABSOLUTE_PATH.test(options.repo ?? '')) throw new UsageError(`start needs --repo <absolute path of the main checkout>. ${START_USAGE}`);
  const forms = [options.piece, options.tess, options.fix, options.proof].filter((value) => value !== null).length;
  if (forms !== 1) throw new UsageError(`start needs one of --piece <id>, --tess <feature>, --fix <id> and --proof <piece>. ${START_USAGE}`);
  if (options.qa !== null && options.tess === null) throw new UsageError(`--qa goes with --tess. ${START_USAGE}`);
  const isFix = options.fix !== null;
  if (isFix !== (options.files !== null) || isFix !== (options.spec !== null)) throw new UsageError(`--fix needs --files and --spec, and they go only with it. ${START_USAGE}`);
  if (!isFix && (options.branch !== null || options.feature !== null || options.found !== null || options.proofOf !== null)) throw new UsageError(`--branch, --feature, --found and --proof-of go with --fix. ${START_USAGE}`);
  if (options.proofOf !== null && !isName(options.proofOf)) throw new UsageError(`--proof-of needs a piece id of letters, digits, - and _. ${START_USAGE}`);
  if (isFix && (options.job === null) !== (options.feature === null)) throw new UsageError(`--fix takes --job and --feature together. ${START_USAGE}`);
  return { ...options, qa: qaLevel(options.qa), found: foundOf(options.found) };
}

/** The tick's facts as `board tick --json` prints them (exit 0 or 1); a tick that fails is a UsageError with its first line. */
function readTick(repoDir, session) {
  const sessionArgs = typeof session === 'string' ? ['--session', session] : [];
  const run = spawnSync(process.execPath, [BOARD_SCRIPT, 'tick', '--repo', repoDir, '--json', ...sessionArgs], { encoding: 'utf8', timeout: TICK_TIMEOUT_MS, maxBuffer: TICK_MAX_BYTES });
  if (run.error !== undefined) throw new Error(`the tick did not finish: ${run.error.message}`, { cause: run.error });
  if (!TICK_SHOWN.has(run.status)) throw new UsageError(`the tick failed: ${firstLine(run.stderr)}`);
  return JSON.parse(run.stdout);
}

/**
 * The job of the tick whose plan has the piece or feature `id` (`--job` picks one when two plans have it), with its plan and that
 * piece or feature.
 * @throws {UsageError} no remembered plan, no plan with `id`, or two plans with it and no `--job`
 */
function jobWith(repo, tick, { id, job, kind }) {
  if (tick.jobs.length === 0) throw new UsageError('no plan is remembered for this repository: tick once with --plan <abs pieces.json>');
  const listOf = (plan) => (kind === 'piece' ? plan.pieces : plan.features);
  const found = tick.jobs.filter((entry) => job === null || entry.job === job)
    .map((entry) => ({ entry, plan: readPlan(entry.path, repo) }))
    .filter(({ plan }) => listOf(plan).some((item) => item.id === id));
  const where = job === null ? `the remembered plans (jobs ${tick.jobs.map((entry) => entry.job).join(', ')})` : `job ${clean(job)}`;
  if (found.length === 0) throw new UsageError(`no ${kind} ${clean(id)} in ${where}`);
  if (found.length > 1) throw new UsageError(`${kind} ${clean(id)} is in jobs ${found.map(({ entry }) => entry.job).join(' and ')}: add --job <slug>`);
  const [{ entry, plan }] = found;
  return { entry, plan, item: listOf(plan).find((item) => item.id === id) };
}

/** A piece's spec: its feature's `spec`, with `#<piece id>` added when the spec names no section (a rolling plan's is a fix's own line). */
function pieceSpec(plan, feature, piece) {
  if (feature.spec === undefined) return NO_SPEC;
  return clean(plan.rolling || feature.spec.includes('#') ? feature.spec : `${feature.spec}#${piece.id}`);
}

/**
 * dev's brief: dev.md's own fields (`worktree:`, `BRANCH:`, `BASE:`, `spec:`), the piece's facts and the rules it works under; a
 * fix piece's `Fix: <spec>` first (start-fix.mjs), so dev.md's Fix mode applies however the piece is started.
 */
function devBrief(repo, { plan, piece, folder, base }) {
  const feature = plan.features.find((entry) => entry.id === piece.feature);
  const fix = piece.acceptance?.startsWith(FIX_PREFIX) ? [clean(piece.acceptance)] : [];
  return [
    `start dev with description "${devDescription(plan.job, piece.id)}" and this brief, whole:`, // the tick finds the lane's dev by it
    ...fix,
    `worktree: ${shellWord(clean(folder))}`,
    `BRANCH: ${clean(pieceBranch(piece))}`,
    `BASE: ${base}`,
    `repo: ${shellWord(clean(repo.dir))}`,
    `piece: ${piece.id} (feature ${feature.id}, job ${plan.job})`,
    `spec: ${pieceSpec(plan, feature, piece)}`,
    `files: ${piece.files.map((file) => shellWord(clean(file))).join(', ')}`,
    ...DEV_RULES,
  ];
}

/** A claim that failed: claimPrepared's exit code and first line, or its `lane not ready` lines (an install failed). */
function claimRefusal({ error, notReady }) {
  if (error !== undefined) return refused(`lane claim exit ${laneExit(error)}: ${firstLine(error.message)}`);
  const [first, ...rest] = notReady.map(clean);
  return { lines: [`start refused: lane claim exit 1: ${first}`, ...rest], exit: EXIT.refused };
}

/** claimPrepared's result, or `{ error }` with what it threw. */
function tryClaim(repo, lane) {
  try {
    return claimPrepared(repo, { repo: repo.dir, snapshot: false, branch: null, base: null, ...lane });
  } catch (error) {
    return { error };
  }
}

/** Why a piece not in a lane cannot start now, or null: landed, the base's own finding, an unread ledger, its queue state. */
function pieceBlock(tick, entry, piece) {
  const queued = entry.queue.find((each) => each.id === piece.id);
  // planState's queue holds every piece not landed and not in a lane: one missing from it has landed
  if (queued === undefined) return `${piece.id} has landed (job ${entry.job})`;
  if (tick.main.findings.length > 0) return `fix ${clean(tick.main.branch)} first (node ~/.claude/tools/git-tidy/git-tidy.mjs check ${shellWord(clean(tick.repo))}): start no new piece`;
  if (tick.ledgerUnreadable !== null) return `the land ledger cannot be read (${clean(tick.ledgerUnreadable)}): it hides every land; start no new piece`;
  return queued.isStartable ? null : queueLine([queued]).slice('queue '.length);
}

/** A piece whose branch a pool lane holds: refused while a live agent is on it, else its brief again (no second claim). */
function briefAgain(repo, tick, { plan, piece, lane }) {
  const unknown = agentsUnknown(tick);
  if (unknown !== null) return unknown;
  if (lane.agent !== null && lane.agent.state !== DONE) return refused(`${clean(lane.agent.type)} ${clean(lane.agent.id).slice(0, AGENT_ID_CHARS)} is on it (${lane.slot})`);
  // the pool records only the base branch a lane was claimed on (cs-lane-base), not its sha: the fork point is the claim's sha
  // until dev rebases, then the sha dev rebased onto, so BASE is the commit the branch is on, not the base's tip now
  const base = gitText(repo.dir, ['merge-base', tick.main.sha, `refs/heads/${lane.branch}`]);
  return { lines: [`already claimed in ${lane.slot}; brief again:`, ...devBrief(repo, { plan, piece, folder: lane.folder, base })], exit: EXIT.started };
}

/**
 * `board start --piece`: claims the piece's lane (its `branch`, else `lane/<id>`) and gives dev's brief.
 * @param {{ repo: object, tick: object, pieceId: string, job: string | null }} start openRepo's result, the tick's facts
 *   (`board tick --json`), the piece and `--job`
 * @returns {{ lines: string[], exit: number }} what to print and the exit code (EXIT)
 * @throws {UsageError} an unknown or ambiguous piece, or a plan that no longer reads
 */
export function startPiece({ repo, tick, pieceId, job }) {
  const { entry, plan, item: piece } = jobWith(repo, tick, { id: pieceId, job, kind: 'piece' });
  const branch = pieceBranch(piece);
  const lane = tick.lanes.find((each) => each.branch === branch);
  if (lane !== undefined) return briefAgain(repo, tick, { plan, piece, lane });
  const why = pieceBlock(tick, entry, piece);
  if (why !== null) return refused(why);
  const claim = tryClaim(repo, { branch });
  if (claim.error !== undefined || claim.notReady !== null) return claimRefusal(claim);
  const { claimed } = claim;
  return { lines: [`started ${clean(branch)} in ${claimed.slot} at ${short(claimed.base)} (job ${entry.job})`, ...devBrief(repo, { plan, piece, folder: claimed.folder, base: claimed.base })], exit: EXIT.started };
}

/**
 * `board start --tess`: claims a snapshot at the base's tip, then marks the feature for tess there, and gives tess's brief.
 * @param {{ repo: object, tick: object, featureId: string, job: string | null, qa: string }} start openRepo's result, the tick's
 *   facts (`board tick --json`), the feature, `--job` and the qa level (`quick` unless the owner asked for more)
 * @returns {{ lines: string[], exit: number }} what to print and the exit code (EXIT)
 * @throws {UsageError} an unknown or ambiguous feature, a plan that no longer reads, marks that cannot be read
 */
export function startTess({ repo, tick, featureId, job, qa }) {
  const { entry, plan, item: feature } = jobWith(repo, tick, { id: featureId, job, kind: 'feature' });
  const unknown = agentsUnknown(tick);
  if (unknown !== null) return unknown;
  const state = entry.features.find((each) => each.id === feature.id);
  const why = notDueWhy(state, tick.tessRunning > 0);
  if (why !== null) return refused(why);
  const suite = isFirstFull(repo, tick, qa); // read before this tess's own mark is written
  // at the tick's sha, so the snapshot, the mark and the `commits:` ranges are of one commit
  const claim = tryClaim(repo, { snapshot: true, base: tick.main.sha });
  if (claim.error !== undefined || claim.notReady !== null) return claimRefusal(claim);
  const { claimed } = claim;
  const nowMs = Date.now(); // the mark's `at` (writeMark), which the brief's `done:` line names
  try {
    writeMark({ repo, plan, feature: feature.id, sha: claimed.base, qa, nowMs });
  } catch (error) {
    return refused(`snapshot ${claimed.slot} is claimed, but the tess mark failed: ${firstLine(error.message)}; release it: ${releaseCommand(repo, claimed.folder)}`);
  }
  const markedAt = new Date(nowMs).toISOString();
  const lines = [`snapshot ${claimed.slot} at ${short(claimed.base)}; marked ${feature.id} for tess (job ${entry.job})`, ...tessBrief(repo, { plan, feature, state, claimed, markedAt, qa, suite })];
  return { lines, exit: EXIT.started };
}

/**
 * `board start --proof`: claims a snapshot at the sha a piece landed at, records the proof's start in the trust log
 * (trust-log.mjs `proof-start`) and gives tess's brief for the proof run.
 * @param {{ repo: object, tick: object, pieceId: string, job: string | null }} start openRepo's result, the tick's facts
 *   (`board tick --json`), the piece and `--job`
 * @returns {{ lines: string[], exit: number }} what to print and the exit code (EXIT)
 * @throws {UsageError} an unknown or ambiguous piece, or a plan that no longer reads
 */
export function startProof({ repo, tick, pieceId, job }) {
  const { entry, item: piece } = jobWith(repo, tick, { id: pieceId, job, kind: 'piece' });
  const proof = piece.proof ?? [];
  const guard = piece.guard ?? [];
  if (proof.length === 0 && guard.length === 0) return refused(`${piece.id} has no proof or guard in the plan of job ${entry.job}`);
  if (tick.ledgerUnreadable !== null) return refused(`the land ledger cannot be read (${clean(tick.ledgerUnreadable)}): it hides every land`);
  const land = entry.lands.findLast((each) => each.branch === pieceBranch(piece)); // the newest land counts
  if (land === undefined) return refused(`${piece.id} has not landed since its plan's base (job ${entry.job})`);
  const proofOf = { job: entry.job, piece: piece.id, sha: land.to };
  const running = proofRunningWhy(repo, proofOf, Date.now());
  if (running !== null) return refused(running);
  const detail = proofDetail(repo, proofOf); // before the claim, so a failure here leaves no snapshot to free
  const claim = tryClaim(repo, { snapshot: true, base: land.to });
  if (claim.error !== undefined || claim.notReady !== null) return claimRefusal(claim);
  const { claimed } = claim;
  if (!appendTrust(repo.dir, { kind: 'proof-start', ...proofOf })) {
    return refused(`snapshot ${claimed.slot} is claimed, but the proof-start record was not written (the trust log cannot be made or written); release it: ${releaseCommand(repo, claimed.folder)}`);
  }
  const brief = proofBrief({ repo, ...proofOf, base: land.from, folder: claimed.folder, detail, files: piece.files, proof, guard });
  const lines = [`snapshot ${claimed.slot} at ${short(land.to)}; proof of ${piece.id} started (job ${entry.job})`,
    `start tess with description "tess ${claimed.slot} proof ${piece.id}" and this brief, whole:`, ...brief];
  return { lines, exit: EXIT.started };
}

/** The sha the newest land of `piece` made in job `jobName` of the tick, or null when it has not landed. */
const landedShaOf = (tick, jobName, piece) => tick.jobs.find((each) => each.job === jobName)?.lands.findLast((land) => land.branch === pieceBranch(piece))?.to ?? null;

/**
 * `board start --fix`: adds the fix to its plan (start-fix.mjs addFix; a new fix piece is recorded in the trust log first,
 * trust-log.mjs, `found` from `--found`; with `--proof-of`, also the piece it proves and that piece's landed sha), reads the tick
 * again (the piece is in its queue now) and starts it as a piece; a start refused while the piece waits in the queue says so, with
 * the command that starts it later.
 */
function startFix(repo, session, { tick, options }) {
  const { fix: id, branch, job, feature, proofOf } = options;
  const added = addFix({ repo, tick, id, files: options.files.split(','), spec: options.spec, branch, job, feature, proofOf });
  const proof = proofOf === null || !added.isNew ? {} : { proofOf, sha: landedShaOf(tick, added.job, added.proven) };
  if (added.isNew && !appendTrust(repo.dir, { kind: 'fix', job: added.job, feature: added.feature, piece: id, found: options.found, ...proof })) {
    console.error(`trust record not written for fix ${id} (job ${added.job}); the start goes on`);
  }
  const after = readTick(repo.dir, session);
  const result = startPiece({ repo, tick: after, pieceId: id, job: added.job });
  const isQueued = after.jobs.find((entry) => entry.job === added.job)?.queue.some((each) => each.id === id) === true;
  if (result.exit !== EXIT.refused || !isQueued) return result;
  const later = `node ~/.claude/tools/board/board.mjs start --repo ${shellWord(clean(repo.dir))} --piece ${id} --job ${added.job}`;
  const [first, ...rest] = result.lines;
  return { lines: [`${first}; the fix is queued as piece ${id} of job ${added.job}: start it with ${later} once the tick says startable`, ...rest], exit: result.exit };
}

/**
 * Runs `board start <args>` and prints its result: the brief on stdout, a refusal or usage on stderr.
 * @param {string[]} args the arguments after `start`
 * @param {string | undefined} session the session whose board the tick reads (board.mjs: `--session`, else CLAUDE_CODE_SESSION_ID)
 * @returns {number} the exit code (see the header)
 */
export function runStart(args, session) {
  try {
    const options = parseStartArgs(args);
    const repo = openRepo(options.repo, null);
    const tick = readTick(repo.dir, session);
    let result;
    if (options.fix !== null) result = startFix(repo, session, { tick, options });
    else if (options.piece !== null) result = startPiece({ repo, tick, pieceId: options.piece, job: options.job });
    else if (options.proof !== null) result = startProof({ repo, tick, pieceId: options.proof, job: options.job });
    else result = startTess({ repo, tick, featureId: options.tess, job: options.job, qa: options.qa });
    (result.exit === EXIT.started ? console.log : console.error)(result.lines.join('\n'));
    return result.exit;
  } catch (error) {
    if (error instanceof FixRefusal) {
      console.error(`start refused: ${clean(error.message)}`);
      return EXIT.refused;
    }
    // a git message may quote a path: clean each line, as tick does
    console.error(`board start: ${error instanceof UsageError ? '' : 'unexpected failure: '}${error.message.split('\n').map(clean).join('\n')}`);
    return EXIT.usage;
  }
}
