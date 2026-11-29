// Purpose: what the owner (or a controller session) reads about runs: the run status word, short `status` lines (with a warning
//   for a lost driver's boss that still runs), `--json`, and the summary file `summary.md` (M3, with the worktrees the bosses
//   made, and the last account switch) rewritten at every hold and at the end; a step that waits on its question (journal
//   `ownerWait`) is `waiting-owner`, with its question and the `answer` command in `status <run>`, and so is a run whose only
//   live units wait on the owner; a step line counts the owner messages its boss has not read (`tell=<n> unread`) and lists
//   the questions it asked with `long-run ask` while it works (`asks: ...`, with the `answer` command); a step that waits
//   for approval after its `done` is `waiting-owner` too, with the question `approve <step>?` and the `approve` and `answer`
//   commands.
// Exports: RUN_STATES, STATUS_RUNS, runState, runView, statusLines, writeSummary, formatWhen.
// Invariants: reads only; one line per run, step or session (spec 19.4); a question text is shown on the owner's own machine
//   (status, summary) and never leaves it (notify.mjs sends no text); times are shown in local time with Intl, stored as UTC ISO.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRIVATE_FILE_MODE } from '../../account/lib/private-fs.mjs';
import { units } from './job.mjs';
import { driverAlive, isPidAlive, readJournal, readJson, readRunFile, readRunJob } from './run-store.mjs';
import { orphanAlive } from './claude-run.mjs';
import { openAsks, unreadCount } from './inbox.mjs';

/** Every status word of a run (spec 7.9). */
export const RUN_STATES = ['running', 'waiting-limit', 'waiting-retry', 'waiting-owner', 'held', 'paused', 'taken-over', 'done', 'stopped', 'stale', 'abandoned'];
/** `status` and `live` read at most this many runs, newest first. */
export const STATUS_RUNS = 20;
const SETTLED = new Set(['done', 'abandoned', 'stopped']);
const MS_PER_MINUTE = 60 * 1000;
const HOLD_WORDS = { paused: 'paused', 'taken-over': 'taken-over' };

/** A UTC ISO time as local date and time, e.g. `Mon 24 Nov, 15:47`. */
export function formatWhen(iso, locale = undefined) {
  if (!iso) return '-';
  return new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}

function liveState(driver) {
  const states = Object.values(driver.live ?? {}).map((entry) => entry.state);
  // No boss runs and a question waits: the run waits on the owner, whatever the other units wait for.
  if (!states.includes('running') && states.includes('waiting-owner')) return 'waiting-owner';
  if (states.length > 0 && states.every((state) => state === 'waiting-limit')) return 'waiting-limit';
  if (states.length > 0 && states.every((state) => state === 'waiting-retry')) return 'waiting-retry';
  return 'running';
}

/**
 * The status word of a run (spec 7.9).
 * @param {Record<string, string>} paths runPaths().
 * @param {Date} now the current time.
 * @returns {string} one of RUN_STATES.
 */
export function runState(paths, now = new Date()) {
  const driver = readJson(paths.driver);
  if (!driver) return 'stale';
  if (SETTLED.has(driver.status)) return driver.status;
  if (driver.status === 'held') return HOLD_WORDS[driver.hold?.status] ?? 'held';
  if (driver.status === 'paused') return 'paused';
  return driverAlive(paths, now) ? liveState(driver) : 'stale';
}

function sessionOf(paths, unit, journal, driver) {
  const live = driver?.live?.[unit.id];
  // A session stays listed while it waits to be continued: its last start ended by a pause or a takeover and the step is not over.
  const over = ['done', 'failed', 'skipped'].includes(journal?.final?.status);
  const waitsForOwner = ['taken-over', 'paused'].includes(journal?.last) && !journal.running && !over;
  const state = live ? live.state : waitsForOwner ? journal.last : null;
  if (!state || !journal?.sessionId) return null;
  const log = journal.startsLog.at(-1)?.log;
  return { step: unit.id, state, account: journal.account, sessionId: journal.sessionId, folder: journal.folder, log: log ? join(paths.dir, log) : null, since: live?.since ?? journal.startsLog.at(-1)?.at ?? null, until: live?.until ?? null };
}

/** The status of a step with no final outcome yet: waiting on its question, running, started, or not started. */
function unfinishedStatus(journal, alive) {
  if (!journal) return 'not started';
  if (journal.ownerWait) return 'waiting-owner';
  return journal.running && alive ? 'running' : 'started';
}

