// Masks every token-shaped text before the harness prints, logs or writes it (owner rule: never a token in a log, a result or a
// commit). Exports: REDACTED, registerSecret(value), redact(text), redactedSlice(text, maxChars), redactJson(value).
// What is masked: Anthropic keys and OAuth tokens (`sk-ant-...`, any kind), `Bearer <value>`, the value of an HTTP header line whose
// name ends in `api-key`, `authorization` or `-token` (`x-api-key: ...`, `Authorization: Basic ...`, after any run of spaces and
// its scheme word if any), and the value of any JSON or JS field or `NAME=value` pair whose name, hyphens allowed and of any
// length, says token, secret, key, password or authorization (`"accessToken": "..."`, `'x-api-key': '...'`,
// `CLAUDE_CODE_OAUTH_TOKEN=...`); a field name may be in double or single quotes. A quoted value is masked up to its closing quote
// and keeps its quotes (`x-api-key: "<redacted>"`); an escaped quote inside (`"a\"b"`) does not end it, and with no closing quote
// on its line the rest of the line is masked. Ordinary text masked too: a quoted or `=` value whose name says token
// (`"max-tokens": "4096"`, `api-key=see-docs`), and the rest of a line after a secret name and a quote left open.
// The stream of a `claude` child is redacted line by line before it is written, so a checker never reads a raw token either.
// The runner's own login token (CLAUDE_CODE_OAUTH_TOKEN, env.mjs) is masked by its value too, whatever its shape, wherever it
// shows up, and so is every value registered at run time (registerSecret: the token the runner read from the claude-account
// store, review round 3).
// The rows are kept here, not imported from agent-tree's redact.mjs: the two tables differ (this one masks <name>-token: header
// lines; agent-tree's adds key blocks and GitHub, AWS and Slack tokens). The name and value rules are copied from it; a change to
// one is made to the other.
// A text is always masked before it is cut (redactedSlice, report.mjs): a cut through a value of no known shape would leave a
// part the exact-value mask no longer matches (review round 4, R3).
// Invariants: reads nothing but that one env value and the registered values (held in memory only, never written); masking is
// idempotent (redact(redact(x)) === redact(x)); linear on hostile text: each name run is read once, from its start, and each
// value once; non-string input is turned into a string first.

export const REDACTED = '<redacted>';
const LOGIN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN'; // env.mjs LOGIN_ENV (not imported: env.mjs loads the account tool)
const MIN_SECRET_CHARS = 8; // a shorter value would mask ordinary words

// The name rows read a name as one whole run of name characters, of any length: the lookahead captures the run and \k<name>
// takes it, and the engine never steps back into a lookahead (ECMA-262), so a long hyphenated run costs one pass, not one per
// split; a run is read only from its start ((?<![\w-])).
const SECRET_WORD = '(?:token|secret|password|passwd|api[_-]?key|authorization)';
// a secret's field or variable name, hyphens allowed ("x-api-key", api-key=): a run that holds a secret word
const SECRET_NAME = String.raw`(?<![\w-])(?=[\w-]*?${SECRET_WORD})(?=(?<name>[\w-]+))\k<name>`;
// an HTTP header line's name: a run that ends in a header word; -token needs its hyphen so prose like tokens: 12k is kept
const HEADER_NAME = String.raw`(?<![\w-])(?=(?<name>[\w-]+))\k<name>(?<=api[_-]?key|authorization|-token)`;
// the scheme words an Authorization value may start with (RFC 9110): a scheme, a space, the secret
const AUTH_SCHEME = '(?:bearer|basic|token|bot|dpop|negotiate|ssws|apikey)';
// a quoted value: from its quote, with the backslashes before it when the text is JSON quoted again (\"), to the same quote with
// the same backslashes and no other backslash before them, so an escaped quote inside (\" in "a\"b") does not end it; with no
// such quote on its line, to the line end. A value that is <redacted> whole is skipped.
const QUOTED_VALUE = String.raw`(?<open>\\{0,8}["'])(?!<redacted>(?:\k<open>|[\r\n]|$))(?:(?!(?<!\\)\k<open>)[^\r\n])*(?<close>(?<!\\)\k<open>)?`;
// the value after a header name or NAME=: quoted (QUOTED_VALUE), else up to a space or quote; one that is <redacted> whole
// is skipped, one that only starts with it is masked (PASSWORD=<redacted>x)
const ASSIGNED_VALUE = String.raw`(?:${QUOTED_VALUE}|(?!\\{0,8}["'])(?!<redacted>(?![^\s"']))[^\s"']+)`;
// the mask keeps the value's quotes, so a second pass sees where it ends (the open and close groups are empty when unquoted)
const VALUE_MASK = `$<open>${REDACTED}$<close>`;
const PATTERNS = [
  // an Anthropic key or OAuth token of any kind (sk-ant-api03-..., sk-ant-oat01-..., sk-ant-ort01-...)
  [/sk-ant-[A-Za-z0-9_-]+/g, REDACTED],
  // an HTTP bearer credential, in a header or in prose
  [/\b(Bearer)\s+(?!<redacted>)[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`],
  // an HTTP header line's value, after any run of spaces and its scheme word if any (a Bearer value the row above masked is
  // skipped); a quoted value is masked whole, its scheme word too: Authorization: "Basic x" -> Authorization: "<redacted>"
  [new RegExp(String.raw`(?<lead>${HEADER_NAME}:[ \t]*(?:${AUTH_SCHEME}[ \t]+)?)(?!${AUTH_SCHEME}\s)${ASSIGNED_VALUE}`, 'gi'), `$<lead>${VALUE_MASK}`],
  // a JSON or JS field whose name says it holds a secret, its name in double or single quotes, also in JSON quoted again:
  // "accessToken": "value", 'x-api-key': 'value', \"password\": \"value\"
  // ("apiKeySource": "none" names where a login came from, not a secret: a name ending in "source" is kept)
  [new RegExp(String.raw`(?<lead>(?<key>\\{0,8}["'])${SECRET_NAME}(?<!source)\k<key>\s*:\s*)${QUOTED_VALUE}`, 'gi'), `$<lead>${VALUE_MASK}`],
  // an env-style pair whose name says it holds a secret: NAME=value
  [new RegExp(String.raw`(?<lead>${SECRET_NAME}=)${ASSIGNED_VALUE}`, 'gi'), `$<lead>${VALUE_MASK}`],
];

const registered = new Set();

/** Masks this exact value from now on, in every text redact() sees (a value shorter than MIN_SECRET_CHARS is ignored). */
export function registerSecret(value) {
  if (typeof value === 'string' && value.length >= MIN_SECRET_CHARS) registered.add(value);
}

/**
 * @param {unknown} text anything about to be printed or written
 * @returns {string} the text with every token-shaped part replaced by REDACTED
 */
export function redact(text) {
  const values = [process.env[LOGIN_ENV] ?? '', ...registered].filter((value) => value.length >= MIN_SECRET_CHARS);
  const masked = values.reduce((out, value) => out.split(value).join(REDACTED), String(text ?? ''));
  return PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), masked);
}

/**
 * @param {unknown} text a text a check line shows only the start of (a deny, a report, a command from a transcript)
 * @param {number} maxChars how much of it is shown
 * @returns {string} the text redacted first, then cut to maxChars
 */
export const redactedSlice = (text, maxChars) => redact(text).slice(0, maxChars);

/**
 * @param {unknown} value a value about to be written as JSON (results.json)
 * @returns {string} its pretty JSON, redacted
 */
export const redactJson = (value) => redact(JSON.stringify(value, null, 2));
