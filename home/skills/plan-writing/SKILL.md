---
name: plan-writing
description: Use when writing a build plan and its pieces.json for dev and tess - the plan's sections, each piece's fields, acceptance lines that can fail, and the contact check against the real code before handoff. Preloaded by lex.
---

A plan is done when a Sonnet builder can build each piece without a guess and tess can check it with only its proof. Plans
fail on contact with the code: a test or text that still pins the old behaviour, a new rule an existing case breaks, a caller
left out, a platform fact from memory, a check that cannot fail. Ground each claim in a file you read or a command you ran.

## The plan file

`## ` sections in this order (`spec: <plan>#<section>` links to one):
1. Status: date, repo, base sha, and what landed or changed since (a re-plan edits the plan in place and says so here).
2. Decision and why (at most 8 lines), the owner's `you will see:` lines, and Decisions: each owner answer and each default
   taken, numbered, as `<question>: <answer> (owner | UNCONFIRMED, default)`.
3. Reuse inventory, Contract facts, the state design (locks, concurrency, security or data loss) and one `THREAT:` line per
   feature whose input crosses a trust boundary: the boundary each input crosses, what can go wrong there, the answer (mitigate,
   remove or accept) and the check that shows it.
4. Unconfirmed: each fact not checked, why it could not be, the default taken and the signal that reverses it. A fact a
   command or the installed docs can settle is checked, not listed.
5. Pieces, then Contact check, Pre-mortem, Risks, `needs-from-<owner>:` (changes only another plan or team may make), `ship:`.

## A piece

A plan adds no tests: no new test case or file, no test-first piece and no `test/<topic>` branch, unless the owner asks for
them. An existing test that pins a rule a piece changes is in that piece (Stale pins), so dev updates it by reading, without
running it (the Pieces section tells dev so).

`### <id>: <outcome> (feature <f>; after <ids>)`, then: A piece the ladder's layer-1 rules (ladder skill, rules 3 and 4) would
let dev take alone ends its heading with `fast-candidate`, so the evidence review counts picks that went too high.
- Files: every file it changes, new ones marked `(new)`, with the tests that pin its old rules and the docs, comments and help
  text it makes stale.
- Rule: one `old -> new` line per behaviour it changes (output, exit code, default, flag, refusal, format); `none` if none.
- Changes: one line per file; exact names, signatures (no bodies unless the spec fixes the algorithm), values and user-facing
  text, so a builder can do only one reasonable thing; never `TBD`, `as needed`, `handle errors`, `similar to` or `etc.`.
- Facts: each platform fact it rests on (git, shell, Claude Code, a library) with its probe or doc (traps: `platform-facts.md`).
- Stale pins: each `file:line` of an existing test that pins an old rule, as `old -> new`; `none: <search used>` when there is none.
- Acceptance: each a line to read (what, where) or a near-free command (a grep, `ls`, git, `wc`, `node --check`) with the exit
  it must return, never a test run; a line about what a command prints names that command and the text to read, never a grep of
  the source that prints it; lex dry-runs them at the base, and the boss, the owner or a tess the boss starts reads them after
  the land. Each fails on the base or on a broken change.
- Proof: at most 4 `proof:` and 8 `guard:` commands, run by tess on main after the land (never lex or dev; a failure becomes a fix piece):
  `proof:` exits 0 once landed, non-zero before, and is strong only when it catches every wrong build a breaker can show (tess.md
  Proof mode: a value or edge changed, a site left on its old form, the change not in force, a clause deleted, the meaning
  flipped) and passes a rename or re-wrap: run the changed code or read the text where its reader gets it, check every changed
  file and both sides of each limit or filter, check rule text by meaning with `text-check` (its README), never grep source for a
  behaviour; a proof that records its own verdict, or checks only an exit code or usage text of a change that does more, is weak, and tess
  grades it so; each command at most 1000 characters; `guard:` existing test files of the area that must stay green. Each under 2 min, no
  network, secret or write outside its folder and `$TMPDIR` (a folder it needs is made under `$TMPDIR` and removed by
  the command); `Proof: none (<why>)` only when nothing runnable shows it.
- Cases: each input and state it meets (empty, missing, huge or hostile input, two runs at once, existing state, a crash midway)
  with the result expected; the P-ids of `~/.claude/rules/principles.md` that fit; `helpers:` and their files;
  `hard: <files or function>: <why>` on the one part only Opus should build (dev raises just that part, never to Codex).

One outcome per piece. An interface lands with its callers, tests and docs in the same piece, never in a later docs piece;
one too big for that goes expand, migrate, contract: add the new form, move the callers, then remove the old, each a piece.

## pieces.json