/**
 * Everything `status <run>` shows, as data.
 * @param {Record<string, string>} paths runPaths().
 * @param {Date} now the current time.
 * @returns {object} `{ runId, name, state, account, lastSwitch, steps: [...], sessions: [...], hold, warnings: string[] }`
 *   (`lastSwitch`: run.json's last `{ from, to, at }` of `resume --account`, or null; `warnings`: a stale run's bosses that still run;
 *   each step's `group`: the id of its parallel group, or null; `startedAt`: when this visit began, `lastStartAt`: when its last
 *   start began, both UTC ISO or null before the first start; `wallMs`: the time its starts ran, 0 before the first; `unread`:
 *   its message files the boss has not read; `asks`: the questions it asked with `long-run ask` that nobody answered yet, none
 *   after its final; `waitKind`: what it waits on the owner for, `question` or `approve`, or null).
 */
export function runView(paths, now = new Date()) {
  const job = readRunJob(paths);
  const run = readRunFile(paths) ?? {}; // never blocks on a FIFO: the driver writes the summary at a pause
  const driver = readJson(paths.driver);
  const alive = driverAlive(paths, now);
  const steps = [];
  const sessions = [];
  const warnings = [];
  const state = runState(paths, now);
  for (const unit of units(job)) {
    const journal = readJournal(paths, unit.id);
    // A SIGKILL of the driver (no handler sees it) leaves its boss working and spending with nobody reading it.
    if (state === 'stale' && journal?.running && orphanAlive({ pid: journal.pid, sessionId: journal.sessionId, isAlive: isPidAlive })) {
      warnings.push(`boss pid ${journal.pid} of a lost driver is still running (step ${unit.id}); long-run resume ${paths.runId} ends it and continues`);
    }
    steps.push({
      id: unit.id, kind: unit.kind, group: unit.group?.id ?? null, status: journal?.final?.status ?? unfinishedStatus(journal, alive),
      starts: journal?.totalStarts ?? 0, attempts: journal?.attempts ?? 0, waitUntil: journal?.waitUntil ?? journal?.nextAttemptAt ?? null,
      question: journal?.final?.question ?? journal?.ownerWait?.question ?? null, reason: journal?.final?.reason ?? null,
      startedAt: journal?.startedAt ?? null, lastStartAt: journal?.startsLog?.at(-1)?.at ?? null, wallMs: journal?.wallMs ?? 0,
      unread: unreadCount(paths.control, unit.id), waitKind: journal?.final ? null : journal?.ownerWait?.kind ?? null,
      // An ask left after the unit's final (its final removes them) is no open question.
      asks: journal?.final ? [] : openAsks(paths.control, unit.id).map((one) => one.question),
    });
    const session = sessionOf(paths, unit, journal, alive ? driver : null);
    if (session) sessions.push(session);
  }
  return { runId: paths.runId, name: job.name, state, account: run.account ?? null, lastSwitch: run.switches?.at(-1) ?? null, startedBy: run.startedBy ?? null, steps, sessions, hold: driver?.hold ?? null, warnings };
}

const stepLine = (step) => [
  `  ${step.id}`, step.status, `starts=${step.starts}`, step.attempts ? `attempts=${step.attempts}` : '',
  step.unread ? `tell=${step.unread} unread` : '',
  step.waitUntil && !['done', 'skipped'].includes(step.status) ? `resumes ${formatWhen(step.waitUntil)}` : '',
  step.reason ? `(${step.reason})` : '', step.question ? `question: ${step.question}` : '',
  step.asks.length > 0 ? `asks: ${step.asks.join('; ')}` : '',
].filter(Boolean).join(' ');

const sessionLine = (session) => [
  `  session ${session.step}`, session.state, `account=${session.account}`, `id=${session.sessionId}`, session.until ? `until ${formatWhen(session.until)}` : '',
  `since ${formatWhen(session.since)}`, `log=${session.log}`,
].filter(Boolean).join(' ');

/** How to reply to a step that waits on the owner or asked: approve it or ask for changes after its `done`, else answer it. */
const replyLine = (runId, step) => (step.waitKind === 'approve'
  ? `  approve: long-run approve ${runId} ${step.id}  or  long-run answer ${runId} ${step.id} "<changes>"`
  : `  answer: long-run answer ${runId} ${step.id} "..."`);

