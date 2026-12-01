# 0041: the ladder: three layers, a proof for each fast change, narrowing by the board, widening by the owner

- Status: accepted. Date: 2026-11-30. Owner direction of 2026-11-30 (plan ladder).
  Superseded in part by [0042](0042-honest-scores.md): a pass needs a strong proof, a layer-1 pass a spot draw, widening
  spot-checked passes; every fix names its finder. Superseded in part by [0044](0044-lower-layers.md) (fix attribution).
  Superseded in part by [0049](0049-brainstorm-every-start.md) (layer 1 opens with `lex-brainstorm`'s question rounds).
- Superseded in part by: [0050](0050-strong-checks.md): at layers 2 and 3 tess writes tests first from the plan.
- Relates to: [0037](0037-workflow-v2.md) (it stands: no risk tool, hold, risky-land tess or model raise comes back; its
  kept state-design rule is layer 2), [0038](0038-setup-v3.md) and [0040](0040-split-wide-sonnet-first.md) (proofs and the
  trust log are the ladder's check and record).
- Superseded in part by [0053](0053-simple-ladder.md) (2026-12-01): Decisions 2, 3, 5 to 8, 10, 11 and 14
  (detection, layer-1 proof, scores, narrowing, widening, fix rounds, the layer-3 tess review): one path now, with a lex
  check and a layer-3 first check.

## Context

- The owner's direction, as the boss condensed it in the plan: a fast path that most work takes by default, built as layered
  scope circles. Each layer ends with a check and a score, and a weak result moves the job up. The layers improve over time.
  Detection matters most. It sits on top of every agent.
- The setup is slow where lex adds nothing: lex's median run is 47 min, Codex adds 5-13 min per opinion, and pieces wait in
  long `after` chains. No plain land runs the suite (`land.mjs:21`), so a fast land costs no suite run.
- Measured here (`measure-jobs.md`): pieces of 1-2 files are 27% of 194 pieces and 32% of 235 lands. Their defect rate was
  about 3-4%, against 8% for 5+ files. Only 4 of 76 small lands touched hooks, the land tool, locks, state or settings. A
  direct dev fix runs about 5 min at the median and 65 at p90.

## Options

- A. Rules only: a routing line, dev bounces, scores read by hand. It loses: an off-plan fix has no proof, so layer 1 has no
  score. It is good on no risk tool, the boss reading no code and reuse of setup-v3, and ok on speed.
- B. A board-backed ladder: the boss's rubric plus dev's entry check, a proof recorded before each layer-1 build, records and
  computed scores, automatic narrowing, widening by the owner. Chosen. It scores every layer, adds no risk tool and is good
  on speed. Its rules live in a skill (ok for the boss's byte cap) and it waits on v3-tr2 and v3-boss (ok for reuse).
- C. A learned router: a tool scores the request and the history and widens by itself. It loses: it is a risk tool by
  another name, it widens without the owner, and it is bad for the boss's byte cap and for reuse. It is ok on scoring and
  on speed.

B is chosen: A cannot score layer 1 and leaves the owner's "auto-narrow" undone. C is the risk detection the owner removed,
and it lowers checks by automation. The assumption: most small requests can carry a proof command. The signal that reverses
it is more than 3 of 10 layer-1 bounces citing no proof. Then layer 1 takes dev's report-line proof instead (a `set-proof`
after the build, still checked at the base by tess).

## Decision

Option B. Plan ladder's Decisions 1-15 are the full source; this is the short form.

- 1. Three layers: 1 fast (dev alone, one Sonnet builder), 2 planned (lex plans, dev builds), 3 deep (lex at xhigh, one tess
  review after). Layers (owner); the count of three (default).
- 2. Detection: the boss's ordered rubric in the `ladder` skill, read with `board ladder [--files]`, then dev's entry check
  after reading the code. Unsure: layer 1 if only size is in doubt, layer 2 if what to build is (default).
- 3. Layer-1 proof: dev records one `proof:` command with `board set-proof` before its first helper brief. A repro from the
  owner or tess is that command. No proof possible means not layer 1 (default).
- 4. No suite at a layer-1 land: no plain land runs one (`land.mjs:21`), it takes about 101 s and was red at its last run, and
  the owner rejected a gate before lands. The owner can ask for `land --test` (default).
- 5. Scores come only from proofs, fixes after a land (`--found`) and moves. Send-backs and self-reports are not scored
  (default).
- 6. A run settles 72 h after its last land. A fix on one of its files within 72 h counts against it (default).
- 7. Automatic narrowing (default): an area closes at 2 fails or 1 owner-found among its newest 5 settled layer-1 attempts
  and opens as newer ones push them out. Layer 1 pauses at 3 fails or 2 owner-found in its last 10, until `board ladder --reopen`.
- 8. Widening only by the evidence review with the owner's yes, one step at a time, when layer 1's last 10 settled attempts
  hold at least 9 pass and no fail (Codex's automatic widening rejected: it lowers a check without the owner).
- 9. Moves are one-way, at most to layer 3. A fail at layer 3 stops for the owner (default).
- 10. A layer-1 fail moves to layer 2 at once, with no layer-1 fix rounds. Layers 2 and 3 keep two dev fix rounds. Round 3
  moves 2 to 3 and stops 3 for the owner (default).
- 11. Layer 3 adds one tess review after its last land, started by the boss, because the lower layers failed or the work is
  hard (default; reversed if the owner says no).
- 12. Codex never runs by the ladder. It runs only when the owner asks, at any layer (owner).
- 13. The owner's words "fast" or "layer 1", "layer 2", and "full path", "deep" or "layer 3" win over every rule, and the
  boss names the rule it overrides ("full path": owner; the rest: default).
- 14. An area is a file's folder cut to its first 3 parts: `home/tools/board/lib/x.mjs` is `home/tools/board` (default).
- 15. No risk tool comes back (0037). Layer 2 holds 0037's kept state-design rule and the files every session or land runs. No
  holds, no tess after a risky land, no model raise by risk (default).

| layer | who | adds | check |
|---|---|---|---|
| 1 fast | `dev` alone (`board start --fix`), one Sonnet builder | dev's entry check, a proof dev records before the build, dev's diff review | the proof on main after the land (it must fail before and pass after) |
| 2 planned | `lex` (quoting the owner), then `dev` per piece | a plan: facts, cases, callers, a proof per piece, the builder's read; a short state design for locks, concurrency, security or data loss | each piece's proof after its land; fix rounds 1 and 2 by dev |
| 3 deep | `lex` at `effort: "xhigh"` (`"max"` only when a wrong choice is costly to undo), then `dev` | a redesign of the area from every earlier finding; Opus for the deciding part and `hard:` parts | the proofs, and one tess review after the last land (`board start --tess <feature>`): a check is really needed here |

Codex, and tess beyond these, run only when the owner asks, at any layer.

## Consequences

- Good: small work lands with no lex run.
- Good: each layer's results are counted, from records no builder writes about itself.
- Good: narrowing needs no one.
- Bad: one more boss command per run.
- Bad: dev writes the layer-1 proofs, so tess's base run and diff scan are their only guard.
- Bad: a bug in fast work costs a lex run to fix.
- Bad: two session restarts for the owner, after v3-boss and after ldr-boss.
- 0037, 0038 and 0040 stand.

## Confirmation

- Over the next 20 recorded runs, layer 1 takes at least half.
- Layer 1's last 10 settled runs hold at least 9 pass.
- `board trust` shows no rise in owner-found fixes.
- `board ladder`'s `detection:` line is at most 3 of 10.
- Reopen this record if any fails.

## Sources

- `claude-setup-reports/ladder/web-cascades.md` (kept outside the repo, as are the two files below):
  - FrugalGPT, Chen, Zaharia and Zou: https://arxiv.org/abs/2305.05176
  - AutoMix, Aggarwal et al.: https://arxiv.org/html/2310.12963
  - Dekoninck, Baader and Vechev: https://arxiv.org/html/2410.10347
  - Triage, Madeyski: https://arxiv.org/abs/2604.07494
  - SWE-Router, Son et al.: https://arxiv.org/abs/2607.00053
- `claude-setup-reports/ladder/web-practice.md`:
  - Anthropic best practices: https://code.claude.com/docs/en/best-practices
  - Anthropic research agents ("scale effort to the query"): https://www.anthropic.com/engineering/multi-agent-research-system
  - Copilot auto tiers: https://docs.github.com/en/copilot/concepts/auto-model-selection
  - ITIL standard changes (vendor summary, not the ITIL text): https://www.atlassian.com/itsm/change-management/types
  - Argo Rollouts analysis: https://argo-rollouts.readthedocs.io/en/stable/features/analysis/
  - DORA metrics: https://dora.dev/guides/dora-metrics/
- `claude-setup-reports/ladder/web-failures.md`:
  - Huang et al., self-correction without external feedback (arXiv 2310.01798): https://arxiv.org/abs/2310.01798
  - Panickssery et al., judges favor their own output (arXiv 2404.13076): https://arxiv.org/abs/2404.13076
  - METR, recent reward hacking: https://metr.org/blog/2025-06-05-recent-reward-hacking/
  - ImpossibleBench, Zhong, Raghunathan and Carlini (arXiv 2510.20270): https://arxiv.org/abs/2510.20270
  - Lakkaraju et al., selective labels (KDD 2017): https://www.cs.cornell.edu/home/kleinber/kdd17-selective.pdf
- Plan ladder (claude-setup-reports/plan-ladder.md), Decisions 1-15 and "Options".
