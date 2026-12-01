# land

Lands one lane on its base branch by rebase and fast-forward, then deletes the lane and every other branch already on the base.

Lands one lane on its base branch with one command and keeps history one straight line: it rebases the lane onto the base,
fast-forwards the base checkout to it with `git merge --ff-only` and writes one line to the land ledger (below), then clears
the lane's folder away (a pool folder from `git-tidy lane claim` stays for the next lane, any other worktree is removed) and
deletes its branch, then every other branch whose content is all on the base (one content proof, below), prints a `left:`
list of the branches still there and why, moves the repository's free old-place lane folders out of the project and removes
the free ones idle 24 hours, starts the machine sync in the background in the setup's own repository (below) and ends with
the tick of the base checkout (below). It runs no review and no test; after the land it pushes the base (see Push after the
land).
Node 22, git, no dependencies. It replaces `land-lane` (plan 2026-11-24).

```sh
node ~/.claude/tools/land/land.mjs <branch> [--repo <path>] [--no-tick] [--no-sync]
```

`--repo` is the base checkout: the folder where the base branch is checked out (default: the current folder). The base is the
branch checked out there, so `land feat/x --repo ~/code/app` lands `feat/x` on whatever `~/code/app` has checked out.
A lane is never a base: a checked-out branch that `git-tidy lane claim` recorded as a lane (`branch.<lane>.cs-lane-base`) is
refused (`land: <dir> has the lane <b> checked out (claimed on <c>), not a base: switch it back (git switch <c> there), then
land again`).

`land` always rebases and lands, also when the base and the lane changed the same files, and runs no test. `--test` and
`--test-timeout` are gone: `land <branch> --test x` is refused as an unknown option (exit 2). The boss lands a lane that overlaps another
lane's files last, with this same command.

Steps, in order; nothing changes until every check has passed:

1. Checks: the base checkout has a branch checked out, no unfinished rebase or merge, no changed or untracked file and no file
   marked assume-unchanged, or skip-worktree and on disk (git status does not show edits there; a clean sparse checkout
   passes); the branch exists and is not the base; when
   the branch has a worktree, that worktree is clean in the same way and is not the main worktree. A lane claimed on another
   base than the one checked out (its record names another branch) is refused, since landing it here could bring that base's
   commits along: `land: <lane> was claimed on <c>, but <dir> has <base> checked out; nothing changed. ... Switch back (git
   switch <c> in <dir>) and land again, or move the lane on purpose: git config branch.<lane>.cs-lane-base <base>, then land
   again`. A lane with no record (an old lane, a branch made with `git worktree add`) lands as before.
