// Purpose: `board done --proof` (plan grade-honest, gh-done): appends tess's verdict and grade of a piece's proof run at a sha as a
//   `proof` event to the trust log, only for a proof run `board start --proof` began at a landed sha, and a strong grade only with
//   its wrong-build counts (`--caught`, and `--second` on a sha drawsSecondGrade draws). With `--regrade <runAt sha>` it appends a
//   `regrade` event instead (verdict pass or fail), only for a re-grade `board start --proof --regrade` began at that run-at sha.
// Exports: DONE_PROOF_EXIT, runDoneProof(args, { flagValue, usage, doneFailure }) -> Promise<exit code>.
// Invariants:
// - It writes one trust line or nothing: a refusal (exit 1) or a usage error (exit 2) writes nothing.
// - A trust log or land ledger that cannot be read goes to doneFailure (exit 2), nothing written: it fails closed.
// - It needs no plan.
import { isAbsolute } from 'node:path';
import { UsageError } from '../../git-tidy/lib/git.mjs';
import { openRepo } from '../../git-tidy/lib/repo.mjs';
import { readLandEntries } from '../../land/ledger.mjs';
import { FULL_SHA, isName, isPrintableLine } from './tick-plan.mjs';
import { MIN_WRONG_BUILDS, PROOF_STRENGTHS, PROOF_VERDICTS, appendTrust, drawsSecondGrade, readTrust } from './trust-log.mjs';

export const DONE_PROOF_EXIT = Object.freeze({ recorded: 0, refused: 1, usage: 2 });
const SHORT_SHA = 8;
const MAX_DETAIL_CHARS = 1024; // the detail path: macOS PATH_MAX; also keeps the trust line under 4 KB (one O_APPEND write)
const COUNTS = /^(\d{1,2})\/(\d{1,2})$/;
const COUNTS_USAGE = '--caught and --second take <caught>/<shown>: two numbers of 0 to 99, caught at most shown';
const REGRADE_VERDICTS = ['pass', 'fail'];
const FLAGS = ['--repo', '--job', '--proof', '--sha', '--verdict', '--strength', '--caught', '--second', '--detail', '--regrade'];

/** The wrong builds of a `<caught>/<shown>` flag text, or null when it is not that form or caught is above shown. */
function parseCounts(text) {
  const match = typeof text === 'string' ? COUNTS.exec(text) : null;
  if (match === null) return null;
  const [caught, shown] = [Number(match[1]), Number(match[2])];
  return caught > shown ? null : { caught, shown };
}

/** COUNTS_USAGE when `--caught` or `--second` is given with a text parseCounts rejects (no value included), else null. */
function countsProblem(args, { caught, second }) {
  const isBad = (name, text) => args.includes(name) && parseCounts(text) === null;
  return isBad('--caught', caught) || isBad('--second', second) ? COUNTS_USAGE : null;
}

/** The first problem with the arguments of `done --proof`, or null; `flags` are the values read by flagValue. */
function proofDoneProblem(args, flags) {
  const { repoDir, job, piece, sha, verdict, strength, detail, regrade } = flags;
  if (!isAbsolute(repoDir ?? '')) return 'done needs --repo <absolute path of the main checkout>';
  if (args.includes('--tess') || args.includes('--at')) return 'done --proof takes no --tess or --at';
  if (!isName(job) || !isName(piece)) return '--job and --proof need names of letters, digits, - and _';
  if (!FULL_SHA.test(sha ?? '')) return '--sha needs the full 40-hex sha the proof ran on (the landed commit)';
  if (args.includes('--regrade') && !FULL_SHA.test(regrade ?? '')) {
    return '--regrade needs the full 40-hex sha the re-grade ran at (its run at: line)';
  }
  if (!PROOF_VERDICTS.includes(verdict)) return `--verdict takes ${PROOF_VERDICTS.join(', ')}`;
  if (args.includes('--regrade') && !REGRADE_VERDICTS.includes(verdict)) return '--verdict takes pass or fail with --regrade';
  if (!PROOF_STRENGTHS.includes(strength)) return '--strength takes strong or weak (how much the proof shows: home/agents/tess.md Proof mode)';
  const counts = countsProblem(args, flags);
  if (counts !== null) return counts;
  if (args.includes('--detail') && !(isAbsolute(detail ?? '') && isPrintableLine(detail, MAX_DETAIL_CHARS))) {
    return `--detail needs an absolute path of one line, at most ${MAX_DETAIL_CHARS} characters`;
  }
  return null;
}

/** Whether a breaker's counts show at least MIN_WRONG_BUILDS wrong builds, every one caught. */
const isFull = (counts) => counts !== null && counts.shown >= MIN_WRONG_BUILDS && counts.caught === counts.shown;

/**
 * Why the board refuses the record, or null. The order is the order the owner reads them in: the run, the landed sha, the grade.
 * @param {{ events: object[], entries: object[] }} logs the trust log's events and the land ledger's entries
 * @param {object} record the checked arguments; `runAt` is the `--regrade` sha (null for a proof); `counts` and `second` are
 *   parseCounts results (null when not given)
 * @returns {string | null} the text after `done --proof refused: `
 */
