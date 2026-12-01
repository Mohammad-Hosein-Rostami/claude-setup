# 0023: an off-plan fix starts as a plan piece

- Status: accepted. Date: 2026-11-29 (plan lean-pass, piece lp-fx2; the rolling batch is a default taken for the owner,
  UNCONFIRMED). Builds on 0010 (round loop, pool lanes) and 0019 (the boss runs the `do` lines); 0010 and 0017 stay as written.
- Superseded in part by [0037](0037-workflow-v2.md) (2026-11-29): the fixes job's tess batching: no tess round, and a
  fix's feature has no risk.
- Superseded in part by: [0050](0050-strong-checks.md): a lex re-plan no longer drops a fix that
  `board start --fix --job` added; the board keeps it in `added-<job>.pieces.json`.
- Superseded in part (2026-12-01, scripts-act sa-mustfix): a landed commit no longer clears a must-fix; the feature keeps its tess step with how many of its lands came after the mark, and only a later tess `done ok` clears it.

## Context

The boss spends about 26 model calls per land, so each step it saves on a land counts. Only 9 of 60 dev runs and 8 of 25
tess runs came from `board start`: most work is an off-plan fix, briefed by hand. Such a fix has no plan piece, so the tick
does not see it: no queue, no hold on its files, no feature for tess to mark, and no `board done` at the end. The boss writes
the claim, the brief and the tess bookkeeping itself, and a must-fix's fix is not tied to the feature tess flagged.

## Options

- A. `--fix` claims a lane and prints a brief, with no plan. Fewest moving parts, but tess has no feature: no mark, no
  `done`, no hold, and the tick never says when tess is due.
- B. One new plan file per fix. Every tick, start and done path works, but each fix is a job whose last piece lands at once,
  so tess runs after every fix: no batching.
- C. One rolling `fixes` plan per repository (`rolling: true`: its last landed piece does not make tess due; a risky fix or 3
  landed fixes do), plus, with `--job --feature`, a `Fix:` piece added to the feature tess flagged. Chosen.

## Decision

C. `board start --fix <id> --files <...> --spec <text>` adds the fix as a piece to
`<repoStateDir>/fixes.pieces.json` (made and remembered on first use), with a feature of its own; with `--job <slug> --feature
<feature>` it adds the piece to that feature of the job's remembered plan, so one tess checks the feature again. Then it reads
the tick again and starts the piece as `--piece` does. Each fix piece's `acceptance` is `Fix: <spec>`, which the dev brief
prints as its first line, however the piece is started later. The tick, start, tess and done code paths stay as they are.

## Consequences

- Good: an off-plan fix is one command; the tick queues, holds and counts it like any piece; a fix that cannot start now is
  queued and the tick's `do` line starts it later; tess comes three fixes at a time, or at once for a risky one.
- Bad: the board now writes into a pieces.json lex wrote. It only appends, under `<plan>.lock`, writes a temp file beside the
  plan, checks it with the plan reader and renames it over the plan, so a crash leaves the old plan. A lex re-plan that
  rewrites the file drops a piece `--fix` appended: its land then belongs to no piece of the job, but a commit on the
  feature's files still clears a must-fix, so the feature is due again. A lex plan named `fixes` would share the fixes job's
  tess marks, so `--fix` without `--job` is refused while one is remembered.

## Confirmation

Reopen this choice if a lex re-plan often loses appended pieces (the tick shows a landed fix as no piece of its job), or if
the owner asks for tess after every fix (then drop `rolling` from the fixes plan in `home/tools/board/lib/start-fix.mjs`).

## Sources

- Plan lean-pass, step 1 baseline (boss calls per land; how many runs came from `board start`), Decisions 3 and 4, the state
  design for lp-fx2.
- `home/tools/board/lib/tick-features.mjs` tessDue (the rolling rule, plan piece lp-fx1) and `home/tools/board/README.md`
  "### pieces.json" and "## The start command".
