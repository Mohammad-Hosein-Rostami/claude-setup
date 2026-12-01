// Purpose: the steps `board tick` ends with (plan-core-best cb-do-1): a `next:` header and numbered `do` lines, each one exact step
//   in the order to run it (land, check, hold, resume, release, tess, start dev, test branches, sync, report), worked out from the tick's facts
//   (tick.mjs tickFacts), so the boss runs printed steps and writes no claim, release or sync command by hand. The sync steps and
//   the `sync` status line are tick-sync.mjs's. A lane started at layer 1 lands only on lex's `land` verdict for its tip: until
//   then it gets a check line, and a `layer2` verdict a hold line.
// Exports: doSteps(tick) -> { header, steps: { kind, text, command }[] }, isSnapshot(slot).
// Invariants: pure apart from reading the clock (a snapshot lock's age). Only suggests: the
//   boss runs each line and keeps every judgement (a land only on its report's verdict). Every name printed goes through
//   clean-text.mjs cleanText, and every word of a command through shellWord. While the base has a finding of its own, or the land
//   ledger cannot be read (it hides every land), only resume, release and sync lines print. A report line prints for every job
//   whose pieces have all landed (tick.mjs jobOf isDone), last, every tick, with the command that forgets the job; never while the
//   base has a finding or the ledger cannot be read; a job that waits for its layer-3 first check prints that check line instead,
//   and its report line only after the check's go or stop. While the tick could not read the session's agents (`agentsProblem`) only
//   sync lines print (no land, resume, release, start or test-branch line: each depends on which agents run) and the `next:`
//   header ends `; agents unknown: land nothing until a tick reads them`. A snapshot is offered
//   for release only when its lock is at least an hour old, every live tess names its own folder (`lane-<n>`) and none names
//   this one (plan section 5.7), and the release carries `--expect` with its lock reason, so a folder claimed again since is
//   never freed. Start lines are the tick's startable pieces (tick-queue.mjs: file-disjoint, never clashing). A tess line prints for
//   each fully landed feature that tess has not checked and has no mark or live tess on, while a tess slot is free.
import { SNAPSHOT_LABEL } from '../../git-tidy/lib/lane-slots.mjs';
import { shellWord } from '../../git-tidy/lib/shell-word.mjs';
import { cleanText } from './clean-text.mjs';
import { syncLine, syncSteps } from './tick-sync.mjs';

const MAX_DEV = 3;
const MAX_TESS = 3;
const AGENTS_UNKNOWN_TAIL = '; agents unknown: land nothing until a tick reads them';
const AGENT_ID_CHARS = 7;
const NAMED_TESTS = 3; // test branches offered per tick: each land prints the next tick, which offers the next ones
const MS_PER_HOUR = 60 * 60 * 1000;
// plan section 5.7: a younger snapshot may be one whose tess the boss is starting now, or another session's tess (not on this board)
const MIN_RELEASE_AGE_MS = MS_PER_HOUR;
const TEST_PREFIX = 'test/'; // tess-write's branches (home/agents/tess.md): they land as test branches, never as a dev lane
const DONE = 'done'; // a board agent's state when its turn ended
const TURN_END = 'turn'; // agent-transcript.mjs endedBy of an end_turn; any other end (interrupt, api-error, refusal) is a stop
const VERDICT_LAYER2 = 'layer2'; // lex's check verdict (tick.checks.lanes) that the lane is a layer-2 job's work
const BUSY = 'busy';
const SNAPSHOT_WHY = `${SNAPSHOT_LABEL} `; // lane-slots.mjs: a snapshot claim's busy why is `snapshot <8 of its sha>`
const LAND = 'node ~/.claude/tools/land/land.mjs';
const RELEASE = 'node ~/.claude/tools/git-tidy/git-tidy.mjs lane release';
const START = 'node ~/.claude/tools/board/board.mjs start';
const TICK = 'node ~/.claude/tools/board/board.mjs tick';
const CHECK = 'node ~/.claude/tools/git-tidy/git-tidy.mjs check';
// home/CLAUDE.md and plan section 18 N7: what the boss lands; the line names it, so the rule is in front of the boss at the land
const LAND_IF = 'if its report says done, or partial with safe to land: yes (re-queue its open lines as a piece); a partial with safe to land: no, '
  + 'or a blocked one once answered, goes back to it (SendMessage: its open lines as its whole remaining task)';
