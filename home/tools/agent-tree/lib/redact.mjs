// Masks the secrets a transcript may quote, before agent-tree stores its text (ADR 0036): private key blocks as whole spans,
// then a table of named values and token shapes. Best effort: a secret in no shape on the list is kept.
// Exports: SECRET_SHAPES ([pattern, replacement] rows, applied in order after the key blocks), redact(text) -> string.
// Invariants: pure (no fs, no env, no clock). redact(redact(x)) === redact(x): a value row skips a value that is `<redacted>`
// whole (a quoted value is masked inside its quotes, so the mask's end shows), and masks one that only starts with
// `<redacted>`; no token row matches inside `<redacted>`. Linear on hostile text: every quantifier a row can repeat on is
// bounded or a single class run, and the key-block loop searches for a missing END line only once.

const REDACTED = '<redacted>';
const KEY_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/gi;
const KEY_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/gi;
const STRING_END = /(?<!\\)"/g;
const LINE_BREAK = /[\r\n]/;

/**
 * Finds where a key block that starts at `from` ends: past its END line, else at the closing quote of the JSON string it sits
 * in (a JSON string holds no real line break, so a quote with none before it ends the string), else at the end of the text.
 * @param {string} text - the whole text
 * @param {number} from - the index right after the block's BEGIN line
 * @param {{ hasNoEnd: boolean }} search - set once no END line follows, so later blocks skip that search
 * @returns {number} the index right after the block
 */
function keyBlockEnd(text, from, search) {
  if (!search.hasNoEnd) {
    KEY_END.lastIndex = from;
    const end = KEY_END.exec(text);
    if (end) return end.index + end[0].length;
    search.hasNoEnd = true;
  }
  STRING_END.lastIndex = from;
  const quote = STRING_END.exec(text);
  if (quote && !LINE_BREAK.test(text.slice(from, quote.index))) return quote.index;
  return text.length;
}

/**
 * Replaces each private key block with `<redacted>`, whatever lies between BEGIN and END (headers, escapes, quoting), so no
 * header or escape form can end the mask early. A loop, not one regex, so each block costs one search.
 * @param {string} text - the text to mask
 * @returns {string} the text with every key block masked
 */
function maskKeyBlocks(text) {
  const search = { hasNoEnd: false };
  let masked = '';
  let from = 0;
  KEY_BEGIN.lastIndex = 0;
  for (let begin = KEY_BEGIN.exec(text); begin; begin = KEY_BEGIN.exec(text)) {
    const stop = keyBlockEnd(text, begin.index + begin[0].length, search);
    masked += text.slice(from, begin.index) + REDACTED;
    from = stop;
    KEY_BEGIN.lastIndex = stop;
  }
  return masked + text.slice(from);
}

// A secret's field or variable name, any case (`x-api-key` through the free prefix); `...source` names (such as `apiKeySource`)
// say where a key came from, not hold one.
const SECRET_NAME = '[A-Za-z0-9_-]{0,64}(?:token|secret|password|passwd|api[_-]?key|private_?key|authorization)'
  + '[A-Za-z0-9_-]{0,64}(?<!source)';
// The value of `NAME=value` or a header line: quoted up to its quote on the same line, else up to a space or quote. It is
// skipped only when it is `<redacted>` whole, so `PASSWORD=<redacted>hunter2` is masked. Its quote is captured (group 2 or
// 3; the name is group 1) and kept around the mask (VALUE_MASK): `TOKEN="x", next` becomes `TOKEN="<redacted>", next`, which a
// second pass skips, where `TOKEN=<redacted>, next` would be read as the value `<redacted>,`.
const ASSIGNED_VALUE = String.raw`(?:(")(?!<redacted>")[^"\n]*"|(')(?!<redacted>')[^'\n]*'|(?!<redacted>(?![^\s"']))[^\s"']+)`;
const VALUE_MASK = `$2$3${REDACTED}$2$3`;
// An HTTP header line's name (`x-api-key:`, `Authorization:`), at the start of a name, so a match never starts inside one;
// the set is narrow, so prose such as `tokens: 12k` is kept.
const HEADER_NAME = String.raw`(?<![\w-])[\w-]{0,64}(?:api[_-]?key|authorization)`;
// The scheme words an Authorization value may start with (RFC 9110 credentials: a scheme, a space, the secret).
const AUTH_SCHEME = '(?:bearer|basic|token|bot|dpop|negotiate|ssws|apikey)';

// The rows that mask a whole value come first, so a value is masked whole before a token row can mask only its known start
// (`ghp_...` stops at a `_`).
export const SECRET_SHAPES = [
  // A token of 8 or more characters with at least one digit or symbol, so prose such as "bearer of bad news" is kept; one that
  // starts with `<redacted>` is masked whole.
  [/\b(Bearer|Basic)\s+(?:<redacted>)?(?=[A-Za-z0-9._~+/=-]{0,512}[0-9._~+/=-])[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  // GitHub's `Authorization: token <t>` header; its token may hold `_` (`ghp_...`).
  [/\b(Authorization:\s{0,8}token)\s+(?:<redacted>)?[\w.~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  // A header line's value, after its scheme word if any: one the rows above kept (a raw key, a bearer token of letters only).
  [new RegExp(String.raw`(${HEADER_NAME}:[ \t]{0,8}(?:${AUTH_SCHEME}[ \t]+)?)(?!${AUTH_SCHEME}\s)${ASSIGNED_VALUE}`, 'gi'),
    `$1${VALUE_MASK}`],
  // A JSON field, also inside JSON quoted again (up to 8 backslashes before each quote); its value up to a quote or line end.
  [new RegExp(String.raw`(\\{0,8}"${SECRET_NAME}\\{0,8}"\s*:\s*\\{0,8}")(?!<redacted>(?![^"\n]))[^"\n]*`, 'gi'), `$1${REDACTED}`],
  [new RegExp(String.raw`\b([A-Z0-9_]{0,64}(?:TOKEN|SECRET|PASSWORD|KEY)[A-Z0-9_]{0,64})=${ASSIGNED_VALUE}`, 'g'),
    `$1=${VALUE_MASK}`],
  [new RegExp(String.raw`\b(${SECRET_NAME})=${ASSIGNED_VALUE}`, 'gi'), `$1=${VALUE_MASK}`],
  [/sk-ant-[A-Za-z0-9_-]*/g, REDACTED],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, REDACTED],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, REDACTED],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
];

/**
 * Masks every private key block, then each SECRET_SHAPES match, with `<redacted>`, so no store line holds a secret a
 * transcript quoted. Over-masking beats a leak: a key block with no END line masks the rest of its JSON string or text.
 * @param {unknown} text - any value; a non-string is read as its String form
 * @returns {string} the redacted text
 */
export function redact(text) {
  return SECRET_SHAPES.reduce((masked, [shape, replacement]) => masked.replace(shape, replacement), maskKeyBlocks(String(text)));
}
