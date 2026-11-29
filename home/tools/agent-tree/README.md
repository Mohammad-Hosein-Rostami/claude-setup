# agent-tree

Copies each agent's briefs, messages, reports, decisions and token use from Claude Code's transcripts into a store kept for good.

Claude Code writes one transcript per agent and deletes it after 30 days (`cleanupPeriodDays`). `agent-tree sync` copies the facts
that matter out of each transcript into that agent's own store file, so the history of who started whom, what they said and how it
ended outlives the cleanup. Node 22, no dependencies. Why this design: [ADR 0032](../../../docs/adr/0032-agent-tree.md).

## The sync command

```sh
node ~/.claude/tools/agent-tree/agent-tree.mjs sync [--session <id> | --all] [--since <ISO>] [--budget-ms <n>] [--skip-temp] [--projects <dir>] [--state-dir <dir>]
```

| Flag | What it does | Default |
| ---- | ------------ | ------- |
| `--session <id>` | syncs one session: its main transcript and every agent transcript under it | `CLAUDE_CODE_SESSION_ID` |
| `--all` | syncs every session of every project folder (run it once to import the past) | off |
| `--since <ISO>` | with `--all`: only sessions whose transcript or newest agent transcript changed at or after that time | all |
| `--budget-ms <n>` | no new pass starts after `n` ms; the rest waits for the next run | 20000 for one session; no limit with `--all` |
| `--skip-temp` | skips a session whose project folder is a temp one (its name starts with `-private-var-folders-`, `-private-tmp-` or `-tmp-`); `--all` always skips those | off |
| `--projects <dir>` | where the transcripts are | `$CLAUDE_CONFIG_DIR/projects` when set, else `~/.claude/projects` |
| `--state-dir <dir>` | the store root | `~/.claude/state/agent-tree/v1` |

It prints one line on stdout and exits:

| Result | Output | Exit |
| ------ | ------ | ---- |
| synced | `synced <n> events from <f> files in <s> sessions` | 0 |
| synced, budget used up | `synced <n> events from <f> files in <s> sessions (more left: run again)` | 0 |
| `--skip-temp` and a temp project | `agent-tree: skipped (a temp project)`; nothing is written | 0 |
| a problem | `agent-tree: <problem>` on stderr, after the counts line when anything was synced | 1 |
| usage | `usage: agent-tree.mjs sync [--session <id> \| --all] [--since <ISO>] [--budget-ms <n>] [--skip-temp] [--projects <dir>] [--state-dir <dir>]` on stderr | 2 |

`<f>` counts the transcripts whose cursor moved; `<s>` counts the sessions synced without a problem. The problems:

- `no transcript for session <id>`: no `<id>.jsonl` in any project folder. Check the id, or pass `--projects`.
- `store unusable: <path>`: that store folder is a link, a file or another user's. Nothing is written in it; move it away and
  run again.
- `cursor write failed for session <id>`: the events were stored, but not how far they were read; the next run reads them again.
- `append failed for session <id>`: an events file could not be written (a link, a FIFO, a full disk); its cursor stays, so the
  next run tries the same lines again.
- `sync failed for session <id>: <error code>`: a transcript or folder could not be read (`EACCES`, `EIO` ...).
- `<n> of <m> sessions failed: <first problem>`: with `--all`, one session's problem does not stop the others.

Usage (exit 2) covers: no `--session` and no `CLAUDE_CODE_SESSION_ID` without `--all`, an id that is not 1-100 letters, digits,
`-` or `_`, `--session` with `--all`, `--since` without `--all`, a time that is not ISO, a `--budget-ms` that is not a positive whole
number, and an unknown flag or command. The output names ids, counts and paths only, never transcript text.

Run it as often as you like: a second run with nothing new prints `synced 0 events`, and two runs at once store each event once.

## The store

```text
~/.claude/state/agent-tree/v1/          the root (or --state-dir)
  last-sync.json                        the last run: { at, ok, problem, sessions, events, ms }
  <key>/                                one folder per project
    <session>.json                      the cursors: how far each transcript of the session was read
    <session>.lock                      the session's lock
    <session>/
      main.jsonl                        the events of the session's own transcript
      <agent id>.jsonl                  the events of one agent's transcript
```

