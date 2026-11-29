// Purpose: show the repository's trust counts, trust bar and evidence review, and give the tick its trust counts and job event.
// Exports: TRUST_USAGE, jobPieces(plan), jobEvent(path, repo), trustCounts(options), trustLines(repo, options), runTrust(args).
// Invariants: trust facts come only from the trust log, the remembered and forgotten plans and the land ledger.
//   The only writes are openRepo's base mark and the review event after printing a nonempty --review brief.
import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UsageError } from '../../git-tidy/lib/git.mjs';
import { openRepo } from '../../git-tidy/lib/repo.mjs';
import { readLandEntries } from '../../land/ledger.mjs';
import { dayText, systemTimeZone } from './local-clock.mjs';
import { FIX_PREFIX } from './start-fix.mjs';
import { pieceBranch } from './tick-features.mjs';
import { landsOfPlan, readJobs, repoStateDir } from './tick-jobs.mjs';
import { clean } from './tick-lines.mjs';
import { FULL_SHA, isName, readPlan } from './tick-plan.mjs';
import { FOUND, TRUST_FILE, UNKNOWN_FOUND, appendTrust, readTrust } from './trust-log.mjs';

/** The usage line printed for invalid `board trust` arguments. */
export const TRUST_USAGE = 'usage: board.mjs trust --repo <abs main checkout> [--job <slug>] [--review]';
const EXIT = Object.freeze({ shown: 0, usage: 2 });
const VALUE_FLAGS = Object.freeze({ '--repo': 'repo', '--job': 'job' });
const LAST_JOBS = 10;
const BAR_JOBS = 10;
const BAR_PERCENT = 90;
const WHOLE_PERCENT = 100;
const REVIEW_JOBS = 5;
const PROOFS_OFF = 'off';
const NO_RECORDS = 'trust: no records yet';

function parseTrustArgs(args) {
  const options = { repo: '', job: null, isReview: false };
  for (let at = 0; at < args.length; at += 1) {
    const flag = args[at];
    if (flag === '--review') {
      options.isReview = true;
      continue;
    }
    const value = args[at + 1];
    if (!Object.hasOwn(VALUE_FLAGS, flag) || value === undefined || value.startsWith('--')) throw new UsageError(TRUST_USAGE);
    options[VALUE_FLAGS[flag]] = value;
    at += 1;
  }
  if (!isAbsolute(options.repo)) throw new UsageError(`trust needs --repo <absolute path of the main checkout>. ${TRUST_USAGE}`);
  if (options.job === null) return options;
  if (options.isReview) throw new UsageError(`--review is repo-wide. ${TRUST_USAGE}`);
  if (!isName(options.job)) throw new UsageError(`--job needs a name of letters, digits, - and _. ${TRUST_USAGE}`);
  return options;
}

/**
 * Keeps the piece facts the trust view and tick need, in plan order.
 * @param {ReturnType<typeof readPlan>} plan the checked plan
 * @returns {{ id: string, hasProof: boolean, branch?: string }[]} the pieces, omitting the default branch
 */
export function jobPieces(plan) {
  return plan.pieces.map((piece) => ({
    id: piece.id,
    hasProof: (piece.proof?.length ?? 0) + (piece.guard?.length ?? 0) > 0,
    ...(typeof piece.branch === 'string' && { branch: piece.branch }),
  }));
}

/**
 * Captures the plan's facts before the tick forgets it.
 * @param {string} path the absolute plan path
 * @param {ReturnType<typeof openRepo>} repo the open repository
 * @returns the job event, with null job and pieces when the plan cannot be read or validated
 * @throws {Error} an unexpected plan reader failure
 */
export function jobEvent(path, repo) {
  const plan = readPlanOrNull(path, repo);
  if (plan === null) return { kind: 'job', job: null, path, pieces: null };
  return { kind: 'job', job: plan.job, path, base: plan.base, pieces: jobPieces(plan) };
}

const isFix = (event) => event.kind === 'fix';
const cleanName = (name) => clean(typeof name === 'string' ? name : 'unknown');

