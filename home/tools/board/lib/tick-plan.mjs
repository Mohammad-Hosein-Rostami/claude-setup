// Purpose: the plan's pieces.json, which `board tick` reads beside git for each job (lex writes it next to the plan); the job's
//   tess marks are tick-marks.mjs's.
// Exports: readPlan(path, repo) -> plan, and its steps lib/added-pieces.mjs takes one by one to merge the board's added pieces:
//   readRawPlan(path) -> parsed JSON, planProblemIn(raw, repo) -> problem | null, checkRawPlan(path, raw, repo), normalPlan(raw) -> plan;
//   FULL_SHA, MAX_NAME_CHARS, isName(value) and isObject(value), the checks tick-marks.mjs shares;
//   MAX_PROOFS and MAX_GUARDS, the per-piece command caps; isPrintableLine(text, maxChars) (shared with board.mjs `done --proof`); proofProblem(piece), the check of a piece's proof and guard (a plan's proof calls it).
// Invariants: the boundary of the tick: every plan is checked here, so tick.mjs trusts what it gets; a missing or bad plan throws
//   UsageError, never a guess (the message starts `plan <path>: `). Job, feature and piece ids are safe file names (NAME, a subset
//   of session-store.mjs isSessionId). The plan's `base` is a commit of the repository (the base's sha when the plan was written).
//   A piece's `branch` passes the check `lane claim --branch` makes (lane-pool.mjs checkBranchName), is no base branch (git-tidy's
//   lane-release.mjs baseNames) and no two pieces share a branch. A piece's `files` is never empty, its `after` lists make no
//   cycle (no piece of one could ever start), and each of its `waits` (another job's branches that land first, at most MAX_WAITS)
//   passes the same branch-name check. A plan's optional `rolling` (only true or false; `board start --fix` writes it for the
//   fixes job, whose pieces are added over time) reads false when absent. An old plan's feature `risk` is read and ignored.
//   A piece's optional `proof` and `guard` are lists of one-line printable commands of at most MAX_PROOF_CHARS, at most 4 proof and 8
//   guard commands (MAX_PROOFS, MAX_GUARDS; an empty list is no proof); an old board drops both fields. A piece's optional
//   `repairs` (1 to MAX_REPAIRS `{ job, piece, found }` entries: job and piece names, found one of trust-log.mjs FOUND) names the
//   earlier jobs' landed pieces it repairs; it is kept only when given.
import { UsageError, runGit } from '../../git-tidy/lib/git.mjs';
import { checkBranchName } from '../../git-tidy/lib/lane-pool.mjs';
import { baseNames } from '../../git-tidy/lib/lane-release.mjs';
import { readPlainFile } from '../../../hooks/lib/plain-file.mjs';
import { pieceBranch } from './tick-features.mjs';
import { FOUND } from './trust-log.mjs';

const MAX_PLAN_BYTES = 1024 * 1024;
/** The most characters a job, feature or piece id may have (NAME). */
export const MAX_NAME_CHARS = 64;
const NAME = new RegExp(`^[A-Za-z0-9][A-Za-z0-9_-]{0,${MAX_NAME_CHARS - 1}}$`);
export const FULL_SHA = /^[0-9a-f]{40}$/;
const SHORT_SHA = 8;
const FORMAT_HINT = 'see "pieces.json" in ~/.claude/tools/board/README.md';
// the optional text fields a plan may give, kept for the briefs the board prints (plan-core-best, cb-start-1)
const FEATURE_TEXTS = Object.freeze(['spec', 'qa', 'acceptance']);
const PIECE_TEXTS = Object.freeze(['acceptance']);
const MAX_WAITS = 16; // a piece waits on a few branches of other jobs; more is a plan written wrong
const MAX_REPAIRS = 4; // a piece repairs a few earlier pieces; more is a plan written wrong (plan final-round, fr-repairs)
/** The most commands a piece's `proof` may list. */
export const MAX_PROOFS = 4;
/** The most commands a piece's `guard` may list: a fix's guard holds its parent's proof and guard (plan strong-checks Decision 9). */
export const MAX_GUARDS = 8;
const MAX_PROOF_CHARS = 1000;
const PIECE_COMMANDS = Object.freeze(['proof', 'guard']);
// a line break, NUL or other control character, or an invisible format one (bidi, zero-width): tess reads a command as it runs
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/u;

