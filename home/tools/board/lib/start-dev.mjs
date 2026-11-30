// Purpose: dev's brief for `board start --piece` and `--fix` (start.mjs startPiece, briefAgain), moved out of start.mjs so it stays
//   under 300 lines. The brief gets a `layer:` line when the trust log has a ladder record for the job or the piece (ladder.mjs layerLines).
// Exports: devBrief(repo, { plan, piece, folder, base }) -> string[].
// Invariants: reads only. Every name and path goes through clean, and every path also through shellWord. A fix piece's
//   `Fix: <spec>` line comes first, so dev.md's Fix mode applies; a fix piece with no proof gets `proof: none yet` right after it.
//   The dependency points from start.mjs to this module.
import { shellWord } from '../../git-tidy/lib/shell-word.mjs';
import { layerLines } from './ladder.mjs';
import { FIX_PREFIX } from './start-fix.mjs';
import { NO_SPEC } from './start-tess.mjs';
import { pieceBranch } from './tick-features.mjs';
import { devDescription } from './tick-lanes.mjs';
import { clean } from './tick-lines.mjs';

const PROOF_NONE_YET = 'proof: none yet: write this fix\'s own proof and record it with board set-proof before your first helper brief';

// the owner's no-test rule and dev.md's report, so a dev started from this brief needs no other words
const DEV_RULES = Object.freeze([
  'tests: none (owner rule): write and run no tests; where your change alters text a test pins, update only that expectation, by reading, and name it as a stale pin',
  'report: starts with `verdict:` (dev.md, Report)',
]);

/** A piece's spec: its feature's `spec`, with `#<piece id>` added when the spec names no section (a rolling plan's is a fix's own line). */
function pieceSpec(plan, feature, piece) {
  if (feature.spec === undefined) return NO_SPEC;
  return clean(plan.rolling || feature.spec.includes('#') ? feature.spec : `${feature.spec}#${piece.id}`);
}

/**
 * dev's brief: dev.md's own fields (`worktree:`, `BRANCH:`, `BASE:`, `spec:`), the piece's facts and the rules it works under; a
 * fix piece's `Fix: <spec>` first (start-fix.mjs), so dev.md's Fix mode applies however the piece is started.
 */
export function devBrief(repo, { plan, piece, folder, base }) {
  const feature = plan.features.find((entry) => entry.id === piece.feature);
  const fix = piece.acceptance?.startsWith(FIX_PREFIX) ? [clean(piece.acceptance)] : [];
  if (fix.length > 0 && (piece.proof?.length ?? 0) === 0) fix.push(PROOF_NONE_YET);
  return [
    `start dev with description "${devDescription(plan.job, piece.id)}" and this brief, whole:`, // the tick finds the lane's dev by it
    ...fix,
    `worktree: ${shellWord(clean(folder))}`,
    `BRANCH: ${clean(pieceBranch(piece))}`,
    `BASE: ${base}`,
    `repo: ${shellWord(clean(repo.dir))}`,
    `piece: ${piece.id} (feature ${feature.id}, job ${plan.job})`,
    ...layerLines(repo.dir, { job: plan.job, piece: piece.id }),
    `spec: ${pieceSpec(plan, feature, piece)}`,
    `files: ${piece.files.map((file) => shellWord(clean(file))).join(', ')}`,
    ...DEV_RULES,
  ];
}
