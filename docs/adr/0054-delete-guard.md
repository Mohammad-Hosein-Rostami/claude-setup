# 0054: delete guard

- Status: accepted. Date: 2026-12-01 (the owner).
- Supersedes in part: [0008](0008-full-access-no-checks.md) (no hook blocks a call).

## Context

- On 2026-11-30 an agent exported `HOME` and `TMPDIR` to scratch folders in one Bash call, then ran `rm -rf "$HOME" "$TMPDIR"` in
  a later call. Each Bash call starts a new shell, so the exports were gone and the command aimed at the real home and temp
  folder. Full access (bypass mode) and the `rm` waiver meant nothing asked.
- The owner's words: "dont strict them its ok but only fix it so that somthing like this wont happen again but dont strict it
  make it smarter instead". For Claude Code's own `rm` prompt: "Keep it off".

## Decision

1. A PreToolUse hook, `delete-guard.mjs` (Bash and Monitor), refuses only the dangerous class. It resolves the real target of each
   delete instead of matching command shapes. The class:
   - your home folder, a top-level entry of it, or a folder that holds it. A target equal to the HOME the session runs with
     (`~` or `$HOME` when the same command does not set it) counts as your home even when that HOME is not the real one, unless
     that HOME is the root folder or a temp root, which names no home of its own;
   - a temp root, Claude's scratch root (`<temp root>/claude-<digits>`) and its project folders (names that start with `-`).
     Other folders inside the scratch root are free;
   - `~/.claude` and its entries;
   - the lane pool of a repository;
   - a whole project, or its `.git`;
   - a variable an earlier Bash call set. It refuses a delete of a variable an earlier Bash call set, since each call starts a new
     shell.

   On macOS and Windows path names are compared without case (`/Private/tmp/Claude-501` is Claude's scratch root). The rules that
   free a folder inside a temp root still compare exact names on macOS, so a case-sensitive volume is never protected less.
   Globs are matched as bash matches them, bracket classes such as `[[:alpha:]]` included.

   Emptying a home folder or a cache, or cleaning it by age (`rm -rf ~/.cache/*`, `find ~/.cache -mtime +30 -delete`), is refused
   on purpose (owner, 2026-12-01). The owner cleans home folders and caches by hand or names exactly what to remove, and the refusal
   says so.
2. A refusal is a deny with a `delete guard:` reason that says the safe way to write the delete. The hook never asks: an ask on a
   removal would turn the `rm` waiver off.
3. A node `--require` preload, `node-delete-guard.cjs`, loaded through `env.NODE_OPTIONS`, refuses the same class for recursive
   `fs.rm`, `fs.rmSync` and `rmdir` in the node processes Claude starts. It does not protect `~/.claude/<entry>`: uninstall and
   `links.mjs` delete there. The hook does.
   The preload also refuses the same home places for the `HOME` the node process runs with unless that `HOME` is the root
   folder, a temp root or inside a temp root (a scratch `HOME` stays free, and a `HOME` of `/` or `/tmp`
   names no home of its own).
4. The hook never blocks a call by failing: an error while judging, the 4 s stdin deadline or input over 1 MiB allows the call
   with no output. The settings entry has no `onFailure`: in Claude Code 2.1.332 `onFailure: "block"` turns a missing script, a
   crash or the 10 s timeout into a block of every Bash and Monitor call, with no Bash left to repair it. Nesting deeper than 3
   (`sh -c`, `eval`, `env -S`, `$(..)`) counts as an unknown target, refused only when the delete is recursive. A text with `$(`
   open more than 64 deep at once is found by one pass before parsing and counts the same.
5. What the hook reads now: `rm`, `unlink`, `mv`; the wrappers `sudo`, `env`, `command`, `builtin`, `exec`, `nohup`, `time`,
   `nice`, `timeout`, `ionice`, `setsid`, `chrt`, `taskset`, `stdbuf` and `/bin/rm`, with their option values glued or apart
   (`sudo -uroot`, `timeout --signal KILL 5`) and `NAME=value` words after `sudo` or `env` (option lists from the sudo.ws
   manual and the man7.org pages); nested `sh`, `bash`, `zsh` and `dash` with `-c`; `eval` of literal words; the text of `env -S`
   (`--split-string`), read as env's own words one nested level deeper like `sh -c`. It also reads find -delete and the command
   each find -exec, -execdir, -ok and -okdir runs, rsync --delete, git clean -ff, xargs rm, trap, ssh, shell scripts run by
   name, function bodies and text fed to a shell. For the targets it follows values set earlier in the same command,
   `$(mktemp ...)` (free, unless the path climbs out of it with `..`) and `cd`. A prefilter looks for a delete word (`rm`,
   `unlink`, `mv` and the like) before any parsing; it reads the command twice, the second time with quotes and backslashes
   stripped, so `"r"m` and `r\m` are judged too. How the added forms are judged:
   - `find` with no name or path test, with `-L` or `-follow`, or with a name or path test that can match `.git` or everything,
     judges each start folder as a recursive delete. Any other name or path test is free.
   - The command a `find -exec`, `-execdir`, `-ok` or `-okdir` runs (ended by `;`, or by `+` after `{}`) is judged like any command,
     one nested level deeper, with `{}` as a fresh path (the start-folder rule above judges where the matches lie). `-execdir` and
     `-okdir` run it in a folder the guard cannot place, so a relative recursive target there is refused.
   - `rsync --delete` judges the destination's contents; `--remove-source-files` judges the source's contents.
   - `git clean` with double force (`-ff`) is refused outside a temp root. One `-f` is free.
   - `xargs rm` judges the targets written after `rm`; what xargs adds is free without `-r`. `xargs rm -r` fed by `find` is
     judged as that `find` is: free when its name or path test narrows what it prints, else the start folder's contents. Any
     other `xargs rm -r` is refused, since the guard cannot tell what it deletes.
   - `ssh`'s remote command is judged by its words only: no files are read, and `~` is a home.
   - A script run by name (`bash`, `sh`, `zsh` or `dash` with a file, `source`, `.`, or a path with a shell shebang line) is
     read, at most 256 KiB, and judged like nested text, at most 3 levels deep. A script that cannot be read (missing, not a
     plain file, too big) is not judged.
   - A `trap` text is judged with the names and folder its shell holds at the end of the command, since a trap runs at exit
     (`trap 'rm -rf "$Y"' EXIT; Y=$(mktemp -d)` is judged with the `Y` set last). A function body (`function f { .. }`,
     `f() { .. }`) is judged where it is defined, called or not.
   - A heredoc, a here-string (`bash <<< '..'`), a file fed by `<` (`bash < x.sh`) and the text an `echo` or `printf` pipes into a
     shell (`echo 'rm -rf ~' | bash`) are judged as that shell's commands. A heredoc written by `cat` or `tee` to a file the same
     command then runs is judged too.
6. Without `-r`, and for `mv`, a top-level home file or an entry of `~/.claude` that is not a folder is refused only when its
   path came through `~`, `$HOME`, a variable, a glob or `cd ~`. A fully written-out path is allowed, and the refusal says so. A
   `mv` whose source the guard cannot place (`"$1"`, a script argument) is allowed; a variable an earlier Bash call set is still
   refused.

## Options rejected

- A fixed blocklist of command shapes: it misses `sh -c`, scripts and variables, and it blocks normal deletes.
- A sandbox or a prompt: the owner keeps full access and the waiver off.

## Consequences

- Good: the incident cannot repeat, and ordinary deletes and an agent's own scratch folders run with no prompt as before.
- Bad: the guard adds one node start, about 40 ms, to each Bash call. A prefilter skips the parsing of most commands.
- Bad: a command that sets its own `NODE_OPTIONS` (a project script, `cross-env`) replaces the preload, so that node process
  runs unguarded.
- Bad: Python, Ruby and other runtimes are not guarded, and neither is the PowerShell tool. Heredoc data is not judged unless it
  is fed to a shell.
- Bad: an uninstall of a top-level `~/.claude-backup-*` started from an agent's Bash is refused (a top-level home entry). The
  owner runs it.
- Known gaps (owner, 2026-12-01): the guard does not see
  - a delete word built at run time: `$'\x72m'`, `x=rm; $x`, `r${x}m`, `r$(:)m`, `r\<newline>m`, or an option built at run
    time (`env -$X '..'`);
  - escaped nested backticks;
  - process substitution (`bash <(..)`);
  - downloaded text piped to a shell (`curl .. | bash`);
  - a script with no shebang line run by path, a script named by a glob or a loop, or one over 256 KiB;
  - a `find` start point that is a symbolic link;
  - a `printf` format filled from its arguments (`printf 'rm -rf %s\n' ~ | sh`);
  - a file piped to a shell through `cat` (`cat x.sh | bash`), or text that passes more than one `|` before the shell;
  - Python, Ruby, other runtimes and the PowerShell tool (the bullet above).

Where it is described: `home/hooks/README.md`, `home/hooks/lib/README.md` and `settings/README.md` (the `hooks` and
`env.NODE_OPTIONS` rows).
