// Purpose: print the brief for the evidence review (board trust --review) and record its review event.
// Exports: printReview(repo, view, env, trustLines), isFix(event), isFoundMove(event), isBounce(event), cleanName(name).
// Invariants: the only write is the review event, appended after the brief prints. Imports nothing from trust-view.mjs (no cycle).
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dayText, systemTimeZone } from './local-clock.mjs';
import { FIX_PREFIX } from './start-fix.mjs';
import { repoStateDir } from './tick-jobs.mjs';
import { clean } from './tick-lines.mjs';
import { TRUST_FILE, appendTrust } from './trust-log.mjs';

/** Tells whether a trust event is a fix piece's record. */
export const isFix = (event) => event.kind === 'fix';
/** A ladder move up that has a finder. A start is left out: only a move can be found. */
export const isFoundMove = (event) => event.kind === 'layer' && event.stage !== 'start' && event.found !== undefined;
/** A move at entry with no finder: a start picked too low. A found entry move is listed once, as a move. */
export const isBounce = (event) => event.kind === 'layer' && event.stage === 'entry' && !isFoundMove(event);
/** Makes a name safe to print; a value that is not a string prints as `unknown`. */
export const cleanName = (name) => clean(typeof name === 'string' ? name : 'unknown');

// The fix's spec text, or the real reason it is unknown.
function fixSpec(plan, pieceId) {
  if (plan === null) return 'spec unknown (its plan cannot be read)';
  const piece = plan.pieces.find((candidate) => candidate.id === pieceId);
  if (piece === undefined) return `spec unknown (its plan has no piece ${cleanName(pieceId)})`;
  if (piece.acceptance === undefined || piece.acceptance === '') return 'spec unknown (its piece has no acceptance)';
  return piece.acceptance.startsWith(FIX_PREFIX) ? piece.acceptance.slice(FIX_PREFIX.length) : piece.acceptance;
}

function formatReviewFix(fix, { plans, forgotten, planAt }, timeZone) {
  const plan = plans.find((plan) => plan.job === fix.job) ?? planAt(forgotten.get(fix.job)?.path);
  const day = dayText(Date.parse(fix.at), timeZone);
  return `fix ${cleanName(fix.piece)} (job ${cleanName(fix.job)}, found ${cleanName(fix.found)}, ${day}): ${clean(fixSpec(plan, fix.piece))}`;
}

function formatReviewMove(move, timeZone) {
  return `move ${cleanName(move.run)} to layer ${clean(String(move.layer))} (found ${cleanName(move.found)}, ${dayText(Date.parse(move.at), timeZone)}): ${cleanName(move.why)}`;
}

function formatReviewBounce(bounce, timeZone) {
  return `bounce ${cleanName(bounce.run)} to layer ${clean(String(bounce.layer))} (${dayText(Date.parse(bounce.at), timeZone)}): ${cleanName(bounce.why)}`;
}

/**
 * Prints the evidence review brief to stdout and appends the review event to the trust log.
 * @param {ReturnType<typeof import('../../git-tidy/lib/repo.mjs').openRepo>} repo the open repository
 * @param {object} view trust-view.mjs readTrustView's result
 * @param {object} env the environment (HOME for the trust log path)
 * @param {string[]} trustLines the lines trust-view.mjs formatTrustLines made for every job, printed after `analysis: evidence review`
 * @returns {void} nothing; it writes the review event, and says on stderr when it was not written
 */
export function printReview(repo, view, env, trustLines) {
  const { events, lastReview } = view;
  const lines = ['analysis: evidence review', ...trustLines];
  const since = events.slice(lastReview + 1);
  const fixes = since.filter(isFix);
  const earlier = events.slice(0, Math.max(0, lastReview)).filter(isFix).length;
  lines.push(`${lastReview === -1 ? 'fixes' : 'fixes since the last review'}: ${fixes.length}`);
  const timeZone = systemTimeZone();
  for (const fix of fixes) lines.push(formatReviewFix(fix, view, timeZone));
  if (earlier > 0) lines.push(`earlier fixes: ${earlier} (all in ${clean(join(repoStateDir(repo.dir, env), TRUST_FILE))})`);
  for (const move of since.filter(isFoundMove)) lines.push(formatReviewMove(move, timeZone));
  for (const bounce of since.filter(isBounce)) lines.push(formatReviewBounce(bounce, timeZone));
  lines.push(
    'steps:',
    '1. Give each fix above its cause class: platform fact, case not stated, caller left out, edge or regression, misread brief, skill knowledge, stale test.',
    '2. Give each its fix on the ladder: a check in a tool, a platform-facts.md entry, a principle, agent or skill text.',
    '3. A finding seen twice is a candidate for the ladder; seen three times, it is overdue.',
    `4. Run node ~/.claude/tools/board/board.mjs ladder --repo ${clean(repo.dir)}: for each layer, its fails and bounces with their why lines. For layer 1, propose one widening step (the ladder skill's Scores and learning) only when its last 10 settled runs hold at least 9 pass, no fail and at least 2 passes spot-checked clean, as an owner question with that evidence. When layer 1 is paused, find the causes and, once they are fixed, give the boss board ladder --reopen --why <text>.`,
    '5. Read the fast-candidate pieces (headings ending `fast-candidate`) of the plans these jobs name beside the bounces: one that landed clean at layer 2 or 3 is a pick that went too high.',
    '6. Write the fixes as a plan with pieces.',
  );
  const script = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), '..', '..', '..', '..', 'scripts', 'agent-usage.mjs');
  if (existsSync(script)) lines.push(`7. Read the send-backs with: node ${clean(script)}`);
  console.log(lines.join('\n'));
  if (appendTrust(repo.dir, { kind: 'review' }, env)) return;
  console.error('board trust: the review record was not written (the trust log cannot be made or written); the review stays due');
}