function countFixes(events, job) {
  const fixes = { all: 0, owner: 0, tess: 0, codex: 0, other: 0, unknown: 0 };
  for (const event of events) {
    if (!isFix(event) || event.job !== job) continue;
    const found = FOUND.includes(event.found) ? event.found : UNKNOWN_FOUND;
    fixes.all += 1;
    fixes[found] += 1;
  }
  return fixes;
}

/**
 * Counts lands, proofs at their landed shas and fixes for one job without changing its inputs.
 * @param {{ job: string | null, pieces: ReturnType<typeof jobPieces>, entries: object[], events: object[], isPending: boolean }} options
 *   The job, its pieces, lands in ledger order, events in log order and whether missing results are still pending.
 * @returns the piece totals and fix counts for the trust view and tick
 */
export function trustCounts({ job, pieces, entries, events, isPending }) {
  const counts = { total: pieces.length, landed: 0, proved: 0, firstTry: 0, vacuous: 0, failed: 0, pending: 0, unproved: 0 };
  for (const piece of pieces) {
    const branch = pieceBranch(piece);
    const land = entries.findLast((entry) => entry.branch === branch);
    if (land === undefined) continue;
    counts.landed += 1;
    if (piece.hasProof !== true) continue;
    const results = events.filter((event) => event.kind === 'proof' && event.job === job && event.piece === piece.id && event.sha === land.to);
    const verdict = results[0]?.verdict;
    counts.proved += 1;
    counts.firstTry += Number(verdict === 'pass' || verdict === 'vacuous');
    counts.vacuous += Number(verdict === 'vacuous');
    counts.failed += Number(results.some((event) => event.verdict === 'fail'));
    if (results.length === 0) counts[isPending ? 'pending' : 'unproved'] += 1;
  }
  return { ...counts, fixes: countFixes(events, job) };
}

function readPlanOrNull(path, repo) {
  try {
    return readPlan(path, repo);
  } catch (error) {
    if (error instanceof UsageError) return null;
    throw error;
  }
}

function isJobEvent({ kind, job, base, pieces }) {
  if (kind !== 'job' || (job !== null && !isName(job))) return false;
  if (pieces === null) return true;
  return typeof base === 'string' && FULL_SHA.test(base) && Array.isArray(pieces) && pieces.every((piece) => isName(piece?.id));
}

function newestJobs(events) {
  const jobs = new Map();
  for (const event of events) {
    if (!isJobEvent(event)) continue;
    const key = event.job ?? event.path;
    jobs.delete(key); // Put the key at the position of its newest event.
    jobs.set(key, event);
  }
  return jobs;
}

function readTrustView(repo, env) {
  const { events, unreadable } = readTrust(repo.dir, env);
  if (events.length === 0 && unreadable === 0) return null;
  const { plans: paths, problem } = readJobs(repo.dir, env);
  const plansByPath = new Map();
  const planAt = (path) => {
    if (typeof path !== 'string') return null;
    if (!plansByPath.has(path)) plansByPath.set(path, readPlanOrNull(path, repo));
    return plansByPath.get(path);
  };
  const plans = paths.map(planAt).filter((plan) => plan !== null);
  const plansUnreadable = paths.length - plans.length + Number(problem !== null);
  const lastReview = events.findLastIndex((event) => event.kind === 'review');
  let entries = [];
  let ledgerProblem = null;
  try {
    entries = readLandEntries(repo.dir, env).entries;
  } catch (error) {
    ledgerProblem = error.message.split('\n')[0];
  }
  return {
    events, unreadable, plans, plansUnreadable, planAt, lastReview, entries, ledgerProblem,
    forgotten: newestJobs(events), isProofsOn: env.BOARD_PROOFS !== PROOFS_OFF,
  };
}

function countJob(repo, plan, { entries, events }, isPending) {
  return trustCounts({ job: plan.job, pieces: plan.pieces, entries: landsOfPlan(repo, plan, entries), events, isPending });
}

