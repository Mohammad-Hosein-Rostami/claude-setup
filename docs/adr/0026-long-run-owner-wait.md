# 0026: a long-run question waits in place for the owner's answer

- Status: superseded by [0033](0033-remove-long-run.md) (2026-11-29), which removes long-run. It read: accepted.
  Date: 2026-11-29.

## Context

A long-run step that needs the owner ends with `STEP-RESULT: needs-owner: <question>`. Until now that ended the step, and the
run held once nothing else ran (a LangGraph `interrupt`):

- F1: a question ends the step's session, and the answer comes back later as a `resume --answer` start.
- F2: a parallel item's question waits for all its siblings, because the group's join runs only after every item returns.
  While they work, `resume --answer` is refused (the driver is live), and the only way to answer at once is `pause <run>`,
  which ends every sibling's boss mid-work.

The owner chose (plan long-run-control, decisions 5 and 6) that a question waits in place by default, with today's hold as a
job option, and that the wait has no time limit.

## Drivers

1. Siblings and later waits keep working while one unit waits for an answer.
2. The answer reaches the unit that asked, in its own session, without a pause of the run.
3. No answer is lost or applied twice, across a pause, a crash and a restart of the driver.
4. A job that wants the old behaviour can keep it.

## Options

- A. Keep the hold: a question ends the unit, and the run holds when nothing else runs.
- B. Wait in place with no time limit: the unit keeps a question wait in its journal (`ownerWait`) and reads the control
  folder every 5 s; `long-run answer` queues an `answer` message there, and the unit continues its own session with it.
- C. Wait in place with a timeout, then hold.

## Decision

B, with `ownerWait: "hold"` in the job for A. A loses on drivers 1 and 2 (F1, F2). C adds a race: an answer written just as
the timeout fires either starts the unit or is dropped by the hold, depending on which one reads first; and the owner asked for
no limit, like a weekly limit wait. A step with a `next["needs-owner"]` route (or an item whose group has one) keeps the old
outcome, because its question goes to another step, not to the owner.

The wait is a third wait in step.mjs `gate`, before the limit and retry waits, and is cut the same way: a run-level pause parks
it (the journal keeps it, so the next resume enters it again), a stop or a takeover of the unit ends it. A takeover, or a
`resume --answer` on a hold the unit reached during the wait, counts as the answer. A `tell` wakes the unit too.

## Consequences

- Good: one ping per question at once, siblings keep working, the answer continues the same session within 5 s, an old frozen
  run (no `ownerWait` key) waits too, and an older runner ignores the new journal field.
- Bad: the driver keeps the machine from idle sleep while a question waits (a closed lid on battery still sleeps); `pause <run>`
  lets it sleep, and `answer` on a paused run resumes it. A unit that waits holds no semaphore slot, but its driver stays alive.
- Tests that expect the hold must set `ownerWait: "hold"`; without it they would wait forever on the fake clock.
- Reversal: the owner prefers the hold for unattended runs (set `ownerWait: "hold"`, or make it the default in job.mjs).

## Sources

- RESEARCH-long-run-control.md F1 and F2, and plan-long-run-control.md piece lrc-3 (the owner's reports folder, 2026-11-28).
- Code: home/tools/long-run/lib/step.mjs (`gate`, `waitForOwner`), graph.mjs (the join waits for every item).
