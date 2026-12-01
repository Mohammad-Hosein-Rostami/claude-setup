# Daily use

How to work with this setup day to day. Editing the repo itself is in [usage.md](usage.md); install is in
[setup.md](setup.md); every file is listed in [catalog.md](catalog.md), which install generates.

## Start
Start a session with `claude --model <m> --effort <e>`, for example `claude --model opus --effort high` (the usual boss);
add `-c` to continue this folder's last conversation. With several accounts, run `claude-as <name>` in the terminal first.
Keep the model all session (a model switch rebuilds the cache); raise the effort for one hard turn with `/effort`.
Keep extra usage off in claude.ai so nothing can bill credits.

## A normal task
- One task per session. For an unrelated next task, `/clear` or start a new session first.
- The main session is the boss: it hands out the pieces of lex's plan, starts the agents, lands each piece, checks main and
  asks you what only you can decide; it plans and builds nothing itself. It starts four main agents, at most 3 of each at
  once, and `lex-brainstorm` at each start with no lex:
  - `lex` (Opus, high; the boss raises it to `effort: "xhigh"` for a hard design or an unclear need, and to `effort: "max"`
    only when a wrong choice is costly to undo) clarifies, researches, compares, designs and plans, writes the acceptance
    lines and splits the plan into small pieces (`<plan>.pieces.json`: each piece's feature, files and order). It works
    only for the boss and, before it plans, asks you its question rounds (skill `brainstorm`). Work on locks,
    concurrency, security or data loss gets a short state design from it first, even when the build looks clear. It
    splits its research into helpers started at once, each with its own effort
    ([ADR 0040](adr/0040-split-wide-sonnet-first.md)): `lex-scout` (lookups on Haiku; reading, maps, impact lists and
    measurements on Sonnet) and `lex-web` (web research with sources, on Sonnet); a part whose result picks the design
    runs on Opus. lex reads only the lines a design rests on, once a scout found them.
  - `lex-brainstorm` (Opus, high) is lex's question part alone: at the start of a layer-1 job, a fix, or a check or ship you
    ask for, it reads what its questions need, asks you in rounds until nothing is unclear (a job you started ends with a
    short summary and "is this right?"), and writes the aligned brief the work starts from. It never plans or builds and is
    not counted in the cap of 3.
  - `dev` takes one small piece in the lane the boss claimed for it and runs no tests (its piece's proof runs on main after
    the land): before it edits, it reads every
    acceptance line and each input's states, and has a `lex-scout` list every user of what it changes; before it reports, it
    reviews its own diff against each acceptance line. It manages and builds nothing itself but a final polish: helpers
    write every part and read the code they change, each on its Sonnet pin with an effort dev names per call (`medium` for
    an exact edit list or a clear part under about 30 lines, `high` for the rest); only the part a piece marks `hard:` runs
    on Opus at `xhigh`. dev briefs them from the plan, reads every helper's diff before taking it and sends a miss back once
    to the same helper; a part a Sonnet run missed twice goes to `dev-debug` (Opus). A polish is a defect dev names at
    file:line, about 10 changed lines in all, with no new file, function or branch. The other raise: a `dev-pixel`
    `plateau:` return re-runs it on Opus. Line C7 of `node scripts/agent-usage.mjs --repo <abs>` shows the must-fix rate
    per builder. Its helpers: `dev-part` (one part; parts that share a file run one after another), `dev-ui` (screens,
    components, forms), `dev-pixel` (Figma to code; every pixel check and its final gate `pixel-qa` are unchanged),
    `dev-debug` (hard bugs, root cause), `dev-docs` (the docs and user-facing text, written while the code is built),
    `dev-run` (installs, long logs, returned as a short summary) and `lex-scout`; on a job you asked Codex for,
    `dev-review` (Opus) reads each part Codex built before dev takes it, and when no part went to Codex,
    `second-opinion` (Opus) reads dev's finished diff.
  - `tess` runs the quality checks in the background, only on main and one feature at a time, and only when the boss starts
    it: for each landed piece's proof (the tick's `proof` line, below; a proof run is its own short tess, apart from the
    feature checks), when you ask in chat, or when a check is really needed (`home/CLAUDE.md`, "Quality checks", and the
    `qa-plan` skill, "When tess runs"). Beyond the proofs, no tick, land or job end starts it. By default tess does only a quick look: the tests
    the change touched, a type or syntax check, and one read of the diff against the brief and its acceptance lines; docs and
    text only get none. The heavy checks (`full`: the whole suite, edge cases, a deep review, new tests, long checks) run only when you
    ask for them in chat, and anything you ask for runs at once. When a feature that uses Claude first works, dev names a
    `smoke:` line (the command and what it should show) for your own try; tess runs it, 1 to 3 times with real Claude and
    recording each try, only when you ask. tess (Sonnet) plans and judges; its helpers do the work. The quick look uses two of
    them (`tess-run` and one `tess-review`); `full` uses more. The helpers: `tess-run` (the runs, the full suite once per
    tree), `tess-edge` (edge cases), `tess-review` (reviews the code against lex's spec, and in `full` also reads it for
    needless complexity) and `tess-write`
    (writes the missing tests in its own worktree, one per area; tess then proves each one can fail). On a job you asked
    Codex for, `tess-review` has Codex review a feature that is not important first and checks each finding, and
    `second-opinion` (Opus) checks the Codex opinions on landed pieces.
  - `max` (the ship agent; Opus, high) starts rarely: when you call it, or after a job's last land when lex's plan names a
    `ship:` target or you asked for a release, deploy or showcase. It prepares everything (release notes, deploy and rollback
    plans, the exact commands) and never pushes, publishes, deploys or writes to production on its own; it runs one of those
    only on an `owner-command:` line, from your own words in chat.
