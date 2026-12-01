// Purpose: the steps `board tick` ends with (ADR 0056): a `steps:` header, then every possible step, each with its exact command and the
//   facts behind it, worked out from the tick's facts (tick.mjs tickFacts). The steps come in no order the boss must follow: the
//   boss picks which run and when, and reads each fact (a lane's agent and its state, its changes, whether it is behind the base,
//   an overlap, a stray) to judge. The sync steps and the `sync` status line are tick-sync.mjs's. The kinds are concatenated
//   as lane steps (land, check, hold), resume, release, tess, start-dev, sync, layer-3 first check, report: that is grouping, not an order to run.
// Exports: tickSteps(tick) -> { header, steps: { kind, text, command }[] }, isSnapshot(slot), agentText(agent), devLanes(tick),
//   MAX_DEV, MAX_TESS.
// Invariants: pure apart from reading the clock (a snapshot lock's age). Lists facts and commands, never an order. Every name printed
//   goes through clean-text.mjs cleanText, and every word of a command through shellWord. The blocks stay: at MAX_DEV dev lanes no
//   start-dev step prints and at MAX_TESS running tess none for tess; while the base has a finding of its own, or the land ledger
//   cannot be read (it hides every land), only resume, release and sync steps print; while the tick could not read the session's
//   agents (`agentsProblem`) only sync steps print and the header ends `; agents unknown: land nothing until a tick reads them`;
//   a lane claimed on another base gets no land step (land refuses it there). A lane started at layer 1 lands only on lex's `land`
//   verdict for its tip: no verdict is a check step, `layer2` a hold step. A snapshot is offered for release only when its lock
//   is at least an hour old, every live tess names its own folder (`lane-<n>`) and none names this one (plan section 5.7), and
//   the release carries `--expect` with its lock reason, so a folder claimed again since is never freed. A report step prints for
//   every job whose pieces have all landed and that has no open tess mark (tick.mjs jobOf isDone), every tick, with the command
//   that forgets the job; never while the base has a finding or the ledger cannot be read; a job that waits for its layer-3 first
//   check prints that check step instead, and its report step only after the check's go or stop. Docs: docs/adr/0056-board-prints-facts.md.
import { SNAPSHOT_LABEL } from '../../git-tidy/lib/lane-slots.mjs';
import { shellWord } from '../../git-tidy/lib/shell-word.mjs';
import { cleanText } from './clean-text.mjs';
import { syncLine, syncSteps } from './tick-sync.mjs';

/** The dev lanes in flight the board allows: at this many, no start-dev step prints (and `board start` refuses another). */
export const MAX_DEV = 3;
/** The tess agents the board allows at once: at this many, no start-tess step prints (and `board start` refuses another). */
export const MAX_TESS = 3;
const AGENTS_UNKNOWN_TAIL = '; agents unknown: land nothing until a tick reads them';
const AGENT_ID_CHARS = 7;
const SHA_CHARS = 8;
const MS_PER_HOUR = 60 * 60 * 1000;
// plan section 5.7: a younger snapshot may be one whose tess the boss is starting now, or another session's tess (not on this board)
const MIN_RELEASE_AGE_MS = MS_PER_HOUR;
const TEST_PREFIX = 'test/'; // a test branch is no dev lane: the tick names no line for it
const DONE = 'done'; // a board agent's state when its turn ended
const TURN_END = 'turn'; // agent-transcript.mjs endedBy of an end_turn; any other end (interrupt, api-error, refusal) is a stop
const VERDICT_LAYER2 = 'layer2'; // lex's check verdict (tick.checks.lanes) that the lane is a layer-2 job's work
const VERDICT_MUST_FIX = 'must-fix'; // the verdict of tick-marks.mjs VERDICTS that keeps a feature unchecked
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
// cleanText reads only `ascii` from a look: these lines keep non-ASCII names as they are and carry no colour
const PLAIN_LOOK = { ascii: false };

const clean = (text) => cleanText(text, PLAIN_LOOK);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const step = (kind, text, command = null) => ({ kind, text, command });
const word = (text) => shellWord(clean(text));
const isTestBranch = (branch) => branch.startsWith(TEST_PREFIX);
/** The dev lanes of the tick: its lanes but the `test/` branches. */
export const devLanes = (tick) => tick.lanes.filter((lane) => !isTestBranch(lane.branch));
const agentId = (agent) => clean(agent.id).slice(0, AGENT_ID_CHARS);
const landCommand = (tick, branch) => `${LAND} ${word(branch)} --repo ${word(tick.repo)}`;
/** `--job <slug>` when the tick reads two or more jobs: `board start` needs it for an id two plans share. */
const jobFlag = (tick, job) => (tick.jobs.length > 1 ? ` --job ${job.job}` : '');