/**
 * The short lines of `status`.
 * @param {object[]} views runView() of each run.
 * @param {boolean} detailed one run: a line per step and per session; all runs: one line per run.
 * @returns {string[]}
 */
export function statusLines(views, detailed) {
  if (views.length === 0) return ['no runs'];
  if (!detailed) {
    return views.map((view) => {
      const done = view.steps.filter((step) => step.status === 'done').length;
      const live = view.sessions.length > 0 ? ` sessions=${view.sessions.length}` : '';
      return [`${view.runId} ${view.state} account=${view.account} done=${done}/${view.steps.length}${live}`, ...view.warnings.map((line) => `  warning: ${line}`)];
    }).flat();
  }
  const [view] = views;
  const hold = view.hold ? [`  held at ${view.hold.stepId}: ${view.hold.status}${view.hold.question ? ` - ${view.hold.question}` : ''}`] : [];
  const answers = view.steps.filter((step) => step.status === 'waiting-owner' || step.asks.length > 0).map((step) => replyLine(view.runId, step));
  return [`${view.runId} ${view.state} account=${view.account}`, ...view.steps.map(stepLine), ...view.sessions.map(sessionLine), ...hold, ...answers, ...view.warnings.map((line) => `  warning: ${line}`)];
}

function minutes(ms) {
  return `${Math.round((ms ?? 0) / MS_PER_MINUTE)} min`;
}

function summaryRow(paths, unit) {
  const journal = readJournal(paths, unit.id);
  if (!journal) return `| ${unit.id} | not started | 0 | 0 | - | - | - | - |`;
  const tokens = journal.tokens ?? {};
  const tokenText = `in ${tokens.input ?? 0}, cache write ${tokens.cacheCreation ?? 0}, cache read ${tokens.cacheRead ?? 0}, out ${tokens.output ?? 0}`;
  const where = journal.branch ? `${journal.branch} at ${journal.worktree}` : journal.folder;
  const status = journal.final ? `${journal.final.status}${journal.final.reason ? ` (${journal.final.reason})` : ''}` : journal.ownerWait ? 'waiting-owner' : journal.last ?? 'started';
  return `| ${unit.id} | ${status} | ${journal.totalStarts} | ${journal.attempts} | ${minutes(journal.wallMs)} | ${tokenText} | ${journal.headBefore ?? '-'} -> ${journal.headAfter ?? '-'} | ${where} |`;
}

/** The summary lines of the worktrees the bosses made (audit Job A5): removed at the end of the run, or kept and why. */
function worktreeLines(paths, job) {
  const lines = units(job).flatMap((unit) => (readJournal(paths, unit.id)?.worktrees ?? []).map((one) => `- ${unit.id}: \`${one.path}\` (branch ${one.branch ?? 'none'}): ${one.cleanup ?? 'kept while the run is not finished'}`));
  return lines.length > 0 ? lines : ['none'];
}

/**
 * Rewrites `<run>/summary.md` (M3).
 * @param {Record<string, string>} paths runPaths().
 * @param {{nextCommand: string, now?: Date}} context the command that continues the run (or `none`).
 */
export function writeSummary(paths, { nextCommand, now = new Date() }) {
  const view = runView(paths, now);
  const job = readRunJob(paths);
  const account = view.lastSwitch ? `${view.account} (was ${view.lastSwitch.from} until ${formatWhen(view.lastSwitch.at)})` : view.account;
  const questions = view.steps.filter((step) => step.question && ['needs-owner', 'waiting-owner'].includes(step.status)).map((step) => `- ${step.id}: ${step.question}`);
  const lines = [
    `# long-run ${view.runId}`, '', `Status: ${view.state}. Account: ${account}. Written ${formatWhen(now.toISOString())}.`, '',
    '| Step | Outcome | Starts | Attempts | Wall time | Tokens (information only) | HEAD before -> after | Branch and folder |',
    '|---|---|---|---|---|---|---|---|', ...units(job).map((unit) => summaryRow(paths, unit)), '',
    '## Questions for you', '', ...(questions.length > 0 ? questions : ['none']), '',
    '## Worktrees the bosses made', '', ...worktreeLines(paths, job), '',
    '## Next', '', `\`${nextCommand}\``, '',
    'Item branches of parallel groups are never landed by the runner: land each with the usual land script.',
    'Windows: a scheduled start missed while the machine slept is not run later (spec U13).',
  ];
  writeFileSync(paths.summary, `${lines.join('\n')}\n`, { mode: PRIVATE_FILE_MODE });
}
