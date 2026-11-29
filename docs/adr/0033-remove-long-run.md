# 0033: remove the long-run tool

- Status: accepted. Date: 2026-11-29. Supersedes 0006, 0007, 0015, 0026, 0027 and 0028.

## Context

- The owner's words on 2026-11-29: "LangGraph is not useful ... if we focus on our own setup and agent management we can
  achieve better results ... for now remove it fully; we will decide in the future to replace it or not."
- The PC's last run was stopped on the owner's order.
- The agent tree (ADR 0032, plan agent-tree) is where the effort goes.

## Decision

- Remove `home/tools/long-run/` (the LangGraph.js driver with SQLite checkpoints, the CLI, the view page, notify, schedule,
  autostart and the inbox hook) and `home/skills/long-run/`.
- Remove their tests, the e2e scenario E9 and the harness parts only E9 used (`--real-home` and the long-run state), and the
  install line (`TOOLS_WITH_DEPS`).
- Long unattended work, if any, runs as a normal boss session that manages agents. Whether to replace long-run is a later
  decision.

## What stays, and why

- `process-tree.mjs` and `isPidAlive` moved to `home/tools/land/process-tree.mjs`: land, board, codex and the e2e runner use
  them.
- The usage-limit regex moved into `tests/e2e/lib/stream.mjs`, its only user.
- The quiet note tools of `tests/clean-env.mjs` stay: the e2e harness and E11 rely on them for every `claude` child.
- The Node floor stays at 22.15: `tests/install-node-floor.test.mjs` pins it, the setup is checked on it, and nothing asks for
  a lower one.
- The shared modules long-run used all have other users:
  - account (`private-fs`, `claude-child`, `claude-call`, `usage`);
  - disk-free (`lock-file`, `live-sessions`);
  - hooks (`limits-store`, `session-lock`);
  - git-tidy.
- `~/.claude/state/account/usage.jsonl` is shared and stays.
- ADRs 0001, 0003 and 0010 cite long-run as history and stay as they are.

## Machines

The leftovers (run state, launchd or Task Scheduler entries, the ntfy config, `node_modules`, run branches) are removed on each
machine only after the owner confirms that machine's list (plan agent-tree, step M1).

## Bring it back

- `git log -1 --format=%H --diff-filter=D -- home/tools/long-run/long-run.mjs` names the commit that deleted it.
- `git checkout <sha>^ -- home/tools/long-run home/skills/long-run`, and the tests `git show --stat <sha>` lists.
- Then add `long-run` back to `TOOLS_WITH_DEPS` and run `scripts/install.sh`.

## Consequences

- Good: about 80 files and the LangGraph/SQLite dependency tree are gone, and there is one way to run work: the boss.
- Bad: no runner survives a reboot on its own. After a reboot the owner resumes the boss session (`claude -c`), and the
  board's tick picks up the job.
