# Token optimisation

Cost is tool calls x context size: every call re-reads the whole conversation. This setup cuts both.

| Lever | Where | Effect |
| ----- | ----- | ------ |
| Model routing | agent files (`model`, `effort`), `settings/base.json` (`model`) | The Opus session (the boss) routes and delegates. Opus 5.5: `lex`, `lex-brainstorm`, `dev`, `max`, `dev-debug` (`xhigh`), `dev-review`, `second-opinion`. Sonnet 5.5: `tess` and `tess-review` (ADR 0040); `dev-part`, `dev-docs`, `dev-ui`, `dev-pixel`, `pixel-qa`, `tess-edge`, `tess-write`, each on its pin with an effort its starter names per call (dev: `medium` for an exact edit list or a clear part under about 30 lines, else `high`; tess: `high`, and `medium` for its Haiku `tess-run`; ADR 0040): dev raises only the part a piece marks `hard:` to Opus at `xhigh`, a part a Sonnet run missed twice goes to `dev-debug`, and a `dev-pixel` plateau re-runs on Opus; and `lex-web`, which lex raises to Opus per call only for a part whose result picks the design (ADR 0040). Haiku 5.5: `lex-scout` (lex raises it to Sonnet per call for reading, maps, impact lists and measurements, and to Opus only for a part whose result picks the design), `dev-run`, `tess-run`, and the Codex agents `lex-codex`, `dev-codex`, `tess-codex`, `max-codex` (layer 4, only on a `codex: yes` brief, each started by its Claude helper (`second-opinion`, `dev-part`, `tess-review` or `tess-write`) as the `codex-use` skill says). Every pin is `high` unless named. The boss leaves model and effort out of an Agent call unless it raises one, and never passes a lower one (home/CLAUDE.md). Built-ins have no agent file: the call names `sonnet` for `general-purpose` and `Explore`, `opus` for `Plan` |
| Effort per model | `settings/base.json` `modelSettings` | Opus high, Sonnet medium, Haiku medium (low stops early and skips checks) for sessions and built-ins; an agent file's `effort` wins for that agent, and every agent file pins `high` (`dev-debug` `xhigh`); an agent's pin is its default: a starter sets `effort` per call by its own file (`medium` for lookups, runs and exact edit lists, never `low`; ADR 0040). Opus 5.5 at `medium` already beats Opus 5 at `high`; `effort: "xhigh"` or `effort: "max"` only for a measured gain |
| Compaction | `env.CLAUDE_CODE_AUTO_COMPACT_WINDOW` (400000) | Opus 5.5 / Fable 5.2 have 1M, and with no window set Claude Code compacts them at about 967K; 400K compacts earlier and keeps each turn's re-read smaller (owner choice, 2026-11-14) |
| Prompt cache for the agents that wait | `experimental: { cacheTtl: 1h }` in `dev.md`, `tess.md`, `lex.md`, `max.md` | A subagent's prompt cache lives 5 minutes, even on a subscription; these four wait 5-60 minutes on helpers and background runs, and rebuilt their whole cache 535 times in 3 days (2026-11-25 to 11-28). A 1-hour cache costs 2x a 5-minute write's 1.25x but saves each rebuild: about -6 % (dev), -5 % (tess) and -1 % (lex) of input cost, and no slow first turn after a wait. Helpers rarely wait (1 hour would add 25-53 % to their input), so they keep 5 minutes. A `subagentPromptCacheTtl` setting or env var would override it; Claude Code ignores `1h` while a subscription is in overage, and a value it cannot read (the agent still loads) |
| Short skill descriptions | `home/skills/*/SKILL.md` | Descriptions are loaded every session; bodies only when triggered |
| Preload only what every run needs | agent files (`skills:`) | A preloaded skill loads its whole body at every start and is re-read every turn. An agent preloads only the skills every run of it needs (dev: `clean-code`; max: `ship-readiness`; lex: `plan-writing`, `tradeoff-analysis`, `tech-research`); the rest load on demand from their listed descriptions, and dev names the ones a part needs in its brief (`skills:`). Measured 2026-11-25: about 2.5k tokens fewer at each dev start, 2.7k at each max start, 1.1k at each lex start |
| Owner-only skills hidden from the model | `settings/base.json` `skillOverrides` | The built-in skills only the owner starts (`code-review`, `fewer-permission-prompts`, `init`, `keybindings-help`, `security-review`, `ship-local` (`/ship`), `steward`, `update-config`) are `"user-invocable-only"`: not listed to the model (about 1.2k tokens in every session and every agent with the Skill tool), and `/name` still works. Plugin skills ignore this key |
| Helper caps in words | `lex-web.md`, `lex-scout.md` | The brief's word cap, else 250 (lex-web) or 200 (lex-scout, a map 500); a long report stays in its caller's context for the rest of its run |
| Path-scoped rules | `home/rules/*.md` `paths:` | Rules load only when matching files are in play |
| Subagents with short reports | `home/agents/*.md` | Return summaries (at most 150 words to the boss, a helper's own cap to its caller) instead of raw output; no `maxTurns`, so they never stop at a turn cap (a capped agent returns a partial result that has to be resumed) |
| Status line | `home/statusline.mjs` | Shows context size in tokens (green < 60k, yellow < 150k, red above), cost, 5h/7d usage |
| Figma via REST | `ui-check figma-pull` | Baseline and exact geometry fetched with zero MCP tokens |
| Reports instead of images | `ui-check compare` / `responsive`, `pixel-qa` agent | The model reads a <= 40-line `report.md`, not screenshots |

## Measured (2026-11-24 to 2026-11-25, before the team split landed)

From the transcripts under `~/.claude/projects/`; re-run with `node scripts/agent-usage.mjs --since <iso>`.

| Agent | runs | cold start (mean) | context read per run (mean) | turns per run (mean) | report words (median) |
| ----- | ---- | ---------- | -------------------- | ------------- | --------------------- |
| dev | 34 | 29.4k | 22.0M | 147 | 114 |
| tess (then Sonnet) | 20 | 22.8k | 7.4M | 84 | 105 |
| tess-review | 17 | 11.8k | 6.3M | 74 | 289 |
| tess-write | 17 | 20.8k | 5.1M | 65 | 254 |
| lex | 8 | 25.4k | 9.6M | 77 | 207 |
| lex-web | 16 | 6.3k | 1.5M | 36 | 837 |
| lex-scout | 9 | 5.2k | 2.5M | 47 | 743 |

- A fresh main session in this repo starts at 15.9k tokens (`/context`): system 2.4k, tools 2.1k, agents 1.1k, memory files
  3.3k, skills 6.5k.
- 25% of dev's turns were above 200k of context; cache rebuilds after a gap of more than 5 minutes were 0.5% of dev's reads, so
  the subagent cache stays at 5 minutes.

The cost lines `C1`-`C7` come after the rule lines: the boss's tokens and calls from its lines since `--since` (C1),
the tokens per lex, lex-brainstorm, dev, tess and max run with its helpers rolled up (C2), helpers by parent (C3), how
many dev and tess runs `board start` began (C4), tess verdicts from the reports' `main:` line (C5) and the lands (C6),
and per builder the lands and tess's must-fix verdicts on the lands tess checked (C7); `--json` has them under `cost`. A
land's builder is the model family in
the `Co-Authored-By:` line of its commits (`codex` for a `Built-by: codex` commit, `unmarked` without one), by most changed
lines. Add `--repo <abs>`, a folder of the repository, for the lands and the time from a piece's dev start to its land (from
the land ledger) and the board's tess marks; without it C6 and C7 say `no --repo`. A project key that starts with `-` goes as
`--project=<key>`: `node scripts/agent-usage.mjs --since <iso> --project=-Users-me-repo --repo /Users/me/repo`.