function refusalOf({ events, entries }, { job, piece, sha, runAt, verdict, strength, counts, second }) {
  const sha8 = sha.slice(0, SHORT_SHA);
  const startKind = runAt === null ? 'proof-start' : 'regrade-start';
  const isStarted = events.some((event) => event.kind === startKind && event.job === job && event.piece === piece && event.sha === sha
    && (runAt === null || event.runAt === runAt));
  if (!isStarted && runAt !== null) {
    return `no re-grade run of ${piece} at ${sha8} with tests at ${runAt.slice(0, SHORT_SHA)} was started in job ${job} (board start --proof --regrade writes its regrade-start)`;
  }
  if (!isStarted) return `no proof run of ${piece} at ${sha8} was started in job ${job} (board start --proof writes its proof-start)`;
  if (!entries.some((entry) => entry.to === sha)) return `${sha8} is no landed commit in the land ledger`;
  if (strength !== 'strong') return null;
  if (verdict !== 'pass') return 'a strong grade needs --verdict pass';
  if (!isFull(counts)) {
    return 'a strong grade needs --caught <caught>/<shown> with at least 3 shown, every one caught (home/agents/tess.md Proof mode)';
  }
  if (drawsSecondGrade(sha) && !isFull(second)) {
    return `a strong grade at ${sha8} needs --second <caught>/<shown> from the second breaker, at least 3 shown, every one caught`;
  }
  return null;
}

/**
 * The trust event of a checked record: a `proof`, or a `regrade` (with its `runAt`) when `runAt` is not null.
 * @param {object} record the checked arguments; `wrong` and `wrong2` are parseCounts results (null when not given)
 * @returns {object} the event appendTrust writes
 */
function eventOf({ job, piece, sha, runAt, verdict, strength, wrong, wrong2, detail }) {
  return {
    kind: runAt === null ? 'proof' : 'regrade', job, piece, sha,
    ...(runAt === null ? {} : { runAt }),
    verdict, strength,
    ...(wrong === null ? {} : { wrong: wrong.shown, caught: wrong.caught }),
    ...(wrong2 === null ? {} : { wrong2: wrong2.shown, caught2: wrong2.caught }),
    ...(detail === undefined ? {} : { detail }),
  };
}

/**
 * The `done --proof` command: appends a `proof` event, the verdict and grade of a piece's proof run at a sha, to the repository's
 * trust log and prints `done proof <piece> at <sha8>: <verdict>`. With `--regrade <sha>` it appends a `regrade` event, the
 * verdict and grade of a re-grade run at that sha, and prints `done re-grade <piece> at <sha8> (run at <sha8>): <verdict>`.
 * It needs no plan. It never throws.
 * @param {string[]} args the arguments after `done`
 * @param {{ flagValue: Function, usage: string, doneFailure: Function }} board board.mjs's flag reader, usage text and failure printer
 * @returns {Promise<number>} DONE_PROOF_EXIT: recorded, refused (nothing written), or usage (nothing written, or the record not written)
 */
export async function runDoneProof(args, { flagValue, usage, doneFailure }) {
  const [repoDir, job, piece, sha, verdict, strength, caught, second, detail, regrade] = FLAGS.map((name) => flagValue(args, name));
  try {
    const problem = proofDoneProblem(args, { repoDir, job, piece, sha, verdict, strength, caught, second, detail, regrade });
    if (problem !== null) throw new UsageError(`${problem}. ${usage}`);
    const repo = openRepo(repoDir, null);
    const logs = { events: readTrust(repo.dir).events, entries: readLandEntries(repo.dir).entries };
    const [wrong, wrong2] = [parseCounts(caught), parseCounts(second)];
    const runAt = args.includes('--regrade') ? regrade : null;
    const refusal = refusalOf(logs, { job, piece, sha, runAt, verdict, strength, counts: wrong, second: wrong2 });
    if (refusal !== null) {
      console.error(`done --proof refused: ${refusal}`);
      return DONE_PROOF_EXIT.refused;
    }
    const sha8 = sha.slice(0, SHORT_SHA);
    if (!appendTrust(repo.dir, eventOf({ job, piece, sha, runAt, verdict, strength, wrong, wrong2, detail }))) {
      const record = runAt === null ? 'proof record' : 're-grade record';
      console.error(`board done: the ${record} of ${piece} at ${sha8} was not written (the trust log cannot be made or written)`);
      return DONE_PROOF_EXIT.usage;
    }
    const done = runAt === null ? `proof ${piece} at ${sha8}` : `re-grade ${piece} at ${sha8} (run at ${runAt.slice(0, SHORT_SHA)})`;
    console.log(`done ${done}: ${verdict}`);
    return DONE_PROOF_EXIT.recorded;
  } catch (error) {
    return doneFailure(error, UsageError);
  }
}
