# home/hooks/lib

Helper modules for the hooks in `home/hooks/` (one folder up). A hook script reads the event, calls these helpers and
prints the answer. They hold the rules, so a rule can be tested without starting a hook. Plain Node 22 ES modules, no
dependencies, except the two `.cjs` files, `delete-targets.cjs` and `node-delete-guard.cjs`: `node-delete-guard.cjs` is loaded by
`--require` through `NODE_OPTIONS`, which takes CommonJS on every Node 22 release. Each file starts with a comment that lists its exports.

## What is here

Notes and per-session state:
- `notify-note.mjs`: the texts and terminal sequences of `notify.mjs` and the effective channel; every note text drops control,
  format (bidi overrides and isolates, zero-width) and line-separator characters (`UNSAFE_TEXT`).
- `session-store.mjs`: small per-session files (the board files and others). It checks the folder and file
  with lstat, never follows a link or waits on a FIFO, and cleans up only its own old files.
- `session-lock.mjs`: `withSessionLock` makes hooks that record at the same moment take turns, so none drops another's record
  (built on `session-store.mjs`). The lock holds `<pid> <random token>` and is removed only by the run that holds it; a lock is
  taken over only when its pid is gone (or it has no token) and it is over 0.5 s old, or it is over 5 s old. One waiter at a time
  takes a lock over, behind an O_EXCL `<lock>.break` file (a waiter that cannot create it treats the lock as busy; a stale `.break`
  file is removed by the next waiter); the lock is renamed aside only while it is still the stale one, and a different file is
  linked back. If the stale lock's holder releases in that instant and two callers take the name, the moved lock is deleted: a lock
  is not guaranteed to survive a take-over. A caller may name the lock file (`lockFile`).
- `plain-file.mjs`: the one safe open (no waiting, no link followed, regular files only, no append to a hard-linked file, a size cap) for the session transcript and the other files the hooks and tools read or append.

