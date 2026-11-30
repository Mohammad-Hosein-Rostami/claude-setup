# board

The status line's engine: a detached refresh writes each session's board file, `show` prints it as plain lines, `tick` is
the boss's sync of the base (the branch checked out in the main checkout), its lanes and the plan, `done` is tess's record
that it returned or of a proof run's verdict, `peers` is a short read-only status of the other lanes, lands and proofs, and `start` claims a piece's lane or a tess snapshot (for a feature's check or a landed piece's proof run; or first adds an off-plan fix as a piece) and prints
the brief to send. `trust` shows each job's lands, first-try proofs and fixes after land and when an evidence review is due,
`ladder` records and shows each run's layer and draws the spot check of a layer-1 run, and `set-proof` gives a fix piece its own proof.

The engine behind the status line: which agents run and the git state of the session's worktrees, in one small file the
status line reads (`~/.claude/state/board/<session>.json`, at most 48 KB). Node 22, no dependencies.

Run: `node ~/.claude/tools/board/board.mjs refresh --session <id> [--force]` rewrites the board file. You rarely run it by
hand: `home/statusline.mjs` starts it detached when the file is older than its refresh interval, and draws only what the file
holds, so a slow git or transcript scan never delays a render.

## The show command

`node ~/.claude/tools/board/board.mjs show [--session <id>] [--refresh] [--json]` prints the session's board file as plain
lines and writes nothing (session default `CLAUDE_CODE_SESSION_ID`). `--refresh` runs one forced refresh first (the same as
`refresh --force`); `--json` prints the board file's JSON instead of the lines. The lines (`lib/show.mjs`), every name and text
cleaned of control characters as on the status line:

```text
board <session> at <ISO time of the board's last write> <fresh|stale N s>
agent <id> <type> <running|done|quiet N min> branch <branch|-> folder <worktree|-> <doing|->
```

