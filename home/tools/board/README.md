# board

The status line's engine: a detached refresh writes each session's board file, `show` prints it as plain lines, `tick` is
the boss's sync of the base (the branch checked out in the main checkout), its lanes and the plan, `done` is tess's record
that it returned or lex's verdict of a check (`done --check`), `peers` is a short read-only status of the other lanes and
lands, and `start` claims a piece's lane or a tess snapshot (for a feature's check; or first adds an off-plan fix as a
piece) and prints the brief to send, or with `--check` prints lex's check brief for a layer-1 part or a layer-2 job's first
check. `ladder` records and shows each job's layer (`layers.jsonl`).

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
agent <id> <type> <running|running, silent N min|done> branch <branch|-> folder <worktree|-> <doing|->
```

One `agent` line per agent, in the board's order; with no agents only the `board` line prints. `stale N s` is the board's own
mark: its last refresh went over its budget and kept data N seconds old (see [The refresh](#the-refresh)); anything else is
`fresh`, so read the time for the age. An agent shows as `running` until its run ends, with `, silent N min` once its transcript
has been silent a minute or more: the board only shows the silence, and the main session judges whether a silent agent is gone.
The lanes are `tick`'s (below).
Exit 0 shown, 1 no board file for the session (it prints the `refresh --force` command that writes one), 2 usage (a missing or
malformed session id, an unknown command).

## The tick command

The boss runs `tick` after every agent report and after every land; nothing runs it by itself. It reads only, apart from one
forced refresh of the session's board (for the agents: it reads every agent transcript to its end), the list of remembered plans and `--mark-tess`:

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
<path>`, or `<path> was not remembered`; it goes with `--repo` alone). When every piece of a
job has landed, the tick prints a `report` step with that command.

**A job's plan** (`lib/added-pieces.mjs`): every board command (`tick`, `start`, `done`, `peers`, `ladder`)
reads a job's plan as lex's pieces plus the added pieces of `~/.claude/state/board/repos/<repo-key>/added-<job>.pieces.json`,
the file `start --fix --job` writes. An added piece counts when lex's plan has no piece of its id (a piece id lex's plan has is
lex's, and the added one is ignored); a feature lex lacks is added by its id. A lex re-plan keeps the added pieces. The file
counts only while its `base` is the `base` of lex's plan, which a re-plan keeps: a file of an earlier plan is ignored, and the
next fix replaces it. A torn or hand-edited file is refused as `added pieces <path>: <problem>`, and so is a merged plan that
breaks a plan rule (two pieces on one branch, a cycle, an id twice). The tick then shows the job's plan as unreadable (exit 1;
with `--plan`, exit 2), never as empty. The file of a forgotten job stays, unused.

The lines (`lib/tick.mjs`), every branch name, path and agent name cleaned of control characters; `queue` prints
for each job the tick reads (none before the first `--plan`), `ledger` only
when the land ledger has lines it cannot parse or cannot be read at all, `sync` only in the
setup's own repository, `tree` only when the last agent-tree sync failed or its record cannot be read; `agents` always, and
one `job` line per job (`lib/tick-pace.mjs`). With two or more jobs, each job's `queue` line starts with `<job>: ` (a `job`
line names its job itself). The tick ends with the `steps:` header and its `step:` lines (`lib/tick-do.mjs`): each step that could run now, with its
command and the facts behind it, in no order. The boss picks which run and when (ADR 0056, `docs/adr/0056-board-prints-facts.md`):

```text
base <name> <sha> <clean|dirty>, <one line|not one line> (git-tidy check 0|1: <count> <kind>, ...)
tidy <n> <kind> (<subject>[, +<n> more]), ... -> node ~/.claude/tools/git-tidy/git-tidy.mjs prune <repo>
folders <n> <state>, ...[ (oldest <n> h)]
lane <branch> <type> <agent id> <running[, waiting on <n> background task(s)][, silent N min]|done|stopped (<how>)>|no agent +<n> commits <clean|~<n> changed|changes ?> [claimed on <base>: lands only there|behind <name> (land rebases it)] [folder <state>]
overlap <lane or piece> x <lane or piece>: <file>, <file>, <file>, +<n> more
stray <lane>: <files> (not in its files)
clash <branch>: piece <a> of <job1>, piece <b> of <job2>
plan <path>: <problem> (forget it: node ~/.claude/tools/board/board.mjs tick --repo <repo> --forget-plan <path>)
plans list: <file> <problem>; delete it to start the list again
[<job>: ]queue <piece> startable | <piece> startable, shares files with <piece>, ... | <piece> clash; after <piece>, ...; waits <branch>, ...; overlaps <lane or piece>, ... | ...
ledger <n> bad lines skipped
ledger unreadable (<why>): no piece counts as landed
agents <n> running: <type> <n> (<name>[ <n> min]|<name> silent N min, ...), ...[; +<n> more]|agents none running|agents unknown (<why>)
job <slug> (<abs pieces.json>): <n>/<n> landed, <n> in lanes, <n> waiting; <n>/<n> features checked; about <n> min per land (last <n>) -> about <n> h for <n> left|pace unknown (fewer than 2 lands)
sync running|never|ok at <sha>|failed[ at <sha>]: <first problem> (<n> times since <HH:MM>)|incomplete at <sha>: <machine> behind, ...|incomplete at <sha>: <machine> unreachable, ... (wake it and turn on Remote Login, then sync)|record unreadable (<why>)|state unknown (<why>)
tree: last sync failed at <HH:MM> (<problem>)|sync record unreadable
steps: <n> steps in no order, the boss picks which run and when (dev <n>/3, tess <n>/3; these replace every earlier step)
steps: none now; <n> agents running (dev <n>/3, tess <n>/3)
steps: blocked: fix <name> first (node ~/.claude/tools/git-tidy/git-tidy.mjs check <repo>), start no new piece; dev <n>/3, tess <n>/3[; <n> steps, these replace every earlier step]
steps: blocked: the land ledger cannot be read, so every land is hidden: land nothing and start no new piece until it reads; dev <n>/3, tess <n>/3[; <n> steps, these replace every earlier step]
steps: <any variant above>; agents unknown: land nothing until a tick reads them
step: land <lane> (<facts>) if its report says done, or partial with safe to land: yes (re-queue its open lines as a piece); a partial with safe to land: no, or a blocked one once answered, goes back to it (SendMessage: its open lines as its whole remaining task): node ~/.claude/tools/land/land.mjs <lane> --repo <repo>
step: start lex check on <lane> (<facts>): send lex the printed brief: node ~/.claude/tools/board/board.mjs start --repo <repo> --check <lane>
step: hold <lane> (<facts>): lex's check said layer 2 for job <job>: <lex's why>
step: resume <type> <id> (done; <lane> ~<n> changed|+0 commits): SendMessage it to finish and report
step: resume <type> <id> (stopped: <how>; <lane>): SendMessage it to finish and report
step: release lane-<n> (snapshot <sha>, <n> h, no tess on it): node ~/.claude/tools/git-tidy/git-tidy.mjs lane release --repo <repo> --folder <folder> --expect <lock reason>
step: start tess on <feature> (skip if the owner said tess is not needed): node ~/.claude/tools/board/board.mjs start --repo <repo> --tess <feature> --job <slug>
step: start dev on <piece> (job <slug>[, branch <branch>][, shares files with <piece>[, <piece>]]): node ~/.claude/tools/board/board.mjs start --repo <repo> --piece <piece>[ --job <slug>]
step: sync in the background (base <sha>, synced <sha>|never|unknown[; <machine> behind, ...]): node <repo>/scripts/sync-machines.mjs --repo <repo>
step: sync failed <n> times since <HH:MM> (<first problem>): tell the owner once, then lex-brainstorm's rounds and a Fix piece; retry: node <repo>/scripts/sync-machines.mjs --repo <repo>
step: start lex layer-3 first check on <job>: node ~/.claude/tools/board/board.mjs start --repo <repo> --check <job>
step: report job <slug> to the owner: <n>/<n> pieces landed, <n>/<n> features checked by tess, base <name> with no finding[, <sync line>]; add from the reports the open questions, follow-ups and what was not run; then forget it: node ~/.claude/tools/board/board.mjs tick --repo <repo> --forget-plan <path>
```

