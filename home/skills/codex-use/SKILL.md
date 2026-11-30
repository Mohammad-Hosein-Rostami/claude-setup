---
name: codex-use
description: "Use when a lex, dev, tess or max brief has codex: yes (the owner asked for Codex for that job) - which Claude helper runs which Codex agent, which work gets only a read-only opinion, how each Codex result is checked, how to fall back to Claude and the report line."
---

Codex works beside Claude only on a job the owner asked Codex for in chat. It is never the default, and everything works
without it: the owner or a teammate may have no Codex. Codex runs only through `~/.claude/tools/codex/codex.mjs` (its
README has every command and result line), run only by the four Codex agents below; never `codex` itself, never
`/codex:*`.

The tree: the boss starts lex, dev, tess and max (layer 2); they start Claude helpers (layer 3); only a Claude helper
starts a Codex agent (layer 4, depth 3: the last layer Claude Code allows, so a Codex agent starts no agent). No main
agent runs `codex.mjs` or starts a Codex agent. Every Codex result is checked twice, by the Claude helper that started it
and then by its main agent, except dev's detached diff opinion: nobody waits for it; a tess the boss starts later checks it
(its `second-opinion`, then tess), else the boss's final answer lists it.

| Codex agent | mode | started only by | checked by, then |
|---|---|---|---|
| `lex-codex` | `plan-opinion` | `second-opinion` (`for: lex`, `mode: opinion`) | second-opinion, then lex |
| `lex-codex` | `design` | `second-opinion` (`for: lex`, `mode: design`) | second-opinion, then lex |
| `dev-codex` | `diff-opinion` (detached) | `second-opinion` (`for: dev`, `mode: diff`) | only a tess the boss starts after the land: its second-opinion (`mode: opinions`), then tess |
| `dev-codex` | `build` | `dev-part` (`codex: build`) | dev-part, then `dev-review` (Opus), then dev |
| `tess-codex` | `qa-opinion` | `second-opinion` (`for: tess`, `mode: qa`) | second-opinion, then tess |
| `tess-codex` | `review` | `tess-review` (`codex: review`) | tess-review (repros re-run), then tess (`tess-run` repros) |
| `tess-codex` | `write` | `tess-write` (`codex: write`) | tess-write (runs 3x), then tess (proves on tip and base) |
| `max-codex` | `ship-opinion` | `second-opinion` (`for: max`, `mode: ship`) | second-opinion, then max |

1. When: only with the brief's `codex: yes` line, which the boss adds only from the owner's chat words for that job. No
   main agent runs `codex.mjs check`: each Codex agent's run checks readiness itself, and a Codex that is not ready comes
   back as `codex: not run (<why>)`: go on as without it and report `codex: not used (<that line>)`.
2. Important work: a `Fix:` brief; a part or change that touches steering text (agent files, skills, rules, CLAUDE.md,
   AGENTS.md, `.claude/`, `.codex/`, settings); max's work. There Codex never edits and gives only its read-only opinion,
   beside every Claude step and never in place of one: lex's and max's second opinion (items 3 and 6), dev's detached
   opinion (item 4) and tess's `qa` opinion (item 5).
3. lex (read-only), never waiting: one `second-opinion` with `for: lex`, `codex: yes`, `repo:` and `out:` (`second-opinion-lex-<job>.md` in the scratchpad, `<job>` as lex.md's Output says) beside your own work. When two or more credible options remain and a wrong pick is costly to undo,
   `mode: design` with `brief:` (`codex-brief-lex-<job>.md`, a file of the request, the reuse inventory and contract facts, the constraints and the
   owner decisions; never your options or pick) once those facts are written; else `mode: opinion` with `plan:` (the plan
   and its `pieces.json`, or the analysis file) and `request:` (one line) once the pieces (or the analysis) are written.
   Weigh each point again against the code or a source and end the plan with a `## Second opinion` section, each point
   `took`, `follow-up` or `rejected`, with why. Still running when your plan is done: hand the plan in, stop it with
   TaskStop, list each point `out:` holds that the plan did not weigh as a follow-up (never a hold on the plan) and
   report `codex: stopped (plan done first)`.
4. dev, on a piece that is not important: each part that is plain code or config (not UI, pixel, docs, debugging, a new
   dependency or the network) goes to `dev-part`, on its Sonnet pin, with `codex: build` and `brief-file:` (the part's
   brief written to a file), at most 2 at once. dev-part's `dev-codex` builds the part, and dev-part checks it (scope, each
   acceptance line at its file:line, the parse check) and commits it with `Built-by: codex`, or builds it itself. A `codex:
   built` part goes to `dev-review` (`worktree:`, `BASE:`, `tip:`, `brief:`, `round: 1`) before your own read: `pass` ->
   take it as any part; `fix <n>` -> a `dev-part` with no `codex:` line fixes exactly those findings on that branch, then
   `dev-review` `round: 2` (`findings:`, `fixed:`); `redo`, or a fail in round 2 -> delete that branch and worktree, and a
   `dev-part` builds the part from BASE. Codex never fixes its own part. This gate is the one Codex wait that stays: an Opus
   `dev-review` checks every Codex build. The opinion (on an important piece, or when no part went to Codex): once the work
   is committed, one `second-opinion` with `for: dev`, `mode: diff`, `codex: yes`, `repo:`, `BASE:`, `tip:`, `brief:` and
   `out:`, waited for: it reads the diff itself (Claude) and starts dev-codex's detached opinion, whose folder it returns.
   Weigh each point (`second: took <n>, rejected <m>`) and report `codex: opinion <folder>`; never wait for Codex: a tess the
   boss starts after the land checks it (item 5).
