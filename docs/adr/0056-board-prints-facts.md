# 0056: The board prints facts; the boss chooses

- Status: accepted. Date: 2026-12-01 (the owner).
- Supersedes in part: [0019](0019-boss-do-lines.md) (the ordered, numbered `do` lines). One exact command per step stays.

## Context

- The owner's rule in `home/CLAUDE.md`: "Scripts act; agents decide, judge and watch." A fixed safety block may stay a script.
- The scripts audit found the tick doing the boss's judging in four places (rows 19, 20, 22 and 23):
  - it put the lands in an order (base-tip lanes first, behind ones next, overlap and stray lanes last);
  - it chose which `do` lines to print, and only as many starts as there were free slots, in plan order;
  - it judged a lane "ready to land" from its facts, though a script cannot see the agent's situation;
  - it judged a piece "startable" by dropping one that shares a file with an earlier piece, so plan order picked the winner.
- A script that decides on facts it cannot see is wrong when the situation is new. The boss sees the whole job, so it chooses.

## Decision

The tick prints each possible step with its exact command and the facts behind it, in no order. The boss chooses which steps
run and in what order.

What goes:

- The `next:` header and the numbered `do <n>:` lines.
- The land order. Lands print in the tick's lane order, with no `last` word. The overlap and stray facts print on the step
  instead, and a lane in an overlap or a stray lands last by the boss's own rule (`home/CLAUDE.md`, Git).
- "Ready to land". The tick no longer judges a lane ready (`isReady` leaves the lane facts and `--json`). Every dev lane with
  at least one commit that is not claimed on another base gets its land, lex check or hold step, whatever its agent's state.
  The step names the agent and its state, so the boss judges whether the agent is finished, and lands only on its report.
- The demotion of a startable piece that shares a file with an earlier startable piece. Both stay `startable` and each gets
  the fact `shares files with <ids>`.
- The cut to the free-slot count in plan order. Below the cap every startable piece, and every feature ready for tess, prints.

What stays, as blocks:

- Dev cap 3 and tess cap 3: at 3/3 no `start dev` (or `start tess`) step prints, and `board start` itself refuses a new claim
  there (`dev 3/3: start no new piece until a dev lane lands`, `tess 3/3: start no new tess until one returns`). A piece
  whose lane exists still gets its brief again.
- A finding on the base, or a land ledger that cannot be read: only resume, release and sync steps print.
- Agents unknown: only sync steps print.
- A lane claimed on another base gets no land step (`land` refuses it there).
- The snapshot release rule, the layer-1 lex check mapping (no verdict on the tip: a check step; `layer2`: a hold step;
  `land`: a land step) and the refusals of `land` and `board start`.

The exact text:

- The header, first of the step lines:
  - `steps: <n> in no order, the boss picks which run and when (dev d/3, tess t/3; these replace every earlier step)`
  - `steps: none now; <n> agent(s) running (dev d/3, tess t/3)`
  - a base finding or an unreadable ledger starts `steps: blocked: ...` and says what to fix first.
  - Agents unknown add `; agents unknown: land nothing until a tick reads them`.
- A step line: `step: <what> (<facts>)[ <rest>][: <command>]`. A step with no command prints no `: `.
- Lane facts, joined by `, `: `<agent>, +<n> commit(s), <changes>, <base fact>`, then `overlap with <branch>` and
  `stray: <n> file(s) outside its piece` when they hold. The agent is `no agent` or `<type> <id> <state>`. The changes are
  `clean`, `~<n> changed` or `changes ?`. The base fact is `on <base>` or `behind <base> (land rebases it)`.
- A start step names the files it shares: `step: start dev on <id> (job <job>, shares files with <id>): <command>`.
- Queue line: `startable` means `board start` accepts the piece now; `startable, shares files with <ids>` when another
  startable piece shares a file with it.
- `--json`: lanes lose `isReady`; queue entries gain `shares`, the ids of the other startable pieces it shares a file with.

## Consequences

- The boss reads more facts per tick and picks. It no longer reads an order the script made up.
- A land step prints for a lane whose dev still runs. The agent's state is on the step, and a land goes only on the agent's
  report.
- Two startable pieces that share files both print. Once the boss starts one, `board start` refuses the other, because it
  now touches that lane's files.
- The dev cap of 3 is a block twice: no `start dev` step at 3/3, and `board start` refuses the claim.
- Rules that said "run the `do` lines in order" change with this record: `home/CLAUDE.md`, `docs/daily-use.md`,
  `docs/how-it-works.md` and `home/skills/handoff/SKILL.md`.
