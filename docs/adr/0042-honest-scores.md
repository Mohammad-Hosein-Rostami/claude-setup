# 0042: honest scores: graded proofs, named finders, counted repairs, random spot checks

- Status: accepted. Date: 2026-11-30. Owner direction of 2026-11-30 (plan final-round).
  Superseded in part by [0044](0044-lower-layers.md) (fix attribution) and [0045](0045-proofs-graded-by-wrong-builds.md)
  (proof grades).
- Relates to: [0041](0041-the-ladder.md) (superseded in part: the pass definition, Decision 5's "fixes after a land
  (`--found`)" and Decision 8's widening bar), [0038](0038-setup-v3.md) (the trust log it builds on) and
  [0039](0039-proofs-after-the-land.md) (proofs run on main after the land).
- Superseded in part by [0053](0053-simple-ladder.md) (2026-12-01): Decisions 7 to 16 (grades, named finders, spot checks,
  repairs, trust records): no grading or scores now.

## Context

- The driver: the setup is ready to use, but its scores are not yet honest. The plan raises the bar and never lowers it.
- "34/34 first try" holds 11 guard-only proofs, 11 text greps, 1 self-recording proof and 11 runs (3 of them check the
  exit code only). A guard-only proof is counted as a proof because old job records lack `isGuardOnly`
  (`trust-counts.mjs:22,64-68`).
- A builder can game a pass. At layer 1 dev writes its own proof, and a grep of its new text fails at base (absent) and
  passes after any build. 22 of 23 base failures were "absent", none "wrong behaviour". A vacuous proof counts as a
  first-try pass (`trust-counts.mjs:72`, `ladder-lines.mjs:133`).
- Only 11 of 34 proofs ran changed code. The guards of v3-tess and v3-flake passed at base too.
- A pass does not mean quality: at least 9 repair lands touched those pieces' files within 5 h.
- Fixes are attributed only in part. A fix with no `--found` is `unknown`, and the ladder ignores it
  (`ladder-facts.mjs:248`). New work started with `start --fix` is also a "fix" record. Planned repairs in a later job
  (6 in followups-1) never count against the job that shipped the defect. `unattributed: 4` are fixes from before the
  ladder existed.
- Nobody looks after a land: the owner no longer tests by hand and tess is manual. So "owner-found" stays 0, and a pass
  mostly means "nobody looked".
- Every observed repair came within 5 h, so the 72 h window stays.

## Options

- A. Keep the scores and document their meaning. It loses: a pass still means "the text exists".
- B. Grade proofs, require finders, count repairs, and hold random spot checks in the tick. Chosen.
- C. A tess review after every land. It loses: about twice the tokens per fast fix, against the owner's "waste fewer
  tokens", for little more than a 1-in-3 sample shows.

B is chosen: A leaves the bar where it is, and C pays for every fix to learn what a sample shows. The assumption: a random
1-in-3 sample of layer-1 runs shows their defect rate well enough to steer narrowing and widening, and a strong grade
means the proof would fail on a wrong build. The signal that reverses it is in Confirmation: if a check there fails,
reopen this record.

## Decision

Option B. Plan final-round's Decisions 7-16 are the full source; this is the short form.

- 7. Trust records are never rewritten. A forgotten job's pieces with no `isGuardOnly` are re-read from the plan their
  record names, else counted guard only (default).
- 8. A vacuous proof is not a first-try pass (default).
- 9. A proof has two grades, `strong` and `weak`. tess grades it with the rubric in `home/agents/tess.md` (Proof
  mode), and every `board done --proof` needs a grade (default).
- 10. A pass (the trust bar's first-try term and a ladder attempt) needs a strong first-try proof. A text proof is strong
  only when every changed line is text a person reads (Markdown, a comment, a usage or help string; stale-pin test lines
  aside) and the proof checks that text where it is shown (default).
- 11. `board start --fix` needs `--found`: `owner|tess|spot|codex|other`, or `none` for new work or a planned follow-up
  (default).
- 12. A spot-found defect weighs like an owner-found one: area close, pause, the bar and review due (default).
- 13. The spot draw is made after a layer-1 run's proof closes, with `board ladder --spot <run>`, once per run (the first
  draw stands). It picks 1 in 3 layer-1 runs at random, switchable to every or none (the plan's Decision 1, a boss
  answer on timeout). The tick prints the draw and, when picked, the tess start, and it holds the job (no report, no
  forget) until both are done. The result is tess's mark for the run's feature (default).
- 14. Widening also needs at least 2 spot-checked clean passes among layer 1's last 10 settled ones (default).
- 15. The 72 h settle and file window stays: every observed repair came within 5 h (default).
- 16. A piece field `repairs` names the earlier piece a piece repairs and who found it. The plan sets none, since no fix
  in it has a certain origin piece (default).

## Consequences

- Good: a pass means a checked behaviour.
- Good: old numbers drop to what they showed (setup-v3 shows guard only 11).
- Bad: one more boss step per layer-1 run.
- Bad: a third of layer-1 runs cost a tess review.
- Bad: old ungraded proofs never count as strong.
- 0041 stands, except the parts superseded here. 0038 and 0039 stand.

## Confirmation

Over the next 10 settled layer-1 runs:

- Spot checks find a defect behind a strong grade at most once.
- `unattributed` stays 0.
- `board trust` shows no `unknown` finder for any fix after this lands.
- Reopen this record if any fails.

## Sources

- `claude-setup-reports/final-round/2026-11-30/readiness-layers-scoring.md` (kept outside the repo, as are the files
  below), with the records it names:
  - the trust log
  - the land ledger (`~/.claude/state/land/<repo key>.jsonl`)
  - the 34 proof detail files
  - tess's suite run
- `claude-setup-reports/plan-final-round.md`, Decisions 7-16 and "Options".
- Lakkaraju et al., selective labels (KDD 2017): https://www.cs.cornell.edu/home/kleinber/kdd17-selective.pdf (it explains
  why "nobody looked" is not "no defect").