/** Whether `value` is a plain object (not null, not an array). */
export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** Whether `value` is a NAME: a job, feature or piece id that is a safe file name. */
export const isName = (value) => typeof value === 'string' && NAME.test(value);
/**
 * Whether `text` is one printable line: a non-blank string of at most `maxChars` characters with no control or invisible format character.
 * @param {unknown} text the value to check
 * @param {number} maxChars the longest length allowed
 * @returns {boolean} true for a one-line printable string
 */
export function isPrintableLine(text, maxChars) {
  return typeof text === 'string' && text.trim() !== '' && text.length <= maxChars && !CONTROL_CHARS.test(text);
}
const isPathList = (value) => Array.isArray(value) && value.length > 0 && value.every((path) => typeof path === 'string' && path !== '');
const isWaitList = (value) => Array.isArray(value) && value.length <= MAX_WAITS && value.every((branch) => typeof branch === 'string');
const isRepairList = (value) => Array.isArray(value) && value.length > 0 && value.length <= MAX_REPAIRS
  && value.every((entry) => isObject(entry) && isName(entry.job) && isName(entry.piece) && FOUND.includes(entry.found));
const duplicateOf = (ids) => ids.find((id, at) => ids.indexOf(id) !== at);
/** The first of `names` that `entry` gives as something other than a string, or undefined. */
const badText = (entry, names) => names.find((name) => entry[name] !== undefined && typeof entry[name] !== 'string');
/** The optional fields of `entry` among `names` it gives, and only those. */
const textsOf = (entry, names) => Object.fromEntries(names.filter((name) => entry[name] !== undefined).map((name) => [name, entry[name]]));

/** The first thing wrong with one feature entry, or null. */
function featureProblem(feature) {
  if (!isObject(feature) || !isName(feature.id)) return 'a feature needs an "id" of letters, digits, - and _';
  const bad = badText(feature, FEATURE_TEXTS);
  return bad === undefined ? null : `feature ${feature.id} has a non-string "${bad}"`;
}

/** Whether `list` is absent, or a list of at most `maxCommands` one-line printable commands. */
const isCommandList = (list, maxCommands) => list === undefined
  || (Array.isArray(list) && list.length <= maxCommands && list.every((command) => isPrintableLine(command, MAX_PROOF_CHARS)));

/**
 * The problem with a piece's `proof` and `guard` (absent is fine), or null; `proof` holds at most MAX_PROOFS (4) commands and `guard` at most MAX_GUARDS (8).
 * @param {{ id: string, proof?: unknown, guard?: unknown }} piece the piece entry of the plan
 * @returns {string | null} the refusal text naming the piece, or null when both lists are valid
 */
export function proofProblem(piece) {
  const isValid = isCommandList(piece.proof, MAX_PROOFS) && isCommandList(piece.guard, MAX_GUARDS);
  return isValid ? null : `piece ${piece.id} needs "proof" and "guard" as lists of one-line commands (each 1 to ${MAX_PROOF_CHARS} printable characters, at most ${MAX_PROOFS} in proof and ${MAX_GUARDS} in guard)`;
}

/** The problem with a piece's `repairs` (absent is fine), or null. */
function repairsProblem(piece) {
  return piece.repairs === undefined || isRepairList(piece.repairs)
    ? null
    : `piece ${piece.id} needs "repairs" as a list of at most ${MAX_REPAIRS} { job, piece, found } entries (found: owner, tess, spot, codex or other)`;
}

/** The first thing wrong with one piece entry, or null. */
function pieceProblem(piece, featureIds, pieceIds) {
  if (!isObject(piece) || !isName(piece.id)) return `a piece needs an "id" of letters, digits, - and _, at most ${MAX_NAME_CHARS} characters`;
  if (!featureIds.includes(piece.feature)) return `piece ${piece.id} names no feature of the plan`;
  if (!isPathList(piece.files)) return `piece ${piece.id} needs "files": a non-empty list of repository-relative paths`;
  const after = piece.after ?? [];
  if (!Array.isArray(after) || !after.every((id) => pieceIds.includes(id))) return `piece ${piece.id} has an "after" entry that is no piece of the plan`;
  if (!isWaitList(piece.waits ?? [])) return `piece ${piece.id} needs "waits" as a list of at most ${MAX_WAITS} branch names`;
  const bad = badText(piece, PIECE_TEXTS);
  return bad === undefined ? proofProblem(piece) ?? repairsProblem(piece) : `piece ${piece.id} has a non-string "${bad}"`;
}