function formatJob(key, counts, ledgerProblem) {
  const name = cleanName(key);
  if (counts === null) return `trust ${name}: plan unreadable when forgotten`;
  const { total, landed, proved, firstTry, vacuous, failed, pending, unproved, fixes } = counts;
  const results = ledgerProblem === null
    ? `landed ${landed}/${total}; proofs first try ${firstTry}/${proved} (vacuous ${vacuous}, failed ${failed}, pending ${pending}, unproved ${unproved})`
    : `landed unknown/${total}; proofs first try unknown`;
  return `trust ${name}: ${results}; fixes after land ${fixes.all} (owner ${fixes.owner}, tess ${fixes.tess}, codex ${fixes.codex}, other ${fixes.other}, unknown ${fixes.unknown})`;
}

function formatBar(keys, { ledgerProblem, unreadable }, countForgotten) {
  if (ledgerProblem !== null) return `bar: unknown (the land ledger cannot be read: ${clean(ledgerProblem)})`;
  if (keys.length < BAR_JOBS) return `bar: not yet (${keys.length} of ${BAR_JOBS} jobs)`;
  const jobs = keys.map(countForgotten).filter((counts) => counts !== null);
  const sum = (field) => jobs.reduce((total, counts) => total + field(counts), 0);
  const owner = sum((counts) => counts.fixes.owner);
  const unproved = sum((counts) => counts.unproved);
  const firstTry = sum((counts) => counts.firstTry);
  const proved = sum((counts) => counts.proved);
  const unknown = keys.length - jobs.length;
  const failures = [];
  if (owner > 0) failures.push(`owner fixes ${owner}`);
  if (unproved > 0) failures.push(`unproved ${unproved}`);
  if (proved === 0 || firstTry * WHOLE_PERCENT < proved * BAR_PERCENT) failures.push(`first try ${firstTry}/${proved} under ${BAR_PERCENT}%`);
  if (unknown > 0) failures.push(`${unknown} jobs unknown`);
  if (unreadable > 0) failures.push(`unknown ${unreadable}`);
  return failures.length === 0 ? 'bar: met' : `bar: not met (${failures.join('; ')})`;
}

function reviewDue({ events, lastReview }) {
  const since = events.slice(lastReview + 1);
  const jobs = newestJobs(since).size;
  const hasOwnerFix = since.some((event) => isFix(event) && event.found === 'owner');
  if (jobs < REVIEW_JOBS && !hasOwnerFix) return [];
  const day = dayText(Date.parse(events[Math.max(0, lastReview)].at), systemTimeZone());
  return [`review due: ${jobs} ${jobs === 1 ? 'job' : 'jobs'} since ${day}`];
}

function formatTrustLines(repo, view, job) {
  if (view === null) return [NO_RECORDS];
  const { plans, forgotten, plansUnreadable, unreadable, ledgerProblem, isProofsOn } = view;
  const keys = [...forgotten.keys()];
  const remembered = job === null ? plans : plans.filter((plan) => plan.job === job);
  const shown = job === null ? keys.slice(-LAST_JOBS).filter((key) => !plans.some((plan) => plan.job === key)) : [];
  if (job !== null && remembered.length === 0) {
    if (!forgotten.has(job)) throw new UsageError(`no job ${clean(job)} in the remembered plans or the trust log`);
    shown.push(job);
  }
  const forgottenCounts = new Map();
  const countForgotten = (key) => {
    const event = forgotten.get(key);
    if (event.pieces === null) return null;
    // A row and the bar may need the same counts. Finding a plan's lands runs git.
    if (!forgottenCounts.has(key)) forgottenCounts.set(key, countJob(repo, event, view, false));
    return forgottenCounts.get(key);
  };
  const lines = shown.map((key) => formatJob(key, countForgotten(key), ledgerProblem));
  for (const plan of remembered) {
    const counts = countJob(repo, { ...plan, pieces: jobPieces(plan) }, view, isProofsOn);
    lines.push(formatJob(plan.job, counts, ledgerProblem));
  }
  if (plansUnreadable > 0) lines.push(`plans: ${plansUnreadable} unreadable`);
  if (unreadable > 0) lines.push(`unknown ${unreadable}: trust log lines that do not parse (a torn line may hide a result; never counted as a pass)`);
  lines.push(formatBar(keys.slice(-BAR_JOBS), view, countForgotten), ...reviewDue(view));
  return lines;
}

