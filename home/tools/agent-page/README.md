# agent-page

A temporary, read-only web page of the agent tree of a session, served on 127.0.0.1.

It shows in a browser what `agent-tree tree` prints: who started whom, each agent's state, and the messages between them. It
updates while the agents run. It reads the [agent-tree](../agent-tree/README.md) store with agent-tree's own code and controls
nothing.

Temporary: delete this folder (plan agent-tree L1); the history in `~/.claude/state/agent-tree` and the `agent-tree` CLI stay.

## Run it

```sh
node ~/.claude/tools/agent-page/agent-page.mjs [--port <n>] [--no-open] [--state-dir <dir>]
```

Run it from any folder, on macOS or Windows. It prints `agent-page at http://127.0.0.1:<port>/ (read-only; Ctrl-C stops it)`,
opens that address in your browser and serves the page until you press Ctrl-C.

| Flag | What it does | Default |
| ---- | ------------ | ------- |
| `--port <n>` | the port, a whole number from 0 to 65535; `0` picks a free one | 4791 |
| `--no-open` | opens no browser; open the printed address yourself | off |
| `--state-dir <dir>` | the agent-tree store root | `~/.claude/state/agent-tree/v1` |

The transcripts are read from `$CLAUDE_CONFIG_DIR/projects` when it is set, else `~/.claude/projects`, as `agent-tree` does.

| Result | Output | Exit |
| ------ | ------ | ---- |
| stopped with Ctrl-C (or SIGTERM) | the server closes | 0 |
| the port is taken | `agent-page: port <n> is in use: pass --port` on stderr | 1 |
| another listen error | `agent-page: cannot listen on 127.0.0.1:<n>: <code>` on stderr | 1 |
| usage | the usage line on stderr | 2 |

Usage (exit 2) covers a `--port` that is not a whole number from 0 to 65535, an empty `--state-dir` and an unknown flag. When
the browser does not start, it prints `agent-page: could not start a browser; open http://127.0.0.1:<port>/` and keeps serving.

## What the page shows

- **The session picker**: the sessions in the store, active ones first (a record in the last 5 minutes, marked `live now`),
  then the newest. Each is named by its project folder, its start time and its first prompt (what you typed first); the
  session id is the small line under the picker. The address names the shown session after `#` (`#<session id>`); without
  one, the page shows the first in the list. The boss row shows the first prompt too.
- **The tree**: the boss, the main agents (lex, lex-brainstorm, dev, tess, max) and their helpers, each level
  collapsible. Each row shows the state in plain words with a colour, the type, the description, the model and effort,
  the reports it made, its tokens (input, cache writes and output; cache reads are left out) and how long ago its last
  record is. `What the states mean` above the tree is the legend.
- **The filters**: state (any, live now, or one state), agent type, model, a text search over the description, type and id,
  and a time window on the last record (last hour, 24 hours, 7 days). An agent shows when it matches all of them, with the
  agents above it. The browser keeps them (local storage) for the next visit; `Clear filters` resets them.
- **The node panel**: the agent you pick, with its brief, its facts (piece, job, branch), its manager's decision and its history
  with times.
- **The timeline**: the hand-offs and messages of the session (`down`, `up`, `back`, `side`, `owner`, `stop`, `decision`), and a
  filter by agent.
- **The footer**: the store size, the last sync, the unknown-record count of the shown session (a rise means the transcript
  format changed), and `temporary page: plan agent-tree L1 removes it; the history stays`.

