# 0044: lower layers find every site; scores charge the run that wrote the lines

- Status: accepted. Date: 2026-11-30. Owner direction of 2026-11-30 (plan lower-layers).
  Superseded in part by [0045](0045-proofs-graded-by-wrong-builds.md) (Decision 6, the 300-character proof cap).
- Relates to: [0041](0041-the-ladder.md) (Supersedes in part: Decision 6's file-window attribution),
  [0042](0042-honest-scores.md) (Supersedes in part: Decision 15, the file window stays) and
  [0039](0039-proofs-after-the-land.md) (proofs run on main after the land).
- Superseded in part by [0053](0053-simple-ladder.md) (2026-12-01): Decisions 1, 3 and 5 to 12 (layer detection, layer-up at
  entry, proofs and guards, fix attribution, scoring tests, spot checks). Decisions 2, 4 and 15 stand.

## Context

- The driver: the owner wants layers 1 and 2 strong enough that work rarely moves up, and the boss to detect the layer by
  itself, never asking the owner to name one.
- What made work miss was almost never a wrong line in the diff. 8 of the 10 recorded repairs were sites the change should
  have touched and did not: a copy of the same rule in another file, a sibling in the same file, a stale phrase. Builders had
  seen several of them and parked them under Suggested.
- No proof can see an omission. 55 of 55 recorded proofs passed, so a proof says the changed lines work, not that no site was
  left behind.
- The 72 h file rule blames the wrong run. It charged followups-1 for `lex.md:128`, a line written on 2026-11-29 by commit
  06f1bbfa, before that run started. The fix touched the file, so every run that touched the file within 72 h took the fail.
- Lanes and helpers of one session share one scratchpad folder. A lane's `proof.txt` was overwritten by another lane twice.
- The cap of 2 commands for proof and guard together made fr-score and fr-spot drop their guards.

## Options

- A. A second Sonnet reviewer of every diff. It loses: the recorded misses were outside the diff, so a reviewer who reads the
  diff cannot see them. The one miss inside a diff (a why-comment) was a Suggested item dropped, which the follow-up rule now
  catches. A reviewer per piece pays for neither.
- B. A sweep of every site, follow-up runs for sites outside the files, and `git blame` attribution of fixes. Chosen.
- C. Widen a layer-1 run mid-run to the sibling sites. It loses: `start --fix` would have to change a claimed piece's files.
  The board change that allows it has a proof that needs a scratch repo, a git identity and two calls, which does not fit 300
  characters, so it could only be graded weak. And a scope that changes mid-run is what left final-round's line numbers stale.

B is chosen: A pays for a read that cannot see the misses, and C changes a run's scope while it runs. The assumption: one
scout reading the whole repository finds the sites that a builder reading its own files does not. The signals that reverse
parts of it are the Reversal lines in Decisions 4, 6, 11 and 12 and the checks in Confirmation.

## Decision

Option B. Plan lower-layers' Decisions 1-12 and 15 are the full source; this is the short form.

- 1. Layer pick: the boss detects every layer itself, and the owner never has to name one. Rule 1 stays only for when the
  owner's words do name a layer (owner, 2026-11-30: "you must detect the layer automatically and go up to layers based on
  need").
- 2. Sibling copies found at layer 1 are never widened mid-run. dev builds the brief's scope and reports each outside site on
  a `sites-left:` line. The boss starts them as a new run, picked by the same rules (default).
- 3. A caller or a pinning test of an interface that a layer-1 change alters is no sibling. It moves in the same piece, and
  over 2 files that is a layer-up at entry, as today (default).
- 4. No second Sonnet reviewer of the diff. Reversal: a spot check or the owner finds a defect inside a diff dev reviewed,
  twice in 10 layer-1 runs (default).
- 5. A read-only acceptance line (grep, `ls`, `wc`, git) and the sweep's greps are reads dev may run in its worktree. Proofs
  and guards stay tess's (default).
- 6. Proof format: `proof` at most 2 and `guard` at most 2, counted separately (was 2 together). 300 characters per command
  stays. Reversal: two pieces in one plan whose behaviour proof cannot fit 300 characters (default).
- 7. Fix attribution: once a fix has landed, the board charges each attempt whose land wrote a line the fix changed, found
  with `git blame` at the fix's base. For a pure insertion it blames the line before. A fix that changed only test files
  charges by those. A line older than every recorded land charges no one. Before the fix lands, or when git fails, the 72 h
  file rule stays. There is no flag: the board computes it from main's history, so nobody can name a cause or clear their
  own fail. An explicit `--cause` loses: it needs `start.mjs` (at its 300-line cap) split, an agent to supply a sha, and it
  lets whoever types it choose who fails (default).
- 8. A docs- or comment-only fix carries the same weight as any other: in this repo Markdown is agent behaviour, and a
  weight is a label anyone can set. Over-blame is fixed by Decision 7, not by a discount (default).
- 9. A layer-1 run whose first proof tess graded weak, vacuous or ungraded is always picked for the spot check, unless the
  rate is 0 (off), which stays the owner's switch. The random 1-in-3 draw is unchanged for the rest (default).
- 10. Tests for the scoring code, written by tess once the attribution lands: `verdictOf`, `attributeFixes`, `changedRanges`,
  `blameFixes`, `pauseOf` with closed areas, and `drawSpot`. The scoring decides where every job runs, its 13 holes were
  found only by reading, and its core is pure functions that small record lists test cheaply (lex's call, on the owner's
  "if you think you need better scoring do it").
- 11. No spot checks for layer 2 yet: a weak layer-2 proof already shows as `unproved`, and sampling costs a tess review per
  drawn run. Reversal: an owner-found defect in a layer-2 run that scored pass (default).
- 12. A layer-1 proof failure still moves the run to layer 2, with no layer-1 fix round: 55 of 55 recorded proofs passed, so
  there is no evidence either way. Reversal: two layer-1 proof failures in 10 whose cause dev-debug names a slip (default).
- 15. Scratchpad file names carry the branch (`commit-msg-<branch>.txt`, `proof-<piece>.txt`; each `/` as `-`), because
  lanes and helpers of one session share that folder (default). Since 014c81a7 (plan ll-names-sites), lex's names carry
  `<job>` instead (`detail-lex-<job>.md`, `reply-lex-<job>.txt`), and tess's carry `<key>` (the brief's job, feature and the
  first 8 characters of main).

## Consequences

- Good: omitted sites get found and fixed as their own runs, not parked or dropped.
- Good: a fail charges the run that wrote the lines, not every run that touched the file.
- Good: a weak proof always gets a look at layer 1.
- Good: guards get their own slots, apart from proofs.
- Bad: a Sonnet scout runs for each dev run and costs tokens.
- Bad: follow-up runs add lanes.
- Bad: blame attribution reads git history. It falls back to the 72 h file rule when git fails or the fix has not landed.
- Bad: a line older than every recorded land charges no one.
- 0041 and 0042 stand, except the parts superseded here. 0039 stands.

## Confirmation

Over the next 10 settled layer-1 runs:

- Spot checks find a defect behind a strong grade at most once.
- No fix is charged by the file rule once its fix has landed.
- At most 3 runs bounce.
- Reopen this record if any fails.

## Sources

- `claude-setup-reports/plan-lower-layers.md` (kept outside the repo, as are the files below): Decisions 1-17 and "Contract
  facts".
- `claude-setup-reports/lower-layers/`: `split.md`, `scout-records.md`, `scout-paths.md`, `scout-scoring.md`,
  `scout-followups.md` and `scout-builders-read.md`.
