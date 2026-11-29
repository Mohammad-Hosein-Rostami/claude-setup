# 0024: tess-simple merges into tess-review

- Status: accepted. Date: 2026-11-28 (owner). Supersedes the `tess-simple` part of 0002 (team split); 0002 and 0005 keep
  their text as written.
- Superseded in part by [0040](0040-split-wide-sonnet-first.md) (2026-11-29): tess-review's pin is Sonnet, so a
  docs-only review at the pin runs on Sonnet.

## Context

`tess-simple` (Sonnet) read a code change for needless complexity, only in tess's `full` mode. It ran 43 times in the month
to 2026-11-28 and not once since the quick-look rule (2026-11-26). Every `full` run also starts `tess-review` (Opus), which
preloads review-checklist; its item 6 already judges design and simplicity. So a `full` run read the same diff twice for the
same question, in two agents.

## Decision

Delete `tess-simple`. Its job moves into `tess-review`: a brief with `simplicity: yes` adds a "Simplicity" section that
carries tess-simple's list whole; each such finding is `class: "simplicity"`, `breaks: "none"`, `severity: "follow-up"`.
tess sets `simplicity: yes` on the first review of a code change in `full`, or when the owner asks for a simplicity review,
and reports `simplicity: <n> follow-up` or `simplicity: not run`. agent-usage's rule M2 now counts tess-review runs that
end in `verdict: not reviewed`.

## Consequences

- Good: one Opus review instead of an Opus and a Sonnet run in `full`; one agent less to keep in step.
- Bad: the simplicity read now shares one context with the spec review, so a long review may give it less attention.
- A `full` tess that runs while this lands and asks for `tess-simple` fails to start it and reports `simplicity: not run (no
  agent)`. Old transcripts still list `tess-simple` runs in agent-usage's table; M2 no longer counts them.
- In the same change, a docs- or text-only review no longer drops to Sonnet: a per-call model below tess-review's Opus pin
  breaks the global rule "never a lower one", so it runs at the pin.
