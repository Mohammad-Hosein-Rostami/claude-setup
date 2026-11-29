// Purpose: the cost line C7 of scripts/agent-usage.mjs: per builder (the model family that wrote a land's commits) the lands
//   since --since and tess's must-fix verdicts on them, split into risk `none` and risky.
// Exports: BUILDERS_LABEL; builderFacts({ lands, tops, repo, tally }) -> { label, families, text }, `families` holding
//   { lands, none: { checked, mustFix }, risky: { checked, mustFix } } for each family of FAMILIES.
// Invariants: reads only (one git log per land); prints family words and counts only, never transcript or commit text. A land
//   whose commits cannot be read is `unknown` (never read as clean), named on stderr and in tally.unreadable; never throws.
import { runGit } from '../../home/tools/git-tidy/lib/git.mjs';
import { REPORT_MUST_FIX, REPORT_OK, share, sum } from './shared.mjs';

export const BUILDERS_LABEL = 'builders (lands; tess must-fix by risk)';
const FAMILIES = ['opus', 'sonnet', 'haiku', 'codex', 'other', 'mixed', 'unmarked', 'unknown']; // the print order
const CLAUDE_FAMILY = /\bClaude (Opus|Sonnet|Haiku)\b/i; // Claude Code's `Co-Authored-By: Claude <Family> <version>` line
const CODEX_BUILDER = 'codex'; // the `Built-by: codex` trailer of a commit Codex built
const GIT_LOG_TIMEOUT_MS = 10_000;
// per commit `\0<sha>\0<co-authors>\0<built-by>\0`, then its numstat lines; a trailer's values are joined by commas
const LOG_FORMAT = '--format=%x00%H%x00%(trailers:key=Co-Authored-By,valueonly,separator=%x2C)%x00%(trailers:key=Built-by,valueonly,separator=%x2C)%x00';
const LOG_FIELDS = 4;
const NUMSTAT_LINE = /^(\d+|-)\t(\d+|-)\t/; // `<added>\t<deleted>\t<path>`, `-` for a binary file
const SHORT_SHA = 8;
// tess's brief from `board start` (home/tools/board/lib/start-tess.mjs tessBrief): `commits: <from>..<to> ...` and `risk: <a>[ -> <b>]`
const COMMITS_LINE = /^commits: (.*)$/m;
const RISK_LINE = /^risk: (.*)$/m;
const LAND_RANGE = /\b([0-9a-f]{4,64})\.\.([0-9a-f]{4,64})\b/g;
const NO_RISK = 'none';

/** A commit's builder: `codex` by its Built-by trailer, else the Claude family of its co-authors, else `other` or `unmarked`. */
function commitFamily(coAuthors, builtBy) {
  if (builtBy.split(',').some((value) => value.trim() === CODEX_BUILDER)) return CODEX_BUILDER;
  const claude = CLAUDE_FAMILY.exec(coAuthors);
  if (claude !== null) return claude[1].toLowerCase();
  return coAuthors.trim() === '' ? 'unmarked' : 'other';
}

const changedLines = (count) => (count === '-' ? 1 : Number(count));

/** A commit's weight: its added plus deleted lines (a `-` counts 1); 1 for a commit with no numstat line. */
function commitWeight(numstat) {
  const counts = numstat.split('\n').map((line) => NUMSTAT_LINE.exec(line)).filter(Boolean);
  return counts.length === 0 ? 1 : sum(counts.map(([, added, deleted]) => changedLines(added) + changedLines(deleted)));
}

/** The family with the most weight; `mixed` on a tie at the top, `unknown` for a range with no commit. */
function topFamily(weights) {
  const ranked = [...weights].sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) return 'unknown';
  return ranked.length > 1 && ranked[1][1] === ranked[0][1] ? 'mixed' : ranked[0][0];
}

/** A land's builder from its commits; `unknown` when git cannot read them (named on stderr and in tally.unreadable). */
function landFamily(repo, entry, tally) {
  let result;
  try {
    result = runGit(repo, ['log', LOG_FORMAT, '--numstat', `${entry.from}..${entry.to}`], undefined, { timeoutMs: GIT_LOG_TIMEOUT_MS });
  } catch (error) {
    result = { status: null, stdout: '', stderr: error.message };
  }
  if (result.status !== 0) {
    tally.unreadable.push(`${repo} ${entry.from.slice(0, SHORT_SHA)}..${entry.to.slice(0, SHORT_SHA)}`);
    process.stderr.write(`agent-usage: cannot read the commits of land ${entry.branch}: ${result.stderr.split('\n')[0]}\n`);
    return 'unknown';
  }
  const weights = new Map();
  const fields = result.stdout.split('\0').slice(1); // the output starts with a separator
  for (let start = 0; start < fields.length; start += LOG_FIELDS) {
    const [, coAuthors, builtBy, numstat = ''] = fields.slice(start, start + LOG_FIELDS);
    const family = commitFamily(coAuthors, builtBy);
    weights.set(family, (weights.get(family) ?? 0) + commitWeight(numstat));
  }
  return topFamily(weights);
}

/** Per top-level tess run with a verdict and a `commits:` line: the land ranges it names, its risk group and its verdict. */
function tessChecks(tops) {
  return tops.filter((top) => top.type === 'tess').flatMap(({ run }) => {
    const isMustFix = REPORT_MUST_FIX.test(run.lastText);
    if (!isMustFix && !REPORT_OK.test(run.lastText)) return [];
    const brief = run.brief ?? '';
    const commits = COMMITS_LINE.exec(brief);
    if (commits === null) return [];
    const ranges = [...commits[1].matchAll(LAND_RANGE)].map(([, from, to]) => ({ from, to }));
    const risk = RISK_LINE.exec(brief)?.[1];
    const isRisky = risk === undefined || !risk.split(' -> ').every((side) => side.trim() === NO_RISK);
    return [{ ranges, isRisky, isMustFix }];
  });
}

const emptyCounts = () => ({ lands: 0, none: { checked: 0, mustFix: 0 }, risky: { checked: 0, mustFix: 0 } });

/**
 * C7: per builder family the lands, and in the group `none` or `risky` how many tess checked and how many it gave must-fix.
 * A land is checked when a tess brief's range names it, risky when any such check is, must-fix when any says so.
 * @param {{ lands: Array<{ branch: string, from: string, to: string }>, tops: Array<object>, repo: string, tally: object }} args
 * @returns {{ label: string, families: object, text: string }}
 */
export function builderFacts({ lands, tops, repo, tally }) {
  const families = Object.fromEntries(FAMILIES.map((family) => [family, emptyCounts()]));
  const checks = tessChecks(tops);
  for (const entry of lands) {
    const counts = families[landFamily(repo, entry, tally)];
    counts.lands += 1;
    const named = checks.filter((check) => check.ranges.some(({ from, to }) => entry.from.startsWith(from) && entry.to.startsWith(to)));
    if (named.length === 0) continue;
    const group = counts[named.some((check) => check.isRisky) ? 'risky' : 'none'];
    group.checked += 1;
    if (named.some((check) => check.isMustFix)) group.mustFix += 1;
  }
  const familyText = ([family, { lands: count, none, risky }]) => `${family} ${count} lands, must-fix: `
    + `none ${share(none.mustFix, none.checked).text}, risky ${share(risky.mustFix, risky.checked).text}`;
  const landed = Object.entries(families).filter(([, counts]) => counts.lands > 0);
  return { label: BUILDERS_LABEL, families, text: landed.length === 0 ? 'no lands' : landed.map(familyText).join(' | ') };
}
