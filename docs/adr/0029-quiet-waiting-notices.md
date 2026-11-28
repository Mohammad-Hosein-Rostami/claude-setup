# 0029: a waiting notice costs the boss no tick and no words

- Status: accepted. Date: 2026-11-29 (plan lean-pass, piece lp-qw1, Decision 13). Narrows 0017 (D4); 0014 stays as written.

## Context

A depth-1 agent (lex, dev, tess, max) that ends its turn while its own helpers or background commands still run sends the
boss a notice: `<status>completed</status>`, the summary `Agent "..." is waiting on its own background work` and a `<note>`
that the result may be interim. 0017 (D4) told the boss to treat such a notice as a stopped agent and to forward its helpers'
results. In two product-repo boss sessions (A and B, 2026-11-22 to 2026-11-28):

| | A | B |
|---|---|---|
| waiting notices that reached the boss | 305 | 288 |
| boss turns started by one | 215 | 245 |
| boss input tokens on them | 57M | 54M |

Together: 460 boss turns, 111M boss input tokens, and 593 status lines to the owner ("... is waiting for its Codex second
opinion"), against the rule that the boss reports only landings, decisions and problems.

Facts about waiting at the source (Claude Code 2.1.330):

- A background subagent's foreground shell command moves to the background after 3 minutes (installed changelog: "Changed
  background subagents to move a shell command to the background after 3 minutes on all providers"). No single wait call
  lasts longer.
- A helper's notice reaches an agent that is still working, between its tool calls: in 2512 subagent transcripts of 4 days,
  902 task notifications arrived after a turn that stopped for a tool call, and the agent went on in the same turn.
- Claude Code's own Bash guidance: "if you need its result before you reply, wait with one foreground shell command that
  blocks until the output file shows what you need", and "Foreground `sleep` is blocked; use Monitor with an until-loop".
- `CLAUDE_CODE_DISABLE_QUIET_BACKGROUND_WAIT` gates the keep-alive of a headless session, not the notices a terminal
  subagent sends its caller: no use here.

So an agent can wait for its helper without ending its turn, but only by repeated calls under 3 minutes.

## Options and decision

- (a) A boss rule only: a waiting notice is no report. The boss runs no tick, writes no words to the owner and ends its
  turn; only helper results for that agent that already reached the boss go to it by SendMessage. Chosen.
- (b) Depth-1 agents wait in their turn with foreground waits under 3 minutes. Rejected: it is polling, against the
  no-polling rule in every agent file; about 20 calls an hour each, at the agent's own context size, which costs about what
  it saves; 0014 (b) rejected the same for the same reasons.
- (c) Helpers (the Codex helpers first) wait in their turn. Rejected: the same polling; the owner keeps the no-polling rule
  for the Codex helpers too (2026-11-29).
- (d) A hook that drops or answers the notices. Rejected: the rules stay instructions, with no guard or hook (0008).

The rule is two lines in `home/CLAUDE.md` ("The boss and the agents") and the `resume` item in `docs/daily-use.md`. It
narrows 0017 (D4): a waiting notice is not a stopped agent. The tick's `resume` line (an agent that ended with work left)
is unchanged, and so is the agents' own keep-alive rule from 0014.

## Consequences

- Good: no status line and no tick on a waiting notice, so fewer owner-visible lines and less boss context growth.
- Bad: each notice still wakes the boss for one model call, so most of the 111M input tokens stay; only a wait at the
  source would remove them. The board reads a paused agent as done, so the tick can still list it as `resume`; it then gets
  a SendMessage, as before.

## Reversal

- A later Claude Code lets a subagent block on its helpers in the terminal (its changelog says so): plan (b) or (c) again.
- The boss turns started by waiting notices stay above 50 a day after this rule: plan (b) or (c) again.

## Sources

- Plan lean-pass: Decision 13, Contract facts (the four facts above, read from the installed binary and changelog), piece
  lp-qw1.
- The field-evidence research of 2026-11-28, section 1.4 (the notice counts) and section 6, gap 3.
