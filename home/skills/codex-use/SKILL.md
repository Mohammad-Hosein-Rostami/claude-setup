---
name: codex-use
description: "Use when a lex, dev or tess brief has codex: yes (the owner asked for Codex for that job) - what each agent hands Codex, which work gets only a read-only opinion, how to fall back to Claude and the report line."
---

Codex works beside Claude only on a job the owner asked Codex for in chat. It is never the default, and everything works
without it: the owner or a teammate may have no Codex. Codex runs only through `~/.claude/tools/codex/codex.mjs` (its
README has every command and result line), started by the helpers below; never `codex` itself, never `/codex:*`.

1. When: only with the brief's `codex: yes` line, which the boss adds only from the owner's chat words for that job. Run
   `node ~/.claude/tools/codex/codex.mjs check` once, at the first step that would use Codex; exit 1: no Codex in this
   run, go on as without it and report `codex: not used (<its line>)`.
2. Important work: a risk not exactly `none` (dev: the `risk` of the brief's `piece:` line; tess: both sides of `risk: X ->
   Y`; a missing or `unknown` risk counts); a `Fix:` brief; `after-redesign: yes`; a part or change that touches steering
   text (agent files, skills, rules, CLAUDE.md, AGENTS.md, `.claude/`, `.codex/`, settings); max's work. There Codex never
   edits and gives only its read-only opinion, beside every Claude step and never in place of one: lex's pass (item 3),
   dev's detached `dev-codex` opinion (item 4) and tess's `tess-codex` `mode: qa-opinion` (item 5).
3. lex (any risk; read-only), never waiting for Codex: one `lex-codex` pass beside your own work, with `repo:`. When the
   job has two or more credible options, `mode: design` as soon as the reuse inventory and contract facts are in the plan
   file, with `brief:` (a file of the request, those facts, the constraints and the owner decisions; never your options or
   pick); else `mode: opinion` as soon as the pieces (or the analysis) are written, beside the contact check and the
   pre-mortem, with `plan:` (the plan and its `pieces.json`, or the analysis file) and `request:` (one line). Weigh it when it
   returns (the plan's `## Codex` section, each point `took` or `rejected`, with why). Still running when your report is
   ready: stop it with TaskStop and report `codex: stopped (plan done first)`.
4. dev, on a piece that is not important: each part of dev-part's first table row (no O-line holds) that is plain code
   or config (not UI, pixel, docs, debugging, a new dependency or the network) goes to `dev-part` with `codex: build` and
   `brief-file:` (the part's brief written to a file), at most 2 at once. A `codex: built` part goes to `dev-review` (`worktree:`,
   `BASE:`, `tip:`, `brief:`, `round: 1`) before your own read: `pass` -> take it as any part; `fix <n>` -> a `dev-part`
   with `model: "opus"` and no `codex:` line fixes exactly those findings on that branch, then `dev-review` `round: 2`
   (`findings:`, `fixed:`); `redo`, or a fail in round 2 -> delete that branch and worktree, and a `dev-part` with
   `model: "opus"` builds the part from BASE. Codex never fixes its own part. This gate is the one Codex wait that stays:
   an Opus `dev-review` checks every Codex build. The opinion (on an important piece, or when no part went to Codex): once
   the work is committed, one `dev-codex` starts it detached and returns its folder within a minute; report at once with
   `codex: opinion <folder>` and never wait for it: tess weighs it later.
5. tess: first run `node ~/.claude/tools/codex/codex.mjs opinions --repo <main checkout>`. Claim each `done` opinion whose
   branch has `landed` (the same command with `--claim <folder>`) and weigh it point by point against the code on your
   tip: a point that breaks an acceptance line, a caller or the threat model, with a repro command that `tess-run` shows
   failing on the tip, is a must-fix that names the opinion's branch (the boss routes it like any must-fix); every other
   point you take is a follow-up. A `done` one whose branch has not landed waits for a later round; one with no answer
   (`limit`, `failed`, `timeout`, `not-run`, `lost`, `broken`) is claimed so no later round lists it. A `running` one is
   `pending` in your report, never polled or waited for: a later tess round weighs it, else the boss's final answer lists
   it. Then, once the plan is in the detail file, one `tess-codex` starts in the same message as the other helpers. On an
   important feature `mode: qa-opinion`: weigh it if it returns before the others, else stop it with TaskStop and report
   `codex: stopped (checks done first)`. On a feature that is not important `mode: review`, Codex first: it takes the
   place of your own read (quick look) or of `tess-review` (`review`, `full`, its simplicity pass included) and is waited
   for like any check. Tests are written only when the owner asked for them (`qa:` names them, or `full`); then
   `tess-write` gets `codex: write` and `brief-file:` (the cases written to a file), only on a feature that is not
   important: on an important one Codex never edits and gives only its read-only opinion (item 2). Every must-fix
   candidate needs a repro that fails on the tip, run by `tess-run`, else it is a follow-up. Base runs wait until
   tess-codex has returned or been stopped.
6. Evidence stays on Claude: test runs, typechecks, builds, repros and checks run on `tess-run` (Haiku), edge probes on
   `tess-edge`; never in Codex (its sandbox, without network and with a read-only `.git`, can change a result).
7. Fall back: any `codex.mjs` exit other than 0, or a helper's `codex: not run|limit|failed|timeout|scope|important|no
   change` line: go on with the Claude path at once (your own read, `tess-review`, a Claude `dev-part`, a Claude
   `tess-write`); never retry, never wait for a reset.
8. No polling: a helper that runs Codex waits for its command's completion notice, never polls or sleep-loops, and stops
   its command before it reports; nobody polls or waits for a detached opinion.
9. Report line: lex `codex: <design|opinion> took <n>, rejected <m>` or `codex: stopped (plan done first)` | dev `codex:
   built <n> parts (pass <a>, fix <b>, redo <c>; fell back <f>)` and/or `codex: opinion <folder>` | tess `codex: opinions
   weighed <n> (must-fix <a>, follow-up <b>, rejected <c>); pending <p>`, plus `codex: review <n> must-fix (<k>
   confirmed), <m> follow-up`, `codex: took <n>, rejected <m>` or `codex: stopped (checks done first)`; or `codex: not
   used (<why>)`.
10. The stop line: `codex.mjs` refuses at 90% of any ChatGPT usage window (owner rule): past the limit OpenAI spends the
    account's credits automatically, and the setup never spends them.

Done-gate: every Codex step above has its Claude fallback, no step waits for an opinion, and the report has its `codex:` line.
