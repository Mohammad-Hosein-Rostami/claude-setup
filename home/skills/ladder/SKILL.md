---
name: ladder
description: Use when the boss routes a new request, an owner-found bug or a lex review verdict - every job starts at layer 1 (lex-brainstorm asks the owner, dev builds fast in small parts) unless the owner names a layer; lex's review of each layer-1 part lands it or sends it to layer 2; layer 3 only after layer 2 is fully used and its first check says go; nothing above 3.
---

The ladder is one straight path. Only lex and dev are in the layers, and work moves in small parts, part by part. Main
agents read only to decide; helpers read and build. No checks, grading or land test sit anywhere on the path: a land is a
rebase, a fast-forward and a push.

Every start, at every layer, opens with the owner's question rounds (skill `brainstorm`, ADR 0049): the layer decides
who asks them, `lex-brainstorm` at layer 1 and lex itself at layers 2 and 3, never whether they run.

## The path

| step | who | does | next |
|---|---|---|---|
| layer 1 ask | `lex-brainstorm` | asks the owner in rounds; the aligned brief lists small parts | build |
| layer 1 build | `dev` | builds each part fast on its own lane, one part after another (parts that share no file may run at once) | review |
| review | lex | lex reads only the part's diff and the aligned brief (a Sonnet reader may do the read) and weighs only a point it flags | `land`: the part lands and goes no higher; `layer2`: layer 2 |
| layer 2 | lex plans, `dev` builds | polishes, fixes or improves that part; it lands | lex reports to the boss |
| layer 3 | lex, only after layer 2 was fully used and finished the job | a first check decides `go` or `stop`; on `go` lex redesigns (`effort: "xhigh"`, `"max"` only when a wrong choice is costly to undo) and `dev` builds | report to the boss; nothing goes above layer 3 |

- The review: the tick prints `start lex check on <branch> (<facts>): send lex the printed brief` for a ready layer-1 lane.
  `board start --repo <repo> --check <branch>` prints lex's brief; lex records `board done --repo <repo> --check <branch>
  --sha <tip> --verdict land|layer2 --why <text>`. On `land` the boss lands the part. On `layer2` the lane holds
  (`hold <branch>: layer 2, start lex on <job>: <why>`) and lex plans layer 2 on it or in its place. Layer-2 and layer-3
  pieces land with no review.
- Layer 3: once every piece of a layer-2 job has landed, the tick prints `start lex layer-3 first check on <job>`. Lex
  records `board done --repo <repo> --check <job> --verdict go|stop --why <text>`; `stop` ends the job.
- Codex runs only when the owner asks in chat; never in the review.

## Pick the start layer

Every job starts at layer 1, which always builds. A layer the owner names wins: "fast" or "layer 1" -> 1; "layer 2" -> 2;
"full path", "deep" or "layer 3" -> 3.

A bug the owner or tess finds after a job is done: the boss decides, and a fix is a new small layer-1 job.

Pixel work (a Figma link or design words) follows the same path in small parts, one per screen section (a header, a list,
a form), each with its own Figma frame: dev-pixel builds the part and checks only its section (a real browser, every
width, `ui-check compare` on its frame). The first part of a new surface sets up the matrix, states file and gallery
(`init --from` copies a matrix); each later part adds its section's rows.

## tess and pixel-qa, outside the layers

tess tests a fully finished feature (its last part has landed) in its own worktree at main's tip, beside the layer runs, and
reports to the boss. The boss starts it on every finished feature unless the owner says it is not needed: the tick prints
`start tess on <feature> (skip if the owner said tess is not needed)` with `board start --repo <repo> --tess <feature> --job
<job>`. The boss starts pixel-qa the same way once a screen's last section is built: one final pixel gate per finished
screen (the full `ui-check run`, `ui-coverage check`, the whole-screen pass and the review page). Neither holds a land or
starts a layer; the boss decides what a finding gets, and a fix is a new layer-1 job.

## Say it and record it

- To the owner, one line: `layer <n>: <why>`.
- Before the start: `node ~/.claude/tools/board/board.mjs ladder --repo <repo> --start <job> --layer <n> --why <why>`.
  `node ~/.claude/tools/board/board.mjs ladder --repo <repo> --move <job> --layer <2|3> --why <why>` only when the owner
  names a higher layer for a running job; the review's `layer2` and the first check's `go` record their own moves.
- Then the rounds (skill `ask-owner`, Brainstorm at the start of a job): layer 1 wakes `lex-brainstorm` with `layer: 1`;
  layers 2 and 3 begin with lex. On `verdict: aligned`, each part in the brief's `parts:` starts its own dev, in order:
  `board start --fix <part> --files <the part's files> --spec '<the part's goal>; aligned: <brief path>'`. `--files` gets the
  part's whole `files:` list as the brief gives it, its partner tests (the tests that pin text the part changes)
  included; the boss never adds or drops a file. A sites-left follow-up or a finding's fix first runs `lex-brainstorm`
  the same way, with the finding.
- Each `<value>` goes in as one shell word: in single quotes, each `'` inside written as `'\''`.

## Sites left

- dev's report line `sites-left: <file:line> <the change>, ...` lists sites of the same rule outside its files and defects of
  its class it found. Each group that shares one rule becomes its own new small layer-1 job, spec `same rule as <run>: <the
  change>`; it may start while the first run lands when they share no file.