- **base**: the branch checked out in the main checkout of `--repo`, by its own name (`git-tidy`'s base, never assumed to be
  `main`), with `git-tidy check`'s findings about it by kind: `dirty-base`, `merge-commit`, `stale-checkout`, and any kind not
  on the `tidy` line. `dirty` is a `dirty-base` finding, `not one line` a merge commit. Any finding is exit 1.
- **tidy**: only when `git-tidy check` finds leftovers beside the base: `tangled-ref`, `merged-branch`, `merged-tag`,
  `merged-worktree`, `stale-worktree`, `superseded-copy`, `agent-leftover`, each kind with its count and first subject. The
  command prints what `prune` would remove and changes nothing (`--apply` removes); it takes the same base as the tick. These
  findings are exit 1 but never hold a step back.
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
  that ended mid-call (`run-ended`), with no report. `behind <name> (land rebases it)`: the base moved since the lane started;
  a lane on the base's tip prints nothing there. The lane line judges nothing: it does not say whether the agent has finished.
  `claimed on <base>: lands only there`: `lane claim` recorded another base for it (`branch.<lane>.cs-lane-base`) than the one
  checked out now; land refuses it here, so the tick prints no land step for it. A lane with no record counts as on the base. A
  lane outside the pool is not shown.
- **overlap**: two lanes share a file, a piece whose `after` pieces and `waits` branches have all landed declares a file of a
  lane (that piece is not startable), or two pieces that could both start now share a file (across every job, in plan order,
  then piece order: both stay `startable`, each with `shares files with <piece>`; once the boss starts one, `board start` refuses the other, as a piece that overlaps a lane). **stray**: a lane on a piece's branch changed a file its piece does not declare. Either is exit 1; the lane's land step names the overlap and the stray files in its facts.
- **clash**: two plans name one branch (two jobs reuse a piece id, or give the same `branch`): neither piece is startable
  (`clash` in its queue) until one plan changes. Exit 1.
- **plan**, **plans list**: a remembered plan that cannot be read (gone, not JSON, not the format, torn added pieces) is skipped, with the command
  that forgets it; a list file that cannot be read (torn, a link, too big) is never overwritten: delete it. Either is exit 1,
  and the rest of the tick still prints.
- **queue**: the job's pieces not landed and not in a lane. A piece is landed when the land ledger
  (`~/.claude/tools/land/ledger.mjs`) holds a land of its branch (its `branch`, else `lane/<piece id>`) made after the plan's
  `base`: a land whose commit the base already holds belongs to an older job that used the same branch name. A piece is
  `startable` when `board start` accepts it now (nothing holds it back); else it shows each thing that does, joined by `; `:
  `clash`, `after <piece>` (not landed yet), `waits <branch>` (no land of that branch in the ledger yet), `overlaps <lane or
  piece>`. A startable piece that shares a file with another startable one shows `startable, shares files with <piece>, ...`.
