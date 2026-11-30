// Purpose: the tess side of `board start --proof` (start.mjs startProof): whether a proof of a landed piece already runs, the folder
//   and file name of tess's detail, and tess's brief for the proof run.
// Exports: proofRunningWhy(repo, { job, piece, sha }, nowMs), proofDetail(repo, { job, piece, sha }),
//   proofBrief({ repo, job, piece, sha, base, folder, detail, planPiece, plan }) -> lines.
// Invariants: reads the trust log (trust-log.mjs readTrust) and makes the proofs folder (mode 0o700) in the repository's state folder;
//   writes nothing else. Prints validated names directly. Free text and paths go through clean, and paths also go through
//   shellWord. The dependency points from start.mjs to this module.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { shellWord } from '../../git-tidy/lib/shell-word.mjs';
import { releaseCommand } from './start-tess.mjs';
import { repoStateDir } from './tick-jobs.mjs';
import { clean, short } from './tick-lines.mjs';
import { PROOF_STALE_MS, drawsSecondGrade, latestProof, readTrust } from './trust-log.mjs';

const MS_PER_MINUTE = 60 * 1000;
const PROOFS_FOLDER = 'proofs';
const FOLDER_MODE = 0o700;

/** The text, cleaned, or `none` when it is not a string. */
const textOrNone = (text) => (typeof text === 'string' ? clean(text) : 'none');

/**
 * Why a proof of a piece at a sha cannot start now, or null: its `proof-start` is under 20 minutes old and no verdict followed.
 * @param {{ dir: string }} repo openRepo's result
 * @param {{ job: string, piece: string, sha: string }} proofOf the job, the piece's id and the full landed sha
 * @param {number} nowMs the time now, in ms
 * @returns {string | null} the refusal text (`start refused: ` is added by the caller), or null when a proof may start
 */
export function proofRunningWhy(repo, { job, piece, sha }, nowMs) {
  let events;
  try {
    ({ events } = readTrust(repo.dir));
  } catch (error) {
    return `the trust log cannot be read (${clean(error.message.split('\n')[0])})`;
  }
  const latest = latestProof(events, job, piece, sha);
  if (latest?.kind !== 'proof-start') return null;
  const age = nowMs - Date.parse(latest.at);
  if (age >= PROOF_STALE_MS) return null;
  return `a proof of ${piece} at ${short(sha)} started ${Math.floor(age / MS_PER_MINUTE)} min ago: wait for its verdict`;
}

/**
 * The detail file tess writes its proof's evidence to, `<repoStateDir>/proofs/<job>-<piece>-<sha8>.md`; makes the folder.
 * @param {{ dir: string }} repo openRepo's result
 * @param {{ job: string, piece: string, sha: string }} proofOf the job, the piece's id and the full landed sha
 * @returns {string} the absolute path (the file itself is tess's to write)
 * @throws {Error} the folder cannot be made
 */
export function proofDetail(repo, { job, piece, sha }) {
  const folder = join(repoStateDir(repo.dir), PROOFS_FOLDER);
  mkdirSync(folder, { recursive: true, mode: FOLDER_MODE });
  return join(folder, `${job}-${piece}-${short(sha)}.md`);
}

/**
 * tess's brief for a proof run: the landed sha and the commit before it, the piece's files, the feature's spec, the piece's
 * acceptance, whether a second breaker grades it (trust-log.mjs drawsSecondGrade), its proof and guard commands, the detail file,
 * and the `done:` and `release:` commands tess runs last.
 * @param {{ repo: { dir: string }, job: string, piece: string, sha: string, base: string, folder: string, detail: string,
 *   planPiece: { files?: string[], proof?: string[], guard?: string[], acceptance?: string, feature?: string },
 *   plan: { features: { id: string, spec?: string }[] } }} proof the repo, the job, the piece's id, its landed sha and main's sha
 *   before the land (full), the claimed snapshot's folder, proofDetail's path, the plan piece (files, proof, guard, acceptance,
 *   feature) and the plan (readPlan's result: its features' spec)
 * @returns {string[]} the brief's lines, from `tess proof:` to `release:`
 */
export function proofBrief({ repo, job, piece, sha, base, folder, detail, planPiece, plan }) {
  const detailWord = shellWord(clean(detail));
  const spec = plan.features.find((each) => each.id === planPiece.feature)?.spec;
  const isDrawn = drawsSecondGrade(sha);
  const counts = `--caught <caught>/<shown>${isDrawn ? ' --second <caught>/<shown>' : ''}`;
  return [
    `tess proof: ${piece} of job ${job} at ${short(sha)} (landed) in ${shellWord(clean(folder))}; base ${short(base)} (main before the land)`,
    `sha: ${sha}`,
    `base: ${base}`,
    `files: ${(planPiece.files ?? []).map((file) => shellWord(clean(file))).join(', ')}`,
    `spec: ${textOrNone(spec)}`,
    `acceptance: ${textOrNone(planPiece.acceptance)}`,
    `second grader: ${isDrawn ? 'yes' : 'no'}`,
    ...(planPiece.proof ?? []).map((command) => `proof: ${clean(command)}`),
    ...(planPiece.guard ?? []).map((command) => `guard: ${clean(command)}`),
    `detail: ${detailWord}`,
    `done: node ~/.claude/tools/board/board.mjs done --repo ${shellWord(clean(repo.dir))} --job ${job} --proof ${piece} --sha ${sha} --verdict <pass|fail|vacuous> --strength <strong|weak> ${counts} --detail ${detailWord}`,
    `release: ${releaseCommand(repo, folder)}`,
  ];
}
