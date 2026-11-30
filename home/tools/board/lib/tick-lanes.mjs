// Purpose: the lane side of `board tick` (moved out of tick.mjs, which stays under its size cap): the pool's folders with their
//   locks, each lane in flight with its commits and files against the base, the declared files of its plan piece, the
//   lane's board agent (on its branch, or labelled as `board start` names its dev, started since the claim; a plan
//   piece's lane with no lock time by label only), and the live main tess agents with the pool folders their names name, each
//   marked when it is a proof tess.
// Exports: devDescription(job, pieceId), agentOn(agents, branch, { claimedAtMs, name, byLabelOnly }), laneOf(repo, mainSha, slot, agents, piece),
//   withDeclaredFiles(lane, pieces), foldersOf(repo), liveTessOf(agents).
// Invariants: reads git and the board's agents only, writes nothing but foldersOf's one stderr line when the lane home cannot be found; plumbing (diff-tree, status -z) only, so no textconv or
//   external diff program the repository names runs, and a path's spaces are kept.
import { readLaneBase } from '../../git-tidy/lib/base-record.mjs';
import { laneHomeProblem } from '../../git-tidy/lib/check.mjs';
import { gitText, runGit } from '../../git-tidy/lib/git.mjs';
import { poolSlots } from '../../git-tidy/lib/lane-pool.mjs';
import { slotKey } from '../../git-tidy/lib/lane-slots.mjs';
import { listWorktrees } from '../../git-tidy/lib/repo.mjs';
import { MAX_LABEL_CHARS } from './agents.mjs';
import { pieceBranch } from './tick-features.mjs';
import { clean } from './tick-lines.mjs';

const MISSING_FOLDER = 'missing'; // lane-slots.mjs: the folder is gone, so git cannot run in it
const STATUS_CODE_CHARS = 3; // `XY ` before each path in `git status --porcelain -z`
const RENAMED = /^(?:[RC]|.[RC])/; // a rename or copy (staged or in the folder): -z puts its old path in the next field
const LANE_NAME = /\blane-(\d+)\b/gi; // a pool folder in an agent's name, as a whole word (`tess lane-5 <feature>`: start-tess.mjs)
const PROOF_TESS = /^tess lane-\d+ proof \S/i; // start.mjs's proof-run description (`tess <slot> proof <piece>`)
const DONE = 'done'; // a board agent's state when its turn ended (agents.mjs)
const TURN_END = 'turn'; // agent-transcript.mjs endedBy of an end_turn: the only end after which a lane lands

const nulList = (text) => text.split('\0').filter((path) => path !== '');

/** The changed and untracked paths in a lane's folder (renames give both paths), or null when git cannot say. */
function changedPaths(folder) {
  const { status, stdout } = runGit(folder, ['status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=none']);
  if (status !== 0) return null;
  const fields = nulList(stdout);
  const paths = [];
  for (let at = 0; at < fields.length; at++) {
    paths.push(fields[at].slice(STATUS_CODE_CHARS));
    if (RENAMED.test(fields[at])) paths.push(fields[++at]);
  }
  return paths;
}

/** The description `board start` gives the dev of a piece: with the job, as two jobs may share a piece id. */
export const devDescription = (job, pieceId) => `dev ${job} ${pieceId}`;

/**
 * The board agent on `branch`, or labelled exactly `name`, started at or after `claimedAtMs` (the folder's lock time), so an agent
 * of the folder's earlier use is not this one; with no lock time, the branch or label alone. With `byLabelOnly` only the label
 * matches: placement goes by folder, so with no lock time the folder's earlier dev would read as this lane's. A name of
 * MAX_LABEL_CHARS or more never matches: agents.mjs cuts every label there, so the cut one could be another piece's.
 * @param {object[]} agents the board's agents (refresh.mjs, placed by repos.mjs)
 * @param {string} branch the branch the agent works on
 * @param {{ claimedAtMs?: number | null, name?: string | null, byLabelOnly?: boolean }} [match] the lock time and the label to
 *   match, each null for none, and whether the branch is left out
 * @returns {{ id: string, type: string, state: string, quietMin: number, waiting: number, endedBy: string | null } | null} a live
 *   one first, else the first done one in the board's order; null when none is there
 */
export function agentOn(agents, branch, { claimedAtMs = null, name = null, byLabelOnly = false } = {}) {
  const isNamed = (agent) => name !== null && name.length < MAX_LABEL_CHARS && agent.name === name;
  const isSinceClaim = (agent) => claimedAtMs === null || agent.startMs >= claimedAtMs;
  const own = agents.filter((agent) => ((!byLabelOnly && agent.branch === branch) || isNamed(agent)) && isSinceClaim(agent));
  const agent = own.find((entry) => entry.state !== DONE) ?? own[0];
  // a board written before endedBy was kept has none: null, so its done agent never reads as a finished turn
  return agent === undefined ? null : { id: agent.id, type: agent.type, state: agent.state, quietMin: agent.quietMin, waiting: agent.waiting ?? 0, endedBy: agent.endedBy ?? null };
}