// the tick does not know a repository's test command: copied as printed, land runs `<suite>`, which fails, so it lands nothing
const SUITE_PLACEHOLDER = "'<suite>'";
// cleanText reads only `ascii` from a look: these lines keep non-ASCII names as they are and carry no colour
const PLAIN_LOOK = { ascii: false };

const clean = (text) => cleanText(text, PLAIN_LOOK);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const step = (kind, text, command = null) => ({ kind, text, command });
const word = (text) => shellWord(clean(text));
const isTestBranch = (branch) => branch.startsWith(TEST_PREFIX);
const devLanes = (tick) => tick.lanes.filter((lane) => !isTestBranch(lane.branch));
const agentId = (agent) => clean(agent.id).slice(0, AGENT_ID_CHARS);
const landCommand = (tick, branch) => `${LAND} ${word(branch)} --repo ${word(tick.repo)}`;
/** `--job <slug>` when the tick reads two or more jobs: `board start` needs it for an id two plans share. */
const jobFlag = (tick, job) => (tick.jobs.length > 1 ? ` --job ${job.job}` : '');

/** Whether a pool folder is a snapshot claim (tess's detached folder at a sha), not a lane on a branch. */
export const isSnapshot = (slot) => slot.state === BUSY && slot.why.startsWith(SNAPSHOT_WHY);

/**
 * The step for one ready dev lane. A lane started at layer 1 (tick.checks.lanes) is checked by lex before it lands: no verdict on
 * its tip yet is a check line, a `layer2` verdict a hold line, a `land` verdict its land line. A lane with no start line gets its
 * land line: one on the base's tip, or one land rebases, or in an overlap or a stray one that lands with the repository's whole
 * suite as `--test` (home/CLAUDE.md).
 */
function laneStep(tick, lane, facts, isFlagged) {
  const check = tick.checks.lanes[lane.branch];
  if (check?.verdict === null) {
    return step('check', `start lex check on ${clean(lane.branch)} (${facts}): send lex the printed brief`, `${START} --repo ${word(tick.repo)} --check ${word(lane.branch)}`);
  }
  if (check?.verdict === VERDICT_LAYER2) return step('hold', `hold ${clean(lane.branch)}: layer 2, start lex on ${clean(check.job)}: ${clean(check.why)}`);
  if (!isFlagged) return step('land', `land ${clean(lane.branch)} (${facts}) ${LAND_IF}`, landCommand(tick, lane.branch));
  const text = `land ${clean(lane.branch)} last (${facts}; in an overlap or a stray: put the repository's whole test command for <suite>) ${LAND_IF}`;
  return step('land', text, `${landCommand(tick, lane.branch)} --test ${SUITE_PLACEHOLDER}`);
}

/** One step per ready dev lane (laneStep): on the base's tip first, then behind it, and last the lanes in an overlap or a stray. */
function landSteps(tick) {
  const flagged = new Set([...tick.overlaps.flatMap((pair) => [pair.first, pair.second]), ...tick.strays.map((stray) => stray.branch)]);
  const rank = (lane) => (flagged.has(lane.branch) ? 2 : Number(lane.mainMoved));
  return devLanes(tick).filter((lane) => lane.isReady).sort((first, second) => rank(first) - rank(second)).map((lane) => {
    const agent = lane.agent === null ? 'no agent' : `${clean(lane.agent.type)} ${agentId(lane.agent)} done`;
    return laneStep(tick, lane, `${agent}, +${plural(lane.commits, 'commit')}`, flagged.has(lane.branch));
  });
}

/** One layer-3 first-check line per layer-2 job whose pieces all landed and that has no go or stop first check yet. */
function firstCheckSteps(tick) {
  return tick.checks.firstChecks.map((job) => step('check', `start lex layer-3 first check on ${clean(job)}`, `${START} --repo ${word(tick.repo)} --check ${word(job)}`));
}