Other hooks:
- `diagnostics.mjs`: used by `post-edit.mjs` (parses a failed format run into `file:line RULE-ID message` lines). `format-trust.mjs`: used by `post-edit.mjs` (whether a project's `format` script may run: `CLAUDE_POST_EDIT_TRUST_FORMAT=1` for the project, else only one plain call of a known formatter, as its binary). `hook-temp-root.mjs`: the per-user hook temp root (`tempRoot`, `checkedTempRoot`) that `team-switch.mjs` keeps its notice markers in.
- `gated-folder.mjs`: the folder a hook looks at (the session's own worktree, never a folder it only cd'd into) and the hardened git calls that read it, the discovery ones time-bound; used by `git-tidy-gate.mjs` and `project-merge.mjs` (also `namesFilterProgram`, `readHead`).
- `lane-home.mjs`: where git-tidy keeps a repository's lane folders (`~/.cs-lanes/<name>-<8 hex>`, or `<parent>/.cs-lanes/...` on another volume); used by git-tidy's lane pool and by `format-trust.mjs`.
- `new-file-size.mjs`: the size limit for new files (5 MB) and `namesPath`, the brief test that lets a named file through; used by `git-tidy land`.
- `tidy-check-child.mjs`, `tidy-gate-notes.mjs`: for `git-tidy-gate.mjs`: the `git-tidy check` child and its slim verdict, and the session-start text naming every unlanded branch with its kinds.
- `agent-brief.mjs`: shared reads (`readFileHead`, the nearest git root and its git folder without running git).
- `tidy-gate-store.mjs`: the per-session state file of `git-tidy-gate.mjs` (the check verdict per repo and fingerprint).
- `writer-agents.mjs`: which agent types write files (agent files' `tools:` line, `WRITER_TYPES`, `READ_ONLY_TYPES`); used by
  `gated-folder.mjs` and the board.
- `project-agents.mjs`: the project-agents line of the `project-merge.mjs` lead note (it also runs as a command; it never tells the lead to edit a project agent file). The project-agents note is built from six parts, each of which cites what it read in the Claude Code bundle: `agent-folders.mjs` (the `.claude/agents` folders Claude Code loads: from the session folder up to the git root, never the home folder), `agent-file-walk.mjs` (their entries, subfolders included, under fixed limits and never through a link or a hard link), `agent-frontmatter.mjs` (an agent file's frontmatter found by Claude Code's own rules, then read exactly when it is in a strict plain subset of YAML and called "not plain" otherwise), `project-agents-text.mjs` (the wording and the 1000-character cap), `project-agents-timed.mjs` (runs the note in a child process with at most 2 s, less when the hook's 4 s budget has less left, for the project-merge hook, so a hostile folder can cost the session only this note, which then reads "not checked") and `shown-name.mjs` (how a file name or path from a repository or a transcript is shown: plain, or quoted with everything outside printable ASCII escaped).
- `project-note-key.mjs`, `project-setup-scan.mjs`, `project-setup-files.mjs`, `project-merge-text.mjs`: the parts of the note `project-merge.mjs` prints. `project-note-key.mjs` finds the repo key (the `remote.origin.url` name with scheme, userinfo, host, port, `.git` and `_git` removed, as `<seg-2>-<seg-1>` then `<seg-1>`; else the main checkout's folder name, found from `git rev-parse --git-common-dir` so a worktree maps to it; without git the highest folder below HOME holding `.svn`, else the folder name) and reads the notes by it (regular files with one name only, at most 8 KiB each; a git failure in a repository gives no key, never a guessed one). `project-setup-scan.mjs` reads the project's AI files without following any link (each link it meets is named under "Not checked"), under entry, depth, size and time limits, and keeps values only for the model, effort, permission mode, `disableAllHooks` and our check switches (every other setting and env value by its key alone); it also exports `teamSetEnv` (env keys the committed settings set and the local file does not; every key is read, not only the first 200 the note shows). `project-setup-files.mjs` holds the scan's folder walk (root down to the session folder), its JSON read and the instruction, rules, skills and agents parts; `project-setup-scan.mjs` imports it, never the other way.
- `team-switch.mjs`: our switches (`CLAUDE_POST_EDIT_SKIP`, `CLAUDE_POST_EDIT_TRUST_FORMAT`) as a hook may honour them: one set only by a project's committed `.claude/settings.json` (not by `.claude/settings.local.json` or the shell alone), or met with an unreadable settings file, is ignored with a one-line warning and the check runs (owner R22-Q3: the stricter rule applies). The project folders are `CLAUDE_PROJECT_DIR` plus the folders the hook knows, never the home folder (its settings are the user's own). Used by `post-edit.mjs`. `project-merge-text.mjs` is the wording and the 6,000-character cap; every repository name goes through `shown-name.mjs`.

Delete guard:
- `delete-targets.cjs`: `protectedReason(path)` says why a path is a protected place (the root folder, your home folder or a folder that holds it, a top-level entry of your home folder, a repository's lane pool folder, a temp root, Claude's scratch root (`<temp root>/claude-<uid>`) or one of its project folders (a name that starts with `-`), a `.git` folder), or `null`. Its strict mode adds more places for the Bash delete-guard hook. It ignores case on macOS and Windows when deciding what to protect. `isRootOrTempRoot(path)` says whether a path is the root folder or a temp root itself.
- `delete-commands.mjs`: walks the commands of one Bash command for `delete-guard.mjs` and reads `rm`, `unlink`, `mv`, wrappers such as `sudo`, `env` and `timeout` (through `delete-wrappers.mjs`), `sh -c`, `eval` and the text of `env -S`. `find`, `rsync`, `git clean` and `xargs` are read by `delete-tools.mjs`; `trap`, `ssh`, scripts run by name, function bodies and text fed to a shell by `delete-nested.mjs`. It resolves each target's real path and asks `delete-targets.cjs` whether that place is protected.
- `delete-wrappers.mjs`: the command wrappers (`sudo`, `env`, `nice`, `timeout`, `ionice`, `setsid`, `chrt`, `taskset`, `stdbuf` and the like): `commandStart(words, start)` skips them and their own words to the command they run, or stops at an `env` with `-S` (its text is the command: `judgeSplitString` and `splitStringText` read it, and `delete-commands.mjs` judges it), for `delete-commands.mjs` and `delete-find.mjs`.
- `delete-ops.mjs`: reads the words of `rm`, `unlink` and `mv` (which are targets, whether the delete is recursive) and judges each target, for `delete-commands.mjs`, `delete-tools.mjs` and `delete-find.mjs`.
- `delete-tools.mjs`: judges `rsync --delete` and `--remove-source-files`, `git clean` with double force and `xargs rm` (also behind wrappers such as `sudo`) by the rules `rm` has, and sends `find` to `delete-find.mjs`.
- `delete-find.mjs`: judges `find -delete` and the command each `-exec`, `-execdir`, `-ok` and `-okdir` runs (as a command one level deeper, `{}` a fresh path) by the rules `rm` has, for `delete-tools.mjs`; a `find` narrowed by a name or path test that cannot match `.git` is free.
- `delete-nested.mjs`: judges `trap` text (after the whole command, with the names held at its end), the remote words of `ssh` (by their text only, no files read), shell scripts run by name (read up to 256 KiB, at most 16 per command, 3 levels deep) and text fed to a shell (a heredoc, a here-string, a `<` file, or what `echo`, `printf` or `cat` pipes), or a heredoc written by `cat` or `tee` to a script the same command runs. Function bodies are judged by `delete-commands.mjs` where they are defined.
- `delete-heredocs.mjs`: the heredoc scan of `shell-lexer.mjs`: the delimiter after `<<` and the body up to its terminator line. `shell-lexer.mjs` exports `heredocs(text)` from it.
- `delete-values.mjs`: resolves one raw word of a command to the values it can have, for `delete-commands.mjs` and the files it calls: literal text, earlier assignments, `$(mktemp ..)` (free unless the path climbs out of it with `..`; `isUnderFresh` tells), `$(pwd)`, `$(git rev-parse --show-toplevel)`, `${X:-word}`, `~` and `$HOME`; anything else is an unknown part. It holds the markers and constants the other `delete-*.mjs` files share and imports none of them.
- `delete-places.mjs`: judges one resolved target for `delete-commands.mjs` and the files it calls: it matches globs against the folder's names (with bash's bracket classes such as `[[:alpha:]]`), resolves real paths, asks `delete-targets.cjs` whether the place is protected, and builds the refusal text. A session HOME that is the root folder or a temp root is not a home. It imports `delete-values.mjs`.
- `shell-lexer.mjs`, `shell-words.mjs`, `segment-marks.mjs`, `ansi-c.mjs`, `braces.mjs`: a pure shell lexer for `delete-commands.mjs`: it splits a command into segments of raw words, decodes `$'..'`, expands braces and finds heredocs. It never evaluates text. Restored from the old command guard.
- `node-delete-guard.cjs`: the preload that `env.NODE_OPTIONS` in `settings/base.json` loads into every node process Claude starts. A recursive delete of a protected place throws `EPERM` (`delete guard: refused a recursive delete of <path>: <reason>.`); other deletes run as before. The preload protects the process's absolute `HOME`, folders that hold it, its top-level entries and its lane pools unless `HOME` is the root folder, a temp root or inside one. It never throws or prints while loading.

## Test

Tests live in `tests/` (one folder up from `home/`, at the repo root). Run all of them:

    node --test tests/*.test.mjs

Never run a bare `node --test`. One file at a time works too, for example `node --test tests/post-edit.test.mjs`.

## Watch out for

- `docs/how-it-works.md` explains how a prompt reaches these hooks.
- Never rename or remove `node-delete-guard.cjs` without changing `env.NODE_OPTIONS` in `settings/base.json` in the same commit: a `--require` file that is missing stops every node start.
