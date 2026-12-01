# 0050: strong checks

- Status: accepted. Date: 2026-11-30. Owner direction of 2026-11-30 ("Yes, all three").
- Supersedes in part: [0045](0045-proofs-graded-by-wrong-builds.md) Decision 4,
  [0023](0023-off-plan-fix-start.md) (its Bad: a re-plan drops appended fixes),
  [0039](0039-proofs-after-the-land.md) (layer-2/3 proofs wait for their tests),
  [0041](0041-the-ladder.md) (tess beyond the proofs: tests first).
- Superseded in part by [0053](0053-simple-ladder.md) (2026-12-01): Decisions 1, 2 and 4 to 8 (fix proofs, proof limits,
  text proofs, `land --test` of test branches, re-grades, tess's tests first). Decisions 3 and 9 stand.

## Context

- The owner asked for all three: A the board gaps, B a re-grade after a gap round, C tests first at layers 2 and 3.
- The board had four gaps. A fix piece's proof was a copy of its parent's proof, so it tested the parent, not the fix
  (vacuous). The caps of 2 commands per proof and per guard list left no room to copy the parent's checks. A lex re-plan
  rewrote the plan file and dropped the fixes `board start --fix --job` had appended. A fix whose run moved up to lex
  stayed in the queue. The gaps showed in px-12-f2-f1, px-4-f1-f1 and ll-names-sites/bs-2.
- The weak grades (wrong builds caught of wrong builds run): px-12-f1 8/17, lh-3 9/13, px-15 4/10, px-19 2/8, px-13 0/8,
  px-20 19/35, bs-3 8/20.
- The grade audit of 2026-11-30 counted 71 missed rows: 33 edge, 20 unpinned clause, 7 site, 6 wording, 3 other, 2
  exit-only.
- One `test/*` branch landed as a plain land with no test run and broke main.

## Options

- Rule-text checks: a model reader. Loses: cost, network, answers that vary run to run.
- Rule-text checks: a free word checker. Picked (owner: "Free word checker").
- A grade after a gap round: a separate now-grade beside the first. Loses: the first grade stays on the board beside the
  new one.
- A grade after a gap round: a re-grade that replaces the first everywhere. Picked (owner, round 1).
- Tests for layer-2/3 pieces at each land. Loses: the owner's "test and fix at the end".
- Tests for layer-2/3 pieces at the feature's end. Picked (owner: "At feature's last land", from "test and fix at the
  end").

## Decision

1) A fix piece gets its own proof: `board start --fix --proof-of <piece>` copies that piece's proof and guard commands
   into the fix's guard, and the fix's dev records the fix's own proof with `board set-proof` before its first helper
   brief, at every layer.
2) A piece holds at most 4 proof commands and 8 guard commands, each one printable line of at most 1000 characters.
3) A fix that `board start --fix --job <job>` adds lives in the board's own `added-<job>.pieces.json`, so a lex re-plan
   never drops it.
4) A fix piece whose run moved up leaves the queue (`moved up (lex plans it)`), so it never blocks another piece.
5) A proof of rule text checks meaning with `home/tools/text-check` (text-check.mjs): each promised clause by its key
   words, its never/always/only word and its numbers, within its section.
6) Every `test/*` branch lands with `land --test` and the repository's whole test command.
7) When a test branch linked to a piece or its feature lands after the piece's first proof and that grade is not strong,
   tess re-grades the piece, and the re-grade replaces the first grade everywhere, layer scores included.
8) At layers 2 and 3, tess writes each piece's tests first, from the plan alone, when the plan is loaded; dev never
   waits for them, and a feature's tests land and its pieces' proofs run once the feature's last piece has landed.
9) The env guard `tests/test-env-clean.test.mjs` also scans `home/tools/*/test` and `personal/tests`, once tess has
   replaced the raw environment copies there.

## Consequences

- Good: fix proofs test the fix; re-plans keep fixes; the wording rows are caught; test lands cannot break main; grades
  rise when tests land.
- Bad: a tess run per layer-2/3 job load and per re-grade; proofs of layer-2/3 pieces come at the feature's end;
  whole-suite test lands take minutes and may hit the load failures until that fix lands.

## Confirmation

- Over the next 20 graded proofs: no vacuous fix proof.
- Over the same 20: at most 2 missed rows behind a strong grade.
- Over the same 20: no re-plan loses a fix.

## Sources

- Plan strong-checks and the grade audit of 2026-11-30, both kept outside the repo.
- The proofs folder files of the seven weak pieces (px-12-f1, lh-3, px-15, px-19, px-13, px-20, bs-3).
