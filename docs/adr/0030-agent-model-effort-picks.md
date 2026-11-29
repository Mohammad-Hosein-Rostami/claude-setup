# 0030: dev's long parts, repeat fixes, review model, diagnostics and restructure checks

- Status: accepted. Date: 2026-11-29. R10 (diagnostics) by the owner. F1 (long parts) is a default the boss took while the
  owner slept: default taken 2026-11-29, owner may change.
  The restructure checks are a default of the same kind: default taken 2026-11-29, owner may change.
  Builds on 0002 (team split) and 0022 (dev builds it right without tests). Narrows 0022: dev may read the passive
  language-server diagnostics of the files it changed, and still runs no check (no test, lint, build, compile or typecheck).
- Superseded in part by 0031: F1's line (long or wide judgement parts to Opus) becomes O3 (judgement work over about 300 lines or
  5 files that does not split).
- Superseded in part by [0037](0037-workflow-v2.md) (2026-11-29): the restructure checks run when the boss starts tess.
- Superseded in part by [0040](0040-split-wide-sonnet-first.md) (2026-11-29): tess-review's pin is Sonnet, so a
  docs-only review at the pin runs on Sonnet.

## Context

F1-F3 come from a review of every agent's model and effort against 2.9 days of runs (all subagent spend $2852 at API list
prices); R10 comes from the agent-science research; the restructure checks come from a clash with 0022.

- F1, dev-part's "long or wide" row sent long parts to Sonnet at `xhigh`. Runs: Sonnet high 4 (mean $0.23, 0.9 min, 4 done);
  Sonnet xhigh 2 ($4.84 and $10.70, 24.6 and 58.5 min, 1 done, 1 partial); Opus high 18 (mean $2.60, 8.7 min, 13 done, 1
  partial, 4 unparsed); Opus xhigh 5 (mean $5.56, 17.8 min, 5 done). Across dev-part and dev-docs, 2 of 5 Sonnet-xhigh runs
  ended partial, against 3 of 38 Opus dev-part runs. The harder parts went to Opus, so the data is biased.
- F2: 4 of 46 `Fix:` briefs were repeats, the same finding back after its fix landed. A repeat Fix at `xhigh` costs about 2.5x
  a Fix at `high` (median $2.33 to about $5.80), plus one `dev-debug` pass ($0.26-$1.16 in 2 runs). That is about $16-20 per 3
  days, 0.6-0.7 % of subagent spend. dev itself ran every Fix at `high`, with no raise (M-c).
- F3 (M-a): tess's rule "a docs- or text-only review gets `model: "sonnet"`" set tess-review below its Opus pin, against the
  global rule "never a lower one". It ran 4 times, none since.
- R10: 41 % of dev runs since 2026-11-27 still ran a lint, build, vet or test command that dev.md forbids. Diagnostics
  arrive passively (`textDocument/publishDiagnostics`, a `diagnostics` attachment). Measured over all transcripts at hand,
  0 of 6178 subagent transcripts carry one; 3 main sessions do. Today they reach the boss, not dev.
- Restructure checks: the `repo-restructure` skill had `dev-run` run install, typecheck, lint, tests and a build as a baseline
  and after every batch. dev's rule (0022) forbids every check.

## Options

- F1. A: mechanical parts of any size and small parts (up to 3 files and about 150 changed lines) stay Sonnet `high`; a long
  part that needs judgement goes to Opus at the pinned `high`; no Sonnet `xhigh`. B: every long part to Opus `high`; it costs
  at least 2x per token on a long edit list, and Sonnet `high` finished 4 of 4. C: keep Sonnet `xhigh`; the slowest and most
  often partial pick stays.
- F2. A: a repeat `Fix:` gets `xhigh` and a root-cause pass first. B: `xhigh` on every Fix; about 7 % of subagent spend, for a
  gain seen only on repeats.
- Restructure checks. A: tess runs them on main after each land. B: dev-run runs them for dev, an exception to 0022; it breaks
  the owner's rule in the job with the most commands. C: drop the checks; a restructure loses its baseline compare, so a
  script, alias or env name can vanish unseen.

## Decision

- F1: option A. It keeps B's quality on the parts that failed and Sonnet's price on the parts Sonnet did well. A long
  judgement part costs about $2.60 and 9-18 min instead of $7.77 and 25-58 min. The volume is small: about $5-10 per 3 days.
- F2: option A. A repeat `Fix:` gets dev at `effort: "xhigh"` and a brief line `repeat: <sha of the first fix's land>`. dev
  gives `dev-debug` the finding, its repro and `git show <sha>`, and fixes from the root cause. After 3 rounds on one area lex
  redesigns it, as before.
- F3: the Sonnet route is removed; a docs-only review runs at tess-review's pin. It landed with lean-pass lp-ts1, see 0024.
- R10: dev may read the diagnostics of the files it changed, only those. Still no test, lint, build, compile or typecheck.
- Restructure checks: option A. The baseline is a base run in tess's first land check; typecheck and `refs check` run after
  each land, and the suite once at the end (`qa: checks full`). dev only builds and briefs no helper to run a check.

## Consequences

- F1: a long judgement part costs less and finishes more often; mechanical work keeps its price. The line is a judgement.
- F2: a repeat Fix costs about 2.5x a first one, plus one `dev-debug` pass; a first Fix is unchanged.
- R10: nothing to read today, since agents get no diagnostics; the rule is ready for when they do.
- Restructure: one tess run per batch land. If the boss starts it without `--qa checks`, tess's quick look still runs the
  project's typecheck.

## Confirmation

- F1: a Sonnet-high part under the line that needs a must-fix: lower the line. Opus parts under it with no gain: raise it.
- F2: after 20 Fix runs, a first-Fix must-fix rate above that of builds: `xhigh` on every Fix (about +7 % of subagent spend).
- R10: a `diagnostics` attachment in an agent transcript: the rule starts to act.
- Restructure: a tess report on `qa: checks` that ran only the quick look: add a `checks` row to qa-plan.

## Sources

- RESEARCH-agent-picks-audit.md (F1-F5, mismatches M-a and M-c) and RESEARCH-agent-science.md (R10), kept outside the repo.
- RESEARCH-ecc-agents.md, kept outside the repo.
- plan-agent-quality.md: the F1 and F2 tables, the diagnostics measurement, and the restructure options.
