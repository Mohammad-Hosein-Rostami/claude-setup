// Purpose: `board peers` shows the lanes, lands and proofs around a piece.
// Exports: PEERS_USAGE, runPeers(args, session), peersFacts(repo, options), peersLines(facts), filesOfLand(repoDir, { from, to }).
// Invariants: reads only the lane pool, git, the land ledger, remembered plans, the trust log and the session's board file.
//   The only write is openRepo's base housekeeping in git config (base-record.mjs markBase). Git plumbing only. Every name goes through clean, every sha through short.
//   At most 11 status lines plus one per unreadable source.
import { isAbsolute } from 'node:path';
import { UsageError, gitFlag, gitText, runGit } from '../../git-tidy/lib/git.mjs';
import { openRepo } from '../../git-tidy/lib/repo.mjs';
import { readLandEntries } from '../../land/ledger.mjs';
import { isSessionId } from '../../../hooks/lib/session-store.mjs';
import { readBoard } from './refresh.mjs';
import { pieceBranch } from './tick-features.mjs';
import { readJobs, landsOfPlan } from './tick-jobs.mjs';
import { foldersOf, laneOf, liveTessOf, withDeclaredFiles } from './tick-lanes.mjs';
import { clean, short } from './tick-lines.mjs';
import { FULL_SHA, isName, readPlan } from './tick-plan.mjs';
import { readTrust, latestProof } from './trust-log.mjs';

/** The usage line printed for invalid `board peers` arguments. */
export const PEERS_USAGE = 'usage: board.mjs peers --repo <abs main checkout> [--job <slug>] [--piece <id>] [--since <40-hex>] [--session <id>]';
const EXIT = Object.freeze({ shown: 0, usage: 2 });
// board.mjs selects the session. Accept the flag here without keeping its value.
const VALUE_FLAGS = Object.freeze({ '--repo': 'repo', '--job': 'job', '--piece': 'piece', '--since': 'since', '--session': null });
const SHOWN = 3;
const SHOWN_JOBS = 4;
const LANE_LINES = 4;
const LAND_LINES = 3;
const TOUCH_LINES = 2;
const MAX_DIFFED_LANDS = 20;
const LAND_TIME_CHARS = 16; // ISO time through minutes
const PROOF_STALE_MS = 20 * 60 * 1000; // age after which a proof run with no verdict reads as dead; v3-pf3 adds the tick's own constant of the same value