/** Whether a pool folder is a snapshot claim (tess's detached folder at a sha), not a lane on a branch. */
export const isSnapshot = (slot) => slot.state === BUSY && slot.why.startsWith(SNAPSHOT_WHY);

/**
 * `running`, then `, waiting on <n> background task(s)` while it waits on its own background tasks and `, silent N min` from a
 * minute of silence; `done`; or `stopped (<how>)` when its turn ended by an interrupt, an API error or a refusal (no report).
 */
function agentStateText(agent) {
  if (agent.state === 'run') {
    const waiting = agent.waiting > 0 ? `, waiting on ${plural(agent.waiting, 'background task')}` : '';
    return `running${waiting}${agent.silentMin >= 1 ? `, silent ${agent.silentMin} min` : ''}`;
  }
  return agent.endedBy === TURN_END ? 'done' : `stopped (${clean(agent.endedBy ?? 'unknown')})`;
}

/** A lane's agent as the lane line and the steps print it: `no agent`, or `<type> <id> <state>`. */
export const agentText = (agent) => (agent === null ? 'no agent' : `${clean(agent.type)} ${agentId(agent)} ${agentStateText(agent)}`);

/** `clean`, `~<n> changed`, or `changes ?` when the lane's folder is missing. */
function changesText(changed) {
  if (changed === null) return 'changes ?';
  return changed.length === 0 ? 'clean' : `~${changed.length} changed`;
}

/** The other side of an overlap pair that names `branch`, as a list: empty when the pair does not name it. */
function overlapWith(pair, branch) {
  if (pair.first === branch) return [pair.second];
  return pair.second === branch ? [pair.first] : [];
}

/** The facts a lane's step prints for the boss to judge: its agent, commits, changes, the base, and any overlap or stray. */
function laneFacts(tick, lane) {
  const base = clean(tick.main.branch);
  const overlaps = tick.overlaps.flatMap((pair) => overlapWith(pair, lane.branch)).map(clean);
  const stray = tick.strays.find((entry) => entry.branch === lane.branch);
  return [
    agentText(lane.agent),
    `+${plural(lane.commits, 'commit')}`,
    changesText(lane.changed),
    lane.mainMoved ? `behind ${base} (land rebases it)` : `on ${base}`,
    overlaps.length === 0 ? '' : `overlap with ${overlaps.join(', ')}`,
    stray === undefined ? '' : `stray: ${plural(stray.files.length, 'file')} outside its piece`,
  ].filter((fact) => fact !== '').join(', ');
}

/**
 * The step for one dev lane. A lane started at layer 1 (tick.checks.lanes) is checked by lex before it lands: no verdict on
 * its tip yet is a check step, a `layer2` verdict a hold step, a `land` verdict its land step. A lane with no start line gets its
 * land step.
 */
function laneStep(tick, lane, facts) {
  const check = tick.checks.lanes[lane.branch];
  if (check?.verdict === null) {
    return step('check', `start lex check on ${clean(lane.branch)} (${facts}): send lex the printed brief`, `${START} --repo ${word(tick.repo)} --check ${word(lane.branch)}`);
  }
  if (check?.verdict === VERDICT_LAYER2) return step('hold', `hold ${clean(lane.branch)} (${facts}): lex's check said layer 2 for job ${clean(check.job)}: ${clean(check.why)}`);
  return step('land', `land ${clean(lane.branch)} (${facts}) ${LAND_IF}`, landCommand(tick, lane.branch));
}

