// Purpose: `board done --tests` (plan strong-checks stc-9): appends tess's tests-first result for a piece, `ready` on its `test/*`
//   branch or `none` with why, as a `tests` event to the trust log, for a piece of a remembered plan. `board done --tess --tests`
//   uses parseTestBranches and addFeatureLinks to record the branches tess made for a feature.
// Exports: TEST_BRANCH, DONE_TESTS_EXIT, testBranchProblem, parseTestBranches, addFeatureLinks,
//   runDoneTests(args, { flagValue, usage, doneFailure, rememberedPlan }) -> Promise<exit code>.
// Invariants:
// - It writes one trust line or nothing: a refusal (exit 1) or a usage error (exit 2) writes nothing.
// - A remembered-plan read that fails goes to doneFailure (exit 2), nothing written: it fails closed.
import { isAbsolute } from 'node:path';
import { UsageError } from '../../git-tidy/lib/git.mjs';
import { checkBranchName } from '../../git-tidy/lib/lane-pool.mjs';
import { openRepo } from '../../git-tidy/lib/repo.mjs';
import { cleanText } from './clean-text.mjs';
import { isName, isPrintableLine } from './tick-plan.mjs';
import { TEST_VERDICTS, appendTrust } from './trust-log.mjs';

// plan strong-checks Decision 23: git's check-ref-format --branch accepts `test/;rm`, so this pattern comes before it
export const TEST_BRANCH = /^test\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
export const DONE_TESTS_EXIT = Object.freeze({ recorded: 0, refused: 1, usage: 2 });
const MAX_FEATURE_TESTS = 8;
const MAX_WHY_CHARS = 300;
const FLAGS = ['--repo', '--job', '--tests', '--branch', '--verdict', '--why'];
// cleanText reads only `ascii` from a look: plain lines keep non-ASCII names as they are and carry no colour
const PLAIN_LOOK = { ascii: false };

/**
 * Why `branch` is no test branch, or null: the TEST_BRANCH pattern first, then git's own name check. Both forms of `done` use it.
 * @param {object} repo the opened repository
 * @param {unknown} branch the `--branch` text, or one entry of `--tests`
 * @returns {string | null} the problem, quoted with JSON.stringify
 * @throws {Error} when git itself fails (a refused name is the returned problem, not a throw)
 */
export function testBranchProblem(repo, branch) {
  if (typeof branch !== 'string' || !TEST_BRANCH.test(branch)) {
    return `${JSON.stringify(branch)} is no test branch: test/<topic>, each part of letters, digits, ., _ and -`;
  }
  try {
    checkBranchName(repo, branch);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return `${JSON.stringify(branch)} is no test branch: git check-ref-format --branch refuses it`;
  }
  return null;
}

/**
 * The test branches of `done --tess --tests`: 1 to MAX_FEATURE_TESTS comma-joined names, each passing testBranchProblem.
 * @param {object} repo the opened repository
 * @param {unknown} text the `--tests` value
 * @returns {string[]} the branches as given (duplicates kept)
 * @throws {UsageError} for a list of the wrong size or a branch that is no test branch
 */
export function parseTestBranches(repo, text) {
  const branches = typeof text === 'string' ? text.split(',') : [];
  if (branches.length === 0 || branches.length > MAX_FEATURE_TESTS) {
    throw new UsageError(`--tests takes 1 to ${MAX_FEATURE_TESTS} test branches, comma-joined (test/<topic>,test/<topic>)`);
  }
  for (const branch of branches) {
    const problem = testBranchProblem(repo, branch);
    if (problem !== null) throw new UsageError(`--tests: ${problem}`);
  }
  return branches;
}

/**
 * Appends one `ready` `tests` event of a feature per branch, in order.
 * @param {object} repo the opened repository
 * @param {{ job: string, feature: string, branches: string[] }} link the checked job, feature and parseTestBranches's branches
 * @returns {boolean} false at the first append that fails (later branches are not tried), else true
 */
export function addFeatureLinks(repo, { job, feature, branches }) {
  return branches.every((branch) => appendTrust(repo.dir, { kind: 'tests', job, piece: null, feature, branch, verdict: 'ready' }));
}

/** The first problem with the arguments of `done --tests`, or null; `flags` are the values read by flagValue. */
function testsDoneProblem(args, flags) {
  const { repoDir, job, piece, branch, verdict, why } = flags;
  if (!isAbsolute(repoDir ?? '')) return 'done needs --repo <absolute path of the main checkout>';
  if (!isName(job) || !isName(piece)) return '--job and --tests need names of letters, digits, - and _';
  if (!TEST_VERDICTS.includes(verdict)) return `--verdict takes ${TEST_VERDICTS.join(' or ')}`;
  if (verdict === 'ready' && branch === undefined) return '--verdict ready needs --branch test/<topic>';
  if (verdict === 'none' && why === undefined) return '--verdict none needs --why <text>';
  if (args.includes('--why') && !isPrintableLine(why, MAX_WHY_CHARS)) {
    return `--why needs one printable line of at most ${MAX_WHY_CHARS} characters`;
  }
  return null;
}

/** Why the board refuses the record, or null: no plan of the job, a piece it lacks, or a branch that is no test branch. */
function refusalOf(repo, plan, { job, piece, branch }) {
  if (plan === null) return `job ${job} is no remembered plan: tick once with --plan <its pieces.json>`;
  if (!plan.pieces.some((entry) => entry.id === piece)) return `piece ${piece} is not in the plan of job ${job}`;
  const problem = branch === undefined ? null : testBranchProblem(repo, branch);
  return problem === null ? null : `--branch ${problem}`;
}

/**
 * The `done --tests` command: appends a `tests` event, tess's tests-first result for a piece, to the repository's trust log and
 * prints `done: tests of <piece>: ready on <branch>` or `done: tests of <piece>: none (<why>)`. It never throws.
 * @param {string[]} args the arguments after `done`
 * @param {{ flagValue: Function, usage: string, doneFailure: Function, rememberedPlan: Function }} board board.mjs's flag reader,
 *   usage text, failure printer and remembered-plan reader
 * @returns {Promise<number>} DONE_TESTS_EXIT: recorded, refused (nothing written), or usage (nothing written)
 */
export async function runDoneTests(args, { flagValue, usage, doneFailure, rememberedPlan }) {
  const [repoDir, job, piece, branch, verdict, why] = FLAGS.map((name) => flagValue(args, name));
  try {
    const problem = testsDoneProblem(args, { repoDir, job, piece, branch, verdict, why });
    if (problem !== null) throw new UsageError(`${problem}. ${usage}`);
    const repo = openRepo(repoDir, null);
    const refusal = refusalOf(repo, await rememberedPlan(repo, job), { job, piece, branch });
    if (refusal !== null) {
      console.error(`done refused: ${cleanText(refusal, PLAIN_LOOK)}`);
      return DONE_TESTS_EXIT.refused;
    }
    const event = { kind: 'tests', job, piece, feature: null, branch: branch ?? null, verdict, ...(why === undefined ? {} : { why }) };
    if (!appendTrust(repo.dir, event)) {
      console.error(`done refused: the test link of ${piece} was not written (the trust log cannot be made or written)`);
      return DONE_TESTS_EXIT.refused;
    }
    console.log(`done: tests of ${piece}: ${verdict === 'ready' ? `ready on ${branch}` : `none (${cleanText(why, PLAIN_LOOK)})`}`);
    return DONE_TESTS_EXIT.recorded;
  } catch (error) {
    return doneFailure(error, UsageError);
  }
}
