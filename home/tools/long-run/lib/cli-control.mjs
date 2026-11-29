// Purpose: the commands that steer a run (spec 7.8, 19.2): `pause` and `stop` (a run, one step, or each unfinished item of a
//   parallel group), `takeover` (continue a step by hand), `tell` (send a running or waiting step, or each unfinished item of a
//   group, a message; `--now` ends its boss at its next tool use), `answer` (reply
//   to the question a step or item waits on, asked with `ask`, or that a held one asked; to a step that waits for approval it
//   is a change request), `approve` (let a step that waits for approval after its `done` finish) and `ask` (run inside a
//   step: a question for the owner that does not stop it).
// Exports: TAKEOVER_WAIT_MS, pauseOrStop, takeoverCommand, tellCommand, askCommand, answerCommand, approveCommand.
// Invariants: a live driver is steered only through control files; a run with no live driver is changed only in its own records
//   (driver.json status, the step journal), so nothing restarts it by itself after a stop; takeover prints the session id every
//   time (a `-p` session is never in the interactive picker) and only once the child is gone, so two writers never share a transcript;
//   `answer` to a unit that waits on its question or has open asks queues one `answer` message quoting them all (a wait reads
//   it within 5 s, a working boss after a tool call; a run with no live driver is resumed), then removes those asks; otherwise
//   it resumes only a run held on that unit's question (else `resume --answer` would drop the reply on a run that is not
//   held); `approve` queues one `approve` message only while the step waits for approval (a wait takes it within 5 s; a run
//   with no live driver is resumed); `ask` and its event never put the question in an event or a ping.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findUnit } from './job.mjs';
import { queueTell, requestControl, takeoverLines } from './control.mjs';
import { HOOK_OK, openAsks, questionLine, removeAsks, writeAsk } from './inbox.mjs';
import { recordEvent } from './events.mjs';
import { driverAlive, readJournal, readJson, readRunJob, writeJournal, writeJson } from './run-store.mjs';
import { NotFound, Refusal, UsageError, openRun } from './cli-common.mjs';
import { resumeCommand } from './cli-run.mjs';
import { runState } from './view.mjs';

/** How long `takeover` waits for the step's child to end (the graceful end takes up to 20 s). */
export const TAKEOVER_WAIT_MS = 60 * 1000;
const WAIT_SLICE_MS = 500;
const ENDED = new Set(['done', 'abandoned']);
// The text of an `approve` message: queueTell refuses an empty one, and no session reads it (step.mjs gate takes it).
const APPROVAL_MESSAGE = 'approved';

function unitOf(paths, stepId, { allowGroup }) {
  const unit = findUnit(readRunJob(paths), stepId);
  if (!unit) throw new NotFound(`no step ${stepId} in run ${paths.runId}`);
  if (unit.kind === 'group' && !allowGroup) throw new UsageError(`${stepId} is a parallel group: name one of its items`);
  return unit;
}

/**
 * The units a `pause`, `stop` or `tell` of `id` acts on: the step or item itself, or each item of a parallel group that is not
 * done, in job order.
 * @returns {string[]} unit ids, never empty.
 * @throws {NotFound} for an id that is not in the run's job; {Refusal} for a group whose items are all done.
 */
function targetsOf(paths, id) {
  const unit = unitOf(paths, id, { allowGroup: true });
  if (unit.kind !== 'group') return [id];
  const unfinished = unit.items.map((item) => item.id).filter((itemId) => readJournal(paths, itemId)?.final?.status !== 'done');
  if (unfinished.length === 0) throw new Refusal(`every item of group ${id} is done`);
  return unfinished;
}

/**
 * `pause` / `stop <run> [<step>]`; a group id acts on each of its unfinished items (targetsOf), one line each.
 * @param {'pause' | 'stop'} kind
 */
