// Purpose: the tess side of `board start --proof [--regrade]` (start.mjs startProof): whether a proof or a re-grade of a landed
//   piece may start, the test files of the lands linked to it, the folder and file name of tess's detail, and tess's brief.
// Exports: proofRunOf(repo, { job, landed, isRegrade }, nowMs) -> { refusal } or { refusal: null, start, detail, tests, previous },
//   proofBrief({ repo, job, piece, sha, base, folder, detail, planPiece, plan, runAt, tests, previous, isRegrade }) -> lines.
// Invariants: reads the trust log (trust-log.mjs readTrust) once, reads git with diff-tree plumbing only (never a textconv) and
//   makes the proofs folder (mode 0o700) in the repository's state folder; writes nothing else. Prints validated names directly.
//   Free text and paths go through clean, and paths also go through shellWord. The dependency points from start.mjs to this module.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runGit } from '../../git-tidy/lib/git.mjs';
import { shellWord } from '../../git-tidy/lib/shell-word.mjs';
import { releaseCommand } from './start-tess.mjs';
import { repoStateDir } from './tick-jobs.mjs';
import { clean, short } from './tick-lines.mjs';
import { PROOF_STALE_MS, drawsSecondGrade, latestProof, readTrust } from './trust-log.mjs';

const MS_PER_MINUTE = 60 * 1000;
const PROOFS_FOLDER = 'proofs';
const FOLDER_MODE = 0o700;
const TEST_FILE = /\.test\.(mjs|js|cjs)$/;
const DELETED = 'D'; // git's name-status letter of a removed path
const MAX_TEST_LINES = 8;

/** The text, cleaned, or `none` when it is not a string. */
const textOrNone = (text) => (typeof text === 'string' ? clean(text) : 'none');

/** The first `proof` event of the key's job, piece and sha, or undefined: the grade the re-grade is measured against. */
const firstProofOf = (events, { job, piece, sha }) => events.find((event) => event.kind === 'proof' && event.job === job && event.piece === piece && event.sha === sha);

/** Why a proof of the key's piece at its sha cannot start now, or null: its `proof-start` is under 20 minutes old and no verdict followed. */
function proofRunningWhy(events, { job, piece, sha }, nowMs) {
  const latest = latestProof(events, job, piece, sha);
  if (latest?.kind !== 'proof-start') return null;
  const age = nowMs - Date.parse(latest.at);
  if (age >= PROOF_STALE_MS) return null;
  return `a proof of ${piece} at ${short(sha)} started ${Math.floor(age / MS_PER_MINUTE)} min ago: wait for its verdict`;
}

/** The refusal for a re-grade whose proof is not `regradeDue`: tick-proofs.mjs gives only the flag, so the cause is read again here. */
function notDueWhy(events, key, landed, first) {
  const { piece, sha } = key;
  if (events.some((event) => event.kind === 'regrade' && event.job === key.job && event.piece === piece && event.sha === sha && event.runAt === landed.runAt)) {
    return `${piece} has a re-grade at ${short(landed.runAt)} already`;
  }
  if (first.verdict === 'fail' || (first.verdict === 'pass' && first.strength === 'strong')) {
    return `${piece}'s first proof at ${short(sha)} is ${clean(`${first.verdict} ${first.strength}`)}: only a pass or vacuous proof that is not strong is re-graded`;
  }
  return `no test branch linked to ${piece} has landed since its first proof`;
}

/** Why a re-grade of the piece cannot start now, or null: no first proof, not due (notDueWhy), or one started under 20 minutes ago. */
function regradeRefusal(events, key, landed, nowMs) {
  const first = firstProofOf(events, key);
  if (first === undefined) return `${key.piece} has no first proof at ${short(key.sha)}: start its proof first`;
  if (!landed.regradeDue) return notDueWhy(events, key, landed, first);
  if (landed.regradeStartAt === null || nowMs - Date.parse(landed.regradeStartAt) >= PROOF_STALE_MS) return null;
  return `${key.piece} has a re-grade running since ${clean(landed.regradeStartAt)}`;
}

