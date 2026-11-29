# 0037: Main agents manage, Sonnet builds, tess runs only when the boss starts it, no risk detection

- Status: accepted. Date: 2026-11-29. Owner decisions of 2026-11-29 (plan workflow-v2, Decisions 1-4).
  Supersedes 0031 (Sonnet builds, the Opus leads build what is risky or undecided) as a whole.
  Supersedes in part: 0002 (dev builds glue, shared-file edits and trivial pieces itself), 0010 item 5 (when tess is due),
  0014 (the tick's holds; its interim-helper half stands), 0022 (the quick look after each land; stale pins updated by dev
  itself), 0023 (the fixes job's tess batching by risk), 0025 decisions 5 and 10 (important work by risk and
  `after-redesign`), 0030 (the restructure checks after every land; Sonnet `xhigh` stays out).
- Superseded in part by [0038](0038-setup-v3.md) and [0039](0039-proofs-after-the-land.md) (2026-11-29): Decision 4 and
  Confirmation 3 for proof runs (the tick prints a proof line after each land), and its consequence "no automatic check
  runs after a land" for proofs.
- Superseded in part by [0040](0040-split-wide-sonnet-first.md) (2026-11-29): Decision 2's Opus list (tess, tess-review
  and lex-web run on Sonnet; lex-scout on Sonnet for maps) and "never raised per call" (a part the plan marks `hard:` runs
  dev-part on Opus).

## Context

- The owner, 2026-11-29: main agents "do work but only after a helper did it first"; the main agent "only checks the work
  and again sends the work back"; "it only does the final polishes, even for the deep debug it wont work it self".
- The owner: "too many tess runs ... lets make tess totally manually and only boss decide when a tess agent is really
  needed"; "i rather see resaults my self and mostly test my self".
- The owner: "remove the risky work detection totally".
- The owner: "use opus for hard things and managements and planning and designing and important stuff ... its a waste of
  token to use opus for builds and implementations".
- The boss's count since 12:30 UTC that day: 16 of 22 dev runs gave no building work to a helper. Three rules let dev build
  itself: the trivial-piece line (one file, under about 40 lines), the O1-O4 rows (a risky part went to Opus, so dev built
  it when briefing cost more), and plans with a full code sketch, which dev typed in itself.
- The risk detection was a tool (`home/tools/risk`), `risk:` lines in plans, briefs and reports, the O1-O4 rows of dev's
  model table, the tick's holds on a risky feature's files, tess at once after a risky land, and the Codex write gate.

## Options

- A. Text rules only: keep the board, the risk tool and its holds, and tell the agents the new rules. It loses: the tick
  would still print `start tess` lines and holds, so tess would keep running by itself, against the owner's rule.
- B. Remove the detection and the automatic tess everywhere (tool, board, Codex gate, agent text, tests, docs), make every
  build a helper's, and keep tess whole for when the boss starts it. Chosen.
- C. B, and also remove tess's marks, `board done` and `board start --tess`. It loses: the boss could no longer start tess
  with a snapshot, a mark and a brief, and the owner still wants tess when it is really needed.

## Decision

Option B.

1. Main agents (lex, dev, tess, max) manage: they split, brief, check and send back. A helper does every build, fix, debug
   and review first; the main agent checks each result, sends a gap back to the same helper, and changes code itself only
   for a final polish of a checked result: a defect it names at file:line, about 10 changed lines in all, with no new file,
   function or branch of logic. lex plans and designs itself; its legwork goes to its helpers. A stale pin is updated by
   the helper whose `files:` hold the test.
2. Models: every Sonnet-pinned helper (dev-part, dev-docs, dev-ui, dev-pixel, tess-write, tess-edge, pixel-qa) runs on its
   Sonnet pin, never raised per call. A part a Sonnet run missed twice (one send-back) goes to `dev-debug` (Opus). The one raise kept is
   a `plateau:` return of `dev-pixel`, re-run on Opus on the same branch. Opus: the boss, lex, dev, tess, max, dev-debug,
   dev-review, tess-review, second-opinion and lex-web; lex-scout on Opus for lex's maps (0035).
3. No risk detection: the risk tool is deleted; no `risk:` line in plans, briefs or reports; no O1-O4; no holds; the Codex
   write gate keeps its scope and steering-text checks only; `after-redesign` goes. Kept, as they are no detection: lex's
   state design for locks, concurrency, security or data-loss work, the plan's `THREAT:` line for input that crosses a
   trust boundary, review-checklist's questions for what a change touches.
4. tess is manual: the boss starts it (`board start --tess <feature>`) only when the owner asks or a check is really needed.
   The tick prints no `start tess`, features or commits line and no tess part on the base line; a job whose pieces have all
   landed gets a `report` do line with its `--forget-plan` command and stays remembered until the boss forgets it. Marks,
   `board done`, `--qa` and the snapshot stay. dev's `smoke:` line stays as information for the owner.

## Consequences

- Good: Opus tokens go to managing, planning and checking; builds run on Sonnet; no tess runs by itself.
- Good: fewer moving parts: no risk tool, no holds, no tess-due rules.
- Bad: no automatic check runs after a land; a defect is found by the owner's own tests or a tess the boss starts.
- Bad: a piece may start on the files of a landed feature nobody checked; two lanes on one file are still kept apart by the
  tick's overlaps.
- Bad: a Codex-built part is no longer refused for a risk class; dev-review (Opus) and dev still read every line, and Codex
  runs only when the owner asks.
- A fully landed job of any repository shows a `report` do line until the boss forgets it, also a job landed before this.

## Confirmation

- Over the next 10 dev runs, each gives every build part to a helper (the detail file's `helpers:` line names one per part)
  and lists at most polish lines under `polish:`.
- `node scripts/agent-usage.mjs --repo <abs>` line C7: the `sonnet` lands outnumber the `opus` lands.
- No tess run starts without the boss's own call: every tess description in the agent tree comes from a `board start --tess`
  the boss ran.

## Sources

- The owner's words of 2026-11-29 and the boss's dev-run count, in plan-workflow-v2.md, kept outside the repo.
- ADR 0031, 0030, 0025, 0023, 0022, 0014, 0010, 0002 and 0035.
