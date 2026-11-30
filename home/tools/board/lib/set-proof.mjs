// Purpose: `board set-proof`: records a fix piece's own `proof` (1 to MAX_PROOFS commands) and appends `guard` commands, at any
//   layer, before the build, through start-fix.mjs's lock, temp file and checked rename. It writes the file that holds the fix piece:
//   lex's pieces.json (or the fixes plan), else the job's added file `<repoStateDir>/added-<job>.pieces.json` (lib/added-pieces.mjs),
//   each under its own `<file>.lock`.
// Exports: SET_PROOF_USAGE, setProof({ repo, pieceId, job, proof, guard, replace, env }) -> { job, planPath }, runSetProof(args) ->
//   exit code.
// Invariants: set-proof edits only a fix piece (its `acceptance` starts FIX_PREFIX) and only before its branch lands. A piece that
//   has a proof (an empty list is none) is refused unless `--replace`, which replaces only the proof. Guard commands are kept, each
//   given one is appended when not there yet, at most MAX_GUARDS in all (else refused). A fix started with `--proof-of` has that
//   piece's commands as its guard and no proof. An unreadable remembered-plans list is refused. Refusals throw FixRefusal (exit 1),
//   bad arguments a UsageError (exit 2); each refusal names the next step.
import { UsageError } from '../../git-tidy/lib/git.mjs';
import { openRepo } from '../../git-tidy/lib/repo.mjs';
import { readLandEntries } from '../../land/ledger.mjs';
import { pieceBranch } from './tick-features.mjs';
import { readJobs, withStateLock } from './tick-jobs.mjs';
import { clean } from './tick-lines.mjs';
import { MAX_GUARDS, MAX_PROOFS, isName, readPlan } from './tick-plan.mjs';
import { addedPath, readJobPlan, replaceAdded } from './added-pieces.mjs';
import { FIX_PREFIX, FixRefusal, currentPlan, removeDeadTemps, replacePlan } from './start-fix.mjs';

/** The usage line printed for invalid `board set-proof` arguments. */
export const SET_PROOF_USAGE = 'usage: board.mjs set-proof --repo <abs main checkout> --piece <id> [--job <slug>] --proof <command> [--proof <command>]... [--guard <command>]... [--replace]';
const REPLACE_FLAG = '--replace';
const SET_PROOF_FLAGS = Object.freeze({ '--repo': 'repo', '--piece': 'piece', '--job': 'job', '--proof': 'proof', '--guard': 'guard' });
const LIST_OPTIONS = Object.freeze(['proof', 'guard']);
const SET_PROOF_EXIT = Object.freeze({ recorded: 0, refused: 1, usage: 2 });
const ABSOLUTE_PATH = /^(\/|[A-Za-z]:[\\/])/;
/** The refusal for a piece no remembered plan (or no file that should hold it) has. */
const noPiece = (pieceId) => new FixRefusal(`no piece ${pieceId} in the remembered plans: check --piece and --repo (a fix piece comes from board start --fix)`);