5. tess: once the plan is in the detail file, start one `second-opinion` in the same message as the other helpers, with
   `for: tess`, `mode: opinions`, `codex: yes`, `main:` (the brief's `repo:`), `repo:` (the worktree), `tip:` (`main:`)
   and `out:`, and wait for it like a check. It claims each `done` opinion whose branch has `landed` and checks each
   point against the code on your tip; one with no answer (`limit`, `failed`, `timeout`, `not-run`, `lost`, `broken`) is
   claimed so no later round lists it; a `running` one, or a `done` one whose branch has not landed, is `pending` in
   your report: a tess the boss starts later weighs it, else the boss's final answer lists it. On an important feature
   also one with `mode: qa`, `base:`, `tip:`, `commits:` (the brief's line, copied), `plan:` (the detail file, which opens
   with that line) and its own `out:`. Never wait for it: still running when the runs on `main:` have ended, weigh what its
   `out:` holds, go on without it (base runs too) and report `codex: running <task id> (checks done first)` with the id
   its Agent call returned, so the boss stops it (tess cannot stop it itself). On a feature that is not important,
   `tess-review` gets `codex: review` and `brief:` (a file that opens with the `commits:` line, then the spec, the
   acceptance lines and the `THREAT:` line), in the quick look too, and in `review` and `full` (its simplicity pass
   included): Codex reviews first and tess-review checks each finding (without the `commits:` ranges Codex answered
   "Review blocked"). Tests are written only when the owner asked for them (`qa:` names them, or `full`); then
   `tess-write` gets `codex: write` and `brief-file:` (the cases written to a file), only on a feature that is not
   important: on an important one Codex never edits and gives only its read-only opinion (item 2). tess weighs every
   point again: a point that breaks an acceptance line, a caller or the threat model, with a repro command that
   `tess-run` shows failing on the tip, is a must-fix (from a landed opinion it names the opinion's branch, and the boss
   routes it like any must-fix); every other point taken is a follow-up. Base runs wait only for the `opinions`
   second-opinion and every `tess-review` with `codex: review`.
6. max (its work is important: read-only only), never waiting: once the readiness review is in the detail file, one
   `second-opinion` with `for: max`, `mode: ship`, `codex: yes`, `repo:` (the worktree), `BASE:`, `tip:` (HEAD),
   `plan:` (the detail file) and `out:` beside the remaining work. Still running when the report is ready: stop it with
   TaskStop and weigh what its `out:` holds. Each point is weighed again: each gap taken is closed, each point listed as
   `took` or `rejected`, with why, in the detail file.
7. Evidence stays on Claude: test runs, typechecks, builds, repros and checks run on `tess-run` (Haiku), edge probes on
   `tess-edge`; never in Codex (its sandbox, without network and with a read-only `.git`, can change a result).
8. Fall back: any `codex.mjs` exit other than 0, or a Codex agent's
   `codex: not run|limit|failed|timeout|scope|important|no change` line: the Claude helper goes on with its Claude path
   at once (second-opinion's own opinion, tess-review's own review, dev-part's own build, tess-write's own tests); never
   retry, never wait for a reset.
9. No polling: a Codex agent waits for its command's completion notice, never polls or sleep-loops, and stops its command
   before it reports; a Codex agent that pauses with `codex: running in <folder>` is waited for with the keep-alive of its
   helper's file; nobody polls or waits for a detached opinion.
10. Report line: lex `codex: <design|opinion> took <n>, rejected <m>` or `codex: stopped (plan done first)` | dev `codex:
    built <n> parts (pass <a>, fix <b>, redo <c>; fell back <f>)` and/or `codex: opinion <folder>` with `second: took
    <n>, rejected <m>` | tess `codex: opinions weighed <n> (must-fix <a>, follow-up <b>, rejected <c>); pending <p>`,
    plus `codex: review <a> confirmed, <b> rejected, <c> unchecked` (tess-review's line), `codex: took <n>, rejected <m>`
    (the qa run) or `codex: running <task id> (checks done first)` | max `codex: took <n>, rejected <m>` or `codex:
    stopped (report done first)`; any of them `codex: not used (<why>)`.
11. The stop line: `codex.mjs` refuses at 90% of any ChatGPT usage window (owner rule): past the limit OpenAI spends the
    account's credits automatically, and the setup never spends them.

Done-gate: every Codex step has its Claude fallback, no main agent waits for Codex, each Codex result is checked by its
helper and its main agent (dev's detached opinion only by a tess the boss starts, else the boss's final answer lists it),
and the report has its `codex:` line.
