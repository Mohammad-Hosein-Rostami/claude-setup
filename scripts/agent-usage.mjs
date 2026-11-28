#!/usr/bin/env node
// Purpose: prints read-only usage numbers for the agents of this setup, taken from Claude Code's own transcripts.
//   They are the per-agent table of the final-pass plan (section 2) and the numbers its rules M1-M10 (section 7) need, so the
//   review after real use is one command.
// Usage: node scripts/agent-usage.mjs [--since <iso>] [--project=<key>] [--repo <abs>] [--json]
//   --since    an ISO 8601 instant; transcripts last written before it are skipped (default: 7 days ago)
//   --project  one folder name under <config dir>/projects, the project key (default: every project); a key that starts with
//              `-` (every key of a macOS or Linux path) must be given as --project=<key>, else parseArgs takes it for a flag
//   --repo     an absolute path in a git repository: adds its lands (C6) and tess marks (C5) since --since
//   --json     one JSON object { since, project, runs, rules, bossRules, cost, skippedLines, unreadable } instead of the text
// Reads: <config dir>/projects/<key>/<session>/subagents/*.jsonl (the agent type from the .meta.json beside each) and
//   <config dir>/projects/<key>/<session>.jsonl (the main session, the boss). <config dir> is CLAUDE_CONFIG_DIR, else ~/.claude.
//   With --repo also the repository's land ledger (home/tools/land/ledger.mjs) and its board marks files (board/lib/tick-plan.mjs).
// Output: a summary line, the table (one row per agent type: runs, cold start, context read, turns and own Bash per run as means,
//   like the plan's baseline, background shells, TaskStop and `sleep` commands, report words as a median), then one line per
//   rule `M<n> <what>: <number>`, then one per boss rule `B<n> <what>: <number>` (plan-core-best.md cb-usage-1: B1-B6 how the
//   boss runs the round loop, B7 effort and dev verdicts per plan), counted from main-session lines stamped since --since
//   (B3's releases from every transcript), then one per cost line `C<n> <what>: <numbers>` (C1 the boss's tokens from its lines
//   since --since, C2-C5 whole agent runs with helpers rolled up to their top-level agent, C6 the lands). A number with no runs
//   behind it prints `no runs`, never 0%.
// Exit: 0, also when nothing matched (a zero table and `no runs since <iso>`); 2 on a bad or unknown flag, an unknown project
//   or a --repo that is not an absolute path in a git repository.
// Exports: main(argv, env, nowMs) -> exit code.
// Invariants: reads only and prints counts only, never transcript text (B7 names plan files: word characters only). A line
//   that is not JSON is skipped and counted; a file that cannot be read is named on stderr and skipped. Reading the transcripts
//   is agent-usage/transcripts.mjs.
import { readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { BIG_CONTEXT_TOKENS, LONG_SLEEP_SECONDS, collectRuns } from './agent-usage/transcripts.mjs';
import { readMarks } from '../home/tools/board/lib/tick-plan.mjs';
import { repoStateDir } from '../home/tools/board/lib/tick-jobs.mjs';
import { UsageError, runGit } from '../home/tools/git-tidy/lib/git.mjs';
import { landLedgerPath, readLandEntries } from '../home/tools/land/ledger.mjs';

const EXIT = { ok: 0, usage: 2 };
const USAGE = 'usage: node scripts/agent-usage.mjs [--since <iso>] [--project=<key>] [--repo <abs>] [--json]';
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const DEFAULT_SINCE_DAYS = 7;
const MANY_EDITS = 60; // M1: own Edit/Write calls above this in one dev run
const REPORT_CAP_WORDS = { 'lex-web': 250, 'lex-scout': 200 }; // M8: the agents' own default caps
const MAP_CAP_WORDS = 500; // lex-scout's cap when its brief asks for a map
const BOSS_OWN_FILES = /REPORT-|detail-|HANDOFF|\/scratchpad\/|claude-setup-reports/; // M3: notes and reports the boss may touch
const RAISED_EFFORTS = new Set(['xhigh', 'max']);
const EFFORT_NAMES = new Set(['low', 'medium', 'high', 'xhigh', 'max']); // B7: any other value is the agent file's own effort
const BOSS_REPORT_CAP_WORDS = 150; // B5: the cap of a lex, dev, tess or max report to the boss (home/CLAUDE.md)
const BOSS_REPORTERS = new Set(['lex', 'dev', 'tess', 'max']);
const SAFE_PROJECT_KEY = /^(?!\.\.?$)[^/\\]+$/; // one folder name: no separator, not . or ..
const OPTIONS = { since: { type: 'string' }, project: { type: 'string' }, repo: { type: 'string' }, json: { type: 'boolean' } };
// C4: the descriptions `board start` gives the agents it starts (home/tools/board/lib/start.mjs)
const BOARD_DEV_START = /^dev [\w-]+$/;
const BOARD_TESS_START = /^tess lane-\d+ [\w-]+$/;
const REPORT_OK = /\bmain:\s*ok\b/; // C5: tess's verdict line, `main: ok` or `main: must-fix <n>`
const REPORT_MUST_FIX = /\bmain:\s*must-fix\b/;
const MARKS_FILE = /^marks-(.+)\.json$/; // C5: one job's tess marks in the repository's board state folder
const UNKNOWN_PARENT = '<unknown>'; // C3: a helper whose caller's transcript was not read (older than --since)
const LANE_PREFIX = 'lane/';
const TEST_PREFIX = 'test/';

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const sum = (values) => values.reduce((total, value) => total + value, 0);
const mean = (values) => (values.length === 0 ? 0 : Math.round(sum(values) / values.length));
const share = (count, of) => ({ count, of, text: of === 0 ? 'no runs' : `${count} of ${of} (${Math.round((100 * count) / of)}%)` });
const tokens = (count) => (count >= 1e6 ? `${(count / 1e6).toFixed(1)}M` : `${(count / 1e3).toFixed(1)}k`);

/** The section 2 table: one row per agent type. */
function tableRows(agents) {
  return [...Map.groupBy(agents, (agent) => agent.type)].map(([type, list]) => {
    const each = (pick) => list.map((agent) => pick(agent.run));
    return {
      type, runs: list.length, coldStart: mean(each((run) => run.cold ?? 0)), contextPerRun: mean(each((run) => run.context)),
      turnsPerRun: mean(each((run) => run.turns)), bashPerRun: mean(each((run) => run.bash)),
      backgroundShells: sum(each((run) => run.backgroundStarts)), taskStops: sum(each((run) => run.stops)),
      sleepCommands: sum(each((run) => run.sleeps)), reportWords: median(each((run) => run.words)),
    };
  }).sort((a, b) => b.runs - a.runs || a.type.localeCompare(b.type));
}

/** Rules M1-M5: helpers, tess-review not reviewed, boss file calls, raised lex, tess on Opus. */
function rulesOneToFive(runsOf, boss) {
  const dev = runsOf('dev');
  const manyEdits = dev.filter((run) => run.edits > MANY_EDITS && !run.starts.some((start) => start.type === 'dev-part'));
  const reviews = runsOf('tess-review');
  const notReviewed = reviews.filter((run) => /verdict: not reviewed/.test(run.lastText));
  const bossFiles = boss.map((run) => run.fileCalls.filter((path) => path && !BOSS_OWN_FILES.test(path)).length);
  const bossCalls = sum(bossFiles);
  const bossSessions = bossFiles.filter(Boolean).length;
  const lexStarts = boss.flatMap((run) => run.starts).filter((start) => start.type === 'lex');
  const raisedLex = lexStarts.filter((start) => RAISED_EFFORTS.has(start.effort));
  const tess = runsOf('tess');
  const tessBash = mean(tess.map((run) => run.bash));
  const tessContext = mean(tess.map((run) => run.context));
  return {
    M1: { label: `dev runs with > ${MANY_EDITS} own Edit/Write calls and no dev-part start`, ...share(manyEdits.length, dev.length) },
    M2: { label: 'tess-review runs ending in verdict: not reviewed', ...share(notReviewed.length, reviews.length) },
    M3: {
      label: 'boss Read/Edit/Write/Grep/Glob calls on project files', count: bossCalls, sessions: bossSessions,
      text: boss.length === 0 ? 'no runs' : `${bossCalls} calls in ${bossSessions} of ${boss.length} sessions`,
    },
    M4: { label: 'lex starts with effort xhigh or max', ...share(raisedLex.length, lexStarts.length) },
    M5: {
      label: 'tess own Bash per run and context read per run (means)', bash: tessBash, context: tessContext,
      text: tess.length === 0 ? 'no runs' : `${tessBash} Bash, ${tokens(tessContext)} over ${tess.length} runs`,
    },
  };
}

/** M6: vacuous tests over new tests, from tess reports' `tests:` line. */
function vacuousRule(tess) {
  const lines = tess.map((run) => /tests:[^\n]*/.exec(run.lastText)?.[0] ?? '').filter((line) => !/tests:\s*none/.test(line));
  const newTests = sum(lines.map((line) => Number(/(\d+) new/.exec(line)?.[1] ?? 0)));
  const vacuous = sum(lines.map((line) => Number(/(\d+) vacuous/.exec(line)?.[1] ?? 0)));
  return { label: 'tess-write tests reported vacuous, of new tests', ...share(vacuous, newTests) };
}

/** Whether a helper's report is over its word cap (a report-file brief has no cap). */
function overCap(type, run) {
  if (/report file|full text/i.test(run.brief ?? '')) return false;
  const cap = type === 'lex-scout' && /\bmap\b/i.test(run.brief ?? '') ? MAP_CAP_WORDS : REPORT_CAP_WORDS[type];
  return run.words > cap;
}

/** Rules M6-M10: vacuous tests, shells and sleeps, report caps, dev context, cache rebuilds. */
function rulesSixToTen(agents, runsOf) {
  const allRuns = agents.map((agent) => agent.run);
  const leftRunning = allRuns.filter((run) => run.tasksLeftRunning > 0).length;
  const longSleeps = sum(allRuns.map((run) => run.longSleeps));
  const helpers = agents.filter((agent) => agent.type in REPORT_CAP_WORDS);
  const overCapCount = helpers.filter((agent) => overCap(agent.type, agent.run)).length;
  const dev = runsOf('dev');
  const devTurns = sum(dev.map((run) => run.turns));
  const rebuilds = Object.fromEntries([...Map.groupBy(agents, (agent) => agent.type)].map(([type, list]) => {
    const context = sum(list.map((agent) => agent.run.context));
    return [type, context === 0 ? 0 : Math.round((1000 * sum(list.map((agent) => agent.run.gapCacheWrites))) / context) / 10];
  }));
  return {
    M6: vacuousRule(runsOf('tess')),
    M7: {
      label: `runs that reported with a background task still running; sleep commands of ${LONG_SLEEP_SECONDS} s or more`,
      runs: leftRunning, longSleeps, text: allRuns.length === 0 ? 'no runs' : `${leftRunning} runs; ${longSleeps} sleeps`,
    },
    M8: { label: 'lex-web and lex-scout reports over their word cap', ...share(overCapCount, helpers.length) },
    M9: { label: `dev turns above ${tokens(BIG_CONTEXT_TOKENS)} of context`, ...share(sum(dev.map((run) => run.bigTurns)), devTurns) },
    M10: {
      label: 'cache writes after a gap over 5 min, % of context read per agent type', byType: rebuilds,
      text: agents.length === 0 ? 'no runs' : Object.entries(rebuilds).map(([type, pct]) => `${type} ${pct}%`).join(', '),
    },
  };
}

/** How many lands one land call made: its `landed` lines; with none shown, 0 when refused, else 1 (output cut or in background). */
function landCount(result) {
  if (result === null) return 1;
  if (result.landed > 0) return result.landed;
  return result.isRefused ? 0 : 1;
}

/** B1 for one session: a land is ticked by its own `tick:` line or by a tick call before the next land. */
function tickedLands(calls) {
  const tally = { lands: 0, ticked: 0 };
  let isLastLandUnticked = false;
  for (const call of calls) {
    for (const step of call.steps) {
      if (step === 'tick') {
        if (isLastLandUnticked) tally.ticked += 1;
        isLastLandUnticked = false;
        continue;
      }
      const count = landCount(call.result);
      if (count === 0) continue; // a refused land counts as neither
      const ownTicks = Math.min(count, call.result?.ticks ?? 0);
      tally.lands += count;
      tally.ticked += ownTicks;
      isLastLandUnticked = count > ownTicks;
    }
  }
  return tally;
}

/** The session's agent reports with the start each belongs to (by the notice's tool use id, else its task id). */
function reportsOf(run) {
  const byAgentId = new Map(run.starts.filter((start) => start.agentId).map((start) => [start.agentId, start]));
  return run.notices.map((notice) => ({ ...notice, start: run.startsById.get(notice.toolUseId) ?? byAgentId.get(notice.taskId) }))
    .filter((report) => report.start !== undefined);
}

/** B7: per plan file, the efforts of the lex starts whose brief names it and the verdicts of the dev reports whose brief does. */
function plansRule(boss) {
  const plans = new Map();
  const planOf = (name) => {
    if (!plans.has(name)) plans.set(name, { lexEfforts: {}, devVerdicts: { done: 0, partial: 0, blocked: 0 } });
    return plans.get(name);
  };
  for (const run of boss) {
    for (const start of run.starts.filter((each) => each.type === 'lex' && each.isRecent)) {
      const effort = EFFORT_NAMES.has(start.effort) ? start.effort : 'default';
      for (const { lexEfforts } of start.plans.map(planOf)) lexEfforts[effort] = (lexEfforts[effort] ?? 0) + 1;
    }
    for (const report of reportsOf(run).filter((each) => each.start.type === 'dev' && each.verdict !== null)) {
      for (const name of report.start.plans) planOf(name).devVerdicts[report.verdict] += 1;
    }
  }
  const byPlan = Object.fromEntries([...plans].sort(([a], [b]) => a.localeCompare(b)));
  const counts = (byName, separator) => Object.entries(byName).map(([name, count]) => `${name} ${count}`).join(separator);
  const planText = ([name, { lexEfforts, devVerdicts }]) =>
    `${name} lex ${counts(lexEfforts, ', ') || 'none'}, dev ${counts(devVerdicts, ' ')}`;
  const text = plans.size === 0 ? 'no runs' : Object.entries(byPlan).map(planText).join('; ');
  return { label: 'per plan: lex start efforts, dev report verdicts', byPlan, text };
}

/** Rules B1-B7: how the boss runs the round loop, from the main sessions (B3's releases from every run). */
function bossRules(boss, agents) {
  const calls = boss.flatMap((run) => run.ruleCalls);
  const lands = boss.map((run) => tickedLands(run.ruleCalls));
  const landCalls = calls.filter((call) => call.steps.includes('land'));
  const cutLandCalls = landCalls.filter((call) => call.isLandCut).length;
  const claims = sum(calls.map((call) => call.snapshotClaims));
  const allCalls = [...calls, ...agents.flatMap((agent) => agent.run.ruleCalls)];
  const releases = sum(allCalls.map((call) => call.releases));
  const syncs = calls.filter((call) => call.isSync);
  const failedSyncs = syncs.filter((call) => call.result?.isNotSynced).length;
  const reports = boss.flatMap(reportsOf).filter((report) => BOSS_REPORTERS.has(report.start.type));
  const longReports = reports.filter((report) => report.words > BOSS_REPORT_CAP_WORDS).length;
  const checks = calls.filter((call) => call.isCheck).length;
  const edits = boss.flatMap((run) => run.editPaths).filter((path) => path && !BOSS_OWN_FILES.test(path)).length;
  const counted = (text) => (boss.length === 0 ? 'no runs' : text);
  return {
    B1: { label: 'lands followed by a tick', ...share(sum(lands.map((each) => each.ticked)), sum(lands.map((each) => each.lands))) },
    B2: { label: "land calls that cut land's output (| head, | tail, | grep)", ...share(cutLandCalls, landCalls.length) },
    B3: { label: 'snapshot claims and lane releases', claims, releases, text: counted(`${claims} claims, ${releases} releases`) },
    B4: { label: 'sync calls that printed NOT synced', ...share(failedSyncs, syncs.length) },
    B5: { label: `lex, dev, tess and max reports over ${BOSS_REPORT_CAP_WORDS} words`, ...share(longReports, reports.length) },
    B6: {
      label: 'boss test commands and Edit/Write calls on project files', checks, edits,
      text: counted(`${checks} test commands, ${edits} Edit/Write calls`),
    },
    B7: plansRule(boss),
  };
}

/** C1: the boss's tokens and model calls, from its lines stamped since --since (a session may have started long before). */
function bossCost(boss) {
  const total = sum(boss.map((run) => run.recentTokens));
  const calls = sum(boss.map((run) => run.recentTurns));
  const sessions = boss.filter((run) => run.recentTurns > 0).length;
  const text = calls === 0 ? 'no runs'
    : `${tokens(total)} tokens in ${calls} calls over ${sessions} sessions (${tokens(Math.round(total / calls))} per call)`;
  return { label: 'boss', tokens: total, calls, sessions, text };
}

/** C2: per top-level lex, dev, tess and max run, its own tokens plus those of every helper that rolls up to it. */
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

/** C6: the lands, the median gap between two in a row, and the median time from a piece's first `dev <id>` start to its land. */
function landFacts(lands, tops) {
  const landMs = lands.map((entry) => Date.parse(entry.at));
  const gaps = landMs.slice(1).map((at, index) => (at - landMs[index]) / MINUTE_MS);
  const devStarts = tops.filter((top) => top.type === 'dev' && top.run.firstMs !== null);
  const startToLand = lands.flatMap((entry, index) => {
    if (!entry.branch.startsWith(LANE_PREFIX)) return [];
    const piece = `dev ${entry.branch.slice(LANE_PREFIX.length)}`;
    const starts = devStarts.filter((top) => top.description === piece && top.run.firstMs < landMs[index])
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

/** Lines C1-C6: what the runs cost and how the work went; the marks (C5) and the lands (C6) only with --repo. */
function costFacts({ agents, boss, sinceMs, repo, env, tally }) {
  const tops = agents.filter((agent) => !agent.isHelper);
  const marks = repo === null ? null : markCounts(repo, sinceMs, env, tally);
  return {
    C1: bossCost(boss), C2: perRunCost(agents, tops), C3: helperCost(agents), C4: boardStartShare(tops), C5: tessVerdicts(tops, marks),
    C6: repo === null ? { label: 'lands', text: 'no --repo' } : landFacts(readLands(repo, sinceMs, env, tally), tops),
  };
}

/** The table and rule lines as text. */
function renderText(report) {
  const where = report.project ?? 'all projects';
  const total = sum(report.runs.map((row) => row.runs));
  const lines = [`agent-usage since ${report.since} (${where}): ${total} runs, ${report.skippedLines} unreadable lines skipped`];
  if (total === 0) lines.push(`no runs since ${report.since}`);
  lines.push('type | runs | cold start | context read/run | turns/run | own Bash/run | bg shells | TaskStop | sleep cmds | report words');
  for (const row of report.runs) {
    lines.push([row.type, row.runs, tokens(row.coldStart), tokens(row.contextPerRun), row.turnsPerRun, row.bashPerRun,
      row.backgroundShells, row.taskStops, row.sleepCommands, row.reportWords].join(' | '));
  }
  for (const [id, rule] of Object.entries({ ...report.rules, ...report.bossRules, ...report.cost })) {
    lines.push(`${id} ${rule.label}: ${rule.text}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Parsed flags, or { error } for a usage error (parseArgs throws on an unknown flag or a missing value). */
function readOptions(argv, nowMs) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: OPTIONS }));
  } catch (error) {
    return { error: error.message };
  }
  const sinceMs = values.since === undefined ? nowMs - DEFAULT_SINCE_DAYS * DAY_MS : Date.parse(values.since);
  if (Number.isNaN(sinceMs)) return { error: `--since is not an ISO 8601 instant: ${values.since}` };
  const project = values.project ?? null;
  if (project !== null && !SAFE_PROJECT_KEY.test(project)) return { error: `--project is not a folder name: ${project}` };
  const repo = values.repo ?? null;
  if (repo !== null && !isAbsolute(repo)) return { error: `--repo is not an absolute path: ${repo}` };
  return { sinceMs, project, repo, json: values.json === true };
}

/** The project folders to read: every one under `root`, or the one named (null when it does not exist). */
function projectFolders(root, project) {
  const isFolder = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  if (project !== null) return isFolder(join(root, project)) ? [join(root, project)] : null;
  return isFolder(root) ? readdirSync(root).map((name) => join(root, name)).filter(isFolder) : [];
}

/** Whether `path` is a folder inside a git repository (a checkout or a worktree of one). */
const isRepository = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true
  && runGit(path, ['rev-parse', '--git-dir']).status === 0;

/** Runs the report; returns the exit code. */
export function main(argv, env = process.env, nowMs = Date.now()) {
  const options = readOptions(argv, nowMs);
  if (options.error) {
    process.stderr.write(`agent-usage: ${options.error}\n${USAGE}\n`);
    return EXIT.usage;
  }
  const root = join(env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects');
  const projectDirs = projectFolders(root, options.project);
  if (projectDirs === null) {
    process.stderr.write(`agent-usage: no such project under ${root}: ${options.project}\n${USAGE}\n`);
    return EXIT.usage;
  }
  if (options.repo !== null && !isRepository(options.repo)) {
    process.stderr.write(`agent-usage: --repo is not a folder in a git repository: ${options.repo}\n${USAGE}\n`);
    return EXIT.usage;
  }
  const tally = { skippedLines: 0, unreadable: [] };
  const { agents, boss } = collectRuns(projectDirs, options.sinceMs, tally);
  const runsOf = (type) => agents.filter((agent) => agent.type === type).map((agent) => agent.run);
  // before the report: reading the ledger and the marks adds to the tally it spreads
  const cost = costFacts({ agents, boss, sinceMs: options.sinceMs, repo: options.repo, env, tally });
  const report = {
    since: new Date(options.sinceMs).toISOString(), project: options.project, runs: tableRows(agents),
    rules: { ...rulesOneToFive(runsOf, boss), ...rulesSixToTen(agents, runsOf) }, bossRules: bossRules(boss, agents), cost, ...tally,
  };
  process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : renderText(report));
  return EXIT.ok;
}

if (process.argv[1] && import.meta.filename === realpathSync(process.argv[1])) process.exitCode = main(process.argv.slice(2));