- `<key>` is the project folder's name under `projects/` when it is 1-100 letters, digits, `-` or `_`, else `p-` and the first
  16 hex characters of its SHA-256.
- The sources: `<projects>/<project>/<session>.jsonl` (author `main`) and
  `<projects>/<project>/<session>/subagents/agent-<id>.jsonl` (author `<id>`: 1-40 letters or digits, not `main`), with its
  `agent-<id>.meta.json`. Other files in `subagents/` are not read.
- The cursors file: `{ v: 1, files: { <author>: { ino, offset, lastMessageId } }, cwd, firstAt, lastAt }`. `lastMessageId` makes a
  reply that spans two passes count its tokens once.
- `last-sync.json` is written once, at the end of each run (`ok: false` after a problem); a skipped temp project writes none.
- Each store file is filled only from its own transcript, and only by `sync`.

A sync runs in passes:

1. Read the cursors file, without the lock.
2. List the session's transcripts, `main` first, then the agents by id. Skip a file whose inode and size match its cursor.
3. Read at most 100 files with new bytes, each up to 4 MiB of whole lines from its cursor. A line still being written waits for the
   next pass. Turn the lines into events; no lock is held yet.
4. Take the session's lock and read the cursors again. For each file whose cursor has not changed since step 1, append its events to
   `<author>.jsonl` and move its cursor. A file another pass moved meanwhile is left to that pass.
5. Write the cursors and release the lock. Start again while bytes are left and the budget allows.

Event ids are deterministic, so whatever goes wrong, a repeat stores the same ids again rather than new ones:

- A crash after an append and before the cursor write: the next pass appends the same events again.
- A crash in the middle of an append leaves a torn last line. Readers skip a line that does not parse, and the next append starts a
  new line first.
- A transcript that shrank or has a new inode is read again from the start.
- The lock busy for a second: that run drops the pass's events and stops with `more left`; the next run reads them again.

Readers dedupe by `id`: the last line of an id wins, at the place of its first line.

## The events

One JSON object per line. Every event starts with `v: 1, id, at, author, kind`. `at` is the record's timestamp, else the last one
seen. `author` is `main` or the agent id.