function parsePeersArgs(args) {
  const options = { repo: null, job: null, piece: null, since: null };
  for (let at = 0; at < args.length; at += 2) {
    const flag = args[at];
    if (!Object.hasOwn(VALUE_FLAGS, flag)) throw new UsageError(`unknown argument ${JSON.stringify(flag)} for peers. ${PEERS_USAGE}`);
    const value = args[at + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} needs a value. ${PEERS_USAGE}`);
    const name = VALUE_FLAGS[flag];
    if (name !== null) options[name] = value;
  }
  if (!isAbsolute(options.repo ?? '')) throw new UsageError(`peers needs --repo <absolute path of the main checkout>. ${PEERS_USAGE}`);
  if ([options.job, options.piece].some((name) => name !== null && !isName(name))) {
    throw new UsageError(`--job and --piece need names of letters, digits, - and _. ${PEERS_USAGE}`);
  }
  if (options.since !== null && !FULL_SHA.test(options.since)) throw new UsageError(`--since needs a full 40-hex sha. ${PEERS_USAGE}`);
  return options;
}

function readPlans(repo) {
  const { plans: paths, problem } = readJobs(repo.dir);
  const plans = [];
  let plansUnreadable = 0;
  for (const path of paths) {
    try {
      plans.push(readPlan(path, repo));
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      plansUnreadable += 1;
    }
  }
  return { plans, plansUnreadable, isListUnreadable: problem !== null };
}

function selectPiece(plans, job, id) {
  if (id === null) return null;
  const matches = plans.flatMap((plan) => plan.pieces.filter((piece) => piece.id === id)
    .map((piece) => ({ job: plan.job, base: plan.base, id, branch: pieceBranch(piece), files: piece.files })));
  if (matches.length === 0) {
    const scope = job === null ? '' : `, of job ${job}`;
    throw new UsageError(`piece ${id} is in no remembered plan${scope}`);
  }
  if (matches.length > 1) throw new UsageError(`piece ${id} is in jobs ${matches.map((match) => match.job).join(', ')}; give --job`);
  return matches[0];
}

function readLanes(repo, mainSha, { plans, agents, firstBranch }) {
  const pieces = plans.flatMap((plan) => plan.pieces.map((piece) => ({ ...piece, job: plan.job })));
  const pieceOn = (branch) => pieces.find((piece) => pieceBranch(piece) === branch) ?? null;
  const lanes = foldersOf(repo).filter((slot) => slot.branch !== null).map((slot) => {
    const piece = pieceOn(slot.branch);
    try {
      const lane = laneOf(repo, mainSha, slot, agents ?? [], piece);
      const { branch, agent, commits, files } = withDeclaredFiles(lane, pieces);
      return { branch, pieceId: piece?.id ?? null, agent: agents === null ? '?' : agent, commits, files };
    } catch {
      return { branch: slot.branch, isUnreadable: true };
    }
  });
  const first = lanes.findIndex((lane) => lane.branch === firstBranch);
  if (first > 0) lanes.unshift(...lanes.splice(first, 1));
  return lanes;
}

// The piece's lane files and the sha its lands are counted from: --since, else where the piece's branch left main, else the plan's base.
function resolveYourPiece(repoDir, mainSha, { piece, since }, lanes) {
  if (piece === null) return { yours: null, since };
  const { job, id, branch, files, base } = piece;
  const lane = lanes.find((entry) => entry.branch === branch);
  const yours = { job, id, branch, files: lane?.files ?? files };
  if (since !== null) return { yours, since };
  const ref = `refs/heads/${branch}`;
  const hasBranch = runGit(repoDir, ['rev-parse', '--verify', '--quiet', ref]).status === 0;
  return { yours, since: hasBranch ? gitText(repoDir, ['merge-base', mainSha, ref]) : base };
}

/** Whether a land is under `since`: true, false, or null when git cannot say (a gone commit). */
function isUnderSince(repoDir, land, since) {
  try {
    return gitFlag(repoDir, ['merge-base', '--is-ancestor', land.to, since]);
  } catch {
    return null;
  }
}

function selectRecentLands(repoDir, entries, since) {
  if (since === null) return entries.slice(-LAND_LINES).reverse().map((land) => ({ ...land, isOrderUnknown: false }));
  const lands = [];
  for (let at = entries.length - 1; at >= 0 && lands.length < MAX_DIFFED_LANDS; at -= 1) {
    const land = entries[at];
    const isUnder = isUnderSince(repoDir, land, since);
    // Main is one straight line, so every older land is under since too.
    if (isUnder === true) break;
    lands.push({ ...land, isOrderUnknown: isUnder === null });
  }
  return lands;
}

/** Lists the paths a land changed so callers can check file overlap.
 * @param {string} repoDir the repository directory
 * @param {{ from: string, to: string }} land the commits before and after the land
 * @returns {string[] | null} changed paths, or null when git cannot say
 */
export function filesOfLand(repoDir, { from, to }) {
  try {
    const { status, stdout } = runGit(repoDir, ['diff-tree', '-r', '--name-only', '-z', from, to]);
    return status === 0 ? stdout.split('\0').filter((file) => file !== '') : null;
  } catch {
    return null;
  }
}

function readLands(repoDir, since) {
  let ledger;
  try {
    ledger = readLandEntries(repoDir);
  } catch {
    return { entries: null, lands: null, ledgerSkipped: 0 };
  }
  const { entries, skipped } = ledger;
  const lands = selectRecentLands(repoDir, entries, since).map((land) => ({ ...land, files: filesOfLand(repoDir, land) }));
  return { entries, lands, ledgerSkipped: skipped };
}

function countProof(proofs, event, now) {
  if (event === null) proofs.pending += 1;
  else if (event.kind === 'proof-start') proofs[now - Date.parse(event.at) < PROOF_STALE_MS ? 'running' : 'stale'] += 1;
  else if (event.kind === 'proof' && event.verdict === 'fail') proofs.failed.push(`${event.piece}@${short(event.sha)}`);
}

function readProofs(repo, plans, entries, now) {
  if (entries === null) return { proofs: null, isTrustUnreadable: false };
  let trust;
  try {
    trust = readTrust(repo.dir);
  } catch {
    return { proofs: null, isTrustUnreadable: true };
  }
  const proofs = { pending: 0, running: 0, stale: 0, failed: [], unreadable: trust.unreadable };
  for (const plan of plans) {
    const pieces = plan.pieces.filter((piece) => piece.proof?.length || piece.guard?.length);
    if (pieces.length === 0) continue;
    const lands = landsOfPlan(repo, plan, entries);
    for (const piece of pieces) {
      const branch = pieceBranch(piece);
      const land = lands.findLast((entry) => entry.branch === branch);
      if (land === undefined) continue;
      countProof(proofs, latestProof(trust.events, plan.job, piece.id, land.to), now);
    }
  }
  return { proofs, isTrustUnreadable: false };
}

function findTouches(yours, lanes, lands) {
  if (yours === null) return [];
  const files = new Set(yours.files);
  const findTouchesFrom = (source, kind) => source.files.filter((file) => files.has(file))
    .map((file) => `touches yours: ${clean(file)} <- ${clean(source.branch)} (${kind})`);
  const laneTouches = lanes.filter((lane) => !lane.isUnreadable && lane.branch !== yours.branch)
    .flatMap((lane) => findTouchesFrom(lane, 'lane'));
  const landTouches = (lands ?? []).filter((land) => land.files !== null && land.branch !== yours.branch)
    .flatMap((land) => findTouchesFrom(land, `landed ${short(land.from)}..${short(land.to)}`));
  return [...laneTouches, ...landTouches];
}

/**
 * Reads the facts for `board peers`, including any unreadable sources.
 * @param {ReturnType<typeof openRepo>} repo the open repository
 * @param {{ job: string | null, piece: string | null, since: string | null, agents: object[] | null }} options the filters (since: a
 *   full sha the lands are counted from) and the session's board agents, null when there is no board
 * @returns the main, plan, lane, land, proof and touch facts for peersLines
 * @throws {UsageError} the job or piece does not exist, or the piece is ambiguous
 * @throws {Error} an unexpected repository or reader failure
 */
export function peersFacts(repo, { job, piece, since, agents }) {
  const main = { branch: repo.base, sha: gitText(repo.dir, ['rev-parse', repo.baseRef]) };
  const { plans, plansUnreadable, isListUnreadable } = readPlans(repo);
  const matchingPlans = job === null ? plans : plans.filter((plan) => plan.job === job);
  if (job !== null && matchingPlans.length === 0) throw new UsageError(`no remembered plan has job ${job}`);
  const match = selectPiece(matchingPlans, job, piece);
  const lanes = readLanes(repo, main.sha, { plans, agents, firstBranch: match?.branch });
  const { yours, since: landsSince } = resolveYourPiece(repo.dir, main.sha, { piece: match, since }, lanes);
  const { entries, lands, ledgerSkipped } = readLands(repo.dir, landsSince);
  return {
    main, tessRunning: agents === null ? null : liveTessOf(agents).length, jobs: plans.map((plan) => plan.job), plansUnreadable, isListUnreadable, lanes, yours, lands, ledgerSkipped,
    ...readProofs(repo, matchingPlans, entries, Date.now()),
    touches: findTouches(yours, lanes, lands),
  };
}

function listOf(items, count) {
  if (items.length === 0) return 'none';
  const shown = items.slice(0, count).map(clean).join(', ');
  return items.length > count ? `${shown} +${items.length - count}` : shown;
}

function formatLane(lane, yourBranch) {
  const branch = clean(lane.branch);
  if (lane.isUnreadable) return `lane ${branch}: unreadable`;
  const { pieceId, agent, commits, files } = lane;
  let agentText = 'none';
  if (agent === '?') agentText = '?';
  else if (agent !== null) agentText = `${clean(agent.type)} ${clean(agent.state)}`;
  const yours = lane.branch === yourBranch ? ' (yours)' : '';
  return `lane ${branch} ${clean(pieceId ?? '-')} agent ${agentText}; commits ${commits}; files ${listOf(files, SHOWN)}${yours}`;
}

function formatLands(lands, ledgerSkipped) {
  if (lands === null) return ['ledger: unreadable'];
  const lines = lands.slice(0, LAND_LINES).map(({ branch, from, to, at, files, isOrderUnknown }) => {
    const fileList = files === null ? '?' : listOf(files, SHOWN);
    const order = isOrderUnknown ? ' (order ?)' : '';
    return `landed ${clean(branch)} ${short(from)}..${short(to)} (${clean(at.slice(0, LAND_TIME_CHARS))}); files ${fileList}${order}`;
  });
  if (ledgerSkipped > 0) lines.unshift(`ledger: ${ledgerSkipped} lines unreadable`);
  return lines;
}

function formatProofs({ proofs, isTrustUnreadable }) {
  if (isTrustUnreadable) return ['trust log: unreadable'];
  if (proofs === null) return [];
  const { pending, running, stale, failed, unreadable } = proofs;
  if (pending + running + stale + failed.length + unreadable === 0) return [];
  // a torn trust line may hide a result, so its count stands on the line
  const torn = unreadable > 0 ? ` (${unreadable} trust lines unreadable)` : '';
  return [`proofs: pending ${pending}, running ${running}, stale ${stale}, failed ${listOf(failed, SHOWN)}${torn}`];
}

/**
 * Formats one headline, up to four lanes, three lands, one proofs line and two touches, plus unreadable-source notices.
 * @param {ReturnType<typeof peersFacts>} facts the facts to format
 * @returns {string[]} the plain lines to print
 */
export function peersLines(facts) {
  const { main, tessRunning, jobs, lanes, yours, isListUnreadable, plansUnreadable, lands, ledgerSkipped, touches } = facts;
  const jobsText = jobs.slice(0, SHOWN_JOBS).map(clean).join(' ') || 'none';
  const moreJobs = jobs.length > SHOWN_JOBS ? ` +${jobs.length - SHOWN_JOBS}` : '';
  const tess = tessRunning === null ? 'tess ?' : `tess ${tessRunning} running`;
  const lines = [`peers: main ${clean(main.branch)} at ${short(main.sha)}; ${lanes.length} lanes; ${tess}; jobs ${jobsText}${moreJobs}`];
  if (isListUnreadable) lines.push('plans list: unreadable');
  if (plansUnreadable > 0) lines.push(`plans: ${plansUnreadable} unreadable`);
  const shownLanes = lanes.length > LANE_LINES ? LANE_LINES - 1 : LANE_LINES;
  lines.push(...lanes.slice(0, shownLanes).map((lane) => formatLane(lane, yours?.branch)));
  if (lanes.length > shownLanes) lines.push(`lanes: +${lanes.length - shownLanes} more`);
  lines.push(...formatLands(lands, ledgerSkipped), ...formatProofs(facts));
  if (touches.length <= TOUCH_LINES) return [...lines, ...touches];
  const shownTouches = TOUCH_LINES - 1;
  return [...lines, ...touches.slice(0, shownTouches), `touches yours: +${touches.length - shownTouches} more`];
}

/**
 * Runs `board peers`, printing the status to stdout or the error to stderr.
 * @param {string[]} args the arguments after `peers`
 * @param {string | undefined} session the board session selected by board.mjs
 * @returns {number} 0 when shown, 2 on usage or an unexpected failure
 */
export function runPeers(args, session) {
  try {
    const { repo: repoDir, job, piece, since } = parsePeersArgs(args);
    const repo = openRepo(repoDir, null);
    const agents = isSessionId(session) ? readBoard(session)?.agents ?? null : null;
    console.log(peersLines(peersFacts(repo, { job, piece, since, agents })).join('\n'));
    return EXIT.shown;
  } catch (error) {
    // A git message may quote a branch name. Clean each line and keep the line breaks.
    console.error(`board peers: ${error instanceof UsageError ? '' : 'unexpected failure: '}${error.message.split('\n').map(clean).join('\n')}`);
    return EXIT.usage;
  }
}
