# 0053: the simple ladder

- Status: accepted. Date: 2026-12-01. Owner direction of 2026-12-01.
- Supersedes in part: [0039](0039-proofs-after-the-land.md) (proofs after the land),
  [0041](0041-the-ladder.md) (detection, proofs, scores, narrowing, widening and fix rounds),
  [0042](0042-honest-scores.md) (grades, named finders, spot checks, repairs),
  [0044](0044-lower-layers.md) (proof format, fix attribution, scoring tests),
  [0045](0045-proofs-graded-by-wrong-builds.md) (all of it: proof grades),
  [0049](0049-brainstorm-every-start.md) (the layer-up bounce; the question rounds stay) and
  [0050](0050-strong-checks.md) (fix proofs, the `land --test` of test branches, re-grades, tess's tests first).
- Narrows: [0022](0022-dev-builds-it-right-without-tests.md) (its parse check, which "runs none of the code", now has a
  smoke run of a changed live file beside it).

## Context

- The owner, on the checks: they are "so time consuing and unhelpfull". On the reviews: small parts mean "we wont have to
  deep anlyze". On the grading: it "is wrong". And tokens are low.
- Since 0038 each piece carried proofs, guards and grades, a trust log scored every layer, spot checks sampled the passes,
  and `land --test` ran the suite. All of it cost runs and time, and the owner called the grading wrong.
- The owner answered how tess should run with "option 2 i tell u if not needed to use tess": the boss starts it on every
  finished feature, and the owner says when it is not needed.
- On layer 3 the owner said: "layer 3 is only for when layer 2 where fully used and finished a job and will pass to layer 3
  for a first check and check decides if layer 3 should go forward fully or not and we wont go higher than layer 3".
- On the land test the owner changed an earlier answer: "no drop land test ...".
- On Codex the owner said "ok then no need for codex then": the layer checks are lex reading the result, with no Codex.
- On pixel work the owner said "dev still checks its own small section fully responsive and in browser and diff check ...
  but not full run checks".

## Decision

One straight path. Only lex and dev are in the layers, and work moves in small parts.

| step | who | does | next |
|---|---|---|---|
| layer 1 ask | `lex-brainstorm` | asks the owner in rounds; the aligned brief lists small parts | build |
| layer 1 build | `dev` | builds each part fast on its own lane | check |
| check | lex | a Sonnet reader reads only the diff and the aligned brief; lex decides only on a flagged problem | `land`, or `layer2` |
| layer 2 | lex, then `dev` | lex plans; dev polishes, fixes or improves; it lands | report to the boss |
| layer 3 | lex, after layer 2 was fully used and finished the job | a first check says `go` or `stop`; on `go` lex redesigns and dev builds | report; no layer 4 |

- Every job starts at layer 1. A layer the owner names wins. A bug found after a job is done: the boss decides, and a fix
  is a new layer-1 job.
- No proofs, guards, grading, scores, spot checks or trust log. Old `pieces.json` fields `proof`, `guard` and `repairs`,
  and a feature's `risk`, are read and ignored. The boss deletes the saved grading files.
- The layer record is `layers.jsonl`, one plain line per event, with no counts. `board start --check` prints lex's check
  brief; `board done --check` records `land` or `layer2` for a part, and `go` or `stop` for the layer-3 first check.
- tess is outside the layers. The boss starts it on every finished feature unless the owner says it is not needed. It tests
  the feature in its own worktree at main's tip and reports to the boss. A tess must-fix holds nothing; the boss decides.
- A land is rebase, fast-forward, push and sync. There is no `--test`, and an overlap or stray lane lands last with the
  plain land line.
- Pixel work goes in section parts. `dev-pixel` checks only its own section while it builds. The boss starts `pixel-qa`
  once per finished screen for the full run over every state, width and locale. `pixel-qa` never holds a land.
- A changed live file (`home/hooks/*`, `settings/*.json`, `home/tools/land/*`, `home/tools/board/*`) gets one smoke run of
  a few seconds with a scratch HOME and TMPDIR beside dev's parse check. No suite, no grade.
- Kept: the question rounds of 0049, Codex only when the owner asks, and `text-check` as a tool.

## Consequences

- Removed: `board trust`, `board set-proof`, `board done --proof` and `--tests`, `board ladder --spot`, `land --test`,
  `test-gate.mjs` and `tick-tests.mjs`, the proof and spot lines of the tick, and the trust log, replaced by `layers.jsonl`.
  The grading code stays in git history.
- A part has no proof of its own. tess, on the finished feature, finds what is wrong, and the boss decides what to do.
- Each part costs one short lex read, not a proof, a grade and a spot draw.
