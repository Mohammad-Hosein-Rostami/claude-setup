# codex

Says whether Codex can run now (installed, logged in with ChatGPT, under 90% of every usage window), as one line.

The setup's agents use Codex only on a job the owner asked Codex for in chat: the boss then adds `codex: yes` to that job's
briefs, and only those agents call this tool. Without `codex: yes`, or on a machine without a usable Codex, everything works
as before, on Claude alone. Node 22, no dependencies; it needs the `codex` CLI only to say `ready`. Why one tool and not agent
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
| 2 | usage error (any argument other than `check`) |

`run` is planned and not built yet: it prints the usage and exits 2.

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

- `codex.mjs`: the command line.
- `lib/check.mjs`: the three checks and the line (`readiness`, `checkLine`).
- `lib/limits.mjs`: the usage read and the gate (`readUsage`, `limitVerdict`, `STOP_AT_PERCENT`).
- `lib/launch.mjs`: how `codex` is started (`codex.cmd` through a shell on Windows) and its environment: no `OPENAI_API_KEY`,
  `CODEX_API_KEY`, `OPENAI_BASE_URL`, `CLAUDE*` or `ANTHROPIC_*` variables.

The tool writes no file. Each `codex` child has a deadline that ends its whole process tree, and the app-server is ended as
soon as it has answered.
