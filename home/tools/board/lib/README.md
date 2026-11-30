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
  (each with its piece's declared files), and for each remembered job its queue, features, proofs and whether it is done
  (done waits for every proof's result and each layer-1 spot check; it forgets a job only on `--forget-plan`).
- `tick-lanes.mjs`: the lane side of those facts: the pool's folders with their locks, each lane's commits and files against
  the base, the declared files of its piece, the board agent on a branch and the live tess agents.
- `tick-lines.mjs`: the tick's plain lines from those facts (the base line has no tess part), ending with the `next:` header and
  its `do` lines; it passes the `agents` line only the main agents
  (`lex`, `lex-brainstorm`, `dev`, `tess` and `max` that the main session started).
- `tick-pace.mjs`: the `agents` line (the agents it is given that run, by type, with names and ages) and each job's `job` line
  (pieces landed, in lanes and waiting, features checked, and the pace measured from the job's lands in the land ledger).
- `tick-do.mjs`: the steps to run next, in order (land, resume, release, proof, spot, start dev, test branches, sync, report), each with
  the exact command. The `report` step of a job whose pieces have all landed carries the command that
  forgets the job; the proof step starts a proof run's tess (and, in the tess slots left, a re-grade run's: its `start tess re-grade on <piece>` line)
  and the spot step starts a feature's review tess for a picked spot
  check (no other step starts a feature's).
- `tick-sync.mjs`: the tick's sync `do` steps and the `sync` status line.
- `tick-proofs.mjs`: the proof side of the tick's facts: reads the trust log (it never fails the tick), each landed piece's
  newest proof record and fix, its fix round, its ladder run and layer, whether the run moved up after a fail, and whether a proof still holds its
  job. Each fact of a layer-1 run also carries its spot check state (`spotState` of ladder-spot.mjs), and a pass or vacuous
  result at layer 1 holds its job while the spot is undrawn or pending. It makes each fix's id (`fixIdOf`: at most 64 characters, a long root cut with 6 hex of its sha-256) and counts a fail as
  fixed when its fix piece is in the job's plan. Given the land ledger, it also finds the lands of the piece's ready-linked test
  branches after the piece's land (`tests`) and the commit a proof runs at (`runAt`: the last of those lands, else the piece's
  own). It reads the `regrade` and `regrade-start` events (`regrade`, `regradeStartAt`) and decides whether a re-grade is due
  (`regradeDue`); a due or running re-grade, or a failed one with no fix, holds the job open.
- `sync-record.mjs`: the sync record `scripts/sync-machines.mjs` writes after each run and the tick reads, sync's repo-path
  check and its run lock.
- `tick-tests.mjs`: the `test/*` branches not landed on main (the `tests not landed` line), with their commits, folder and plan
  piece.
- `tick-features.mjs`: the plan's side of the tick: waiting pieces, each feature's lands, and which features tess has checked (a
  mark whose sha holds every land, with tess's `done` verdict `ok` on it). It prints no line.
- `tick-queue.mjs`: which waiting pieces of every job can start now and what holds each other one back (after, waits, clash,
  overlaps; startable pieces never share a file), the overlaps among lanes and pieces, the strays, and the `queue` line.
- `tick-jobs.mjs`: the plans the repository's ticks remember (added by `--plan`, removed only by `--forget-plan`; one writer at
  a time, by a lock file), the ledger lands that belong to a plan (after its base), and the branches two plans both name.
- `tick-plan.mjs`: reads and checks a plan's pieces.json.
- `tick-marks.mjs`: reads and writes the job's tess marks, kept per repository (one writer at a time, by a lock file).
- `peers.mjs`: the `peers` command: the short read-only status of main, the lanes, the newest lands, the open proofs and what
  touches a piece's files. It writes nothing. Its `filesOfLand` is also read by `ladder-facts.mjs`.
- `peers-proofs.mjs`: the open-proof counts of `peers` (pending, running, stale, failed); a running re-grade counts as running.
- `trust-log.mjs`: the per-repository trust log, one JSON line per event: `fix` (from `start --fix`), `proof` (from
  `done --proof`), `proof-start` (from `start --proof`), `regrade-start` (from `start --proof --regrade`), `regrade` (from `done --proof --regrade`), `job` (from `tick --forget-plan`), `review` (from `trust --review`),
  `layer` (from `ladder`), `ladder-open` (from `ladder --reopen`), `spot` (from `ladder --spot`), `spot-rate` (from
  `ladder --spot-rate`), `spot-found` (from `done --verdict must-fix`) and `tests` (from `done --tests` and `done --tess --tests`). Append only, no lock; a read skips and counts the lines it cannot parse.
  `testLinks` gives the newest test link per piece or feature and branch.
  `currentLayer` gives a run's layer from its `layer` events, and `runOf` the run a fix piece belongs to. `PROOF_STALE_MS` is the
  20 minutes after which a `proof-start` with no verdict reads as dead (the tick, `peers` and `start --proof` share it).
  `withGrades`/`gradeOf` give each proof event the grade it counts for (`old`, `weak` once a wrong build was missed).
- `trust-view.mjs`: the `trust` command: the per-job trust lines, the trust bar and the review-due line; also the `job` event.
- `trust-review.mjs`: the evidence review `board trust --review` prints, and its `review` event.
- `trust-counts.mjs`: the per-job counts that the tick's report line and the `trust` command share; a first pass counts as
  `strong`, `weak`, `old` or ungraded.
- `start.mjs`: the `start` command: from the tick's facts (`tick --json`), claims the lane of a startable piece, or a snapshot
  and then the tess mark (`--tess`) or the `proof-start` record (`--proof`; `regrade-start` with `--regrade`), and prints dev's or
  tess's brief. A proof claims its snapshot at the land of the piece's linked tests when one landed after it, and lists the test
  files those lands changed.
- `start-dev.mjs`: dev's brief for `start --piece` and `--fix`, with its `layer:` line when the trust log has a record and, for a fix piece with no
  proof, its `proof: none yet` line.
- `start-tess.mjs`: the tess side of `start --tess`: whether a feature can get tess now (it has a land and no tess is on it),
  whether this is the first `full` tess at the base's tip, and tess's brief.
- `start-proof.mjs`: the proof side of `start --proof`: whether a proof is still running (a `proof-start` under 20 minutes old
  at that sha, from the trust log), the path of the detail file (it makes the `proofs` folder), and tess's proof brief, with the
  feature's `spec:`, the piece's `acceptance:` and its `second grader:` line. With a run-at commit it adds `run at:` and the
  `tests:` lines; for `--regrade` it also adds `previous:` and the re-grade's own detail file.
- `done-proof.mjs`: `board done --proof`: tess's proof verdict and grade, taken only for a proof run the board started at a
  landed sha; a strong grade only with its wrong-build counts. With `--regrade <sha>` it records a re-grade run (pass or fail),
  taken only for a re-grade the board started at that sha.
- `done-tests.mjs`: `board done --tests`, tess's tests-first links: a piece's `ready` test branch or `none` with why, only for a piece of a remembered plan; also the `--tess --tests` links and the test-branch name check (`test/<topic>`, then git's).
- `start-fix.mjs`: the plan side of `start --fix`: adds an off-plan fix as a piece, to the repository's rolling `fixes` plan,
  or for a lex job into the board's own added file (one writer at a time, by a lock file; checked by the plan reader before it
  replaces the file). With `--proof-of` the new piece gets no `proof`: its `guard` is the proof and guard commands of the piece it
  names (at most 8), and the `fix` record names that piece and its landed sha.
- `added-pieces.mjs`: the board's own `added-<job>.pieces.json` of `start --fix --job`, merged into the job's plan on every read
  (`readJobPlan`); lex's piece of the same id wins.
- `set-proof.mjs`: the `set-proof` command: records any fix piece's own proof (and guard commands) once before the build, or replaces the proof
  with `--replace`, in the file that holds the piece (lex's plan or the fixes plan, else the job's added file), through
  start-fix.mjs's lock and checked rename; refuses a planned or landed piece and an unreadable list of remembered plans.
- `ladder.mjs`: the `ladder` command: records a run's layer in the trust log (`--start`, `--move`), shows the view (`--files`,
  `--run`), ends a pause (`--reopen`), draws a layer-1 run's spot check
  (`--spot`), sets the rate of the draw (`--spot-rate`), and makes the `layer:` line of dev's brief.
- `ladder-facts.mjs`: the facts of the view: each run's attempts and their verdicts (a `pass` needs a first proof whose grade
  counts `strong`), from the trust log, the land ledger, the remembered plans and git. It asks `ladder-cause.mjs` which attempts wrote the
  lines of each landed fix before it counts fixes. It writes nothing.
