# 0034: Codex at layer 4, each Codex agent under its Claude helper

- Status: accepted. Date: 2026-11-29. Owner decision of 2026-11-29 (plan codex-layer4, Decisions 1 and 2).
  Supersedes in part 0025 (decisions 3, 8, 14 and 17: who starts each Codex pass, and dev now waits for its second-opinion's
  Claude read while Codex's opinion still runs detached). Builds on 0031 (Sonnet builders, Opus managers: unchanged).

## Context

- The owner's rule: "lex or dev or tess or max can only access codex through a claude helper". And: "for the jobs that we
  decided to use codex as well we will put a claude helper agent on top of it".
- Today lex, dev and tess start the Codex wrappers and run `codex.mjs check` themselves; dev-part and tess-write run
  `codex.mjs` themselves.
- Claude Code nests three layers of agents below the boss (K1), and an agent at the last depth can wait on a background
  command (K2).
- Field data (research section 2): a wrapper paused before Codex ended in 476 of 481 runs, added its own lines to Codex's
  reply in 53, and most Codex points were taken when weighed.

## Options

Drivers:
- D1: the owner's tree. Every Codex use is a layer-4 node under the Claude helper that does the same job. No main agent
  touches Codex.
- D2: simple and readable. One place per rule, little repeated text.
- D3: Haiku reliability. Short, specific instructions per run.
- D4: churn. Names the owner and the history know, and the tests and docs that use them.

Layer 4, the Codex agents:

| Driver | X: family agents (`lex-codex`, `dev-codex`, `tess-codex`) with their family's modes, plus `max-codex` | Y: one Codex agent for all eight modes | Z: one Codex agent per job (`codex-opinion`, `codex-build`, `codex-write`, `codex-review`) |
|---|---|---|---|
| D1 | ok | ok | good |
| D2 | ok | good | ok |
| D3 | good | ok | good |
| D4 | good | bad | bad |

Also declined: no wrapper, where the Claude helper runs `codex.mjs` itself. The owner asked for Codex agents at layer 4,
and the agent tree would show no node for Codex.

Layer 3, the opinion helper: one shared `second-opinion` against four per-main helpers (`lex-second`, `dev-second`,
`tess-second`, `max-second`). The four would have the same model, tools, rules and report. Only the input and the Codex
agent differ. The shared one wins D2 at no cost to D1.

## Decision

X and one shared `second-opinion`. The Codex agents keep their names, gain the modes of their family, and a new `max-codex`
takes the ship opinion. Each mode has one Claude manager: the helper that does the same job in Claude.

Depths: the boss is 0; lex, dev, tess and max are 1; their Claude helpers are 2; the Codex agents are 3, the last depth
Claude Code allows. A main agent started by hand puts its Codex agent at depth 2.

| chain | Codex agent at depth 3 | its mode | checked by, then |
|---|---|---|---|
| lex -> second-opinion -> lex-codex | lex-codex | plan-opinion or design | second-opinion, then lex |
| dev -> second-opinion -> dev-codex | dev-codex | diff-opinion (detached) | after the land: tess's second-opinion (`opinions`), then tess |
| dev -> dev-part -> dev-codex | dev-codex | build | dev-part, then dev-review (Opus, depth 2), then dev |
| tess -> second-opinion -> tess-codex | tess-codex | qa-opinion | second-opinion, then tess |
| tess -> tess-review -> tess-codex | tess-codex | review | tess-review (repros re-run), then tess (tess-run repros) |
| tess -> tess-write -> tess-codex | tess-codex | write | tess-write (runs 3x), then tess (proves on tip and base) |
| max -> second-opinion -> max-codex | max-codex | ship-opinion | second-opinion, then max |

- No main agent runs `codex.mjs`. Each Codex agent's `run` checks readiness itself. A Codex that is not ready comes back as
  `codex: not run (<why>)`, and the fallback paths cover it.
- `dev-review` stays at layer 3 under dev, as the Opus gate of every Codex build.
- dev waits for its `second-opinion`'s own read of the diff, as it waits for `dev-review`. Codex's opinion still runs
  detached and is weighed by tess's `second-opinion` after the land.
- tess's opinions run is waited for like a check; its qa-plan run may be stopped.
- tess-review with `codex: review` checks Codex's findings and reviews the whole change itself only when Codex fell back.

## Consequences

- Good: Codex's result never reaches a main agent unchecked, and the agent tree shows each Codex run as a node.
- Bad: one more agent per Codex run, and a Haiku start per part when Codex is not ready.
- Bad: dev waits a few minutes for an Opus read on a Codex job, and every Codex result costs an Opus check (U3 in the plan).

## Confirmation

In the first 20 Codex runs after the land:

- Every Codex agent has a parent of the type the chain table names (agent-tree store, or `parentAgentId` in the transcripts).
- No main agent's transcript holds a `codex.mjs` command, and no wrapper reply adds a line or returns a raw limit text.

Reverse to "no wrapper" if a depth-3 Codex agent loses its result in 2 of the first 10 runs.

## Sources

- The owner's words of 2026-11-29, in plan-codex-layer4.md, kept outside the repo.
- detail-codex-layer4-research.md (K1-K8, section 2), kept outside the repo.
- ADR 0025 (Codex works beside Claude through one tool).
- `home/tools/codex/README.md`.
