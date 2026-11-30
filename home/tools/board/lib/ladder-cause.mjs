// Purpose: tell which ladder attempts wrote the lines a landed fix changed (`git blame` at the fix's base), so the board charges
//   a fix only to them.
// Exports: changedRanges(diffText), isTestPath(path), MAX_BLAME_FIXES,
//   isPendingFix(fix, { planPieces, entries, runs }), blameFixes(repoDir, fixes, { planPieces, entries, attempts }).
// Invariants: reads git only, writes nothing and never prints. Git runs through git-tidy/lib/git.mjs runGit with an argument
//   list (no shell) and gets only full 40-hex shas (FULL_SHA), with file names after `--`. Any git failure, or git naming no
//   line, leaves that fix unchanged, so the caller's 72 h file rule decides it. A counted fix not under a run whose piece has
//   not landed comes back as a copy with `pending: true`.
import { runGit } from '../../git-tidy/lib/git.mjs';
import { newestFirst, pieceKey } from './ladder-fixes.mjs';
import { pieceBranch } from './tick-features.mjs';
import { FULL_SHA } from './tick-plan.mjs';
import { FOUND } from './trust-log.mjs';

/** The most landed fixes one call blames, a time bound: older landed fixes keep the file rule. */
export const MAX_BLAME_FIXES = 20;

// `@@ -<a>[,<b>] +<c>[,<d>] @@`: only line starts match, and a content line starts with `+`, `-`, a space or `\`.
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/gm;
// A blame porcelain group header `<sha> <orig line> <final line>[ <lines>]`; content lines start with a TAB.
const BLAME_HEADER = /^([0-9a-f]{40}) \d+ \d+(?: \d+)?$/gm;
const TEST_FOLDER = /(^|\/)(test|tests|__tests__|spec)\//;
const TEST_FILE = /\.(test|spec)\.(js|mjs|cjs|ts|tsx|jsx)$/;
const GO_PY_TEST_FILE = /_test\.(go|py)$/;
const MODIFIED = 'M';
const NUL = '\0';

/**
 * The old-file line ranges of a `git diff -U0`, so blame can name who wrote the lines a change replaced. An insertion
 * replaces no line, so it stands for the line before it (line 1 at the top).
 * @param {string} diffText the output of `git diff -U0` for one file
 * @returns {{ start: number, end: number }[]} one range per hunk, in the order of the text
 */
export function changedRanges(diffText) {
  return [...diffText.matchAll(HUNK_HEADER)].map(([, oldStart, oldCount]) => {
    const start = Number(oldStart);
    const count = oldCount === undefined ? 1 : Number(oldCount);
    if (count > 0) return { start, end: start + count - 1 };
    const before = Math.max(1, start);
    return { start: before, end: before };
  });
}

/**
 * Whether a path is a test file, so a fix's test edits beside a real change charge no one for the tests.
 * @param {string} path a repository path as git prints it (always with `/`)
 * @returns {boolean} true in a test, tests, __tests__ or spec folder, or for a name ending .test.<ext> or .spec.<ext> (js, mjs,
 *   cjs, ts, tsx, jsx), _test.go or _test.py
 */
export function isTestPath(path) {
  return TEST_FOLDER.test(path) || TEST_FILE.test(path) || GO_PY_TEST_FILE.test(path);
}

function gitOutput(repoDir, args) {
  try {
    const { status, stdout } = runGit(repoDir, args);
    return status === 0 ? stdout : null;
  } catch {
    // git could not start (no git, or the folder is gone): no answer, so the fix keeps the file rule.
    return null;
  }
}

// The fix's own land: the first land of its piece's branch at or after the fix started, since a later land of that branch holds
// only later lines. An unparsable time compares false, so that fix has no land.
function fixLand(entries, branch, fixTime) {
  return entries.filter((entry) => entry.branch === branch && Date.parse(entry.at) >= fixTime)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
}

/**
 * Whether a counted fix is waiting for its piece to land, so attributeFixes charges no one for it until then. A fix whose plan
 * was forgotten is not pending (it is unattributed), and a land older than the fix is not its land.
 * @param {object} fix a trust log `fix` event
 * @param {{ planPieces: Map<string, object>, entries: object[], runs: Set<string> }} facts the remembered plan pieces by
 *   pieceKey, the land ledger entries, and the `run` of each finished attempt
 * @returns {boolean} true for a counted fix (finder in FOUND, no proofOf) not under a run whose remembered piece has no land
 *   at or after the fix
 */
export function isPendingFix(fix, { planPieces, entries, runs }) {
  if (!FOUND.includes(fix.found) || typeof fix.proofOf === 'string' || runs.has(fix.job)) return false;
  const planned = planPieces.get(pieceKey(fix.job, fix.piece));
  return planned !== undefined && fixLand(entries, pieceBranch(planned), Date.parse(fix.at)) === undefined;
}

function blameCandidates(fixes, { planPieces, entries, attempts }) {
  const runs = new Set(attempts.map(({ run }) => run));
  const candidates = [];
  for (const fix of fixes) {
    // A fix under a run goes to the run's last attempt (the run rule), so blame has nothing to decide for it.
    if (!FOUND.includes(fix.found) || typeof fix.proofOf === 'string' || runs.has(fix.job)) continue;
    const planned = planPieces.get(pieceKey(fix.job, fix.piece));
    if (planned === undefined) continue;
    const land = fixLand(entries, pieceBranch(planned), Date.parse(fix.at));
    if (land !== undefined && FULL_SHA.test(land.from) && FULL_SHA.test(land.to)) candidates.push({ fix, land });
  }
  return candidates.sort((a, b) => newestFirst(a.fix, b.fix)).slice(0, MAX_BLAME_FIXES);
}

