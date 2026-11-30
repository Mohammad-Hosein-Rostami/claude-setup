---
name: qa-plan
description: Use when deciding which checks a change needs before calling it done - tests, typecheck, lint, build, review, new tests, edge cases, dependency, security, non-pixel UI. Reading the diff is review-checklist.
---

Write the plan into the detail file before the first check runs.

1. Inputs: the ranges (each `<from>..<to>` of the brief's `commits:`, one per land, each read on its own: `<oldest from>..<tip>`
   also holds other features' lands), tip (the brief's `main:` sha), base (the oldest `from`, for base runs), spec, acceptance
   lines. Every range empty (`git diff --name-only <from>..<to>` prints nothing) is `not checked: empty range`, never a pass.
2. Files: each range's `git diff --name-only <from>..<to>`, read once; steps 3 and 5 and the review use that list.
3. Kinds from that list: code, tests only, docs or text only, dependencies (manifest
   or lockfile), UI (`.tsx .jsx .vue .css .scss .html`, styles), config or CI (`.github/`, Dockerfiles), the project's AI setup (`.claude/`,
   `CLAUDE.md`, `AGENTS.md`), pixel (a Figma or matrix brief: not tess's).
4. Commands: read them from the project, in this order: CI config (`.github/workflows/*.yml` and similar: what the team really
   runs), `package.json` scripts, Makefile, README, CONTRIBUTING. Never invent a command. A missing one is `not run (no command)`.
5. Check table. The default is the quick look (`qa:` empty or `quick`), the first three rows: one short pass, one `tess-run`
   call and one `tess-review`; with `codex: yes`, also the `second-opinion` runs `codex-use` names; no other helper.
   The rest run only when the owner asked in chat (the brief's `qa:` names it).

   | Kind / `qa:` | Checks |
   |---|---|
   | quick test (any code, tests only, AI setup or CI) | related tests (the runner's own: `vitest related <files>`, `jest --findRelatedTests <files>`; else the test files the ranges changed and those that import the changed files, are named for them or read them by path); the project's typecheck, else a syntax check of each changed file (`node --check`, `bash -n`, `python -m py_compile`); a failing one also on the base (new or old) |
   | quick review (any change) | one `tess-review` reads the diff once against the brief, the spec and the acceptance lines (steps 6 and 8), with `codex: review` when `codex: yes` on a feature that is not important; tess checks each finding; a must-fix needs a repro that fails on the tip; no second round |
   | docs or text only | none (links: `node ~/.claude/tools/refs/refs.mjs check .` when the repo uses it) |
   | `full` (owner asks) | lint on changed files; the full suite instead of related tests (only with `suite: yes`); build when the project has one; the `examples:` dev-docs listed, run in tess's check folder when they are local and safe; tess-review with `simplicity: yes`; edge cases (step 7); tess-write for uncovered lines; the rows below by kind |
   | `deps` (owner asks, or in `full`) | `<pm> audit --prod` at high severity (network: `not run (network)` when offline); lockfile diff: new packages, `hasInstallScript`, widened ranges, a new registry or a git or URL source; osv-scanner when installed |
   | security (a change to auth, secrets, permissions or tokens; in `full` or `review`) | `standards/security.md` S1-S11 against the diff; gitleaks on the range when installed (`gitleaks git --log-opts="<base>..<tip>" --redact`) |
   | `ui`, non-pixel (owner asks, or in `full`) | ui-quality-pass items 1-8 read against the diff; the project's a11y or e2e tests; `ui-check responsive` at 360, 768 and 1280, and no overflow at 320, only when the brief gives a URL |
   | `tests` (owner asks) | tess-write's tests; the "can it fail" check (tess, "Verify tess-write's tests") |
   | AI setup or CI (in `full` or `review`) | review-checklist's gate questions |
   | smoke (`qa: smoke`, owner asks) | With dev's `smoke: <command> \| expect: <observable>` line: one `tess-run` call runs it 1 time (a code path) or 3 times (the result depends on the model's choices), every `claude` start with `--model sonnet --output-format stream-json --verbose` and without the calling session's `CLAUDE_*` and `CLAUDECODE` variables (the set `childEnv` in `tests/e2e/lib/env.mjs` drops), the subscription login (`CLAUDE_CODE_OAUTH_TOKEN`) kept, each try in `<detail dir>/smoke/try-<n>/`: `command.txt`, `stdout.jsonl`, `stderr.txt`, `exit.txt`, `seconds.txt`, and the check line `expect \| observed \| PASS/FAIL`. A usage-limit stop is `not run (limit, resets <time>)`. Nothing waits for it. |
   | e2e (`qa: e2e`) | only when the owner asks, or a final pass; never per feature: tess's `e2e` section (`node tests/e2e/run.mjs --all`) |

   A tool that is not installed (gitleaks, osv-scanner, Playwright) or an audit with no network is `not run (<why>)`, never a
   pass; when the brief's `qa:` names that check, it keeps the verdict from `main: ok`.
6. Acceptance map: each acceptance line -> the test that proves it (`file::name`) or `uncovered` (a follow-up; in `full`, a tess-write case).
7. Edge-case list, only in `full` or `edge`, by what changed: input parsing (empty, missing, huge, unicode, hostile names), paths (spaces, Windows `\`,
   symlinked `~/.claude`), files and state (two runs at once, crash midway, stale lock or temp file), time (`datetime-handling`),
   error paths (a failed read taken as empty), upgrade and rollback (old data, old config). Each probe names what it touches and
   runs with a temporary `HOME`, `USERPROFILE` and `TMPDIR` (`mktemp -d`), set in the same Bash call (each call is a new shell), never the real `~/.claude`, a real database or a
   live system.
8. Test-file changes inside a code diff: list each edited or deleted assertion and each new skip, `.only`, `todo` or raised timeout
   as a finding candidate (agents edit tests to pass them).
9. Order: cheap and narrow first (typecheck, lint, related tests), then build and suite. Run the full suite directly, once per
   tip: only with `suite: yes`, recorded in `<git common dir>/cs-suite/<sha>.txt`. Run every planned check; never stop at
   the first failure.

Done-gate: the plan names every check with its command or `not run (why)`, the acceptance map has no blank line, and (in
`full` or `edge`) the edge-case list names what each probe touches.

## When tess runs (the boss decides)

tess is manual: the boss starts it only when the owner asks in chat, when it decides a check is really needed, or for a
landed piece's proof (after each land the tick prints a `proof` line; the proof runs on main after the land, never holding
it); the owner tests most results, and beyond the proofs no tick, land or job end starts tess (the ladder's layer-3 review and its spot checks are the boss's starts too). `qa:` is what the owner asked
for (`board start --tess <feature> --qa <level>`), else the quick look; docs and text only get none; pixel work is
dev-pixel's and pixel-qa's. tess checks only the base branch, one feature per tess, started with `board start --tess
<feature>`, which claims a snapshot lane at the base's tip, writes the feature's tess mark and prints the brief (`commits:`
holds one `<from>..<to>` range per land of the feature, oldest first; `suite: yes` only for the first `full` tess at that
sha). tess replies `main: ok` or `main: must-fix <n>`, records it with `done:` (for a tess started otherwise the boss runs
`board done` with the sha it checked) and releases its snapshot with `release:`; the tick names a snapshot left over. The
boss re-checks a must-fix's repro in a snapshot lane of the newest base before it becomes the next piece (a layer-1 run: the ladder's Move up).
