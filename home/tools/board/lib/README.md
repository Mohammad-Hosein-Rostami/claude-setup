# home/tools/board/lib

The parts of the `board` tool, the engine behind the status line. `../board.mjs` is the command and `../README.md` has the rows
and rules. A detached refresh (`refresh.mjs`) collects the facts and writes the board file; the status line only reads it, so a
slow git or transcript scan never delays a render. Plain Node, no dependencies; input and the clock are passed in.

Collecting (run only by the detached refresh):
- `refresh.mjs`: writes the board file of a session, one refresh at a time, at most every live or idle interval.
- `agents.mjs`: lists the subagents of a session, each with its type, task, folder and what it does now.
- `agent-transcript.mjs`: reads one subagent transcript incrementally from a stored byte offset (calls, last call, ended or not).
- `agent-tasks.mjs`: the open background tasks and confirmed stops of a transcript cursor (agent-transcript.mjs).
- `repos.mjs`: finds the repositories the session's work is in, for the git rows: the session folder's, then those of the folders
  the session used (edits, launch worktrees, cwds), newest use first.
- `trusted-repos.mjs`: places a folder in its repository by the file system alone and lists the worktrees the repository records.
- `git-state.mjs`: per worktree branch, ahead/behind the base, staged, changed, new and conflicted files, an operation in progress,
  last commit age; the stash count; and the active branches (at most 4 per repository).
- `git-call.mjs`: one git call with the board's fixed flags, clean environment, time limit and per-refresh budget; a failed call
  says why (timed out, exit code), so its facts show `unknown`.
- `repo-stats.mjs`: the base branch's tip commit and the commits landed on it today.
- `read-part.mjs`: a bounded read of a plain file (never a link, a folder or a FIFO, never more than a set number of bytes), also for a repository's own files.
- `cache-file.mjs`: the refresher's own cache files per session (transcript cursors, git cache).

The boss's sync (`tick`, run by hand after every agent report and every land):
- `tick.mjs`: the `tick` command's facts: main's state and the side findings to tidy, the pool's folders, the lanes in flight
  (each with its piece's declared files), and for each remembered job its queue, features and whether it is done (every piece
  landed and no feature has an open tess mark, with or without a tess running; it forgets a job only on `--forget-plan`).
- `tick-lanes.mjs`: the lane side of those facts: the pool's folders with their locks, each lane's commits and files against
  the base, the declared files of its piece, the board agent on a branch and the live tess agents.
- `tick-lines.mjs`: the tick's plain lines from those facts (the base line has no tess part), ending with the `steps:` header and
  its `step:` lines; it passes the `agents` line only the main agents
  (`lex`, `lex-brainstorm`, `dev`, `tess` and `max` that the main session started).