/**
 * One resume line per dev lane whose agent stopped (its turn ended by an interrupt, an API error or a refusal: no report yet,
 * whatever its commits), or is done but left changes uncommitted or made no commit.
 */
function resumeSteps(tick) {
  const isStopped = (lane) => lane.agent?.state === DONE && lane.agent.endedBy !== TURN_END;
  const isLeftOpen = (lane) => lane.agent?.state === DONE && (lane.changed?.length > 0 || lane.commits === 0);
  return devLanes(tick).filter((lane) => isStopped(lane) || isLeftOpen(lane)).map((lane) => {
    const agent = `${clean(lane.agent.type)} ${agentId(lane.agent)}`;
    if (isStopped(lane)) return step('resume', `resume ${agent} (stopped: ${clean(lane.agent.endedBy ?? 'unknown')}; ${clean(lane.branch)}): SendMessage it to finish and report`);
    const left = lane.changed?.length > 0 ? `~${lane.changed.length} changed` : '+0 commits';
    return step('resume', `resume ${agent} (done; ${clean(lane.branch)} ${left}): SendMessage it to finish and report`);
  });
}

/** One release line per snapshot no tess may still use (see the header), with its lock reason as `--expect`. */
function releaseSteps(tick, nowMs) {
  // a live tess whose name names no folder may be on any snapshot
  if (tick.liveTess.some((tess) => tess.slots.length === 0)) return [];
  const named = new Set(tick.liveTess.flatMap((tess) => tess.slots));
  const isOld = (slot) => slot.lockedAtMs !== null && nowMs - slot.lockedAtMs >= MIN_RELEASE_AGE_MS;
  return tick.folders.filter((slot) => isSnapshot(slot) && isOld(slot) && !named.has(slot.slot)).map((slot) => {
    const hours = Math.floor((nowMs - slot.lockedAtMs) / MS_PER_HOUR);
    const command = `${RELEASE} --repo ${word(tick.repo)} --folder ${word(slot.folder)} --expect ${word(slot.lockReason)}`;
    return step('release', `release ${slot.slot} (${clean(slot.why)}, ${hours} h, no tess on it)`, command);
  });
}

/**
 * One start line per feature whose pieces have all landed and that tess has no verdict on (a checked one, or a must-fix the boss
 * decides on) and no live tess is on, at most the free tess slots, every job in plan order.
 */
function tessSteps(tick) {
  const isReady = (feature) => feature.pieces > 0 && feature.landed === feature.pieces && feature.verdict === null
    && (feature.tessOn === null || tick.liveTess.length === 0);
  const ready = tick.jobs.flatMap((job) => job.features.filter(isReady).map((feature) => ({ job, feature })));
  return ready.slice(0, Math.max(0, MAX_TESS - tick.tessRunning)).map(({ job, feature }) => {
    const text = `start tess on ${clean(feature.id)} (skip if the owner said tess is not needed)`;
    return step('tess', text, `${START} --repo ${word(tick.repo)} --tess ${word(feature.id)} --job ${word(job.job)}`);
  });
}

/** One start line per startable piece, every job in plan order, while fewer than MAX_DEV dev lanes are in flight. */
function startDevSteps(tick) {
  const startable = tick.jobs.flatMap((job) => job.queue.filter((piece) => piece.isStartable).map((piece) => ({ job, piece })));
  return startable.slice(0, Math.max(0, MAX_DEV - devLanes(tick).length)).map(({ job, piece }) => {
    const branch = piece.branch === null ? '' : `, branch ${clean(piece.branch)}`;
    return step('start-dev', `start dev on ${piece.id} (job ${job.job}${branch})`, `${START} --repo ${word(tick.repo)} --piece ${piece.id}${jobFlag(tick, job)}`);
  });
}

/**
 * One land line per test branch tess left: a ready pool lane on `test/*`, then a `test/*` branch with commits and no plan piece
 * or live agent on it (a plan piece's branch lands as that piece); at most NAMED_TESTS. Each lands with `--test '<suite>'`,
 * the repository's whole test command.
 */
