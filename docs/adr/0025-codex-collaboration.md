# 0025: Codex works beside Claude through one tool, only on the owner's ask

- Status: superseded in part by [0034](0034-codex-under-claude-helpers.md) (2026-11-29): who starts each Codex pass and
  who weighs it (decisions 3, 8, 14 and 17: dev's Codex entry point and "dev reports at once"); the rest stands. It read:
  accepted. Date: 2026-11-28 (owner answers, re-plan 2 of the same day). Builds on 0022 (dev builds it right without
  tests); keeps the `home/CLAUDE.md` rule "Only when the owner asks in chat: ... or Codex".
- Superseded in part by [0037](0037-workflow-v2.md) (2026-11-29): decisions 5 and 10: important work is a Fix: brief,
  steering text or max's work; no risk, no after-redesign.
- Superseded in part by the owner's no-auto-cleanup rule (2026-12-01): Codex opinion folders are never deleted by age;
  they stay until the owner removes them, so M5 counts them as left unclaimed.

## Context

Codex (OpenAI's coding agent, on the owner's ChatGPT plan) could take load off the Claude subscription. Today it gives only
read-only opinions, through three agent files (`lex-codex`, `dev-codex`, `tess-codex`) that each type their own `codex exec`
command. Three tries showed that typed command drift: one ran a `timeout` command, another returned before Codex ended.
Nothing reads Codex's usage, and past the plan's limit ChatGPT draws on the account's credits automatically, with no switch to
turn that off. In the field (466 runs, two projects), a Codex opinion held each piece 8-12 minutes, about half a median dev
run.

The owner's answers (2026-11-28): Codex only when the owner asks in chat for that job, even where it is installed and ready;
stop at 90% of any usage window and never spend credits; on important work only a read-only opinion, never an edit; tests,
typechecks, repros and probes stay on Claude, and Codex writes tests only when tests are asked for; no Codex opinion holds up
its caller.

## Options

How Codex runs for the agents. Drivers: money safety (never spend credits), works unchanged without Codex, determinism (the
command and checks cannot drift with a model's typing), build and upkeep cost. Quality parity is met by all three through
the same review gate, so it decides nothing here.

| Driver | A: agent-text wrappers as today, extended | B: one tool + thin wrappers | C: OpenAI's Claude Code plugin |
|---|---|---|---|
| money safety | bad: no live usage read; a Haiku would parse logs | good: live server read, fail closed | bad: no usage gate |
| works without Codex | good | good | ok: the plugin loads everywhere |
| determinism | bad: try 1 ran a `timeout` command, try 3 returned before Codex ended | good: one command in code | ok: its own agent rules |
| cost | good: text only | ok: about 600 lines of tool code | good |

How a Codex opinion stops holding up the piece. Drivers: no wait on the critical path, every opinion still reaches a Claude
judge, the boss reads no code and keeps a small context, nothing breaks when a land removes the lane.

| Driver | D: detached run, tess lists and weighs | E: dev reports a path, the boss copies it into a tess brief | F: time-box, wait up to 10 min |
|---|---|---|---|
| no wait | good | good | ok: up to 10 min a piece |
| reaches a judge | ok: the next `codex: yes` tess round, else the final answer | bad: depends on the boss carrying paths across rounds | good while in time, lost after |
| boss context | good: no new boss rule | bad: a new boss rule in a file at its size cap | good |
| lane removed mid-run | good: its own snapshot | bad unless it snapshots too | good: dev still has its lane |

Also declined: running tests on Codex, a Codex edge-probe mode (the sandbox changes results; a Haiku runner costs little); an
automatic Codex opinion on Claude-built work (tess's Codex-first review gives one after the land); a board `codex:` line or
pieces.json field (the briefs already carry risk); parsing Codex session logs for usage (undocumented, stale between runs); a
per-machine switch; a generic AI-provider layer; a stats command.

## Decision

B and D. Codex runs only through `home/tools/codex/codex.mjs`, which reads the live usage, holds the one fixed `codex exec`
command and checks each Codex edit; the agent files stay thin wrappers. Its opinions run detached on their own snapshot.

1. Codex only when the owner asks in chat for that job (`codex: yes` on the brief), even where Codex is installed and ready.
   No per-machine switch: every use needs the ask, and `codex.mjs check` already covers a machine or a teammate without Codex.
2. The stop line is 90% of any ChatGPT usage window; credits are never spent.
3. Important work gets only a read-only Codex opinion (lex's design or opinion, dev's `dev-codex`, tess's `qa-opinion`), each
   beside the Claude step and never in its place; Codex never edits it.
4. Test runs, typechecks, repros and edge probes stay on Claude; Codex reviews, and writes tests only when tests are asked for.
5. Important work is a brief or feature risk not exactly `none` (`unknown` or missing counts), a `Fix:` brief,
   `after-redesign: yes`, any changed steering text (agent files, skills, rules, CLAUDE.md, AGENTS.md, `.claude/`, `.codex/`,
   settings), and max's work.
6. Model and effort: `gpt-6.2-sol` at `max` for every mode, as today's helpers.
7. The usage is read live through the documented `codex app-server` method `account/rateLimits/read`, not from session logs.
   The gate fails closed: ready only when `ordinaryUsageAllowed === true`, no spend control, no reached limit, at least one
   window, and every window under the stop line.
8. With `codex: yes` on a piece that is not important, dev sends every eligible part to Codex, at most 2 at once, and an Opus
   `dev-review` checks each before dev takes it; when no part went to Codex, `dev-codex` gives today's opinion on the finished
   work.
9. With `codex: yes`, one lex pass per job, at any risk (it is read-only): `design` when the job has two or more credible
   options, else `opinion`.
10. No board change and no new pieces.json field: dev reads risk from the brief's `piece:` line, tess from `risk:`.
11. Codex runs with `--ignore-user-config` and without `OPENAI_API_KEY`, `CODEX_API_KEY`, `OPENAI_BASE_URL`, `ANTHROPIC_*` or
    `CLAUDE*` in its environment.
12. Where files overlap with the lean-pass plan, lean-pass lands first.
13. `home/CLAUDE.md` keeps its rule unchanged; what `codex: yes` means lives in the `codex-use` skill and the agent files.
14. A Codex opinion never holds up its caller: dev's runs detached (`codex.mjs run --detach`) and dev reports at once; tess
    weighs finished opinions in its next round (a must-fix needs a repro and is routed like any must-fix); lex's pass and
    tess's qa-opinion run beside their remaining work and are stopped if still running when that work is done. The Opus
    `dev-review` of a Codex-built part stays a wait: it is the quality gate.
15. The detached opinion reads its own snapshot (`git clone --shared --no-checkout` plus `checkout --detach <tip>`), removed
    when the run ends, because a land may remove the lane worktree while Codex still reads it.
16. A running opinion is never waited for: tess lists it as pending, a later `codex: yes` tess round in that repository weighs
    it, and one never weighed is a follow-up in the boss's final answer.
17. `dev-codex` stays dev's one Codex entry point; it now starts the detached run and returns its folder within a minute.

## Consequences

- Good: Codex can never be started by an agent's own choice, never past 90% of a window, and never on per-use billing; the
  command and its checks live in code that tess can read; without `codex: yes` or a usable Codex, everything works as before.
- Good: no opinion adds its 8-12 minutes to a piece; on work that is not important, Codex takes parts, reviews and asked-for
  tests off the Claude subscription.
- Bad: about 600 lines of tool code to keep, on an app-server method marked experimental; if it changes, the gate fails
  closed and Codex is simply not used until the tool follows.
- Bad: a run in flight that crosses the plan's limit would spend credits for its rest (accepted: about 0.15 points a run
  against a 10-point margin); the owner's own Codex use shares the same window.
- Bad: on Codex jobs, a risk-`none` feature gets Codex's review in place of tess's own read, and an important piece may be
  checked before its detached opinion ends (bounded to risk `none` and to jobs the owner asked Codex for, measured below).
- In this repository most work is steering text or `gate`, so Codex gives only opinions here.

## Confirmation

Baseline: the lean-pass baseline over the 7 days before the first `codex: yes` job after the agent texts land; each signal
compares Codex jobs with the rest of the same weeks.

- M1: `dev-review` on Codex parts, pass / fix / redo per part. Reopen (the owner decides whether dev stops sending parts) at
  redo above 30% over 20 parts, or fix plus redo above 50%.
- M2: tess's must-fix rate per feature with a `Built-by: codex` commit, against the rest and the baseline. Reopen at 10 points
  above the baseline over 10 or more features.
- M3: a late must-fix on a feature whose last quick look was a Codex review, of a kind tess's own read would have caught by its
  plan: the owner decides whether tess goes back to its own review on Codex jobs.
- M4: Claude tokens per land on Codex jobs against the rest, and Codex's weekly percent and runs per mode and outcome (the
  runs log). Target: fewer Claude tokens per land at the same M2.
- M5: opinions never weighed (left unclaimed, or lost) per week. Above 1 in 5: add option F's time-box to tess.
- Reverse the first choice if OpenAI ships an official non-interactive usage command with a credits switch, or the
  app-server read disappears (then weigh A with log parsing against B again).

## Sources

- `codex exec --help` (codex-cli 0.172.0, probed): the flags `-m`, `-c`, `--sandbox`, `-C`, `--json`, `-o`,
  `--ignore-user-config`.
- learn.chatgpt.com/docs/agent-approvals-security: what the workspace-write sandbox allows; openai/codex issues #27418 and
  #48717 (a commit fails in a linked worktree).
- codex-rs/exec/src/lib.rs and openai/codex issue #24135: approvals are rejected in exec mode.
- codex-rs/protocol/src/error.rs (tag rust-v0.172.0): the usage-limit error text.
- learn.chatgpt.com/docs/app-server, openai/codex PR #5302, and the installed schema (`codex app-server generate-json-schema`,
  0.172.0): `account/rateLimits/read` and `ordinaryUsageAllowed`; a live read on 2026-11-28 returned
  `ordinaryUsageAllowed: true` and one weekly window at 50%.
- help.openai.com article 12642688 and learn.chatgpt.com/docs/pricing: usage past the plan's limit draws on credits
  automatically.
- learn.chatgpt.com/docs/pricing, help.openai.com articles 11369540 and 20001625: the windows per plan; from December the
  allowance is shared with ChatGPT (one source).
- learn.chatgpt.com/docs/non-interactive-mode and codex-rs exec_events.rs: the `--json` events carry no rate limits.
- Local Codex session logs of 2026-11-28 (read-only): about 40 runs at `gpt-6.2-sol`/`max` moved the weekly window from 44% to
  50%.
- `codex login status` (probed): `Logged in using ChatGPT`, exit 0.
- `claude --help` (probed): `claude --agent <name> -p` runs a session as that agent.
- Field evidence over 466 runs in two projects: dev-codex median 8 and p90 11-12 minutes, against an 18-minute median dev run.