- Main agents split wide and read only to decide and judge (scouts find and map code, helpers read what they change):
  `lex`, `dev` and `tess` start their helpers at once, mostly on Sonnet or Haiku, each with an effort per call, and use
  Opus only for the parts their files name ([ADR 0040](adr/0040-split-wide-sonnet-first.md)); why they do not read code to
  find it is in [ADR 0052](adr/0052-main-agents-read-to-decide.md). They read `board peers`
  (`node ~/.claude/tools/board/board.mjs peers --repo <repo> ...`) instead of progress messages: lex and tess once at
  their start, dev at its start, at each check point and before its review, to see the lanes, lands and proofs around
  their work.
- Only the boss starts `lex`, `dev`, `tess` and `max`. An agent that needs one asks the boss with a `needs:` line (by message
  while it runs in the background, else in its report); the boss starts it, keeps track of who is on what and sends the result
  back. A `needs: lex` always goes to the boss, which decides whether and when to wake lex.
- The boss works in rounds; each land frees a slot, which it fills at once. The base is the branch checked out in the
  main checkout (main, develop or a feature branch); no command names it. Switching it leaves open lanes on their old base:
  land them after switching back. The tools print every step, so the boss writes no claim, command or brief by hand:
  1. After every agent report or finished background step, after a compaction and when you ask how things stand, it runs
     `node ~/.claude/tools/board/board.mjs tick --repo <main checkout>` (a new plan once with `--plan <pieces.json>`; the
     tick remembers every open plan of the repository). The tick shows the base (`base <name>`), the lanes in flight, each
     job's queue, and ends with `next:` and numbered `do` lines, which replace every earlier one.
  2. It runs each `do` line in order, as printed, and reads each output whole (never cut with `head`, `tail` or `grep`):
     - `land`: only when dev's report says `done`, or `partial` with `safe to land: yes` (its open lines go back in the queue
       as a new piece); never a `blocked` one. The `land` script lands one branch at a time and then prints the next tick:
       the boss goes on with that tick's `do` lines.
     - `start dev`: `board start` claims the pool lane and prints the description and the brief; the boss starts the agent
       with both, whole. No agent makes its own folder. `board start --tess` (a snapshot of the base, and its mark) runs only
       when the boss decides to start tess (`board start --proof` claims the snapshot of a proof run, the `proof` line below).
     - `proof`: after a piece with a `proof` or `guard` lands ([ADR 0039](adr/0039-proofs-after-the-land.md)),
       `board start --proof <piece>` claims a snapshot at the landed commit, or at the land of its linked test branches with their test files, and prints tess's brief; the boss starts tess
       with it, in the background. tess runs the commands and records `pass`, `vacuous` (the proof passes before the land
       too; it counts as passed and is shown apart) or `fail` (`board done --proof`). A proof never holds a land or the next
       start; at most 3 minus the running tess print at once. When a test branch linked to a piece whose first proof passed below
       strong or was vacuous lands after that proof, a `re-grade` line (`board start --proof <piece> --regrade`) runs the proof again with the new tests;
       a failed re-grade gets a fix line like a failed proof.
     - `proof-fix`: a failed proof. For a layer-1 piece its command is `board ladder --move <run> --layer 2 --stage landed
       --found tess`: the boss moves the run up a layer, then starts lex with the job and the proof's detail file. For any other
       piece the boss first wakes `lex-brainstorm` (found: tess, with the proof's detail file), then runs the printed
       command `board start --fix <root>-f<n> ... --found tess --proof-of <piece>` (`<root>` the first piece of its fix
       chain) with an `aligned:` line after the brief it prints; it adds a fix piece that carries that piece's proof and guard
       as its guard, dev records the fix's own proof with `board set-proof`, and it lands like any piece. From the third round
       the line says to start lex to redesign the piece: a layer-2 piece gets a `board ladder --move <run> --layer 3` command
       first, a layer-3 piece stops and asks you instead, and any other piece gets no command. To switch proofs off, set
       `BOARD_PROOFS=off`
       where the boss runs: export it in the shell you start Claude from, or put it under `env` in `settings/local.json` and re-run `scripts/install.sh`. A
       running session keeps the environment it started with. While it is off, a land of a piece with a proof counts as
       `unproved`.
     - `spot`: the spot check of fast-path (layer-1) work. After a layer-1 piece's proof passes (or is vacuous), the tick
       prints a `spot` line that draws it (`board ladder --spot <run>`); 1 in 3 are picked at random, and every one with a weak
       proof (tess graded it weak or vacuous, or did not grade it). A picked one gets a second
       `spot` line that starts tess for a review of its feature (`board start --tess <feature> --qa review`). A must-fix from
       that review counts as a fail of the run, and a later ok never clears it; the job is not done until its spot check is. To
       have every one checked or none, tell the boss: it sets the rate with `board ladder --spot-rate <n> --why <your words>`
       (`1` checks every one, `0` switches spot checks off, and any `n` up to 10 checks 1 in `n`).
     - `resume`: an agent that ended with work left; the boss sends it what it needs by SendMessage. A notice that an agent
       only waits on its own background work is no report: no tick and no words (helper results for it that reached the
       boss go to it by SendMessage). A waiting notice whose result holds a finished report (a `verdict:`, `main:` or
       `done ... :` line) is that report, and the boss takes it like any other.
     - `release`: a tess snapshot still locked after an hour with no tess on it.
     - `land <test branch>`: a passing `test/<topic>` branch from tess's `land: test/<topic>` line, landed with `--test` and the whole test command.
     - `sync`: the machine sync; `land` starts it by itself after each land in this repository, so the do line comes only
       when it did not start or failed; `sync failed` is told to you once and becomes a fix (`lex-brainstorm`'s rounds,
       then `board start --fix`).
  3. Beyond the proofs, tess runs only when the boss starts it (`board start --tess <feature>`): when you ask, or when a
     check is really needed.
     It tests its feature in its snapshot, never in the main folder, which keeps moving as pieces land. When you asked for
     `full`, only one of them runs the full suite (`suite: yes`); the others reuse its result. tess answers `main: ok` or
     `main: must-fix <n>`, records it with the brief's `done:` command and frees its snapshot with `release:`. The boss
     re-checks a must-fix on the newest main, then wakes `lex-brainstorm` and, on its aligned brief, starts its fix with
     `board start --fix --found tess` (`--found owner` for a bug you found; in its feature, on its repro's
     `test/<topic>` branch when it has one); when the bug is in what a layer-1 run landed, the boss moves that run to
     layer 2 instead and starts lex (the `ladder` skill's Move up). A finding that comes back after its fix landed gets
     a second fix with dev at effort `xhigh` and `repeat: <the first fix's sha>`
     in its brief, so dev has `dev-debug` find the root cause first; after 3 rounds on one area, lex redesigns it.
     Once every piece of a job has landed and each landed piece's proof has a result (pass, vacuous, or fail with its fix in
     the plan), the tick prints a `report` do line: the boss reports the job to you, adds the open questions, follow-ups and
     what was not run (the line counts the proofs passed on the first try and the fixes after the land), and runs that
     line's command (`board tick --repo <repo> --forget-plan <path>`) to forget the job. The tick never forgets a job itself.
     `node ~/.claude/tools/board/board.mjs trust --repo <main checkout>` shows those counts per job and whether the last 10
     finished jobs meet the bar (0 fixes you or the spot check found, 0 unproved lands, a strong first try for at least 90% of
     proofs: a pass on the first run that tess graded `strong`); `--review` prints the brief for the evidence review the boss
     gives lex (due after 5 finished jobs or any fix or move up that you or a spot check found).
  4. A report's `questions:` go to you (skill `ask-owner`); a `needs:` line starts that agent with the description
     `<type> for <asker id7>: <task>`, so the board keeps who asked after a compaction. A failed step (a land or a claim
     refused, a sync that failed) is told to you once and becomes a fix (`lex-brainstorm`'s rounds, then
     `board start --fix`).

  A small fix with no plan: after its question rounds, write the fix's description, ending `; aligned: <the aligned
  brief's path>`, to a file first. `node ~/.claude/tools/board/board.mjs start --repo <abs> --fix <id> --files
  <path,...> --spec "$(cat <file>)" --found owner|tess|spot|codex|other|none` claims the lane and prints dev's brief;
  `"$(cat <file>)"` passes the text whole, quotes and all. The fix joins the repository's `fixes` job. `--found` is
  required: who found the defect, or `none` for new work or a planned follow-up (no defect). Each other `<value>` is
  one shell word: single quotes, each `'` inside written as `'\''`.

  The tick's `agents` and `job` lines answer "where are we" and "how long": the agents running and for how long, each job's
  pieces landed, in lanes and waiting, its features checked, and its pace measured from the land ledger
  (`pace unknown (fewer than 2 lands)`; never a guess).
- The briefs the tools do not print:
  - `lex`: the first line `analysis: <question>` or `plan: <request>`; then `repo:`, `out: <abs plan path>`,
    `aligned: <path>` (when `lex-brainstorm`'s rounds ran first), `open plans:` (the pieces.json paths of the tick's
    `job` lines), your words quoted, and `codex: yes` only when you asked for Codex.
  - `lex-brainstorm`: `brainstorm: <job>`, `for: dev|tess|max`, `layer:` (dev), `repo:`, `out:` (the aligned brief's
    path), for a fix `found:` and `finding:`, `decisions:` (the answers so far), then your words quoted.
  - `max`: exactly the fields of its Brief (`home/agents/max.md`): `mode:`, `repo:`, `target:`, `base:`, `spec:`, `tess:`
    (the latest verdict and its sha), `worktree:`, `BASE:`, `BRANCH: ship/<topic>`, `codex: yes` only when you asked for
    Codex, and `owner-command:` only from your own words in chat. Its folder is a pool claim of `ship/<topic>`
    (`node ~/.claude/tools/git-tidy/git-tidy.mjs lane claim --repo <main checkout> --branch ship/<topic>`).
- The boss picks each job's layer with the `ladder` skill and tells you in one line: 1 (fast) is `lex-brainstorm`'s
  question rounds, then `dev` alone with one builder and no plan, 2 (planned) is lex then dev, 3 (deep) is lex's
  redesign at `xhigh`. dev checks a layer-1 job again once it has read the code, and bounces it to lex before building
  when it is bigger (`lex-brainstorm` does the same when your answers show it); a weak result (a failed proof, a bug
  you find) moves the job up a layer. The boss picks the layer; naming one ("fast", "full path") still wins.
  `board ladder` shows each layer's last 10 results ([ADR 0041](adr/0041-the-ladder.md)).
- After 3 rounds of fix and review on one area, the boss stops patching and sends the area to `lex` for a redesign.
- Helpers are not counted. Two lanes or helpers never change the same file at once. Technical choices are made and stated in one line; your decisions are asked.
- Landing is one script call, not an agent: the `land` script (`home/tools/land`) rebases the branch, fast-forwards it with
  `git merge --ff-only`, deletes the landed branch and keeps its pool folder for the next lane. `--test "<command>"` runs a
  test on the rebased tip first.
  Run the full suite that way when the base and the lane changed the same files; without `--test`, `land` lands after the
  rebase. A piece's proof runs after its land, on main, never before it. A rebase conflict is reported first. A machine
  sync, where your setup has one, brings your other machines along (`docs/setup.md`, "Sync the machines").
- UI work is checked as closely as the change needs, by the check plan (`node ~/.claude/tools/ui-proof/ui-proof.mjs plan`, rules
  in `home/standards/ui-checks.md`): nobody labels the work; the request, the diff and the screens it reaches decide. A docs page,
  tests or config need no UI proof (none); a dependency bump or a "no visual change" request needs identical renders before and
  after (same); logic, text or look on a screen with no design needs before and after renders with no new problem (render); a new
  screen or state takes the `dev-pixel` compare loop and the `pixel-qa` final gate (visual). A design word in the request, or a
  look change on a screen with a Figma frame, takes the full pixel-perfect path, unchanged: `figma-pixel-perfect`, `ui-check run`
  rounds until every state passes, then the `pixel-qa` final gate on the tree that lands (pixel).
  Pixel work picks its layer like any other job; its checks are the same at every layer (`dev-pixel`'s loop, `pixel-qa`'s gate).
  `ui-quality-pass` runs before done at every depth but none (under same as a review that lists `follow-up:` lines).
- Agents have full access: commands run with no permission prompt, and the rules stay as instructions. The `git-tidy` check
  at session start names the lanes that are not landed yet.
- While agents run you can keep talking to the boss: it answers and asks without stopping the agents. A command that may run
  over 3 minutes goes to the background with its `timeout` set (at most 2 h). A helper's reply that says it `is waiting on its
  own background work` is not its result: the agent that started it keeps a keep-alive running until it returns.
- The final answer says what changed and what was not run. No recap of the process.

## Questions
- Every job and fix starts with question rounds (skill `brainstorm`): `lex` asks them itself at layers 2 and 3,
  `lex-brainstorm` at layer 1, for a fix and for a check or ship you ask for. A round holds every question it can ask then,
  in plain words; your answers can open a next round, until nothing is unclear; "enough, start" ends them at any time. A
  job you started ends its rounds with a short summary (the goal, every place it changes, how you will see it worked, what
  is out) and "is this right?". A fix our checks found asks you only when something is unclear.
- Any other agent that needs you later stops and returns a `questions:` block: each question in plain words, what it
  blocks, 2-4 options with the recommended one first, and a preview when the choice is a layout.
- The boss asks them in one batch in the terminal and sends your answers back to the agent.
- A question with no answer in time (5 minutes): a small, reversible choice takes the recommended option, marked not
  confirmed and asked again when you are back; a place found to fix is included; a choice between different builds, or a
  big or deleting one, waits for you while other jobs go on; the closing summary with no answer lets the work start,
  marked not confirmed. Agents have full access, so there are no permission prompts to answer; `max` still runs an
  outward step (push, publish, deploy) only on an `owner-command:` line.

## Long or unattended runs
- Run long or unattended sessions in a plain terminal app (or tmux), not an editor's built-in terminal: closing or
  reloading the editor window ends every session in it. Resume with `claude --model <m> --effort <e> -c`.
- A question (AskUserQuestion) is Claude Code's own terminal question; there is no popup (it was removed on 2026-11-25: its
  PermissionRequest hook kept Claude Code from waiving the dangerous-rm prompt). Left unanswered it auto-continues after 5
  minutes (`askUserQuestionTimeout` "5m"; the CLI also takes one or ten minutes, or never, but not two), Claude is told
  nobody answered and takes the "(Recommended)" option, marked UNCONFIRMED. The timer does not count down while that
  terminal window is focused and starts again after any keypress; it never starts in a background session, in screen reader mode or while the
  session is connected to Remote Control (those questions wait for an answer). The recommended option is chosen to be safe
  with nobody there. For a big or deleting change the recommended option is "wait for the owner", so a timeout pauses only
  that part (skill `ask-owner`).
- `tess` runs only when the boss starts it (each landed piece's proof, else when you ask or a check is really needed),
  always in the background, on main, and reports to the boss. Nothing waits for it
  to land. When it finds a real bug, the boss starts the fix at once and tells you in one line.
- A long job with nobody watching runs as a normal boss session: the boss plans with lex, runs the round loop and manages
  the agents until the job is landed, waits on you or stops with a reason. The old runner tool was removed on 2026-11-29
  (ADR 0033).
- To bring your other machines along after every landing: in this repository `land` starts the machine sync by itself
  (`--no-sync` skips it); to run it by hand, run it on the machine you landed on, in the repo folder, as `docs/setup.md`
  ("Sync the machines") gives it; it never pushes.

## What to expect from agents
- Agents get one full brief (acceptance lines, failure cases, defaults) and finish it instead of stopping to ask about
  technical details; each default they took is listed in the report. Only your decisions (scope, money, irreversible,
  credentials) reach you. Expect fewer status messages.
- Before reporting, an agent re-reads its own diff against the spec. A finding you or the boss raise goes back in one message.
- Saying that a fix did not hold ("still wrong", "i told you before", "third time") makes the agent reproduce the exact
  symptom first and check it before it replies.
- To watch a session's agents in a browser, run `node ~/.claude/tools/agent-page/agent-page.mjs` (macOS or Windows, any folder;
  Ctrl-C stops it). Each agent shows its state in plain words (`What the states mean` on the page explains them): `working`,
  `waiting` on its helpers or a background command, `needs an answer`, `reported` (waits for its manager's decision), `sent
  back`, `accepted`; `taken over`, `dropped`, `stopped` and `failed` are final; `stale` means no record for over 3 hours while
  not finished, so it most likely ended without a final record. Filters pick agents by state, type, model, text and time. The
  page is read-only and temporary ([README](../home/tools/agent-page/README.md)).

## Restructuring a repository
Say what to remove or merge ("remove Nx", "merge the apps into one project") and the `repo-restructure` skill loads.
- lex writes lists of what to delete, keep and propose (it asks before deleting anything you did not name); dev only
  builds, and tess records a baseline at the base (install, typecheck, lint, build; the tests in the last check) and
  re-runs the checks on main after a land when the plan's `qa:` asks for it or the boss starts one; each batch's proof runs
  on main after its land.
- Each step is a small commit you can revert alone; files git does not track are never touched without your yes.
- Env files are compared by variable name only, and a final sweep greps hidden folders for leftovers of the old layout.
- You can run the two checks yourself: `node ~/.claude/tools/refs/refs.mjs check .` (paths that point nowhere) and
  `node ~/.claude/tools/env-names/env-names.mjs diff <saved-file> .` (env names added or removed).

## Clean git history
History stays one straight line: no merge commits, no branch merged into another.
- Agents commit on their own branch; the boss lands each branch with the `land` script (rebase onto the base, then
  `git merge --ff-only`), one at a time, which then deletes the landed branch and keeps its pool folder for reuse.
- Ask "clean up the git tree" and the `git-linear-history` skill loads; it backs up first and proves the tree is unchanged.
- The two commands: `node ~/.claude/tools/git-tidy/git-tidy.mjs check` (what is left to clean) and `... prune --apply`.
- Agents never push by hand; land pushes main after each land and a hook pushes each lane branch after a commit
  (ADR 0051).

## Codex
No session uses Codex unless you ask for it in chat for that job: it is never the default, and everything works without it,
so a machine or a teammate with no Codex runs the same job on Claude alone.

Say "use codex" (for example "build this, use codex") and the boss adds a `codex: yes` line to that job's `lex`, `dev`,
`tess` and `max` briefs. The `codex-use` skill then says what each of them does, and Codex runs only through
`home/tools/codex/codex.mjs` ([README](../home/tools/codex/README.md)).

Codex sits at the fourth layer: the boss starts lex, dev, tess and max, they start Claude helpers, and only those helpers
start a Codex agent (`lex-codex`, `dev-codex`, `tess-codex` or `max-codex`); each Codex result is checked by that helper
and again by the main agent, except Codex's opinion on dev's diff, which a tess the boss starts after the land checks with
its `second-opinion`:
- `lex`: its `second-opinion` (Opus) gives its own opinion and runs one Codex pass under it: an independent design when
  the job has two or more credible options, else a second opinion on the written plan. lex weighs both, and stops it if
  its plan is done first.
- `dev`: on a piece that is not important, Codex builds the plain code and config parts (at most 2 at once) under a
  `dev-part`, which checks each one; then an Opus `dev-review` reads it before dev takes it: pass, a fix by a `dev-part`,
  or a rebuild by a `dev-part` (both on its Sonnet pin). On an important piece, or when no part went to Codex, dev's
  `second-opinion` (Opus) reads the finished diff and starts a Codex review of it that runs on after dev reports.
- `tess`: on a feature that is not important, `tess-review` has Codex review first and checks each finding (on a Codex
  fallback it reviews by itself); Codex writes the tests only when you asked for tests, under `tess-write`. On an important
  feature tess's `second-opinion` gives a second opinion on tess's check plan, with Codex's under it. tess's
  `second-opinion` also checks the finished Codex reviews of landed pieces, and tess weighs them.
- `max`: its work is important, so Codex only gives a read-only opinion: max's `second-opinion` reads its release
  readiness review, with Codex's opinion under it, and max weighs both.
- Test runs, typechecks, builds, repros and checks stay on Claude (`tess-run` on Haiku, edge probes on `tess-edge`).

Important work gets only a read-only Codex opinion when you ask, never a Codex edit: a `Fix:`, any change to steering text
(agent files, skills, rules, CLAUDE.md, AGENTS.md, `.claude/`, `.codex/`, settings) and `max`'s work. In this repository
most work is steering text, so Codex gives only opinions here.

No Codex opinion holds up a piece: Codex's opinion on dev's work runs detached; a tess the boss starts later weighs it (its
`second-opinion` checks it), else the boss's final answer lists it. dev waits only for Claude reads: the
`dev-review` of a Codex-built part and its `second-opinion`'s own read.

The stop line: Codex does not start at 90% of any usage window of the ChatGPT plan, because past the plan's limit ChatGPT
spends the account's credits automatically and there is no switch to turn that off. With Codex missing, not logged in with
ChatGPT or near the limit, everything goes on with Claude and the report says `codex: not used (...)`; nothing retries or
waits for a reset.

How it is measured ([ADR 0025](adr/0025-codex-collaboration.md), "Confirmation"): the `dev-review` verdicts on Codex parts,
tess's must-fix rate on features with a `Built-by: codex` commit, Claude tokens per land on Codex jobs, opinions never
weighed, and the runs log (`~/.claude/state/codex/runs-<YYYY-MM>.jsonl`: each Codex run's mode, outcome, time and usage).

The install also turns on OpenAI's Codex plugin (`codex@openai-codex`), whose commands you start yourself:
- `/codex:review`: a read-only Codex review of your uncommitted changes, or of the branch with `--base main`.
- `/codex:adversarial-review`: a read-only review that challenges the design; add focus text, such as
  `look for race conditions`.
- `/codex:rescue`: hands a task to Codex (investigate a bug, try a fix) through the `codex:codex-rescue` agent.
- `/codex:transfer`: carries the current session over to Codex and prints a `codex resume <id>` command.
- `/codex:status`, `/codex:result` and `/codex:cancel`: follow, read or stop a Codex job started with `--background`.
- `/codex:setup`: checks that Codex is installed and logged in.

Codex use counts against the usage limits of the ChatGPT plan that `codex` is logged in with.

Each machine needs this once: install the `codex` CLI (`npm install -g @openai/codex`), run `codex login` (sign in with
ChatGPT; an API key bills per use, and the helpers refuse it), then run `/codex:setup` in a Claude Code session. The review
gate (a Stop hook that keeps Claude from stopping until a Codex review passes) stays off: do not run
`/codex:setup --enable-review-gate`. Why, and where the plugin keeps that choice: [plugins/README.md](../plugins/README.md).

## Keeping context
- Auto-compaction runs at a 400000-token window (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`); the status line shows the
  context size. Run `/compact` at a natural seam, not mid-step.
