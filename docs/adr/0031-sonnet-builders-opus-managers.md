# 0031: Sonnet builds, the Opus leads manage and build what is risky or undecided

- Status: superseded by [0037](0037-workflow-v2.md) (2026-11-29): main agents build nothing but a polish, every builder
  stays on its Sonnet pin, no O1-O4. It read: accepted. Date: 2026-11-29. Owner decisions of 2026-11-29 (plan
  agent-roles, Decisions 1-6). Supersedes 0030 F1 (the long-or-wide line) and the owner's 2026-11-22 rule that code
  writers stay on Opus. Narrows 0002: dev may no longer write any part itself; it builds glue, shared-file edits,
  trivial pieces and Opus parts when cheaper. Amended 2026-11-29 (owner): an O1 part whose exact new text is given goes
  to Sonnet (Decision, "O1 exact text").

## Context

The numbers come from subagent runs of 2026-11-26 to 2026-11-29 and from the web facts on Sonnet 5.5.

- Opus did 96.8 % of the spend of 1915 subagent runs.
- dev's own spend was $1368, against $313 in its helpers.
- A piece of 100-300 changed lines cost a median $3.16 when dev built it alone and $6.39 with helpers. Helpers were picked for
  harder work, and most of them ran on Opus, so this shows handing off with no cheaper model.
- A Sonnet part line cost $0.25 per 100 changed lines, against $1.19 for dev's own.
- Sonnet 5.5 at `high` scores about like Opus at `low` to `medium`, at half the price per token. So Sonnet is cheaper where a
  good brief and a check settle the quality, not at equal raw quality.

## Options

- A. Sonnet builds every part under an Opus manager, unless one of four checkable lines O1-O4 sends the part to Opus.
- B. The boss runs dev on Sonnet. It loses: no Opus check before the land, and the board has no per-piece model field.
- C. An Opus advisor for a Sonnet executor. It loses: there are no 5.5 numbers, and it is session-wide.

## Decision

Option A. The Opus leads (lex, dev, tess, max) manage. dev briefs from the plan, reads every helper's diff, corrects a miss once
and takes over on a second. Sonnet 5.5 at `high` builds every part unless one of these holds, and then Opus builds it:

- O1 risk: a gate, security, data, money or concurrency file, or a change to auth, secrets, stored data, locks, parallel runs or
  the setup's own checks.
- O2 open design: a decision neither the plan nor dev made.
- O3 demand: judgement work over about 300 changed lines or 5 files that does not split, or text whose mistakes are costly.
- O4 repeat miss: a Sonnet run missed the same gap twice, or asked the same question twice.

O1 exact text (owner, 2026-11-29): an O1 part whose exact new text is given (the plan's wording or an exact edit list), with
no judgement left, goes to a Sonnet `dev-part`. dev then reads its diff line by line against that text and runs the risk
tool. dev still writes such a part itself under about 15 changed lines, and O1 work that needs judgement stays on Opus.
Why: most gate pieces of 2026-11-29 were short agent-text edits whose wording the plan already gave, and dev built them
itself on Opus; typing given text needs no Opus, and checking it does.

The UI builders `dev-ui` and `dev-pixel` run on Sonnet by the same lines. Every pixel check (`pixel-qa`'s numeric gate,
`ui-check`, the matrix widths) and the effort stay as they were.

## Consequences

- The manager reads more diffs and builds less.
- In this repo most parts are gate: those with their exact text given go to Sonnet, the rest stay on Opus.
- The builder of each land comes from the `Co-Authored-By:` line Claude Code already writes. Line C7 of
  `scripts/agent-usage.mjs` compares the must-fix rate per builder.

## Confirmation

After 10 Sonnet-built lands (C7 `sonnet <n> lands`, summed over the repos where work ran, with `--since` the land of ar-2):
Sonnet's must-fix rate within 5 points of Opus's in the same risk group, and no bug the owner found traced to a Sonnet part.
Else lex narrows the rule (a part kind moves to Opus).

## Sources

- plan-agent-roles.md and detail-report-agent-roles.md (sections 3.1-3.4 for the numbers, section 16 for the web sources), kept
  outside the repo.
- Web: the Sonnet 5.5 launch post, the Sonnet 5.5 prompting guide, the Anthropic page "Optimizing for cost and intelligence",
  the Artificial Analysis comparison of Opus 5.5 and Sonnet 5.5, and the Claude Code docs on sub-agents and the advisor.
