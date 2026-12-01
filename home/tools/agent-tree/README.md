# agent-tree

Copies each agent's briefs, messages, reports, decisions and token use from Claude Code's transcripts into a store kept for good.

Claude Code writes one transcript per agent and deletes it after 30 days (`cleanupPeriodDays`). `agent-tree sync` copies the facts
that matter out of each transcript into that agent's own store file, so the history of who started whom, what they said and how it
ended outlives the cleanup. `agent-tree tree` joins those files into the tree of a session, with each agent's state, and
`agent-tree events` prints the stored events. Node 22, no dependencies. Why this design:
[ADR 0032](../../../docs/adr/0032-agent-tree.md).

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
| usage | the three usage lines (one per command: `usage: agent-tree.mjs sync ...`, then `tree` and `events`) on stderr | 2 |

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
`-` or `_`, `--session` with `--all`, `--since` without `--all`, a time that is not ISO or a day that does not exist
(`2026-02-31`), a `--budget-ms` that is not a positive whole number, and an unknown flag or command. The output names ids, counts
and paths only, never transcript text.

Run it as often as you like: a second run with nothing new prints `synced 0 events`, and two runs at once store each event once.

## The tree command

```sh
node ~/.claude/tools/agent-tree/agent-tree.mjs tree [--session <id>] [--json] [--state-dir <dir>]
```

It reads the store only: run `sync` first for the newest facts. The session is `--session`, else `CLAUDE_CODE_SESSION_ID`, else
the newest session in the store (the one whose cursors file changed last). An id you give that is not in the store is an error,
never a fall back to the newest.

