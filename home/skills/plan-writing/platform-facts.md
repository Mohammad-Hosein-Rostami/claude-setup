# Platform facts that broke builds before

Each entry is a fact a builder got wrong in a landed piece, with the probe that shows it. lex reads this file before it
relies on how git, the shell, Claude Code or a library behaves, and copies each entry a piece rests on into its `Facts:`
line, so the builder gets it in the brief. An evidence review adds an entry with its probe; an entry goes only when its
probe shows the platform changed (say which version).

## Claude Code

- A subagent's Bash calls do not keep a `cd`: each call starts again in the agent's start folder. Use absolute paths and
  `git -C <dir>`. Probe: `cd /tmp` in one call, `pwd` in the next.
- Each Bash call is a new shell: an export from an earlier call is gone, so `$HOME` and `$TMPDIR` are the real ones again and an
  unset variable expands to nothing. Set scratch variables in the same call that uses them and delete scratch folders by their
  full literal paths. Probe: `export X=1` in one call, then `echo "${X:-unset}"` in the next prints `unset`; on 2026-11-30
  `rm -rf "$HOME" "$TMPDIR"` after such an export hit the real home.
- A Bash call that exits non-zero fires the `PostToolUseFailure` hook event, not `PostToolUse`; a hook that must see
  every call listens to both. Probe: the hooks reference, "PostToolUseFailure input".
- A transcript is JSON lines: a newline inside a message is the two characters `\n`, so a pattern over the raw line never
  sees a line break; parse each line with `JSON.parse` first. Probe: `head -c 400 <transcript>.jsonl`.
- A stop (TaskStop) is written to the stopper's transcript only; the stopped agent's own transcript just ends. A reader
  that decides "running or stopped" from one transcript must also read its parent's. Probe: stop a scratch agent, grep both.
- Lines that several agents append to one store can be out of time order; sort by each record's own time, never trust the
  file order. Probe: `rm -f f; (sleep 0.3; echo 2 >> f) & (t=1; sleep 0.1; echo $t >> f) & wait; cat f` prints 1 before 2
  although 2's writer started first.
- Skills listed in an agent's `skills:` are loaded in full at every start; loading one of them again with the Skill tool
  adds a second copy. Probe: the subagents doc, "Preload skills into subagents".
- A subagent's prompt cache lasts 5 minutes unless its frontmatter sets `experimental: { cacheTtl: 1h }`; a helper resumed
  after a longer gap pays a full cache write. A `subagentPromptCacheTtl` setting or env var overrides the frontmatter, and
  Claude Code ignores `1h` while a subscription is in overage (docs/token-optimization.md, the prompt-cache row). Probe:
  the subagents doc, `cacheTtl`.

## git

- git refuses to delete a branch that a worktree has checked out: remove the worktree (`git worktree remove`) first, then
  the branch. Probe: in a scratch repo, `git worktree add ../w -b t && git branch -D t` exits 1 ("used by worktree"; git 2.54).
- Switching a detached checkout to a branch leaves the commits made on the detached HEAD reachable only from the reflog.
  Before a switch, check `git symbolic-ref -q HEAD` and stop on a detached HEAD with commits of its own. Probe: in a
  scratch repo, commit on a detached HEAD, then `git switch main` warns `you are leaving 1 commit behind` (git 2.54).
- Many git checks print nothing and answer only by exit code (`git merge-base --is-ancestor`, `git diff --quiet`); a
  runbook or report line that uses one prints its own result. Probe: `git merge-base --is-ancestor HEAD HEAD; echo $?`.
- A refused land writes no line to the land ledger; a ledger append that fails leaves a landing that stands but has no
  record. Count a missing record as unknown, never as a pass. Probe: in one Bash call that sets a scratch HOME, land a
  branch that does not exist in a scratch clone, then `ls $HOME/.claude/state/land/` shows no new line.

## Shell and libraries

- zsh stops on a glob that matches nothing (`no matches found`) before the command runs: quote every glob you pass on to
  grep, git or find. Probe: `zsh -c 'echo *.nomatch'`.
- A JSON decoder may match keys without regard to case (Go's `encoding/json` does), so a case-sensitive duplicate-key
  check misses `Name` beside `name`. Probe: the decoder's docs on field matching.
- A library may wrap an error more than once (LangChain wraps the provider's error): walk the whole cause chain, never
  only the first level. Probe: raise the real error in a scratch script and print each cause.