/** The first thing wrong with the whole plan, or null. */
function planProblem(plan) {
  if (!isObject(plan)) return 'it is not a JSON object';
  if (!isName(plan.job)) return '"job" must be a name of letters, digits, - and _';
  if (!FULL_SHA.test(plan.base ?? '')) return '"base" must be the full 40-hex sha of the base when the plan was written';
  if (plan.rolling !== undefined && typeof plan.rolling !== 'boolean') return '"rolling" must be true or false';
  if (!Array.isArray(plan.features) || !Array.isArray(plan.pieces)) return 'it needs a "features" list and a "pieces" list';
  const problem = plan.features.map(featureProblem).find((found) => found !== null);
  if (problem !== undefined) return problem;
  const featureIds = plan.features.map((feature) => feature.id);
  const pieceIds = plan.pieces.map((piece) => (isObject(piece) ? piece.id : null));
  const repeated = duplicateOf(featureIds) ?? duplicateOf(pieceIds);
  if (repeated !== undefined) return `the id ${repeated} is used twice`;
  const pieceIssue = plan.pieces.map((piece) => pieceProblem(piece, featureIds, pieceIds)).find((found) => found !== null);
  if (pieceIssue !== undefined) return pieceIssue;
  const cycle = afterCycle(plan.pieces);
  return cycle === null ? null : `piece ${cycle[0]} is in an "after" cycle (${cycle.join(' -> ')}), so none of them can ever start`;
}

/** One cycle of the pieces' `after` lists as piece ids, its first id again at the end (`a -> b -> a`), or null when there is none. */
function afterCycle(pieces) {
  const left = new Map(pieces.map((piece) => [piece.id, piece.after ?? []]));
  // peel off each piece none of whose `after` pieces is left, until a round peels none: what stays is on a cycle or after one
  let isPeeled = true;
  while (isPeeled) {
    isPeeled = false;
    for (const [id, after] of left) {
      if (after.some((other) => left.has(other))) continue;
      left.delete(id);
      isPeeled = true;
    }
  }
  if (left.size === 0) return null;
  // every piece left is after one left, so stepping from one to the next must come back to a piece already passed: the cycle
  const path = [left.keys().next().value];
  while (!path.slice(0, -1).includes(path.at(-1))) path.push(left.get(path.at(-1)).find((other) => left.has(other)));
  return path.slice(path.indexOf(path.at(-1)));
}

/** Whether `branch` is a name `lane claim --branch` takes: checkBranchName's refusal is a UsageError, anything else a real failure. */
function isPlainBranch(repo, branch) {
  try {
    checkBranchName(repo, branch);
    return true;
  } catch (error) {
    if (error instanceof UsageError) return false;
    throw error;
  }
}

/** The first thing wrong with the plan in this repository: its base no commit here, or a problem of its pieces' branches or waits; or null. */
function repoProblem(repo, plan) {
  // plumbing with a full sha: `cat-file -e` exits 0 only for an object of the repository, and `^{commit}` makes it a commit
  if (runGit(repo.dir, ['cat-file', '-e', `${plan.base}^{commit}`]).status !== 0) return `"base" ${plan.base.slice(0, SHORT_SHA)} is no commit of this repository`;
  return branchProblem(repo, plan.pieces) ?? waitsProblem(repo, plan.pieces);
}

/** The first piece with a `waits` entry that is no plain branch name, as a problem, or null. */
function waitsProblem(repo, pieces) {
  const bad = pieces.find((piece) => (piece.waits ?? []).some((branch) => !isPlainBranch(repo, branch)));
  return bad === undefined ? null : `piece ${bad.id} has a "waits" entry that is no plain branch name (git check-ref-format --branch refuses it, or it starts with - or refs/)`;
}

/** The first thing wrong with the pieces' branches (a named one git refuses or that is a base, two pieces on one), or null. */
function branchProblem(repo, pieces) {
  const named = pieces.filter((piece) => piece.branch !== undefined);
  const bad = named.find((piece) => !isPlainBranch(repo, piece.branch));
  if (bad !== undefined) return `piece ${bad.id} has a "branch" that is no plain branch name (git check-ref-format --branch refuses it, or it starts with - or refs/)`;
  const base = named.find((piece) => baseNames(repo).has(piece.branch));
  if (base !== undefined) return `piece ${base.id} names the base branch ${base.branch}, which is never a lane`;
  const branches = pieces.map(pieceBranch);
  const second = branches.findIndex((branch, at) => branches.indexOf(branch) !== at);
  if (second === -1) return null;
  const first = branches.indexOf(branches[second]);
  return `pieces ${pieces[first].id} and ${pieces[second].id} name the same branch ${branches[second]}`;
}

