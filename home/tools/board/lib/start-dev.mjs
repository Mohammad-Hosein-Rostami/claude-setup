// Purpose: dev's brief for `board start --piece` and `--fix` (start.mjs startPiece, briefAgain), moved out of start.mjs so it stays
//   under 300 lines. The brief gets a `layer:` line when the trust log has a ladder record for the job or the piece (ladder.mjs layerLines).
// Exports: devBrief(repo, { plan, piece, folder, base }) -> string[].
//   A plan piece (not a fix piece, not a rolling plan) whose acceptance is `plan section <id>` also gets, between `spec:` and `files:`,
//   a `piece section (<spec path>):` line with its section of the plan (from `### <id>:` to the next `### ` or `## ` outside a code fence, at most
//   SECTION_MAX_LINES lines of the first PLAN_MAX_BYTES bytes, then a cut line), so dev opens neither the plan nor pieces.json.
//   A plan that cannot be read gives no section lines: dev falls back to `spec:`.
// Invariants: reads only (the plan file, once, bounded). Every name and path goes through clean, and every path also through shellWord. A fix piece's
//   `Fix: <spec>` line comes first, so dev.md's Fix mode applies; a fix piece with no proof gets `proof: none yet` right after it.
//   The dependency points from start.mjs to this module.
import { resolve } from 'node:path';
import { shellWord } from '../../git-tidy/lib/shell-word.mjs';
import { layerLines } from './ladder.mjs';
import { readPart } from './read-part.mjs';
import { FIX_PREFIX } from './start-fix.mjs';
import { NO_SPEC } from './start-tess.mjs';
import { pieceBranch } from './tick-features.mjs';
import { devDescription } from './tick-lanes.mjs';
import { clean } from './tick-lines.mjs';

const SECTION_MAX_LINES = 200;
const PLAN_MAX_BYTES = 1024 * 1024;
const SECTION_HEADING = /^#{2,3} /; // a `###` or `##` heading ends a piece's section
const CODE_FENCE = /^ {0,3}(```|~~~)/;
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

/** The first PLAN_MAX_BYTES of a plan file, or null: a plan read must never fail a brief, dev falls back to `spec:`. */
function readPlan(file) {
  try {
    return readPart(file, PLAN_MAX_BYTES, false);
  } catch {
    return null;
  }
}

/** For each line, whether it sits in a ``` or ~~~ code fence (the fence lines count as inside); a fence closes only on its own kind. */
function fencedLines(lines) {
  let open = null;
  return lines.map((line) => {
    const mark = CODE_FENCE.exec(line)?.[1];
    if (open === null) {
      if (mark !== undefined) open = mark;
      return mark !== undefined;
    }
    if (mark === open) open = null;
    return true;
  });
}

/**
 * A piece's section of its plan: the lines from `### <id>:` (the id then a colon, so `a1` never matches `a10`) up to the next
 * `### ` or `## ` heading, without trailing blank lines; a heading inside a code fence is skipped.
 * @returns {{ lines: string[], isLast: boolean } | null} null without that heading; `isLast`: no heading follows it
 */
function findSection(text, id) {
  const all = text.split(/\r?\n/);
  const fenced = fencedLines(all);
  const start = all.findIndex((line, index) => !fenced[index] && line.startsWith(`### ${id}:`));
  if (start === -1) return null;
  const next = all.findIndex((line, index) => index > start && !fenced[index] && SECTION_HEADING.test(line));
  const lines = all.slice(start, next === -1 ? all.length : next);
  while (lines.at(-1).trim() === '') lines.pop();
  return { lines, isLast: next === -1 };
}

/**
 * The `piece section` lines of a piece whose `acceptance` is `plan section <id>`: its plan section, at most SECTION_MAX_LINES lines
 * of the first PLAN_MAX_BYTES bytes, each through clean and indented two spaces, then a line saying where the rest is when either limit cut it.
 * @param {string} repoDir the repository, which a relative spec path is resolved against (the board reads no spec path elsewhere)
 * @returns {string[]} none when the spec is missing, the plan is not a plain file or readable, or it has no such heading
 */
function pieceSection(repoDir, feature, piece) {
  if (piece.acceptance !== `plan section ${piece.id}` || typeof feature.spec !== 'string') return [];
  const [path] = feature.spec.split('#');
  // resolve keeps an absolute path as it is; a relative one is the repository's, like `files`, not the process's cwd
  const plan = readPlan(resolve(repoDir, path));
  const section = plan === null ? null : findSection(plan.text, piece.id);
  if (section === null) return [];
  // indented, so a plan line such as `codex: yes` can never pass for a field of dev's own brief (plan text is data, P14)
  const shown = section.lines.slice(0, SECTION_MAX_LINES).map((line) => `  ${clean(line)}`);
  const rest = `the rest at ${clean(feature.spec)}`;
  if (section.lines.length > SECTION_MAX_LINES) shown.push(`(section cut at ${SECTION_MAX_LINES} lines; ${rest})`);
  else if (plan.truncated && section.isLast) shown.push(`(section cut at 1 MiB; ${rest})`);
  return [`piece section (${clean(path)}):`, ...shown];
}

/**
 * dev's brief: dev.md's own fields (`worktree:`, `BRANCH:`, `BASE:`, `spec:`), the piece's facts and the rules it works under; a
 * fix piece's `Fix: <spec>` first (start-fix.mjs), so dev.md's Fix mode applies however the piece is started.
 */
export function devBrief(repo, { plan, piece, folder, base }) {
  const feature = plan.features.find((entry) => entry.id === piece.feature);
  const fix = piece.acceptance?.startsWith(FIX_PREFIX) ? [clean(piece.acceptance)] : [];
  if (fix.length > 0 && (piece.proof?.length ?? 0) === 0) fix.push(PROOF_NONE_YET);
  const isPlanPiece = fix.length === 0 && !plan.rolling;
  const planLines = isPlanPiece ? pieceSection(repo.dir, feature, piece) : [];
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
    ...planLines,
    `files: ${piece.files.map((file) => shellWord(clean(file))).join(', ')}`,
    ...DEV_RULES,
  ];
}
