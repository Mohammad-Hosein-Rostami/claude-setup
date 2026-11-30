// Purpose: show the repository's trust counts, trust bar and review-due line, and give the tick its job event; the --review brief is trust-review.mjs's.
// Exports: TRUST_USAGE, jobEvent(path, repo), reviewDueLines({ events, lastReview }), formatJob(key, counts, ledgerProblem),
//   trustLines(repo, options), runTrust(args).
// Invariants: trust facts come only from the trust log, the remembered and forgotten plans and the land ledger.
//   The only writes are openRepo's base mark and, through trust-review.mjs printReview, the review event after printing a nonempty --review brief.
import { isAbsolute } from 'node:path';
import { UsageError } from '../../git-tidy/lib/git.mjs';
import { openRepo } from '../../git-tidy/lib/repo.mjs';
import { readLandEntries } from '../../land/ledger.mjs';
import { readJobPlan } from './added-pieces.mjs';
import { dayText, systemTimeZone } from './local-clock.mjs';
import { landsOfPlan, readJobs } from './tick-jobs.mjs';
import { clean } from './tick-lines.mjs';
import { FULL_SHA, isName } from './tick-plan.mjs';
import { jobPieces, repairEvents, trustCounts } from './trust-counts.mjs';
import { readTrust } from './trust-log.mjs';
import { cleanName, isFix, isFoundMove, printReview } from './trust-review.mjs';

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

