# 0035: lex's helpers run on Opus where their result feeds a decision

- Status: accepted. Date: 2026-11-29. Owner decision of 2026-11-29 (plan codex-layer4, Decision 14): "we must not over use
  sonnet for lex only, but other main agents' helpers are ok".
  Narrows ar-3's hand-off (commit ecdae5d8, "lex hands its reading to lex-scout"): lex reads the code a design rests on
  itself. Relates to 0031: its Sonnet-builder rule stays for the helpers of dev, tess and max.
- Superseded by [0040](0040-split-wide-sonnet-first.md) (2026-11-29): lex-web is on Sonnet again, and lex raises only a part whose result picks the design to Opus, per call.

## Context

- `lex-web` was pinned to Sonnet 5.5. `lex-scout` is pinned to Haiku 5.5, and lex raised it to Sonnet per call when its
  result fed a decision (maps, impact lists, measurements).
- ar-3 made lex hand every wide read to its helpers, so a design could rest on code that only a Sonnet or Haiku helper read.
- lex's context is already large: 69 of 101 lex runs peaked over 200k tokens, and 29 of 101 compacted (runs of 2026-11-22 to
  2026-11-29).
- The owner's rule: lex's work is important, so its helpers whose result feeds a design or plan decision run on Opus; cheap
  models only for pure lookups.

## Options

- A. Opus for the helper work that feeds a decision (`lex-web` pinned to Opus; `lex-scout` raised to Opus per call for a
  map, an impact list, a measurement or the contact check's legwork), the Haiku pin for a lookup, and lex reads itself, by
  line range, the code a design or a piece rests on.
- B. lex reads every file that feeds a decision itself. It loses: more context in a lead that is already over 200k in most
  runs.
- C. Pin `lex-scout` to Opus. It loses: the lookups of dev, dev-part, dev-debug and max would pay Opus for nothing.

## Decision

Option A. `lex-web` is pinned to `claude-opus-5-5`. lex starts `lex-scout` with `model: "opus"` for a map of an area, an
impact list, a measurement from existing data or the contact check's legwork, and on its Haiku pin for a lookup (where X is
defined or used, a file list, a count with its search). lex reads the code a design or a piece rests on itself, by line
range, and still hands the wide reads, searches and measurements to its helpers. `lex-scout`'s own file is unchanged.

## Consequences

- More Opus tokens on lex's maps, impact lists and web research.
- max's rare `lex-web` runs run on Opus too: a pin cannot be lowered per call (home/CLAUDE.md).
- dev, dev-part, dev-debug and max keep `lex-scout` on its Haiku pin.
- A lex run started before this lands keeps the old text until it ends.

## Confirmation

- The share of compacted lex runs stays near today's 29 of 101.
- A `lex-scout` run that lex briefs for a map, an impact list or a measurement shows `"model":"claude-opus-5-5"` in its
  transcript (`subagents/agent-*.jsonl` under `~/.claude/projects/`); `scripts/agent-usage.mjs` has no per-agent model
  column yet.

## Sources

- The owner's words of 2026-11-29, in plan-codex-layer4.md (Decision 14), kept outside the repo.
- detail-agent-tree-research.md, section 5 "Load per agent type" (the lex row: 101 runs, 69 over 200k, 29 compacted), kept
  outside the repo.
- ADR 0031 (Sonnet builders, Opus managers).
