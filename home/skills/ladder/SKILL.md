---
name: ladder
description: Use when the boss routes a new request, an owner-found bug or a weak result - pick the start layer (1 lex-brainstorm's question rounds then dev, 2 lex plans then dev, 3 lex redesigns), say it in one line, record it, and move the job up a layer when its check is weak.
---

The ladder sits on top of the agents: each layer is the same team doing more around the work. Start as low as the rules
below allow; a weak result moves the job up, never down; layer 3 is the top. Scores come only from records no builder writes
about itself (proofs, fixes after a land, moves), so a layer is trusted for what it delivered, not for what it said.

Every start, at every layer, opens with the owner's question rounds (skill `brainstorm`, ADR 0049): the layer decides
who asks them, `lex-brainstorm` at layer 1 and lex itself at layers 2 and 3, never whether they run.

## Layers

| layer | who | adds | check |
|---|---|---|---|
| 1 fast | `lex-brainstorm`'s question rounds, then `dev` alone (`board start --fix`), one Sonnet builder (and `dev-docs` for docs) | dev's entry check, a proof dev records before the build, dev's diff review | the proof on main after the land (it must fail before and pass after) |
| 2 planned | `lex` (quoting the owner; its question rounds first), then `dev` per piece | a plan: facts, cases, callers, a proof per piece, the builder's read; a short state design for locks, concurrency, security or data loss | each piece's proof after its land; fix rounds 1 and 2 by dev |
| 3 deep | `lex` at `effort: "xhigh"` (`"max"` only when a wrong choice is costly to undo), then `dev` | a redesign of the area from every earlier finding; Opus for the deciding part and `hard:` parts | the proofs, and one tess review after the last land (`board start --tess <feature>`): a check is really needed here |

Codex, and tess beyond these, run only when the owner asks, at any layer.

## Pick the start layer (first match wins)

First read `node ~/.claude/tools/board/board.mjs ladder --repo <repo>`, with `--files <path,...>` when the owner named files:
whether layer 1 is open or paused, the areas closed for it, and each named file a recent run landed (`repeat:`).

The boss picks every layer itself from the request, the board and the rules below, and moves a run up only on a signal in
Move up (owner rule); the owner never has to name one.

1. The owner names a layer: "fast" or "layer 1" -> 1; "layer 2" -> 2; "full path", "deep" or "layer 3" -> 3. It wins over
   every rule below; say which rule it overrides.
2. Layer 3: a redesign (3 fix rounds on one area); research or a design across areas; a new tool, agent, skill or hook;
   setup-wide work or several features; a hard design or an unclear need.
3. Layer 2: a choice left open (the words ask how, which, whether or why, or two reasonable builds fit); locks,
   concurrency, security or data loss; new state, a store, a lock, a flag, a module or a command; a file every session or
   every land runs (hooks, settings, the land tool, a project's CI, deploy or migration files); an install or a release;
   likely more than 2 files besides the tests that pin them; a `repeat:` file; a closed area; layer 1 paused.
4. Layer 1: the words say what changes and where (one behaviour, one or two files), or the fix of a known finding with its
   repro; also a rule, a format or a wording the words name, even when other files repeat it: dev's entry sweep lists the
   copies, and the ones outside its files become follow-up runs.

Unsure between 1 and 2: take 1 when the doubt is only size (dev's entry check measures it and bounces within minutes), 2 when
the doubt is what to build.

Pixel work (a Figma link or design words) picks its layer by these same rules; the pixel chain (dev-pixel's loop, pixel-qa's
gate, `ui-proof check`) is the same at every layer, so a lower layer is no weaker check. Layer 1: a look change on one or two
files of a surface that has a matrix (copied with `init --from`); its proof is
`node ~/.claude/tools/ui-proof/ui-proof.mjs check --tip <sha>`. Layer 2: a new frame or several surfaces: lex splits the pieces
by file ownership, and the first piece sets up the matrix, states file and gallery.

A bug in what a layer-2 or layer-3 run landed is no new request: it is a fix round of that run (Move up), with no new
`--start` (its `board start --fix` still opens with `lex-brainstorm`'s rounds).

## Say it and record it

- To the owner, one line: `layer <n> (fast|planned|deep): <the rule's words>`.
- Before the start: `node ~/.claude/tools/board/board.mjs ladder --repo <repo> --start <run> --layer <n> --why <the rule's words>`.
  `<run>` is the fix id for layer 1 (then `board start --fix <run> ... --found none` for new work, and `--found owner` or
  `--found tess` with the repro in `--spec` for a known finding) or the job slug you give lex for layers 2 and 3. A start can
  be stated again until the run lands or moves.
- Then the rounds (skill `ask-owner`, Brainstorm at the start of a job): layer 1 wakes `lex-brainstorm` with `layer: 1`;
  layers 2 and 3 begin with lex. On `verdict: aligned`, a layer-1 run's dev start uses its file: `board start --fix
  <run> --files <its files:> --spec <its goal:>; aligned: <its brief:> --found <who>`. Every other `board start --fix`
  (Move up, a tick `proof-fix` line, Sites left) first runs `lex-brainstorm` the same way, with the finding; a printed
  command runs as printed, and its brief goes with an `aligned: <path>` line after it.
- Each `<value>` goes in as one shell word: in single quotes, each `'` inside written as `'\''`.

## Move up

| signal | next |
|---|---|
| dev's `needs: lex to plan <piece> (layer-up 2 (entry\|built): <why>), blocks: <piece>`, or lex-brainstorm's `needs: lex to plan <job> (layer-up 2\|3 (entry): <why>), blocks: <job>` | `--move <run> --layer <its n> --stage entry\|built --why <why>`; a `partial (safe to land: yes)` lands first; then lex (with `aligned: <path>` from lex-brainstorm) |
| the tick's `proof-fix` line of a layer-1 piece | run its `--move` command, then lex with the proof's detail file |
| an owner- or tess-found bug in what a layer-1 run landed (`repeat:` names the run) | `--move <run> --layer 2 --stage landed --found owner\|tess\|spot --why <the bug>`, then lex |
| the same in a layer-2 or layer-3 run | `board start --fix <id> --files <path,...> --spec <the bug and its repro> --found owner\|tess\|spot --job <run> --feature <its feature> [--branch <its repro's test/<topic> branch>]` (rounds 1 and 2 by dev) |
| lex's `needs: lex at xhigh to <task>, blocks: <what>`, or the tick's round-3 line of a layer-2 piece | `--move <run> --layer 3 --stage built\|landed --why <why>`, then lex at `effort: "xhigh"` |
| a fail at layer 3 (the tick's round-3 line, or dev or lex stuck) | stop: ask the owner, with what each layer tried |

A fix piece whose run moves up leaves the tick's queue as `moved up (lex plans it)`; lex's plan brings its new pieces.

`--move` is one-way and refused past layer 3 and at stage entry once the run has landed. A moved brief starts
`layer <n> from <m>: <why>`, then `Job: <run>` (lex's plan keeps the run as its job, with new piece ids, so the board
links its pieces to the run), and names the lower layer's detail files: what landed stays, what was read is reused.

## Sites left

- dev's report line `sites-left: <file:line> <the change>, ...` lists sites of the same rule outside its files and defects of
  its class it found. Start each group that shares one rule as its own new run, picked by the rules above (at most 2 files
  besides the tests that pin them: layer 1; more: layer 2, with the sites in lex's brief), with `--found other` and the spec
  `same rule as <run>: <the change>`; it may start while the first run lands when they share no file. A follow-up is no fix
  round of the first run: the board charges whoever wrote those lines (Scores).

## Spot checks

- A layer-1 run is drawn for a tess review of its feature: 1 in 3 by default; a run whose first proof does not count strong
  (weak, old, vacuous or ungraded) is always picked (unless spot checks are off). The view's `spot checks:` line shows the rate.
- After a layer-1 run's proof passes: `node ~/.claude/tools/board/board.mjs ladder --repo <repo> --spot <run>`. On picked,
  tess reviews the run's feature (`board start --tess <feature> --job <job> --qa review`); a must-fix moves the run up
  (Move up row 3, `--found spot`), and the run's fail stands: a later ok never clears it.
- `board tick` prints both steps: the draw once a layer-1 run's proof passes, then the tess start when it is picked; the
  run's job is not reported or forgotten before them.
- Change the rate only on the owner's word: `ladder --repo <repo> --spot-rate <0-10> --why <the owner's words>` (0 is off,
  1 every layer-1 run).

## Scores and learning

`board ladder` scores each attempt (a run at one layer) from the trust log and the land ledger: `pass` (every piece landed,
each proof passed first try at its landed sha and its grade counts strong (at least 3 wrong builds a breaker showed, every one
caught: home/agents/tess.md Proof mode), no move, no fix under its job and none charged to it (see `fail`)), `unproved` (the
same, but a piece had no proof, only a guard, or a vacuous one, or one whose grade counts weak (or `old`: graded strong before
wrong builds were run, or not graded at all)), `fail` (moved up after a build, a failed first proof at any of its lands, or a fix
found by the owner, tess, a spot check, Codex or another: under
its job (`--job <run>`) at any time, or on lines it landed: once the fix has landed, `git blame` at the fix's base names the land
that wrote each line the fix changed (a fix that only adds lines: the line before each insertion; test files only when it changed
nothing else), and that land's attempt fails, while a line older than every recorded land charges no one; until the fix lands
it charges no one (`board ladder` shows `fixes not landed: <n>`); when git cannot tell, any attempt that landed one of its
files in the 72 h before it; also a picked spot check whose tess review found a must-fix, which a later ok never clears),
`bounce` (moved up before any build: a detection miss, not a quality fail), `open` (not settled yet: a missing land or unknown
pieces keep it open; once every piece has landed, a proof still not run 72 h after the newest land settles it as `unproved`; at
layer 1 also `spot not drawn` until you run `--spot <run>`, and `spot check pending` until tess's review of a picked run's
feature has a verdict). Per layer it shows the last 10 settled attempts. A fix of docs or comments weighs the same as any other:
Markdown here is agent behaviour.
- Narrowing is automatic: an area (a file's folder, at most 3 parts deep) closes for layer 1 when its newest 5 settled
  attempts hold 2 layer-1 fails or 1 owner- or spot-found one; it opens again once 5 newer ones push them out. Layer 1 pauses
  when its last 10 settled attempts hold 3 fails or 2 owner- or spot-found ones; it resumes only through the evidence review
  (`board ladder --reopen --why <what the review fixed>`).
- Widening is never automatic: the evidence review (`board trust --review`) may propose one step (2 -> 3 files, or one kind
  of change from rule 3 to rule 4) only when layer 1's last 10 settled attempts hold at least 9 pass, no fail and at least 2 passes spot-checked clean;
  lex asks the owner with that evidence, and the step lands as a change to this skill.
- Bounces score your picks: 3 of the last 10 layer-1 starts bounced means you pick too low; read their why lines first. A
  layer-2 or layer-3 plan's fast-candidate pieces are picks that may have gone too high: the evidence review reads them beside
  the bounces.

## The owner's line at the end

When a run's last land has its proof result (tess's proof report; a piece with no proof: its land), give the owner
`node ~/.claude/tools/board/board.mjs ladder --repo <repo> --run <run>`'s one line; until the run settles it says `pass so far`
or `unproved so far` with the hours left, and `open (<reason>)` while a land is missing (however long) or a proof result is
missing; once every piece has landed, a proof still not run 72 h after the newest land settles the run as `unproved`.