- **agents**: the main agents that run
  (types `lex`, `lex-brainstorm`, `dev`, `tess` and `max` that the main session started, meta `spawnDepth` 1;
  helpers and Codex agents never count; silent ones included, done ones are not counted), by type in the board's order,
  each type with its count and its agents' names (the description they were started with), each with the minutes since it
  started (left out when the board does not know its start), or `silent N min` once its transcript has been silent a minute or more; at most 6 names in all, then
  `; +<n> more`. An agent is done once its turn ended with no call or task notice after it (a notice wakes it): by its last
  answer, an API error, a refusal or an interrupt, so a failed agent does not read running. It is done too
  (`task-stop`) once the main session or another agent stopped it with TaskStop at or after its last line (a line after the
  stop, a revival, undoes it), and (`run-ended`) when Claude Code marked its run finished (its meta's `finished`) while a call
  was still open. One that ended its turn while a background task it started still runs (a keep-alive, a helper) counts as
  running, never done, and its `lane` text is `running, waiting on <n> background task(s)`,
  until each task's notice says it completed, failed or was killed (an interim "waiting on its own background work" notice is
  not an end), a stop of it succeeds or answers that the task is gone, a helper it waits on is stopped or has been done and
  silent for 2 min. A main agent whose last answer holds a finished report (a line
  starting `verdict: done|partial|blocked`, `main: ok|must-fix`, `done <feature> at <sha>:` or `done failed:`) is done though
  it still waits: the boss takes that report. Silence never ends an agent and never drops one from the board: it shows as `running`
  however long its transcript has been silent, with `silent N min`, and the main session judges whether it is gone. The tess count (`tess <n>/3`, the snapshot releases) takes the same agents. The tick reads the agents from one forced refresh that reads
  each transcript to its end (up to 64 MiB more per transcript than a normal refresh's 4 MiB, the whole read stopping after 10 s) and keeps what it
  read even over the status line's budget. When the status line's refresh holds the lock, the tick tries again every 200 ms for
  up to 5 s. If it still could not read them the line is `agents unknown (<why>)`, `<why>` one of `the board refresh did not run
  within 5 s`, `no board file was written`, `the agent transcripts could not be read` or `<n> transcripts not read to their end`.
  Then the tick prints only sync steps and lands nothing (`--json`: `agentsProblem` holds the why; it is null otherwise), since
  every other step depends on which agents run (below). A long transcript, or a cursor cached
  by older code (read again from byte 0 once), may make one or two ticks print `<n> transcripts not read to their end`; later
  ticks read only new bytes. With no session id the tick has no board: lanes are judged by git, `no agent`, `agents none running`.
- **job**: each job the tick reads, with its plan file: its pieces landed, in a lane and waiting (in the queue), its features
  checked by tess (a feature is checked when its tess mark's sha holds every land of its pieces and tess recorded `done` with
  verdict `ok` on that mark ([The done command](#the-done-command))), and its measured pace: the median gap between the job's consecutive lands in the land ledger (the newest 6
  gaps, `last <n>` says how many) times the pieces not landed yet (those in lanes included), in minutes, from an hour on in
  hours (`under 1 min` below a minute; `none left` once every piece landed). Under 2 lands it says
  `pace unknown (fewer than 2 lands)`; it never guesses. No finding (the exit is unchanged).
- **sync**: only in the setup's own repository (the one holding the running board code; a path lookup that fails counts as
  another repository, so the rest of the tick still prints) with `scripts/sync-machines.mjs`: the
  sync record `sync-machines.mjs` writes after each run (`lib/sync-record.mjs`), so a failed sync stays on screen. A machine is
  synced only at the base's tip by a base run, never by a `--tag` run. `incomplete` names each machine `unreachable`, with
  what to do, when every machine left behind was one ssh did not reach; else each one `behind`. No finding (the exit is
  unchanged). `land` starts the sync itself after each landing in this repository (`../land/README.md`, "The machine sync
  after a landing"), so its tick shows `sync running`; the sync step is for a sync that did not start or failed.
- **tree**: the record of the last agent-tree history sync (`<HOME>/.claude/state/agent-tree/v1/last-sync.json`, written by
  `agent-tree.mjs sync`; `../agent-tree/README.md`), read only: the tick starts no sync (the history hook does). `last sync
  failed at <HH:MM>` is the local clock time of the failed run, with its problem; `sync record unreadable` when the store or the
  file cannot be read (a link, another owner, over 4 KiB) or is not such a record, never taken as ok. No line when the record
  says ok or there is none yet. No finding (the exit is unchanged).
- **steps**: the facts and the possible steps, never a decision: the tick prints each step that could run now with its exact
  command and the facts behind it, and the boss chooses which run and in what order, keeping every judgement (ADR 0056,
  `docs/adr/0056-board-prints-facts.md`). `<n> steps` reads `1 step` for one. The steps of a new tick replace every earlier
  one (a land prints the next tick). These limits stay blocks, not choices: **dev 3/3** and **tess 3/3** (at the
  cap no `start dev`, resp. `start tess`, step prints, and the header always shows `dev <n>/3, tess <n>/3`; `board start` refuses
  the same, see [The start command](#the-start-command)); the base's own finding or an unreadable land ledger (only resume, release
  and sync steps print); unknown agents (only sync steps print); a lane **claimed on another base** (no land step); the snapshot
  release rule below; and the refusals of `land` and `board start`. A lane on a `test/*` branch is no dev lane: it is not counted
  in `dev <n>/3` and gets no land, check, hold or resume step (the boss lands it by hand with `land`, as a plain lane). **land**:
  every dev lane with at least one commit that is not claimed on another base, whatever its agent's state. `<facts>` names the
  agent and its state, so the boss judges whether the agent has finished and lands only on its report:
  `<agent>, +<n> commits, <changes>, <base fact>[, overlap with <lane>[, <lane>]][, stray: <n> files outside its piece]`. `<agent>`
  is `no agent` or `<type> <id> <state>`, the state as the lane line prints it; `<changes>` is `clean`, `~<n> changed` or `changes ?`
  (folder missing); `<base fact>` is `on <base>` or `behind <base> (land rebases it)`. Lands print in the tick's lane order.
  **check** and **hold**: a lane whose last `start` line in `layers.jsonl` says layer 1 lands
  only on lex's verdict for its tip. With no verdict yet, the step is `start lex check on <lane>`, with `board start
  --check <lane>`, which prints the brief to send lex; lex answers with `board done --check` ([The done
  command](#the-done-command)). A `land` verdict gives the land step; a `layer2` verdict gives `hold <lane> (<facts>): lex's
  check said layer 2 for job <job>: <lex's why>`, with no command: the lane does not land and the job is at layer 2. A verdict
  counts only for the tip it names, so a new commit on the lane needs a new check. A lane with no layer-1 `start` line (claimed
  before the layer record, or at layer 2 or 3) gets the land step at once. **resume**: a lane whose agent stopped, or is done
  but left changes or no commit. **release**: a
  snapshot whose lock is at least 1 h old, while every live main tess of this session names its own folder (`lane-<n>`, as
  `board start --tess` names it) and none names this one: a live tess whose name names no folder holds every release back. The
  release passes the lock reason as `--expect`, so a folder claimed again since the tick is never freed. **tess**: a step for
  each feature whose pieces have all landed and that tess has not checked, while fewer than 3 tess run:
  `start tess on <feature> (skip if the owner said tess is not needed)`, with `board start --tess <feature> --job
  <slug>` ([The start command](#the-start-command)). A checked feature gets none; a feature with a `must-fix` gets it with `must-fix on its tess mark, <n> of its lands after that mark; start once its fix has landed, skip if the owner said tess is not needed`, and the boss judges whether its fix is in. While a tess runs, a feature whose mark has no verdict yet gets none; with no tess running, the step prints again
  with `tess mark <sha8> has no done and no tess runs`, and the boss judges whether that tess is gone (skip if it still works). tess is outside the layers: a `must-fix` holds no land and no report.
  **start dev**: every
  startable piece of every job, while fewer than 3 dev lanes are in flight; `--job` when the tick reads two or more jobs. Pieces
  that share a file all print, each with `shares files with <piece>` (the `overlap` line names the files). **sync**: in the
  setup's own repository, when its path is one sync takes, no sync runs and not every machine is
  at the base's tip; `sync failed` instead while the last runs failed. No sync step while the last run was at the base's tip
  and every machine it left behind was out of ssh's reach (its problem starts with `unreachable:`): the `sync` status line
  says `unreachable` and to wake it, since a sync again would only fail on it again. While the base has a finding of its own the header says
  `blocked: fix <name> first`, and while the land ledger cannot be read (it hides every land) it says to land nothing
  and start no new piece: then only resume, release and sync steps print. While the agents are unknown (see **agents**) only the
  sync steps print, and the header ends `; agents unknown: land nothing until a tick reads them`. A `tidy` finding never holds a step back.
  **first check**: for a job at layer 2 whose pieces have all landed and that has no `go` or `stop` check yet:
  `start lex layer-3 first check on <job>`, with `board start --check <job>`; lex answers with `board done --check <job>
  --verdict go|stop`. A `go` moves the job to layer 3, a `stop` ends it at layer 2. Until lex answers, the job's report step
  does not print.
  **report**: on every tick, one for each job whose pieces have all landed (a `rolling` job too, whenever they all have),
  while no feature has a tess mark with no `done` (an open mark holds the job whether or not a tess runs) and no layer-3 first
  check waits for the job. The boss judges a silent tess: it can stop it with TaskStop (the board then shows it done) or wait for it. It names the pieces landed, the features checked by tess and the
  base, with the `sync` status line when there is one. The boss reports the job to the owner, adds the open questions,
  follow-ups and what was not run from the agents' reports, and then runs its command, which forgets the job (`--forget-plan`):
  the tick never forgets one itself. It prints for no job while the base has a finding, the land ledger cannot be read or the
  agents are unknown. A feature with a `must-fix` stays unchecked, whatever lands after its mark, until a later tess records `done` with `ok` on a new
  mark that holds every land: a landed commit never clears it (owner), and the boss judges whether the fix is in.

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
`after`, `waits`, `overlaps`, `shares` (the ids of the other startable pieces it shares a file with, `[]` for none), `isClash`, `isStartable` and `isMoved`, which is always false), `features` (each with its `id`, `landed` and `pieces` counts, `lands` (each `{ piece, from, to }`, in ledger order),
tess's `verdict` on its mark (an `ok` only on a mark holding all its lands), or null, `isChecked`, `tessOn`, the sha of that mark while tess has not
returned on it, and `landsAfterMark`, how many of its lands that mark does not hold, null with no mark) and `isDone` (the rule of the **report** line, apart from the first check); `checks`: `lanes` (each lane started at layer 1, by branch, with its `job`, its `tip`,
lex's `verdict` for that tip or null, and `why`) and `firstChecks` (the jobs that wait for a layer-3 first check); `clashes`,
`planProblems`, `listProblem` and `treeSync`: null, `{ "at", "problem" }` or `{ "unreadable": true }`); `main` is the base (`branch` its name, `sha` its tip); `main.findings` holds the base's findings only and `tidy` the
side ones, each `{ "kind", "subject" }`; `lanes[].claimedOn` is the base a lane was claimed on (null with no record).

Exit 0 shown; 1 findings (an overlap, a stray, a clash, a `git-tidy check` finding on the base or on the `tidy` line, a remembered
plan or the list that cannot be read); 2 usage: a bad flag, a `--repo` that is not a git
repository, a missing or bad `--plan` or marks file (the message names what is wrong), or a git failure.

### pieces.json

lex writes it next to the plan; the tick reads it with `--plan` and remembers it. Ids (`job`, features, pieces) are letters,
digits, `-` and `_` (at most 64, starting with a letter or digit); `base` is the full sha of the base when the plan was written (a
commit of the repository); `files` is a non-empty list of repository-relative paths; `after`, `branch` and `waits` are optional,
and so are the texts a brief takes: a feature's `spec`, `qa` and `acceptance`, a piece's `acceptance` (strings), and the plan's
`rolling` (`true` or `false`, anything else is a bad plan; false when absent). `rolling` is written only by `board start --fix`: its
pieces are added over time:

```json
{ "job": "<slug>", "repo": "<abs>", "base": "<40-hex>",
  "features": [{ "id": "login", "spec": "<plan path>#<section>", "qa": "quick look", "acceptance": "<text>" }],
  "pieces": [{ "id": "login-1", "feature": "login", "files": ["<repo-relative path>"], "after": ["<piece id>"], "branch": "<branch>",
    "waits": ["<branch of another job>"], "acceptance": "<text>" }] }
```

The tick knows these fields: `job`, `repo`, `base`, `rolling`; a feature's `id`, `qa`, `spec` and `acceptance`; a piece's `id`,
`feature`, `files`, `after`, `branch`, `waits` and `acceptance`. It ignores any other field, so a plan may carry notes for lex or
dev. An old plan's feature `risk` and piece `proof`, `guard` and `repairs` are read and ignored.

A piece's branch is its `branch`, else `lane/<piece id>`. A `branch` must be a name `lane claim --branch` takes and no base branch, and
no two pieces may share a branch: else the tick exits 2 and names the piece. It does the same for an empty `files`, an `after`
cycle of any length (`a` after `b` after `a`: neither could ever start) and a bad `waits`. A piece's `waits` lists the branches
of another job that must land before it (at most 16, each a name `lane claim --branch` takes); the piece is not startable
until each has a land in the ledger (`waits <branch>` in its queue). Two plans may reuse a piece id, but not a branch (the tick shows a `clash`). Two pieces
that can run at the same time should share no file; when they do, the tick shows both `startable, shares files with <piece>`, and
`board start` refuses the second once the first holds a lane.

## The done command

tess runs `done` when it returns, before it releases its folder, so the board knows it returned and with which verdict:

```sh
node ~/.claude/tools/board/board.mjs done --repo <abs main checkout> --job <slug> --tess <feature> --sha <40-hex> [--at <ISO>] --verdict ok|must-fix
```

It writes `done: { verdict, at }` into the job's tess mark of that feature, under the same lock as `--mark-tess`, and prints
`done <feature> at <sha8>: <verdict>`. Only the mark at that exact sha takes it: a tess started on an older mark cannot check a
feature marked again since. With `--at` (the brief's `done:` line passes the `at` of the mark `start --tess` wrote) only the mark
written then takes it: a quick tess's late verdict never closes a later mark at the same sha (a `--qa full` one, say). `ok`
checks the feature (when the mark's sha holds all its lands); `must-fix` keeps it unchecked until a later tess records `ok` on a
new mark; no land clears it. A second `done` on the same mark replaces the first. A `done` on an
existing mark needs no remembered plan (`tick --mark-tess` writes a mark without remembering its plan).

A feature with no mark in the job gets one with the verdict in one write (`by: "done"`, no `qa`), when the job is a remembered
plan, the feature is in it and the sha is on the base; it prints
`done <feature> at <sha8>: <verdict> (marked now: no tess mark was there)`. A tess the boss started without
`board start --tess` has no `done:` line: the boss runs `done` after its report, with the sha tess checked. Like any mark, it
checks the feature only when that sha holds all its lands.

Exit 0 recorded; 1 the feature's mark is not the one named, nothing written: `no tess mark for <feature> at <sha8>: its mark is at
<mark sha8>`, or `no tess mark for <feature> at <sha8>: it was marked again at <mark at> (a later tess)` when `--at` differs; 2
usage: a `--repo` that is not an absolute path or a git repository, a job or feature that is not a name, a sha that is not 40 hex
characters, an `--at` that is no time, another verdict, no mark and a job
that is no remembered plan (`job <slug> is no
remembered plan: tick once with --plan <its pieces.json>`), a feature not in it or a sha not on the base, marks that cannot be
read or written, or the lock busy.

A second form records lex's verdict of a check. It needs no remembered plan and writes no tess mark. `board start --check`
prints the brief for it ([The start command](#the-start-command)):

```sh
node ~/.claude/tools/board/board.mjs done --repo <abs main checkout> --check <branch> --sha <40-hex> --verdict land|layer2 --why '<one line>'
node ~/.claude/tools/board/board.mjs done --repo <abs main checkout> --check <job> --verdict go|stop --why '<one line>'
```

With a branch (a layer-1 part), `--sha` is the full 40-hex tip lex checked, and the verdict is `land` or `layer2`. The branch
needs a `start` line in `layers.jsonl` (`start --piece` and `start --fix` write one at a new claim; so does `ladder --start`). `done`
appends a `check` line for that line's job and piece. With `layer2` it also appends a `move` line to layer 2, unless the job is
already at layer 2 or above. It prints `check: <branch> at <sha8>: <verdict>`, and after `layer2` also `; <job> moves to
layer 2`.

With a job (the first check of a layer-2 job whose pieces have all landed), the verdict is `go` or `stop` and the job must be at
layer 2. `done` appends a `check` line, and after `go` also a `move` line to layer 3. It prints `first check: <job>: <verdict>;
moves to layer 3` after `go`, and `first check: <job>: stop; the job ends at layer 2` after `stop`.

`--why` is lex's reason, one printable line of at most 300 characters; it goes into each line written. The lines go to
`~/.claude/state/board/repos/<repo-key>/layers.jsonl`, one JSON object each, with `kind` (`check` or `move`), `job`, `piece`,
`branch`, `sha`, `layer`, `verdict`, `why` and `at`; a field the line does not give is null.

Exit 0 recorded; 1 refused (`done refused: <why>`, on stderr): `<branch> has no layer start line`, `<job> is not at layer 2`, or
`the record was not written: <path of layers.jsonl>` (when only the `move` line fails, the `check` line is already written); 2
usage, nothing written (`board done: <problem>`): a `--repo` that is not an absolute path or a git repository, a missing
`--check` target (`--check needs a branch or a job`), another verdict (`--verdict is land or layer2 for a branch, go or stop
for a job`), a `--why` that is not one printable line of at most 300 characters (`--why needs one printable line of at most 300
characters`), or `land` or `layer2` without a 40-hex `--sha` (`--sha needs the full 40-hex tip of the branch`).

## The peers command

`peers` prints a short status of the other work around you: main, the lanes in flight, the newest lands
and, for one piece, what touches its files. lex, dev and tess run it at their start; dev also at each check point and before its
review, and dev's writing helpers once before their report. It replaces a progress message to another agent.

```sh
node ~/.claude/tools/board/board.mjs peers --repo <abs main checkout> [--job <slug>] [--piece <id>] [--since <40-hex>] [--session <id>]
```

`--piece` names the piece you work on, and `--job` narrows it to one job when two remembered plans share the piece id.
`--since` sets the point the lands are counted from, with or without `--piece` (tess passes its `main:`). `--session` defaults
to `CLAUDE_CODE_SESSION_ID`; a subagent inherits the boss's, so it reads the boss's board file.

It prints at most 10 lines, in this order:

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
4. With `--piece`, at most 2 lines: 2 hits, or 1 and `touches yours: +<k> more`. A hit reads
   `touches yours: <file> <- <branch> (lane)` for a file another lane changes, or
   `touches yours: <file> <- <branch> (landed <from8>..<to8>)` for a land since the `since` point.

A list shows its first 3 items joined with `, `, then ` +<k>`. Each `+<k> more` line counts inside the cap of its block.

Each source it cannot read adds one more line, outside the 10, and the rest still prints: `plans list: unreadable`,
`plans: <n> unreadable`, `ledger: unreadable`, `ledger: <n> lines unreadable`.

Exit 0 shown; 2 usage, on stderr: a `--repo` that is missing, not an absolute path or not a git repository, a `--job` or
`--piece` that is not a name, a `--job` no remembered plan has, a `--piece` that is in no remembered plan, or in two without
`--job` (the message names the jobs), a `--since` that is not a full 40-hex sha.

It writes nothing of its own: no board refresh, no remembered plan, no ledger or mark line. The one write is the base
housekeeping in git config (`markBase`: it marks the checked-out base once and clears stale base marks of work branches)
that `openRepo` makes for `tick`, `start` and `done` too. It reads the lane pool, the land ledger, the remembered plans and the
session's board file. From a lane or a snapshot folder it sees the main checkout's records, because they
are keyed by the git common dir.

## The start command

The boss runs `start` for a piece the tick names or a feature it picks for tess, so no claim, tess mark or brief is written by hand:

```sh
node ~/.claude/tools/board/board.mjs start --repo <abs main checkout> --piece <id> [--job <slug>] [--session <id>]
node ~/.claude/tools/board/board.mjs start --repo <abs main checkout> --tess <feature> [--job <slug>] [--qa <level>] [--session <id>]
node ~/.claude/tools/board/board.mjs start --repo <abs main checkout> --check <branch|job> [--session <id>]
node ~/.claude/tools/board/board.mjs start --repo <abs main checkout> --fix <id> --files <path,...> --spec <text> [--branch <branch>] [--job <slug> --feature <feature>] [--session <id>]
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
layer: <n> (fast|planned|deep): <why>
spec: <feature spec>#<id>|none in the plan
files: <file>, <file>, ...
tests: none (owner rule): write and run no tests; where your change alters text a test pins, update only that expectation, by reading, and name it as a stale pin
report: starts with `verdict:` (dev.md, Report)
```

`spec` is the feature's `spec`, with `#<id>` added when it names no section (in a `rolling` plan it is the fix's own line). A
fix piece (one whose `acceptance` starts `Fix: `, as `--fix` writes it) gets that line first, right after the header, so dev
works in its Fix mode. It refuses (exit 1, `start refused: <why>`) a
piece that has landed, any piece while the base has a finding of its own or the land ledger cannot be read, and a piece the
queue does not call `startable`, with its queue state as the reason (`<id> after <piece>`, `overlaps
<lane>`, `clash`, `waits <branch>`), and a piece that needs a new lane while 3 dev lanes (lanes not on a `test/` branch) are
already in flight (`start refused: dev 3/3: start no new piece until a dev lane lands`). A piece whose branch a pool lane already holds gets no
second claim, so the dev cap does not apply to it: with no live agent on it it prints `already claimed in lane-<n>; brief again:` and the
brief (exit 0, `BASE:` the commit the lane's branch is on: its fork point from the base, the claim's sha until dev rebases,
never the base's tip now); a live agent is `<type> <id7> is on it (lane-<n>)`
(exit 1). While the tick prints `agents unknown (<why>)` (see "The tick command", **agents**), the brief-again case and `--tess`
are refused (exit 1, `start refused: agents unknown (<why>); run it again`), since each depends on which agents run; a start of
an unclaimed piece is unchanged.

The `layer:` line is the job's current layer and the why of the line of [the layer record](#the-layer-record) that set it (the
start, or the newest move up). A job with no record is at layer 1: `layer: 1 (fast): no layer record`. A layer record that
cannot be read stops the start before it claims a lane (exit 2, `board start: unexpected failure: <why>`).

A new claim, by `--piece` or by `--fix`, appends a `start` line to the layer record: the job, the piece, its branch, the sha
the claim is based on, and the job's layer and why. A brief again appends nothing. When the line cannot be written, stderr
says `board start: the layer record was not written: <path of layers.jsonl>` and the start goes on.

`--tess` is refused while 3 tess run (`start refused: tess 3/3: start no new tess until one returns`); else it claims a snapshot at the tick's base sha, then marks the feature for tess at that sha (the `qa` level is kept in the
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

`--check <branch|job>` claims nothing and writes nothing: it prints the brief for lex's check ([The done command](#the-done-command)
records the verdict). It reads the layer record, git and the job's remembered plan, if the tick has one. For a `<branch>`
with a `start` line in the layer record (its newest one counts) it prints the brief for a layer-1 part:

```text
check: <branch> (job <job>, piece <piece>) at <tip, 40-hex>
aligned: <the spec of the piece's feature>|none in the plan (ask the boss for the job's aligned brief)
diff: git -C <abs main checkout> diff <merge-base, 40-hex>..<tip, 40-hex>
reader: one lex-scout (model: "sonnet") reads only that diff and the aligned brief and answers good or problem: <points>
verdict: node ~/.claude/tools/board/board.mjs done --repo <abs main checkout> --check <branch> --sha <tip, 40-hex> --verdict land|layer2 --why '<one line>'
```

The `<tip>` is the branch's tip now, and the `<merge-base>` is the fork point of the branch from the base's tip. For a `<job>`
that is not such a branch and stands at layer 2 it prints the brief for the first check, when every piece has landed:

```text
first check: job <job> at layer 2, every piece landed
aligned: <the spec of the first feature of the job's plan that has one>|none in the plan (ask the boss for the job's aligned brief)
verdict: node ~/.claude/tools/board/board.mjs done --repo <abs main checkout> --check <job> --verdict go|stop --why '<one line>'
```

It does not look at whether the pieces have landed: the tick asks for the first check only then. A target that is neither is
refused (exit 1, on stderr): `start refused: <target> is no lane with a layer start line and no job at layer 2`. Exit 0
brief shown; 1 refused; 2 usage, a layer record that cannot be read, or a failed tick.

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
--repo <repo> --piece <id> --job <job> once the tick says startable`; the tick shows it in the queue meanwhile. A lex re-plan keeps a piece `--fix --job` added, as it is in the board's file and not in lex's pieces.json; before that, a re-plan
dropped it (`docs/adr/0023-off-plan-fix-start.md`).

`--found` and `--proof-of` are accepted with `--fix` and ignored (`lib/start.mjs`): a fix piece has no `proof` or `guard`, and
`start --fix` writes no record of who found the defect. With any other form they are a usage error (exit 2).

Every name and path is cleaned of control characters; the folder, repository and file paths and every word of a printed command
are shell-quoted when they hold a space or a quote. Exit 0
started, brief again or check brief shown; 1 refused, or the claim failed (`start refused: lane claim exit <n>: <line>`, the claim's exit codes,
or its `lane not ready` lines); 2 usage: a bad flag, not exactly one of `--piece`, `--tess`, `--fix` and `--check`, a `--found` or `--proof-of` that goes with no `--fix`, an unknown id, an id in two
plans with no `--job`, no remembered plan (tick once with `--plan`), or a tick that failed.

## The ladder commands

The ladder gives a job one of three layers: 1 `fast`, 2 `planned`, 3 `deep`. `ladder` records the layer the boss picked and
each move up in [the layer record](#the-layer-record), and with no flag it shows the open jobs ([the view](#the-ladder-view)).
A job is a job slug.

```sh
node ~/.claude/tools/board/board.mjs ladder --repo <abs main checkout> --start <job> --layer <1|2|3> --why <text>
node ~/.claude/tools/board/board.mjs ladder --repo <abs main checkout> --move <job> --layer <2|3> --why <text>
node ~/.claude/tools/board/board.mjs ladder --repo <abs main checkout>
```

The order of use:

- The boss runs `ladder --start` before the job's first part starts: layer 1, unless the owner names another layer.
- The boss runs `ladder --move` only when the owner names a higher layer for a running job. A move is one-way and goes to
  layer 2 or 3 only. The review's `layer2` and the first check's `go` record their own moves ([The done command](#the-done-command)).
- A job with no record is at layer 1, so a move needs no start before it.

`ladder --start` appends a `start` line to the layer record and prints `ladder: <job> starts at layer <n>`. A job that has not
moved can be started again: the newest start wins. `ladder --move` appends a `move` line and prints
`ladder: <job> moves up from layer <a> to <b>`. `--why` is one printable line of at most 300 characters.

`ladder` refuses (exit 1, `ladder refused: <why>`):

- `<job> has moved: its start is fixed`, for a `--start` after a move
- `<job> has landed: its start is fixed`, for a `--start` after a land of the job's branch (`lane/<job>`, or the piece's own
  `branch`), or of any piece of a job named `<job>`
- `the remembered plans cannot be read: <why>`, for a `--start` or the view while the list of remembered plans cannot be read: the
  land check needs it
- `layer 3 is the top: stop and ask the owner`, for a `--move` of a job at layer 3
- `<job> is at layer 1: layer 3 comes only after layer 2 was fully used; move it to layer 2 first`, for a `--move` from layer 1 to 3
- `moves are one-way: <job> is at layer <n>`, for a `--layer` that is not above the current one
- `the record was not written: <path of layers.jsonl>`

The check and the append are not one step, so two `--move` at once may both append. The reader applies one of them (the
first in the file that is above the current layer), so the layer stays right.

Exit 0 recorded or shown, 1 refused, 2 usage. A usage error is on stderr and starts `board ladder: `, then the usage text. It is
a flag that is unknown or has no value, a `--repo` that is not an absolute path, a job that is not a name, a missing `--layer`
or `--why`, a `--layer` outside the form's range (1 to 3 for `--start`, 2 or 3 for `--move`), a `--why` that is not one printable
line of 300 characters at most, both `--start` and `--move` (`ladder takes at most one of --start and --move`), and `--layer` or
`--why` given to the view. A layer record or land ledger that cannot be read gives exit 2 and
`board ladder: unexpected failure: <why>`. `ladder` writes only the layer record and the base housekeeping in git config that
`openRepo` makes.

### The ladder view

`ladder` with neither `--start` nor `--move` shows the open jobs. It reads the layer record, the land ledger and the
remembered plans, and writes nothing. It prints and exits 0:

```text
<job>: layer <n>
ladder: no open jobs
layers: <n> unreadable lines
```

One `<job>: layer <n>` line for each open job, in the order of their first line in the record, with the layer the job is at now.
A job is open when the record has a `start` or `move` line for it with a layer and the job has not landed (the same check as
`--start`'s). With no open job the view prints `ladder: no open jobs` instead. `layers: <n> unreadable lines` follows only when
the record has lines that could not be read (see [the layer record](#the-layer-record)).

## The layer record

The layer record of a repository is `~/.claude/state/board/repos/<repo-key>/layers.jsonl`, in the same folder as the tess marks
and the fixes plan (`lib/layers.mjs`). It says which layer each job stands at, and it holds no counts and no scores. It holds one
JSON line per event:

```json
{ "kind": "start|move|check", "job": "<job>", "piece": "<id>", "branch": "<branch>", "sha": "<40-hex>", "layer": 1, "verdict": "<verdict>", "why": "<text>", "at": "<ISO time>" }
```

`at` is the time of the append. A field the event does not give is `null`. Each kind has one or more writers:

| kind | written by | fields it gives |
| --- | --- | --- |
| `start` | `ladder --start` | `job`, `layer`, `why` |
| `start` | a new claim by `start --piece` or `start --fix` | `job`, `piece`, `branch`, `sha` (the claim's base), `layer` and `why` (the job's current ones) |
| `move` | `ladder --move` | `job`, `layer`, `why` |
| `move` | `done --check` with `layer2` (to layer 2, unless the job is there already) or `go` (to layer 3) | `job`, `layer`, `why` |
| `check` | `done --check` with a branch (`land`, `layer2`) | `job`, `piece`, `branch`, `sha` (the tip checked), `verdict`, `why` |
| `check` | `done --check` with a job (`go`, `stop`) | `job`, `verdict`, `why` |

A job's layer is read from its lines in file order. A `start` counts only until the job's first `move`. A `move` counts only
when its layer is above the current one. A line with a `layer` that is not 1, 2 or 3 is ignored. A job with no `start` or
`move` line is at layer 1 (`no layer record`).

The file is append only. Each event is one line, written in one append (`O_APPEND`) with no lock, so two writers never mix
their lines; a last line with no newline (a torn write) gets one before the next event. The file is opened without following
a link or waiting on a FIFO, and never through a second hard link; it never grows past 32 MiB, and a read takes the same most.
An append never throws: it says whether the line was written, and each writer tells you when it was not (`ladder` and `done`
refuse with `the record was not written: <path>`, `start` says it on stderr and goes on).

A read skips and counts every line that does not parse or lacks `kind`, `job` or `at` (or has a `kind` other than the three);
`ladder` prints the count as `layers: <n> unreadable lines`. A missing file has no events. A file that cannot be read at all (a
link, a folder, a FIFO, over 32 MiB) is an error, not an empty record: `ladder` and `start --piece` stop with it, and so does the
tick, which would otherwise land with no check.

## The status line rows

`home/statusline.mjs` prints 2 rows when idle (git and session) and at most 4 when busy (spec R18, owner decisions RC14 to RC20
of 2026-11-22); the row budget is 6 rows from 20 terminal lines, 4 on 12 to 19 lines and 2 below 12. Each row is fitted to
`COLUMNS - 5` (Claude Code cuts a row there); from 90 usable columns each row leads with an 8-character dim label. From top to
bottom, at 100 columns:

| Row | Example (100 columns) | From |
| --- | --- | --- |
| agents, only while an agent runs | `agents  5 running · 1 done · tess-review silent 6 min` | the board's agents (`lib/layout.mjs`) |
| git | `git     claude-setup  main  ↑2 to push · 1 staged · 3 changed · 1 new · stash 1` | the board's repositories (`lib/git-rows.mjs` gitLineRows) |
| git row 2: lanes or a second repository | `lanes   r18-git ↑2 ~3 dev · r18-est ↑4 · r17-col ↓5 behind · +2 more` | the same |
| session | `session Opus 5.5 high · context 29% · 5h 90% left, empty ~22:32 · 7d 47% left · acct mine` | the status input, the account's limit samples |

The agents row (RC8) is one summary whatever the number of agents: running counts every agent that has not ended (silent ones and
those waiting on their own background tasks), done is finished in the last 10 min (an interrupted, failed, refused or stopped one is finished too; see **agents** under the tick command), and the
agents silent a minute or more are named, longest silent first, plainly, as many as fit and then `+K more`.

The git rows (RC15, RC19) come from the board's detached refresh only (render under 50 ms). In the session's repository: its name
(bold), the current branch, what to push and to pull (yellow), conflicts (red), an operation (`rebase 3/7`, yellow), staged,
changed and new files (`changes ?` where the refresh had refs only; `changes unknown` while git has not answered for that
worktree yet, with the reason in the board file's `unknown`; never null; new files are counted only on the session's own
worktree, at most every 60 s), the stash and the last commit's age (`branches unknown`, never
`✓ clean`, while git has given no branch refs and none are cached, with the reason in `refsUnknown`); then a `lanes` row of
its other active branches (checked out in the session folder or where a live agent works, with changes, ahead of the base
with a commit in the last 24 h, or
the base while not level with its upstream), at most 4 and then `+K more`, each with `↑2` ahead, `~3` changed, its agents or
`↓5 behind` (normal colour: land rebases it). Outside a repository, or with a second one, one row per used repository (at most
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
operation, 60-80 % used, the 5 h pace), red a problem (conflicts, over 80 % used), magenta needs you (no row
uses it since the alert row went with the question popup, 2026-11-25). Labels, ages and the ` · ` between parts are dim
(SGR 2), counts and words are in the default colour, repository names bold. The 256-colour codes go out when `TERM` has `256color` or `COLORTERM` is `truecolor` or `24bit`, else the basic 16
of the same kinds. A light palette (RC20, at least 4.36:1 on white) when `CLAUDE_STATUS_THEME=light` or `COLORFGBG` ends in
`;7` or `;15`; `CLAUDE_STATUS_THEME=dark` forces the dark one. Every state also has its word (`to pull`,
`conflicts`), so `NO_COLOR` (any value), `TERM=dumb` or the old Windows console (no Windows Terminal, no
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

Files: `board.mjs` (the `refresh`, `show`, `tick`, `done`, `start`, `peers` and `ladder` commands), `lib/` (see `lib/README.md`).