- `tick-pace.mjs`: the `agents` line (the agents it is given that run, by type, with names and ages) and each job's `job` line
  (pieces landed, in lanes and waiting, features checked, and the pace measured from the job's lands in the land ledger).
- `tick-do.mjs`: every step that could run now, in no order (land, check, hold, resume, release, tess, start dev, sync, report),
  each with the exact command and its facts; the boss picks which run. Exports `tickSteps(tick)`, `isSnapshot(slot)`,
  `agentText(agent)`, `devLanes(tick)`, `MAX_DEV` and `MAX_TESS`. A lane started at layer 1 lands only on lex's `land` verdict
  for its tip: until then it gets a check step, and a `layer2` verdict a hold step. The `report` step of a job whose pieces
  have all landed carries the command that forgets the job; a job at layer 2 whose pieces have all landed gets lex's first
  check step instead, until lex answers.
- `tick-sync.mjs`: the tick's sync steps and the `sync` status line.
- `sync-record.mjs`: the sync record `scripts/sync-machines.mjs` writes after each run and the tick reads, sync's repo-path
  check and its run lock.
- `tick-features.mjs`: the plan's side of the tick: waiting pieces, each feature's lands, and which features tess has checked (a
  mark whose sha holds every land, with tess's `done` verdict `ok` on it). It prints no line.
- `tick-queue.mjs`: which waiting pieces of every job can start now and what holds each other one back (after, waits, clash,
  overlaps), the overlaps among lanes and pieces, the strays, and the `queue` line. `markShared` gives each startable piece the
  ids of the other startable pieces it shares a file with (`shares`); none is demoted.
- `tick-jobs.mjs`: the plans the repository's ticks remember (added by `--plan`, removed only by `--forget-plan`; one writer at
  a time, by a lock file), the ledger lands that belong to a plan (after its base), and the branches two plans both name.
- `tick-plan.mjs`: reads and checks a plan's pieces.json.
- `tick-marks.mjs`: reads and writes the job's tess marks, kept per repository (one writer at a time, by a lock file).
- `peers.mjs`: the `peers` command: the short read-only status of main, the lanes, the newest lands and what touches a piece's
  files. It writes nothing.
- `start.mjs`: the `start` command: from the tick's facts (`tick --json`), claims the lane of a startable piece, or a snapshot
  and then the tess mark (`--tess`), and prints dev's or tess's brief; `--check` claims nothing and prints lex's check brief.
- `start-dev.mjs`: dev's brief for `start --piece` and `--fix`, with its `layer:` line (the job's layer, 1 when the layer record
  has none).
- `start-tess.mjs`: the tess side of `start --tess`: whether a feature can get tess now (it has a land and no tess is on it),
  whether this is the first `full` tess at the base's tip, and tess's brief.
- `start-check.mjs`: lex's check of the ladder: `start --check` prints the brief for a layer-1 lane or a layer-2 job whose pieces
  have all landed, `done --check` records lex's verdict (`land` or `layer2`; `go` or `stop` for the first check) in the layer
  record, and the tick reads it back as its `checks` fact.
- `start-fix.mjs`: the plan side of `start --fix`: adds an off-plan fix as a piece, to the repository's rolling `fixes` plan,
  or for a lex job into the board's own added file (one writer at a time, by a lock file; checked by the plan reader before it
  replaces the file).
- `added-pieces.mjs`: the board's own `added-<job>.pieces.json` of `start --fix --job`, merged into the job's plan on every read
  (`readJobPlan`); lex's piece of the same id wins.
- `ladder.mjs`: the `ladder` command: records the layer the boss picked for a job (`--start`), moves it up one way (`--move`),
  and with neither shows one line per open job with its layer.
- `layers.mjs`: the per-repository layer record, `layers.jsonl`, one JSON line per event: `start` (from `ladder --start` and each
  new claim by `start --piece` or `--fix`), `move` (from `ladder --move` and a `layer2` or `go` check) and `check` (from
  `done --check`). Append only, no lock; a read skips and counts the lines it cannot parse. `currentLayer` gives a job's layer.

Drawing: the status line is 2 rows when calm and at most 4 when busy (agents summary, git, lanes and session). Colour
marks a state only, never an agent or a branch.
- `cells.mjs`: the cells every row is drawn with: glyphs, state colours, durations, clocks, row labels, fitting parts to a width.
- `clean-text.mjs`: text from outside made safe to print: controls removed, ASCII stand-ins, a cut at a word, escaped JSON.
- `local-clock.mjs`: the local wall clock of an instant (the reset clocks on the session row).
- `render.mjs`: the status line rows, in order: agents summary, git, lanes and session.
- `layout.mjs`: the row budget and the status line's one agents summary row.
- `git-rows.mjs`: the status line's git rows (the session's repository and its lanes, else one row per used repository).
- `show.mjs`: the `show` command's lines, outside the status line: the board of a session as plain lines, for a person or a script
  reading it, a head line with the board's write time and whether its last refresh kept old data, then one line per agent in the
  board's order.
