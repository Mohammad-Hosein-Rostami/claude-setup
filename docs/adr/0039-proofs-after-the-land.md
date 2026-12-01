# 0039: Proofs after the land, and Codex only when the owner asks

- Status: accepted. Date: 2026-11-29. Owner decisions of 2026-11-29 (plan setup-v3, re-plan 1).
- Supersedes in part: [0038](0038-setup-v3.md): Decision items 1 (proofs on the lane before the land, and the `--test`
  binding) and 6 (Codex by default for lex plans, declined), and the Consequences that rest on them; it withdraws 0038's
  claims on 0025 and on 0037's Codex line, which stand.
- Superseded in part by: [0050](0050-strong-checks.md): at layers 2 and 3 a piece's proof runs once its feature's tests
  have landed, with those tests; a fix piece gets its own proof, with the copied proof as its guard (item 2 here), and a
  piece holds up to 4 proof commands (item 1 here).
- Superseded in part by [0053](0053-simple-ladder.md) (2026-12-01): items 1 to 5 (proofs after the land, proof-fix lines,
  the report hold, `BOARD_PROOFS`): there are no proofs now. Item 6 (Codex only when the owner asks) stands.

## Context

- The owner, 2026-11-29: "we must not wait on tess works, we must always land and keep tess going forward with its test and
  when tess finished its test runs new lands will happen to fix findings".
- The owner declined Codex by default for lex plans (plan setup-v3, Decision 7). Codex stays only when the owner asks in
  chat.
- The owner's later rule of 2026-11-29 ("keep your old rule", commit e91db937): no Codex opinion holds work up. It replaced
  the plan's 20-minute wait for an asked-for opinion.
- 0038 as accepted made the land wait on a proof that tess ran on the lane tip.

## Options

- A. The gate of 0038: proofs on the lane before the land, bound to the lane tip sha. It loses: lands wait on tess.
- B. Proofs on main after each land, in the background; a failure becomes a fix piece. Chosen.
- C. No proofs. It loses: nothing runs a piece before the owner.

## Decision

Option B.

1. When proofs run: on main after the land, in the background, never holding a land or the next piece. A proof runs at the
   sha its land made (the land ledger's `to`), with main before that land (`from`) as its base. This replaces the binding in
   0038 item 1 ("A proof is bound to the lane tip sha; when main moved, the land line carries the same commands as
   `--test`"): no land line carries a proof. Proofs stay commands only (1-2 per piece, never the whole suite), run by tess;
   dev, dev-run and lex never run them.
2. A failed proof: the tick prints a `proof-fix` line (`board start --fix <root>-f<n> ... --found tess --proof-of
   <piece>`, `<root>` the first piece of its fix chain). The fix piece carries the same proof and lands like any piece. At the third failed round of one piece the line
   says lex redesigns it, with no command (the round count is a default).
3. A job's report and forget wait until each landed piece's proof has a result (pass, vacuous, or fail with its fix piece in
   the plan). Lands and starts never wait (default).
4. `BOARD_PROOFS=off` in the boss's environment stops the proof and proof-fix lines and the report hold. Those lands count as
   `unproved` (default).
5. A vacuous proof (it also passes on main before the land) counts as passed and is shown apart (default).
6. Codex: the default Codex opinion on every lex plan (0038 item 6) is declined. Codex runs only when the owner asks in
   chat, and no Codex opinion holds a plan, a land or a start. lex hands its plan in once it is done and stops an opinion
   that is still running (`home/agents/lex.md`, "Codex second opinion"; the `codex-use` skill, item 3).

## Consequences

- Good: no land or start waits on tess.
- Good: no Codex opinion holds work up.
- Bad: a broken piece can sit on main for minutes until its proof fails, and a later piece may build on it before the fix
  lands.
- Bad: the job's report waits for its proofs.
- 0038 stands except its items 1 and 6 and the consequences that rest on them: "Good: ... bound to the sha that lands", "The
  land gate runs the same command in the lane folder, as `--test` does today" and "Bad: a Codex plan opinion can hold a
  plan for up to 20 min". 0025 and 0037's Codex line stand, and nothing of 0025 is superseded.

## Confirmation

- The trust bar of 0038, unchanged: over the last 10 finished jobs of a repo, 0 fixes found by the owner, 0 unproved lands,
  and at least 90% of proofs passed on the first try. `board trust` shows it.
- Also, over the same 10 jobs, at most 1 proof-fix round per failed piece on average.

## Sources

- ADR [0038](0038-setup-v3.md).
- Plan setup-v3 (re-plan 1) and its files, kept outside the repo.
- Commit e91db937 (lex never waits for a Codex opinion).