function testSteps(tick) {
  const lanes = tick.lanes.filter((lane) => isTestBranch(lane.branch) && lane.isReady).map((lane) => lane.branch);
  const left = tick.tests.filter((test) => test.commits > 0 && test.piece === null && (test.agent === null || test.agent.state === DONE)).map((test) => test.branch);
  return [...lanes, ...left].slice(0, NAMED_TESTS).map((branch) => step(
    'test-branch',
    `land ${clean(branch)} with the repository's whole test command for <suite> if tess passed it (a failing repro gets lex-brainstorm's rounds, then a Fix: piece on its branch)`,
    `${landCommand(tick, branch)} --test ${SUITE_PLACEHOLDER}`,
  ));
}

/**
 * One report line per done job (tick.mjs jobOf isDone), every tick until the boss runs its forget command: the boxes checked before
 * the owner report, and what the boss adds from the agents' reports. A job awaiting its layer-3 first check waits for its go or stop.
 */
function reportSteps(tick) {
  const sync = syncLine(tick);
  const syncPart = sync === null ? '' : `, ${sync}`;
  return tick.jobs.filter((job) => job.isDone && !tick.checks.firstChecks.includes(job.job)).map((job) => {
    const pieces = job.features.reduce((sum, feature) => sum + feature.pieces, 0);
    const checked = job.features.filter((feature) => feature.isChecked).length;
    const text = `report job ${clean(job.job)} to the owner: ${pieces}/${pieces} pieces landed, ${checked}/${job.features.length} features checked by tess, `
      + `base ${clean(tick.main.branch)} with no finding${syncPart}; add from the reports the open questions, follow-ups and what was not run; then forget it`;
    return step('report', text, `${TICK} --repo ${word(tick.repo)} --forget-plan ${word(job.path)}`);
  });
}

/** The `next:` header: what holds the steps back, or how many there are; `nothing to do now` only with none. */
function headerOf(tick, count) {
  const slots = `dev ${devLanes(tick).length}/${MAX_DEV}, tess ${tick.tessRunning}/${MAX_TESS}`;
  const replaces = count === 0 ? '' : `; ${plural(count, 'step')}, these replace every earlier do line`;
  if (tick.main.findings.length > 0) return `next: fix ${clean(tick.main.branch)} first (${CHECK} ${word(tick.repo)}), start no new piece; ${slots}${replaces}`;
  if (tick.ledgerUnreadable !== null) return `next: the land ledger cannot be read, so every land is hidden: land nothing and start no new piece until it reads; ${slots}${replaces}`;
  if (count === 0) return `next: nothing to do now; ${plural(tick.agentsRunning, 'agent')} running (${slots})`;
  return `next: ${plural(count, 'step')} (${slots}; these replace every earlier do line)`;
}

/**
 * The steps to run now, in the order to run them.
 * @param {object} tick tick.mjs tickFacts's result
 * @returns {{ header: string, steps: { kind: 'land'|'check'|'hold'|'resume'|'release'|'tess'|'start-dev'|'test-branch'|'sync'
 *   |'sync-failed'|'report', text: string, command: string|null }[] }} the `next:` line and each step: what it is and why, and the command
 *   to run as printed (null for a step with no command: resume, hold)
 */
export function doSteps(tick) {
  const nowMs = Date.now();
  const isAgentsUnknown = tick.agentsProblem !== null;
  const isStopped = tick.main.findings.length > 0 || tick.ledgerUnreadable !== null;
  const steps = isAgentsUnknown ? syncSteps(tick) : isStopped
    ? [...resumeSteps(tick), ...releaseSteps(tick, nowMs), ...syncSteps(tick)]
    : [...landSteps(tick), ...resumeSteps(tick), ...releaseSteps(tick, nowMs), ...tessSteps(tick),
      ...startDevSteps(tick), ...testSteps(tick), ...syncSteps(tick), ...firstCheckSteps(tick), ...reportSteps(tick)];
  return { header: headerOf(tick, steps.length) + (isAgentsUnknown ? AGENTS_UNKNOWN_TAIL : ''), steps };
}
