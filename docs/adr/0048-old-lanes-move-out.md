# 0048: Old lane folders move out of the project

- Status: accepted. Date: 2026-11-30. Supersedes in part [0047](0047-lanes-outside-the-project.md) (old lanes "removed at the first
  land after they are free").

## Context

ADR 0047 moved new lanes to the lane home, `~/.cs-lanes/<name>-<8 hex>` (or `<parent>/.cs-lanes/<name>-<8 hex>` beside the project
when the project is on another disk than the home folder and is not that disk's root), and planned to remove the old ones in
`<repo>/.claude/worktrees/lane-<n>` once free. Removal runs `git worktree remove` only when the folder's HEAD reflog holds no commit
found nowhere else and has at most 200 entries. Lanes used for many lands fail both: land leaves the pre-rebase copies of each landed
commit in the lane's reflog, and those match nothing on the base once it moved on. In this repository all six old lanes would have
stayed for good (reflogs of 214 to 347 entries, or 4 to 19 such copies), inside the project an editor watches, which is what 0047 set
out to end.

## Drivers

1. Nothing is deleted on a weaker check than before: no commit, reflog or nested repository can be lost.
2. Every free old lane leaves the project at the next land.
3. A lane works after it moved (no tool runs from a path that no longer exists).
4. Land stays fast and says what it did with each folder.

## Options

| Option | 1 No loss | 2 Leaves | 3 Works after | 4 Fast, said |
|---|---|---|---|---|
| A. Remove with the reflog guard as built | good | bad: used lanes stay for good | good | bad: kept silently |
| B. Remove with a new landed check (patch-id of pre-rebase copies) and no entry cap | bad: a wrong match deletes the only copy | good | good | ok |
| C. Move with `git worktree move` into the lane home | good: a rename; reflog and files go along | good | good with a mark: the first claim keeps no `node_modules` or `.venv` | good: one rename each |

## Decision

C. Reclaim (after every land, and `lane reclaim`) moves each free old-place folder, re-read free under the pool lock, with
`git worktree move -- <folder> <lane home>` (git adds the folder name and refuses a non-empty one there). The move keeps the folder,
its HEAD reflog and every file; nothing is deleted. A busy or locked folder is never touched, and a move git refuses changes nothing:
the lane stays where it was. Reclaim writes a mark in the worktree's admin folder first; the next claim of that folder keeps no
dependency folder, because a lane's own `.venv` scripts name the old path. A moved folder is a normal lane folder; claims hand it out
again. Land prints one line for every folder it moves, removes, or keeps where it meant to move or remove it, with the reason.

## Consequences

- Good: the project holds no lane folders after one land; nothing is deleted; the pool does not grow (moved folders are reused).
- Bad: the first claim of a moved folder refills it fully (slower once); a move across volumes fails and is printed at every land; a
  crash inside git's move needs `git worktree repair <lane home>/lane-<n>`; used lanes are still rarely removed when idle (their
  reflog), now with a printed line.
- Unconfirmed on Windows: a folder held open there is expected to fail the move the same way, changing nothing. This rests on one
  source, Git for Windows' `mingw_rename`, not on a run on Windows.
- Confirmation: `ls <repo>/.claude/worktrees` shows no `lane-<n>` after a land; `lane list` shows no `old place`. In this repository
  the six old lanes moved at the land of 3e084a3a (2026-11-30), and `.claude/worktrees` held no lane folder afterwards.
- Reversal signal: `not moved:` lines repeat on a machine, or the lane home keeps growing with kept lines.

## Sources

- git 2.54.0 probes, 2026-11-30: `git worktree move` with an existing empty, non-empty or missing target, a missing parent, another
  volume (hdiutil), a locked and a dirty worktree; reflog and admin id before and after.
- git-worktree(1) (installed): move, submodules, repair.
- Git for Windows `compat/mingw.c`, `mingw_rename` (the rename behind the move on Windows; the only source for Windows).
- The lh-2 proof of job lane-home (2026-11-30): reflog sizes and pre-rebase copies of the six lanes; a `.venv` read in another
  project's old lane (40 scripts naming the lane path).
- The land of 3e084a3a in this repository (2026-11-30): the six old lanes moved, their reflogs and files kept.
