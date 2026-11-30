# 0043: redact masks quoted keys, escaped quotes, long names and unclosed values

- Status: accepted. Date: 2026-11-30. Plan redact-gaps (layer 2).
- Supersedes in part [0036](0036-redact-key-spans.md): the value and name rules of its item 2, its "a JSON password holding
  `\"`" leak and its bounded-quantifier speed line. Applies to both redactors: `home/tools/agent-tree/lib/redact.mjs` and
  `tests/e2e/lib/redact.mjs`.

## Context

- Both redactors left four shapes in clear (probed): a JS key in single quotes (`'x-api-key': 'v'`), a quoted value with an
  escaped quote inside (`"a\"v"`, and `API_KEY=\"v\"` inside JSON), a name with more than 64 characters before or after its
  secret word, and a quoted value with no closing quote on its line.
- The e2e harness copied agent-tree's value rule, so the gaps were the same in both.

## Options

- A. One quoted-value rule and one whole-run name rule, copied into both files. Picked.
- B. Raise the name bound from 64 to 256. Loses: still a gap, and the bound already costs about 150 ms on 256K hostile text.
- C. One module imported by both. Loses: the tables differ on purpose (header `-token` names, key blocks, token shapes), and
  the installed tool and the repo-only harness would be tied together.

## Decision

- A quoted value runs from its quote, with up to 8 backslashes before it, to the same quote with the same backslashes and
  no other backslash before them; with none on its line, to the line end. The mask keeps the quotes it found.
- A name is read as one whole run of name characters from its start, with an atomic lookahead
  (`(?=(?<name>[\w-]+))\k<name>`), so it has no length bound and costs one pass.
- A field name may be in double or single quotes, also in JSON quoted again.

## Consequences

- Good: the four shapes are masked; 256K hostile inputs take under 2 ms; of the repo's 99,144 tracked lines, 10 (e2e)
  and 6 (agent-tree) change, each a code line with a secret name and an open quote.
- Bad: a quoted value with no closing quote, or one that ends in a literal backslash, masks the rest of its line.
- Kept as before: agent-tree's header row does not take `-token` names; the e2e table has no capital `KEY=` row; YAML
  `password: x` lines stay.

## Confirmation

- The rg-e2e and rg-at proofs and `node --test tests/agent-tree-redact.test.mjs` (its hostile-time cases).
- Reversal signal: a word people need is masked often, or a secret is found in clear in a log or the store.

## Sources

- Plan redact-gaps and its probes, kept outside the repo.