const planRefusal = (path, problem, cause) => new UsageError(`plan ${path}: ${problem}`, { cause });

/**
 * Reads a pieces.json as JSON, unchecked: readPlan's first step, which lib/added-pieces.mjs takes on its own to read lex's file once.
 * @param {string} path the absolute path of the plan's pieces.json
 * @returns {unknown} the parsed JSON, of any shape
 * @throws {UsageError} `plan <path>: <problem>`: the file is missing, unreadable or not JSON
 */
export function readRawPlan(path) {
  let text;
  try {
    text = readPlainFile(path, MAX_PLAN_BYTES);
  } catch (error) {
    throw planRefusal(path, error.code === 'ENOENT' ? 'there is no such file' : `it cannot be read (${error.message})`, error);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw planRefusal(path, `it is not JSON (${error.message}); ${FORMAT_HINT}`, error);
  }
}

/**
 * The first thing wrong with a parsed pieces.json, in its format or in this repository, or null.
 * @param {unknown} raw the parsed JSON (readRawPlan's)
 * @param {{ dir: string }} repo openRepo's result (see readPlan)
 * @returns {string | null} the problem text, or null when the plan is valid
 */
export function planProblemIn(raw, repo) {
  return planProblem(raw) ?? repoProblem(repo, raw);
}

/**
 * Refuses a parsed pieces.json that planProblemIn finds wrong.
 * @param {string} path the plan's path, for the message
 * @param {unknown} raw the parsed JSON (readRawPlan's)
 * @param {{ dir: string }} repo openRepo's result (see readPlan)
 * @throws {UsageError} `plan <path>: it is not a valid pieces.json: <problem>; <hint>`
 */
export function checkRawPlan(path, raw, repo) {
  const problem = planProblemIn(raw, repo);
  if (problem !== null) throw planRefusal(path, `it is not a valid pieces.json: ${problem}; ${FORMAT_HINT}`);
}

/**
 * Reads and checks a pieces.json.
 * @param {string} path the absolute path of the plan's pieces.json
 * @param {{ dir: string }} repo openRepo's result: a piece's `branch` and `waits` are checked against its git, `branch` also against
 *   its base branches
 * @returns {{ job: string, base: string, rolling: boolean, features: { id: string, spec?: string, qa?: string, acceptance?: string }[],
 *   pieces: { id: string, feature: string, files: string[], after: string[], branch: string | null, waits?: string[], repairs?: { job: string, piece: string, found: string }[],
 *   acceptance?: string, proof?: string[], guard?: string[] }[] }} the plan, files with `/` separators, `branch` null when the
 *   piece names none (it is then `lane/<id>`), `waits`, `repairs`, each optional text and each command list only when the plan gives them,
 *   `rolling` false when the plan gives none
 * @throws {UsageError} `plan <path>: <problem>`: the file is missing, unreadable, not JSON or not in the pieces.json format
 */
export function readPlan(path, repo) {
  const raw = readRawPlan(path);
  checkRawPlan(path, raw, repo);
  return normalPlan(raw);
}

/**
 * The plan as readPlan returns it, from a parsed pieces.json that checkRawPlan passed.
 * @param {object} plan the checked parsed JSON
 * @returns {object} readPlan's plan (see its @returns)
 */
export function normalPlan(plan) {
  return {
    job: plan.job,
    base: plan.base,
    rolling: plan.rolling === true,
    features: plan.features.map((feature) => ({ id: feature.id, ...textsOf(feature, FEATURE_TEXTS) })),
    pieces: plan.pieces.map((piece) => ({
      id: piece.id,
      feature: piece.feature,
      // Windows paths in a plan written by hand: git names files with `/`
      files: piece.files.map((file) => file.replaceAll('\\', '/')),
      after: piece.after ?? [],
      branch: piece.branch ?? null,
      ...(piece.waits === undefined ? {} : { waits: piece.waits }),
      ...(piece.repairs === undefined ? {} : { repairs: piece.repairs.map(({ job, piece: id, found }) => ({ job, piece: id, found })) }),
      ...textsOf(piece, PIECE_TEXTS),
      ...textsOf(piece, PIECE_COMMANDS),
    })),
  };
}