export function pauseOrStop(kind, { runId, stepId, root, write }) {
  const paths = openRun(root, runId);
  const targets = stepId ? targetsOf(paths, stepId) : [null];
  if (driverAlive(paths)) {
    for (const unitId of targets) {
      requestControl(paths, kind, unitId);
      write(`asked the driver to ${kind} ${unitId ? `step ${unitId}` : 'every boss'} of ${runId}; it ends the session within about 20 s`);
    }
    return;
  }
  const state = runState(paths);
  if (stepId) throw new Refusal(`run ${runId} is ${state}, no driver runs; nothing to ${kind} in step ${stepId}`);
  if (ENDED.has(state)) throw new Refusal(`run ${runId} is ${state}`);
  const driver = readJson(paths.driver) ?? {};
  const status = kind === 'stop' ? 'stopped' : 'paused';
  writeJson(paths.driver, { ...driver, status, live: {} });
  recordEvent(paths, { event: kind === 'stop' ? 'run-stopped' : 'paused', detail: `marked ${status}; no driver ran` });
  write(`run ${runId} marked ${status} (no driver ran); long-run resume ${runId} continues it`);
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function waitTakenOver(paths, stepId) {
  const deadline = Date.now() + TAKEOVER_WAIT_MS;
  while (Date.now() < deadline) {
    const journal = readJournal(paths, stepId);
    if (journal?.final?.status === 'taken-over' && !journal.running) return journal;
    await sleep(WAIT_SLICE_MS);
  }
  throw new Refusal(`step ${stepId} did not end within ${TAKEOVER_WAIT_MS / 1000} s; try takeover again`);
}

/** `takeover <run> <step>`: pause the step, wait until its child is gone, print the lines that open its session by hand. */
export async function takeoverCommand({ runId, stepId, root, write, platform = process.platform }) {
  const paths = openRun(root, runId);
  if (!stepId) throw new UsageError('takeover needs a step');
  const unit = unitOf(paths, stepId, { allowGroup: false });
  let journal = readJournal(paths, stepId);
  if (!journal?.sessionId) throw new Refusal(`step ${stepId} has no session yet; nothing to take over`);
  if (journal.final?.status === 'done') throw new Refusal(`step ${stepId} is done; use rerun --from to do it again`);
  if (driverAlive(paths) && readJson(paths.driver)?.live?.[stepId]) {
    requestControl(paths, 'takeover', stepId);
    write(`asked the driver to hand over step ${stepId}; waiting for its session to end ...`);
    journal = await waitTakenOver(paths, stepId);
  } else {
    // No driver: a held step shows taken-over; a step cut off mid-start (stale run) keeps no final, so resume continues it at once.
    const final = journal.final ? { status: 'taken-over', reason: 'taken over by the owner' } : null;
    journal = { ...journal, last: 'taken-over', running: false, final };
    writeJournal(paths, stepId, journal);
  }
  recordEvent(paths, { event: 'taken-over', step: stepId, detail: `session ${journal.sessionId}` });
  const run = readJson(paths.run);
  write(platform === 'win32' ? 'Paste this into PowerShell:' : 'Paste these into a terminal:');
  for (const line of takeoverLines({ account: run.account, folder: journal.folder, sessionId: journal.sessionId, model: unit.model, platform })) write(line);
  write(`When you quit that session: long-run resume ${runId} (the boss checks what you did and finishes the step).`);
}

/** Whether the message hook has run in a step session of this run (its first call makes `control/hook-ok`). */
const hookRan = (paths) => existsSync(join(paths.control, HOOK_OK));

/** The line `tell` prints for one unit while a driver runs; `running`: its boss runs now (not a wait). */
function toldLine(unitId, { running, now }) {
  if (!running) return `queued; step ${unitId} gets it at its next start`;
  if (now) return `queued; step ${unitId} ends at its next tool use (its running agents too) and continues with it (at most 2 min)`;
  return `queued; step ${unitId} reads it after its next tool call (its running agents at theirs), or at its next start`;
}

/**
 * `tell <run> <step> "<message>" [--now]` / `--message-file <f>` (spec 19.2): a running boss and its agents read the message
 * after their next tool call (the message hook); `--now` ends the boss at its next tool use instead, and it continues with it.
 * A group id queues the message for each of its unfinished items (targetsOf), one line each.
 */
export async function tellCommand({ runId, stepId, positional, flags, env, root, write }) {
  const paths = openRun(root, runId);
  if (!stepId) throw new UsageError('tell needs a step and a message');
  const targets = targetsOf(paths, stepId);
  const message = flags['message-file'] ? readFileSync(flags['message-file'], 'utf8') : positional.join(' ');
  const state = runState(paths);
  const stepDone = targets.some((unitId) => readJournal(paths, unitId)?.final?.status === 'done'); // only a step: targetsOf leaves out done items
  if (stepDone || ENDED.has(state)) throw new Refusal(`step ${stepId} is done; use rerun --from ${stepId}`);
  const now = flags.now === true;
  // A waiting step has a live entry too, but no boss to read the message: it gets it when it starts.
  const live = driverAlive(paths) ? readJson(paths.driver)?.live ?? {} : null;
  const hookOk = hookRan(paths);
  for (const unitId of targets) {
    queueTell(paths, unitId, message, { now });
    recordEvent(paths, { event: 'told', step: unitId, detail: 'owner message queued' });
    if (!live) continue;
    const running = live[unitId]?.state === 'running';
    write(toldLine(unitId, { running, now }));
    if (running && !now && !hookOk) write(`the message hook has not run in this run yet; long-run tell --now ${runId} ${unitId} "..." ends ${unitId} at its next tool use instead`);
  }
  if (live) return;
  write(`queued; resuming run ${runId} so ${targets.length === 1 ? `step ${targets[0]} gets` : `items ${targets.join(', ')} get`} it`);
  await resumeCommand({ runId, flags: { foreground: flags.foreground }, env, root, write });
}

/**
 * `ask "<question>"` / `--message-file <f>`, run inside a step (its child env names the run and the step, step-start.mjs): writes
 * the question for the owner and returns at once, so the step works on; the owner's `answer` reaches its boss after one of its
 * tool calls (the message hook), and the driver pings the owner (never with the question).
 * @throws {UsageError} outside a step, or with no question; {NotFound} for a run or step that is not there.
 */
export function askCommand({ positional, flags, env, root, write }) {
  const { LONG_RUN_ID: runId, LONG_RUN_STEP: stepId } = env;
  if (!runId || !stepId) throw new UsageError('ask runs inside a long-run step only');
  const paths = openRun(root, runId);
  unitOf(paths, stepId, { allowGroup: false });
  const question = questionLine(flags['message-file'] ? readFileSync(flags['message-file'], 'utf8') : positional.join(' '));
  if (!question) throw new UsageError('ask needs a question: one line after ask, or --message-file <f>');
  writeAsk(paths.control, stepId, question);
  recordEvent(paths, { event: 'asked', step: stepId, detail: `question waiting: long-run status ${runId}` });
  write('asked; keep working on what does not depend on it; the answer arrives as a note after one of your tool calls');
}

/** Whether the open hold is a question of this step, or of this item in its group's hold. */
function asksOwner(hold, unit) {
  if (!hold) return false;
  if (unit.kind === 'item') return (hold.items ?? []).some((one) => one.id === unit.id && one.status === 'needs-owner');
  return hold.stepId === unit.id && hold.status === 'needs-owner';
}

/**
 * `answer <run> <step|item> "<text>"` / `--message-file <f>`: the owner's answer to the question of a step or item. A unit that
 * waits on its question (journal `ownerWait`) or asked with `ask` gets it as one `answer` message quoting its questions (cut to
 * QUESTION_MAX_BYTES by queueTell), its asks are removed, and a run with no live driver is resumed; a run held on the unit's
 * question is resumed with `resume --answer` (plus `--item` for an item). To a step that waits for approval (ownerWait kind
 * `approve`) the answer is the owner's change request: the step starts again with it (step.mjs gate).
 * @throws {UsageError} with no step, no text, or a group id; {NotFound} for an unknown step; {Refusal} when that unit has no open
 *   question; and whatever resumeCommand throws.
 */
export async function answerCommand({ runId, stepId, positional, flags, env, root, write }) {
  const paths = openRun(root, runId);
  if (!stepId) throw new UsageError('answer needs a step and the answer');
  const unit = unitOf(paths, stepId, { allowGroup: true });
  if (unit.kind === 'group') throw new UsageError(`${stepId} is a parallel group: name the item that asked`);
  const text = (flags['message-file'] ? readFileSync(flags['message-file'], 'utf8') : positional.join(' ')).trim();
  if (!text) throw new UsageError('answer needs the answer: a text after the step, or --message-file <f>');
  const journal = readJournal(paths, stepId);
  const waits = Boolean(journal?.ownerWait) && !journal.final;
  // An ask left after the unit's final (its final removes them) is no open question.
  const asks = journal?.final ? [] : openAsks(paths.control, stepId);
  if (waits || asks.length > 0) {
    // One answer covers the question the unit waits on and every question it asked while it worked.
    const questions = [...(waits ? [journal.ownerWait.question] : []), ...asks.map((one) => one.question)].filter(Boolean);
    queueTell(paths, stepId, text, { kind: 'answer', question: questions.length > 0 ? questions.join('; ') : null });
    removeAsks(asks.map((one) => one.file)); // after the answer is queued, so a crash between the two loses no question
    recordEvent(paths, { event: 'answered', step: stepId, detail: 'owner answer queued' });
    if (driverAlive(paths)) {
      write(waits ? `answered; step ${stepId} continues within 5 s` : `answered; step ${stepId} reads it after its next tool call, or at its next start`);
      return;
    }
    write(`answered; resuming run ${runId} so step ${stepId} continues`);
    await resumeCommand({ runId, flags: { foreground: flags.foreground }, env, root, write });
    return;
  }
  const driver = readJson(paths.driver);
  if (driver?.status !== 'held' || !asksOwner(driver.hold, unit)) throw new Refusal(`step ${stepId} has no open question; use tell to send it a message`);
  const item = unit.kind === 'item' ? stepId : undefined;
  await resumeCommand({ runId, flags: { answer: text, item, foreground: flags.foreground }, env, root, write });
}

/**
 * `approve <run> <step>`: the owner's approval of a step that waits for it after its `done` (job `approve: true`). Queues one
 * `approve` message, which the wait takes within 5 s, and the step is done; a run with no live driver is resumed. A change
 * request instead is `answer` (or `tell`).
 * @throws {UsageError} with no step, or a group id; {NotFound} for an unknown step; {Refusal} when the step does not wait for
 *   approval (it still runs, was approved already, or has no gate); and whatever resumeCommand throws.
 */
export async function approveCommand({ runId, stepId, flags, env, root, write }) {
  const paths = openRun(root, runId);
  if (!stepId) throw new UsageError('approve needs a step');
  unitOf(paths, stepId, { allowGroup: false });
  const journal = readJournal(paths, stepId);
  if (journal?.ownerWait?.kind !== 'approve' || journal.final) throw new Refusal(`step ${stepId} does not wait for approval`);
  queueTell(paths, stepId, APPROVAL_MESSAGE, { kind: 'approve' });
  recordEvent(paths, { event: 'approved', step: stepId, detail: 'owner approval queued' });
  if (driverAlive(paths)) {
    write(`approved; step ${stepId} is done within 5 s`);
    return;
  }
  write(`approved; resuming run ${runId} so step ${stepId} is done`);
  await resumeCommand({ runId, flags: { foreground: flags.foreground }, env, root, write });
}