- Phase change, repeated compactions or `/clear`: run the `handoff` skill, then `/clear` and say
  "continue from HANDOFF.md". The note pastes the session's agents with their branches and folders from
  `node ~/.claude/tools/board/board.mjs show --refresh`. Run `show [--session <id>] [--refresh] [--json]` yourself any time to
  see the board as plain lines.
- Start a fresh session for an unrelated task, or when context is large and the next step is a new phase.

## Resume after an exit or an account switch
Finished work is on disk, so an exit, a usage-limit stop or a switch of account loses none of it: the branch tips, the
commits on them and any `HANDOFF.md` note.
1. Start the session again: `claude --model <m> --effort <e> -c` (or `claude --resume <session id>`) in the same folder. After a
   switch of account, start it in the same folder with the other account.
2. Say "continue": the boss reads the hand-over note and the branches, continues a stopped agent once with SendMessage, and
   otherwise starts a fresh one with the brief and `git diff <base>...<branch>`.

## At a usage limit
Wait for the subscription reset. Never turn on credits, `/fast`, or `/code-review ultra`. A Fable cap means a new start
on Opus (`claude --model opus --effort high -c`), not credits.

## After changing the setup
- Skills, agents, rules, standards, hooks and tools are live through symlinks: new edits apply at once, and hook scripts
  run fresh on each call.
