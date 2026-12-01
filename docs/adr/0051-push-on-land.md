# 0051: push on land

- Status: accepted. Date: 2026-11-30. Owner direction of 2026-11-30.
- Supersedes in part: [0008](0008-full-access-no-checks.md) (agents never push unless asked).

## Context

- On 2026-11-30 a helper deleted the MacBook home folder. Work that lived only in local branches was at risk: a land moved
  the base, but nothing left the machine.
- The owner's words: "from now on we push everything on land" and "just add the push rule to our claude setup so we dont
  loose anyhing". Lanes too: a lane's commits are work as well, and they sat on the machine until the land.
- Before this, no tool pushed. 0008 left every push to the owner.

## Decision

1. `land` pushes the base branch to its remote after every land. It never forces the push.
2. After a good base push, `land` deletes the landed lane's remote copy and every other remote `lane/*` copy whose work is
   on the base. It deletes under a lease: a copy someone pushed since is kept. It never deletes a copy whose work is not on the base.
3. A PostToolUse hook, `lane-push`, pushes a lane after a real git commit, rebase, cherry-pick, am, revert or merge (since 2026-12-01: after every Bash call, see below). It
   pushes only a lane with the `cs-lane-base` record (written by a board `start`, `git-tidy lane claim` and `scripts/lane-new.sh` without a base), never a helper branch. It uses `--force-with-lease` and never writes over a
   remote copy this lane never had.
4. A failed push prints one line (`not pushed: <why>`) and never undoes a land or changes its exit code.
5. `git config cs.autoPush` set to `false`, `no` or `off` in any case, `0` (any number equal to 0) or an empty value turns all of it off, in one repository or with `--global`; any other value, or none, leaves it on. The default is on.
6. Any other push still needs the owner.

2026-12-01 (scripts-act): the `lane-push` hook now starts `push-lane` after every Bash call, with no guess about the command; `push-lane` skips a lane tip it already pushed, with no network call.

## Consequences

- Good: a land and each lane commit have a copy on the remote, with no step to remember.
- Good: `git-tidy prune` and `git-tidy lane release` count a pushed lane as found elsewhere, because they read the reflog of every
  ref (`reflog --all`), remote-tracking refs included. A lane whose work is on the remote is no longer "found nowhere else".
- Bad: a lane removed without a land keeps its remote copy only until a later land sees its work on the base, or for good when its
  work never lands.
- Bad: git must push without a prompt (an SSH key in the agent or a credential helper). With no such login every push
  fails, prints `not pushed: <why>`, and the next land tries again.
- Bad: `git-tidy land` does not push. Only `land` does.

Details and every printed line: `home/tools/land/README.md`, "Push after the land".
