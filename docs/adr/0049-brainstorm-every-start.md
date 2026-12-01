# 0049: every job and fix opens with the owner's question rounds

- Status: accepted. Date: 2026-11-30. Owner direction of 2026-11-30 (job brainstorm-start, layer 3).
- Relates to: [0041](0041-the-ladder.md) (Supersedes in part: layer 1 is no longer `dev` alone; `lex-brainstorm`'s rounds
  come first) and [0044](0044-lower-layers.md) (dev's site sweep stays; the rounds ask the owner about the sites first).
- Superseded in part by [0053](0053-simple-ladder.md) (2026-12-01): Decisions 1 and 7 (the ladder's pick before the
  rounds, the layer-up bounce and Move up): every job starts at layer 1. The question rounds stand.

## Context

- The owner, 2026-11-30: every work start needs a brainstorm stage "so that agent keeps asking me everything" and removes
  "all knowledge gaps", at every layer, layer 1 included, "but only for this matter ... so that we dont slow down the fast
  path"; "we must first fuel the rocket and then launch".
- Before this, only lex asked at a job's start (layers 2 and 3); layer 1 started dev on the owner's words. ADR 0044 found 8
  of 10 recorded repairs were sites a change should have reached; dev's sweep now finds them, but the owner was never asked
  whether they belong to the job.
- Claude Code removes AskUserQuestion from every subagent, even one that lists it (code.claude.com/docs/en/sub-agents,
  "Available tools"; code.claude.com/docs/en/agent-sdk/user-input; read 2026-11-30). Only the main session asks; a
  subagent hands its questions back. A completed subagent messaged with SendMessage resumes with its full history (the same
  sub-agents page, "Resume subagents"; the installed SendMessage tool says "a send resumes it from its transcript").
- `askUserQuestionTimeout` is "5m" here (settings/base.json); the timer stops while the terminal is focused and never runs in
  a background session or under Remote Control (code.claude.com/docs/en/tools-reference).

## Options

- A. A `brainstorm:` mode of lex at layer 1. Loses: every layer-1 start loads lex's file and its three planning skills (about
  26 KB) that the rounds never use, takes one of the 3 lex slots, and invites planning on the fast path the owner wants fast.
- B. The boss asks by itself. Loses: the boss reads no code, and the questions that matter most ("the same fix is needed in
  X too") come from reading it; the reading would also fill the boss's context.
- C. A shared skill `brainstorm` (the method), run by lex itself at layers 2 and 3 and by a new small agent `lex-brainstorm`
  (lex's question part alone, on Opus) at each start with no lex: a layer-1 job, every fix start, a check or ship the owner
  asks for. Picked.
- D. `lex-brainstorm` at every layer, then lex. Loses: at layers 2 and 3 lex would read again what the rounds read and get
  the owner's answers second-hand.

## Decision

1. Every job the owner starts and every `board start --fix` opens with question rounds (skill `brainstorm`), after the
   ladder's pick: the rounds know their layer and do the analysis they need first (owner).
2. A job the owner started ends its rounds with a summary and "is this right?"; with no answer in 5 minutes the work starts,
   marked UNCONFIRMED (timeout), and the question is asked again later (owner).
3. Rounds go on until no gap is left; "enough, start" ends them (owner).
4. Unanswered: a small, undoable point takes its safe answer, marked UNCONFIRMED and asked again; a found site is included; a
   question between different builds waits, holding only its job (owner).
5. `lex-brainstorm` runs on Opus (owner) at effort high, preloads `brainstorm` and `ask-owner`, reads by itself and starts
   no helper (no waits on the fast path).
6. A fix our checks started gets the rounds too; they look for the same defect elsewhere and ask only when unclear (owner).
7. A layer-1 round that finds the job bigger bounces it with dev's `needs: lex to plan ... (layer-up ... (entry))` line and
   the ladder's Move up; lex then gets the aligned brief and asks only what it left open.
8. The aligned brief reaches dev in `--spec` (`<goal>; aligned: <path>`); no new board flag.
9. The ladder's pick rules do not change here: whether layer 1 may take more now that it asks first is the evidence
   review's call, from the bounces and fails of the next layer-1 runs.

## Consequences

- Good: every build starts from the owner's confirmed goal, sites, acceptance and limits; the sites ADR 0044 counted as the
  main miss are put to the owner before the build; one method text serves both runners.
- Bad: every layer-1 start and every fix start costs one Opus run and the owner's answer time before dev starts; more
  layer-1 jobs bounce to layer 2 when the owner includes the found sites; an unattended run waits up to 5 minutes per round.
- The cap of 3 lex does not count `lex-brainstorm`; the tick's agents line does.

## Confirmation

- Over the next 10 settled layer-1 runs (`board ladder`): owner-found fixes and fixes charged to layer 1 fall, and the
  bounces from `lex-brainstorm` name a ladder rule each.
- Each layer-1 dev brief carries `aligned: <path>` on its `Fix:` line; each lex plan's Decisions list the rounds' answers.
- A reversal signal: rounds that ask nothing the owner did not already say, run after run; then trim the gap list.

## Sources

- code.claude.com/docs/en/sub-agents ("Available tools", "Resume subagents"), read 2026-11-30, verified.
- code.claude.com/docs/en/agent-sdk/user-input (AskUserQuestion limits; not in subagents), read 2026-11-30, verified.
- code.claude.com/docs/en/tools-reference and settings-reference (askUserQuestionTimeout), read 2026-11-30, verified.
- The installed SendMessage tool description (Claude Code 2.1.330), read 2026-11-30.