`<plan>.pieces.json` beside the plan (or the path the brief gives); `board tick` reads the fields below and `branch`, and
exits 2 when the plan it is given with `--plan` has an empty `files`, an `after` cycle, a bad `waits` or a bad proof:

```json
{ "job": "<slug>", "repo": "<abs>", "base": "<40-hex>",
  "features": [{ "id": "login", "qa": "<qa value, only when the owner asked>", "spec": "<plan path>#<section>" }],
  "pieces": [{ "id": "lgn-1", "feature": "login", "files": ["<repo-relative path>"], "after": ["<piece id>"],
               "waits": ["<branch of another job>"], "proof": ["<command>"], "guard": ["<command>"],
               "repairs": [{ "job": "<slug>", "piece": "<id>", "found": "tess" }], "acceptance": "plan section <piece id>" }] }
```

`base`: the sha the plan was first written on (a re-plan keeps it). `branch`: only for a `Fix:` on an existing repro branch or
a test branch the owner asked for. `waits`: another job's branches that must land first (at most 16); the tick checks each
name and holds the piece until each has a land in the repo's land ledger (its `queue` line shows `waits <branch>` for the rest).
`proof`, `guard`: its Proof commands (one line each, at most 4 proof and 8 guard). `repairs`: for a piece that repairs a defect an earlier
landed piece shipped (from the records, a tess finding, an owner report): that job, that piece and who found it; board trust
and board ladder count it against that job. No other field. Ids start with a short job prefix, and every other piece's branch,
`lane/<id>`, is new: `git branch --list <branch>` and `grep -l '"branch":"<branch>"' ~/.claude/state/land/*.jsonl` print nothing.

## Contact check

Before the report; each result, with its command, goes in the plan's Contact check section.
1. Old forms: for each changed name, text, flag, exit code, default or rule, grep its old form in code, tests, docs, agent and
   skill text, READMEs and comments (and one `lex-scout`, `model: "sonnet"`, `effort: "high"`, per feature, given each new or
   changed rule in one plain line, not its words, lists every place that states, implements, pins or documents it in any words,
   with file:line and its search; its table goes in this section), and find the test files that import, start or read by path
   the changed file; for a new rule, the rules already on its topic. Each hit is in a piece (a test that pins the old form under
   its Stale pins), or named out of scope with why. A piece that repairs what an earlier job's piece landed wrong names it in
   `repairs`.
2. Callers and siblings: every caller of a changed interface (code, CLIs, the agent and rule text that tells someone to run
   it, the loop that runs it, its error and missing-input paths) and every other place that does the same operation.
3. Rules against cases: evaluate each new rule or predicate on every existing test case of its area, first the cases it
   must not match. A rule that can delete or overwrite data also gets a probe in a scratch copy.
4. Acceptance dry-run: run each acceptance command at the base, read each reading line there and write what each shows now. A
   line the base already passes, or a broken change would pass, is rewritten. Proofs are not run: for each, say why it fails
   there and, per kind of wrong build the diff allows (Proof above), the one it catches and how.
5. Fit: `git -C <repo> ls-tree -r --name-only <base> -- <files>` lists every file not marked `(new)`; on a scratch clone (`git
   clone -q --local <repo> <scratch>/clone`), with no session id and a scratch HOME, the tick does not exit 2 (it checks
   `files`, `after`, `waits` and proofs): `env -u CLAUDE_CODE_SESSION_ID HOME=<scratch>/home node ~/.claude/tools/board/board.mjs
   tick --repo <scratch>/clone --plan <abs pieces.json>`; no two pieces with no `after` path between them share a file (the
   tick does not show that yet); the open plans the brief names share no file without a `waits`.
6. Builder's read: one `lex-scout` with `model: "sonnet"` gets only the plan and the repo and, per piece, lists each line where
   it would guess, each question it would ask, each name it cannot find and each site of the same rule the piece leaves out;
   each gets an answer written into its piece.
7. Fresh: read the base sha again last, also after any Codex or owner change or a decision added once pieces were written
   (re-run checks 1 and 2 for its rule and edit each piece it touches); when it moved, `git diff --stat <old>..<new>` and
   re-run checks 1 and 2 for what it touched.

## Pre-mortem

Assume dev stopped on this plan, or tess found a must-fix after a land: write the likeliest reasons (at most 7), each with the
step that now prevents it or why the risk is accepted. Look first at: a test or text still pinning the old behaviour; a rule
an existing case breaks; a caller or sibling left out; the first run on existing state (old installs, records not written
yet, a removed protection with nothing in its place yet); two runs or two plans at once; an error or missing input read as
empty or passed; an acceptance line or proof that cannot fail; a fact from memory.
