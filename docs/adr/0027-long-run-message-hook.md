# 0027: a long-run step reads the owner's messages through a hook

- Status: superseded by [0033](0033-remove-long-run.md) (2026-11-29), which removes long-run. It read: accepted.
  Date: 2026-11-29.

## Context

`long-run tell <run> <step> "..."` queues a message for a running step. Until now the only way it reached the step was the
next start: the driver ended the boss at its next safe point (the end of a tool use, at most 120 s) and resumed the same
session with the message first in the prompt. A safe point includes a subagent's tool result, so ending the boss also ended
every agent it was running, and their work in flight had to start again.

Every step child runs with background tasks off (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`), so a boss that runs agents is
blocked in its Agent call until they return. A channel to the boss alone would reach it only after its agents finish.

The owner chose (plan long-run-control, decisions 3 and 14) a `tell` that does not stop the step's agents, through a
step-only, non-blocking message hook.

## Drivers

1. A message reaches the boss and its running agents while they work, without ending any of them.
2. Each session gets a message once; a message is never lost, only late.
3. Nothing changes in the owner's own sessions, and a tool call is never blocked or broken.
4. It works with what `claude -p` 2.1.330 has, with no paid probe first.

## Options

- A. Today's end at a safe point: simple and proven, but it ends every running agent of the step (driver 1).
- B. A PostToolUse hook that only the step's child runs: after each tool call of the boss or of an agent, it puts the unread
  messages into that session as `additionalContext`, each session once.
- C. A streaming boss with stdin left open (`--input-format stream-json`): it needs a paid probe and changes how a step ends.
- D. End the boss only when none of its agents is open: it still ends the boss, and the open-agent check races a new Agent call,
  because safe points include subagent lines.

## Decision

B. The driver writes `<run>/hooks.json` at each start and every step child gets `--settings <that file>` (a file, never inline
JSON, because claude.cmd on Windows quotes every argument through a shell) and `LONG_RUN_DIR`. The hook
(`home/tools/long-run/inbox-hook.mjs`) reads `<run>/control/` only:

- The session key is `boss`, or `agent-<agent_id>` inside a subagent (only a subagent's hook input has `agent_id`).
- A delivery is a marker `<message>.to-<key>` made with `wx`: of two hook calls racing for one message, exactly one prints it.
- The boss gets `tell` and `answer` messages; an agent only a `tell` the boss has not read yet.
- The context stays at or under 9,000 characters (Claude Code caps it at 10,000); what does not fit waits for the next call.
- One 5 s deadline (the hook timeout is 10 s); every error prints nothing and exits 0. It imports no zod and no run store.

The next start puts only the unread messages in the prompt (all of them when the session starts fresh), and a unit's final
removes the read ones. Resume clears only pause, stop and takeover files, so markers and `hook-ok` survive it. A `tell-read`
event records each message the boss read.

A loses on driver 1, C on driver 4, and D on drivers 1 and 2. The fallbacks that keep B correct when the hook never runs (the
settings file is ignored, a project sets `disableAllHooks`, or the hook does not reach the model in `-p`) come with the next
piece: a start that ends with an unread message continues with it, and `tell --now` keeps today's end at a safe point. Until
then the driver still ends a told boss at its next safe point, as before; a boss that read the message through the hook first
just restarts once more.

## Consequences

- Good: a message reaches the working sessions after their next tool call, without ending them; an older runner ignores the
  new marker files and `hook-ok`; a run started before this change works as before until its driver restarts.
- Bad: one `node` start per tool call, in long-run steps only. A subagent may act on a message meant for its lead; its text says
  to apply it to its own task only. A hook killed by an outside SIGKILL between its claim and its print loses that delivery for
  that session (its own deadline releases its claims). Each message stays in the session's context until the next fresh start.
- Unconfirmed (no paid run, owner decision 4): that a `--settings` PostToolUse hook runs in a `-p` child and its context reaches
  the model (each half is seen in local 2.1.330 transcripts, not both together), that `agent_id` is present only inside
  subagents, and that `--settings` hooks are added beside the user's hooks. `control/hook-ok` shows whether the hook ran.
- Reversal: the first real run shows no `tell-read` event and no `hook-ok`; then deliver through the fallbacks only.

## Sources

- RESEARCH-long-run-control.md and plan-long-run-control.md piece lrc-4, Contract facts and Unconfirmed U1-U4 (the owner's
  reports folder, 2026-11-28).
- Code: home/tools/long-run/inbox-hook.mjs, lib/inbox.mjs, lib/control.mjs (`takeTells`, `dropRead`, `clearControl`),
  lib/driver.mjs (`hooks.json`, `tell-read`).