- `ladder-fixes.mjs`: the fixes counted against those attempts (an owner- or spot-found one marks the attempt owner-found; a fix
  older than the trust log's first `layer` event never counts; a fix with `causes`, from `ladder-cause.mjs`, counts against those
  attempts only, and one without (git failed) falls back to the 72-hour file rule; a pending fix, not under a run and its piece
  not landed yet (marked by `ladder-cause.mjs`), counts against no one and is counted: `attributeFixes` returns
  `{ unattributed, pending }`), and the 72-hour window and keys that `ladder-facts.mjs` shares.
- `ladder-cause.mjs`: which attempts wrote the lines a landed fix changed: `git blame` at the fix land's base of each line its diff
  changed (an insertion: the line before it; test files only when the fix changed nothing else), each commit mapped to the land
  that holds it on main's first-parent line; the newest 20 landed fixes only (`MAX_BLAME_FIXES`). Any git failure leaves the fix to
  the file rule. `isPendingFix` tells a counted fix not under a run whose piece has not landed; `blameFixes` returns it as a copy
  with `pending: true`. Reads git only; writes nothing.
- `ladder-spot.mjs`: the spot check of a layer-1 run: the rate in force (1 in 3 until a `spot-rate` event), the draw (a run
  whose first proof was weak, old, vacuous or ungraded is always picked while the rate is above 0; a run's first `spot` event
  stands, a second call prints it and never draws again), and a run's spot state: not drawn, not picked,
  pending (picked, no tess verdict at or after the draw) or clean or found (tess's `ok` or `must-fix`). Not drawn and pending make
  a layer-1 attempt `open`, found makes it `fail`, clean marks it checked. `recordSpotFound` writes the `spot-found` line that `board done --verdict must-fix` needs; found is permanent, so a later `ok` never clears it. Of the board's modules it imports only `trust-log.mjs` and
  `tick-marks.mjs`, never `ladder.mjs`, so there is no import cycle.
- `ladder-lines.mjs`: the text of the view from those facts (the pause, layer, area, detection and spot lines, and the `--files` and
  `--run` lines), and the pause check that `--reopen` uses.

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
