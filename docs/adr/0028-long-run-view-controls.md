# 0028: the long-run view takes control actions behind a per-launch key

- Status: superseded by [0033](0033-remove-long-run.md) (2026-11-29), which removes long-run. It read: accepted.
  Date: 2026-11-29. Supersedes in part 0015 (driver 4, "read-only").

## Context

`long-run view` (ADR 0015) shows the runs in a browser on 127.0.0.1, read-only. Steering a run (answer a question, send a
message, approve a step, pause, stop, resume) needs a terminal. The owner asked for those actions in the browser view, a
resume button included, with a confirm dialog that says it spends usage (plan long-run-control, decision 10).

A server on a loopback port that can act on runs is reachable by more than the owner's page:

- any web page in the owner's browser can send it requests (CSRF);
- a page on a domain that resolves to 127.0.0.1 can talk to it as if it were the same site (DNS rebinding);
- another local user, or a process, can connect to the port.

## Drivers

1. The owner steers a run from the page with the same results as the CLI.
2. No web page, rebinding page or other local user can make it act.
3. No account, no new dependency, nothing leaves the machine.
4. Simple code: one route that calls the CLI's own functions.

## Options

- A. The CLI only: the page stays read-only and shows the commands to paste. Safe, but fails driver 1.
- B. The page, with `POST /api/control` behind a per-launch key, an `Origin` check and a JSON body (chosen).
- C. A native app or a browser extension: no web origin to defend, but a new stack to build and keep (drivers 3 and 4).

## Decision

B. Each launch of `view` makes a 32-byte random key (base64url) and opens `http://127.0.0.1:<port>/?k=<key>#<run>`; it also
prints that URL, for `--no-open`. `POST /api/control` takes `{action, run, step?, text?, now?}` with action `answer`, `tell`,
`approve`, `pause`, `stop` or `resume`, and runs the CLI function of that command (`now` is `tell --now`). It runs only when
every check passes, in this order:

1. the Host header is `127.0.0.1:<port>` or `localhost:<port>` (403), against DNS rebinding;
2. the view has a key: a server started without one (as in tests) answers every control POST with 403, controls off;
3. `Origin` is `http://127.0.0.1:<port>` or `http://localhost:<port>` (403), against CSRF;
4. the media type is `application/json` (415): a plain cross-site form cannot send it;
5. the `X-Long-Run-Key` header equals the key, compared with `timingSafeEqual` (403); a custom header forces a CORS preflight,
   and the server sends no CORS answer;
6. the body is at most 16 KB (413) and arrives within 10 s (408);
7. the body is JSON of the request schema (zod, strict) with a known action (400).

The CLI's error kinds map to statuses: UsageError 400, NotFound 404, RunBusy and the refusals 409, anything else 500 with
the message only. The answer is `{ok: true, lines}` (what the command printed) or `{error}`. Only `now` from a request
becomes a flag, so a request never names a file (`--message-file`) or runs a driver inside the view (`--foreground`).

A loses on driver 1 and C on drivers 3 and 4.

## Consequences

- Good: the owner answers, tells, approves, pauses, stops and resumes from the page, through the code the CLI uses, so both
  give the same result and the same refusals.
- Bad: the page can now start a driver: a resume (or an answer, tell or approve on a run with no live driver) spends usage.
  The driver runs detached and outlives the view, as from the CLI.
- Bad: the key is in the URL the browser is started with, so `ps` shows it for the moment the `open` process lives, and
  the browser's history keeps that URL. Both are accepted on a one-user machine: the key dies with the view, and each launch
  makes a new one. The page itself sends no referrer (`Referrer-Policy: no-referrer`).
- Reversal: the view used on a machine with other users, or a review finding a way past the checks; then go back to A.

## Sources

- plan-long-run-control.md, piece lrc-9 and the view-controls threat (the owner's reports folder, 2026-11-28).
- Code: home/tools/long-run/lib/web-view.mjs (`headerRefusal`, `readBody`, `controlAnswer`), lib/cli-control.mjs and
  lib/cli-run.mjs (the commands it calls).