/**
 * One lane in flight: a pool folder holding a branch, with its commits and files against the base, the base it was claimed on
 * (`claimedOn`, null for a lane with no record) and its agent (agentOn, with the folder's lock time and, for a plan piece, its dev's
 * description, alone when the folder has no lock time). Ready only with no agent or one whose turn ended (an interrupt, an API
 * error or a refusal is no report).
 * @param {object | null} piece the plan piece on the slot's branch with its plan's `job`, or null
 */
export function laneOf(repo, mainSha, slot, agents, piece = null) {
  const ref = `refs/heads/${slot.branch}`;
  const forkPoint = gitText(repo.dir, ['merge-base', mainSha, ref]);
  // plumbing (diff-tree), not `diff`: plumbing never runs a textconv or external diff program the repository names
  const committed = runGit(repo.dir, ['diff-tree', '-r', '--name-only', '-z', forkPoint, ref]); // runGit: gitText's trim would cut a path's spaces
  if (committed.status !== 0) throw new Error(`git diff-tree failed for ${clean(slot.branch)}: ${committed.stderr}`);
  const changed = slot.state === MISSING_FOLDER ? null : changedPaths(slot.folder);
  const name = piece === null ? null : devDescription(piece.job, piece.id);
  const claimedAtMs = slot.lockedAtMs ?? null;
  const agent = agentOn(agents, slot.branch, { claimedAtMs, name, byLabelOnly: piece !== null && claimedAtMs === null });
  const commits = Number(gitText(repo.dir, ['rev-list', '--count', `${mainSha}..${ref}`]));
  const claimedOn = readLaneBase(repo.dir, slot.branch);
  const isOnBase = claimedOn === null || claimedOn === repo.base; // land refuses a lane claimed on another base
  return {
    branch: slot.branch, slot: slot.slot, folder: slot.folder, folderState: slot.state, agent, commits, changed, claimedOn,
    files: [...new Set([...nulList(committed.stdout), ...(changed ?? [])])],
    mainMoved: forkPoint !== mainSha,
    isReady: (agent === null || (agent.state === DONE && agent.endedBy === TURN_END)) && commits > 0 && changed?.length === 0 && isOnBase,
  };
}

/**
 * The lane with the declared files of the plan piece on its branch added (cb-hold-1 d): a lane with no commit yet already holds
 * the files its piece will change, for the overlaps.
 */
export function withDeclaredFiles(lane, pieces) {
  const piece = pieces.find((entry) => pieceBranch(entry) === lane.branch);
  return piece === undefined ? lane : { ...lane, files: [...new Set([...lane.files, ...piece.files])] };
}

/**
 * The pool's folders, each with its lock: the time it was taken (`lockedAtMs`, null when unlocked or unknown) for the snapshot
 * age, and its reason (`lockReason`, null when unlocked), which a release line passes as `--expect`.
 * With a lane home that cannot be found (a bad or missing HOME) it prints one stderr line and lists no folders.
 */
export function foldersOf(repo) {
  const worktrees = listWorktrees(repo);
  const problem = laneHomeProblem(repo, worktrees);
  if (problem !== null) {
    // tick and peers print the folders: stderr reaches the reader while their stdout and `--json` stay as before
    console.error(`board: lane folders: unknown (${clean(problem)})`);
    return [];
  }
  const trees = new Map(worktrees.map((tree) => [slotKey(tree.path), tree]));
  return poolSlots(repo).map((slot) => {
    const tree = trees.get(slotKey(slot.folder));
    return { ...slot, lockedAtMs: tree?.lockedAtMs ?? null, lockReason: tree?.lockReason ?? null };
  });
}

/**
 * The live main tess agents of the board (agents.mjs `main`; a board from before the field counts every tess), each with the pool
 * folders its name names: a snapshot one of them names stays claimed. A helper (tess's own tess-run, a Codex agent) never counts.
 * Each is marked `isProof` when its name has the proof-run form (`tess lane-<n> proof <piece>`): a proof tess counts for the tess
 * slots only, never for a job's hold or `tess is on`.
 */
export const liveTessOf = (agents) => agents.filter((agent) => agent.type === 'tess' && agent.main !== false && agent.state !== DONE)
  .map((agent) => ({
    id: agent.id, name: agent.name, slots: [...agent.name.matchAll(LANE_NAME)].map((match) => `lane-${Number(match[1])}`),
    isProof: PROOF_TESS.test(agent.name),
  }));