| Kind | From | Fields |
| ---- | ---- | ------ |
| `self` | the first record of a transcript | agent: `agentType, description, spawnDepth, parentAgentId, toolUseId, model, effort, isFork` (from its meta; missing ones left out), `cwd`, `brief`; `main`: `cwd, entrypoint, version` |
| `start` | an Agent or Task call | `toolUseId, childType` (`general-purpose` when none), `description, model, effort, background, isolation, brief` |
| `started` | that call's result | `toolUseId, childId, status, resolvedModel`, or `error` (its first 300 characters) when it failed |
| `send` | a SendMessage call | `toolUseId, to, summary, text` |
| `sent` | its result | `toolUseId`, `outcome`: `queued`, `resumed` or `error` |
| `receive` | a message from the main session or another agent | `from` (`main` or the sender's id), `via`: `queued` or `resume`, `text` |
| `owner` | a message you typed | `via`: `typed` or `queued`, `text` |
| `notice` | a task notification about a child | `childId, toolUseId, status, interim` (its summary says the child waits on its own background work; never the result text) |
| `stop` | a TaskStop call on an agent | `toolUseId, childId` |
| `stopped` | its result | `toolUseId, ok` |
| `decision` | a line `tree: <agent id> accept\|send-back\|take-over\|drop: <why>` in a manager's text | `childId, verdict, why` |
| `report` | a reply that ends the turn with no tool call and holds text | `text` |
| `usage` | one per transcript per pass, last | `calls, input, cacheWrite, cacheRead, output, models` (`{ <model>: calls }`), `efforts` (`{ <effort>: calls }`), `firstAt, lastAt, lines, unknown, unparsed` |

The id is `<author>:<line offset>:<block index>:<kind>`, with `:<n>` (the line in the block, from 0) added for a `decision`.
`receive`, `owner`, `notice` and `report` use block index 0; `self` is `<author>:self`; `usage` is `<author>:usage:<start offset>`.
`usage` counts each reply once. A call's effort is the record's own, else the agent's meta effort, else `unknown`.

## The caps

| Cap | Size | What happens over it |
| --- | ---- | -------------------- |
| `TEXT_MAX_BYTES` | 16 KiB | a text field (`brief, description, summary, text, why, error`) is cut at a character boundary, with `<field>Bytes` (its full size) and `<field>Cut: true` |
| the fallback | 1 KiB | an event still over `EVENT_MAX_BYTES` has each text field cut to 1 KiB; still over, it is dropped and counted in `unknown` |
| `EVENT_MAX_BYTES` | 64 KiB | an event line is never written, and the reader skips one; both measure the UTF-8 bytes of its JSON |
| read window | 4 MiB | the most read from one file in one pass; a single line longer than that is skipped and counted in `unparsed` |
| parse cap | 256 Ki characters | a longer line is not parsed; only its timestamp counts, and it is counted in `unparsed` |
| `CURSOR_MAX_BYTES` | 256 KiB | a bigger cursors file is not written (`cursor write failed`) |
| `PASS_MAX_FILES` | 100 | files read in one pass, so one pass holds the lock far less than the lock's 5 s limit |

## Privacy

- Kept: briefs, messages, reports, decisions, states, models, efforts, tokens and times, and each agent's working folder.
- Never kept: tool output, Bash commands and file contents. Of all tool calls only the Agent, Task, SendMessage and TaskStop inputs
  named above are read, and of their results only the fields above and a failed start's first 300 characters.
- Every text field is redacted before it is stored. Six shapes become `<redacted>`:
  1. a private key block, from its `-----BEGIN ... PRIVATE KEY-----` line to its `-----END ... PRIVATE KEY-----` line;
  2. an Anthropic key: `sk-ant-` and the letters, digits, `_` and `-` after it (the bare prefix too);
  3. a GitHub token: `ghp_`, `gho_`, `ghu_`, `ghs_` or `ghr_` and 20 or more letters or digits, or `github_pat_` and 20 or more letters, digits or `_`;
  4. an AWS key id: `AKIA` or `ASIA` and 16 capitals or digits;
  5. a Slack token: `xoxa-`, `xoxb-`, `xoxp-`, `xoxr-` or `xoxs-` and 10 or more letters, digits or `-`;
  6. the value in `NAME=value` when the name is in capitals and holds `TOKEN`, `SECRET`, `PASSWORD` or `KEY` (the name stays;
     `sortKey=x` stays whole).
- Files are 0600 in folders 0700. Before any write, sync checks the root, the project folder and the session folder; a link, a file
  or another user's folder stops it. No link is followed, and a file is opened for append only.
- Nothing leaves the machine.
- Redaction is best effort: a secret in another shape is kept. The source transcripts under `~/.claude/projects` hold the same text,
  also 0600, until Claude Code's cleanup.
- The field list and the six shapes are defaults, unconfirmed.

## Retention

Every event is kept; nothing is pruned. Sync never deletes a store file, and a transcript the cleanup removed keeps its events
here. The page that will show the tree is a separate, temporary tool: removing it loses no data. Measured over 23 days of
transcripts, the store grows by about 40 MB a month, about 0.5 GB a year (unconfirmed until a month of real use).

## Windows

- The home folder is `HOME`, else `USERPROFILE` when `HOME` is unset, else Node's own; both default paths above start there.
  `CLAUDE_CONFIG_DIR` moves only the transcripts folder, not the store.
- Paths with a drive letter (`C:\...`) work in `--projects` and `--state-dir`.
- Windows has no owner check and no open that refuses a link, and does not use the 0600 and 0700 modes: the store is as private as
  your user folder.

## Two machines

Each machine has its own store and syncs only its own transcripts. Nothing copies one store to another.

## The transcript format

The reader follows the transcripts of Claude Code 2.1.330. That format is internal, not a contract, and later versions are
unconfirmed. Each `usage` event counts the lines it read (`lines`), the records of a shape it does not know (`unknown`) and the
lines it could not parse (`unparsed`), so a format change shows as a rise in those counts instead of lost events.
