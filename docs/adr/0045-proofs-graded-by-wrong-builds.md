# 0045: proofs are graded by the wrong builds they catch

- Status: accepted. Date: 2026-11-30. Owner direction of 2026-11-30 (plan grade-honest).
- Supersedes in part: [0042](0042-honest-scores.md) (Decisions 9 and 10: how a grade is earned) and
  [0044](0044-lower-layers.md) (Decision 6: the 300-character proof cap).
- Superseded in part by: [0050](0050-strong-checks.md): Decision 4 here (never raise) yields to a re-grade after a test
  branch lands, which replaces the first grade.
- Superseded in part by [0053](0053-simple-ladder.md) (2026-12-01): Decisions 1 to 6 (proof grades, wrong builds, second
  breaker, proof cap): there are no proof grades now.

## Context

- tess's audit at b03ee304 ran 98 wrong builds against 13 proofs graded `strong`; the proofs caught about 17. Rewrites with
  cases on both sides of each edge caught all of them. Grading was inflated, not fake: tess graded by reading a rubric, one
  added phrase made a text proof strong, and no code checked a grade (`board done --proof` took `strong` for a piece that
  never had a proof run).
- 0042 assumed a strong grade means the proof fails on a wrong build; nothing checked it.
- A wrong build that behaves like the real one (n26-1: `force` dropped, so Node ignores `errorOnExist`) was graded against a
  correct proof: a grade must count only builds that behave differently.
- Behaviour proofs with negative cases did not fit 300 characters (0044 Decision 6's reversal signal).

## Options

- A. Tighten the rubric tess reads. It loses: still one reader's judgment, and the old rubric already asked for a failing wrong
  build while 30 of 32 grades were strong.
- B. Grade by shown wrong builds: a breaker writes small wrong builds, a witness run shows each behaves differently where the
  piece promised, and the proof must catch every one; a blind second breaker on 1 in 4 shas; the board refuses a grade
  without its proof run and counts. Chosen.
- C. B with two breakers on every proof. It loses: twice the breaker cost to learn what a 1-in-4 sample shows.

## Decision

1. `strong` needs at least 3 shown wrong builds, every one caught, and a rename or re-wrap that still passes. A wrong build
   counts only when its witness shows a difference the piece promised to prevent; an equivalent one counts for nothing.
2. `board done --proof` refuses without a `proof-start` at that job, piece and sha, for a sha the land ledger does not name,
   and a `strong` without full counts (and the second breaker's on a drawn sha).
3. The second breaker runs on 1 in 4 shas, drawn by the sha's last byte, with the same brief, blind to the first.
4. A grade from before this rule reads `old`: not strong. A later run can lower a grade (a shown wrong build no command
   caught) but never raise it.
5. Proof and guard commands may be 1000 characters.
6. A fix not under a run charges no attempt until it lands; a failed first proof at any land fails the attempt.

## Consequences

- Good: a strong grade is evidence a run produced, and the board refuses one without it.
- Good: a grep of source code cannot be strong: a flipped build keeps the text, and a rename breaks a byte pin.
- Bad: every passing proof costs one Sonnet breaker run, two on 1 in 4 shas.
- Bad: all 32 past strong grades read `old`, so past passes show as unproved, and layer 1 widens only after new strong passes.
- 0042 and 0044 stand except the parts named above.

## Confirmation

- Over the next 20 graded proofs: the second breaker finds a missed wrong build behind a full first set at most twice, and an
  owner- or spot-found defect sits behind a `strong` grade at most once. Reopen this record if either fails.

## Sources

- `claude-setup-reports/grade-audit/` (detail.md, mut-1.md to mut-4.md, ladder-probe.md) and
  `claude-setup-reports/plan-grade-honest.md`, kept outside the repo.
- The n26-1 proof detail (`proofs/node26-install-n26-1-e9ae783d.md` in the board's state folder).
- Claude Code memory docs, https://code.claude.com/docs/en/memory (block HTML comments in CLAUDE.md are stripped), read
  2026-11-30.