/**
 * Reads and formats the trust view for all jobs or one named job.
 * @param {ReturnType<typeof openRepo>} repo the open repository
 * @param {{ job: string | null, env: object }} options the job filter and environment (HOME and BOARD_PROOFS)
 * @returns {string[]} the lines in display order
 * @throws {UsageError} the job is absent when there are trust records
 * @throws {Error} an unreadable trust log or other unexpected reader failure
 */
export function trustLines(repo, { job, env }) {
  return formatTrustLines(repo, readTrustView(repo, env), job);
}

function formatReviewFix(fix, { plans, forgotten, planAt }, timeZone) {
  const plan = plans.find((plan) => plan.job === fix.job) ?? planAt(forgotten.get(fix.job)?.path);
  const acceptance = plan?.pieces.find((piece) => piece.id === fix.piece)?.acceptance;
  const spec = acceptance?.startsWith(FIX_PREFIX) ? acceptance.slice(FIX_PREFIX.length) : acceptance;
  const day = dayText(Date.parse(fix.at), timeZone);
  return `fix ${cleanName(fix.piece)} (job ${cleanName(fix.job)}, found ${cleanName(fix.found)}, ${day}): ${clean(spec ?? 'spec unknown (its plan cannot be read)')}`;
}

function printReview(repo, view, env) {
  const { events, lastReview } = view;
  const lines = ['analysis: evidence review', ...formatTrustLines(repo, view, null)];
  const fixes = events.slice(lastReview + 1).filter(isFix);
  const earlier = events.slice(0, Math.max(0, lastReview)).filter(isFix).length;
  lines.push(`${lastReview === -1 ? 'fixes' : 'fixes since the last review'}: ${fixes.length}`);
  const timeZone = systemTimeZone();
  for (const fix of fixes) lines.push(formatReviewFix(fix, view, timeZone));
  if (earlier > 0) lines.push(`earlier fixes: ${earlier} (all in ${clean(join(repoStateDir(repo.dir, env), TRUST_FILE))})`);
  lines.push(
    'steps:',
    '1. Give each fix above its cause class: platform fact, case not stated, caller left out, edge or regression, misread brief, skill knowledge, stale test.',
    '2. Give each its fix on the ladder: a check in a tool, a platform-facts.md entry, a principle, agent or skill text.',
    '3. A finding seen twice is a candidate for the ladder; seen three times, it is overdue.',
    '4. Write the fixes as a plan with pieces.',
  );
  const script = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), '..', '..', '..', '..', 'scripts', 'agent-usage.mjs');
  if (existsSync(script)) lines.push(`5. Read the send-backs with: node ${clean(script)}`);
  console.log(lines.join('\n'));
  if (appendTrust(repo.dir, { kind: 'review' }, env)) return;
  console.error('board trust: the review record was not written (the trust log cannot be made or written); the review stays due');
}

/**
 * Runs `board trust`, printing the view or review to stdout and reporting errors on stderr.
 * @param {string[]} args the arguments after `trust`
 * @returns {number} 0 when shown, 2 on usage or an unexpected failure
 */
export function runTrust(args) {
  try {
    const { repo: repoDir, job, isReview } = parseTrustArgs(args);
    const repo = openRepo(repoDir, null);
    const env = process.env;
    const view = readTrustView(repo, env);
    if (isReview && view !== null) printReview(repo, view, env);
    else console.log(formatTrustLines(repo, view, job).join('\n'));
    return EXIT.shown;
  } catch (error) {
    console.error(`board trust: ${error instanceof UsageError ? '' : 'unexpected failure: '}${error.message.split('\n').map(clean).join('\n')}`);
    return EXIT.usage;
  }
}
