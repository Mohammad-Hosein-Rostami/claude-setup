// Purpose: text from outside (input, files) made safe to print on a row or line: control characters removed, ASCII stand-ins in
//   ASCII mode, a cut at a word boundary, and JSON with raw C1 and format characters escaped.
// Exports: cleanText(text, look); cutWords(text, max, look); jsonText(value).
// Invariants: pure (no I/O); imports nothing; in ASCII mode cleanText returns no byte above 0x7E.

// C0 and C1 controls, line and paragraph separators, and the invisible format characters (bidi marks, overrides and isolates,
// zero-width space, word joiner, BOM) that would reorder or hide neighbouring words of a row (review SEC-4); ZWNJ (U+200C) and
// ZWJ (U+200D) stay, since Persian words and emoji need them and they move nothing (review SEC-9)
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]|[\p{Cf}--[\u200c\u200d]]/gv;
const NOT_ASCII = /[^ -~]/gu;
const COMBINING_MARKS = /\p{M}/gu;
const RAW_IN_JSON = /[\u007f-\u009f\u2028\u2029]|\p{Cf}/gu; // JSON.stringify leaves these raw: a terminal may act on C1 or bidi marks
/** The ASCII stand-ins of the characters the board's own texts use (separators, ellipsis, arrows, dashes, quotes, bar and tree marks). */
const ASCII_STAND_IN = {
  '·': '-', '•': '*', '●': '*', '…': '...', '↑': '^', '↓': 'v', '←': '<', '→': '>', '–': '-', '—': '-', '‘': "'", '’': "'", '“': '"',
  '”': '"', '█': '#', '▓': '#', '▒': '#', '░': '.', '│': '|', '├': '|', '└': '`', '▸': '>', '✓': 'ok', '⚠': '!', '×': 'x',
};
/** Any other non-ASCII character (Persian, emoji): `?` would read as a question or an unknown value, so a plain blank mark. */
const UNKNOWN_CHAR = '_';
const WORD_BOUNDARY = /[\s\-/_]/;

/**
 * @returns {string} a text from outside (input, files) with control characters gone and, in ASCII mode, every non-ASCII character
 *   as its stand-in: an accent dropped (`café` -> `cafe`), ASCII_STAND_IN, else UNKNOWN_CHAR; never `?` (review, fix round 7)
 */
export function cleanText(text, look) {
  const plain = String(text ?? '').replace(CONTROL_CHARS, ' ');
  if (!look.ascii) return plain;
  return plain.normalize('NFKD').replace(COMBINING_MARKS, '').replace(NOT_ASCII, (char) => ASCII_STAND_IN[char] ?? UNKNOWN_CHAR);
}

/**
 * A text cut to `max` characters at a word boundary, ending with the cut mark (the screenshot's "Write road" and "Land r9-tui, i"
 * were cut mid-word). A space, `-`, `/` or `_` is a boundary, taken only when at least two thirds of the room stays (so "Step1
 * impl: faster-slow-tests" keeps the lane name, review S1); with none there the text is cut inside the word.
 * @param {string} text an already cleaned text
 * @param {number} max the most characters kept, the cut mark included
 * @param {ReturnType<typeof lookOf>} look the terminal (its cut mark)
 * @returns {string} the text, at most `max` characters
 */
export function cutWords(text, max, look) {
  const chars = [...String(text ?? '').trim()];
  if (chars.length <= max) return chars.join('');
  const room = Math.max(0, max - [...look.glyph.cut].length);
  const head = chars.slice(0, room + 1);
  const boundary = head.findLastIndex((char) => WORD_BOUNDARY.test(char));
  const kept = (boundary >= Math.ceil((room * 2) / 3) ? head.slice(0, boundary) : chars.slice(0, room)).join('');
  return `${kept.replace(/[\s,;:.\-·]+$/u, '')}${look.glyph.cut}`;
}

const unicodeEscape = (char) => [...Array(char.length).keys()].map((at) => `\\u${char.charCodeAt(at).toString(16).padStart(4, '0')}`).join('');
/** `value` as indented JSON with RAW_IN_JSON as \u escapes: they can only stand inside strings, so the JSON stays valid and exact. */
export const jsonText = (value) => JSON.stringify(value, null, 2).replace(RAW_IN_JSON, unicodeEscape);
