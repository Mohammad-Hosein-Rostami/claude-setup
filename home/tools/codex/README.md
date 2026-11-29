# codex

Says whether Codex can run now (installed, logged in with ChatGPT, under 90% of every usage window), and runs Codex once with
one fixed command and a prompt template.

The setup's agents use Codex only on a job the owner asked Codex for in chat: the boss then adds `codex: yes` to that job's
briefs, and only those agents call this tool. Without `codex: yes`, or on a machine without a usable Codex, everything works
as before, on Claude alone. Node 22, no dependencies; it needs the `codex` CLI only to say `ready` or to run. Why one tool and not agent
text: [ADR 0025](../../../docs/adr/0025-codex-collaboration.md).

```sh
node ~/.claude/tools/codex/codex.mjs check
```

`check` takes no options. It checks, in this order, and stops at the first failure:

1. Codex is installed: `codex --version` answers within 10 s.
2. Codex is logged in with ChatGPT: the first line of `codex login status` is exactly `Logged in using ChatGPT` (10 s). Any
   other login, an API key included, is not ready: an API key bills per use. The tool never prints that command's text.
3. The usage gate: a live read of the ChatGPT usage of that login from OpenAI's server (`codex app-server`, method
   `account/rateLimits/read`, 20 s). It spends no Codex usage.

Output, one line on stdout:

```text
codex: ready (weekly 50% used, resets Fri 4 Dec 09:30)
codex: not ready (codex not installed)
codex: not ready (not logged in with ChatGPT (run codex login))
codex: not ready (limit: weekly 91% used, stops at 90%, resets Fri 4 Dec 09:30)
```

`ready` names the most-used window. A window is `5-hour` (300 minutes), `weekly` (10080), else `<n>-minute`. The reset time
is local time (`TZ` is honoured).

| Exit code | Meaning |
| --------- | ------- |
| 0 | Codex can run now |
| 1 | not now: the line says why |
| 2 | usage error (`check` takes no argument) |

## run

```sh
node ~/.claude/tools/codex/codex.mjs run --mode <name> --dir <abs> --brief <abs file> [--base <40-hex>] [--tip <40-hex>] \
  [--file <path>]... [--detach]
```