function readPlanOrNull(path, repo, env) {
  try {
    return readJobPlan(path, repo, env);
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
    if (!plansByPath.has(path)) plansByPath.set(path, readPlanOrNull(path, repo, env));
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

function countJob(repo, plan, { entries, events }, isPending, jobs) {
  return trustCounts({ job: plan.job, pieces: plan.pieces, entries: landsOfPlan(repo, plan, entries), events, isPending, jobs });
}

/** The `board trust` line of one job: its landed and first-try counts and its fixes after land; `counts` null for a plan that was unreadable when forgotten. */
export function formatJob(key, counts, ledgerProblem) {
  const name = cleanName(key);
  if (counts === null) return `trust ${name}: plan unreadable when forgotten`;
  const { total, landed, proved, firstTry, strong, weak, old, ungraded, vacuous, failed, pending, unproved, guardOnly, fixes } = counts;
  const results = ledgerProblem === null
    ? `landed ${landed}/${total}; proofs first try ${firstTry}/${proved} (strong ${strong}, weak ${weak}, old ${old}, ungraded ${ungraded}, vacuous ${vacuous}, failed ${failed}, pending ${pending}, unproved ${unproved}, guard only ${guardOnly})`
    : `landed unknown/${total}; proofs first try unknown`;
  return `trust ${name}: ${results}; fixes after land ${fixes.all} (owner ${fixes.owner}, spot ${fixes.spot}, tess ${fixes.tess}, codex ${fixes.codex}, other ${fixes.other}, unknown ${fixes.unknown}); no defect ${fixes.noDefect}`;
}

function formatBar(keys, { ledgerProblem, unreadable }, countForgotten) {
  if (ledgerProblem !== null) return `bar: unknown (the land ledger cannot be read: ${clean(ledgerProblem)})`;
  if (keys.length < BAR_JOBS) return `bar: not yet (${keys.length} of ${BAR_JOBS} jobs)`;
  const jobs = keys.map(countForgotten).filter((counts) => counts !== null);
  const sum = (field) => jobs.reduce((total, counts) => total + field(counts), 0);
  const ownerOrSpot = sum((counts) => counts.fixes.owner + counts.fixes.spot);
  const unproved = sum((counts) => counts.unproved);
  const strong = sum((counts) => counts.strong);
  const proved = sum((counts) => counts.proved);
  const unknown = keys.length - jobs.length;
  const failures = [];
  if (ownerOrSpot > 0) failures.push(`owner or spot fixes ${ownerOrSpot}`);
  if (unproved > 0) failures.push(`unproved ${unproved}`);
  if (proved === 0 || strong * WHOLE_PERCENT < proved * BAR_PERCENT) failures.push(`strong first try ${strong}/${proved} under ${BAR_PERCENT}%`);
  if (unknown > 0) failures.push(`${unknown} jobs unknown`);
  if (unreadable > 0) failures.push(`unknown ${unreadable}`);
  return failures.length === 0 ? 'bar: met' : `bar: not met (${failures.join('; ')})`;
}

/**
 * Says when an evidence review is due and why, so the count that caused it is visible.
 * @param {{ events: object[], lastReview: number }} view the trust events and the index of the last review (-1 for none)
 * @returns {string[]} one line when the jobs or the owner- or spot-found fixes and moves since the last review reach the limit, else none
 */
export function reviewDueLines({ events, lastReview }) {
  const since = events.slice(lastReview + 1);
  const jobs = newestJobs(since).size;
  const ownerOrSpotFound = since.filter((event) => (isFix(event) || isFoundMove(event)) && (event.found === 'owner' || event.found === 'spot')).length;
  if (jobs < REVIEW_JOBS && ownerOrSpotFound === 0) return [];
  const day = dayText(Date.parse(events[Math.max(0, lastReview)].at), systemTimeZone());
  const jobWord = jobs === 1 ? 'job' : 'jobs';
  const fixWord = ownerOrSpotFound === 1 ? 'fix' : 'fixes';
  return [`review due: ${jobs} ${jobWord} and ${ownerOrSpotFound} owner- or spot-found ${fixWord} since ${day} (due at ${REVIEW_JOBS} jobs or 1 owner- or spot-found fix)`];
}

// A job event saved before `isGuardOnly` existed cannot tell a proof from a guard. Count it from its plan when that plan is
// still the same job's; else trust-counts.mjs counts each such piece as guard only, never a pass.
function withPlanPieces(event, { planAt }) {
  if (!event.pieces.some((piece) => piece.isGuardOnly === undefined)) return event;
  const plan = planAt(event.path);
  return plan !== null && plan.job === event.job ? { ...event, pieces: jobPieces(plan) } : event;
}

function formatTrustLines(repo, view, job) {
  if (view === null) return [NO_RECORDS];
  const { plans, forgotten, plansUnreadable, unreadable, ledgerProblem, isProofsOn } = view;
  const keys = [...forgotten.keys()];
  const jobs = [...new Set([...plans.map((plan) => plan.job), ...keys])]; // every slug known here, so a move counts in its own job only
  // a planned repair counts against the job it repairs (plan final-round, fr-repairs); the review line keeps the log's events
  const planned = [...plans.flatMap((plan) => jobPieces(plan)), ...[...forgotten.values()].flatMap(({ pieces }) => pieces ?? [])];
  const counted = { ...view, events: [...view.events, ...repairEvents(planned, view.entries)] };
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
    if (!forgottenCounts.has(key)) forgottenCounts.set(key, countJob(repo, withPlanPieces(event, view), counted, false, jobs));
    return forgottenCounts.get(key);
  };
  const lines = shown.map((key) => formatJob(key, countForgotten(key), ledgerProblem));
  for (const plan of remembered) {
    const counts = countJob(repo, { ...plan, pieces: jobPieces(plan) }, counted, isProofsOn, jobs);
    lines.push(formatJob(plan.job, counts, ledgerProblem));
  }
  if (plansUnreadable > 0) lines.push(`plans: ${plansUnreadable} unreadable`);
  if (unreadable > 0) lines.push(`unknown ${unreadable}: trust log lines that do not parse (a torn line may hide a result; never counted as a pass)`);
  lines.push(formatBar(keys.slice(-BAR_JOBS), view, countForgotten), ...reviewDueLines(view));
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
    if (isReview && view !== null) printReview(repo, view, env, formatTrustLines(repo, view, null));
    else console.log(formatTrustLines(repo, view, job).join('\n'));
    return EXIT.shown;
  } catch (error) {
    console.error(`board trust: ${error instanceof UsageError ? '' : 'unexpected failure: '}${error.message.split('\n').map(clean).join('\n')}`);
    return EXIT.usage;
  }
}