/** One step per dev lane with a commit that is not claimed on another base (laneStep), in the tick's lane order. */
function landSteps(tick) {
  const isLandable = (lane) => lane.commits > 0 && (lane.claimedOn === null || lane.claimedOn === tick.main.branch);
  return devLanes(tick).filter(isLandable).map((lane) => laneStep(tick, lane, laneFacts(tick, lane)));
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
 * One start step per feature whose pieces have all landed and that tess has not checked, every job in plan order; none while
 * MAX_TESS tess run. A feature with a must-fix gets the step too, with how many of its lands its tess mark does not hold: the boss
 * judges whether the fix is in. Only a later `done ok` checks it, because a landed commit never clears a must-fix (owner). A feature
 * whose tess mark has no `done` gets the step only while no tess runs (`board start --tess` refuses otherwise), and its text says
 * so: the boss judges whether that tess is gone.
 */
function tessSteps(tick) {
  if (tick.tessRunning >= MAX_TESS) return [];
  const isReady = (feature) => feature.pieces > 0 && feature.landed === feature.pieces && !feature.isChecked
    && (feature.tessOn === null || tick.liveTess.length === 0);
  const noteOf = (feature) => {
    if (feature.verdict === VERDICT_MUST_FIX) return `must-fix on its tess mark, ${feature.landsAfterMark} of its lands after that mark; start once its fix has landed, skip if the owner said tess is not needed`;
    if (feature.tessOn === null) return 'skip if the owner said tess is not needed';
    return `tess mark ${clean(feature.tessOn).slice(0, SHA_CHARS)} has no done and no tess runs; skip if that tess still works or the owner said tess is not needed`;
  };
  return tick.jobs.flatMap((job) => job.features.filter(isReady).map((feature) => {
    const text = `start tess on ${clean(feature.id)} (${noteOf(feature)})`;
    return step('tess', text, `${START} --repo ${word(tick.repo)} --tess ${word(feature.id)} --job ${word(job.job)}`);
  }));
}

/**
 * One start step per startable piece, every job in plan order, with the pieces it shares a file with; none while MAX_DEV dev
 * lanes are in flight.
 */
function startDevSteps(tick) {
  if (devLanes(tick).length >= MAX_DEV) return [];
  return tick.jobs.flatMap((job) => job.queue.filter((piece) => piece.isStartable).map((piece) => {
    const branch = piece.branch === null ? '' : `, branch ${clean(piece.branch)}`;
    const shares = piece.shares.length === 0 ? '' : `, shares files with ${piece.shares.map(clean).join(', ')}`;
    return step('start-dev', `start dev on ${piece.id} (job ${job.job}${branch}${shares})`, `${START} --repo ${word(tick.repo)} --piece ${piece.id}${jobFlag(tick, job)}`);
  }));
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

/** The `steps:` header: what holds the steps back, or how many there are; `none now` only with none. */
function headerOf(tick, count) {
  const slots = `dev ${devLanes(tick).length}/${MAX_DEV}, tess ${tick.tessRunning}/${MAX_TESS}`;
  const replaces = count === 0 ? '' : `; ${plural(count, 'step')}, these replace every earlier step`;
  if (tick.main.findings.length > 0) return `steps: blocked: fix ${clean(tick.main.branch)} first (${CHECK} ${word(tick.repo)}), start no new piece; ${slots}${replaces}`;
  if (tick.ledgerUnreadable !== null) return `steps: blocked: the land ledger cannot be read, so every land is hidden: land nothing and start no new piece until it reads; ${slots}${replaces}`;
  if (count === 0) return `steps: none now; ${plural(tick.agentsRunning, 'agent')} running (${slots})`;
  return `steps: ${plural(count, 'step')} in no order, the boss picks which run and when (${slots}; these replace every earlier step)`;
}

/**
 * Every possible step now, in no order: the boss picks which run and when.
 * @param {object} tick tick.mjs tickFacts's result
 * @returns {{ header: string, steps: { kind: 'land'|'check'|'hold'|'resume'|'release'|'tess'|'start-dev'|'sync'
 *   |'sync-failed'|'report', text: string, command: string|null }[] }} the `steps:` line and each step: what it is and its facts, and
 *   the command to run as printed (null for a step with no command: resume, hold)
 */
export function tickSteps(tick) {
  const nowMs = Date.now();
  const isAgentsUnknown = tick.agentsProblem !== null;
  const isStopped = tick.main.findings.length > 0 || tick.ledgerUnreadable !== null;
  const steps = isAgentsUnknown ? syncSteps(tick) : isStopped
    ? [...resumeSteps(tick), ...releaseSteps(tick, nowMs), ...syncSteps(tick)]
    : [...landSteps(tick), ...resumeSteps(tick), ...releaseSteps(tick, nowMs), ...tessSteps(tick),
      ...startDevSteps(tick), ...syncSteps(tick), ...firstCheckSteps(tick), ...reportSteps(tick)];
  return { header: headerOf(tick, steps.length) + (isAgentsUnknown ? AGENTS_UNKNOWN_TAIL : ''), steps };
}