One `agent` line per agent, in the board's order; with no agents only the `board` line prints. `stale N s` is the board's own
mark: its last refresh went over its budget and kept data N seconds old (see [The refresh](#the-refresh)); anything else is
`fresh`, so read the time for the age. The lanes are `tick`'s (below).
Exit 0 shown, 1 no board file for the session (it prints the `refresh --force` command that writes one), 2 usage (a missing or
malformed session id, an unknown command).

## The tick command

The boss runs `tick` after every agent report and after every land; nothing runs it by itself. It reads only, apart from one
forced refresh of the session's board (for the agents: it reads every agent transcript to its end), the list of remembered plans, `--mark-tess` and the `job` event that a `--forget-plan` adds to [the trust log](#the-trust-log):

```sh
node ~/.claude/tools/board/board.mjs tick --repo <abs main checkout> [--plan <abs pieces.json>]... [--session <id>] [--json]
node ~/.claude/tools/board/board.mjs tick --repo <abs> --plan <abs> --mark-tess <feature> --sha <40-hex>
node ~/.claude/tools/board/board.mjs tick --repo <abs> --forget-plan <abs pieces.json>
```

**Remembered plans** (`lib/tick-jobs.mjs`): the tick remembers every plan (job) of the repository, so the boss passes a plan's
`--plan` once and later ticks read it without one. Each `--plan` (it may repeat) is read first (a bad one is exit 2 and is not
remembered) and then added to the list in `~/.claude/state/board/repos/<repo-key>.json` (`{ "plans": ["<abs>", ...] }`;
`<repo-key>` is the land ledger's, so every worktree of a repository shares one list and another repository never sees it). A
change of the list runs under a lock file beside it and writes a temp file and a rename, so two ticks that add plans at once
keep both. The tick never forgets a job, not even a done one: a job leaves the list only by `--forget-plan <abs>` (`forgot
<path>`, or `<path> was not remembered`; it goes with `--repo` alone). A forget that removes a plan also appends a `job` event to
[the trust log](#the-trust-log); the tick reads the plan before it leaves the list. When the event cannot be written, stderr says
`board tick: trust record not written for the forget of <path>; the forget stands` and the exit stays 0. When every piece of a
job has landed, the tick prints a `report` do line with that command.

**A job's plan** (`lib/added-pieces.mjs`): every board command (`tick`, `start`, `done`, `peers`, `trust`, `ladder`, `set-proof`)
reads a job's plan as lex's pieces plus the added pieces of `~/.claude/state/board/repos/<repo-key>/added-<job>.pieces.json`,
the file `start --fix --job` writes. An added piece counts when lex's plan has no piece of its id (a piece id lex's plan has is
lex's, and the added one is ignored); a feature lex lacks is added by its id. A lex re-plan keeps the added pieces. The file
counts only while its `base` is the `base` of lex's plan, which a re-plan keeps: a file of an earlier plan is ignored, and the
next fix replaces it. A torn or hand-edited file is refused as `added pieces <path>: <problem>`, and so is a merged plan that
breaks a plan rule (two pieces on one branch, a cycle, an id twice). The tick then shows the job's plan as unreadable (exit 1;
with `--plan`, exit 2), never as empty. The file of a forgotten job stays, unused.

The lines (`lib/tick.mjs`), every branch name, path and agent name cleaned of control characters; `queue` prints
for each job the tick reads (none before the first `--plan`), `tests not landed` only when a test branch is left, `ledger` only
when the land ledger has lines it cannot parse or cannot be read at all, `sync` only in the
setup's own repository, `tree` only when the last agent-tree sync failed or its record cannot be read; `agents` always, and
one `job` line per job (`lib/tick-pace.mjs`). With two or more jobs, each job's `queue` line starts with `<job>: ` (a `job`
line names its job itself). The tick ends with the `next:` header and its numbered `do` lines (`lib/tick-do.mjs`):

```text
base <name> <sha> <clean|dirty>, <one line|not one line> (git-tidy check 0|1: <count> <kind>, ...)
tidy <n> <kind> (<subject>[, +<n> more]), ... -> node ~/.claude/tools/git-tidy/git-tidy.mjs prune <repo>
folders <n> <state>, ...[ (oldest <n> h)]
lane <branch> <type> <agent id> <running|running, waiting on <n> background task(s)|done|stopped (<how>)|quiet N min>|no agent +<n> commits <clean|~<n> changed|changes ?> [claimed on <base>: lands only there|ready to land|ready to land (behind <name>; land rebases it)|behind <name>] [folder <state>]
tests not landed: <branch> +<n>[ (piece <piece>)][ (<type> <running|running, waiting on <n> background task(s)|done|stopped (<how>)|quiet N min>)], <branch> no commit (in <folder>), ..., +<n> more
overlap <lane or piece> x <lane or piece>: <file>, <file>, <file>, +<n> more
stray <lane>: <files> (not in its files)
clash <branch>: piece <a> of <job1>, piece <b> of <job2>
plan <path>: <problem> (forget it: node ~/.claude/tools/board/board.mjs tick --repo <repo> --forget-plan <path>)
plans list: <file> <problem>; delete it to start the list again
[<job>: ]queue <piece> startable | <piece> clash; after <piece>, ...; waits <branch>, ...; overlaps <lane or piece>, ... | ... | <piece> moved up (lex plans it)
ledger <n> bad lines skipped
ledger unreadable (<why>): no piece counts as landed
agents <n> running: <type> <n> (<name>[ <n> min]|<name> quiet N min, ...), ...[; +<n> more]|agents none running|agents unknown (<why>)
job <slug> (<abs pieces.json>): <n>/<n> landed, <n> in lanes, <n> waiting; <n>/<n> features checked; about <n> min per land (last <n>) -> about <n> h for <n> left|pace unknown (fewer than 2 lands)
sync running|never|ok at <sha>|failed[ at <sha>]: <first problem> (<n> times since <HH:MM>)|incomplete at <sha>: <machine> behind, ...|incomplete at <sha>: <machine> unreachable, ... (wake it and turn on Remote Login, then sync)|record unreadable (<why>)|state unknown (<why>)
tree: last sync failed at <HH:MM> (<problem>)|sync record unreadable
next: <n> steps (dev <n>/3, tess <n>/3; these replace every earlier do line)
next: nothing to do now; <n> agents running (dev <n>/3, tess <n>/3)
next: fix <name> first (node ~/.claude/tools/git-tidy/git-tidy.mjs check <repo>), start no new piece; dev <n>/3, tess <n>/3[; <n> steps, these replace every earlier do line]
next: the land ledger cannot be read, so every land is hidden: land nothing and start no new piece until it reads; dev <n>/3, tess <n>/3[; <n> steps, ...]
next: <any variant above>; agents unknown: land nothing until a tick reads them
do <n>: land <lane> (<type> <id> done|no agent, +<n> commits) if its report says done, or partial with safe to land: yes (re-queue its open lines as a piece); a partial with safe to land: no, or a blocked one once answered, goes back to it (SendMessage: its open lines as its whole remaining task): node ~/.claude/tools/land/land.mjs <lane> --repo <repo>
do <n>: land <lane> last (...; in an overlap or a stray: put the repository's whole test command for <suite>) if its report says done, ...: node ~/.claude/tools/land/land.mjs <lane> --repo <repo> --test '<suite>'
do <n>: resume <type> <id> (done; <lane> ~<n> changed|+0 commits): SendMessage it to finish and report
do <n>: resume <type> <id> (stopped: <how>; <lane>): SendMessage it to finish and report
do <n>: release lane-<n> (snapshot <sha>, <n> h, no tess on it): node ~/.claude/tools/git-tidy/git-tidy.mjs lane release --repo <repo> --folder <folder> --expect <lock reason>
do <n>: start tess proof on <piece> (landed <sha8>[, again]): node ~/.claude/tools/board/board.mjs start --repo <repo> --proof <piece>[ --job <slug>]
do <n>: start tess re-grade on <piece> (tests <branches> landed at <S8>): node ~/.claude/tools/board/board.mjs start --repo <repo> --proof <piece> --regrade[ --job <slug>]
do <n>: proof failed on <piece> at <sha8> (round <n>): wake lex-brainstorm first (found: tess, with tess's detail), then on its aligned brief run this as printed and send its brief with an aligned: <its brief> line after it: node ~/.claude/tools/board/board.mjs start --repo <repo> --fix <root>-f<n> --files <the piece's files, comma-joined> --spec <tess's detail path when it is at most 500 characters, else a one-line note> --found tess --proof-of <piece> --job <slug> --feature <feature>
do <n>: proof failed on <piece> at <sha8> (layer 1): move it up to layer 2, then start lex with Job: <run> and <detail>: node ~/.claude/tools/board/board.mjs ladder --repo <repo> --move <run> --layer 2 --stage landed --found tess --why 'proof failed on <piece> at <sha8>'
do <n>: proof of <root> failed <n> times: start lex to redesign it: node ~/.claude/tools/board/board.mjs ladder --repo <repo> --move <run> --layer 3 --stage landed --found tess --why 'proof of <root> failed <n> times'
do <n>: proof of <root> failed <n> times at layer 3, the top: stop and ask the owner
do <n>: proof of <root> failed <n> times: start lex to redesign it
do <n>: proof unknown: the trust log cannot be read (<why>), so no proof line prints and no job with a proof is done; tell the owner
do <n>: draw the spot check of layer-1 run <run> (job <slug>): node ~/.claude/tools/board/board.mjs ladder --repo <repo> --spot <run>
do <n>: the spot check picked run <run>: start tess for a review of feature <feature>, then send it the brief start prints: node ~/.claude/tools/board/board.mjs start --repo <repo> --tess <feature> --job <slug> --qa review
do <n>: start dev on <piece> (job <slug>[, branch <branch>]): node ~/.claude/tools/board/board.mjs start --repo <repo> --piece <piece>[ --job <slug>]
do <n>: land <test branch> with the repository's whole test command for <suite> if tess passed it (a failing repro gets lex-brainstorm's rounds, then a Fix: piece on its branch): node ~/.claude/tools/land/land.mjs <test branch> --repo <repo> --test '<suite>'
do <n>: sync in the background (base <sha>, synced <sha>|never|unknown[; <machine> behind, ...]): node <repo>/scripts/sync-machines.mjs --repo <repo>
do <n>: sync failed <n> times since <HH:MM> (<first problem>): tell the owner once, then lex-brainstorm's rounds and a Fix piece; retry: node <repo>/scripts/sync-machines.mjs --repo <repo>
do <n>: report job <slug> to the owner: <n>/<n> pieces landed, proofs <p>/<q> first try (strong <s>, guard only <g>), fixes after land <x> (owner <o>, spot <sp>), <n>/<n> features checked by tess, base <name> with no finding[, <sync line>]; add from the reports the open questions, follow-ups and what was not run; then forget it: node ~/.claude/tools/board/board.mjs tick --repo <repo> --forget-plan <path>
```

- **base**: the branch checked out in the main checkout of `--repo`, by its own name (`git-tidy`'s base, never assumed to be
  `main`), with `git-tidy check`'s findings about it by kind: `dirty-base`, `merge-commit`, `stale-checkout`, and any kind not
  on the `tidy` line. `dirty` is a `dirty-base` finding, `not one line` a merge commit. Any finding is exit 1.
- **tidy**: only when `git-tidy check` finds leftovers beside the base: `tangled-ref`, `merged-branch`, `merged-tag`,
  `merged-worktree`, `stale-worktree`, `superseded-copy`, `agent-leftover`, each kind with its count and first subject. The
  command prints what `prune` would remove and changes nothing (`--apply` removes); it takes the same base as the tick. These
  findings are exit 1 but never block `next:`.
- **folders**: the pool's folders by state, as `git-tidy lane list` gives it, with a snapshot claim counted as `snapshot` and
  the age of the oldest snapshot lock in whole hours (left out when git cannot say); `folders none` with no pool folder.
- **lane**: each lane pool folder that holds a branch. Its files are `git diff --name-only <base>...<branch>` (as
  plumbing) plus the changed and untracked files in its folder, plus the declared `files` of the plan piece (of any job) on its
  branch, so a lane with no commit yet already counts its piece's files. Its agent is a board agent on that branch or labelled
  exactly `dev <job> <id>` (the description `board start` gives its dev, so a dev that has only run commands is found too),
  started at or after the lane's claim (its folder's lock time; with no lock time, the branch or label alone, and for a plan
  piece the label alone, as the folder's earlier dev is on the same folder): a done agent from an earlier use of the folder is
  not its agent. A label of 60 characters or more is matched by branch only (the board cuts
  labels there). A live one comes first. `done` is an agent whose turn ended; `stopped (<how>)` one that ended by an
  interrupt (`interrupt`), an API error (`api-error`), a refusal (`refusal`), a stop by another agent (`task-stop`) or a run
  that ended mid-call (`run-ended`), with no report. `ready to land`: the agent is
  done (or none is on the board), the lane has commits and its folder is clean; `(behind <name>; land rebases it)` when the base has moved since it started.
  `behind <name>`: the base moved and the lane is not ready yet. `claimed on <base>: lands only there`: `lane claim` recorded
  another base for it (`branch.<lane>.cs-lane-base`) than the one checked out now; it is never ready here (land refuses it),
  so `next:` never lands it. A lane with no record counts as on the base. A lane outside the pool is not shown.
- **tests not landed**: every `test/*` branch (tess-write's) not landed on the base, at most 5, then `+<n> more`: its commits
  beyond the base, the plan piece whose `branch` it is and the board agent on it; one with no commit of its own shows the folder
  that holds it (a tess-write folder outside the pool). Left out: a branch a pool lane holds (it is on its `lane` line), a
  `tidy` subject, and one with no commit that no folder holds (merged: `prune` removes it). Only shown: the tick never lands
  or deletes one, and it is no finding (exit unchanged).
- **overlap**: two lanes share a file, a piece whose `after` pieces and `waits` branches have all landed declares a file of a
  lane (that piece is not startable), or two pieces that could both start now share a file (across every job, in plan order,
  then piece order: only the first starts, the other shows `overlaps <piece>`). A fix piece moved up (see **queue**) is in no overlap. **stray**: a lane on a piece's branch changed a file its piece does not declare. Either is exit 1; such a lane
  lands after the other one, with `land --test`.
- **clash**: two plans name one branch (two jobs reuse a piece id, or give the same `branch`): neither piece is startable
  (`clash` in its queue) until one plan changes. Exit 1.
- **plan**, **plans list**: a remembered plan that cannot be read (gone, not JSON, not the format, torn added pieces) is skipped, with the command
  that forgets it; a list file that cannot be read (torn, a link, too big) is never overwritten: delete it. Either is exit 1,
  and the rest of the tick still prints.
- **queue**: the job's pieces not landed and not in a lane. A piece is landed when the land ledger
  (`~/.claude/tools/land/ledger.mjs`) holds a land of its branch (its `branch`, else `lane/<piece id>`) made after the plan's
  `base`: a land whose commit the base already holds belongs to an older job that used the same branch name. A piece is
  `startable` when nothing holds it back; else it shows each thing that does, joined by `; `: `clash`, `after <piece>` (not
  landed yet), `waits <branch>` (no land of that branch in the ledger yet), `overlaps <lane or piece>`.
  `moved up (lex plans it)`: a fix piece whose ladder run moved up (`board ladder --move`) before it landed; it is never
  startable and holds back no piece that shares its files (a piece `after` it still waits); it is listed last and counts in no
  piece count.
- **agents**: the main agents that run
  (types `lex`, `lex-brainstorm`, `dev`, `tess` and `max` that the main session started, meta `spawnDepth` 1;
  helpers and Codex agents never count; quiet ones included, done ones are not counted), by type in the board's order,
  each type with its count and its agents' names (the description they were started with), each with the minutes since it
  started (left out when the board does not know its start), or `quiet N min` while it is quiet; at most 6 names in all, then
  `; +<n> more`. An agent is done once its turn ended with no call or task notice after it (a notice wakes it): by its last
  answer, an API error, a refusal or an interrupt, so a failed agent no longer reads running for 30 min. It is done too
  (`task-stop`) once the main session or another agent stopped it with TaskStop at or after its last line (a line after the
  stop, a revival, undoes it), and (`run-ended`) when Claude Code marked its run finished (its meta's `finished`) while a call
  was still open. One that ended its turn while a background task it started still runs (a keep-alive, a helper) counts as
  running, never quiet or done, and its `lane` and `tests not landed` text is `running, waiting on <n> background task(s)`,
  until each task's notice says it completed, failed or was killed (an interim "waiting on its own background work" notice is
  not an end), a stop of it succeeds or answers that the task is gone, a helper it waits on is stopped or has been done and
  silent for 2 min, or its transcript has been silent 2 h. A main agent whose last answer holds a finished report (a line
  starting `verdict: done|partial|blocked`, `main: ok|must-fix`, `done <feature> at <sha>:` or `done failed:`) is done though
  it still waits: the boss takes that report. The tess count (`tess <n>/3`, the snapshot releases) takes the same agents. The tick reads the agents from one forced refresh that reads
  each transcript to its end (up to 64 MiB more per transcript than a normal refresh's 4 MiB, the whole read stopping after 10 s) and keeps what it
  read even over the status line's budget. When the status line's refresh holds the lock, the tick tries again every 200 ms for
  up to 5 s. If it still could not read them the line is `agents unknown (<why>)`, `<why>` one of `the board refresh did not run
  within 5 s`, `no board file was written`, `the agent transcripts could not be read` or `<n> transcripts not read to their end`.
  Then no lane is ready (`--json`: every lane's `isReady` is false, and `agentsProblem` holds the why; it is null otherwise), and
  the `next` and `do` lines hold back every step that depends on which agents run (below). A long transcript, or a cursor cached
  by older code (read again from byte 0 once), may make one or two ticks print `<n> transcripts not read to their end`; later
  ticks read only new bytes. With no session id the tick has no board: lanes are judged by git, `no agent`, `agents none running`.
- **job**: each job the tick reads, with its plan file: its pieces landed, in a lane and waiting (in the queue; a moved-up fix is not counted), its features
  checked by tess (a feature is checked when its tess mark's sha holds every land of its pieces and tess recorded `done` with
  verdict `ok` on that mark ([The done command](#the-done-command))), and its measured pace: the median gap between the job's consecutive lands in the land ledger (the newest 6
  gaps, `last <n>` says how many) times the pieces not landed yet (those in lanes included, moved-up fixes left out), in minutes, from an hour on in
  hours (`under 1 min` below a minute; `none left` once every piece landed). Under 2 lands it says
  `pace unknown (fewer than 2 lands)`; it never guesses. No finding (the exit is unchanged).
- **sync**: only in the setup's own repository (the one holding the running board code; a path lookup that fails counts as
  another repository, so the rest of the tick still prints) with `scripts/sync-machines.mjs`: the
  sync record `sync-machines.mjs` writes after each run (`lib/sync-record.mjs`), so a failed sync stays on screen. A machine is
  synced only at the base's tip by a base run, never by a `--tag` run. `incomplete` names each machine `unreachable`, with
  what to do, when every machine left behind was one ssh did not reach; else each one `behind`. No finding (the exit is
  unchanged). `land` starts the sync itself after each landing in this repository (`../land/README.md`, "The machine sync
  after a landing"), so its tick shows `sync running`; the `do` line is for a sync that did not start or failed.
- **tree**: the record of the last agent-tree history sync (`<HOME>/.claude/state/agent-tree/v1/last-sync.json`, written by
  `agent-tree.mjs sync`; `../agent-tree/README.md`), read only: the tick starts no sync (the history hook does). `last sync
  failed at <HH:MM>` is the local clock time of the failed run, with its problem; `sync record unreadable` when the store or the
  file cannot be read (a link, another owner, over 4 KiB) or is not such a record, never taken as ok. No line when the record
  says ok or there is none yet. No finding (the exit is unchanged).
- **next** and **do**: only suggestions: the boss runs each `do` line in order, as printed, and keeps every judgement; the
  lines of a new tick replace every earlier one (a land prints the next tick). The order is land, resume, release, proof, spot, start dev,
  test branches, sync, report. `dev <n>/3` counts the lanes not on `test/*`. **land**: each ready lane not on `test/*`,
  one in an overlap or a stray last, with the repository's suite as `--test` (copied as printed,
  `'<suite>'` fails and nothing lands). **resume**: a lane whose agent stopped (whatever its commits: it lands only after a report), or is done but left changes or no commit. **release**: a
  snapshot whose lock is at least 1 h old, while every live main tess of this session names its own folder (`lane-<n>`, as
  `board start --tess` names it) and none names this one: a live tess whose name names no folder holds every release back. The
  release passes the lock reason as `--expect`, so a folder claimed again since the tick is never freed. **proof**: a proof line for each landed piece (its newest land since its plan's base) that has a `proof` or
  `guard` and no trust record at its landed sha; `, again` when its `proof-start` is 20 min old or more with no verdict (that
  tess died) or its record has no known verdict. A `proof-start` under 20 min old prints no line: that proof runs. At most
  `3 - <tess running>` proof lines print; the rest wait for a free slot. A proof line runs the proof at the land of the piece's
  linked test branches when one landed after the piece (`board start --proof`, below).
  After the proof lines, in the tess slots they leave, a **re-grade** line prints for a piece whose first proof was a `pass` or
  `vacuous` that does not count as strong and whose linked test branch landed after that proof started:
  `start tess re-grade on <piece> (tests <branches> landed at <S8>)`, with `board start --proof <piece> --regrade`. It prints
  once no `regrade-start` of that piece at that land is under 20 min old, and never while a `regrade` is recorded there. `--job` when the tick reads two or more jobs. The
  boss runs it: tess proves the landed sha in the background, and `board done --proof` records `pass`, `vacuous` or `fail`. A
  `fail` with no fix started for that piece at that sha gets the fix line; so does a failed re-grade with no fix after it, with the
  re-grade's detail as the spec. `<root>` is the first piece of the fix chain (`P`
  for `P`, `P-f1`, `P-f2`) and the round is 1 plus the fixes started with `--proof-of` a piece of that chain, so the ids go
  `P-f1`, `P-f2`; from round 3 the line says to start lex to redesign it, with no command. A root too long for a 64-character
  id is cut, with 6 hex of its sha-256 before `-f<n>`. The line stops once the fix piece is in the job's plan, even when its
  trust record was not written. That is the form for a piece with no run (no ladder record). Otherwise the line follows the
  layer of the piece's run ([The ladder commands](#the-ladder-commands)):
  the run is the job when the trust log has a `layer` record for it, else the piece, else the piece the fix is a proof of. At
  layer 1, at any round, the line says to move the run up to layer 2 and then start lex, with the `ladder --move` command and
  the fail record's detail path. At layer 2, from round 3, the redesign line has the `ladder --move` command to layer 3; at layer
  3, from round 3, it says to stop and ask the owner, with no command. At layers 2 and 3 in rounds 1 and 2, the fix line prints
  as above. Once the run has moved up after a fail, that fail prints no line. While the trust log cannot be read,
  one `proof unknown` line prints instead of every proof line. These lines print only on the normal path (not while the base
  has a finding, the land ledger cannot be read or the agents are unknown) and never hold a land or a start.
  `BOARD_PROOFS=off` in the boss's environment stops the proof and fix lines and the **report** hold below.
  **spot**: for each landed layer-1 piece whose proof says `pass` or `vacuous` while its run has no draw, a line to draw the
  spot check (`ladder --spot <run>`); once the draw is `picked` and pending, a line to start tess for a review of the run's
  feature (`start --tess <feature> --job <slug> --qa review`), unless a feature tess is on that feature now (its mark has no
  verdict and a feature tess runs; a tess that died no longer counts, so the line prints again). Two proofs that need the same
  command print one line. These lines print only on the normal path and never hold a land or a start. `BOARD_PROOFS=off` in the
  boss's environment stops them.
  **start dev**: the
  startable pieces of every job in plan order (none share a file, none is in a clash) while fewer than 3 dev lanes are
  in flight; `--job` when the tick reads two or more jobs. **test branches**: a ready pool
  lane on `test/*` (it never gets a plain land line), then each `test/*` branch with commits and no plan piece or live agent,
  at most 3; every test branch lands with `--test` and the repository's whole test command (`'<suite>'`, as for an overlap).
  **sync**: in the setup's own repository, when its path is one sync takes, no sync runs and not every machine is
  at the base's tip; `sync failed` instead while the last runs failed. No sync `do` line while the last run was at the base's tip
  and every machine it left behind was out of ssh's reach (its problem starts with `unreachable:`): the `sync` status line
  says `unreachable` and to wake it, since a sync again would only fail on it again. While the base has a finding of its own the header says
  `fix <name> first`, and while the land ledger cannot be read (it hides every land) it says to land nothing
  and start no new piece: then only resume, release and sync lines print. While the agents are unknown (see **agents**) only the
  sync lines print, and the header ends `; agents unknown: land nothing until a tick reads them`. A `tidy` finding never holds a step back.
  **report**: last, on every tick, one for each job whose pieces have all landed (a `rolling` job too, whenever they all have),
  while no feature tess runs on a feature whose mark has no `done` (a proof tess, `tess <slot> proof <piece>`, does not count; with none running, such a mark means that tess died, so it holds
  nothing back), no feature has a `must-fix` waiting for its fix, and every landed piece with a proof has a result: `pass`,
  `vacuous`, or `fail` with its fix started or its run moved up a layer after it. A re-grade that is due or running holds the job
  too, and so does a failed re-grade with no fix started or run moved up after it. A landed piece of a layer-1 run whose proof passed or was vacuous also holds the job until
  its spot check is drawn and, when it is picked, tess's review of its feature has a verdict (`found` ends the hold: the
  feature's `must-fix` then holds the job until its fix lands). A trust log that cannot be read holds every job with a landed proof piece. It names the pieces landed, the job's proofs that
  passed first try (how many of them were strong, and how many landed pieces were guard only) and its fixes after land (what they count: [The trust command](#the-trust-command)), the features checked by tess
  and the base, with the `sync` status line when there is one. While the trust log cannot be read, the proof and fix part of the
  line reads `, proofs and fixes unknown (the trust log cannot be read)`. The boss reports the job to the owner, adds the open questions,
  follow-ups and what was not run from the agents' reports, and then runs its command, which forgets the job (`--forget-plan`):
  the tick never forgets one itself. It prints for no job while the base has a finding, the land ledger cannot be read or the
  agents are unknown. A `must-fix` waits until its fix lands: a piece of its feature after the mark, or any commit on the base
  since the mark's sha that touches the feature's files (its landed pieces' declared files and every file its lands changed), so
  a fix made on a branch that is no plan piece counts too; a land whose files git cannot list is exit 2. No `do` line starts
  a feature's tess, except the `spot` line of a picked spot check: the boss starts it with `board start --tess` ([The start command](#the-start-command)); only the proof line
  starts a proof run's tess.

`--mark-tess <feature> --sha <40-hex>` (with exactly one `--plan`, which it does not add to the list) records that tess was
started on that feature at that sha (it must be on the base), and prints `marked <feature> for tess at <sha>`. The marks are per
repository and job, in `~/.claude/state/board/repos/<repo-key>/marks-<job>.json` as
`{ "<feature>": { "sha": "<40-hex>", "at": "<ISO>", "qa": "<level>", "by": "done", "done": { "verdict": "ok|must-fix", "at": "<ISO>" } } }`
(`qa` only when the mark was given one, `done` only once tess recorded its verdict, `by` only on a mark `done` wrote for a
feature with none; a new mark of a feature replaces its old one, `done` included), written through a temp file and a rename
under a lock file; delete the file to forget them. An older
`~/.claude/state/board/jobs/<job>.json` is read while the new file is not there yet, and never written: the next mark copies its
marks into the new file. `--json` prints every fact as one JSON object (lanes with their
files, folders with why and `lockedAtMs`, `agents` (the session board's agents), `agentsProblem` (null, or why the agents are unknown), `jobs`: each with `job`, `path`,
`lands` (the plan's lands in the land ledger, each its ledger line), `queue` (each piece with its `files`,
`after`, `waits`, `overlaps`, `isClash`, `isStartable` and `isMoved` (true for a fix whose run moved up, see the queue bullet)), `features` (each with its `id`, `landed` and `pieces` counts, `lands` (each `{ piece, from, to }`, in ledger order),
tess's `verdict` on a mark holding all its lands, or null, `isChecked` and `tessOn`, the sha of that mark while tess has not
returned on it), `isDone` (the rule of the **report** line), `counts` (`{ total, landed, proved, firstTry, strong, weak, old, ungraded, vacuous, failed, pending, unproved, guardOnly, fixes: { all, owner, tess, spot, codex, other, unknown, noDefect } }`, counted as in [The trust command](#the-trust-command)), `proofs` (each landed piece with a proof: `{ piece, feature, files, sha, base, record, fix, root, round, run, layer, movedAfter, spot, tests, runAt, regrade, regradeStartAt, regradeDue }`, `sha` and `base` the ledger `to` and `from` of its newest land, `record` the newest `proof` or `proof-start` event at that sha or null, `fix` the fix event started for it at that sha or null, `run` the ladder run of the piece (a string) or null, `layer` that run's current layer (a number) or null, `movedAfter` true when the run moved up a layer after the piece's fail record, `spot` the spot check state of a layer-1 run (`undrawn`, `not picked`, `pending`, `clean` or `found`; ladder-spot.mjs) or null, `tests` the lands of the piece's ready-linked test branches after its land (each `{ branch, from, to, at }`, in ledger order), `runAt` the `to` of the last of them, else `sha`, `regrade` the newest `regrade` event at that sha or null, `regradeStartAt` the `at` of the newest `regrade-start` at that sha and `runAt` or null, and `regradeDue` true when a re-grade is due (see **proof** above)) and `isProofOpen` (some proof has no result yet, or a layer-1 `pass` or `vacuous` result is waiting on its spot check, or a re-grade is due or running, or a failed re-grade has no fix and no move up after it; false with `BOARD_PROOFS=off`); `clashes`,
`planProblems`, `listProblem`, `treeSync`: null, `{ "at", "problem" }` or `{ "unreadable": true }`, and `isProofsOn`, `trustSkipped` (trust lines that did not parse) and `trustUnreadable`: null, or why the trust log cannot be read); `main` is the base (`branch` its name, `sha` its tip); `main.findings` holds the base's findings only and `tidy` the
side ones, each `{ "kind", "subject" }`; `lanes[].claimedOn` is the base a lane was claimed on (null with no record); `tests` holds the
test branches, each `{ "branch", "commits", "folder", "piece", "agent" }` (`folder`, `piece` and `agent` null when none).

Exit 0 shown; 1 findings (an overlap, a stray, a clash, a `git-tidy check` finding on the base or on the `tidy` line, a remembered
plan or the list that cannot be read); 2 usage: a bad flag, a `--repo` that is not a git
repository, a missing or bad `--plan` or marks file (the message names what is wrong), or a git failure.

### pieces.json

lex writes it next to the plan; the tick reads it with `--plan` and remembers it. Ids (`job`, features, pieces) are letters,
digits, `-` and `_` (at most 64, starting with a letter or digit); `base` is the full sha of the base when the plan was written (a
commit of the repository); `files` is a non-empty list of repository-relative paths; `after`, `branch`, `waits` and `repairs` are optional,
and so are the texts a brief takes: a feature's `spec`, `qa` and `acceptance`, a piece's `acceptance` (strings) and `proof` and `guard` (lists of commands), and the plan's
`rolling` (`true` or `false`, anything else is a bad plan; false when absent). `rolling` is written only by `board start --fix`: its
pieces are added over time:

```json
{ "job": "<slug>", "repo": "<abs>", "base": "<40-hex>",
  "features": [{ "id": "login", "spec": "<plan path>#<section>", "qa": "quick look", "acceptance": "<text>" }],
  "pieces": [{ "id": "login-1", "feature": "login", "files": ["<repo-relative path>"], "after": ["<piece id>"], "branch": "test/<topic>",
    "waits": ["<branch of another job>"], "repairs": [{ "job": "<slug>", "piece": "<id>", "found": "tess" }],
    "acceptance": "<text>", "proof": ["<command>"], "guard": ["<command>"] }] }
```

The tick knows these fields: `job`, `repo`, `base`, `rolling`; a feature's `id`, `qa`, `spec` and `acceptance`; a piece's `id`,
`feature`, `files`, `after`, `branch`, `waits`, `repairs`, `acceptance`, `proof` and `guard`. It ignores any other field (`test` included), so a plan may
carry notes for lex or dev. An old plan's feature `risk` is read and ignored.

A piece's `proof` lists commands that fail at the base and pass once the piece is built: they show it works. Its `guard`
lists commands that must keep passing (the existing tests). After the piece lands the tick prints a proof line, and tess runs them in the background on main,
on the landed commit, or at the land of its linked tests (`board start --proof` claims the snapshot and prints tess's brief), and `board done --proof` records its verdict. A failed proof becomes a fix piece; a proof never holds a
land. Each entry is one line of 1 to 1000 printable characters (no line break, NUL or other control character, no invisible bidi or zero-width character, not blank), and
`proof` holds at most 4 commands and `guard` at most 8. An empty list or no field is no proof. Anything else makes the tick
exit 2 and name the piece: `piece <id> needs "proof" and "guard" as lists of one-line commands (each 1 to 1000 printable
characters, at most 4 in proof and 8 in guard)`, inside the usual `plan <path>: it is not a valid pieces.json: ...; see ...` message. The tick
keeps both fields in the plan it reads, only when given. An older board ignores them, so a plan with proofs still reads
there.

A piece's `repairs` names the earlier work it repairs: 1 to 4 entries of `{ "job", "piece", "found" }`. `job` and `piece` are names
(letters, digits, `-` and `_`); `found` is who found the defect: `owner`, `tess`, `spot`, `codex` or `other` (`none` is not a
finder here). Anything else makes the tick exit 2 and name the piece: `piece <id> needs "repairs" as a list of at most 4 { job,
piece, found } entries (found: owner, tess, spot, codex or other)`, inside the usual `plan <path>: it is not a valid pieces.json:
...; see ...` message. The tick keeps the field in the plan it reads, only when given. Once the piece lands, `board trust` and
`board ladder` count each entry as a fix after land of the named job, even when that job is another plan ([The trust
command](#the-trust-command)).

A piece's branch is its `branch`, else `lane/<piece id>`. A `Fix:` piece names tess-write's repro branch (`test/<topic>`), so
it lands under that name and the tick counts it. A `branch` must be a name `lane claim --branch` takes and no base branch, and
no two pieces may share a branch: else the tick exits 2 and names the piece. It does the same for an empty `files`, an `after`
cycle of any length (`a` after `b` after `a`: neither could ever start) and a bad `waits`. A piece's `waits` lists the branches
of another job that must land before it (at most 16, each a name `lane claim --branch` takes); the piece is not startable
until each has a land in the ledger (`waits <branch>` in its queue). Two plans may reuse a piece id, but not a branch (the tick shows a `clash`). No two pieces
that can run at the same time share a file; the tick shows it when they do.

## The done command

tess runs `done` when it returns, before it releases its folder, so the board knows it returned and with which verdict:

```sh
node ~/.claude/tools/board/board.mjs done --repo <abs main checkout> --job <slug> --tess <feature> --sha <40-hex> [--at <ISO>] --verdict ok|must-fix [--tests <test/a,test/b>]
```

It writes `done: { verdict, at }` into the job's tess mark of that feature, under the same lock as `--mark-tess`, and prints
`done <feature> at <sha8>: <verdict>`. Only the mark at that exact sha takes it: a tess started on an older mark cannot check a
feature marked again since. With `--at` (the brief's `done:` line passes the `at` of the mark `start --tess` wrote) only the mark
written then takes it: a quick tess's late verdict never closes a later mark at the same sha (a `--qa full` one, say). `ok`
checks the feature (when the mark's sha holds all its lands); `must-fix` keeps it unchecked until its fix lands (a
piece of it, or any commit on its files since that sha). A second `done` on the same mark replaces the first. A `done` on an
existing mark needs no remembered plan (`tick --mark-tess` writes a mark without remembering its plan).

A feature with no mark in the job gets one with the verdict in one write (`by: "done"`, no `qa`), when the job is a remembered
plan, the feature is in it and the sha is on the base; it prints
`done <feature> at <sha8>: <verdict> (marked now: no tess mark was there)`. A tess the boss started without
`board start --tess` has no `done:` line: the boss runs `done` after its report, with the sha tess checked. Like any mark, it
checks the feature only when that sha holds all its lands.

With `--verdict must-fix`, once the verdict is in the mark, `done` also appends one `spot-found` event to the trust log (see
[the trust log](#the-trust-log)) for each run of that feature whose spot draw was picked; a feature with no picked run, such as one
with a must-fix before any draw, gets none. The runs are the ids of the remembered plan's pieces of that feature, or the feature
id itself when the job is no remembered plan, because a fix's feature is named by its fix id. The line is permanent: a later `ok`
never clears it. An `ok` verdict writes no `spot-found` line. When the trust log cannot be read or written, `done` exits 2 with
`board done: the spot-found record of <feature> at <sha8> was not written (the trust log cannot be read or written)`; the mark is
already written, and running the same `done` again is safe.

With `--tests <test/a,test/b>`, once the mark is written (any verdict), `done` also appends one `tests` event to the trust log
for each branch: `{ job, piece: null, feature, branch, verdict: "ready" }`. The list is 1 to 8 comma-joined test branches, each
checked as in the third form below before the mark is written. A bad list exits 2 and writes nothing:
`--tests takes 1 to 8 test branches, comma-joined (test/<topic>,test/<topic>)` or `--tests: "<branch>" is no test branch: ...`.
A refused `done` (exit 1, no mark) writes no `tests` event. When the events cannot be written, `done` exits 2 with
`board done: the test links of <feature> at <sha8> were not written (the trust log cannot be written)`; the mark is already
written, and running the same `done` again is safe (the newest link counts).

Exit 0 recorded; 1 the feature's mark is not the one named, nothing written: `no tess mark for <feature> at <sha8>: its mark is at
<mark sha8>`, or `no tess mark for <feature> at <sha8>: it was marked again at <mark at> (a later tess)` when `--at` differs; 2
usage: a `--repo` that is not an absolute path or a git repository, a job or feature that is not a name, a sha that is not 40 hex
characters, an `--at` that is no time, a `--tests` list that is not 1 to 8 test branches, another verdict, no mark and a job
that is no remembered plan (`job <slug> is no
remembered plan: tick once with --plan <its pieces.json>`), a feature not in it or a sha not on the base, marks that cannot be
read or written, the test links not written, or the lock busy.

A second form records a proof run's verdict. tess runs it after a proof run of a landed piece; `<sha>` is the landed commit the proof ran on:

```sh
node ~/.claude/tools/board/board.mjs done --repo <abs main checkout> --job <slug> --proof <piece> --sha <40-hex> [--regrade <40-hex>] --verdict pass|fail|vacuous --strength strong|weak [--caught <caught>/<shown>] [--second <caught>/<shown>] [--detail <abs path>]
```

It appends a `proof` event to the trust log (see below) and prints `done proof <piece> at <sha8>: <verdict>`. It needs no
remembered plan and writes no tess mark. The verdicts: `pass` (every command passed at the landed commit, or at its brief's `run at:` commit, and the proof failed
at the base, main before the land), `vacuous` (the proof passed at the base too, so it shows nothing) and `fail` (a command
failed or timed out there). `--strength` is tess's grade of how much the proof shows: `strong` or `weak`
(from the wrong builds its breakers showed: home/agents/tess.md, Proof mode). `--caught` and `--second`: the wrong builds
tess's breaker and, on 1 in 4 shas, the second breaker showed, and how many a command caught (home/agents/tess.md Proof mode);
recorded as `wrong`/`caught` and `wrong2`/`caught2`. `--detail` is the path of a file with the run's output.

Exit 1 refused, nothing written: no `proof-start` of that job, piece and sha (only `board start --proof` writes one), a sha no
land ledger entry names, or a `strong` grade with another verdict, without `--caught <caught>/<shown>` of at least 3 shown and
all caught, or on a drawn sha without `--second` of the same bar:

- `done --proof refused: no proof run of <piece> at <sha8> was started in job <job> (board start --proof writes its proof-start)`
- `done --proof refused: <sha8> is no landed commit in the land ledger`
- `done --proof refused: a strong grade needs --verdict pass`
- `done --proof refused: a strong grade needs --caught <caught>/<shown> with at least 3 shown, every one caught (home/agents/tess.md Proof mode)`
- `done --proof refused: a strong grade at <sha8> needs --second <caught>/<shown> from the second breaker, at least 3 shown, every one caught`

A drawn sha is 1 in 4, by its last byte (the brief's `second grader: yes`).

Exit 0 recorded; 2 usage, nothing written: a `--repo` that is not an absolute path or a git repository, `--tess` or `--at`
given with `--proof`, a job or piece that is not a name, a sha that is not 40 lowercase hex characters, another verdict,
a `--strength` other than `strong` or `weak`
(`--strength takes strong or weak (how much the proof shows: home/agents/tess.md Proof mode)`),
a `--caught` or `--second` that is not `<caught>/<shown>`
(`--caught and --second take <caught>/<shown>: two numbers of 0 to 99, caught at most shown`),
a `--detail` that is not one absolute line of at most 1024 characters, a trust log or land ledger that cannot be read. It is
also 2 when the record cannot be written:
`board done: the proof record of <piece> at <sha8> was not written (the trust log cannot be made or written)`.

With `--regrade <S>`, the same form records a re-grade run: `<S>` is the full 40-hex sha the run was at (its brief's `run at:`
line), and the verdict is `pass` or `fail`. It needs the `regrade-start` that `board start --proof --regrade` wrote for that job,
piece, `<sha>` and `<S>`, appends a `regrade` event to the trust log (see below), and prints
`done re-grade <piece> at <sha8> (run at <S8>): <verdict>`. The strength rules are the proof form's, with the second-grade draw on
`<sha>`. Exit 1 refused, nothing written:
`done --proof refused: no re-grade run of <piece> at <sha8> with tests at <S8> was started in job <job> (board start --proof --regrade writes its regrade-start)`;
the ledger and strong-grade refusals above also hold. Exit 2 usage, nothing written, also for:
`--regrade needs the full 40-hex sha the re-grade ran at (its run at: line)`, and, with `--regrade`, a verdict other than pass or
fail (`--verdict takes pass or fail with --regrade`).

A third form records tess's tests-first result for a piece:

```sh
node ~/.claude/tools/board/board.mjs done --repo <abs main checkout> --job <slug> --tests <piece> --branch test/<topic> --verdict ready|none [--why <text>]
```

`board done --repo <abs> --job <slug> --tests <piece> --branch test/<topic> --verdict ready|none [--why <text>]` records tess's
tests-first result for a piece: `ready` with its branch, or `none` with why. `ready` needs `--branch`; `none` needs `--why`, and
a `--branch` given with `none` is checked and recorded. It appends one `tests` event to the trust log (see below),
`{ job, piece, feature: null, branch, verdict, why? }` (`branch` is null when not given), and prints
`done: tests of <piece>: ready on <branch>` or `done: tests of <piece>: none (<why>)`. It takes only a piece of a remembered plan
of the job, and writes no tess mark.

A branch must match `test/<topic>`, each part of letters, digits, `.`, `_` and `-` (more parts are split by `/`), and pass
`git check-ref-format --branch`.

Exit 1 refused, nothing written:

- `done refused: job <job> is no remembered plan: tick once with --plan <its pieces.json>`
- `done refused: piece <piece> is not in the plan of job <job>`
- `done refused: --branch "<branch>" is no test branch: test/<topic>, each part of letters, digits, ., _ and -`
- `done refused: --branch "<branch>" is no test branch: git check-ref-format --branch refuses it`
- `done refused: the test link of <piece> was not written (the trust log cannot be made or written)`

Exit 0 recorded; 2 usage, nothing written (`board done: <problem>. <usage>`): a `--repo` that is not an absolute path or a git
repository, a job or piece that is not a name (`--job and --tests need names of letters, digits, - and _`), another verdict
(`--verdict takes ready or none`), `--verdict ready` without a branch (`--verdict ready needs --branch test/<topic>`),
`--verdict none` without a reason (`--verdict none needs --why <text>`), a `--why` that is not one printable line of at most 300
characters (`--why needs one printable line of at most 300 characters`), or a list of remembered plans that cannot be read.

## The peers command

`peers` prints a short status of the other work around you: main, the lanes in flight, the newest lands, the proofs still open
and, for one piece, what touches its files. lex, dev and tess run it at their start; dev also at each check point and before its
review, and dev's writing helpers once before their report. It replaces a progress message to another agent.

```sh
node ~/.claude/tools/board/board.mjs peers --repo <abs main checkout> [--job <slug>] [--piece <id>] [--since <40-hex>] [--session <id>]
```

`--piece` names the piece you work on, and `--job` narrows it to one job when two remembered plans share the piece id; `--job`
also narrows the proofs line to that job.
`--since` sets the point the lands are counted from, with or without `--piece` (tess passes its `main:`). `--session` defaults
to `CLAUDE_CODE_SESSION_ID`; a subagent inherits the boss's, so it reads the boss's board file.

It prints at most 11 lines, in this order:

1. `peers: main <branch> at <sha8>; <n> lanes; tess <n> running; jobs <job> <job>`: the tess agents of the board that run
   (`tess ?` with no board; a tess snapshot holds no branch, so it is no lane), then the jobs of the remembered plans, at most
   4, then ` +<k>` (`jobs none` when there are none).
2. The lanes, at most 4 lines: up to 4 lanes, or 3 and `lanes: +<k> more`. Each reads
   `lane <branch> <piece id|-> agent <type> <state>; commits <n>; files <list>`. The agent part is `agent none` when no agent is
   on the lane and `agent ?` when there is no board file to ask. `files none` when the lane changed nothing. With `--piece`,
   the lane of that piece comes first and ends with ` (yours)`. A lane git cannot read prints `lane <branch>: unreadable` in
   its place.
3. The newest lands, at most 3, newest first, each `landed <branch> <from8>..<to8> (<time to the minute>); files <list>`
   (`files ?` when git cannot read a commit; ` (order ?)` at the end when git cannot say whether the land is after the
   `since` point, such as a gone commit). With a `since` point, only the lands after it: `--since`, else with `--piece` the
   merge base of main and the piece's branch, else the plan's base. With none, the last 3 of the land ledger.
4. Only while some proof is open or the trust log has lines it cannot read:
   `proofs: pending <n>, running <n>, stale <n>, failed <piece>@<sha8>, ...` (`failed none` when none failed), then
   ` (<n> trust lines unreadable)` when there are such lines, as a torn line may hide a result. It counts the plan pieces that
   have a `proof` or `guard` and a land. A `proof-start` with no verdict after 20 minutes is stale. A `pass` and a `vacuous`
   verdict are not shown.
5. With `--piece`, at most 2 lines: 2 hits, or 1 and `touches yours: +<k> more`. A hit reads
   `touches yours: <file> <- <branch> (lane)` for a file another lane changes, or
   `touches yours: <file> <- <branch> (landed <from8>..<to8>)` for a land since the `since` point.

A list shows its first 3 items joined with `, `, then ` +<k>`. Each `+<k> more` line counts inside the cap of its block.

Each source it cannot read adds one more line, outside the 11, and the rest still prints: `plans list: unreadable`,
`plans: <n> unreadable`, `ledger: unreadable`, `ledger: <n> lines unreadable`, `trust log: unreadable`.

Exit 0 shown; 2 usage, on stderr: a `--repo` that is missing, not an absolute path or not a git repository, a `--job` or
`--piece` that is not a name, a `--job` no remembered plan has, a `--piece` that is in no remembered plan, or in two without
`--job` (the message names the jobs), a `--since` that is not a full 40-hex sha.

It writes nothing of its own: no board refresh, no remembered plan, no ledger, trust or mark line. The one write is the base
housekeeping in git config (`markBase`: it marks the checked-out base once and clears stale base marks of work branches)
that `openRepo` makes for `tick`, `start` and `done` too. It reads the lane pool, the land ledger, the remembered plans, the
trust log and the session's board file. From a lane or a snapshot folder it sees the main checkout's records, because they
are keyed by the git common dir.

## The trust command

`trust` shows how the jobs of a repository went: how many of their proofs passed on the first try, how many fixes came after
they landed, and whether the last 10 forgotten jobs meet the bar. It is for the owner and the boss; with `--review` it also
prints the brief for the evidence review (the view is `lib/trust-view.mjs`, the brief `lib/trust-review.mjs`).

```sh
node ~/.claude/tools/board/board.mjs trust --repo <abs main checkout> [--job <slug>] [--review]
```

It reads [the trust log](#the-trust-log), the remembered plans and the land ledger. It writes only the `review` event of
`--review`, besides the base housekeeping that `openRepo` makes (see [The peers command](#the-peers-command)). With no record
at all (no event and no line that fails to parse) it prints `trust: no records yet` and nothing else.

One line per job:

```text
trust <job>: landed <n>/<m>; proofs first try <p>/<q> (strong <s>, weak <wk>, old <od>, ungraded <ug>, vacuous <v>, failed <f>, pending <w>, unproved <u>, guard only <g>); fixes after land <x> (owner <o>, spot <sp>, tess <t>, codex <c>, other <r>, unknown <k>); no defect <nd>
```

- `m`: the pieces of the plan. `n`: the pieces with a land of their branch in the land ledger after the plan's `base` (the
  newest land of the branch counts).
- `q`: the landed pieces that have a `proof` (a piece with only a `guard` is in `g`). For each, the results are the `proof` events of the trust log for that
  piece at the sha it landed as, in file order.
- `p`: the pieces of `q` whose first result is `pass`. `v`: those whose first result is `vacuous` (so `v` is part of `q`, not
  of `p`). `f`: the pieces with a `fail` among their results, first or later.
- `s`, `wk`, `od` and `ug`: the pieces of `p` by the grade their first pass counts for: `strong`, `weak`, `old` (tess graded
  it strong before wrong builds were run: the event has no `wrong` count, so it is not strong), or `ungraded` when the event
  has no strength or an unknown one. `s + wk + od + ug` is `p`.
- `w` and `u`: the pieces of `q` with no result yet. `w` (pending) while proofs are on, for a remembered job; `u` (unproved)
  with `BOARD_PROOFS=off` and for every forgotten job, as no proof will run for it.
- `g` (guard only): the landed pieces with a `guard` and no `proof`: a guard shows the area still passes, not that the change
  works, so they are not in `q`, the first-try share or the bar. A job forgotten before `g` existed has pieces that cannot tell a
  proof from a guard: the view takes the pieces of the plan at the job event's `path` when that plan can be read and has the
  same job; otherwise each such piece with a proof or guard counts in `g`, never as a pass.
- `x`: the `fix` events of the job in the trust log, and each ladder move that has a `found` (`board ladder --move ... --found
  <who>`) and whose run is the job's slug (it counts only in that job). Only when its run is the slug of no job known to the
  command does it count in each job that has a piece with that id. A move with no `found` is not counted. `o`, `sp`, `t`, `c`
  and `r` count them by `found` (`owner`, `spot`, `tess`, `codex`, `other`); `k` counts the rest: `unknown`, no `found` on a
  fix, or a value that is none of these. `x` also holds one fix per `repairs` entry of a landed piece that names this job, by its
  `found`: from any plan of the job or of another job, remembered or forgotten, the same repair counted once. A repair whose branch
  has not landed counts nothing. The review-due line, the review brief and the tick's report line do not count these entries.
- `nd` (no defect): the `fix` events with `found` `none` (`start --fix --found none`: new work or a planned follow-up). They
  are not in `x`.

Two other forms:

```text
trust <job>: landed unknown/<m>; proofs first try unknown; fixes after land <x> (owner <o>, spot <sp>, tess <t>, codex <c>, other <r>, unknown <k>); no defect <nd>
trust <job or path>: plan unreadable when forgotten
```

The first is for a land ledger that cannot be read; the fixes still come from the trust log. The second is for a forgotten job
whose plan could not be read when it was forgotten (its `job` event has no pieces); it shows the job's name, or the plan's path
when the name is not known.

**Which jobs show.** The jobs forgotten, oldest first (the last 10 only), then the remembered plans in list order. A forgotten
job is counted from the plan as saved in its `job` event (one saved before `g` existed: see `g` above). A job forgotten twice counts once, by its newest event. A job
that is remembered again after a forget shows once, as remembered (the bar below still counts its forget). A `job` event
that is hand-edited into a shape the tick never writes is skipped. `--job <slug>` shows only that job's line, remembered or
forgotten; with no such job it is exit 2 and says `no job <slug> in the remembered plans or the trust log`. The bar and the
review line stay about the whole repository.

After the job lines, only when they apply:

- `plans: <n> unreadable`: <n> remembered plans (or the list of plans) cannot be read; their jobs show no line.
- `unknown <n>: trust log lines that do not parse (a torn line may hide a result; never counted as a pass)`.

**The bar.** One line, over the last 10 forgotten jobs, counted from the plans saved when they were forgotten (a result still
missing counts as unproved):

```text
bar: not yet (<n> of 10 jobs)
bar: met
bar: not met (<parts>)
bar: unknown (the land ledger cannot be read: <why>)
```

`not yet` while fewer than 10 jobs were forgotten. The bar is met when, summed over the 10: no fix was found by the owner or by spot
(`o + sp` is 0), no landed proof piece is unproved (`u` is 0), and at least 90% of the proofs passed strong on the first try (`s` is at
least 90% of `q`, with `q` above 0; a weak, old, ungraded or vacuous first result does not count); guard-only pieces (`g`) are not counted. Otherwise `not met` lists each failing part, in
this order, joined with `; `:

- `owner or spot fixes <o+sp>`
- `unproved <u>`
- `strong first try <s>/<q> under 90%`
- `<k> jobs unknown`: <k> of the 10 were forgotten with an unreadable plan.
- `unknown <n>`: <n> trust log lines do not parse.

The last two keep the bar from being met, as each may hide a miss.

**The review-due line.**

```text
review due: <n> job|jobs and <m> owner- or spot-found fix|fixes since <day> (due at 5 jobs or 1 owner- or spot-found fix)
```

It shows when, since the last `review` event, 5 or more jobs were forgotten or any fix or ladder move was found by the owner
or by spot; the counts in the line say which. `<n>` is the jobs forgotten since then (each job once), `<m>` the `fix` events
found by the owner or by spot plus the ladder moves (`--move`, not `--start`) recorded with `--found owner` or `--found spot`.
`<day>` is the local day of the last `review` event (or of the first event in the log when there was none), as `Sun 15 Nov`.
When the review is not due there is no line.

**The review.** `--review` prints the brief for the evidence review: what to look at, in this order.

1. `analysis: evidence review`.
2. The job lines, the `plans:` and `unknown <n>:` lines, the bar and the review-due line, as above, for every job (so not with
   `--job`).
3. `fixes since the last review: <n>` (`fixes: <n>` when there was no review yet), then one line for each `fix` event after the
   last review: `fix <piece> (job <job>, found <found>, <day>): <spec>`. The spec is the piece's `acceptance` in its plan with
   `Fix: ` taken off. The plan is the job's remembered plan; for a forgotten job, the plan at the `path` of its newest `job`
   event. When that plan cannot be read, or the job has no plan, the line ends `spec unknown (its plan cannot be read)`; when the plan
   has no piece with that id, `spec unknown (its plan has no piece <id>)`; when the piece has no `acceptance`,
   `spec unknown (its piece has no acceptance)`. Then, when fixes came before the last review,
   `earlier fixes: <m> (all in <trust log path>)`. Then one line for each ladder move recorded with a `--found` since the last
   review, oldest first: `move <run> to layer <n> (found <found>, <day>): <why>`, where `<why>` is the move's `--why`.
   Then one line for each bounce since the last review (a `layer` event of stage `entry` with no `--found`), oldest first:
   `bounce <run> to layer <n> (<day>): <why>`.
4. `steps:` and these lines (`<repo>` in step 4 is the repository's path; the seventh only when `scripts/agent-usage.mjs` of the setup repository exists, and
   then with its absolute path):

```text
1. Give each fix above its cause class: platform fact, case not stated, caller left out, edge or regression, misread brief, skill knowledge, stale test.
2. Give each its fix on the ladder: a check in a tool, a platform-facts.md entry, a principle, agent or skill text.
3. A finding seen twice is a candidate for the ladder; seen three times, it is overdue.
4. Run node ~/.claude/tools/board/board.mjs ladder --repo <repo>: for each layer, its fails and bounces with their why lines. For layer 1, propose one widening step (the ladder skill's Scores and learning) only when its last 10 settled runs hold at least 9 pass, no fail and at least 2 passes spot-checked clean, as an owner question with that evidence. When layer 1 is paused, find the causes and, once they are fixed, give the boss board ladder --reopen --why <text>.
5. Read the fast-candidate pieces (headings ending `fast-candidate`) of the plans these jobs name beside the bounces: one that landed clean at layer 2 or 3 is a pick that went too high.
6. Write the fixes as a plan with pieces.
7. Read the send-backs with: node <abs path>
```

Then it appends a `review` event to the trust log, which ends the due period. When that cannot be written, stderr says
`board trust: the review record was not written (the trust log cannot be made or written); the review stays due` and the exit
stays 0.

Exit 0 shown; 2 usage, on stderr (`board trust: <message>`): a missing or unknown flag, a `--repo` that is missing, not an
absolute path or not a git repository, a `--job` that is not a name or that no remembered plan or `job` event has, `--review`
with `--job` (the review is about the whole repository), a trust log that cannot be read; the same exit for a failure that was
not expected (`board trust: unexpected failure: <message>`).

## The start command

The boss runs `start` for a piece the tick names or a feature it picks for tess, so no claim, tess mark or brief is written by hand:

```sh
node ~/.claude/tools/board/board.mjs start --repo <abs main checkout> --piece <id> [--job <slug>] [--session <id>]
node ~/.claude/tools/board/board.mjs start --repo <abs main checkout> --tess <feature> [--job <slug>] [--qa <level>] [--session <id>]
node ~/.claude/tools/board/board.mjs start --repo <abs main checkout> --proof <piece> [--regrade] [--job <slug>] [--session <id>]
node ~/.claude/tools/board/board.mjs start --repo <abs main checkout> --fix <id> --files <path,...> --spec <text> [--branch <branch>] [--job <slug> --feature <feature>] --found owner|tess|spot|codex|other|none [--proof-of <piece>] [--session <id>]
```

It first runs `tick --json` (`lib/start.mjs`), so it judges a piece or feature by the facts the tick prints: the remembered
plans, the queue, the lanes and their agents. The piece or feature is looked up in every remembered plan; an id two
plans share needs `--job`. Neither takes `--base`: the base is the branch checked out in the main checkout. The claim is
`git-tidy lane claim`'s own (claim, then the deps prep), under its pool lock, so two starts of one piece make one claim.

`--piece` claims the piece's branch (its `branch`, else `lane/<id>`) at the base's tip and prints dev's brief:

```text
started lane/<id> in lane-<n> at <sha8> (job <slug>)
start dev with description "dev <job> <id>" and this brief, whole:
worktree: <abs lane folder>
BRANCH: lane/<id>
BASE: <40-hex>
repo: <abs main checkout>
piece: <id> (feature <feature>, job <slug>)
[layer: <n> (fast|planned|deep): <why>]
spec: <feature spec>#<id>|none in the plan
files: <file>, <file>, ...
tests: none (owner rule): write and run no tests; where your change alters text a test pins, update only that expectation, by reading, and name it as a stale pin
report: starts with `verdict:` (dev.md, Report)
```

`spec` is the feature's `spec`, with `#<id>` added when it names no section (in a `rolling` plan it is the fix's own line). A
fix piece (one whose `acceptance` starts `Fix: `, as `--fix` writes it) gets that line first, right after the header, so dev
works in its Fix mode. A fix piece with no `proof` gets the line `proof: none yet: write this fix's own proof and record it with
board set-proof before your first helper brief` right after that one. It refuses (exit 1, `start refused: <why>`) a
piece that has landed, any piece while the base has a finding of its own or the land ledger cannot be read, and a piece the
queue does not call `startable`, with its queue state as the reason (`<id> after <piece>`, `overlaps
<lane>`, `clash`, `waits <branch>`, `<id> moved up (lex plans it)`). A piece whose branch a pool lane already holds gets no
second claim: with no live agent on it it prints `already claimed in lane-<n>; brief again:` and the
brief (exit 0, `BASE:` the commit the lane's branch is on: its fork point from the base, the claim's sha until dev rebases,
never the base's tip now); a live agent is `<type> <id7> is on it (lane-<n>)`
(exit 1). While the tick prints `agents unknown (<why>)` (see "The tick command", **agents**), the brief-again case and `--tess`
are refused (exit 1, `start refused: agents unknown (<why>); run it again`), since each depends on which agents run; a start of
an unclaimed piece is unchanged.

The brief has one more line, `layer: <n> (<fast|planned|deep>): <why>`, right after the `piece:` line, when [the trust
log](#the-trust-log) has a `layer` record for the piece's job, else for the piece id. It shows the current layer and the why of
the record that set it (the start, or the newest move up). With no record, or a trust log that cannot be read, there is no line and dev works as without the ladder.

`--tess` claims a snapshot at the tick's base sha, then marks the feature for tess at that sha (the `qa` level is kept in the
mark), and prints tess's brief:

```text
snapshot lane-<n> at <sha8>; marked <feature> for tess (job <slug>)
start tess with description "tess lane-<n> <feature>" and this brief, whole:
qa: <level>
repo: <abs main checkout>
main: <40-hex>
worktree: <abs snapshot folder>
feature: <feature>
commits: <from8>..<to8> ...
suite: yes|no
spec: <feature spec>|none in the plan
acceptance: <feature acceptance>|<piece>: <piece acceptance>; the spec's lines of pieces <piece>, ...|none in the plan
job: <slug>
done: node ~/.claude/tools/board/board.mjs done --repo <abs> --job <slug> --tess <feature> --sha <40-hex> --at <ISO> --verdict <ok|must-fix>
release: node ~/.claude/tools/git-tidy/git-tidy.mjs lane release --repo <abs> --folder <abs snapshot folder>
```

`acceptance` is the feature's own `acceptance` when the plan gives one; else, for the pieces that have landed, each piece's own
`acceptance` and `the spec's lines of pieces <ids>` for those with none (when the feature has a `spec`); `none in the plan` when
neither is there. Two `--tess` starts of one feature at the same moment can both claim a snapshot and mark it: the tess-on
check and the mark are not under one lock.

`--qa` takes tess's levels (`quick`, the default, `smoke`, `checks`, `full`, `review`, `tests`, `edge`, `deps`, `ui`,
`repro`, `e2e`; several with spaces or commas), only on the owner's ask. `suite: yes` only for the first `full` tess at that
sha (no mark at it has `full`), so one full suite runs per sha. Whatever the `--qa` level, a feature with no land is refused
(`<feature> has no land yet: tess checks landed work`), and so is one a tess is on while a feature tess runs (`tess is on <feature> at
<sha8>`). A mark that cannot be written after the
claim is refused with the command that releases the spare snapshot.

`--proof` is for the proof run of a piece that has landed: tess's Proof mode runs the piece's `proof` and `guard` commands at
the piece's own landed commit, or at the land of its linked tests when one landed after it (see [pieces.json](#piecesjson)). The
linked tests are the `ready` branches of [the tests link](#the-done-command) for the piece, or for its feature when the link names
no piece. As with `--piece`, an unknown piece, or one that two plans share with no `--job`, is usage (exit 2). It refuses (exit 1,
`start refused: <why>`), in this order:

- `<piece> has no proof or guard in the plan of job <job>`
- `the land ledger cannot be read (<why>): it hides every land`
- `<piece> has not landed since its plan's base (job <job>)`; a piece that landed twice counts by its newest land: `T` is that land's commit
- `the trust log cannot be read (<first line of the error>)`
- `a proof of <piece> at <sha8> started <n> min ago: wait for its verdict`, when a `proof-start` of that piece at `T` is under
  20 minutes old (`<n>` whole minutes). A `proof` verdict, a `proof-start` older than that (tess died) or none lets it start.

Then it makes the folder `~/.claude/state/board/repos/<repo-key>/proofs/` (`0700`; `<repoStateDir>` below) and claims a
snapshot at `S`, the run-at commit: `T`, the commit the piece landed as, or the newest land of its linked tests after it. It is
never the base's tip, so a later land on main changes nothing. A failed claim is
refused as for `--tess`. It then appends a `proof-start` record to [the trust log](#the-trust-log). When that record cannot be
written it refuses with `snapshot <slot> is claimed, but the proof-start record was not written (the trust log cannot be made
or written); release it: <release command>`. It prints tess's brief:

```text
snapshot <slot> at <T8>; proof of <piece> started (job <job>)
start tess with description "tess <slot> proof <piece>" and this brief, whole:
tess proof: <piece> of job <job> at <T8> (landed) in <folder>; base <B8> (main before the land)
sha: <T, 40-hex>
run at: <S, 40-hex>
base: <B, 40-hex>
files: <the piece's files, comma-space separated>
spec: <the feature's spec, or none>
acceptance: <the piece's acceptance, or none>
second grader: <yes|no>
proof: <command>
guard: <command>
tests: node --test <path>
tests: <n> more not listed
detail: <repoStateDir>/proofs/<job>-<piece>-<T8>.md
done: node ~/.claude/tools/board/board.mjs done --repo <repo> --job <job> --proof <piece> --sha <T> --verdict <pass|fail|vacuous> --strength <strong|weak> --caught <caught>/<shown> [--second <caught>/<shown>] --detail <detail>
release: node ~/.claude/tools/git-tidy/git-tidy.mjs lane release --repo <repo> --folder <folder>
```

`<slot>` is the snapshot's lane (`lane-<n>`), `<T8>` and `<B8>` the first 8 characters of `T` and of `B`, the base commit
(main before the land). There is one `proof:` line per proof command and one `guard:` line per guard command, in the plan's
order. `run at:` prints only when `S` is not `T`. The `tests:` lines print only when the linked lands added or changed test
files (`*.test.mjs`, `*.test.js` or `*.test.cjs`; a file a later land deleted is left out): one `node --test <path>` line per file,
at most 8, then `tests: <n> more not listed`. tess runs them like guards, at `run at:`. `second grader: yes` on 1 in 4 shas (by the sha's last byte): tess then starts a second breaker, and the done line asks
for its `--second` counts. tess runs the `done:` line with its verdict, then the `release:` line, which frees the snapshot.
Two starts of one piece at the same moment can both claim a snapshot and both record `proof-start`: nothing locks it, and the newest
result at `T` is the one that counts.

`--proof <piece> --regrade` runs the proof again at the land of the piece's linked tests. `--regrade` goes only with `--proof`
(else usage, exit 2: `--regrade goes with --proof. <usage>`). It claims the snapshot at `S` and writes a `regrade-start` record
in place of the `proof-start`. It shares the refusals above up to the trust log, then refuses (exit 1, `start refused: <why>`), in
this order:

- `<piece> has no first proof at <T8>: start its proof first`
- when no re-grade is due: `<piece> has a re-grade at <S8> already`; or `<piece>'s first proof at <T8> is <verdict> <strength>: only a pass or vacuous proof that is not strong is re-graded`; or `no test branch linked to <piece> has landed since its first proof`
- `<piece> has a re-grade running since <at>`, when a `regrade-start` of that piece at `T` and `S` is under 20 minutes old

A re-grade is due once a linked test branch has landed after the piece's first proof started (after the proof record, when no
`proof-start` was written), the first proof is a `pass` or `vacuous` that does not count as strong, and no `regrade` is recorded
at `S`. It prints the head lines `snapshot <slot> at <S8>; re-grade of <piece> started (job <job>)` and the same `start tess with
description "tess <slot> proof <piece>"` line, then tess's brief, which differs from the proof brief in these lines:

```text
tess re-grade: <piece> of job <job> at <S8> (tests landed) in <folder>; landed <T8>, base <B8>
previous: <the first proof's detail path, or none>
detail: <repoStateDir>/proofs/<job>-<piece>-<T8>-regrade-<S8>.md
done: node ~/.claude/tools/board/board.mjs done --repo <repo> --job <job> --proof <piece> --sha <T> --regrade <S> --verdict <pass|fail> --strength <strong|weak> --caught <caught>/<shown> [--second <caught>/<shown>] --detail <detail>
```

`run at:` always prints in a re-grade, `previous:` is right before `detail:`, and every other line is the proof brief's.

`--fix` is for an off-plan fix: it adds the fix to a plan as a piece, so the tick's queue and its tess marks count it like
any piece, then starts it as `--piece` does. Without `--job`, the piece goes into the repository's own fixes plan,
`~/.claude/state/board/repos/<repo-key>/fixes.pieces.json` (job `fixes`, `rolling: true`, made and remembered on first use),
with a feature of its own; with `--job
<slug> --feature <feature>` it becomes a piece of that feature in the job's plan (the fix of a must-fix, so one tess
checks the feature again). For a lex job the board writes it into its own file, `<repo-key>/added-<job>.pieces.json`
(`{ "job", "base", "pieces" }`, mode `0600`), never into lex's pieces.json; every command reads a job's plan as lex's pieces and
the added ones (**A job's plan**, above). With `--job` of the fixes plan, the piece goes there as without `--job`. The piece
is `{ "id", "feature", "files", "branch"?, "acceptance": "Fix: <spec>" }`, and the brief
starts `Fix: <spec>`. `--files` is a comma-separated list of repository-relative paths (`\` read as `/`); `--branch` names
tess-write's `test/<topic>` when the fix makes its failing tests pass, else the branch is `lane/<id>`. The file is changed only
by an append under `<file>.lock` (`<file>` is the fixes plan or the added file): the new content is written to
`<file>.<pid>.tmp`, checked by the plan reader (for the added file, the merged plan must read), then renamed over the file; a
temp file a killed writer left is removed by the next one.

The same `--fix` again (same id, files, branch and spec) writes nothing and starts the piece again, so a second call prints
`already claimed in lane-<n>; brief again:`. `--fix` refuses (exit 1, `start refused: <why>`): a file that is empty, absolute,
holds `..`, NUL or a line break; a spec that is empty, over 500 characters or more than one line; an id the plan already has
as a feature or piece with other files, branch or spec; a `lane/<id>` that exists, or a branch that has landed before; and,
without `--job`, a remembered plan of lex's whose job is `fixes`. A bad id or branch name is usage (exit 2), before anything is
written; an id that is not 1 to 64 letters, digits, `-` and `_` gives `--fix needs an id of letters, digits, - and _, at most
64 characters`. When the start is refused after the fix was added (the piece overlaps a lane, the base has a finding), its
first line ends `the fix is queued as piece <id> of job <job>: start it with node ~/.claude/tools/board/board.mjs start
--repo <repo> --piece <id> --job <job> once the tick says startable`; the tick shows it in the queue meanwhile (once its run moves up it shows
`moved up (lex plans it)` instead, and lex's plan brings its new pieces). A lex re-plan keeps a piece `--fix --job` added, as it is in the board's file and not in lex's pieces.json; before that, a re-plan
dropped it (`docs/adr/0023-off-plan-fix-start.md`).

`--found owner|tess|spot|codex|other|none` is required with `--fix`: who found the defect the fix is for (`spot`: the board's
spot check), or `none` for new work or a planned follow-up (no defect). Without it, or with another value, it is usage
(exit 2): `--fix needs --found owner|tess|spot|codex|other (who found the defect) or none (new work or a planned follow-up: no
defect). <usage>`, refused before anything is written. `--found` goes only
with `--fix`; with `--piece`, `--tess` or `--proof` it is usage too. When `--fix` adds a new piece to a plan, it first appends a `fix` event
to [the trust log](#the-trust-log).

`--proof-of <piece>` says the fix is for a failed proof of that piece. It goes only with `--fix` (else usage, exit 2, like
`--branch`, `--feature` and `--found`) and takes a name (letters, digits, `-` and `_`). The piece is looked up in the plan the fix
goes into: the `--job` plan, or the repository's `fixes` plan without `--job`. When that plan has no such piece, the start is
refused (exit 1) with `--proof-of <piece>: job <job> has no piece <piece>`, and nothing is added. The new fix piece gets no
`proof`: its `guard` is that piece's `proof` commands, then that piece's `guard` commands, duplicates dropped and the first 8
kept (a piece with neither gives a fix with no `guard`). The fix's own proof is recorded by dev with `set-proof`. When the fix
is new and the copy was cut, the second line `start --fix` prints is `guard: <n> of <piece>'s commands dropped (at most 8)`
(`<n>` is how many were dropped). The `fix` event then carries `proofOf` and `sha`.

Every name and path is cleaned of control characters; the folder, repository and file paths and every word of a printed command
are shell-quoted when they hold a space or a quote. Exit 0
started or brief again; 1 refused, or the claim failed (`start refused: lane claim exit <n>: <line>`, the claim's exit codes,
or its `lane not ready` lines); 2 usage: a bad flag, not exactly one of `--piece`, `--tess`, `--fix` and `--proof`, a `--fix` with no `--found` or with a value that is not one of the six, a `--found` or `--proof-of` that goes with no `--fix`, a `--proof-of` value that is not a name, an unknown id, an id in two
plans with no `--job`, no remembered plan (tick once with `--plan`), or a tick that failed.

## The ladder commands

The ladder gives a run one of three layers: 1 `fast`, 2 `planned`, 3 `deep`. `ladder` records the layer the boss picked and
each move up, draws the spot check of a layer-1 run (`--spot`) and sets how often it is drawn (`--spot-rate`), and with none of
`--start`, `--move`, `--reopen`, `--spot` and `--spot-rate` it shows the scores of the runs ([the view](#the-ladder-view));
`set-proof` gives a fix piece its own proof. A run is a job slug or a piece id.

```sh
node ~/.claude/tools/board/board.mjs ladder --repo <abs main checkout> --start <run> --layer <1|2|3> --why <text>
node ~/.claude/tools/board/board.mjs ladder --repo <abs main checkout> --move <run> --layer <2|3> --stage entry|built|landed [--found owner|tess|spot|codex|other] --why <text>
node ~/.claude/tools/board/board.mjs ladder --repo <abs main checkout> [--files <path,...> | --run <id>]
node ~/.claude/tools/board/board.mjs ladder --repo <abs main checkout> --reopen --why <text>
node ~/.claude/tools/board/board.mjs ladder --repo <abs main checkout> --spot <run>
node ~/.claude/tools/board/board.mjs ladder --repo <abs main checkout> --spot-rate <0-10> --why <text>
node ~/.claude/tools/board/board.mjs set-proof --repo <abs main checkout> --piece <id> [--job <slug>] --proof <command> [--proof <command>]... [--guard <command>]... [--replace]
```

The order of use:

- The boss runs `ladder --start` before it starts `lex-brainstorm` (layer 1; `start --fix` follows its aligned brief,
  with `--spec` ending `; aligned: <path>`) or lex (layers 2 and 3).
- The boss runs `ladder --move` when a run moves up. A move is one-way and goes to layer 2 or 3 only. A move from layer 3 is
  refused: stop and ask the owner.
- After a layer-1 run's proof passes, the boss runs `ladder --spot`. When it prints `picked`, tess reviews the run's feature
  (`start --tess <feature> --job <job> --qa review`), and a must-fix moves the run up (`--move ... --found spot`).
  `board tick` prints the draw and, when it is picked, the tess start as `spot` do lines.
- The boss runs `ladder --spot-rate` only on the owner's word, with the owner's words as `--why`.
- dev runs `set-proof` on a fix piece whose brief says `proof: none yet`, at any layer, before its first helper brief.

`ladder --start` appends a `layer` event with stage `start` to [the trust log](#the-trust-log) and prints
`ladder: <run> starts at layer <n>`. A run that has not moved can be started again: the newest start wins. `ladder --move`
appends a `layer` event with the `--stage` given and prints `ladder: <run> moves up from layer <n> to <m> (<stage>)`.
A move at stage `entry` is refused once the run has landed: a landed run moves at `built` or `landed`.
A move at stage `entry` or `built` of an unlanded fix piece takes it out of the tick's waiting queue (`moved up (lex plans it)`).
`--found` is for `--move` only. `--why` is one printable line of at most 300 characters.

`ladder --spot <run>` takes only `--repo`. The first call for a run draws 1 in N, where N is the rate in force (0 is off), and
appends a `spot` event. When the run's first `proof` event is weak (a verdict other than `pass`, or a strength other than
`strong`, `old` and ungraded included) and the rate is above 0, the run is picked; otherwise the draw is 1 in N. Every call, the first and
each later one, prints the run's first recorded draw and exits 0:

- `spot <run>: picked (weak proof): a tess review of the run's feature is due`
- `spot <run>: picked (1 in <N>): a tess review of the run's feature is due`
- `spot <run>: not picked (1 in <N>)`
- `spot <run>: not picked (spot checks off)`

A later call never draws again, and when two draws are made at once the run's first `spot` line in the trust log is the draw
both print. `--spot` refuses (exit 1, on stderr, `spot <run> refused: <why>`):

- `the trust log cannot be read`
- `only a layer-1 run gets a spot check`, also for a run with no layer record
- `nothing of it has landed yet`

When the draw cannot be appended it exits 1 with `spot <run>: the draw was not written (the trust log cannot be written)`.

`ladder --spot-rate <0-10> --why <text>` takes only `--repo` and `--why`. It appends a `spot-rate` event and prints
`spot checks: 1 in <N>`, or `spot checks: every layer-1 run` for 1, or `spot checks: off` for 0. A value that is not a whole
number from 0 to 10 exits 2 with `--spot-rate takes a whole number from 0 to 10.` followed by the usage text. When the event
cannot be appended it exits 1 with `spot checks: the rate was not written (the trust log cannot be written)`. The rate in
force is the newest valid `spot-rate` event; with none it is 1 in 3. A draw uses the rate in force when it is made and
records it on its line. The rate draws only runs whose first proof is a strong pass, or that have no proof event; a weak first
proof is picked at any rate above 0.

`ladder` refuses (exit 1, `ladder refused: <why>`):

- `<run> has moved: its start is fixed`, for a `--start` after a move
- `<run> has landed: its start is fixed`, for a `--start` after a land of the run's branch (`lane/<run>`, or the piece's own
  `branch`), or of any piece of a job named `<run>`
- `<run> has landed: move it with --stage built or landed`, for a `--move --stage entry` after a land, by the same check as
  `--start`
- `the remembered plans cannot be read: <why>`, for a `--start` or a `--move --stage entry` while the list of remembered plans cannot be read
  (torn, a link or too big): the land check needs it
- `<run> has no start: run --start first`
- `layer 3 is the top: stop and ask the owner`
- `moves are one-way: <run> is at layer <n>`, for a `--layer` that is not above the current one
- `the record was not written: <trust file>`

The check and the append are not one step, so two `--move` at once may both append. The reader applies one of them (the
first in the file that is above the current layer), so the layer stays right.

`set-proof` records the `proof` (and the `guard`, when given) of a fix piece (its `acceptance` starts `Fix: `), at any layer, in the file that holds it, through the same lock, temp file and
checked rename as `start --fix`: lex's pieces.json or the fixes plan when that file has the piece (a fix appended before the added
file existed), else the job's added file. It prints `set-proof: <id> of job <job> has its proof now`. The plan reader checks the command as
it checks any proof: one printable line of 1 to 1000 characters, and at most 4 commands in `proof` and 8 in `guard`.
`--proof` is given 1 to 4 times (duplicates dropped, order kept; more is usage, exit 2) and `--guard` 0 to 8 times: each given
guard command is appended to the piece's `guard` when it is not there yet. A proof is set once, or replaced with `--replace`
(only the proof: the guard commands stay and the given ones are appended), only on a fix piece, and only before its branch has
landed. `set-proof` refuses (exit 1, `set-proof refused: <why>`):

- `the remembered plans cannot be read: <why>`, while the list of remembered plans cannot be read (torn, a link or too big)
- `no piece <id> in the remembered plans: check --piece and --repo (a fix piece comes from board start --fix)`
- `<id> is in jobs <a> and <b>: add --job <slug>`
- `<id> is a planned piece: its proofs are lex's; ask lex to change them in the plan`
- `<id> would have <n> guard commands: at most 8`, when the guard with the given commands added is over 8
- `<id> has a proof already: to change it before its build (after a send-back), run set-proof again with --replace`. A fix
  started with `--proof-of` has no proof (the copied commands are its `guard`), so set-proof records its own. An empty `proof`
  list (`[]`) is no proof, so set-proof records over it.
- `<id> has landed: a proof is recorded before the build; start a new fix with board start --fix and set its proof before its build`
- `another board command is writing <file>; run it again` (`<file>` is the file that holds the piece)
- the plan reader's own message for a command it does not accept; the file is unchanged

Exit 0 recorded or shown, 1 refused, 2 usage. A usage error is on stderr and starts `board ladder: ` or `board set-proof: `, then the
usage text. It is a flag that is unknown or has no value, a `--repo` that is not an absolute path, a run, piece or job that is
not a name, a missing `--layer`, `--why` or `--proof`, a `--layer` outside the form's range, a `--stage` that is missing
from `--move` or given with `--start`, a `--found` that is not one of the five values (`none` is refused) or is given with `--start`, and a `--why`
that is not one printable line of 300 characters at most. The view forms add more: more than one of `--start`, `--move`,
`--reopen`, `--spot` and `--spot-rate` (`ladder takes at most one of --start, --move, --reopen, --spot and --spot-rate`); a
`--spot` with any flag but `--repo`; a `--spot-rate` with any flag but `--repo` and `--why`, or with a value that is not a whole
number from 0 to 10; `--layer`, `--why`, `--stage` or `--found` given to the view; `--files` with `--run`; `--files` or `--run` given with
`--start` or `--move`; a `--files` path that is bad (see below); and an 11th `--files` path. `ladder` writes only the trust log
(the `layer`, `ladder-open`, `spot` and `spot-rate` events, and the base housekeeping in git config that `openRepo` makes); `set-proof` writes only the plan file or the added file that holds the piece.

### The ladder view

`ladder` with none of `--start`, `--move`, `--reopen`, `--spot` and `--spot-rate` shows how the runs did. It reads the trust log, the land ledger, the
remembered plans and git, and writes nothing. It prints a few lines and exits 0.

An attempt is the span of one run at one layer. The start opens the first attempt; each move that is applied (one that goes
up) ends the attempt and opens the next at the new layer. A run with no start has no attempt and is not shown. An attempt
holds the lands of the run's pieces that fall inside its span. The pieces of a run come from the remembered plans, or from
the `job` event the trust log kept when the plan was forgotten; when neither has them, the pieces are unknown. A piece read
from a `job` event counts as having a proof only when the event has `hasProof: true` and `isGuardOnly: false`; a record
without `isGuardOnly` (written before that field existed) counts as no proof. An attempt after a move leaves out its run's
own fix piece when that piece never landed.

Each attempt gets one of five verdicts, checked in this order:

1. An attempt that a move ended is `bounce` when the move was at stage `entry`, else `fail`. A `--found owner` or `--found spot` on that
   move makes it owner- or spot-found.
2. The last attempt (no move after it) is `fail` when the first proof of a piece failed at any land in it (a later re-land that
   passes does not clear it). The first proof is the first `proof` event of that piece at the sha of that land.
3. Else the last attempt is `open` when a piece of the run has not landed or the attempt has no land, when the pieces are
   unknown, or when a piece that landed in it has a proof and no proof result yet. The run line shows the first of these
   that holds, in this order: `not all landed`, `pieces unknown`, `proof not run yet`. A missing land or unknown pieces
   keep it `open` however long; once every piece has landed and the pieces are known, a proof still not run 72 hours
   after the newest land in it makes it `unproved` (settled) instead.
4. Else it is `unproved` when a piece that landed in it has no proof or only a guard, its first proof was `vacuous`, or its
   first proof was a `pass` whose grade counts `weak` or `old` or that was not graded (a proof recorded before plan
   final-round has no grade).
5. Else it is `pass`: each landed piece's first proof was a `pass` whose grade counts strong: at least 3 wrong builds a breaker
   showed, every one caught.

Then a late fix can turn an attempt into `fail` (see the rules below), and a spot check can change a layer-1 attempt (see
below). `open` never counts as a pass. A `pass` or `unproved`
that has not settled yet is counted as open, not as a pass.

An attempt settles 72 hours after its newest land in it. Until then its `pass` or `unproved` is not settled. A `fix` event
counts against an attempt when all of these hold:

- it has a `--found` of `owner`, `tess`, `spot`, `codex` or `other`; a fix with no `--found`, or with `none`, never counts;
- it has no `--proof-of`;
- it is not older than the trust log's first `layer` event: a fix from before the ladder was used never counts and is not in
  the `unattributed` line;
- it waits or matches an attempt, tried in this order:
  - its job is a run: it counts against the last attempt of that run;
  - its piece has landed (the first land of its branch at or after the fix): `git blame` at that land's base
    (`lib/ladder-cause.mjs`) names the commit that wrote each line the fix changed, and the fix counts against each attempt whose
    land holds such a commit. A pure insertion is blamed on the line before it. Test files are blamed only when the fix changed
    nothing else. Only files the fix modified are blamed, not added or deleted ones. A line older than every recorded land counts
    against no one. Only the newest 20 landed fixes are blamed;
  - its job is no run and its piece has not landed yet (no land of its branch at or after the fix): until the fix lands it
    charges no one (`board ladder` shows `fixes not landed: <n>`);
  - otherwise (only added or deleted files, an older landed fix past those 20, or any git failure): one of its
    piece's files is in a land of an attempt that came before the fix and no more than 72 hours before it, and the fix counts
    against the attempt of the newest such land.

A fix whose piece is in no remembered plan of its job is not matched; it is counted in the `unattributed` line.

The attempt becomes `fail` (owner- or spot-found when `--found` was `owner` or `spot`) and is settled.

The `repairs` entries of a landed piece count here as `fix` events dated at that piece's newest land.

A layer-1 attempt that has no move after it and would be `pass` or `unproved` also goes through its spot check, by the run's
`spot` event, its `spot-found` lines and the tess mark of the run's feature (a mark started at or after the draw, with tess's `done` verdict):

- no draw: `open (spot not drawn: run board ladder --spot <run>)`;
- picked, with no `spot-found` line, and no such mark has a verdict: `open (spot check pending)`; a tess marks file that cannot be read counts as pending,
  never as clean;
- picked, and the verdict is `must-fix`, from a `spot-found` line at or after the draw (written by `board done --verdict must-fix`) or from
  the mark: `fail`, counted with the owner- or spot-found fails. A later `ok` mark never clears it: the attempt stays failed.
  The fix that lands for it (`--found spot`) and a move up (`--found spot`) count against the same attempt;
- picked, with no `spot-found` line, and tess's verdict is `ok`: the verdict as before, and the attempt counts as checked;
- not picked: the verdict as before.

The lines come in this order:

- (a) The pause line: `ladder: L1 open`, or `ladder: L1 open (no runs recorded yet)` with no attempt at all, or
  `ladder: L1 paused (3 fails, 1 owner- or spot-found in the last 8): start every job at layer 2 until the evidence review runs board ladder --reopen`.
- (b) One line for each layer, 1 to 3: `L1 last 8: pass 3 (checked 1), unproved 1, fail 3 (owner or spot 1), bounce 1; open 1`. It counts the last 10
  settled attempts of the layer. On the L1 line `pass <n>` is followed by `(checked <k>)`, the settled passes whose spot check
  came back clean; the L2 and L3 lines have no such part. `open` counts all its attempts that are not settled. With no settled attempt:
  `L3: no settled runs; open 0`.
- (c) The closed areas: `closed for L1: home/tools/board (2 fails, 0 owner- or spot-found in its last 4)`, or `closed for L1: none`. The
  areas are sorted by name and joined by commas, 5 at most, then `, +2 more` for the rest.
- (d) The detection line: `detection: 1 of the last 8 settled layer-1 starts bounced`. It counts the last 10 settled layer-1 attempts.
  From 3 bounces on, the line ends `: you pick too low; read their why lines` (the ladder skill's rule: 3 of the last 10 layer-1
  starts bounced means you pick too low).
- (e) The spot line, right after the detection line: `spot checks: 1 in 3 (default)`. After a `spot-rate` event it reads
  `spot checks: <1 in N | every layer-1 run | off> (set <YYYY-MM-DD>: <why>)`, with the day and the `--why` of that event.
- (f) Only when above 0, in this order: `trust: 2 unreadable lines` (lines of the trust log that did not parse),
  `ledger: 1 unreadable lines` (the same for the land ledger), `unattributed: 3 fixes` and
  `fixes not landed: 1 (they charge no one until they land)` (counted fixes not under a run whose piece has not landed yet).
- (g) With `--files`, one line for each path (below).

The pause rule: layer 1 is paused when, among the last 10 settled layer-1 attempts since the newest `ladder-open` event, 3
are `fail` or 2 are owner- or spot-found. A `bounce` is not a `fail`. While it is paused, the boss starts every job at layer 2.

The area rule: the area of a file is its folder cut to its first 3 parts, so `home/tools/board/lib/x.mjs` is in
`home/tools/board`, and a file with no folder is in `.`. An area is closed for layer 1 when, among its newest 5 settled
attempts (any layer) that hold a file in it, 2 are layer-1 fails or 1 is a layer-1 owner- or spot-found. The files of an attempt are
those of its lands, read from git. A land past the first 60 diffs of one view (newest runs first), or one git cannot read, has
no files, and an attempt with such a land counts for no area.

`--files <path,...>` is at most 10 paths relative to the repository, with `/` or `\` between the parts. A path that is empty, starts
with `/`, starts with a drive letter, has a `..` part or has a null or line-break character is a usage error. After the lines above, each path
gets a line, the open or closed state of its area for layer 1:

```
file home/tools/board/lib/x.mjs: home/tools/board closed for L1; repeat: run fix-login (layer 1) landed it 20 h ago
```

The repeat note is there when a land that holds the path is less than 72 hours old; it names the newest such land, its run, the
layer of its attempt and its age in whole hours.

`--run <id>` replaces all lines with one line for that run:

```
ladder fix-login: layer 2 (planned) from layer 1: the fix touched two areas -> pass so far, settles in 40 h; landed 2/2, proofs first try 2/2 (strong 2, vacuous 0), fixes after land 0 (owner or spot 0); layer 2 last 4: pass 3, fail 1
ladder fix-typo: layer 1 (fast) -> open (proof not run yet); landed 1/1, proofs first try 0/1 (strong 0, vacuous 0), fixes after land 0 (owner or spot 0); layer 1 last 6: pass 4, fail 2
```

It names the layer the run is at now and, when the run has moved, `from layer <n>:` and the why of that move. Then come the verdict
of the last attempt (`so far, settles in <n> h` when it is a `pass` or `unproved` that has not settled, and the reason in
brackets when it is `open`) and these counts:

- `landed 2/2`: the pieces of the run that have landed, of all its pieces;
- `proofs first try 2/2 (strong 2, vacuous 0)`: of the landed pieces that have a proof, those whose first proof was `pass`;
  `strong`, how many of those count strong (at least 3 wrong builds shown, every one caught); `vacuous`, how many first
  proofs were `vacuous` (they are not in the first number);
- `fixes after land 0 (owner or spot 0)`: the fixes counted against the run's attempts, plus its moves that had a `--found`, and
  how many of them were found by the owner or by a spot check;
- `layer 2 last 4: pass 3, fail 1`: the line (b) numbers of that layer.

A `--run` with no layer record exits 2 with `no layer record for run <id>`.

`--reopen --why <text>` ends a pause. It is refused (exit 1) with `ladder refused: layer 1 is not paused` when layer 1 is not
paused. Else it appends a `ladder-open` event to [the trust log](#the-trust-log) and prints
`ladder: L1 resumes; the pause counts only runs started after now`. From then on the pause rule counts only the attempts that
started after that event. `--reopen` takes only `--repo` and `--why`; `--why` is one printable line of at most 300 characters.

A trust log or land ledger that cannot be read gives exit 2 and `board ladder: unexpected failure: <why>`.

## The trust log

The trust log of a repository is `~/.claude/state/board/repos/<repo-key>/trust.jsonl`, in the same folder as the tess marks and
the fixes plan. It holds one JSON line per event (`lib/trust-log.mjs`):

```json
{ "v": 1, "at": "<ISO time>", "kind": "<kind>" }
```

`v` is the format version, `at` the time of the event and `kind` its type; each kind adds its own fields. There are
thirteen kinds today, `fix`, `proof`, `proof-start`, `job`, `review`, `layer`, `ladder-open`, `spot`, `spot-rate`, `spot-found`, `tests`, `regrade` and `regrade-start`. The `fix` event:

```json
{ "v": 1, "at": "<ISO time>", "kind": "fix", "job": "<job>", "feature": "<feature>", "piece": "<id>", "found": "owner|tess|spot|codex|other|none|unknown" }
```

`start --fix` writes it when it adds a new fix piece to a plan, before the piece starts; `found` is the `--found` value
(`unknown` only in records written before plan final-round, when `--found` was optional). With `--proof-of` the event has two more fields, and only then:

```json
{ "v": 1, "at": "<ISO time>", "kind": "fix", "job": "<job>", "feature": "<feature>", "piece": "<id>", "found": "owner|tess|spot|codex|other|none|unknown", "proofOf": "<piece>", "sha": "<40-hex>|null" }
```

`proofOf` is the `--proof-of` piece and `sha` the newest commit that piece landed as in the tick's lands, `null` when it has none. The same `--fix` again, while the plan still holds its piece, adds nothing to the plan and writes no second record (a lex
re-plan keeps a piece in the added file, so that fix adds nothing again; a piece a re-plan dropped from lex's own pieces.json, a fix
appended before the added file existed, is added and recorded again). A start
killed between adding the piece and writing the record leaves that fix unrecorded; fixes started before the log existed have
no record either.

`done --proof` writes the `proof` event: the verdict and strength of a proof run of a piece at one sha. `detail` is there only when given;
events written before plan final-round have no `strength` and read as ungraded.

```json
{ "v": 1, "at": "<ISO time>", "kind": "proof", "job": "<job>", "piece": "<id>", "sha": "<40-hex>", "verdict": "pass|fail|vacuous", "strength": "strong|weak", "wrong": 3, "caught": 3, "detail": "<abs path>" }
```

`wrong` and `caught`: the wrong builds the breaker showed and how many a command caught (`wrong2`, `caught2`: the second
breaker's, on 1 in 4 shas). readTrust gives each `proof` event `graded`, its written strength, and `strength`, the grade it
counts for: `old` for a strong grade without counts, `weak` once any event of its job, piece and sha shows a missed wrong
build; nothing raises a grade.

`board start --proof` writes the `proof-start` event, after it claims the snapshot, to mark the start of a proof run. `runAt` is
the commit the run's snapshot is at: `sha`, or the land of the piece's linked tests when one landed after it. A `proof-start` with
no `runAt` (written before this field) stays valid.

```json
{ "v": 1, "at": "<ISO time>", "kind": "proof-start", "job": "<job>", "piece": "<id>", "sha": "<40-hex>", "runAt": "<40-hex>" }
```

`board start --proof --regrade` writes the `regrade-start` event, with the same fields, after it claims the snapshot at `runAt`.
`board done --proof --regrade` writes the `regrade` event: a `proof` event with `runAt`, whose `verdict` is `pass` or `fail`.
`withGrades` does not grade a `regrade` event.

```json
{ "v": 1, "at": "<ISO time>", "kind": "regrade-start", "job": "<job>", "piece": "<id>", "sha": "<40-hex>", "runAt": "<40-hex>" }
{ "v": 1, "at": "<ISO time>", "kind": "regrade", "job": "<job>", "piece": "<id>", "sha": "<40-hex>", "runAt": "<40-hex>", "verdict": "pass|fail", "strength": "strong|weak", "wrong": 3, "caught": 3, "detail": "<abs path>" }
```

`tick --forget-plan` writes the `job` event when it removes a plan: what the plan was when it left the list, so
[the trust command](#the-trust-command) can count the job later. `pieces` has one entry for each piece of the plan, in order;
`hasProof` is true when the piece has a `proof` or `guard`, `isGuardOnly` is true when it has a `guard` and no `proof`, and
`branch` is there only when the piece names one (else it is `lane/<id>`).

```json
{ "v": 1, "at": "<ISO time>", "kind": "job", "job": "<job>", "path": "<abs pieces.json>", "base": "<40-hex>", "pieces": [{ "id": "<id>", "hasProof": true, "isGuardOnly": false, "branch": "<branch>" }] }
```

When the plan could not be read at the forget, `job` and `pieces` are null (and there is no `base`).

`trust --review` writes the `review` event after it prints the review brief. It has no other field; the review-due line counts
from the newest one.

```json
{ "v": 1, "at": "<ISO time>", "kind": "review" }
```

`ladder --start` and `ladder --move` write the `layer` event (`lib/ladder.mjs`): the layer of a run (a job slug or a piece id), the
stage it was recorded at and the why. `stage` is `start` from `--start`, and `entry`, `built` or `landed` from `--move`. `found` is
there only when `--move --found` gave it.

```json
{ "v": 1, "at": "<ISO time>", "kind": "layer", "run": "<run>", "layer": 1, "stage": "start|entry|built|landed", "why": "<text>", "found": "owner|tess|spot|codex|other" }
```

`currentLayer` (`lib/trust-log.mjs`) reads the layer of a run from these events in file order. A start counts only until the
first move. A move counts only when its layer is above the current one; a move with no start before it, or not above, is ignored.

`board ladder --reopen` writes the `ladder-open` event, `{ "v": 1, "at": "<ISO time>", "kind": "ladder-open", "why": "<text>" }`
(`lib/ladder.mjs`). The view reads the newest one to count the pause (see [the ladder view](#the-ladder-view)).

`board ladder --spot` writes the `spot` event (`lib/ladder-spot.mjs`), once for a run: its first call. `picked` is `true` or
`false`, and `rate` is the rate in force at the draw (0 when spot checks are off). The optional `why` is `"weak proof"` when the draw
picked the run because its first proof was weak, old, vacuous or ungraded; it is absent otherwise. Every reader takes the run's first `spot` line
in file order, so a second line from a draw made at the same time never counts.

```json
{ "v": 1, "at": "<ISO time>", "kind": "spot", "run": "<run>", "picked": true, "rate": 3 }
{ "v": 1, "at": "<ISO time>", "kind": "spot", "run": "<run>", "picked": true, "rate": 3, "why": "weak proof" }
```

`board ladder --spot-rate` writes the `spot-rate` event, `{ "v": 1, "at": "<ISO time>", "kind": "spot-rate", "rate": 3, "why": "<text>" }`.
The newest one whose `rate` is a whole number from 0 to 10 is the rate in force; with none it is 1 in 3. The view's spot line
shows it.

`board done --verdict must-fix` writes the `spot-found` event (`recordSpotFound` in `lib/ladder-spot.mjs`), one for each picked run of
the feature. It says tess found a must-fix in the run's feature at `sha`. A picked run with a `spot-found` line at or after its draw
scores `fail` whatever the tess mark says later, so a later `ok` never clears it.

```json
{ "v": 1, "at": "<ISO time>", "kind": "spot-found", "run": "<run>", "job": "<job>", "feature": "<feature>", "sha": "<40-hex>" }
```

`tests` = { job, piece, feature, branch, verdict, why? }, written by `board done --tests` (piece, verdict `ready` or `none`) and by
`board done --tess --tests` (feature, verdict `ready`). The one not given is null.

```json
{ "v": 1, "at": "<ISO time>", "kind": "tests", "job": "<job>", "piece": "<id>", "feature": null, "branch": "test/<topic>", "verdict": "ready" }
```

The newest `tests` event per piece or feature and branch counts (`testLinks` in `lib/trust-log.mjs`); the same link again writes a
second event.

`latestProof` (`lib/trust-log.mjs`) gives the newest `proof` or `proof-start` record of a job's piece at one sha (it reads no `regrade` or `regrade-start` event). Each landed sha has its own
records.

The file is append-only and has no lock: each event is one line written in one append (`O_APPEND`), so two writers never mix
their lines; a last line with no newline (a torn write) gets one before the next event, so it never swallows it. It is owner-only (file `0600`, folder `0700`, made when missing), opened without following a link and never
through a second hard link, and at most 32 MiB; the reader has the same cap. A record that cannot be written never stops
the start: stderr gets `trust record not written for fix <id> (job <job>); the start goes on`.

The reader (`readTrust`) returns the records in file order and counts as `unreadable` every line that does not parse or lacks `v`,
`at` or `kind`, so a torn or edited line is never read as a record. A missing file has no records.

## The status line rows

`home/statusline.mjs` prints 2 rows when idle (git and session) and at most 4 when busy (spec R18, owner decisions RC14 to RC20
of 2026-11-22); the row budget is 6 rows from 20 terminal lines, 4 on 12 to 19 lines and 2 below 12. Each row is fitted to
`COLUMNS - 5` (Claude Code cuts a row there); from 90 usable columns each row leads with an 8-character dim label. From top to
bottom, at 100 columns:

| Row | Example (100 columns) | From |
| --- | --- | --- |
| agents, only while an agent runs | `agents  5 running · 1 done · ! tess-review quiet 6 min` | the board's agents (`lib/layout.mjs`) |
| git | `git     claude-setup  main  ↑2 to push · 1 staged · 3 changed · 1 new · stash 1` | the board's repositories (`lib/git-rows.mjs` gitLineRows) |
| git row 2: lanes or a second repository | `lanes   r18-git ↑2 ~3 dev · r18-est ↑4 ready to land · r17-col ↓5 behind · +2 more` | the same |
| session | `session Opus 5.5 high · context 29% · 5h 90% left, empty ~22:32 · 7d 47% left · acct mine` | the status input, the account's limit samples |

The agents row (RC8) is one summary whatever the number of agents: running counts the quiet ones and those waiting on their
own background tasks, done is finished in the last 10 min (an interrupted, failed, refused or stopped one is finished too; see **agents** under the tick command), and only
the agents that need a look are named (quiet ones), as many as fit and then `+K more`.

The git rows (RC15, RC19) come from the board's detached refresh only (render under 50 ms). In the session's repository: its name
(bold), the current branch, what to push and to pull (yellow), conflicts (red), an operation (`rebase 3/7`, yellow), staged,
changed and new files (`changes ?` where the refresh had refs only; `changes unknown` while git has not answered for that
worktree yet, with the reason in the board file's `unknown`; never null; new files are counted only on the session's own
worktree, at most every 60 s), the stash and the last commit's age (`branches unknown`, never
`✓ clean`, while git has given no branch refs and none are cached, with the reason in `refsUnknown`); then a `lanes` row of
its other active branches (checked out in the session folder or where a live agent works, with changes, ahead of the base
with a commit in the last 24 h, or
the base while not level with its upstream), at most 4 and then `+K more`, each with `↑2` ahead, `~3` changed, its agents,
`ready to land` or `↓5 behind` (normal colour: land rebases it). Outside a repository, or with a second one, one row per used repository (at most
2, then `+K more repos`) with its lanes after ` │ `. `git     loading` before the board's first refresh,
`git     no repository used in this session yet (~ is not one)`.
The session row: model and effort, context against the auto-compact window (`context 29%`, `context ?` after /compact until the
next call, `/clear` from 150k tokens), 5 h and 7 d left (`<1% left`; from 60 % used `, resets 22:10` rounded up, weekday when not
today; with no live 5 h window this account's last sample with its age), the 5 h pace `, empty ~22:32` (yellow) when it comes
before the reset, and the account (`CLAUDE_ACCOUNT`).

When a row does not fit, its parts drop by priority, never a value cut mid-token where a whole part can go: the git row's last
commit age first, then the stash (never the branch, conflicts, an operation, to pull or behind); lanes are counted in
`+K more`; the session row's account, then 7 d, then the 5 h clock. Over the row budget the rows kept are, in order: session,
git, agents, git row 2 (git row 1 then counts what row 2 held: `3 lanes`, `+1 more repo`). On an error while drawing,
the session row and one `status line error:` line still print.

### Colour (`lib/cells.mjs`)

Colour by kind (RC14, "dont over do"): three kinds have a colour of their own and nothing else has it: branch names green
(38;5;35), durations and clocks blue (38;5;33), the session's model, effort, context and limit values grey-violet (38;5;103).
Three states are reserved and stay basic ANSI, so the terminal theme maps them: yellow needs a look (to pull, an
operation, a quiet agent, 60-80 % used, the 5 h pace), red a problem (conflicts, over 80 % used), magenta needs you (no row
uses it since the alert row went with the question popup, 2026-11-25). Labels, ages and the ` · ` between parts are dim
(SGR 2), counts and words are in the default colour, repository names bold. The 256-colour codes go out when `TERM` has `256color` or `COLORTERM` is `truecolor` or `24bit`, else the basic 16
of the same kinds. A light palette (RC20, at least 4.36:1 on white) when `CLAUDE_STATUS_THEME=light` or `COLORFGBG` ends in
`;7` or `;15`; `CLAUDE_STATUS_THEME=dark` forces the dark one. Every state also has its word (`to pull`, `conflicts`,
`quiet`), so `NO_COLOR` (any value), `TERM=dumb` or the old Windows console (no Windows Terminal, no
`TERM_PROGRAM`) prints the same words with no escape code. Names from outside are cleaned of control characters and cut at a
word or `-` with `…`, never mid-word.

## The refresh

A refresh runs one at a time (a claim in the file), at most every 5 s while an agent is live and every 60 s when idle
(the status line's `refreshInterval` is 5 s). It reads, and keeps its cursors in `~/.claude/state/board-cache/<session>.json`:

- the subagent transcripts (`<session>/subagents/agent-<id>.jsonl`; an old `subagents/workflows/` folder is not read), only their new
  bytes since the last refresh, with their `.meta.json` (type, description, worktree) (`lib/agent-transcript.mjs`, `lib/agents.mjs`);
- each agent's tokens (the last call's usage: its context so far) and the folder of the last file it read or changed, which
  places it in a worktree when its own folder is the boss's;
- the base branch (`lib/repo-stats.mjs`, every 60 s): its tip and the commits on its first-parent line since local midnight;
- git (`lib/repos.mjs`, `lib/trusted-repos.mjs`, `lib/git-state.mjs`) only in trusted repositories, worked out again on every
  refresh (never read back from the cache): the session folder's and the setup's own (the repository holding the running board
  code, from this code's real path: `~/.claude/tools` links into it). Claude Code's folder-trust record is not used: the owner runs
  with bypass permissions, so it is unreliable. Of those, up to 3 with work: the session's own and each one a registered worktree
  of which holds a folder this session used (an agent's edited files, its isolation worktree, its cwd, live or done, and the
  boss's Edit/Write folders, read from the new bytes of the main transcript), newest use first. Git runs
  only on what the trusted repository records itself, read fresh on every refresh and never from the cache: its shared git folder
  (`--git-dir=<common>` for the refs and the base-branch facts) and each worktree it records (the main checkout, and
  `<common>/worktrees/<name>` whose `gitdir` names `<path>/.git` and whose `commondir` leads back to `<common>`; a main `.git`
  holding a `commondir` file is no main checkout), as `--git-dir=<that git folder> --work-tree=<path>`, so git
  never reads a worktree's own `.git` (a rewritten or racing `.git` cannot point it elsewhere) and `--ignore-submodules=dirty` keeps
  it out of nested repositories. Paths are compared as real paths in the disk's letter case. Every call has
  `-c core.fsmonitor=false -c safe.bareRepository=explicit -c core.hooksPath=/dev/null -c log.showSignature=false` (the null
  device on Windows), `GIT_NO_LAZY_FETCH=1` (a partial clone never fetches) and `GIT_OPTIONAL_LOCKS=0`, no inherited `GIT_*`
  variable and `GIT_COMMON_DIR=<common>` (git
  would otherwise follow a git folder's `commondir` file even under `--git-dir=`), and one git budget per refresh. When git runs
  out of time (a loaded machine), a repository keeps its last good state for up to 60 s and its row says `stale`. Agents are
  matched to those worktrees by path prefix: the folders of the files they edited, newest first (Edit, Write, MultiEdit,
  NotebookEdit, counted only after the call succeeded; a Bash call's cwd says nothing of where it writes), then their isolation
  worktree (`meta.worktreePath`); the cwd only says the repository. One refresh per session
  at a time (an O_EXCL lock file from `tools/disk-free/lib/lock-file.mjs`, broken after 20 s): one `for-each-ref` with
  `%(ahead-behind:<base>)` (the branch checked out in the main checkout) every 15 s, and `--no-optional-locks status --untracked-files=no` per worktree only when its index or
  HEAD changed (15 s at most); 1.5 s timeout per call and 3 s of git per refresh (sized for a loaded machine: a call takes
  up to ~0.3 s there), past which the old values stay with their age, or `unknown` with the reason where there are none.
  Before `status`, `config --list --name-only --show-scope` looks for a filter in the repository's own config (`status` would run
  it, and no flag turns filters off): such a worktree gets refs only (`trust: refs`, no counts).

A refresh over its budget (git's 4.5 s at most plus 300 ms) keeps the old board and marks it `stale N s` (the cursors it read are kept, so the next one
reads only new bytes); the tick's refresh is the exception: it keeps what it read, so the tick never judges the agents by an old board. Journals, transcripts and meta files are Claude Code's internal formats: an unreadable part shows
nothing, never a wrong line, and never throws.

The board holds no job, step or estimate facts and no `where` tree (plan 2026-11-24).

Not yet shown: the tidy-gate verdict.

Files: `board.mjs` (the `refresh`, `show`, `tick`, `done`, `start`, `peers`, `trust`, `ladder` and `set-proof` commands), `lib/` (see `lib/README.md`).