`run` runs Codex once, in the mode's prompt template, and waits for it (at most 60 minutes); with `--detach` it does not wait
([Detached opinions](#detached-opinions)). The options:

- `--mode`: a template in `prompts/` (the modes below).
- `--dir`: the absolute path of the top folder of a git worktree; Codex works there (`-C`).
- `--brief`: the absolute path of a regular file the caller wrote: what Codex reviews or does. Codex reads it itself.
- `--base`, `--tip`: full 40-hex commit shas, for the modes that need them (the change is `git diff <base>..<tip>`).
- `--file`: a path relative to `--dir`, with no `..` part; repeatable.
- `--detach`: start a read-only mode in the background and return at once; a write mode with `--detach` is a usage error.

Every option is checked before anything else runs; a wrong one is a usage error (exit 2) that names it, such as
`no prompt template nope`. Then `run` does the `check` above: not ready is `codex: not run (<why>)`, and Codex does not start.

Codex always runs as `codex exec` with the model `gpt-6.2-sol` at the highest reasoning effort, the template's sandbox, the
prompt on stdin, its JSON events to a file, and without the user's Codex config (`--ignore-user-config`: no MCP servers,
plugins or notify hooks; the ChatGPT login still applies). Its environment has no API key, base URL, `CLAUDE*` or
`ANTHROPIC_*` variable. Codex runs in the tool's process group, so stopping the caller's command stops Codex too; at 60
minutes the tool ends Codex and everything it started.

Output on stdout: `folder: <out>` when Codex started, then one line:

```text
folder: /private/var/folders/xy/T/codex-diff-opinion.Ab12Cd
codex: done /private/var/folders/xy/T/codex-diff-opinion.Ab12Cd/answer.md
codex: not run (limit: weekly 91% used, stops at 90%, resets Fri 4 Dec 09:30)
codex: limit (You've hit your usage limit. Try again at 9:30 AM.)
codex: failed (exit 1): <Codex's last error line>
codex: timeout (60 min)
```

Codex's text in a result line is one line, without control characters, at most 200 characters. `done` needs exit 0 and a
non-empty `answer.md`; an empty answer is `failed`. `limit` is a failure whose error event or stderr line says `usage limit`.

| Exit code | Meaning |
| --------- | ------- |
| 0 | `done`: the answer is in `<out>/answer.md`; for a write mode, `built` ([Write modes](#write-modes)); with `--detach`, the `opinion:` line |
| 1 | `not run`, `limit`, `failed` or `timeout`; for a write mode also `scope`, `important` or `no change` (or a tool error: `codex: failed (tool error): <why>`) |
| 2 | usage error |

The out folder is a new temporary folder per run (`codex-<mode>.XXXXXX` in the OS temp folder), so two runs never share one:
`prompt.md` (the filled template), `events.jsonl`, `stderr.txt` and `answer.md`. The tool does not remove it: the caller
reads `answer.md` from it.

### Modes

| Mode | Sandbox | Needs | Caller | Codex gives |
| ---- | ------- | ----- | ------ | ----------- |
| `plan-opinion` | read-only | | lex-codex | a second opinion on lex's plan or analysis |
| `diff-opinion` | read-only | `--base`, `--tip` | dev-codex | a review of dev's finished change against its brief |
| `qa-opinion` | read-only | `--base`, `--tip` | tess-codex | a second opinion on tess's qa plan for a change |
| `design` | read-only | | lex-codex | an independent design (at most 3 options and a pick) before lex picks one |
| `build` | workspace-write | `--base`, `--file` | dev-codex (started by dev-part) | one part of dev's change, edited in the part's worktree ([Write modes](#write-modes)) |
| `review` | read-only | | tess-codex | a review of a change against its spec, as JSON findings (tess's Codex-first review) |
| `write` | workspace-write | `--base`, `--file` | tess-codex (started by tess-write) | tests for the cases of tess's brief, in tess-write's worktree ([Write modes](#write-modes)) |
| `ship-opinion` | read-only | `--base`, `--tip` | max-codex | a second opinion on max's release readiness review |

Only the four Codex agents (`lex-codex`, `dev-codex`, `tess-codex`, `max-codex`) run this tool, each started by its Claude
helper as the `codex-use` skill's table says; no main agent runs it. Each read-only prompt also asks Codex to list what it
could not check or run.

A template is `prompts/<mode>.md`: line 1 `sandbox: read-only` or `sandbox: workspace-write` (nothing else is accepted), an
optional line `needs: <base tip file>` naming the options the mode cannot do without, a line `---`, then the prompt. The prompt
may use `{{dir}}`, `{{brief}}`, `{{base}}`, `{{tip}}`, `{{files}}` (the `--file` paths, each in backticks) and
`{{claude_home}}` (`$HOME/.claude`); a placeholder with no value is a usage error, so Codex never gets one unfilled.

### Write modes

A template with `sandbox: workspace-write` lets Codex edit files in `--dir` (it cannot write `.git`, so it cannot commit). Such
a mode needs `--base` and at least one `--file`, whatever its `needs:` line says; without them `run` is a usage error. Each
`--file` is one file path: a folder does not cover the files in it.

Before Codex starts, after the `check`, `--dir` must be clean: `git status` lists nothing (untracked files included), else
`codex: not run (dir not clean)`. The tool records HEAD. So every change `git status` lists afterwards is Codex's.

When Codex ends `done`, the tool checks its edits, in this order, and the first check that fails gives the line:

| Check | Line | Exit |
| ----- | ---- | ---- |
| HEAD is still the commit it recorded | `codex: scope (Codex moved HEAD)` | 1 |
| `git status` lists a change | `codex: no change` | 1 |
| every changed path (both names of a rename) is a `--file` path | `codex: scope (outside its files: <paths>)` | 1 |
| no changed path is steering text: `CLAUDE.md`, `AGENTS.md` (also `.local`), anything in `.claude/`, `.codex/` or `.agents/`, this repo's `home/agents/`, `home/skills/`, `home/rules/` and `settings/*.json` | `codex: important (steering text: <paths>)` | 1 |
| the risk tool on the change from `--base` to the worktree prints `risk: none` (`risk.mjs --base <base> --repo <dir>`) | `codex: important (<the risk line>)` | 1 |
| all passed | `codex: built <n> files: <paths>` | 0 |

A risk class, `large` (more than 400 lines) included, or `risk: unknown` is `important`, never `built`. Paths are shown
without control characters, at most 300 characters. A write run that ends `limit`, `failed` or `timeout` is not checked.

The tool never stages, commits or discards anything. On `built` the caller reads and commits the listed files; on exit 1 it
discards every change `git status` lists in `--dir` (all of them are Codex's, since the dir was clean) and builds the part
itself. `git status` does not list ignored files, so the checks do not see a file Codex writes that git ignores.

### Detached opinions

A Codex opinion takes some 7 to 15 minutes. With `--detach` the caller does not wait for it: `run` checks the options and
readiness as above, prepares the opinion in its own folder, starts Codex in a background process and prints, within seconds:

```text
opinion: /Users/me/.claude/state/codex/opinions/3f2a9c0d1e4b5a67/20261129T081500Z-diff-opinion-a1b2c3
```

or `codex: not run (<why>)` (exit 1; nothing is left behind). Only a read-only mode runs detached. Stopping the caller does
not stop the opinion; its 60-minute deadline does. tess's second-opinion helper reads it in a later round.

The folder is `~/.claude/state/codex/opinions/<repository key>/<UTC start>-<mode>-<6 hex>/` (private, 0700; the key is the
land ledger's, so every worktree of one repository shares it). It holds:

| File | What it is |
| ---- | ---------- |
| `meta.json` | `mode`, `branch` (null for a detached HEAD), `tip`, `base` (or null), `started`, `used` (the usage percent at the check), `commonDir` (the repository's git folder) |
| `brief.md` | a copy of `--brief` |
| `tree/` | the snapshot: a shared clone of the repository at the tip (`git clone --shared`, no object copy), so a land that removes the caller's worktree does not disturb Codex; removed when the run ends |
| `prompt.md`, `events.jsonl`, `stderr.txt`, `answer.md` | as in a run that waits |
| `child.log` | the background process's own output |
| `result.txt` | the result line (`codex: done ...`, `codex: limit (...)`, ...), written last |
| `claimed` | the time tess's second-opinion claimed it |

Without `--tip` the snapshot is the HEAD of `--dir`. The run's runs-log line names the repository by its git folder, so its
`head` is the HEAD of the repository's main checkout at the end of the run, not the tip.

List and claim the opinions of a repository:

```sh
node ~/.claude/tools/codex/codex.mjs opinions --repo <abs>
node ~/.claude/tools/codex/codex.mjs opinions --repo <abs> --claim <folder>
```

`opinions` prints one line per opinion not yet claimed by tess's second-opinion, oldest first, or `opinions: none`:

```text
opinion: running not landed lane/cx-9 /Users/me/.claude/state/codex/opinions/3f2a9c0d1e4b5a67/20261129T081500Z-diff-opinion-a1b2c3
opinion: done landed lane/cx-8 /Users/me/.claude/state/codex/opinions/3f2a9c0d1e4b5a67/20261128T221000Z-diff-opinion-d4e5f6
```

| State | Meaning |
| ----- | ------- |
| `running` | no result yet, started less than 75 minutes ago |
| `done` | `answer.md` holds Codex's answer |
| `limit`, `failed`, `timeout`, `not-run` | Codex gave no answer; the word is the result line's |
| `lost` | no result 75 minutes after the start: the process died (a kill, a sleep, a reboot) |
| `broken` | `meta.json` or `result.txt` is missing a field or does not parse |

`landed` means the land ledger has a landing of the opinion's branch after its start; an opinion on a detached HEAD is never
`landed`.

`--claim <folder>` takes one opinion, so no later list shows it; of two claims at once, one wins:

| Line | Exit |
| ---- | ---- |
| `claimed <folder>/answer.md` | 0 |
| `claimed <folder> (<state>: no answer)` | 0 |
| `already claimed` | 1 |
| `not finished` (still `running`) | 1 |
| `not an opinion of this repo` | 1 |

Each `opinions` call first removes the opinions started more than 14 days ago, claimed or not. It lists, claims and removes
only real folders with an opinion name directly in the repository's key folder; anything else there is left alone. A tool
error (a folder that is not this user's, a file it cannot read) is `opinions: failed (tool error): <why>`, exit 1; a `--repo`
that is not in a git repository is a usage error (exit 2).

### Runs log

Each run that passed the option checks adds one JSON line to `~/.claude/state/codex/runs-<YYYY-MM>.jsonl` (the UTC month), a
`not run` included:

| Field | Value |
| ----- | ----- |
| `t` | the ISO time the line was written |
| `mode` | the `--mode` |
| `outcome` | `done`, `limit`, `failed`, `timeout` or `not-run`; for a write mode `built`, `scope`, `important` or `no-change` in place of `done` |
| `seconds` | Codex's wall time (0 when it did not start) |
| `used` | the percent of the most-used usage window at the check, or `null` when it was not read |
| `head` | the HEAD sha of `--dir`, or `null` |
| `repo` | the repository key of `--dir` (as the land ledger's), or `null` |

The folder is made private (0700) when missing, and the file never grows past 1 MB a month. A line that cannot be written is
one stderr line, and the run's result and exit code stand. A reader skips a line that does not parse (a crash can tear one).

## The stop line

Past the plan's limit, ChatGPT draws on the account's credits automatically, and there is no switch to turn that off. So the
tool stops at 90% of any usage window (`STOP_AT_PERCENT` in `lib/limits.mjs`): a Codex run moves a weekly window by about 0.15
points, so a run started under the line ends far below the limit.

The gate fails closed. It says `ready` only when OpenAI's answer has `ordinaryUsageAllowed: true`, no spend control reached,
no limit reached, at least one usage window, and a numeric `usedPercent` under 90 in every window (a window whose reset time
has passed counts as 0%). Every other answer is `not ready`:

| Reason | What happened |
| ------ | ------------- |
| `codex --version did not answer within 10 s` | the binary hangs; the same for `codex login status` |
| `OpenAI reports included usage not allowed` | the plan's included usage is used up or blocked |
| `OpenAI did not say whether included usage is allowed` | the answer has no `ordinaryUsageAllowed` |
| `spend control reached` | the account's spend control stops use |
| `OpenAI reports a reached limit (<kind>)` | the answer names a reached limit |
| `no usage window reported` | the plan reports no window (an unlimited or enterprise plan): Codex is not used there |
| `usage read failed: <first line of the error>` | the app-server failed, timed out, or sent an answer of another shape |

Run `codex login` to log in; a limit clears at its reset time.

## Files

- `codex.mjs`: the command line, and the checks of the `run` options.
- `lib/run.mjs`: one run: the fixed command, the deadline and the result line (`runCodex`, `runInFolder` for a detached
  opinion, `preparePrompt`, `CODEX_MODEL`, `RUN_DEADLINE_MS`).
- `lib/detach.mjs`: `run --detach`: the opinion folder, the snapshot and the background process (`startDetached`).
- `lib/opinions.mjs`: the opinions folder: its layout, the list, the claim and the 14-day removal (`listOpinions`,
  `claimOpinion`, `preparedOpinion`).
- `lib/templates.mjs`: the prompt templates (`loadTemplate`, `fillTemplate`, `UsageError`).
- `lib/after-write.mjs`: the checks of a write mode (`checkWrite`, `changedPaths`, `headOf`, `WRITE_NEEDS`).
- `lib/runs-log.mjs`: the runs log (`logRun`).
- `prompts/<mode>.md`: one prompt template per mode.
- `lib/check.mjs`: the three checks and the line (`readiness`, `checkLine`).
- `lib/limits.mjs`: the usage read and the gate (`readUsage`, `limitVerdict`, `STOP_AT_PERCENT`).
- `lib/launch.mjs`: how `codex` is started (`codex.cmd` through a shell on Windows) and its environment: no `OPENAI_API_KEY`,
  `CODEX_API_KEY`, `OPENAI_BASE_URL`, `CLAUDE*` or `ANTHROPIC_*` variables.

`check` writes no file; `run` writes only its out folder (with `--detach`, its opinion folder) and its runs-log line (in a
write mode Codex itself edits `--dir`); `opinions` writes only a `claimed` file and removes old opinion folders.
Each `codex` child has a deadline that ends its whole process tree, and the app-server is ended as soon as it has answered.
