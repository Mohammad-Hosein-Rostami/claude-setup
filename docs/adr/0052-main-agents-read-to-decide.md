# 0052: main agents read to decide

- Status: accepted. Date: 2026-12-01. Owner direction of 2026-12-01 ("i see that opus models engae them self too much").
- Narrows: [0035](0035-lex-helpers-on-opus.md) ("lex reads the code a design rests on itself", already superseded by
  [0040](0040-split-wide-sonnet-first.md)): lex now reads only the lines a design rests on, once a scout found them.

## Context

- The owner's words: "i see that opus models engae them self too much" and "we must spread tasks to helpers, sonnet helper
  and other helpers main agents should not engage them sevs this much for hard and long implementation runs".
- The owner saw 4 Opus main agents at 78k to 113k tokens each within 2 minutes, all reading code. One spent 79k tokens
  finding its piece in `pieces.json`.
- dev runs here used 86k to 281k tokens; a doc-only piece used 86k.
- Two causes: the board's dev brief held only `spec:` and `files:`, so dev had to open the plan and `pieces.json` for the
  piece's checks; and the rule text of dev, lex and max told them to read the code themselves.

## Decision

- Main agents (lex, dev, tess, max) read only to decide and judge (their brief, helper reports, the diffs they check, a
  short range a helper named by file:line to check a claim) and never read code to find or learn it: a `lex-scout` finds
  and maps, the builder reads the code it changes.
- The board's dev brief now carries the piece's plan section and its `proof:` and `guard:` lines
  (`home/tools/board/lib/start-dev.mjs`), so dev opens neither the plan nor `pieces.json` for them.
- No token, call or time caps: the rule says who reads what, not how much (owner: smart, not strict).
- With `codex: yes`, the main agent decides per part, when it splits the work, whether Codex or a Claude helper does it
  (owner, 2026-12-01).
- `home/CLAUDE.md` carries only one short line, because every session loads it and the file has a byte cap
  (`tests/size-caps.test.mjs`). The full rule lives in the four agent files (`dev.md`, `lex.md`, `tess.md`, `max.md`).

## Consequences

- More scout calls, fewer main-agent tokens.
- The owner checks the result after the land: run `node scripts/agent-usage.mjs` on the next dev and lex runs and compare
  their token use with the numbers above.
