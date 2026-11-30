# 0047: Lane folders live outside the project

- Status: accepted. Date: 2026-11-30. Supersedes in part [0010](0010-round-loop-pool-lanes.md) (where pool folders live) and
  [0011](0011-virtual-lanes.md) (the pool folder inside the main checkout).
- Superseded in part by [0048](0048-old-lanes-move-out.md) (2026-11-30): free old-place lanes are moved into the lane home, not removed.

## Context

Pool lanes lived in `<repo>/.claude/worktrees/lane-<n>`, each a clone of the whole main checkout (node_modules, build output,
`.env`). An editor that opens the project watches every file under it and, in Cursor 3.32 (VS Code 1.147), its git extension
opens a repository at every folder where a `.git` path changes, so each lane became a Source Control repository, and GitLens,
auto-fetch and the TypeScript server worked over every copy while builds rewrote `.next`, `dist` and `.nx` in each. Nothing ran
`lane reclaim`, so free lanes piled up. Cursor hung or crashed on two machines (about 285,000 files per lane; 2.3 million in 8
lanes; about 5.2 GB in Cursor's main process), and the Claude session inside Cursor's panel died with it. A third project held
22.5k entries of its own and 697k in 28 lanes.

## Drivers

1. Editors and file watchers that open a project never see its lanes.
2. Cloning keeps working: lanes on the main checkout's volume.
3. Nothing is written beside the owner's own folders when that can be avoided; one place per machine.
4. Lanes in use by any session are never touched; free ones do not pile up.
5. Simple: one function decides the place; old lanes need no move.

## Options

| Option | 1 Unseen | 2 Clone | 3 Owner's folders | 4 Safe, no pile | 5 Simple |
|---|---|---|---|---|---|
| A. Keep the place, add editor excludes in the owner's settings | ok: per editor and machine | good | good | bad: still piles up | good |
| B. Always a sibling `<parent>/.cs-lanes/<name>-<8 hex>` | good | good | bad: beside every project, inside an iCloud-synced Desktop when that is on | ok | good |
| C. `~/.cs-lanes/<name>-<8 hex>`, or the sibling only when the project is on another volume than home | good | good | good: home in the usual case | good with reclaim after each land | ok: one volume check; tests pass HOME |

## Decision

C, with: old lanes in `.claude/worktrees` keep working until free (land, release) but are never handed out, refilled or re-added,
and are removed at the first land after they are free; every land removes free lanes idle 24 h (the lowest free one of a
repository in use stays), one pool-lock hold per folder, at most 60 s per land. Not under `~/.claude` (a `.claude` path segment
is a protected folder for Edit/Write outside bypass mode). Build output is still cloned (ADR 0011's owner decision); outside the
editor its cost is fill time. Cursor keeps its own agent worktrees in `~/.cursor/worktrees` for the same reason.

## Consequences

- Good: an opened project holds only its own files; idle lanes go by themselves; a lane cannot pick up the main checkout's
  `node_modules` by walking up the folder tree.
- Bad: a repository moved to a new path gets a new lane home, and its old lanes need `git worktree repair` or removal by hand;
  a project that is itself a volume root gets checkout fills; Claude Code's own isolation worktrees still sit in
  `.claude/worktrees/` (a WorktreeCreate hook could move them; not done); fills stay as slow as before (78 s on the PC).
- Confirmation: `git-tidy lane claim` prints `lane: .../.cs-lanes/<name>-<8 hex>/lane-<n>` and `fill: clone`; `lane list` in a
  project shows no old-place folder some lands after the change; Cursor's Source Control lists no `lane-<n>` repository.
- Reversal signal: claims print `fill: checkout (... different volumes)` for the owner's projects, or Cursor still crashes with
  no lanes inside the project.

## Sources

- Installed Cursor 3.32.10 bundle (`extensions/git/package.json`, `extensions/git/dist/main.js`, `workbench.desktop.main.js`),
  read 2026-11-30: `git.detectWorktrees` false, `git.autoRepositoryDetection` true, the `**` watcher and `.git` event rule,
  `files.watcherExclude` default.
- https://raw.githubusercontent.com/microsoft/vscode/main/extensions/git/package.json and commit f92a485 (detectWorktrees back to
  false, 2026-03-30); https://github.com/microsoft/vscode/wiki/File-Watcher-Internals; microsoft/vscode#305544.
- Cursor forum 164441, 165537, 170130 (crashes with worktrees; failure modes only); https://forum.cursor.com/t/configure-worktree-location/149222.
- https://code.claude.com/docs/en/permission-modes (protected folders), read 2026-11-30.
- The owner's session logs from two machines (2026-11-30) and local probes: file counts, `cp -c` and `rm -rf` timing of a
  34,887-entry lane, `mdfind` on hidden folders, `os.homedir()` with HOME set.
