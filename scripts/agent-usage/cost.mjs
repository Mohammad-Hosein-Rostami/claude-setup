// Purpose: the cost lines C1-C7 of scripts/agent-usage.mjs: C1 the boss's tokens from its lines since --since, C2-C5 whole
//   agent runs with helpers rolled up to their top-level agent (tokens per run, helpers by parent, `board start` share, tess
//   verdicts), C6 the repository's lands, C7 the builders of the lands (agent-usage/builders.mjs).
// Exports: costFacts({ agents, boss, sinceMs, repo, env, tally }) -> { C1 .. C7: { label, text, ...numbers } }.
// Invariants: reads only, and the land ledger, the board's tess marks and the landed commits only with a repo (repo null: C5
//   without marks, C6 and C7 `no --repo`). A ledger or marks file that cannot be read is named on stderr and in
//   tally.unreadable; the ledger's skipped lines add to tally.skippedLines.
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readMarks } from '../../home/tools/board/lib/tick-marks.mjs';
import { repoStateDir } from '../../home/tools/board/lib/tick-jobs.mjs';
import { UsageError } from '../../home/tools/git-tidy/lib/git.mjs';
import { landLedgerPath, readLandEntries } from '../../home/tools/land/ledger.mjs';
import { BUILDERS_LABEL, builderFacts } from './builders.mjs';
import { BOSS_REPORTERS, MINUTE_MS, REPORT_MUST_FIX, REPORT_OK, median, sum, tokens } from './shared.mjs';

// C4: the descriptions `board start` gives the agents it starts (home/tools/board/lib/). A dev's is `dev <job> <piece id>`
//   (tick-lanes.mjs devDescription), `dev <piece id>` in transcripts from before cn-3; group 1 is the piece id (C6). A tess's
//   is `tess <slot> <feature>` (start-tess.mjs tessBrief).
const BOARD_DEV_START = /^dev (?:[\w-]+ )?([\w-]+)$/;
const BOARD_TESS_START = /^tess lane-\d+ [\w-]+$/;
const MARKS_FILE = /^marks-(.+)\.json$/; // C5: one job's tess marks in the repository's board state folder
const UNKNOWN_PARENT = '<unknown>'; // C3: a helper whose caller's transcript was not read (older than --since)
const LANE_PREFIX = 'lane/';
const TEST_PREFIX = 'test/';

/** C1: the boss's tokens and model calls, from its lines stamped since --since (a session may have started long before). */
function bossCost(boss) {
  const total = sum(boss.map((run) => run.recentTokens));
  const calls = sum(boss.map((run) => run.recentTurns));
  const sessions = boss.filter((run) => run.recentTurns > 0).length;
  const text = calls === 0 ? 'no runs'
    : `${tokens(total)} tokens in ${calls} calls over ${sessions} sessions (${tokens(Math.round(total / calls))} per call)`;
  return { label: 'boss', tokens: total, calls, sessions, text };
}

/** C2: per top-level lex, lex-brainstorm, dev, tess and max run, its own tokens plus those of every helper that rolls up to it. */
function perRunCost(agents, tops) {
  const helperTokens = new Map();
  for (const helper of agents.filter((agent) => agent.root !== null)) {
    helperTokens.set(helper.root, (helperTokens.get(helper.root) ?? 0) + helper.run.tokens);
  }
  const byType = Object.fromEntries([...BOSS_REPORTERS].map((type) => {
    const totals = tops.filter((top) => top.type === type).map((top) => top.run.tokens + (helperTokens.get(top) ?? 0));
    return [type, { runs: totals.length, median: median(totals), sum: sum(totals) }];
  }));
  const typeText = ([type, each]) => (each.runs === 0 ? `${type} no runs` : `${type} ${tokens(each.median)}, ${tokens(each.sum)}`);
  return { label: 'per run with helpers (median, sum)', byType, text: Object.entries(byType).map(typeText).join('; ') };
}

/** C3: helper runs and tokens per `<parent>><helper>` type pair, the parent being the top-level agent; largest first. */
function helperCost(agents) {
  const helpers = agents.filter((agent) => agent.isHelper);
  const pairs = [...Map.groupBy(helpers, (agent) => `${agent.root?.type ?? UNKNOWN_PARENT}>${agent.type}`)]
    .map(([pair, list]) => ({ pair, runs: list.length, tokens: sum(list.map((agent) => agent.run.tokens)) }))
    .sort((a, b) => b.tokens - a.tokens || a.pair.localeCompare(b.pair));
  const text = pairs.length === 0 ? 'no runs' : pairs.map((each) => `${each.pair} ${each.runs} ${tokens(each.tokens)}`).join('; ');
  return { label: 'helpers by parent', pairs, text };
}

/** C4: how many top-level dev and tess runs `board start` began, known by the description it gives them. */
function boardStartShare(tops) {
  const started = (type, description) => {
    const runs = tops.filter((top) => top.type === type);
    return { count: runs.filter((top) => description.test(top.description)).length, of: runs.length };
  };
  const dev = started('dev', BOARD_DEV_START);
  const tess = started('tess', BOARD_TESS_START);
  return { label: 'started by board start', dev, tess, text: `dev ${dev.count} of ${dev.of}, tess ${tess.count} of ${tess.of}` };
}

