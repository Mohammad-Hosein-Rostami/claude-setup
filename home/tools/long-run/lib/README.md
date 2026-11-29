# long-run/lib

The modules of `long-run.mjs`, and of `../inbox-hook.mjs`, the message hook that the run's step sessions run after each tool
call (it loads only `ids.mjs` and `inbox.mjs`). The tool's own README has the commands, the job file and the state layout.

| File | What it holds |
|---|---|
| `ids.mjs` | the step id rule (`ID_PATTERN`), with no imports, so the message hook needs no zod; `job.mjs` re-exports it |
| `job.mjs` | the job file: zod schema, defaults, prompt files, `~/` folders, the frozen copy a run keeps, the reload rule |
| `run-store.mjs` | the state folder: paths, atomic JSON, the driver lock and heartbeat, folder locks, journals |
| `run-account.mjs` | the account a run spends (selected at start, recorded, reused) and its token, read in process |
| `graph.mjs` | the LangGraph: a node per step, fan / item / join per parallel group (`Send`), hold nodes (`interrupt`), rerun points |
| `driver.mjs` | the driver of one run: lock, heartbeat, keep-awake, control polling, invoke and resume, the end of a run |
| `step.mjs` | one step or item from its first start to its outcome: journal, outcome table, waits, retries, worktree claim |
| `step-start.mjs` | one `claude` start: fresh or resume, the prompt (wrapper, follow-ups, a told message), the step check, usage row |
| `claude-run.mjs` | the child process: arguments, environment, scrubbed log, graceful end, result classification, orphan end |
| `process-tree.mjs` | ending a process tree, also used by `land` and `suite`: one group signal, the end of a group (SIGTERM, SIGKILL after 3 s), a boss's descendants seen before each signal and the end of those that outlive it |
| `in-flight.mjs` | the boss's agents read from its stream, and the `RESUME-STATE` block of a resumed start |
| `worktrees.mjs` | the worktrees a step made: list, state, and the end-of-run removal of the ones with no work |
| `prune.mjs` | `prune`: removes finished runs older than a number of days |
| `limit-time.mjs` | when a usage limit resets, from the printed text or the limit samples |
| `control.mjs` | the control files (pause, stop, takeover, tell), the open-session check, the takeover lines per shell |
| `inbox.mjs` | the owner's message files, who read each one (`.to-<session>` markers), the texts a session gets, the run's `hooks.json` |
| `events.mjs` | the per-run and global event lines, rotation, `events --follow` / `--wait-next`, `driver-lost` |
| `view.mjs` | the run status word, `status` lines and `--json` (also read by `live`), `summary.md` |
| `watch.mjs` | readable log lines: `log --tail` and `watch` |
| `live.mjs` | `live`: the frame of the runs and their steps, redrawn every 2 s |
| `web-data.mjs` | `view`: the page's data, read only: each run's view, its job's routes for drawing, its last events, cleaned |
| `web-view.mjs` | `view`: the server on 127.0.0.1 (Host check, GET and HEAD only, plus POST /api/control behind the launch key, strict CSP), a step's last log lines (`/api/log`), the owner's control actions, the browser start |
| `web/` | `view`: the page (`index.html`, `view.js`, `view.css`), which polls `/api/runs` every 2 s, and `/api/log` for the step whose output panel is open |
| `notify.mjs` | desktop notes and the ntfy phone push |
| `env-ms.mjs` | timeout knobs: a wait read from a `CLAUDE_<TOOL>_<CONSTANT>` variable (1 ms to 2^31-1 ms), else its default |
| `awake.mjs` | keep the machine from idle sleep while a driver lives |
| `os-schedule.mjs` | launchd agents and scheduled tasks: autostart after login, timed starts |
| `cli-common.mjs` | what the commands share: error kinds (one per exit code), opening a run, folder claims, starting the driver |
| `cli-run.mjs` | `check`, `start`, `resume`, `rerun` |
| `cli-control.mjs` | `pause`, `stop`, `takeover`, `tell`, `answer`, `approve`, `ask`; a group id in `pause`, `stop` and `tell` means its unfinished items |
