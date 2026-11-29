# 0038: Proofs before the land, plans a Sonnet builder cannot misread, and a trust score

- Status: accepted. Date: 2026-11-29. Owner decision of 2026-11-29 (plan setup-v3, Decision 1: proofs, as item 1 below
  states them). The rest of that plan's Decision is its default, each part reversible by a piece.
  Supersedes in part: 0022 (dev and lex still run no tests, but each piece's proof now runs before the land), 0025
  (decisions 1 and 16, for lex plans only: a Codex opinion by default and waited for; a default the plan took, pending the
  owner's word) and 0037 (for proof runs only: Decision 4, the tick now prints a `proof` line that leads the boss to start a
  proof tess; Confirmation 3, a `board start --proof` tess now also runs; its consequence "no automatic check runs after a
  land"; and, for lex plans only, its Codex line, "Codex runs only when the owner asks").
- Superseded in part by [0039](0039-proofs-after-the-land.md) (2026-11-29): items 1 and 6 and the consequences that rest
  on them; proofs run on main after the land, and Codex stays only-on-ask.

## Context

- 36 defects were found after a land since 11-26. By cause: a platform fact assumed wrong 10, a case the plan never stated 7,
  a caller left out 5, an edge case or regression 5, a misread brief 3, a skill 2, a stale test 2.
- Who built them: dev alone on Opus 17 (plus 13 probable), Codex 3, dev-part 2, dev-ui 1.
- Spend by agent, over 1925 runs from 11-26 to 11-29 (an API-price proxy): dev 46%, lex 24%, tess 11%, tess-review 5%,
  dev-ui 5%, the boss about 10%.
- The land-kill-tree test failed in 3 boss `land --test` runs and cost about 15 min. One re-run dropped `--test` and landed
  ungated.
- v2 left a gap open. With tess's look after each land removed (0037), no check runs a piece before the owner, except the
  overlap and stray-land checks with the whole suite, and dev-debug's repros.

## Options

- A. Proofs before the land, plus Facts and Cases in plans, a builder's read, a brief echo, a trust score and a Codex plan
  opinion. Chosen.
- B. A receipt store that the land checks. It loses: the land gate already binds the tested sha (Codex X2).
- C. A tess quick look after each land. It loses: it is long and automatic, against the owner's rule that tess runs by hand.
- D. The advisor tool. It loses: it is session-wide with no per-agent field, and its measured gain was within noise at
  25% more cost.
- E. A fixed eval set. It loses: no benchmark runs here, and it costs too much.

## Decision

Option A.

1. Proofs: each piece names 1-2 commands, never the whole suite. tess runs them on the lane before the land, under 2 min
   each; dev, dev-run and lex never run them; they are counted in the trust score. A proof is bound to the lane tip sha;
   when main moved, the land line carries the same commands as `--test`, so the landed sha is the tested one (default).
   `BOARD_PROOFS=off` in the boss's environment brings back today's land lines; lands of pieces with proofs then count as
   `unproved` (default). A vacuous proof (it passes at the base too) lets the land go and is counted apart (default).
2. Plans carry Facts, Cases and Proof fields per piece, and a platform-facts list the builders read.
3. The builder's read: a Sonnet reader checks each plan as a builder would, before it is handed over.
4. Brief echo: before a big builder part, the builder repeats its brief back.
5. Trust score per job, as raw counts: `trust <job>: landed <n>/<n>; proofs first try <p>/<q> (vacuous <v>, failed <f>,
   unproved <u>); fixes after land <x> (owner <o>, tess <t>, codex <c>, other <r>, unknown <k>)`. An evidence review is due
   after 5 finished jobs, or after any fix the owner found since the last review.
6. Codex gives a plan opinion on every lex plan by default, waited for at most 20 min. Other Codex runs only when the owner
   asks. This is a default the plan took, pending the owner's word.

## Consequences

- Good: an executable check runs a piece before the owner sees it, bound to the sha that lands.
- Good: the causes behind 17 of the 36 defects (platform facts, unstated cases) are written down before the build.
- Good: raw counts show whether the setup improves, without one blended number to game.
- Bad: one short tess run per piece, about 2-5 min more.
- Bad: proof commands are plan text that runs. The board's plan check (`tick-plan.mjs`) refuses a proof that is not one
  printable line of at most 300 characters; tess reads each command before it runs and refuses network, secret and
  outside-folder access; it runs with a scratch home and a 120 s timeout. The land gate runs the same command in the lane
  folder, as `--test` does today.
- Bad: send-backs are not in the per-job score (no cheap record); the evidence review reads them from transcripts.
- Bad: a Codex plan opinion can hold a plan for up to 20 min.
- 0022 stands except for the proof: dev and lex still run no tests. 0037 stands except, for proof runs only, its Decision 4,
  its Confirmation 3 and its consequence "no automatic check runs after a land", and, for lex plans only, its Codex line;
  0025 stands except its decisions 1 and 16 for lex plans.

## Confirmation

- The trust bar: over the last 10 finished jobs of a repo, 0 fixes found by the owner, 0 unproved lands, and at least 90% of
  proofs passed on the first try. `board trust` shows it.
- Reopen this record if owner-found fixes do not fall within 10 jobs.

## Sources

- Plan setup-v3 and its research and evidence files: `web-anthropic.md`, `web-practice.md`, `evidence-defects.md`,
  `evidence-sendbacks.md`, `audit-skills-rules.md`, `oss-set-a.md`, `oss-set-b.md`, `second-opinion-design.md`,
  `design-brief.md`. All are kept outside the repo.
- ADR 0022 and 0037.