// The M paths of a `git diff --name-status -z` list, without the test files when the fix changed any other file.
function modifiedPaths(nameStatus) {
  // Items come in pairs (status, path) and each ends with a NUL, so the last split item is empty.
  const items = nameStatus.split(NUL).slice(0, -1);
  const changes = [];
  for (let index = 0; index < items.length; index += 2) changes.push({ status: items[index], path: items[index + 1] });
  const hasOtherFile = changes.some(({ path }) => !isTestPath(path));
  return changes.filter(({ status, path }) => status === MODIFIED && !(hasOtherFile && isTestPath(path)))
    .map(({ path }) => path);
}

// The commits blame names for the lines a land changed, or null when git cannot tell (a git failure, no M file, or no hunk).
function blamedShas(repoDir, { from, to }) {
  const nameStatus = gitOutput(repoDir,
    ['diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', from, to]);
  if (nameStatus === null) return null;
  const shas = new Set();
  for (const path of modifiedPaths(nameStatus)) {
    // Literal pathspecs: a name with `*` or a leading `:` is one file, not a pattern. Hunks never fused (diff.interHunkContext),
    // else blame would name the unchanged lines between them.
    const diff = gitOutput(repoDir, ['--literal-pathspecs', 'diff', '-U0', '--inter-hunk-context=0', '--no-color',
      '--no-ext-diff', '--no-textconv', from, to, '--', path]);
    if (diff === null) return null;
    const ranges = changedRanges(diff);
    if (ranges.length === 0) continue;
    const lineArgs = ranges.flatMap(({ start, end }) => ['-L', `${start},${end}`]);
    // At `from`, the fix's base: who wrote each line before the fix changed it. A range past the end fails the call.
    const blame = gitOutput(repoDir, ['--literal-pathspecs', 'blame', '--porcelain', ...lineArgs, from, '--', path]);
    if (blame === null) return null;
    for (const [, sha] of blame.matchAll(BLAME_HEADER)) shas.add(sha);
  }
  return shas.size === 0 ? null : shas;
}

// The first-parent history lists the newest commit first, so land E holds the commits from index(E.to) up to, but not
// including, index(E.from). A commit off that line (a side branch) holds no land.
function causesOf(attempts, shas, indexBySha) {
  const indexes = [...shas].map((sha) => indexBySha.get(sha)).filter((index) => index !== undefined);
  const holdsBlamedCommit = ({ from, to }) => {
    const toIndex = indexBySha.get(to);
    const fromIndex = indexBySha.get(from);
    if (toIndex === undefined || fromIndex === undefined) return false;
    return indexes.some((index) => toIndex <= index && index < fromIndex);
  };
  return attempts.filter(({ lands }) => lands.some(holdsBlamedCommit));
}

/**
 * Names the attempts whose lands wrote the lines a landed fix changed, so attributeFixes charges only them. Only a counted fix
 * (finder in FOUND, no proofOf) whose job is no run and whose plan piece has landed is blamed, the newest MAX_BLAME_FIXES of
 * them. Blame runs at the land's `from` over each hunk's old lines (for an insertion, the line before it); test files count
 * only when the fix changed nothing else.
 * @param {string} repoDir the repository directory
 * @param {object[]} fixes the trust log's `fix` events
 * @param {{ planPieces: Map<string, object>, entries: object[], attempts: object[] }} facts the remembered plan pieces by
 *   pieceKey, the land ledger entries, and the finished attempts with their `run` and `lands`
 * @returns {object[]} the fixes in their order: a blamed fix is a copy with `causes`, the attempts that wrote its lines (empty
 *   when every line is older than every recorded land); a pending fix is a copy with `pending: true`; every other fix is the
 *   same object. Never throws for a git failure: that fix stays unchanged, and every fix does when the first-parent history
 *   cannot be read.
 */
export function blameFixes(repoDir, fixes, { planPieces, entries, attempts }) {
  const runs = new Set(attempts.map(({ run }) => run));
  const marked = fixes.map((fix) => (isPendingFix(fix, { planPieces, entries, runs }) ? { ...fix, pending: true } : fix));
  const candidates = blameCandidates(marked, { planPieces, entries, attempts });
  if (candidates.length === 0) return [...marked];
  const tip = candidates.map(({ land }) => land).sort(newestFirst)[0].to;
  const history = gitOutput(repoDir, ['rev-list', '--first-parent', tip]);
  if (history === null) return [...marked];
  const indexBySha = new Map(history.trimEnd().split('\n').map((sha, index) => [sha, index]));
  const blamed = new Map();
  for (const { fix, land } of candidates) {
    if (!indexBySha.has(land.from) || !indexBySha.has(land.to)) continue;
    const shas = blamedShas(repoDir, land);
    if (shas !== null) blamed.set(fix, { ...fix, causes: causesOf(attempts, shas, indexBySha) });
  }
  return marked.map((fix) => blamed.get(fix) ?? fix);
}