No hard limits: there are no turn, step, retry or output caps. Caps stop runs mid-task and cost more in redone work
than they save; cost is steered by the levers above instead. Bash and MCP output use the CLI defaults (30000 chars;
25000 tokens): larger output is saved to a file and Claude gets a preview plus the path, so nothing is lost.

Habits: search before reading, read ranges, batch independent calls, one task per session, `/clear` between unrelated
tasks, `/compact` at a natural seam, hand specs over by file path.

## Checks, splits and effort

Two checks cost tokens. Each layer-1 part gets one lex check: one Sonnet `lex-scout` reads
only the part's diff and the aligned brief, and lex weighs only a point it flags. Each finished feature gets one `tess` in the
background, outside the layers: by default the quick look, one Haiku `tess-run` for the tests the change touched and a type or
syntax check, and one Sonnet `tess-review` reading the diff against the brief; docs and text get none, and a heavier check runs
only when you ask. Helpers start at once, mostly on Sonnet or
Haiku, with an effort per call: `medium` for a lookup, a run, an exact edit list or a clear part under about 30 changed lines,
`high` for any other part, `xhigh` only on Opus for a hard part, never `low`, and never `max` without the owner. Opus is for
`lex`, `lex-brainstorm`, `dev` and `max`, a lex part whose result picks the design, the one dev part a plan marks
`hard:`, `dev-debug`, a `dev-pixel` plateau, and `second-opinion` and `dev-review` on a job you asked Codex for
([ADR 0040](adr/0040-split-wide-sonnet-first.md)).