- Settings, hooks config, CLAUDE.md, agents and plugins are read when a session starts: restart open sessions (`/exit`,
  then `claude -c`).
- `~/.claude/settings.json` is a merged copy: change `settings/base.json`, then re-run `scripts/install.sh`.
- Because the repo is live in every session, edit hooks and tools in a git worktree: a pool lane
  (`node ~/.claude/tools/git-tidy/git-tidy.mjs lane claim --repo <repo> --branch lane/<name>`) or
  `scripts/lane-new.sh <name>`, which makes one on `lane/<name>` and installs the tool dependencies. When the suite is green,
  land it with the `land` script (rebase onto the base, then `git merge --ff-only`).

## Another machine
`git pull`, then `scripts/install.sh` (Windows PowerShell:
`powershell -ExecutionPolicy Bypass -File scripts\install.ps1`). To check the machine, ask `tess` for a setup check.

On Windows without Developer Mode the installer copies files instead of linking them, so they do not follow later
edits: re-run the installer after every pull. Not yet tested on Windows: `install.ps1` has not been run there, and the
tests have not been run there (`tests/pin-home.mjs` and the warm-exec fakes assume POSIX scripts).

## Where things are
- Reports from agents and audits: `~/Desktop/claude-setup-reports/`.
- What exists: [catalog.md](catalog.md), generated by install (`node scripts/catalog.mjs write` rebuilds it). Problems: [troubleshooting.md](troubleshooting.md).