The states (the page's words; the CLI's word in brackets; the full rules:
[How the tree is joined](../agent-tree/README.md#how-the-tree-is-joined)):

| State | Meaning |
| ----- | ------- |
| working (`running`) | it works; `quiet <N> min` when it has had no record for over 3 minutes and waits on no call of its own |
| waiting (`waiting`) | its turn ended while its helpers or a background command still run |
| needs an answer (`asking`) | its last report asks a question or needs a decision from its manager or the owner |
| reported (`reporting`) | it reported, and its manager has not decided yet |
| sent back (`sent back`) | its manager sent it back to work after its report |
| accepted (`done`) | its manager accepted it, or went on without a decision |
| taken over, dropped, stopped, failed | final: its manager took the work over, dropped it, stopped it, or it failed |
| stale | see below |
| active, idle | the boss: its last record is under 5 minutes old, or older |

**Stale**: an agent in one of the open states above (working, waiting, needs an answer, reported, sent back) with no record of
its own or of any agent under it for over 3 hours. It most likely ended without a record that closes it: a session from before
managers wrote their decisions, a closed terminal, a question nobody answered. 3 hours is above the 2 hours a background
command may run, so an agent waiting on one is not marked stale. A stale agent is never `live now`; its badge's tooltip names
its last state. Only the page marks it: `agent-tree tree` keeps the state word.

With an empty store the page says `No sessions in the store yet. Run: node ~/.claude/tools/agent-tree/agent-tree.mjs sync --all`.

The page gets the newest 300 timeline items, of the session and of the picked agent, and the newest 500 history items of the
picked agent. The tree leaves out the briefs and histories; only the picked agent's come along. The reason: the full tree of a
measured session with 1112 agents is 7.0 MB of JSON (0.6 MB without briefs, histories and timeline), too much to send every 2
seconds. `agent-tree tree --json` prints all of it.

## Where the data comes from

The page asks for the shown session's tree every 2 seconds, and for the session list every 10 seconds. Before it reads a tree, it
syncs that session itself, as `agent-tree sync --session <id> --skip-temp` would:

- at most once every 2 seconds per session, with a budget of 1 second (the rest waits for the next round);
- only while the session's transcript still exists. After Claude Code's 30-day cleanup, the page shows what the store kept and
  writes no failed sync.

Other sessions show what the store has: `node ~/.claude/tools/agent-tree/agent-tree.mjs sync --all` brings them all up to date.

Read-only: nothing on the page changes anything. It has no form; its buttons and filters change only what the page shows. Its
only write is the sync above, the same one `agent-tree sync` makes.

## Routes

- `GET /api/sessions` gives `{ sessions: [{ session, project, cwd, firstAt, lastAt, active, nodes, prompt }], storeBytes,
  lastSync }`; `prompt` is the session's first owner message on one line (at most 120 characters), or null.
- `GET /api/tree?session=<id>[&node=<id>]` gives `{ session, root, nodes, timeline, timelineTotal, counts, unreadable,
  selected }`: the tree without briefs and histories, and in `selected` the agent named by `node` (`main` or an agent id) in full.
  Each node, the root and `selected` carry `stale` (true or false, the rule above).
- A bad id gives 400, a session in neither the store nor the transcripts 404
  (`no session <id> in the store and no transcript for it`), and a store that cannot be read 500 (`store unusable: <path>`).
  Any other failure gives 500 `internal error`, and the server keeps running.
- `/`, `/page.js`, `/filters.js` and `/page.css` are the page; any other path is 404 `not found`.

## The guards

- It listens on 127.0.0.1 only, so no other machine reaches it.
- The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`, else 403. A site that points its own name at your
  127.0.0.1 (DNS rebinding) cannot read the page.
- It answers GET and HEAD only, else 405 `only GET and HEAD`.
- It serves its four page files from a fixed map, so no path in a request reaches the file system.
- Every answer carries a Content Security Policy (scripts, styles and requests only from the page itself, no inline script),
  `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`, and never a CORS header.
- Text from the transcripts is shown only as text, never as HTML, so agent text cannot run a script.
- The session and node ids are checked before any path is built from them.

## Windows

- The home folder is `HOME`, else `USERPROFILE`; the default store and transcripts folders start there.
- The browser opens with `explorer.exe` and the address (`open` on macOS, `xdg-open` on Linux).