/** C5: tess's verdicts from its reports' `main:` line, and with --repo from the board's marks (`marks` null without it). */
function tessVerdicts(tops, marks) {
  const texts = tops.filter((top) => top.type === 'tess').map((top) => top.run.lastText);
  const mustFix = texts.filter((text) => REPORT_MUST_FIX.test(text)).length;
  const ok = texts.filter((text) => !REPORT_MUST_FIX.test(text) && REPORT_OK.test(text)).length;
  const reports = { ok, mustFix, none: texts.length - ok - mustFix };
  const marksText = marks === null ? '' : `; marks ok ${marks.ok}, must-fix ${marks.mustFix}, open ${marks.open}`;
  return { label: 'tess verdicts', reports, marks, text: `reports ok ${ok}, must-fix ${mustFix}, none ${reports.none}${marksText}` };
}

/** The tess marks set since `sinceMs` over every job of the repository (one per feature, the latest): ok, must-fix or open. */
function markCounts(repo, sinceMs, env, tally) {
  const dir = repoStateDir(repo, env);
  const names = statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(dir) : []; // no tick ran here yet: none
  const counts = { ok: 0, mustFix: 0, open: 0 };
  for (const job of names.map((name) => MARKS_FILE.exec(name)?.[1]).filter(Boolean)) {
    let marks;
    try {
      marks = readMarks({ dir: repo }, job, env);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      tally.unreadable.push(join(dir, `marks-${job}.json`));
      process.stderr.write(`agent-usage: cannot read the tess marks of job ${job}: ${error.message}\n`);
      continue;
    }
    for (const { done } of Object.values(marks).filter((mark) => Date.parse(mark.at) >= sinceMs)) {
      if (done === undefined) counts.open += 1;
      else if (done.verdict === 'ok') counts.ok += 1;
      else counts.mustFix += 1;
    }
  }
  return counts;
}

/** The repository's lands since `sinceMs`, oldest first; a ledger that cannot be read is named on stderr and gives none. */
function readLands(repo, sinceMs, env, tally) {
  try {
    const { entries, skipped } = readLandEntries(repo, env);
    tally.skippedLines += skipped;
    return entries.filter((entry) => Date.parse(entry.at) >= sinceMs);
  } catch (error) {
    tally.unreadable.push(landLedgerPath(repo, env));
    process.stderr.write(`agent-usage: cannot read the land ledger of ${repo}: ${error.message}\n`);
    return [];
  }
}

const medianMinutes = (values) => (values.length === 0 ? 'none' : `${Math.round(median(values))} min`);

/** The piece id in a dev description `board start` gave (BOARD_DEV_START), or null. */
const startedPiece = (description) => BOARD_DEV_START.exec(description)?.[1] ?? null;

/**
 * C6: the lands, the median gap between two in a row, and the median time from a piece's first `board start` dev start to its
 * land. The ledger names no job, so a piece id two jobs share matches the devs of both.
 */
function landFacts(lands, tops) {
  const landMs = lands.map((entry) => Date.parse(entry.at));
  const gaps = landMs.slice(1).map((at, index) => (at - landMs[index]) / MINUTE_MS);
  const devStarts = tops.filter((top) => top.type === 'dev' && top.run.firstMs !== null);
  const startToLand = lands.flatMap((entry, index) => {
    if (!entry.branch.startsWith(LANE_PREFIX)) return [];
    const piece = entry.branch.slice(LANE_PREFIX.length);
    const starts = devStarts.filter((top) => startedPiece(top.description) === piece && top.run.firstMs < landMs[index])
      .map((top) => top.run.firstMs);
    return starts.length === 0 ? [] : [(landMs[index] - Math.min(...starts)) / MINUTE_MS];
  });
  const lane = lands.filter((entry) => entry.branch.startsWith(LANE_PREFIX)).length;
  const test = lands.filter((entry) => entry.branch.startsWith(TEST_PREFIX)).length;
  return {
    label: 'lands', lands: lands.length, lane, test, matched: startToLand.length,
    text: `${lands.length} (lane/ ${lane}, test/ ${test}), median gap ${medianMinutes(gaps)}, `
      + `dev start -> land median ${medianMinutes(startToLand)} over ${startToLand.length} matched`,
  };
}

/**
 * Lines C1-C7: what the runs cost and how the work went; the marks (C5), the lands (C6) and the builders of the lands (C7)
 * only with --repo.
 */
export function costFacts({ agents, boss, sinceMs, repo, env, tally }) {
  const tops = agents.filter((agent) => !agent.isHelper);
  const marks = repo === null ? null : markCounts(repo, sinceMs, env, tally);
  const lands = repo === null ? null : readLands(repo, sinceMs, env, tally);
  return {
    C1: bossCost(boss), C2: perRunCost(agents, tops), C3: helperCost(agents), C4: boardStartShare(tops), C5: tessVerdicts(tops, marks),
    C6: lands === null ? { label: 'lands', text: 'no --repo' } : landFacts(lands, tops),
    C7: lands === null ? { label: BUILDERS_LABEL, text: 'no --repo' } : builderFacts({ lands, tops, repo, tally }),
  };
}