The text form prints one line per agent, the boss (the session's own transcript) first, each child under its parent, indented two
spaces per level, children in the order they started:

```text
active boss main claude-opus-5-5/high "195936cb-dd2f-42b3-b605-1ab5fad96518" 512k 2 min
  reporting, silent 14 min dev a3c8c46b claude-opus-5-5/high "dev at-2" 230k 14 min
    done dev-part ab8acdfd claude-sonnet-5-5/high "at-2 tree.mjs + CLI" 96k 20 min
```

An agent in an open state (`running`, `waiting`, `asking`, `reporting`, `sent back`) shows `, silent <N> min` after its state once
its last record is a minute or more old. The tree does not decide that it is gone: the reader does. In `--json` that number is
`silentMin`, whole minutes; it is null for a finished agent, for the boss and for an agent with no record.

The fields: `<state>[, silent <N> min] <type> <id8> <model>/<effort> "<description>" <tokens>k <age>`.

- `<type>` is the agent type (`boss` for the session itself); `<id8>` the first 8 characters of the agent id.
- `<model>` and `<effort>` are the ones the agent ran on most (from its token use), else the ones it was started with; `?` when
  neither is known.
- `<tokens>` is input, cache writes and output, summed over its calls, in thousands. Cache reads are left out: every call reads
  the same context again, so their sum says little.
- `<age>` is the time since the agent's last record (`40 min`, `2 h 05`, `14 h`), or `?` when it has none.
- ` (parent unknown)` ends the line of an agent whose parent's file is not in the store; it shows under the boss.

Every agent is printed, also in a session with a thousand of them. Text from the transcripts has its control characters replaced
by spaces before it is printed.

`--json` prints the whole tree as one JSON object, `{ root, nodes, timeline, counts, unreadable }`:

- `root` and each of `nodes` (the agents, in the order of the text form) hold `id, type, description, depth, parentId,
  parentUnknown, children, model, effort, brief, facts, startedAt, lastAt, state, silentMin, rounds, tokens, calls, decision,
  movedFrom, history`.
  - `parentId` is a node's parent, or `main` (the boss); the root's is null.
  - `facts` holds `piece`, `feature`, `job` and `branch`, read from the brief's `piece:`, `feature:`, `job:` and `BRANCH:` lines.
  - `rounds` counts the agent's reports, and `decision` is the last decision its parent wrote about it, else `implicit`, else null.
  - `movedFrom` names an agent stopped or failed earlier in the session on the same piece.
  - `history` holds the agent's events, its parent's events about it included, oldest first, as `{ at, kind, text }`, each text
    cut to 300 characters.
- `timeline` holds every message of the session in time order, as `{ at, kind, from, to, text, cause, id }`. `kind` is one of:
  - `down`: a start, or a message to a child before it reports;
  - `back`: a message to a child after it reported (work sent back);
  - `up`: a report, a task notice or a message to the parent;
  - `side`: any other message, for example a helper writing to the boss, or a decision about an agent that is not the writer's
    child;
  - `owner`: a message you typed;
  - `stop`: a TaskStop on an agent;
  - `decision`: a `tree:` decision line about a child.

  `cause` is the id of the newest message you typed, or task notice, in the same turn of the sender (its events until its next
  report), or null.
- `counts`: `agents`, `events`, and the `lines`, `unknown` and `unparsed` counts of the transcripts read (a rise in `unknown` shows
  a transcript format change), and `states`: how many agents are in each state.

## The events command

```sh
node ~/.claude/tools/agent-tree/agent-tree.mjs events [--session <id>] [--node <id>] [--kind <k>[,<k>]] [--since <ISO>] [--state-dir <dir>]
```

It prints the stored events of a session as JSON lines, every file merged in time order (the format: [The events](#the-events)).

| Flag | What it keeps | Default |
| ---- | ------------- | ------- |
| `--session <id>` | that session, picked as for `tree` | `CLAUDE_CODE_SESSION_ID`, else the newest |
| `--node <id>` | the events of one file: `main` or an agent id | every file |
| `--kind <k>[,<k>]` | those kinds: `self`, `start`, `started`, `send`, `sent`, `receive`, `owner`, `notice`, `stop`, `stopped`, `decision`, `report`, `usage` | every kind |
| `--since <ISO>` | events at or after that time | all |
| `--state-dir <dir>` | the store root | `~/.claude/state/agent-tree/v1` |

No match prints nothing and exits 0.

### Exits of tree and events

| Result | Output | Exit |
| ------ | ------ | ---- |
| shown | the tree or the events on stdout | 0 |
| no such session | `agent-tree: no session <id> in the store <root>; run: node ~/.claude/tools/agent-tree/agent-tree.mjs sync --session <id>` on stderr | 1 |
| an empty store | `agent-tree: no session in the store <root>; run: node ~/.claude/tools/agent-tree/agent-tree.mjs sync --all` on stderr | 1 |
| the store or the session folder is a link, a file or cannot be read | `agent-tree: store unusable: <path>` on stderr | 1 |
| some store files cannot be read | the output, then `agent-tree: <n> store files unreadable: <ids>` on stderr | 1 |
| usage | the three usage lines on stderr | 2 |

Usage (exit 2) covers a session id that is not 1-100 letters, digits, `-` or `_`, a `--node` that is not `main` or 1-40 letters
or digits, an unknown kind, a time that is not ISO, and an unknown flag. A file that cannot be read is never shown as an agent with
no events: it is named on stderr.

## How the tree is joined

Each agent's file holds only what that agent's own transcript says. The tree joins them with three rules:

1. An agent's own facts (its type, brief, messages, reports, token use) come only from its own file.
2. What its parent did to it (the start, a message to it, a task notice about it, a stop, a decision) comes only from its
   parent's file. The parent is the `parentAgentId` of the agent's `self` event, when that agent has a file; else the boss when
   the agent is at the first level; else the agent whose start call has the same tool-use id. With none of these, the agent
   shows under the boss as `parent unknown`, and no parent events are read for it.
3. A line in any other file that names the agent stays that writer's own message (a `side` item in the timeline). It never
   changes the agent's state.

An agent's state follows its events and its parent's events about it, in time order:

| State | When |
| ----- | ---- |
| `running` | it started, or it has new records after a report |
| `waiting` | its parent got a notice that it waits on its own background work |
| `asking` | its last report has a line that starts with `questions:`, `needs-judgement:`, `contract-dispute:`, `verdict: blocked` or `partial (checkpoint:` and does not go on with `none` (`questions: none` asks nothing); a `needs: <agent> to <task>` hand-off never makes it asking |
| `reporting` | it reported, and its parent has not decided yet |
| `sent back` | its parent sent it a message after its report, or wrote a `send-back` decision |
| `done` | its parent wrote an `accept` decision, or reported itself later with no decision about it (`implicit`); an `asking` agent stays `asking` |
| `taken over` | its parent wrote a `take-over` decision |
| `dropped` | its parent wrote a `drop` decision |
| `stopped` | its parent stopped it (TaskStop), or got a notice that it was killed |
| `failed` | its parent got a notice that it failed |

An `asking` agent stays `asking` until its parent answers it in one of three ways, each after its report: the parent sends a
message to its id (it is then `sent back`), the parent writes a `tree: <its id> ...` decision line (it takes that decision's
state), or the agent runs again (`running`). Nothing else ends it: not a later report of the parent, and not a start of
another agent. So when the boss answers an agent's questions through another agent, it writes `tree: <id> accept: answered`
for the asking one, or that agent stays `asking`.

`taken over`, `dropped`, `stopped` and `failed` are final. The boss is `active` when its last record is under 5 minutes old, else
`idle`. A decision is a line `tree: <agent id> accept|send-back|take-over|drop: <why>` in a manager's text.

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
- Every text field is redacted before it is stored (`lib/redact.mjs`, ADRs 0036 and 0043). These become `<redacted>`:
  1. a private key block, as one span from its `-----BEGIN ... PRIVATE KEY-----` line (any case, `PRIVATE KEY BLOCK` too) to
     its `-----END ... PRIVATE KEY-----` line, whatever lies between (headers, `\n` escapes, quoting); a block with no END line
     is masked up to the quote that closes its JSON string, or to the end of the text when a line break comes first; a public
     key or a certificate stays;
  2. an Anthropic key: `sk-ant-` and the letters, digits, `_` and `-` after it (the bare prefix too);
  3. a GitHub token: `ghp_`, `gho_`, `ghu_`, `ghs_` or `ghr_` and 20 or more letters or digits, or `github_pat_` and 20 or more letters, digits or `_`;
  4. an AWS key id: `AKIA` or `ASIA` and 16 capitals or digits;
  5. a Slack token: `xoxa-`, `xoxb-`, `xoxp-`, `xoxr-` or `xoxs-` and 10 or more letters, digits or `-`;
  6. the token after `Bearer` or `Basic` (any case) when it has 8 or more characters and at least one digit or symbol, so
     "the bearer of bad news" stays; also the token of 8 or more characters after `Authorization: token` (GitHub's form);
  7. the value of a JSON or JS field whose name, in double or single quotes, holds `token`, `secret`, `password`, `passwd`,
     `api_key`, `api-key` (so `x-api-key` too), `apikey`, `private_key`, `privatekey` or `authorization` (any case, any length,
     also in JSON quoted again), up to its closing quote (a `\"` inside does not end it) or the line end; a name ending in
     `source`, such as `apiKeySource`, stays;
  8. the value in `NAME=value` when the name is in capitals and holds `TOKEN`, `SECRET`, `PASSWORD` or `KEY`, or holds a name
     of rule 7 in any case (the name stays; `sortKey=x` stays whole), and the value of a header line named `...api-key` or
     `...authorization` (`x-api-key: v`); a quoted value up to its closing quote, or to the line end when it has none.
- Redacting twice gives the same text as redacting once.
- Files are 0600 in folders 0700. Before any write, sync checks the root, the project folder and the session folder; a link, a file
  or another user's folder stops it. No link is followed, and a file is opened for append only.
- Nothing leaves the machine.
- Redaction is best effort: a secret in another shape is kept. The source transcripts under `~/.claude/projects` hold the same text,
  also 0600, until Claude Code's cleanup.
- The field list and the redaction rules are defaults, unconfirmed: over-masking is preferred to a leak. A key with no END line masks
  the rest of its JSON string or message, a quoted value with no closing quote masks the rest of its line, and rule 6 also
  masks a word such as `Basic home/tools/land`.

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