2. Rebase onto the base's sha, read once, with `--reapply-cherry-picks`: a commit is dropped only when its change is already
   on the base (git's default also drops one whose patch id pairs with a base commit while its change differs). A lane with
   no commit in common with the base is refused. It runs in the lane's worktree, or, for a branch with no worktree, in the
   base checkout (which is switched back to the base after). A rebase that stops (a conflict) is aborted, so the lane is left
   as it was: rebase it by hand (`git rebase --reapply-cherry-picks <base>`), then land again.
3. Fast-forward: `git merge --ff-only <full sha>` in the base checkout, with the sha the rebase produced. A base that moved
   since step 2 is refused. Then the base is marked as a base (`git config branch.<base>.cs-base true`), so a later sweep
   keeps it once you work on another branch; a mark that cannot be written is one `land: <base> not marked as a base: ...`
   line on stderr, and the landing goes on (exit 0). Then one line goes to the land ledger ("Land ledger" below).
4. Clean-up of the lane's folder, then its branch:
   - A pool folder (`.cs-lanes/<name>-<8 hex>/lane-<n>`, or an old-place `<main worktree>/.claude/worktrees/lane-<n>`, handed out by `git-tidy lane claim` and locked with
     `cs-lane-pool <branch>`) is not removed: git-tidy's `detachLandedSlot` (`../git-tidy/lib/lane-pool.mjs`) detaches it at
     the landed sha and unlocks it, so `git-tidy lane list` shows it `free` (`busy` while untracked files are there) and the
     next claim reuses it with its caches warm (`lane folder <path> detached at <sha> (kept for the next lane)`). An
     old-place folder prints `(free, in the old place inside the project: the lane folder step below moves it out)` instead,
     and step 6 moves it into the lane home, where the next claims hand it out. Its ignored files (`node_modules`, a local
     `.env`) stay; the next claim cleans them, and step 6 removes a free folder idle 24 hours
     (`../git-tidy/README.md`, "lane"). The detach reads the worktrees under the pool lock, so no
     claim or release can change the folder between that read and the switch. A pool folder that cannot be freed (its HEAD
     is not the landed sha, it has tracked changes, or git fails) is never removed or unlocked: it is kept, locked, the
     landing stands, and land exits 1 with
     `land: <branch> landed on <base> at <sha>; lane folder <path> not freed: <why>; deal with that, then free it with: node ~/.claude/tools/git-tidy/git-tidy.mjs lane release --repo <repo> --folder <path>`.
     Running `land <branch>` again once the cause is gone also frees it. A pool lock that stays busy for 60 s stops the
     clean-up with nothing touched, also exit 1 (`... but the clean-up stopped: <why>; deal with that, then run land <branch> again`).
   - With a bad HOME (relative or missing, so the lane home cannot be read), a `lane-<n>` worktree outside the old place that
     holds the landed branch counts as a pool folder: it is detached and kept, never removed as a worktree outside the pool,
     and the land goes on. Step 6 then prints its `clean-up was skipped` line.
   - Any other worktree that holds the branch (read under the same lock) is unlocked when locked, then removed with `git worktree remove` (ignored files in it, such as notes
     or `node_modules`, go with it). A git repository inside an ignored folder of that worktree stops the clean-up first (the
     landing stands, exit 1): its commits may be the only copy. The message names the repository; move it out of the
     worktree, then run `land <branch>` again, which finishes the clean-up.
   - Then the branch is deleted with `git branch -d`. A branch already deleted (a `lane release` ran during the land) prints
     `branch <branch> already deleted`.
5. Sweep (`sweep.mjs`): git-tidy's `prune --apply` over the whole repository, with all its safety checks
   (`../git-tidy/README.md`, "prune"), held to the one rule: only branches whose content is on the base go ("Folded
   branches" below), each with its clean worktree. Older copies and agent leftover branches whose work is on another branch,
   not on the base, are kept (`its work is in <B>, not all on <base>`); the standalone `git-tidy prune --apply` still removes
   them. A dirty, locked or recently used worktree (an assume-unchanged file, a skip-worktree file on disk or a git repository
   inside an ignored folder counts as dirty), a branch
   that moved, or any doubt keeps the branch, with the reason. The sweep compares with one base commit; a base that moves
   meanwhile stops it, and the rest is kept (`<base> moved during the clean-up ...; stopped, nothing more removed`). A git
   older than 2.40 (no `git merge-tree --stdin`) skips the sweep with one stderr line; the landing stands, exit 0. An unfinished rebase or merge in any worktree skips the sweep (`cleanup skipped: <reason>`); a later
   `land` or `git-tidy prune --apply` does it. A deletion log that is not safe to write stops the sweep before it removes
   anything: one stderr line, exit 0. Then `left:` names every branch still there: `in <B> (lands with it)` (all its commits
   are in the live branch B: a stacked lane, a folded test branch), `kept: <reason>`, `on <base> (<state>), not removed`
   (merged, but the sweep was skipped), `landed in <C> (its content was on <base> there); <base> changed its files since:
   look (git log -p <base>..<b>), then git branch -D <b>` (a fold that landed as patches, see "Folded branches"),
   `idle <h> h, ahead <n>` (no commit for 2 hours or more) or `active, ahead <n>`, then
   each stale worktree entry (`<path> (stale worktree entry): kept: <reason>`): the sweep never removes one, since its folder
   may only have moved; `git-tidy prune --apply` removes it once nothing is lost. At most 20 lines, then `+N more`.
6. Lane folders (`reclaimAfter` in `after-landing.mjs`): git-tidy's `reclaimLanes`, the code of `git-tidy lane reclaim`, over
   the whole repository with a budget of 60 s. It runs after the `left:` block and before the tick prints. A land can take up
   to about 60 s longer while old folders go; a pool lock another command holds adds its 60 s wait.
   - Moved: a free folder in the old place inside the project (`<main worktree>/.claude/worktrees/lane-<n>`), at once, with
     `git worktree move` into the lane home (`.cs-lanes/<name>-<8 hex>/lane-<n>`). The folder, its HEAD reflog and every file
     go along and nothing is deleted. Its next claim keeps no `node_modules` or `.venv`, since they may name the old path. A
     folder already at that path keeps the lane in the old place. The old-place lane this land just freed moves in the same
     land.
   - Removed: a free folder in the new place (`.cs-lanes/<name>-<8 hex>/lane-<n>`) unused for 24 hours, except the lowest free
     new-place folder of a repository used in that time (a folder in either place holds a branch, or a new-place free folder was
     used). The lane this land just freed in the new place counts as just used, so it stays. A moved folder is a new-place
     folder from then on, so this rule applies to it at later lands.
   - Never touched: a lane any session uses (locked, on a branch, or with changes). Each move or removal takes the pool lock
     on its own and reads the folder again inside it. A removal runs `git worktree remove` without `--force`, and a folder
     whose HEAD reflog holds commits found nowhere else, or that holds a git repository inside an ignored folder, is kept:
     that check applies to removals only, not to a move. An old-place folder that is not free gets a
     `kept, not moved: <state>: <why>` line at each land.
   - Order: old-place folders first, then by number. Once the 60 s are spent, no new move or removal starts. A pool lock still
     held after its 60 s wait stops the step. The folders not yet moved or removed stay for the next land.
   - Output, on stdout, one line per folder the step meant to move or remove: `lane folder <path> moved to <path> (<why>)`
     (`<why>` is `free, in the old place inside the project`) and `lane folder <path> removed (<why>)` (`idle, landed, clean`);
     `lane folder <path> not moved: <why>` or `not removed: <why>` when git refused or failed (another volume, a folder a program
     holds open on Windows, a submodule: nothing changed); `lane folder <path> kept, not moved: <why>` or `kept, not removed:
     <why>` when the folder is not free (an old-place one at each land), was used again, its reflog or a nested repository keeps
     it from removal, or a folder was already at the target (`kept, not moved: a folder is already
     at <path>`; `kept, not moved: moved already, to <path>` when another land moved it first). When any folder is left, one
     line `lane folders: <n> left for the next land (<why of the first left one>)` (`left for later: the time budget of 60 s is
     spent`, or `left for later: ` and the pool lock's message). A folder the step leaves alone prints no line.
   - A crash inside git's move can leave the folder in the lane home with its entry still naming the old place:
     `git worktree repair <lane home>/lane-<n>` reconnects it.
   - A failure of the whole step (a bad HOME, git failing) prints one line on stderr: `land: <branch> landed on <base> at
     <sha>; the lane folder clean-up was skipped: <why>`. The step never changes land's exit code.

Output on success, one line per step:

```text
landed feat/x on main at <full sha> (3 commit(s))
removed worktree /path/to/lane
deleted branch feat/x
removed worktree /path/to/test-x
deleted test/x (was <full sha>)
kept /path/to/lane-y: 2 uncommitted or untracked files
kept lane/y: checked out in /path/to/lane-y
left:
  lane/y: kept: 2 uncommitted or untracked files
  lane/s: in lane/top (lands with it)
  lane/top: active, ahead 4
lane folder /path/to/repo/.claude/worktrees/lane-2 moved to /Users/you/.cs-lanes/repo-1a2b3c4d/lane-2 (free, in the old place inside the project)
```

With no other branch the block is `left: none`. A lane in a pool folder prints
`lane folder /Users/you/.cs-lanes/app-1a2b3c4d/lane-1 detached at <full sha> (kept for the next lane)` in place of its
`removed worktree` line; an old-place lane prints `lane folder <path> detached at <full sha> (free, in the old place inside the
project: the lane folder step below moves it out)`.

## The machine sync after a landing

Once `landed ...` is printed, and only in the setup's own repository (the one holding the running board code, with
`scripts/sync-machines.mjs`), land starts `node <repo>/scripts/sync-machines.mjs --repo <base checkout>` in the background
(`sync-after.mjs`), before the tick, so the other machines follow every landing without a step by hand. It runs with no
shell, detached in its own process group, and its output goes to `~/.claude/state/sync/after-land.log`, cut to empty each
time land starts it. Land waits at most 3 s for the sync to take its run lock, so the tick that follows shows `sync running`,
and never waits for the sync to end. One line says what happened:

- `sync started in the background (pid <n>, log <path>)`.
- `sync running; one more sync queued after it (pid <n>, log <path>)`: a sync runs already (an earlier land's), and it read
  the base's tip before this land moved it. A waiter process (`sync-after.mjs --queued`) checks every second whether that sync
  still runs and then starts one more, as land does, so the newer sha reaches the machines too; its lines and that sync's are
  added to the log, after the run before them. It gives up after an hour (a hung sync; once that ended, the tick lists its
  sync step). The running sync then finds this machine (and a target that got the newer sha) past the tip it read: the sync
  record counts that as no failure (`../board/lib/sync-record.mjs`), so the tick asks no one to tell the owner.
- `sync running; one more sync is queued already (pid <n>)`: a waiter waits already (its pid is in
  `~/.claude/state/sync/after-land.queued`); the sync it starts reads the newest tip, this land's too.
- `sync not started: <why>`: the sync's run lock, the log or the queue file is a link or not a plain file, the land was on
  another branch than the main checkout's, or the sync exited at once (its log says why). The tick then lists its sync step (for
  a run lock it cannot read it shows `sync state unknown` instead).

Nothing starts and nothing prints in any other repository, or when the repository's path is one sync refuses (a space, a quote,
a Windows drive letter). `--no-sync` starts no sync. The sync never changes land's exit code. It also starts when land exits 1
after the fast-forward (a clean-up that stopped, a ledger line not written): the base has moved either way.

## The tick after a landing

Once `landed ...` is printed the base has moved, so land then prints a `tick:` line and the output of
`board tick --repo <base checkout>` with the plans the repository's ticks remember (`../board/README.md`, "tick"), run in the
same process (`tick-after.mjs`): the boss sees the next round without a second call. The tick reads the session's board after
one forced refresh (the session id is `CLAUDE_CODE_SESSION_ID`; with none, the lanes show no agents). It prints also when land
exits 1 after the fast-forward (a clean-up that stopped, a ledger line not written), and never after a refusal before it.

- `--no-tick` prints no tick.
- The tick reads the branch checked out in the main checkout as its base. A land on another base (from a linked checkout)
  prints `tick skipped: landed on <base>, the main checkout is on <branch>` instead.
- A tick that fails prints `tick failed: <first line of its error>` on stderr. The tick never changes land's exit code; a
  tick with findings (its own exit 1) prints in full.

## Land ledger

Each landing appends one JSON line, right after the fast-forward, to `~/.claude/state/land/<repo-key>.jsonl` (`~` is the
`HOME` land runs with), so a tool such as `board tick` can tell what landed without asking an agent. A base that moved
always gets its line. A base that did not move gets none when the ledger already has a line for the branch at the lane's tip
from before the run: that is a re-run of `land` after a clean-up stop, also when other lanes moved the base in between. A line
an older job wrote for the same branch name never matches, so a re-run after a ledger line that was not written is recorded. Otherwise (a
lane with no new commit) it gets a line with `"commits":0`, so a reader sees the lane as landed.

```json
{"at":"2026-11-25T10:00:00.000Z","repo":"/path/to/app","branch":"lane/x","from":"<40-hex>","to":"<40-hex>","commits":3}
```

`at` is the time of the landing, `repo` the base checkout, `from` the base's sha before the fast-forward, `to` the landed sha
(the base's new tip) and `commits` how many commits landed. `<repo-key>` is the first 16 hex of the sha256 of the real path
of the repository's git common dir (`git rev-parse --path-format=absolute --git-common-dir`), so every worktree of one
repository writes the same file, whatever link or letter case its path came through. `ledger.mjs` holds the format: land
writes with `appendLandEntry`, a reader uses `readLandEntries` (it skips and counts lines that do not parse or lack a field)
and `landLedgerPath`.

A line that cannot be written (a link, FIFO or folder at the path, a file that would pass its 32 MB cap, a disk error)
stops land after the fast-forward: the base has moved, but without the line `board tick` would show the piece as still
waiting. Land prints `land: the ledger line of <branch> was not written (<why>) ...` and `land: landed but not recorded: ...;
run land again to record it` on stderr, keeps the lane's branch and folder (no clean-up, no sweep), prints the tick and exits 1.
Running `land <branch>` again once the cause is gone lands nothing new (0 commits), writes the line and cleans up. A ledger
that cannot be checked for an earlier line prints `land: the ledger could not be checked (<why>);
...` and the line is written. `git-tidy range <to sha>` finds that landing's range again from the base's reflog. The ledger is a plain
state file: move it away or delete it to start again.

## Folded branches

Work often reaches the landed lane through another branch: a `test/<topic>` branch fast-forwarded into it, a lane continued
on a test branch, a lower lane of a stack, a cherry-pick, often rewritten on the way (fixup, autosquash, squash, rebase). Its
old branch then has commits the base never got, so no ancestry or `git cherry` test proves it is done.

One content proof decides (decision record `docs/adr/0004-land-removes-folded-branches.md`): a branch is deleted only when
its tip is an ancestor of the base, or `git merge-tree --write-tree <base> <branch>` prints exactly the base's tree, so
merging it would change nothing and all its content is already on the base (`content-equal`). Because a merge runs merge
drivers and attributes (`merge=ours`, `merge=union`) that can drop the branch's change, a blob check that merges nothing must
hold too: every path the branch changed since its merge base is the same blob on the base as on its tip. A fold that landed as it is,
in other commits (a squash, a plain cherry-pick), goes. A fold the lane changed later (the folded commit fixed up or
amended, a file removed again, a commit dropped by `rebase --onto`) stays and is named under `left:`: look at it, then
delete it by hand with `git branch -D`. Reflogs and patch ids never delete a branch on their own.

A fold that landed as patches (a cherry-pick) and whose files the base changed later stays too, since merging it would undo
or conflict with the later change. `left:` labels it `landed in <C> ...` only when git proves its whole content at one base
commit C: every commit of the branch is a non-merge whose patch id equals a base commit's, C is the newest such base commit,
and the content proof above holds with C as the base. Patch ids leave out line numbers, so the same line added at another
place pairs too; the proof at C keeps such a branch `active` or `idle`. The label only advises: nothing deletes it.

Every branch the sweep (or `git-tidy prune --apply`) deletes is first appended to `<git common dir>/cs-tidy-log.jsonl`,
`{"deleted": {"branch", "sha", "reason", "at"}}`, and printed as `deleted <b> (was <sha>)`; a branch whose record cannot be
written is kept. Restore one with `git branch <b> <sha>` within 2 weeks: git keeps unreachable commits that long by default
(`gc.pruneExpire`). The log lives inside `.git`, never in a commit, and is opened only as a regular file: a symbolic link,
a FIFO, a folder or a file that cannot be written in its place stops the sweep (stderr, exit 0; move it away). A record after
a torn last line starts a line of its own.

| Exit | Meaning |
| ---- | ------- |
| 0 | landed and cleaned up |
| 1 | refused or stopped; the `land:` line says why and what to do (a dirty checkout, an unknown branch, a lane claimed on another base, a rebase conflict, a lane, worktree or base that moved meanwhile, a ledger line not written after landing, a clean-up step that failed after landing, a pool folder kept locked) |
| 2 | usage error |

Git runs without a shell and without the variables that point it at another repository (`../git-tidy/lib/git.mjs`); the
worktree list and the clean checks are git-tidy's (`../git-tidy/lib/repo.mjs`), and so are the content proof
(`../git-tidy/lib/branches.mjs`), the deletion log (`../git-tidy/lib/deletion-log.mjs`), the `in <B>` hint
(`../git-tidy/lib/in-lane.mjs`) and the sweep (`../git-tidy/lib/prune.mjs`); a command's process tree is ended by
`process-tree.mjs`, which codex and the e2e runner use too; the pool folder detach is git-tidy's (`../git-tidy/lib/lane-pool.mjs`). Files: `land.mjs`
(the CLI and its steps up to the fast-forward), `after-landing.mjs` (the base mark, the ledger line, the lane's clean-up and step 6), `ledger.mjs` (the land ledger), `sweep.mjs` (step 5: the sweep and the `left:` block),
`run-test.mjs` (runs a test command; land no longer calls it, it stays for its kill-tree tests), `process-tree.mjs` (ends a command's process tree; `isPidAlive`), `refusal.mjs` (the refusal and the
clean check), `push.mjs` (the push after a landing and the lane push), `push-lane.mjs` (the lane push the lane-push hook starts after every Bash call), `sync-after.mjs` (the machine sync after a landing), `tick-after.mjs` (the tick after a landing), `undo.mjs` (undo the last land). Tests: `tests/land.test.mjs`, `tests/land-base.test.mjs` (the lane record and the mark), `tests/land-sweep*.test.mjs` (`land-sweep-strict` for the one rule), `tests/git-tidy-content-equal.test.mjs`, `tests/process-tree.test.mjs`.

## Push after the land

Once `landed ...` is printed, land pushes the base to its remote (`push.mjs`). It does so also when land exits 1 after the
fast-forward (a clean-up that stopped), before the machine sync and the tick, and `--no-sync` and `--no-tick` do not stop it.
The remote is `branch.<base>.remote`, else `origin` when the repository has one; with no remote (or the remote `.`) nothing
is pushed and nothing prints. The remote branch is `branch.<base>.merge` without `refs/heads/`, else the base's name. Land
pushes the landed sha, never forced, with no prompt (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`) and a 20 s limit; a
URL in git's text is shown without its secrets: the user info up to the last `@`, every query value and the fragment become
`***` (`https://host/r.git?token=SECRET` shows as `https://host/r.git?token=***`). One line says what happened:

- `pushed <base> to <remote>/<branch> at <sha7>` (`<sha7>` is the first 7 characters of the sha).
- `not pushed: <remote>/<branch> has commits <base> lacks; fetch, rebase <base> onto it (git-linear-history step 7), and the next land pushes`.
- `not pushed: no answer from <remote> within 20 s`.
- `not pushed: <git's first error line>`.

After a good base push, land also deletes the remote copy of the landed branch, only when the branch starts with `lane/`, land
deleted its local branch, and `refs/remotes/<remote>/<lane>` exists. It deletes with `--force-with-lease` at the sha that
tracking ref holds, under the lane's lock, `<git common dir>/cs-lane-push/<lane, / as %2F>.lock` (land waits up to 20 s for
it). One line says what happened:

- `removed the remote copy <remote>/<lane>`.
- `remote copy <remote>/<lane> kept: <why>`, where `<why>` is `it changed on the remote`, `another push of it is running`,
  `no answer from <remote> within 20 s` or git's first error line.
- A copy already gone prints nothing, and land removes its tracking ref. This holds too when the lease rejects the delete
  (`stale info`): land asks the remote once, and a branch that is not there is gone already. When the removal fails, the line is
  `remote copy <remote>/<lane> was gone already; its tracking ref stays: <why>`.

Land also deletes every other remote `lane/*` copy whose work is on the base, in the same step, with the same lines per copy.
Work is on the base when the copy's commit is an ancestor of the pushed base, or git-tidy's proof finds its patches or its
content there (`../git-tidy/lib/branches.mjs`). The step reads only the tracking refs this clone has (`refs/remotes/<remote>/lane/*`)
and does not fetch, so a copy this clone never saw stays until a land in a clone that knows it. It never deletes a copy that
has a local branch here, a copy with a commit that is not on the base, or a copy not under `lane/`. Each copy is deleted under
its own lane lock (a busy one is kept: `another push of it is running`), with `--force-with-lease` at the tracking ref's sha, and
all in one push, so land waits at most 20 s. A failure of the whole step prints `remote copies <remote>/lane/* kept: <why>`.

A failed push never undoes the land and never changes land's exit code. `git config cs.autoPush false` (or
`git config --global cs.autoPush false`) turns the push off and prints `not pushed: turned off (git config cs.autoPush false)`;
`false`, `no` or `off` in any case, `0` (any number equal to 0) or an empty value turn it off; any other value, or none, leaves it on.

A lane branch is also pushed while you work, not only at the land. The lane-push hook (`home/hooks/README.md`) starts
`push-lane.mjs <folder>` after every Bash call, for the call's working folder and each folder the command names with `-C` or `cd`
(at most 4; a `cd "$VAR"` word is skipped). The hook makes no guess about what the command did. `push-lane.mjs` calls
`pushLane` in `push.mjs`, which makes no network call when the lane's tip equals its remote-tracking ref (git moved that ref
at the last push). It acts only when the folder's checked-out branch starts with `lane/` and has the
`branch.<lane>.cs-lane-base` record, which a board `start`, `git-tidy lane claim` and `scripts/lane-new.sh` without a base argument write (a helper branch
and a lane-new.sh lane with an explicit base have none and are never pushed), `cs.autoPush` is not off, and there is a remote: `branch.<base>.remote` of the lane's base, else `origin` when the
repository has one; with none, or `.`, nothing is pushed. The remote copy is a backup. A lane is rebased freely, so its copy
moves with `--force-with-lease` at the sha that `git ls-remote` just showed (a copy that does not exist yet must still not
exist), never `-u` and never `--force`, with no prompt and a 20 s limit. A remote copy that is neither an ancestor of the lane's
tip nor in the lane's reflog was never this lane's, and it is never overwritten. The push takes the lane lock, the one land
takes to delete the copy. When another push of the lane holds it, this one leaves `<lock>.again` and stops, and the holder
pushes the newest tip in one more round, at most 3 rounds. It prints nothing; one line per event goes to
`<git common dir>/cs-lane-push/log`, each as `<ISO time> <line>`, a URL's secrets shown as `***` as above. At 262,144
bytes the log moves to `log.1` and a new one starts. The lines:

- `pushed <lane> to <remote> at <sha7>`.
- `lane push of <lane> failed: <why>`, where `<why>` is git's first error line or `no answer from <remote> within 20 s`; the
  next commit tries again.
- `remote copy <remote>/<lane> holds <sha7>, which this lane never had; not overwritten`.

The same `cs.autoPush` values turn this push off too.

## Undo a land

```
node ~/.claude/tools/land/undo.mjs --repo <base checkout>
```

Undo reverts the last land of the land ledger (`from..to`, see Land ledger) as one new commit on the base,
`revert: land <branch> (<from7>..<to7>)`. It then pushes the base like land does (see Push after the land: never forced, the
same lines) and starts the machine sync. It never resets the base and never rewrites history. `--repo` is the base checkout,
default the current folder. It prints `undone <branch>: <base> at <sha7> reverts <from7>..<to7>`.

Only the last land of the ledger can be undone, and undo writes no ledger line. It changes nothing until every check passed;
each refusal is one `undo:` line on stderr and exit 1:

- `no land in the ledger of <dir>; nothing to undo`.
- `<dir> is not the checkout <branch> landed in; run undo with --repo <folder>`.
- `not the last land: <base> moved since <branch> landed`. A second undo gets this line too, because the revert commit is on
  the base.
- the clean check of the base checkout, for example `<base> (<dir>) has 2 changed or untracked file(s); commit or move them
  first`. An unfinished merge, rebase or revert, and files whose edits git status hides, are refused the same way.
- `lane <lane> is built on that land; land or drop it first`.

A revert or its commit that fails is aborted (`git revert --abort`), and undo prints `undo: ... ; nothing changed`.

A push that fails keeps the revert commit on the base. Undo then prints the `not pushed:` line, starts the sync anyway and
exits 1 with `undo: the revert <sha7> is committed on <base> here but not pushed (above); push it with the next land`. With
no remote there is nothing to push and undo exits 0.

| Exit | Meaning |
| ---- | ------- |
| 0 | undone and pushed (or no remote) |
| 1 | refused (the `undo:` line says why), or the revert is committed but not pushed |
| 2 | usage error |
