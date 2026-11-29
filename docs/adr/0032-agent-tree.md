# 0032: keep the agent tree in a local store, and show it on a separate page

- Status: accepted. Date: 2026-11-29. Owner decisions of 2026-11-29 (plan agent-tree): one async history hook at each agent's
  end and each session's end, keep every finished node, and a page that is temporary and goes alone. The rest are defaults,
  unconfirmed: each agent's own transcript as the only source of its node, no command for agents to write events, the page in
  its own folder, and the privacy field list.

## Context

Claude Code writes one transcript per agent, and only that agent's run writes it. The transcript holds the agent's brief, its
messages, the agents it started and how it ended. Claude Code deletes it after 30 days (`cleanupPeriodDays`). One fact is in
no transcript: the manager's decision on a child's report.

The drivers:

1. It shows the tree with its messages and decisions.
2. All of it stays on this machine.
3. Nothing blocks a session: at most one async hook, no blocking hook.
4. It runs on macOS and Windows with Node alone.
5. The history outlives the 30-day cleanup, and outlives the page.
6. Little to maintain, and a format change shows.

## Options

- A, the simplest: copy each agent's transcript into its own store file (`agent-tree`), filled by an async hook, plus a small
  separate page (`agent-page`) that can be deleted alone.
- B: hooks into a ready-made dashboard (disler's, Langfuse, Phoenix).
- C: Claude Code's OpenTelemetry traces into a local collector and Jaeger.

| Driver | A store + separate small page | B hooks + dashboard | C OTel traces |
|---|---|---|---|
| tree with messages and decisions | good | bad (no tool shows SendMessage) | bad (beta spans, no message content) |
| nothing leaves the machine | good | ok (an API key for disler's; Langfuse telemetry default unconfirmed) | good with a local endpoint |
| nothing blocks a session | good (async hook, detached sync) | bad (a hook per event in every session, posting over HTTP) | good (env only) |
| macOS + Windows, Node only | good | bad (uv, Bun, Python or Docker; Windows unconfirmed) | bad (Docker) |
| outlives the cleanup and the page | good (store apart from the page) | ok (own database) | ok (collector storage) |
| maintenance | ok (an internal format; unknown records are counted and shown) | bad (big stacks) | ok (beta may change) |

## Decision

Option A. B loses on the tree view, the hooks and the platforms; C loses on content and setup.

- Store: `~/.claude/state/agent-tree/v1/<key>/<session>/<author>.jsonl`, one file per transcript (author `main` or the agent id),
  filled only from that transcript. Beside it: `<session>.json` (how far each transcript was read), `<session>.lock`, and
  `last-sync.json` at the root. A pass reads without the lock, then compares and appends under the lock; event ids are
  deterministic and readers keep the last line of an id.
- Events: `self`, `start`, `started`, `send`, `sent`, `receive`, `owner`, `notice`, `stop`, `stopped`, `decision`, `report` and
  `usage`. The decision comes from one line a manager writes: `tree: <agent id> accept|send-back|take-over|drop: <why>`.
- Privacy: the store keeps briefs, messages, reports, decisions, states, models, efforts, tokens and times. It keeps no tool
  output, no Bash command and no file content. Text passes a redaction of six known secret shapes (best effort). Files are 0600
  in 0700 folders, no link is followed, and nothing leaves the machine.
- Retention: every finished node is kept; nothing is pruned. Measured: about 40 MB a month (unconfirmed).
- Agents write no events by command: a tool call per event costs context in every layer, an agent forgets it, and the
  transcript already holds the same facts.

The long form of the layout, the event fields, the caps and the redaction shapes is in
[the agent-tree README](../../home/tools/agent-tree/README.md).

Assumption: the transcript layout stays close to that of Claude Code 2.1.330 (internal, not a contract; unconfirmed).

## Consequences

- Good: no blocking hook, no dependency, the full history. The page goes in one piece and the store stays.
- Bad: the reader follows an undocumented format. The history of a session lags until its next hook run or page sync.

## Confirmation

- Once the page exists, it shows this session's tree with lex, dev and tess and their helpers, and their messages match the
  transcripts' SendMessage counts.
- Reversal signal: after a Claude Code update the unknown-record count goes over 5 % of lines, or Claude Code ships a documented
  agent-event export with messages. Either one opens a new ADR.

## Sources

- plan-agent-tree.md (Decisions 1-6, the state design, the threat at-store) and detail-agent-tree-research.md (sections 1-2, 4
  and 6), kept outside the repo.
