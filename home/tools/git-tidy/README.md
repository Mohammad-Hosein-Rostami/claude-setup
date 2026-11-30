# git-tidy

Keeps git history one straight line: removes merged branches and worktrees, lands lanes by rebase, hands out lane folders.

Checks that a repository's history is one straight line, and finds (and, on request, removes) the branches and worktrees
whose work is already on the base, older copies of a re-done lane and the leftover branches of workflow agents; `land`
puts a lane on the base. The rule it enforces: rebase, never merge; no merge commits; a branch and its
worktree are removed once their work is on the base. Node 22 and git 2.40 or newer (`merge-tree --write-tree` and its `--stdin` batch; an older git proves no `content-equal`, so nothing is deleted on it), no dependencies. Git is run
without a shell, with an explicit folder, and `GIT_DIR`, `GIT_WORK_TREE` and the other variables that pick a repository
are removed from its environment, so only the folder you give is ever read or changed. Every call has `core.fsmonitor` off (as
`-c core.fsmonitor=false`, appended to `GIT_CONFIG_PARAMETERS` so a caller's own `-c` or `GIT_CONFIG_COUNT` cannot switch it back on), so no hook or watcher daemon the repository names runs, and a
worktree moved back into place is read from disk.

Run: `node ~/.claude/tools/git-tidy/git-tidy.mjs check [dir] [--base <branch>] [--json]`
and `node ~/.claude/tools/git-tidy/git-tidy.mjs prune [dir] [--base <branch>] [--apply] [--include-recent] [--json]`.
`land <branch> [dir] [--base <branch>] [--rebase-only] --tip <sha> [--brief <file>] [--json]` and `range <sha> [dir] [--base <branch>] [--landed <sha>] [--json]` are described under "land" below.
`check` and `prune` print `base: <branch> (from --base | checked out)` first.
`dir` defaults to the current folder (any folder inside a repository, a linked worktree or a bare repository).
Used by the `git-linear-history` skill.

The base is `--base`, else the branch checked out in the main checkout (the first entry of `git worktree list`; a bare
repository's HEAD), the same from any folder of the repository. No remote and no branch name (`main`, `develop`) is
looked at. Exit 2, with the step that fixes it, when the main checkout has no branch checked out (detached HEAD, or a
rebase or similar not finished there), has a lane checked out (a branch with `branch.<lane>.cs-lane-base`, the base it
was claimed on: switch it back to that base) or another work branch (`lane/*`, `test/*`, `worktree-agent-*`), or its branch
has no commit yet; a `--base` that does not exist is exit 2 too.

The base branches are never deleted, claimed as a lane or released, and `check` never lists them: the base, every branch
marked as a base (`git config branch.<b>.cs-base true`; `git branch -d <b>` drops the mark; every git-tidy run that takes
the base from the main checkout marks it, so `main` stays a base after you switch to another branch),
and the local branch each remote's HEAD points at (`refs/remotes/<r>/HEAD`). Any other branch whose work is on the base
goes, whatever its name. A work branch is never marked, and a mark it got before (a test branch once checked out in the
main checkout) is skipped and removed by the next run that marks, so prune and claim then treat it like any branch.

`land` has its own codes (0 landed and clean, 1 landed with findings, 2 not ready or no `--tip`, 3 conflict, 5 base moved, 6 ui-proof, 7 new-file-size, 8 upstream-moved, 9 tip-moved). The plain landing route is the `land` tool (`tools/land/README.md`: rebase, `merge --ff-only`, then the branch and its worktree removed, then `prune --apply` run over the repository, ending with a `left:` list). Landing has no test run and no review record; `--checks` and the old UI waiver flag are refused (exit 2).

| Code | `check` | `prune` |
| ---- | ------- | ------- |
| 0 | clean (hints never change it) | done, or nothing to do, or a plan without `--apply` |
| 1 | findings | `--apply` kept or could not remove something it planned to (the line says why) |
| 2 | usage error, not a git repository, base not found, any git command that fails | the same, and `--apply` while a rebase, merge, cherry-pick, revert or bisect is unfinished in any worktree, |

## check

One line per item, `<kind> <subject> <detail>`, findings first, then hints (kind ends in `?`), then
`git-tidy: N findings, M hints (base <branch>), all local refs on one line: yes|no` (no when there is a `merge-commit`, `tangled-ref`, `merged-branch`, `merged-tag`, `superseded-copy` or `agent-leftover` finding; hints do not count). `--json` prints `{ base, findings, hints }` with items
`{ kind, subject, detail }` (a path with spaces is exact there).

| Finding | Meaning |
| ------- | ------- |
| `merge-commit <hash> <subject>` | a merge commit reachable from `HEAD` or the base that the base's upstream does not have; with no upstream, every merge commit on the base and on `base..HEAD` |
| `merged-branch <name> <hash> ancestor` | the branch tip is on the base (a branch created and never committed to also lands here) |
| `tangled-ref <ref> <n> merge commits ...` | a local branch or a `backup/` tag (full ref name; not the base, not the current branch) that still reaches a merge commit no remote-tracking ref has (with no remote: that the base lacks). Old tangled history stays visible in `git log --graph --all` through such refs |
| `merged-branch <name> <hash> patch-equal` | every non-merge commit has an equal patch on the base (a rebase or cherry-pick that landed) AND merging the branch into the base would change nothing (`git merge-tree --write-tree` gives the base's own tree, and the blob check below holds). Patch ids ignore whitespace and skip merge commits, so the second proof is what keeps a branch that differs only in indentation, or holds a hand-made change in a merge, from being called merged |
| `merged-branch <name> <hash> content-equal` | the one content proof for every other branch: merging it into the base changes nothing (`git merge-tree --write-tree` gives the base's own tree, checked for all unmerged branches in one `git merge-tree --stdin` call), and a blob check that merges nothing holds: every path the branch changed since its merge base is the same blob on the base as on its tip (`git diff-tree`, which runs no merge driver or attribute, so `merge=ours` or `merge=union` cannot fake it; an orphan branch or one with more than one merge base is never content-equal). So all its content is already on the base, though no commit or patch of it is (a lane squashed into one commit, a test branch whose lane landed it as it is, a commit and its revert). Reflogs and patch ids alone never make a branch merged: a fold the lane changed later (a fixup, an amend, a removal) stays `unmerged-branch?` |
| `merged-tag <tag> <hash> patch-equal` | a `backup/` tag that is not on the base's history but whose work is all on the base by the same test: a temporary backup made before a history clean-up. A tag that is an ancestor of the base (a release tag) is never reported |
| `superseded-copy <name> <hash> all its work is in <B>` | an older copy of a re-done lane: it is in a family with B (same name once `-<n>`, `-fix`, `-fixes`, `-v<n>`, `-redo` are cut off, or the same tip) and its tip is an ancestor of B, or every `git patch-id --verbatim` of `base..<name>` is in `base..B` (`--verbatim`: a whitespace-only change is a different patch) and merging `<name>` into B changes nothing (`git merge-tree --write-tree` gives B's own tree); a branch with a merge commit only by the ancestor proof. B is never itself a copy; between branches that cover each other the newest committer date stays, then the one checked out in a worktree, then the name. The newest of the family is named by `unlanded-lane?` |
| `agent-leftover <name> ...` | a `worktree-agent-*` (subagent) or `worktree-wf_*` (workflow agent) branch every commit of which is on the base or on a branch that is not an agent branch, and that no existing worktree has checked out (the Agent tool leaves one behind). It replaces the `merged-branch` line of the same branch |
| `merged-worktree <path> branch <name>` | a linked worktree whose branch is a `merged-branch` |
| `stale-worktree <path> folder missing` | a registered worktree whose folder is gone |
| `dirty-base <path> <n> changed tracked files: ...` | the folder where the base is checked out has uncommitted changes to tracked files (untracked and ignored files do not count); edits belong in a lane worktree |
| `stale-checkout <path> index is at <old>, branch <b> moved to <new> under it (<n> commits): ...` | the branch checked out there moved forward without the folder (`git update-ref`, `branch -f` or `push/fetch .` from another worktree): the index still equals an earlier position of the branch from its reflog (last 50), behind the tip, so every landed change shows as staged. Fix: `git -C <path> reset --soft <old> && git -C <path> merge --ff-only <new>` (unstaged edits stay; the merge refuses rather than overwrite one). Never commit or stash those staged changes: a commit, or stash + `reset --hard` + `stash pop`, re-applies them and reverts the landed commits. A soft reset is not reported (it leaves the index ahead of the tip); a folder that also has real staged edits on top is not found |

The base and the branch checked out in the main worktree are never reported as merged.

| Hint | Meaning |
| ---- | ------- |
| `published-merge?` | merge commits already on the base's upstream; rewriting them needs the owner |
| `merged-tag?`, `tangled-tag?` | the same two checks for a tag NOT named `backup/`. Whether a tag is published cannot be known without the network (a release tag on a backport branch is normal), so only `backup/` tags, the name the clean-up procedure gives its temporary tags, are findings |
| `unmerged-branch?`, `unmerged-tag?` | a local branch or tag with commits the base lacks: how many, and the date of its last commit |
| `unlanded-lane? <name> ahead <n>, no commit for <h> h: ...` | such a branch whose last commit is over 2 hours old: land it or say why it waits |
| `in-lane? <name> all its commits are in <B>; it goes when <B> lands` | an unmerged branch whose every commit is reachable from the tip or reflog (since its newest reset) of B, a live branch: a stacked lane or a test branch folded into B. It replaces `unmerged-branch?` and `unlanded-lane?` for that branch. A hint only, never a reason to remove: if B drops the commit before it lands (`rebase --onto`), the branch stays |
| `ignored-files?` | a merged worktree holds ignored files that exist only there (`prune` keeps it) |
| `merged-remote-branch?` | an `origin/*` branch fully contained in the base's upstream; deleting it is the owner's call |
| `behind-base?` | the current branch does not contain the base tip (rebase needed) |
| `dirty-worktree?` | a linked worktree with uncommitted or untracked files |
| `stale-lock?` | a linked worktree locked over a day ago (the age is the mtime of its `locked` file; the reason is shown): unlock it with `git worktree unlock` if no agent or session works there. A pool folder (lock `cs-lane-pool ...`) instead names `git-tidy lane release --repo <repo> --folder <path>`, to run once no agent works there. Prune and the in-work check never touch a locked worktree |
| `in-progress?` | a rebase, merge, cherry-pick, revert or bisect is unfinished in that worktree |
| `shallow?` | a shallow clone: history is cut, so a branch may look unmerged (never the other way round) |

## prune

Without `--apply` it prints the plan and changes nothing (it may add unreferenced tree objects through `merge-tree`, which
`git gc` removes): `remove` lines for each stale worktree, merged worktree and merged branch it would remove, `keep` lines
with the reason for each it would not, a `tags (...)` line naming merged tags, and a summary. A merged branch whose only
holders are worktrees in the plan is planned for removal too.

Principle: it removes only what is provably on the base AND leaves no only-copy of anything behind. When in doubt it keeps
and prints why. With `--apply`, in this order, each fact read again from git right before it is acted on:

1. Stale entries (a worktree whose folder is gone), each with `git worktree remove -- <path>` on its own, never `git worktree
   prune`. One is kept when it is locked (a pool entry: `a pool folder entry (<lock reason>); git-tidy lane list shows it`), its HEAD reflog holds commits found nowhere else, or its index differs from its HEAD
   (staged content; the folder may only have moved). Land's sweep removes none: it lists each one under `left:`. When no branch holds its HEAD,
   that commit first becomes the branch `stale-head/<entry id>` (created, never moved), so it stays reachable:
   `removed stale-worktree <path> folder missing; its HEAD <sha> is kept as branch stale-head/<id>`.
2. Each merged worktree is kept (`kept ...: <reason>`) when any of these holds, else `git worktree remove` (never `--force`):
   it is locked (a pool folder, lock `cs-lane-pool ...`, says `a pool folder in use (<lock reason>); land its branch or lane
   release it`, never "unlock it"); it is the folder the command runs from or contains the shell's current folder; its branch is no longer
   merged; it has any `git status --porcelain` output (untracked files included, whatever `status.showUntrackedFiles` says)
   or git status fails; a tracked file is marked assume-unchanged, or skip-worktree and exists on disk (`git ls-files -v`; git
   status does not show edits there; a sparse checkout's files outside its patterns are not on disk and do not count); it
   holds a git repository inside an ignored folder (`git clean -ffdx -n` lists it, `-fdx -n` skips it); it holds ignored files (not OS clutter: `.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*`) outside `node_modules`, `dist`, `build`, `out`, `coverage`, `.next`,
   `.turbo`, `.cache`, `.nx`, `test-results`, `playwright-report`, `.vite` (up to 5 paths are printed, `+N more`);
   its branch reflog or its HEAD reflog holds commits that are on no other ref (branch, tag, remote-tracking), not on the base
   and not landed there (a pre-rebase copy of a landed commit does not count, nor a commit of another branch the worktree
   once visited); more than 200 reflog entries (not checked); or any tracked file, its index or its HEAD
   reflog changed in the last 60 minutes (`used <n> min ago`; `--include-recent` lifts only this rule).
   A lane with no commit of its own yet (its branch reflog records no commit, cherry-pick, revert, am or pull, and every entry is on the base; a rebase or
   fast-forward onto a moved base does not count) keeps this rule even with `--include-recent`, printed as `not started yet (no commit of its own), used in
   the last 60 min`; a missing or unreadable reflog counts as started. That rule reads file and reflog times, so `touch` can defeat it: it is a
   courtesy guard, not a lock.
3. Each merged branch that is not checked out in any remaining worktree and whose reflog holds nothing that is not on the
   base: deleted with `git update-ref -d refs/heads/<name> <tip read a moment ago>`, so a branch that moved since is kept,
   printing `deleted <name> (was <full hash>)`. The apply reads the base's commit once, after it found the candidates, and
   every proof compares with that commit; the delete is one `git update-ref --stdin` transaction that also verifies the base
   still points there, and each worktree removal checks it first. A base that moved (another land, a reset) stops the run:
   everything not yet removed is kept (`<base> moved during the clean-up (from <sha> to <sha>); stopped, nothing more removed`). Its `branch.<name>.*` config section goes too. A branch name is always passed
   as a full ref, so a tag with the same name is never confused with it.

4. Copies (`superseded-copy`, `agent-leftover`) go the same way (their worktree first, then the branch) with the same safeties, and these
   differences: the proof is "all its work is in B" (read again right before the removal) instead of "on the base"; the reflog check
   counts a commit as safe when it is on B; and a copy's worktree used in the last 60 minutes is always kept
   (`used <n> min ago (an agent may still work there)`), `--include-recent` does not lift it, because an agent may still be working there.
   An `agent-leftover` that is on the base is a merged branch for prune.

Land's sweep (`tools/land`) calls this apply with `onlyOnBase`: copies are kept there (`its work is in <B>, not all on
<base>; land removes only what is on the base`), so only branches whose content is on the base go.

Each branch is written to the deletion log (below) before it is deleted; a branch whose record cannot be written is kept, and
an `--apply` whose log is not safe to write removes nothing and exits 2.

A failure of one item does not stop the others; the run ends with exit code 1 if anything was kept or failed.

## Deletion log

`<git common dir>/cs-tidy-log.jsonl`, written by `lib/deletion-log.mjs`: one `{"deleted": {branch, sha, reason, at}}` line per
branch `prune --apply` deletes (and so land's sweep), appended before the delete. Restore one with `git branch <name> <sha>`
while git still keeps the commit (`gc.pruneExpire`, 2 weeks by default). A record after a torn last line starts a line of its
own. The log is opened only as a regular file: never through a symbolic link (it would write outside `.git`), never blocking
on a FIFO; anything else in its place is refused with a message naming the path (move it away). Nothing reads the log to
decide anything; it grows by one line per deleted branch, and deleting it by hand loses only the restore records.

## land

`git-tidy land <branch> [dir] [--base <branch>] [--rebase-only] --tip <sha> [--brief <file>] [--matrix <abs lane matrix>] [--json]`
puts a lane on the base as one straight line:

0. `--tip <full 40-hex sha>` is the sha the caller expects the lane to be at. A full land without it exits 2 (`land needs --tip <full sha of the lane's tip>`),
   `--rebase-only` takes it as an option. Before anything else `refs/heads/<branch>` is compared with it; a branch that is anywhere else exits 9
   (`tip-moved`, JSON `status`) and nothing is changed. A missing branch is the usual exit 2.

1. The base branch must be checked out in a worktree (the base folder) with no tracked changes, else exit 2 naming the files.
   Untracked files there never block and are never touched, except an untracked path the lane would write over: exit 2 naming it, before any change.
2. The lane is rebased onto the base in the worktree that holds it, or in a temporary worktree that is removed afterwards. A conflict aborts the rebase,
   leaves the lane where it was and exits 3 naming the files. `patches-changed` counts the lane's commits whose `git patch-id --stable` differs after the rebase.
   `--rebase-only` stops here and prints `tip <sha>` and `patches-changed <n>`. A full land lands only the `--tip` sha, the commit the caller checked:
   when the rebase rewrites it (the base moved after it was rebased), nothing lands and it exits 5 (`base-moved`) with the new tip; land again with
   `--tip <new tip>` after checking that tip. A lane that is behind the base therefore lands in two runs: `--rebase-only`, then `--tip <rebased tip>`.
3. Checks on the rebased tip (there is no test run and no review record):
   - The base's upstream is fetched first (`lib/upstream.mjs`; a fetch, never a push; 20 s timeout, and when it cannot be reached
     a WARN line is printed). When the upstream holds commits the base lacks, nothing lands and the exit code is 8
     (`upstream-moved`: run `git rebase --reapply-cherry-picks <upstream>` in the base folder first, then land again). A landing prints `published N` (JSON `upstream`).
   - A file the lane adds (`<base>..<tip>`, renames counted as adds) over the commit gate's `MAX_NEW_FILE_BYTES` (5 MB, imported from
     `hooks/lib/new-file-size.mjs`) whose path the `--brief <file>` text does not name (the commit gate's `namesPath`) stops it: exit 7
     (`new-file-size`). No `--brief` names no path; a file already on the base never counts.
   - The UI check plan of the rebased diff must be proved (`lib/ui-plan-check.mjs`): `ui-proof check --plan --base <base> --tip <tip>`
     with `--request <brief>` and `--matrix <lane matrix>` recomputes the plan (rules: `home/standards/ui-checks.md`) and checks its proof
     on the records: none needs nothing, same and render need dev-run or pixel-qa runs at both ends, visual and pixel a pixel-qa PASS for
     the tree (today's check, its line word for word). Not proved: exit 6 (`ui-proof`) with the failing states and the reason. A plan other
     than none with no `--brief` is exit 6 too (the request would be unread). Always on, no waiver; when the ui-proof tool cannot be loaded
     every landing exits 6 with that reason. A proved plan other than pixel prints `ui plan <depth>: proved` and its `follow-up:` lines
     (JSON `uiPlan: { depth, followUps }`); none does so only when a UI file changed (a docs page), so a lane with no UI file prints what
     it printed before. The old UI waiver flag was removed (exit 2, owner 2026-11-23: no waivers).
4. The base moves with `git merge --ff-only <the rebased tip sha>` run in the base folder (the sha, not the lane's branch, so a commit added to the lane after the checks is never landed unchecked and stays on the lane). When the base moved since the rebase: exit 5, rerun the landing.
   The base tip read right before the merge is printed as `from <sha>` (JSON `from`); when the base's reflog entry before the new tip is
   another commit (another process moved it in between), the reflog's value is printed, so that commit falls in no landed range.
5. Cleanup is `prune --apply` (all its safeties), with the 60-minute rule lifted for the landed lane's worktree only: the lane worktree and branch, helper branches and older copies whose work is on the base, agent
   leftovers. Another lane's recently used worktree stays. When prune refuses (a rebase, merge or similar is unfinished in some worktree) the base has already moved: the landing
   is reported with `cleanup skipped: <reason>` (JSON `cleanupRefused`) and exit 1. Then `check` runs. Exit 0 when it is clean (`check: clean` is printed), 1 when findings are left (printed).

`git-tidy range <sha>` reads the base's reflog (newest 200 entries) for the step `from..to` that holds every patch of the
sha not on the base (or, for a sha on the base, that sha itself); `--landed <sha>` also requires that commit in the
range. It prints `from <sha>` and `to <sha>` (exit 0) or exits 1, so a landing a killed run made can be found again.

### What `prune --apply` never touches

The base branches (above), the current branch, a branch with commits the base lacks (`unmerged-branch?`), the branch checked out in the
main worktree, the main worktree, a linked worktree with uncommitted, untracked or ignored files, a locked worktree, a
detached-HEAD worktree (listed as kept), a worktree used in the last hour (unless `--include-recent`, which does not apply to a lane with no commit of its own yet, nor to the worktree of a copy), anything whose reflog
holds commits that exist nowhere else, remote branches and tags. Nothing is removed while any worktree has an unfinished
rebase, merge, cherry-pick, revert or bisect.

### Tags are never deleted by this tool

A tag may be the only backup of a history clean-up, so `prune` lists the `backup/` ones that are merged and leaves them. Delete one by
hand after you have verified your backup bundle: `git bundle verify <file>` (is it complete and valid) and
`git bundle list-heads <file>` (does it hold the refs you expect).

### Restoring after a deletion

A deleted branch can be recreated with `git branch <name> <hash>` from the hash printed on its `deleted` line, but only
while its commits are still in the object store (not yet garbage-collected). The branch's reflog and, for a removed
worktree, its HEAD reflog, its ignored files and its untracked files are NOT recoverable. That is why a worktree or
branch whose reflog holds only-copy commits, and a worktree holding ignored or untracked files, are kept instead.

## Notes

- Merged detection is by commit, or by patch plus an exact content check. A squash merge, or a branch whose commits were edited
  while rebasing, does not match and shows as `unmerged-branch?`; the tool leaves it for the owner.
- Submodules are not looked into. A worktree that holds an initialised submodule is refused by `git worktree remove`
  itself and shows up as `failed` with git's message.
- Speed: `check` and the plan cost about one git call per branch not already on the base, plus one per unpublished merge
  commit (300 branches take about 4 s each); `--apply` re-reads each branch, its reflog and the worktree list before every
  removal (about 7 git calls, 0.1 s per branch).

## Layout

`git-tidy.mjs` (arguments, printing, exit code) over `lib/`; see `lib/README.md`. Tests: `tests/git-tidy-*.test.mjs`. The Stop gate that runs `check --json`
at the end of a session is `home/hooks/git-tidy-gate.mjs`.

## Worktree locks

A live lane worktree made by Bash or kept by a workflow is locked (`git worktree lock --reason <lane> <session>`), so prune and
the in-work check leave it alone; agent worktrees are locked by Claude Code itself while the agent runs. `land` unlocks the
landed lane's own worktree outside the pool before its cleanup removes it (no other lock is touched); a pool folder is only
ever unlocked by the detach (below). A lock over a day old is the hint `stale-lock?`.

## lane (the lane folder pool)

Lanes reuse folders instead of making a new worktree each time, so a folder's caches (the Go build cache keys on the path,
node_modules) stay warm, and no folder is left behind:

- `lane claim --repo <abs> --branch <name> [--base <40-hex sha>] [--json]` takes the pool lock, then hands out the lowest free
  `~/.cs-lanes/<name>-<8 hex>/lane-<n>` (when the main checkout is on another volume than the home folder,
  `<parent>/.cs-lanes/<name>-<8 hex>/lane-<n>`, beside it on its own volume so it can still be cloned; a main checkout that is
  itself a volume root uses the home folder). `<name>` is the main checkout's folder name with each character other than letters,
  digits, `.`, `_` and `-` turned into `-`, leading dots and dashes dropped, cut to 40 characters (`repo` when nothing is left).
  `<8 hex>` is the first 8 hex characters of the sha256 of the main checkout's real path (lower-cased on macOS and Windows). The
  folders are made with mode 0700, outside every project, so editors and file watchers that open the project never see them. It
  switches the folder to the branch (a new branch at `--base`, else at the base's
  tip; an existing one as it is, never reset), runs `git clean -fdx` (one -f: a git repository inside an ignored folder stays) but keeps `node_modules` (any depth) when none of `pnpm-lock.yaml`, `yarn.lock`,
  `package-lock.json`, `bun.lock`, `bun.lockb`, `package.json` differ between the folder's old HEAD and the new tip (`.venv` the
  same for `uv.lock`, `poetry.lock`, `Pipfile.lock`, `requirements*.txt`, `pyproject.toml`), except in a folder that carries the
  moved mark (`cs-lane-moved` in its worktree admin folder, written when reclaim moves a folder out of the old place): its next
  claim keeps neither, since a lane's own `.venv` scripts name the folder's old path, and locks the worktree with
  `cs-lane-pool <branch>`. When every folder is busy it adds the lowest unused `lane-<n>` (no cap); a stale entry whose folder is
  gone is removed and made again, unless its HEAD is off the base, its reflog holds commits found nowhere else or its index holds staged changes (then it stays
  and a new number is used). Where the main checkout can be cloned, the folder is filled by clones instead of a checkout (Fill by
  clone, below). Before it touches a folder it records the base the lane is claimed on, `git config branch.<lane>.cs-lane-base
  <base>` (land uses the record; `git branch -m` moves it, `git branch -d` drops it); a record it cannot write fails the claim
  (exit 14, no folder handed out). A new branch's `--base` must be on the base (`git merge-base --is-ancestor`), so a lane never
  starts on another line. Every lane command marks the base (`branch.<base>.cs-base true`, above); a mark it cannot write is a
  `git-tidy lane: warning: ...` line on stderr and the command goes on. Then it installs what the tip needs (`lib/lane-prep.mjs`,
  below). Output: `lane: <folder>`,
  `kept: node_modules` or `kept: none`, `installed: <command> in <folder>, ...` or `installed: none` (`<command> in <folder> (from
  the deps cache)` when the deps cache gave the folder its `node_modules`), then `fill: clone <seconds> s, <n> entries, repaired <n>`
  or `fill: checkout (<why>)`. Each fill warning is a `git-tidy: fill warning: ...` line on stderr. Exit 0 ready, 1 an install
  failed (`lane not ready: <command> failed in <folder>: <why>`, the worktree line `worktree: <folder> (branch <b>, on <base>)`
  (`(snapshot, detached at <sha>)` for a snapshot), `to finish:` and `to release:`
  lines on stderr; the folder stays claimed and is not handed out), 2 usage (a short or unknown sha, a new branch's `--base` not
  on the base (`is not on <base>`), an existing branch recorded on another base (`was claimed on <c>`: switch the main checkout back,
  or move the lane on purpose with the `git config` step it prints), a branch name `git check-ref-format --branch` refuses or that
  starts with `-` or `refs/`, a base branch (see the base branches above: never a lane), a branch already checked out in another
  folder or being filled there: named), 4 the pool lock stayed held by another live claim for 60 s, 14 a git command, the base
  record or the fill failed (the folder is not handed out). `--json` prints
  `{ folder, slot, created, kept, branch, base, baseBranch, snapshot, fill, record, poolIgnore, ready, installs }` (`base`: the
  commit; `baseBranch`: the base the lane is recorded on, null for a snapshot; `poolIgnore`: `{ outcome, path, why }` of adding
  `/.claude/worktrees/` to the repository's `info/exclude`, `outcome` `already`, `added` or `failed`), with `fill` as
  `{ mode, entries, seconds, repaired, warnings, why }` (`mode` is `clone` or `checkout`; `why` says why).
- `lane claim --repo <abs> --snapshot [--base <40-hex sha>] [--json]`: a snapshot, a frozen copy of one commit (the boss claims one
  per tess at the commit a round landed, so tess tests on it while main moves on). It gets a folder and is filled exactly like a
  lane (clone fill or checkout, then the installs), but stays detached at `--base` (else the base's tip): no branch is made and no
  base is recorded, and its lock is
  `cs-lane-pool snapshot <first 8 of the sha>`. `--snapshot` with `--branch` is a usage error (exit 2); the other exit codes are a
  claim's. Output and `--json` are a claim's plus `snapshot: true` (in `--json`, `snapshot` is false for a lane and `branch` is null
  for a snapshot). `lane list` shows it as `busy snapshot <8>` and no claim takes it; `lane release` frees it once its tree is
  clean (unlock, nothing to delete), and `lane reclaim` then treats it like any free folder.
- `lane list --repo <abs> [--json]`: one line per folder, `lane-<n> free|busy|missing|filling|broken <why>`: `filling <branch>
  pid <n>` while a claim fills it, `broken the fill of <branch> by pid <n> stopped` when that claim died or its fill failed. A
  folder in the old place (below) ends its line with ` (old place inside the project: moved out at the next land or lane reclaim once free)`. In
  `--json` each slot also has `fillFile` (the fill file's `{ pid, branch, target, startedAt }`, or null) and `old` (true for a
  folder in the old place); `why` is the same text in both.
- `lane release --repo <abs> --folder <abs> [--expect <lock reason>] [--json]`: frees a folder whose branch is landed and whose
  tree is clean: detach, remove its `cs-lane-pool` lock, delete the branch (prune's compare-and-delete; kept when its reflog holds
  commits found nowhere else). Exit 0 released, 3 refused with why (not a pool folder, a claim is filling it, a base branch,
  someone else's lock, unfinished work, not landed). With `--expect`, the folder's lock reason (such as `cs-lane-pool snapshot
  1a2b3c4d`) is read under the pool lock before anything changes; when it differs, the folder was re-claimed since the release was printed, and
  nothing changes: exit 3, `refused: <folder> is now <reason>, not <expected>` (`unlocked` when it has no lock). A new claim with
  the same reason (a snapshot of the same commit) is not told apart.
- `lane reclaim --repo <abs> [--json]`: moves each free folder in the old place (below) into the lane home at once
  (`git worktree move -- <folder> <lane home>`; git adds `lane-<n>`), with no idle time, after writing the moved mark (see
  claim). It removes, with `git worktree remove` (never `--force`), each free folder in the new place
  unused for 24 hours (`RECLAIM_IDLE_MS`; use = its HEAD reflog, HEAD or index changed). When the repository was used in that
  time (a folder in either place holds a branch, or a free one in the new place was used), its lowest free folder in the new
  place stays. The loss rule applies to removals only: a folder whose HEAD reflog holds commits found nowhere else (prune's
  rule), or with a git repository inside an ignored folder, is kept, while a move deletes nothing (the folder, its HEAD reflog
  and every file go along). Old-place folders go first, then by number. Each move or removal takes the pool lock on its own and
  reads the folder again inside it (its state and, in the new place, its idle time). A pool lock still held after its 60 s wait
  stops the run: that folder and every later move or removal are kept as `left for later: <the lock message>`, with
  `later: true` in `--json`, and the exit stays 0. Text: `moved lane-<n> <old> to <new>: <why>` for a move, `<action>
  lane-<n> <folder>: <why>` for the rest, then `lane reclaim: <n> removed, <n> moved, <n> kept, <n> failed`. In `--json` each
  item that reclaim meant to move or remove carries `step` (`move` or `remove`), and a moved one `to`. Exit 0, 1 when a removal
  or a move failed. `land` runs the same reclaim after every land with a time budget of 60 s: once it is spent no new move or
  removal starts, and the rest are kept as `left for later: the time budget of 60 s is spent` (`later: true`); `lane reclaim`
  itself has no budget. The reason of a removal is `idle, landed, clean`, of a move `free, in the old place inside the project`.
- `land` detaches the landed lane's pool folder at the landed sha right after the fast-forward (and unlocks it), under the pool
  lock and on facts read inside it, so its cleanup deletes the branch and keeps the folder (`lane folder <path> detached at <sha>
  (kept for the next lane)`, JSON `detached`; for an old-place folder `(free, in the old place inside the project: the next land
  or lane reclaim moves it out)`). A folder it cannot free (its HEAD is not the landed sha, it has tracked changes, or
  the switch or unlock fails) stays as it is, locked: the line is `lane folder <path> not freed: <why>; deal with that, then free
  it with: node ~/.claude/tools/git-tidy/git-tidy.mjs lane release --repo <repo> --folder <path>`. When the detach cannot run at
  all (the pool lock stayed held for 60 s, or a git read failed), nothing is touched and the line is `lane folder detach skipped:
  <why>`. JSON `detached` is `{ folder, kept, other, why, old }`, `old` true when the freed folder is in the old place.

Old place: lanes made before 2026-11-30 live in `<main worktree>/.claude/worktrees/lane-<n>`, inside the project. They are
still listed, and land and `lane release` still free them, but a claim never hands one out, refills it or adds it again, and
their numbers are skipped when a new lane is added. `lane reclaim` and every land move a free old-place folder into the lane home (nothing is
deleted; a folder already at `<lane home>/lane-<n>` keeps it in the old place, printed as `kept, not moved: a folder is already at
<path>`). A move git refuses (another volume, a folder a program holds open on Windows, a submodule) changes nothing and is
printed `not moved: <git's line>`. A crash inside git's move can leave the folder in the lane home with its entry still naming
the old place: `git worktree repair <lane home>/lane-<n>` reconnects it. A moved folder is a new-place folder from then on: claims
hand it out, lowest number first, and the idle rule applies to it at later lands. An old-place folder that is not
free gets a `kept, not moved: <state>: <why>` line at each land. `/.claude/worktrees/` stays in `info/exclude` for them and for Claude
Code's own worktrees.

Free means: a linked worktree of this repository, unlocked, HEAD detached at a commit on the base, no unfinished operation, no
`index.lock` or `HEAD.lock`, `git status` (untracked files included) empty, no file marked assume-unchanged, and no
skip-worktree file on disk.
Everything else is busy and is never switched,
cleaned or removed: untracked or uncommitted files, a commit not on the base, a rebase in progress, a git lock, a folder holding a
branch (also one a crashed claim switched but did not lock), and a folder at `lane-<n>` that is not a worktree of this repository.
Folder paths are compared as real paths, case-folded on Windows and macOS.

The pool lock is `<git common dir>/cs-lane-pool.lock` (one per repository, `<pid> <random> <what>` inside). It is stale only when
its pid is gone or it is over 120 s old; one breaker at a time removes a stale lock and never one that changed since it looked.
The fill and the installs run after the lock is released.

### Fill by clone

Where the main checkout's files can be cloned into the pool folder, a claim fills the lane folder with clones (`lib/lane-fill.mjs`).
A clone shares its source's disk blocks until one of the two files changes, so a lane costs about the files it changes. Cloning
works on macOS when the main checkout and its lane folder are on one APFS volume (`/bin/cp -c`, one clone per file), which the
place rule above gives, and on Linux
when `cp --reflink=always` works there (btrfs, XFS with reflink, a probe with one tracked file decides). Everywhere else (another
volume, HFS+, ext4, Windows) the claim checks out and installs as before, and prints `fill: checkout (<why>)`.
`GIT_TIDY_LANE_FILL=checkout` turns cloning (and the deps cache) off.

- Cloned: every entry of the main checkout, tracked or not, ignored files too: `node_modules`, build output, `.husky/_` and local
  secret files such as `.env`. A removal by `lane reclaim` deletes them with the folder (`git worktree remove` deletes ignored files too); a move keeps them.
- Never cloned: `.git`, `.claude/worktrees` and the other worktrees inside the main checkout, every `.cs-lanes` folder and the
  lane home's own folder (the main checkout may be the home folder or above it, and every repository's lane folders live
  there), every folder that holds `.git` (a
  nested repository, a submodule) or `pyvenv.cfg` (a Python venv, whose scripts name the main checkout), and `HANDOFF*.md` at the root.
- Then the index is built from the target (`git read-tree`, `git update-index --refresh`), and a repair covers a dirty main checkout
  or a `land` that moved main during the fill: tracked files that differ are restored, untracked files that are not ignored are
  removed (`git clean -fdq`, no `-x`). If `git status --porcelain` is not empty then, the claim fails (exit 14).
- A reused folder is switched and cleaned as above (it stays detached until the end step), then gets the main checkout's ignored
  files back, except what the clean kept.
- Fill warnings: an absolute link that points into the main checkout (a write through it changes main), and an entry `cp` could not
  clone.
- The steps: under the pool lock the claim writes the fill file `<git common dir>/cs-lane-fill/lane-<n>.json`
  (`{ pid, branch, target, startedAt }`), adds the folder with `git worktree add --no-checkout` (or switches a free one) detached
  at the target, and locks it with `cs-lane-pool <branch>`. The fill runs without the lock. Under the lock again it checks that the
  fill file, the lock and HEAD are still its own, switches to the branch (the same commit, so no file is written) and deletes the
  fill file. A folder whose claim died or failed in between is `broken`: it was never handed out, so the next claim that takes it
  removes an `index.lock` the dead fill left, deletes its branch if it has no commit of its own, empties it except its `.git` file
  and fills it again. A leftover `HEAD.lock` keeps it busy (remove that by hand).
- Disk: `du` and Finder count each clone at full size, so they overstate lanes; `df` shows what the disk really holds.

Installs (`lib/lane-prep.mjs`): for each tracked lockfile of the claimed tip, in that lockfile's folder: `package-lock.json` →
`npm ci`, `pnpm-lock.yaml` → `pnpm install --frozen-lockfile`, `yarn.lock` → `yarn install --immutable` (one per folder, in that
order). The command comes from the lockfile's name only, runs as argv with no shell, and the program is taken from an absolute
PATH folder outside the lane folder (on Windows the package manager's JavaScript entry beside its `.cmd` runs under node). A
folder whose `node_modules/.cs-lane-prep.json` names the same lockfile sha256 is skipped. The lockfile's own lifecycle scripts run
as the package manager runs them in any checkout.

Deps cache (`lib/lane-deps.mjs`), only where the main checkout can be cloned into the lane (it follows `GIT_TIDY_LANE_FILL`): when a folder's marker does not match
its lockfile, the claim first clones `node_modules` from `<git common dir>/cs-lane-deps/<key>/node_modules` (outcome `cloned`, no
install runs); without that entry it installs, then saves the result there. The key is a sha256 of the lockfile's folder, name and
sha256, the Node ABI, the platform and the CPU type. An entry is written once (a temp folder renamed into place) and removed after
7 days unused; the main checkout's `node_modules` is never written. `rm -rf <git common dir>/cs-lane-deps` is always safe: the next
claim only installs again.

Each claim records the folder as made, and each reclaim removal or move as gone, in the job-made record
(`tools/disk-free/lib/job-made.mjs`, under the session id of `CLAUDE_CODE_SESSION_ID`); with no session id a stderr line says the
record was not written, so the job-leftover sweep leaves that folder alone.

`check` prints `lane folders: <n> free[, <m> busy][, <k> missing]` as an info line (JSON `info`), never a finding or a hint (when
the lane home cannot be found, as with a relative or missing `HOME`, the line is `lane folders: unknown (lane home: <why>)`,
also an info line), and a
branch at the base with no commit of its own (`isNotStarted`) in a locked linked worktree as `not started: <branch> in <path> ...`
instead of `merged-branch` and `merged-worktree`. An unlocked fresh worktree stays a finding.

Uninstall: the pool folders are plain detached worktrees; `git worktree remove <folder>` or `lane reclaim` removes them. Once
they are gone, the empty `.cs-lanes/<name>-<8 hex>` folder can be deleted. The
`cs-lane-fill` and `cs-lane-deps` folders in the git common dir can be deleted when no claim runs.
