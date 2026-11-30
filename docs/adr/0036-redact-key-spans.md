# 0036: agent-tree masks a private key as one span, then a table of token shapes

- Status: accepted. Date: 2026-11-29. lex's design after three fix-and-review rounds on agent-tree's `redact()` and a security
  review (plan redact-redesign, `after-redesign: yes`); over-masking before a leak is a default, unconfirmed.
  Supersedes the "six known secret shapes" line of 0032 (its Decision, Privacy bullet); 0032 is otherwise unchanged.
- Superseded in part by [0043](0043-redact-quoted-values-long-names.md) (2026-11-30): the value and name rules of item 2 (quoted
  keys in single quotes, escaped quotes, names of any length, unclosed values to the line end) and the leak and speed lines of
  Consequences.

## Context

- agent-tree stores briefs, messages and reports from the transcripts, and any of them can quote a key or a token: an agent's
  text, the owner's, or a pasted file such as a service-account JSON.
- The old key rule was one regex that parsed the block: the BEGIN line, header lines (`Proc-Type`, `DEK-Info`), a body of
  base64 and escapes, an optional END line. Each round found a header or escape form that ended the mask early and left the
  body in clear: a quoted header value, a header name over 41 characters, an indented continuation line, `\u000A` escapes.
- Masking `NAME=value` again turned `TOKEN=<redacted>, next` into `TOKEN=<redacted>` (redact was not idempotent).
- Bearer and Basic tokens, lower-case `api_key=` and secret-named JSON fields were not masked at all.

## Options

- A. A key block as a span, found by a small loop, plus a table of token shapes, each value guarded against masking twice.
- B. Keep parsing the block with one regex and add each header and escape form found. It loses: every round found a new form,
  and each new optional part adds backtracking on hostile text.
- C. Reuse one shared list. It loses: there is none to reuse. `.gitleaks.toml` only extends gitleaks' built-in rules (Go RE2,
  inside a binary not on every machine); share-check is a deny list of private words; `tests/e2e/lib/redact.mjs` is a second
  JS list, from which rules 6-8 below and the name set come.

## Decision

Option A, in a new pure module, `home/tools/agent-tree/lib/redact.mjs` (exports `SECRET_SHAPES` and `redact`); `events.mjs`
imports and re-exports `redact`.

1. A key block is a span, with no header parsing: from `-----BEGIN <0-40 of A-Z0-9 space>PRIVATE KEY( BLOCK)?-----` (any case)
   to the first `-----END ... PRIVATE KEY( BLOCK)?-----` after it (any key type), whatever lies between. With no END line, the
   span ends at the first `"` with no `\` before it when no real line break (`\r`, `\n`) comes before that quote (a JSON string
   holds none, so that quote ends it), else at the end of the text. A loop, not one regex, keeps it linear: one END search per
   block, and once END is missing it is never searched again.
2. A table, one replace per row, with bounded quantifiers, so that `redact(redact(x)) === redact(x)`: a value row skips a value
   that is `<redacted>` whole and masks one that only starts with it (`PASSWORD=<redacted>hunter2` loses `hunter2`); a quoted
   `NAME=value` or header value is masked inside its quotes (`TOKEN="<redacted>", next`), so a second pass sees where the mask
   ends. The rows: `sk-ant-`, GitHub, AWS key id and Slack (as before); `Bearer` or `Basic` and a token of 8
   or more token characters with at least one digit or `._~+/=-`; the token after `Authorization: token` (GitHub's header,
   whose token may hold `_`), added after the second opinion of this lane; the value of a header line named `...api-key`,
   `...api_key`, `...apikey` or `...authorization` (any case, such as `x-api-key: v`), after a scheme word if any (`Bearer`,
   `Basic`, `token`, `Bot`, `DPoP`, `Negotiate`, `SSWS`, `ApiKey`), added by the fix of lane redact-m1; a JSON field (escaped up to 8 times) whose name holds
   `token`, `secret`, `password`, `passwd`, `api[_-]?key` (so `x-api-key` too), `private_?key` or `authorization` and does
   not end in `source`, its value up to `"` or the line end; `NAME=value` for a capital name holding `TOKEN`, `SECRET`,
   `PASSWORD` or `KEY` (as before) and, in any case, for a name of the JSON set. The value rows run before the token rows, so
   a value is masked whole before a token row can mask only a token's known start (`ghp_...` stops at a `_`).
3. The module is pure and on its own so that the e2e harness can import `SECRET_SHAPES` later (a follow-up; its tests pin its
   own list today).
4. Defaults: over-masking beats a leak (unconfirmed). `-----BEGIN PRIVATE KEY----- note: keep me!` is masked to the end.
   Public keys and certificates stay.

## Consequences

- Good: no header or escape form can end a key mask early; the new token shapes are masked; redacting twice changes nothing.
- Bad, over-masking: a key with no END line masks the rest of its message or JSON string; `Bearer` or `Basic` before a word of 8
  or more characters with a digit or a `._~+/=-` symbol is masked (`Basic home/tools/land`); a `tokens=5` pair is masked. A
  bearer token of letters only is kept, except on an `Authorization:` header line: the cost of keeping prose such as "bearer
  responsibility". The word after `authorization:` in prose is masked too (`authorization: <redacted> owner`).
- Bad, leaks left (best effort, the README says so): a secret in no shape on the list; a JSON password holding `\"` (masked
  only up to it); YAML `password: x` and other `name: value` lines whose name is not an api key or `authorization`, such as
  `x-auth-token: x` (not added: prose such as `tokens: 12k` would be masked).
- Speed: on the probe-checked sketch, 256K-character hostile inputs (10k BEGINs with no END, 256K backslashes, 50k `token`,
  `Bearer` and 256K letters, 4.5k BEGIN and END pairs) each take 0.8-5.5 ms. Every quantifier a row can repeat on is bounded
  (`{0,64}`, `{0,512}`, `{0,8}`) or a single class run.

## Confirmation

- The four lex scripts (repro-opinion, repro-redact, probe-f1, probe-redesign) print 0 FAIL against a checkout, except
  repro-opinion C4, masked on purpose (Decision 4).
- Reversal signal: a prose word that people need on the page is masked often, or a key is found in clear in the store.

## Sources

- lex-redact-redesign.md (Decision 1-4, Trade-offs, the THREAT line) and its scripts, kept outside the repo.
- ADR 0032 (the agent-tree store and its privacy rules).
- [The agent-tree README](../../home/tools/agent-tree/README.md), Privacy.
