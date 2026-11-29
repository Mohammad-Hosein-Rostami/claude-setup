# 0040: work splits wide, Sonnet first, with an effort per helper call

- Status: accepted. Date: 2026-11-29. Owner direction of 2026-11-29 (plan setup-v3, re-plan 2).
  Supersedes: [0035](0035-lex-helpers-on-opus.md); in part [0037](0037-workflow-v2.md) (Decision 2: its Opus list for tess,
  tess-review and lex-web, lex-scout on Opus for lex's maps, and "never raised per call": a part the plan marks hard: runs
  dev-part on Opus), [0024](0024-merge-tess-simple-into-tess-review.md) and [0030](0030-agent-model-effort-picks.md) F3
  (tess-review's pin is Sonnet now) and the home/CLAUDE.md clause "ours get no model or effort, never a lower one" for
  helper calls (the boss's calls keep it).

## Context

- The owner's direction, as the boss condensed it in the plan: "Splitting work is really important for main agents. Your
  setup-v3 run took 41-60 min as one Opus lex. Research and analysis can be split across helpers and done much faster with
  Sonnet and a good effort choice. lex work is important, so some parts may need Opus, but even those go to Opus helpers
  with a good effort choice. For dev this matters even more: split the work, use mostly Sonnet with good effort picking, and
  less Opus. [...] each knows the others' states and what is happening in related places. For tess, Opus is not good at
  all: use mostly Sonnet and Haiku. tess always splits work to helpers and just stays and manages."
- The setup-v3 plan took 41-60 minutes as one Opus lex doing most of the legwork itself.
- The model is not where the setup is weak. Of 36 defects found after a land since 11-26, 17 were built by Opus dev alone
  and 3 by Sonnet helpers (dev-part 2, dev-ui 1) (`setup-v3/evidence-defects.md`, "Totals by builder").
- A call's `effort` overrides the agent file's and stays on a resume; only the environment variable
  `CLAUDE_CODE_EFFORT_LEVEL` beats it, and this setup never sets it (`setup-v3/web-effort.md`, answer 1).
- 0035 kept lex's helpers on Opus. The owner's direction of 2026-11-29 replaces it.

## Options

- A. Keep the Opus pins of `lex-web`, `tess` and `tess-review`. It loses: it is slow and costly, and against the owner's words.
- B. Sonnet and Haiku pins, an effort per call by kind of part, and Opus raised only for named parts. Chosen.
- C. Everything on Sonnet. It loses: the owner keeps Opus for important lex parts, hard dev parts and `dev-debug`.

## Decision

Option B. The plan's Decisions 14-19 and its "Split and effort" section are the full source; this is the short form.

- lex, dev and tess split their research, reading, building and runs into helpers started at once, Sonnet or Haiku first.
  Aims, never a gate: a one-feature plan in under 15 minutes, a setup-wide one in under 30.
- The starter's own file (lex.md, dev.md, tess.md) names the `effort` per kind of part. `lex-web` moves to Sonnet.
  `tess` and `tess-review` move to Sonnet at `high`.

| starter | helper | the part | model | effort |
| ------- | ------ | -------- | ----- | ------ |
| lex | `lex-scout` | a lookup | Haiku pin | medium |
| lex | `lex-scout` | reading, a map, an impact list, a measurement, a summary | `sonnet` | high |
| lex | `lex-web` | web and installed-doc facts with sources | Sonnet pin | medium (high: a wide study) |
| lex | `lex-scout` or `lex-web` | a part whose result picks the design | `opus` | high (xhigh: hard) |
| dev | `dev-part`, `dev-ui`, `dev-docs` | an exact edit list, or a clear part under about 30 changed lines | Sonnet pin | medium |
| dev | `dev-part`, `dev-ui`, `dev-docs`, `dev-pixel` | any other part (at most about 150 changed lines) | Sonnet pin | high |
| dev | `dev-part` | the one part a piece marks `hard: <why>` | `opus` | xhigh |
| dev | `dev-debug`; `dev-pixel` on a plateau | a part a Sonnet run missed twice; a re-run | Opus | its pin (xhigh); high |
| dev, tess | `dev-run`, `tess-run` | installs, runs, a proof run | Haiku pin | medium |
| tess | `tess-review`, `tess-edge`, `tess-write` | the review, the probes, the tests | Sonnet pin | high |

- Never `effort: "low"` (it stops early and skips checks), never `"max"` without the owner, never `"xhigh"` on Sonnet.
- Opus stays for the boss and the main agents, the design-deciding lex part, a `hard:` part, `dev-debug`, a `dev-pixel`
  plateau, `dev-review` and `second-opinion` (`codex: yes` only), and max. On tess's side only `second-opinion`.
- The boss's own calls of lex, dev, tess and max keep home/CLAUDE.md's rule ("ours get no `model` or `effort`, never a
  lower one"). This record changes that rule only for the calls a main agent makes to its helpers.
- `board peers` is one read-only command that shows the lanes in flight, so helpers know each other's state.

## Consequences

- Good: helpers run at once, so a plan finishes sooner, and the Opus share of the work drops.
- Bad: a Sonnet `tess-review` may miss what Opus caught. The trust log's owner-found fixes watch for it.
- Bad: the main agents write more briefs, one per helper call.
- 0035 is superseded whole. 0037, 0024 and 0030 stand except for the points named under Status.

## Confirmation

- A setup-wide plan takes under 30 minutes and a one-feature plan under 15, read from the lex transcript's first to last line.
- Owner-found fixes do not rise over 10 jobs (`board trust`).
- Reopen this record if either fails.

## Sources

- `setup-v3/web-effort.md`: code.claude.com `/sub-agents` and `/model-config`. `setup-v3/evidence-defects.md`.
  Both are kept outside the repo.
- Plan setup-v3, Decisions 14-19 and "Split and effort".
- ADR 0035, 0037, 0024 and 0030.
