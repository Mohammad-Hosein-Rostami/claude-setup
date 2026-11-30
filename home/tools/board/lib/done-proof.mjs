// Purpose: `board done --proof` (plan grade-honest, gh-done): appends tess's verdict and grade of a piece's proof run at a sha as a
//   `proof` event to the trust log, only for a proof run `board start --proof` began at a landed sha, and a strong grade only with
//   its wrong-build counts (`--caught`, and `--second` on a sha drawsSecondGrade draws).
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
const FLAGS = ['--repo', '--job', '--proof', '--sha', '--verdict', '--strength', '--caught', '--second', '--detail'];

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
  const { repoDir, job, piece, sha, verdict, strength, detail } = flags;
  if (!isAbsolute(repoDir ?? '')) return 'done needs --repo <absolute path of the main checkout>';
  if (args.includes('--tess') || args.includes('--at')) return 'done --proof takes no --tess or --at';
  if (!isName(job) || !isName(piece)) return '--job and --proof need names of letters, digits, - and _';
  if (!FULL_SHA.test(sha ?? '')) return '--sha needs the full 40-hex sha the proof ran on (the landed commit)';
  if (!PROOF_VERDICTS.includes(verdict)) return `--verdict takes ${PROOF_VERDICTS.join(', ')}`;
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
 * @param {object} record the checked arguments; `counts` and `second` are parseCounts results (null when not given)
 * @returns {string | null} the text after `done --proof refused: `
 */
function refusalOf({ events, entries }, { job, piece, sha, verdict, strength, counts, second }) {
  const sha8 = sha.slice(0, SHORT_SHA);
  if (!events.some((event) => event.kind === 'proof-start' && event.job === job && event.piece === piece && event.sha === sha)) {
    return `no proof run of ${piece} at ${sha8} was started in job ${job} (board start --proof writes its proof-start)`;
  }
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
 * The `done --proof` command: appends a `proof` event, the verdict and grade of a piece's proof run at a sha, to the repository's
 * trust log and prints `done proof <piece> at <sha8>: <verdict>`. It needs no plan. It never throws.
 * @param {string[]} args the arguments after `done`
 * @param {{ flagValue: Function, usage: string, doneFailure: Function }} board board.mjs's flag reader, usage text and failure printer
 * @returns {Promise<number>} DONE_PROOF_EXIT: recorded, refused (nothing written), or usage (nothing written, or the record not written)
 */
export async function runDoneProof(args, { flagValue, usage, doneFailure }) {
  const [repoDir, job, piece, sha, verdict, strength, caught, second, detail] = FLAGS.map((name) => flagValue(args, name));
  try {
    const problem = proofDoneProblem(args, { repoDir, job, piece, sha, verdict, strength, caught, second, detail });
    if (problem !== null) throw new UsageError(`${problem}. ${usage}`);
    const repo = openRepo(repoDir, null);
    const logs = { events: readTrust(repo.dir).events, entries: readLandEntries(repo.dir).entries };
    const [wrong, wrong2] = [parseCounts(caught), parseCounts(second)];
    const refusal = refusalOf(logs, { job, piece, sha, verdict, strength, counts: wrong, second: wrong2 });
    if (refusal !== null) {
      console.error(`done --proof refused: ${refusal}`);
      return DONE_PROOF_EXIT.refused;
    }
    const event = {
      kind: 'proof', job, piece, sha, verdict, strength,
      ...(wrong === null ? {} : { wrong: wrong.shown, caught: wrong.caught }),
      ...(wrong2 === null ? {} : { wrong2: wrong2.shown, caught2: wrong2.caught }),
      ...(detail === undefined ? {} : { detail }),
    };
    const sha8 = sha.slice(0, SHORT_SHA);
    if (!appendTrust(repo.dir, event)) {
      console.error(`board done: the proof record of ${piece} at ${sha8} was not written (the trust log cannot be made or written)`);
      return DONE_PROOF_EXIT.usage;
    }
    console.log(`done proof ${piece} at ${sha8}: ${verdict}`);
    return DONE_PROOF_EXIT.recorded;
  } catch (error) {
    return doneFailure(error, UsageError);
  }
}