function parseSetProofArgs(args) {
  const options = { repo: '', piece: null, job: null, proof: [], guard: [], replace: false };
  for (let at = 0; at < args.length; at += 1) {
    const flag = args[at];
    if (flag === REPLACE_FLAG) {
      options.replace = true;
      continue;
    }
    if (!Object.hasOwn(SET_PROOF_FLAGS, flag)) throw new UsageError(`unknown argument ${JSON.stringify(flag)} for set-proof. ${SET_PROOF_USAGE}`);
    const value = args[at + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} needs a value. ${SET_PROOF_USAGE}`);
    const option = SET_PROOF_FLAGS[flag];
    if (LIST_OPTIONS.includes(option)) options[option].push(value);
    else options[option] = value;
    at += 1;
  }
  options.proof = [...new Set(options.proof)];
  options.guard = [...new Set(options.guard)];
  if (!ABSOLUTE_PATH.test(options.repo)) throw new UsageError(`set-proof needs --repo <absolute path of the main checkout>. ${SET_PROOF_USAGE}`);
  if (!isName(options.piece)) throw new UsageError(`--piece needs an id of letters, digits, - and _. ${SET_PROOF_USAGE}`);
  if (options.job !== null && !isName(options.job)) throw new UsageError(`--job needs a name of letters, digits, - and _. ${SET_PROOF_USAGE}`);
  if (options.proof.length === 0) throw new UsageError(`set-proof needs --proof <command>. ${SET_PROOF_USAGE}`);
  if (options.proof.length > MAX_PROOFS) throw new UsageError(`set-proof takes at most ${MAX_PROOFS} --proof commands, got ${options.proof.length}. ${SET_PROOF_USAGE}`);
  return options;
}

function planWithPiece(repo, pieceId, job, env) {
  const { plans: paths, problem } = readJobs(repo.dir, env);
  if (problem !== null) throw new FixRefusal(`the remembered plans cannot be read: ${problem}`);
  const matches = [];
  for (const planPath of paths) {
    let plan;
    try {
      plan = readJobPlan(planPath, repo, env);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      continue;
    }
    if ((job === null || plan.job === job) && plan.pieces.some((piece) => piece.id === pieceId)) {
      matches.push({ planPath, job: plan.job });
    }
  }
  if (matches.length === 0) throw noPiece(pieceId);
  if (matches.length > 1) throw new FixRefusal(`${pieceId} is in jobs ${matches.map((match) => match.job).join(' and ')}: add --job <slug>`);
  return matches[0];
}

/** The file that holds the piece: lex's plan when it lists the piece, else the job's added file. */
function writeTarget(repo, planPath, job, pieceId, env) {
  const isAdded = !readPlan(planPath, repo).pieces.some((piece) => piece.id === pieceId);
  return { writePath: isAdded ? addedPath(repo.dir, job, env) : planPath, isAdded };
}

/**
 * Records a fix piece's proof and appends guard commands before its branch lands.
 * @param {{ repo: ReturnType<typeof openRepo>, pieceId: string, job: string | null, proof: string[], guard: string[],
 *   replace?: boolean, env?: object }} options the open repository, piece id, job filter, the proof commands, the guard commands
 *   to append, `replace` (true replaces an existing proof only; guards are kept) and environment (HOME)
 * @returns {{ job: string, planPath: string }} the job and path of lex's plan; the proof is written into the plan file that
 *   holds the piece, else into the job's added file
 * @throws {FixRefusal} an unreadable remembered-plans list, a missing or ambiguous piece, a planned or landed piece, an existing
 *   proof without `replace`, a guard list over MAX_GUARDS, a busy lock or a plan that cannot be read or validated
 * @throws {Error} an unexpected read or write failure
 */
export function setProof({ repo, pieceId, job, proof, guard, replace = false, env = process.env }) {
  const target = planWithPiece(repo, pieceId, job, env);
  const { planPath } = target;
  try {
    const { writePath, isAdded } = writeTarget(repo, planPath, target.job, pieceId, env);
    withStateLock(`${writePath}.lock`, `another board command is writing ${writePath}; run it again`, () => {
      removeDeadTemps(writePath);
      const plan = currentPlan(repo, null, { planPath, writePath, isOwn: false, isAdded }, env);
      const piece = plan.checked.pieces.find((each) => each.id === pieceId);
      if (piece === undefined) throw noPiece(pieceId);
      if (!piece.acceptance?.startsWith(FIX_PREFIX)) throw new FixRefusal(`${pieceId} is a planned piece: its proofs are lex's; ask lex to change them in the plan`);
      if (!replace && (piece.proof?.length ?? 0) > 0) {
        throw new FixRefusal(`${pieceId} has a proof already: to change it before its build (after a send-back), run set-proof again with --replace`);
      }
      const branch = pieceBranch(piece);
      if (readLandEntries(repo.dir, env).entries.some((entry) => entry.branch === branch)) {
        throw new FixRefusal(`${pieceId} has landed: a proof is recorded before the build; start a new fix with board start --fix and set its proof before its build`);
      }
      const rawPiece = plan.raw.pieces.find((each) => each.id === pieceId);
      if (rawPiece === undefined) throw noPiece(pieceId);
      const guards = [...new Set([...(rawPiece.guard ?? []), ...guard])];
      if (guards.length > MAX_GUARDS) throw new FixRefusal(`${pieceId} would have ${guards.length} guard commands: at most ${MAX_GUARDS}`);
      rawPiece.proof = proof;
      if (guards.length > 0) rawPiece.guard = guards;
      if (isAdded) replaceAdded(repo, planPath, writePath, plan.raw);
      else replacePlan(repo, planPath, plan);
    });
  } catch (error) {
    // A busy lock or a rejected plan leaves the plan untouched, so both are refusals.
    if (error instanceof UsageError) throw new FixRefusal(error.message, { cause: error });
    throw error;
  }
  return { job: target.job, planPath };
}

/**
 * Runs `board set-proof`, printing confirmation to stdout or an error to stderr.
 * @param {string[]} args the arguments after `set-proof`
 * @returns {number} 0 recorded, 1 refused, 2 on usage or an unexpected failure
 */
export function runSetProof(args) {
  try {
    const options = parseSetProofArgs(args);
    const repo = openRepo(options.repo, null);
    const { job } = setProof({ repo, pieceId: options.piece, job: options.job, proof: options.proof, guard: options.guard, replace: options.replace });
    console.log(`set-proof: ${clean(options.piece)} of job ${clean(job)} has its proof now`);
    return SET_PROOF_EXIT.recorded;
  } catch (error) {
    if (error instanceof FixRefusal) {
      console.error(`set-proof refused: ${clean(error.message)}`);
      return SET_PROOF_EXIT.refused;
    }
    console.error(`board set-proof: ${error instanceof UsageError ? '' : 'unexpected failure: '}${error.message.split('\n').map(clean).join('\n')}`);
    return SET_PROOF_EXIT.usage;
  }
}
