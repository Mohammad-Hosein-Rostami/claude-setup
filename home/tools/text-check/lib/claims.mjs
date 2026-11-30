// Purpose: the meaning checker of text-check: splits markdown into folded sentences, finds a section by heading words and
//   tests claims (key words that must be present or absent within one sentence) against them.
// Exports: ClaimError, foldText, parseClaim, sectionOf, sentencesOf, checkText.
// Invariants: pure functions over strings; reads no file and runs nothing; a bad claim throws ClaimError, a check kind the
//   CLI never builds throws a plain Error.
const WORD_CHAR = /[a-z0-9]/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const TABLE_DELIMITER = /^\s*\|[\s:|-]+\|?\s*$/;
const TABLE_ROW = /^\s*\|/;
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s/;
const SENTENCE_BREAK = /(?<=[.!?])\s+(?=[A-Z0-9`"'(*[])/;
const LINE_BREAK = /\r?\n/;
const FENCE = '```';
const FRONTMATTER_RULE = '---';
const QUOTE_LENGTH = 160;

/** Error for a claim that has no usable terms. */
export class ClaimError extends Error {
  name = 'ClaimError';
}

/**
 * Lowercases text, drops backticks and asterisks, and turns every whitespace run into one space.
 * @param {string} text
 * @returns {string} the folded text, trimmed
 */
export function foldText(text) {
  return text.toLowerCase().replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
}

function parseTerm(part, spec) {
  const isAbsent = part.startsWith('!');
  const body = isAbsent ? part.slice(1) : part;
  const alternatives = body.split('|').map(foldText).filter(Boolean);
  if (alternatives.length === 0) throw new ClaimError(`claim needs terms joined by &: ${spec}`);
  return { alternatives, isAbsent };
}

/**
 * Parses a claim: terms joined by `&`, each term one or more wordings joined by `|`; a term starting with `!` must be absent.
 * @param {string} spec
 * @returns {{ terms: { alternatives: string[], isAbsent: boolean }[] }}
 * @throws {ClaimError} when the spec is empty, has an empty part, or a part with no wording
 */
export function parseClaim(spec) {
  const terms = String(spec)
    .split('&')
    .map((part) => parseTerm(part.trim(), spec));
  return { terms };
}

const isWordChar = (char) => char !== undefined && WORD_CHAR.test(char);

// A wording that starts (ends) with a letter or digit must not continue a longer word: `5 minutes` misses `15 minutes`.
function occursAsWord(sentence, alternative) {
  const startsWithWord = WORD_CHAR.test(alternative[0]);
  const endsWithWord = WORD_CHAR.test(alternative.at(-1));
  for (let at = sentence.indexOf(alternative); at !== -1; at = sentence.indexOf(alternative, at + 1)) {
    const startsClean = !startsWithWord || !isWordChar(sentence[at - 1]);
    const endsClean = !endsWithWord || !isWordChar(sentence[at + alternative.length]);
    if (startsClean && endsClean) return true;
  }
  return false;
}

function termHolds(sentence, term) {
  const occurs = term.alternatives.some((alternative) => occursAsWord(sentence, alternative));
  return occurs !== term.isAbsent;
}

const heldTerms = (sentence, claim) => claim.terms.filter((term) => termHolds(sentence, term)).length;

const holdersOf = (sentences, claim) => sentences.filter((sentence) => heldTerms(sentence, claim) === claim.terms.length);

const splitLines = (text) => text.split(LINE_BREAK);

const isFence = (line) => line.trimStart().startsWith(FENCE);

function headingsOf(lines) {
  const headings = [];
  let isInFence = false;
  lines.forEach((line, index) => {
    if (isFence(line)) isInFence = !isInFence;
    const match = isInFence ? null : HEADING.exec(line);
    if (match) headings.push({ index, level: match[1].length, text: foldText(match[2]) });
  });
  return headings;
}

/**
 * Finds the section of the first heading (outside fenced blocks) whose folded text contains the folded words.
 * @param {string} markdown
 * @param {string} words heading words
 * @returns {string | null} the heading line and the lines up to the next heading of the same or a higher level; null when no heading holds the words
 */
export function sectionOf(markdown, words) {
  const lines = splitLines(markdown);
  const headings = headingsOf(lines);
  const wanted = foldText(words);
  const start = headings.find((heading) => heading.text.includes(wanted));
  if (!start) return null;
  const end = headings.find((heading) => heading.index > start.index && heading.level <= start.level);
  return lines.slice(start.index, end?.index ?? lines.length).join('\n');
}

function skipFrontmatter(lines) {
  if (lines[0]?.trim() !== FRONTMATTER_RULE) return lines;
  const close = lines.findIndex((line, index) => index > 0 && line.trim() === FRONTMATTER_RULE);
  return close === -1 ? lines : lines.slice(close + 1);
}

const splitBlock = (blockLines) => blockLines.join(' ').split(SENTENCE_BREAK);

// Lines outside fenced blocks: a blank line or a heading ends a block; a list item or a table row starts one.
function proseSentences(lines) {
  const parts = [];
  let block = [];
  const endBlock = () => {
    parts.push(splitBlock(block));
    block = [];
  };
  for (const line of lines) {
    if (TABLE_DELIMITER.test(line)) continue;
    if (HEADING.test(line) || line.trim() === '') endBlock();
    else if (TABLE_ROW.test(line)) {
      endBlock();
      parts.push(splitBlock([line]));
    } else if (LIST_ITEM.test(line)) {
      endBlock();
      block = [line];
    } else block.push(line);
  }
  endBlock();
  return parts.flat();
}

// An unclosed fence runs to the end of the text.
function closingFenceIndex(lines, openIndex) {
  const close = lines.findIndex((line, index) => index > openIndex && isFence(line));
  return close === -1 ? lines.length : close;
}

function rawSentencesOf(lines) {
  const parts = [];
  let prose = [];
  for (let index = 0; index < lines.length; index++) {
    if (!isFence(lines[index])) {
      prose.push(lines[index]);
      continue;
    }
    parts.push(proseSentences(prose));
    prose = [];
    const close = closingFenceIndex(lines, index);
    parts.push(lines.slice(index + 1, close).join(' '));
    index = close;
  }
  parts.push(proseSentences(prose));
  return parts.flat();
}

/**
 * Splits markdown into folded sentences: frontmatter, headings and table delimiter rows are skipped, a fenced block is one
 * sentence, a table row is one block, and the other blocks are split after . ! or ? before a capital, digit or opener.
 * @param {string} markdown
 * @returns {string[]} the non-empty folded sentences in text order
 */
export function sentencesOf(markdown) {
  const lines = skipFrontmatter(splitLines(markdown));
  return rawSentencesOf(lines).map(foldText).filter(Boolean);
}

const pass = (line) => ({ ok: true, line: `ok ${line}` });
const fail = (line) => ({ ok: false, line: `FAIL ${line}` });

function checkSection(words, scope) {
  return scope === null ? fail(`section: ${words} (no heading holds it)`) : pass(`section: ${words}`);
}

function describeClosest(claim, sentences) {
  if (sentences.length === 0) return 'no sentence';
  const best = sentences.reduce((a, b) => (heldTerms(b, claim) > heldTerms(a, claim) ? b : a));
  return `closest: "${best.slice(0, QUOTE_LENGTH)}"`;
}

function verdictHas(spec, claim, sentences, holders) {
  if (holders.length > 0) return pass(`has: ${spec}`);
  return fail(`has: ${spec} (${describeClosest(claim, sentences)})`);
}

function verdictOnce(spec, claim, sentences, holders) {
  if (holders.length === 1) return pass(`once: ${spec}`);
  return fail(`once: ${spec} (${holders.length} sentences hold it)`);
}

function verdictNone(spec, claim, sentences, holders) {
  if (holders.length === 0) return pass(`none: ${spec}`);
  return fail(`none: ${spec} ("${holders[0].slice(0, QUOTE_LENGTH)}")`);
}

const CLAIM_VERDICTS = { has: verdictHas, once: verdictOnce, none: verdictNone };

function checkClaim(scope, { kind, spec }) {
  const claim = parseClaim(spec);
  if (scope === null) return fail(`${kind}: ${spec} (no section)`);
  const sentences = sentencesOf(scope);
  return CLAIM_VERDICTS[kind](spec, claim, sentences, holdersOf(sentences, claim));
}

function checkSentenceCount(scope, count) {
  if (scope === null) return fail(`sentences: ${count} (no section)`);
  const found = sentencesOf(scope).length;
  return found === count ? pass(`sentences: ${count}`) : fail(`sentences: ${count} expected, ${found} found`);
}

function checkInScope(scope, check) {
  if (check.kind === 'sentences') return checkSentenceCount(scope, check.count);
  if (!Object.hasOwn(CLAIM_VERDICTS, check.kind)) throw new Error(`unknown check kind: ${check.kind}`);
  return checkClaim(scope, check);
}

/**
 * Runs the checks in order against the markdown. A `section` check sets the scope for the checks after it (a missing section
 * fails them with `(no section)`); `whole` resets the scope to the whole text and adds no result.
 * @param {string} markdown
 * @param {{ kind: 'section', words: string } | { kind: 'whole' } | { kind: 'has' | 'once' | 'none', spec: string } | { kind: 'sentences', count: number }} checks
 * @returns {{ ok: boolean, line: string }[]} one result per check except `whole`, in check order
 * @throws {ClaimError} for a claim without terms
 * @throws {Error} for a check kind that is not listed above
 */
export function checkText(markdown, checks) {
  const results = [];
  let scope = markdown;
  for (const check of checks) {
    if (check.kind === 'whole') scope = markdown;
    else if (check.kind === 'section') {
      scope = sectionOf(markdown, check.words);
      results.push(checkSection(check.words, scope));
    } else results.push(checkInScope(scope, check));
  }
  return results;
}