/**
 * The test files the linked lands added or changed and left in place, in first-seen order. Plumbing (diff-tree), not `diff`: it
 * never runs a textconv or external diff program the repository names; runGit does not trim, so a path keeps its spaces.
 * @param {{ dir: string }} repo openRepo's result
 * @param {{ branch: string, from: string, to: string }[]} lands the lands of the piece's linked test branches
 * @returns {string[]} the paths ending in `.test.mjs`, `.test.js` or `.test.cjs`
 * @throws {Error} git diff-tree fails on a land
 */
function testFilesOf(repo, lands) {
  const paths = new Set();
  for (const land of lands) {
    const diff = runGit(repo.dir, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', '--diff-filter=AMD', land.from, land.to]);
    if (diff.status !== 0) throw new Error(`git diff-tree failed for ${clean(land.branch)}: ${diff.stderr}`);
    const fields = diff.stdout.split('\0').slice(0, -1); // -z ends each field with a NUL: (status, path) pairs
    for (let at = 0; at < fields.length; at += 2) {
      if (fields[at] === DELETED) paths.delete(fields[at + 1]);
      else paths.add(fields[at + 1]);
    }
  }
  return [...paths].filter((path) => TEST_FILE.test(path));
}

/**
 * The detail file tess writes its proof's evidence to, `<repoStateDir>/proofs/<job>-<piece>-<sha8>.md` (a re-grade:
 * `...-<sha8>-regrade-<run at 8>.md`); makes the folder.
 * @param {{ dir: string }} repo openRepo's result
 * @param {{ job: string, piece: string, sha: string, regradeAt?: string | null }} proofOf the job, the piece's id, the full landed
 *   sha and, for a re-grade, the full sha it runs at
 * @returns {string} the absolute path (the file itself is tess's to write)
 * @throws {Error} the folder cannot be made
 */
function proofDetail(repo, { job, piece, sha, regradeAt = null }) {
  const folder = join(repoStateDir(repo.dir), PROOFS_FOLDER);
  mkdirSync(folder, { recursive: true, mode: FOLDER_MODE });
  return join(folder, `${job}-${piece}-${short(sha)}${regradeAt === null ? '' : `-regrade-${short(regradeAt)}`}.md`);
}

/**
 * What `board start --proof [--regrade]` needs of a piece's landed proof entry: whether the run may start, and if so its start
 * event, the detail file and the test files (git: the linked lands' diffs) and the first proof's detail path.
 * @param {{ dir: string }} repo openRepo's result
 * @param {{ job: string, landed: object, isRegrade: boolean }} run the job and the tick's proof entry of the piece (tick-proofs.mjs
 *   proofsOf: piece, sha, runAt, tests, regradeDue, regradeStartAt), and whether this is a re-grade
 * @param {number} nowMs the time now, in ms
 * @returns {{ refusal: string } | { refusal: null, start: object, detail: string, tests: string[], previous: string | null }}
 *   the refusal text (`start refused: ` is added by the caller), or the `proof-start` or `regrade-start` event to write at the run's
 *   `runAt`, the detail path, the test files, and for a re-grade the first proof's detail (else null)
 * @throws {Error} the proofs folder cannot be made or git diff-tree fails
 */
export function proofRunOf(repo, { job, landed, isRegrade }, nowMs) {
  let events;
  try {
    ({ events } = readTrust(repo.dir));
  } catch (error) {
    return { refusal: `the trust log cannot be read (${clean(error.message.split('\n')[0])})` };
  }
  const key = { job, piece: landed.piece, sha: landed.sha };
  const refusal = isRegrade ? regradeRefusal(events, key, landed, nowMs) : proofRunningWhy(events, key, nowMs);
  if (refusal !== null) return { refusal };
  const tests = testFilesOf(repo, landed.tests);
  const detail = proofDetail(repo, { ...key, regradeAt: isRegrade ? landed.runAt : null });
  const first = firstProofOf(events, key);
  const previous = isRegrade && typeof first.detail === 'string' ? first.detail : null;
  return { refusal: null, start: { kind: isRegrade ? 'regrade-start' : 'proof-start', ...key, runAt: landed.runAt }, detail, tests, previous };
}

/** At most MAX_TEST_LINES `tests:` lines, one per file, then the count of the files not listed. */
function testLines(tests) {
  const rest = tests.length - MAX_TEST_LINES;
  return [...tests.slice(0, MAX_TEST_LINES).map((path) => `tests: node --test ${shellWord(clean(path))}`), ...(rest > 0 ? [`tests: ${rest} more not listed`] : [])];
}

/**
 * tess's brief for a proof or re-grade run: the landed sha, the sha the run is at when linked tests landed after it, the commit
 * before the land, the piece's files, the feature's spec, the piece's acceptance, whether a second breaker grades it (trust-log.mjs
 * drawsSecondGrade), its proof and guard commands, the linked tests, a re-grade's previous detail, the detail file, and the `done:`
 * and `release:` commands tess runs last.
 * @param {{ repo: { dir: string }, job: string, piece: string, sha: string, base: string, folder: string, detail: string,
 *   planPiece: { files?: string[], proof?: string[], guard?: string[], acceptance?: string, feature?: string },
 *   plan: { features: { id: string, spec?: string }[] }, runAt?: string | null, tests?: string[], previous?: string | null,
 *   isRegrade?: boolean }} proof the repo, the job, the piece's id, its landed sha and main's sha before the land (full), the claimed
 *   snapshot's folder, proofDetail's path, the plan piece (files, proof, guard, acceptance, feature), the plan (readPlan's result:
 *   its features' spec), the sha the snapshot is at (printed when it is not `sha`), the test files, the first proof's detail path
 *   (a re-grade; null prints `none`) and whether it is a re-grade
 * @returns {string[]} the brief's lines, from `tess proof:` (a re-grade: `tess re-grade:`) to `release:`
 */
export function proofBrief({ repo, job, piece, sha, base, folder, detail, planPiece, plan, runAt = null, tests = [], previous = null, isRegrade = false }) {
  const detailWord = shellWord(clean(detail));
  const spec = plan.features.find((each) => each.id === planPiece.feature)?.spec;
  const isDrawn = drawsSecondGrade(sha);
  const counts = `--caught <caught>/<shown>${isDrawn ? ' --second <caught>/<shown>' : ''}`;
  const where = `in ${shellWord(clean(folder))}`;
  const first = isRegrade
    ? `tess re-grade: ${piece} of job ${job} at ${short(runAt)} (tests landed) ${where}; landed ${short(sha)}, base ${short(base)}`
    : `tess proof: ${piece} of job ${job} at ${short(sha)} (landed) ${where}; base ${short(base)} (main before the land)`;
  return [
    first,
    `sha: ${sha}`,
    ...(runAt !== null && runAt !== sha ? [`run at: ${runAt}`] : []),
    `base: ${base}`,
    `files: ${(planPiece.files ?? []).map((file) => shellWord(clean(file))).join(', ')}`,
    `spec: ${textOrNone(spec)}`,
    `acceptance: ${textOrNone(planPiece.acceptance)}`,
    `second grader: ${isDrawn ? 'yes' : 'no'}`,
    ...(planPiece.proof ?? []).map((command) => `proof: ${clean(command)}`),
    ...(planPiece.guard ?? []).map((command) => `guard: ${clean(command)}`),
    ...testLines(tests),
    ...(isRegrade ? [`previous: ${previous === null ? 'none' : shellWord(clean(previous))}`] : []),
    `detail: ${detailWord}`,
    `done: node ~/.claude/tools/board/board.mjs done --repo ${shellWord(clean(repo.dir))} --job ${job} --proof ${piece} --sha ${sha}${isRegrade ? ` --regrade ${runAt}` : ''} --verdict <${isRegrade ? 'pass|fail' : 'pass|fail|vacuous'}> --strength <strong|weak> ${counts} --detail ${detailWord}`,
    `release: ${releaseCommand(repo, folder)}`,
  ];
}
