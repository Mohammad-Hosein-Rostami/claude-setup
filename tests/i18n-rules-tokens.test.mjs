// Closes the gap in tests/i18n-rules.test.mjs: it pins a rule's values with `line.includes(value)`, so a longer value that contains
// the pinned one (`10.12em`, `1.55`, `130% over 700`, `#h_baselines_old`) or a wrong value beside the right ones still passes.
// Here a pinned value must be a whole token, rule 9 must open with `Never`, and rule 8 may hold exactly the WCAG 1.4.12 numbers. The matchers are small functions
// in this file, tried on crafted lines (each wrong build must fail by itself, each rewording must pass), then on the real files.
// Invariant: each rule is the one line starting `N. ` in its file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');

const SKILL = 'home/skills/i18n-build/SKILL.md';
const STANDARD = 'home/standards/i18n.md';

// The pinned values of tests/i18n-rules.test.mjs (that file exports nothing and runs its cases on import), except that rule 14 pins
// `stay LTR` (a line that says `stay RTL, never LTR` keeps the bare `LTR` but says the opposite). Rule 9 must also open with `Never`
// (see OPENING) and, in LABELED, each rule 8 spacing value belongs to its own spacing clause.
const SKILL_VALUES = {
  1: ['dir=auto'],
  2: ['Isolate numbers'],
  3: ['margin-inline'],
  4: ['never mirror logos'],
  5: ['3+ lines'],
  6: ['200-300% up to 10 characters, 130% over 70'],
  7: ['Arabic and Thai'],
  8: ['line height 1.5', 'paragraph spacing 2x', '0.12em', '0.16em', '1.4.12'],
  9: ['letter-spacing', 'Arabic-script'],
  10: ['font-synthesis: none'],
  11: ['+2 pt'],
  12: ['Intl'],
  13: ['ICU message'],
  14: ['phone, email, URL', 'stay LTR'],
};
// A rule that says `Never set X` says the opposite when `Never` moves behind the value (`Set X. Never mind.`), so it must open the rule.
const OPENING = { 9: 'Never' };
// Rule 8 pairs each spacing value with its own spacing: the clause of the value holds a word of its own spacing and none of the other
// (`letter spacing is 0.12em`, `0.12em letter spacing`, `tracking 0.12em` and `word gap 0.16em` all hold; a swap of the two values fails).
// The spec pins the values, not the labels, so only the stem of each label counts (`letter`/`tracking`, `word`).
const LETTER_WORDS = /letter|tracking/i;
const WORD_WORDS = /word/i;
const LABELED = [
  { name: 'letter spacing', value: '0.12em', own: LETTER_WORDS, other: WORD_WORDS },
  { name: 'word spacing', value: '0.16em', own: WORD_WORDS, other: LETTER_WORDS },
];
const STANDARD_VALUES = {
  7: ['https://www.w3.org/TR/alreq/#h_baselines'],
  8: ['line height 1.5', 'paragraph spacing 2x', '0.12em', '0.16em'],
};

// A pinned value is a whole token: it must not run on into the text before or after it. The text before may not end in a letter,
// digit, `.`, `_`, `%`, `+`, `:`, `-`, `/` or `#` (that would make `10.12em` of `0.12em`, `13+ lines` of `3+ lines`, `1200-300%`
// or `+200-300%` of `200-300%`, `view-source:https://...` of `https://...`). The text after may not start with a letter, digit,
// `_`, `%`, `+`, `-`, `/`, `#`, `?`, `=`, `&`, `~`, or with a `.`, `:`, `,` or `;` that a letter or digit follows (that would make
// `1.55` of `1.5`, `70,000` and `70,5` of `70`, `none,auto` of `none`, `#h_baselines_old` and `#h_baselines,x` of `#h_baselines`,
// `0.12em-x` of `0.12em`); a closing `.`, `:`, `,`, `;`, `)` or backtick (followed by a space or the end) is fine. One rule serves every value: the numbers and the URL extend by digits, `.`, `_`, `-`, `%`,
// `+`, `:` and `/`; the words by letters; a value with spaces by its first and last character.
const EXTENDS_BEFORE = /[\p{L}\p{N}._%+:/#-]$/u;
const EXTENDS_AFTER = /^(?:[\p{L}\p{N}_%+/#?=&~-]|[.:,;][\p{L}\p{N}])/u;

/** The places where `value` occurs in `line` as a whole token. */
function tokenStarts(line, value) {
  const starts = [];
  for (let at = line.indexOf(value); at !== -1; at = line.indexOf(value, at + 1)) {
    const before = line.slice(0, at);
    const after = line.slice(at + value.length);
    if (!EXTENDS_BEFORE.test(before) && !EXTENDS_AFTER.test(after)) starts.push(at);
  }
  return starts;
}

/** True when `value` occurs in `line` at least once as a whole token. */
const hasToken = (line, value) => tokenStarts(line, value).length > 0;

/** True when the text of rule `number` (after `N. `) opens with `word` as a whole token. */
function opensWith(line, number, word) {
  const text = line.slice(`${number}. `.length);
  return text.startsWith(word) && !EXTENDS_AFTER.test(text.slice(word.length));
}

/** The pinned values that `line` does not hold as a whole token. */
const missingTokens = (line, values) => values.filter((value) => !hasToken(line, value));

// A clause ends at `and`, a comma, semicolon, bracket or a full stop followed by a space; `0.12em` and `1.4.12` have no such stop.
const CLAUSE_BREAK = /\band\b|[,;()]|[.!?](?=\s|$)/gi;

/** The clause of `line` that holds the text from `start` to `end`. */
function clauseAround(line, start, end) {
  const breaks = [...line.matchAll(CLAUSE_BREAK)];
  const before = breaks.filter((hit) => hit.index + hit[0].length <= start).pop();
  const after = breaks.find((hit) => hit.index >= end);
  return line.slice(before ? before.index + before[0].length : 0, after ? after.index : line.length);
}

/** True when a whole-token `value` sits in a clause with a word of its own spacing and none of the other spacing. */
function hasLabeledValue(line, { value, own, other }) {
  return tokenStarts(line, value).some((at) => {
    const clause = clauseAround(line, at, at + value.length);
    return own.test(clause) && !other.test(clause);
  });
}

/** The label and value pairs of `LABELED` that `line` does not hold. */
const missingLabeled = (line) => LABELED.filter((pair) => !hasLabeledValue(line, pair)).map(({ name, value }) => `${name} ${value}`);

// Rule 8 may hold only the WCAG 1.4.12 numbers. A number is its digits with the unit or letters on it (`1.5` is not `1.5x`, `2x`
// is not `2`), so a wrong value beside the right ones adds a token. The rule number, every URL (`WCAG22`) and the version label
// `WCAG 2.2` are not values.
const NUMBER = /\d+(?:\.\d+)*[\p{L}%]*/gu;
const SKILL_NUMBERS = { required: ['1.5', '2x', '0.12em', '0.16em', '1.4.12'], optional: [] };
const STANDARD_NUMBERS = { required: ['1.5', '2x', '0.12em', '0.16em'], optional: ['1.4.12'] }; // the standard cites SC 1.4.12 in its source

/** The distinct numbers of a rule line. */
function numberTokens(line) {
  const text = line.replace(/^\d+\. /, '').replace(/https?:\/\/\S+/g, ' ').replaceAll('WCAG 2.2', ' ');
  return [...new Set(text.match(NUMBER) ?? [])];
}

/** The required numbers the line lacks and the numbers it holds beyond the required and optional ones. */
function numberProblems(line, { required, optional }) {
  const tokens = numberTokens(line);
  return {
    missing: required.filter((token) => !tokens.includes(token)),
    extra: tokens.filter((token) => !required.includes(token) && !optional.includes(token)),
  };
}

/** Returns the one line of `text` that starts with `number` and a dot; fails when there are none or several. */
function ruleLine(text, number) {
  const lines = text.split(/\r?\n/).filter((line) => line.startsWith(`${number}. `));
  assert.equal(lines.length, 1, `rule ${number}: one line starting "${number}. "`);
  return lines[0];
}

// Crafted lines in the shape of the real rules. Each wrong build below is one edit of them.
const SKILL_5 = '5. A paragraph of 3+ lines aligns by its own language; a short block aligns by the interface direction. Check: rule only.';
const SKILL_6 = '6. Leave room for text growth: 200-300% up to 10 characters, 130% over 70; no fixed widths on text. Check: `clipped-text`.';
const SKILL_8 = '8. Text survives line height 1.5, paragraph spacing 2x the font size, letter spacing 0.12em and word spacing 0.16em (WCAG 2.2 1.4.12). Check: rule, with the overflow findings.';
const SKILL_9 = '9. Never set `letter-spacing` on Arabic-script text. Check: by hand.';
const SKILL_10 = '10. Turn off faux bold and italic: font-synthesis: none on every face. Check: by hand.';
const SKILL_14 = '14. Typed phone, email, URL and code values stay LTR; placeholders follow the page. Check: `bidi-field`, `bidi-placeholder`.';
const STANDARD_7 = '7. Leave vertical room: Arabic and Thai ascenders and descenders exceed Latin ones. Check: `clipped-text` (height). Source: https://www.w3.org/TR/alreq/#h_baselines (section 7.4, "Baselines, line height, etc.")';
const STANDARD_8 = '8. Text survives line height 1.5, paragraph spacing 2x the font size, letter spacing 0.12em and word spacing 0.16em. Check: rule, with the overflow findings. Source: https://www.w3.org/WAI/WCAG22/Understanding/text-spacing.html (SC 1.4.12)';
const ALREQ = STANDARD_VALUES[7][0];
const WCAG_VALUES = SKILL_VALUES[8].slice(0, 4);

// How a pinned value gets longer: text glued before it or after it.
const GLUED_BEFORE = ['x', '1', '.', '_', '%', '-', '/', '+', ':', '#'];
const GLUED_AFTER = ['x', '1', '_old', '-x', '%', '/x', '#a', '.5', '.x', '+', ':x', ':1', ',5', ',000', ',auto', ';x'];
const PINNED_VALUES = [...new Set([...Object.values(SKILL_VALUES), ...Object.values(STANDARD_VALUES)].flat())];

test('the token matcher accepts the crafted base lines, so every wrong build below starts from a pass', () => {
  assert.deepEqual(missingTokens(SKILL_5, SKILL_VALUES[5]), []);
  assert.deepEqual(missingTokens(SKILL_6, SKILL_VALUES[6]), []);
  assert.deepEqual(missingTokens(SKILL_8, SKILL_VALUES[8]), []);
  assert.deepEqual(missingTokens(STANDARD_7, STANDARD_VALUES[7]), []);
  assert.deepEqual(missingTokens(STANDARD_8, STANDARD_VALUES[8]), []);
  assert.deepEqual(missingLabeled(SKILL_8), []);
  assert.deepEqual(missingLabeled(STANDARD_8), []);
  assert.deepEqual(numberProblems(SKILL_8, SKILL_NUMBERS), { missing: [], extra: [] });
  assert.deepEqual(numberProblems(STANDARD_8, STANDARD_NUMBERS), { missing: [], extra: [] });
});

for (const value of PINNED_VALUES) {
  test(`token matcher holds "${value}" in sentence positions and rejects it as part of a longer value`, () => {
    for (const line of [value, `see ${value}.`, `(${value})`, `\`${value}\``, `a ${value}, b`, `${value};`, `${value}: b`, `a ${value} b`]) {
      assert.ok(hasToken(line, value), `should hold: ${line}`);
    }
    for (const glued of GLUED_BEFORE) assert.equal(hasToken(`a ${glued}${value} b`, value), false, `should not hold: ${glued}${value}`);
    for (const glued of GLUED_AFTER) assert.equal(hasToken(`a ${value}${glued} b`, value), false, `should not hold: ${value}${glued}`);
  });
}

test('token matcher finds a whole token even when a longer form of the value comes first', () => {
  assert.ok(hasToken('1.55 and then 1.5, done', '1.5'));
  assert.equal(hasToken('1.55 and 10.5 and 1.5x', '1.5'), false);
});

test('skill rule 5 fails when `3+ lines` becomes `13+ lines`', () => {
  assert.deepEqual(missingTokens(SKILL_5.replace('3+ lines', '13+ lines'), SKILL_VALUES[5]), ['3+ lines']);
});

test('skill rule 6 fails when `130% over 70` becomes `130% over 700`', () => {
  assert.deepEqual(missingTokens(SKILL_6.replace('over 70;', 'over 700;'), SKILL_VALUES[6]), SKILL_VALUES[6]);
});

test('skill rule 6 fails when `200-300%` becomes `1200-300%`', () => {
  assert.deepEqual(missingTokens(SKILL_6.replace('200-300%', '1200-300%'), SKILL_VALUES[6]), SKILL_VALUES[6]);
});

test('skill rule 8 fails when `0.12em` becomes `10.12em`', () => {
  const line = SKILL_8.replace('0.12em', '10.12em');
  assert.deepEqual(missingTokens(line, SKILL_VALUES[8]), ['0.12em']);
  assert.deepEqual(numberProblems(line, SKILL_NUMBERS), { missing: ['0.12em'], extra: ['10.12em'] });
});

test('skill rule 8 fails when line height `1.5` becomes `1.55`', () => {
  const line = SKILL_8.replace('line height 1.5,', 'line height 1.55,');
  assert.deepEqual(missingTokens(line, SKILL_VALUES[8]), ['line height 1.5']);
  assert.deepEqual(numberProblems(line, SKILL_NUMBERS), { missing: ['1.5'], extra: ['1.55'] });
});

test('standard rule 8 fails when line height `1.5` becomes `1.55`', () => {
  const line = STANDARD_8.replace('line height 1.5,', 'line height 1.55,');
  assert.deepEqual(missingTokens(line, STANDARD_VALUES[8]), ['line height 1.5']);
  assert.deepEqual(numberProblems(line, STANDARD_NUMBERS), { missing: ['1.5'], extra: ['1.55'] });
});

test('skill rule 6 fails when `200-300%` becomes `+200-300%`', () => {
  assert.deepEqual(missingTokens(SKILL_6.replace('200-300%', '+200-300%'), SKILL_VALUES[6]), SKILL_VALUES[6]);
});

test('standard rule 7 fails when the link gets the prefix view-source:', () => {
  assert.deepEqual(missingTokens(STANDARD_7.replace(ALREQ, `view-source:${ALREQ}`), STANDARD_VALUES[7]), STANDARD_VALUES[7]);
});

test('skill rule 9 fails when `Never` is removed, glued into another word or moved behind the value', () => {
  assert.ok(opensWith(SKILL_9, 9, OPENING[9]));
  assert.ok(opensWith(SKILL_9.replace('Never set', 'Never, set'), 9, OPENING[9]));
  for (const line of [
    SKILL_9.replace('Never set', 'Set'),
    SKILL_9.replace('Never set', 'Always set'),
    SKILL_9.replace('Never set', 'Nevertheless set'),
    SKILL_9.replace('Never set `letter-spacing` on Arabic-script text.', 'Set `letter-spacing` on Arabic-script text. Never mind.'),
  ]) {
    assert.deepEqual(missingTokens(line, SKILL_VALUES[9]), [], 'the values stay, only the opening word is gone');
    assert.equal(opensWith(line, 9, OPENING[9]), false, line);
  }
});

test('skill rule 14 fails when the values no longer stay LTR but the token LTR remains', () => {
  assert.deepEqual(missingTokens(SKILL_14, SKILL_VALUES[14]), []);
  assert.deepEqual(missingTokens(SKILL_14.replace('values stay LTR;', 'values stay RTL, never LTR;'), SKILL_VALUES[14]), ['stay LTR']);
  assert.deepEqual(missingTokens(SKILL_14.replace('stay LTR', 'stay LTRs'), SKILL_VALUES[14]), ['stay LTR']);
});

test('skill rule 6 fails when `70` is followed by more digits after a comma', () => {
  for (const longer of ['70,000', '70,5']) {
    assert.deepEqual(missingTokens(SKILL_6.replace('over 70;', `over ${longer};`), SKILL_VALUES[6]), SKILL_VALUES[6], longer);
  }
  assert.deepEqual(missingTokens(SKILL_6.replace('over 70;', 'over 70, then'), SKILL_VALUES[6]), []);
});

test('skill rule 10 fails when `none` is joined to another value by a comma', () => {
  assert.deepEqual(missingTokens(SKILL_10, SKILL_VALUES[10]), []);
  assert.deepEqual(missingTokens(SKILL_10.replace('none on', 'none,auto on'), SKILL_VALUES[10]), SKILL_VALUES[10]);
  assert.deepEqual(missingTokens(SKILL_10.replace('none on', 'none;auto on'), SKILL_VALUES[10]), SKILL_VALUES[10]);
});

test('rule 8 fails when the letter spacing and word spacing values are swapped', () => {
  for (const [name, base, values, numbers] of [['skill', SKILL_8, SKILL_VALUES[8], SKILL_NUMBERS], ['standard', STANDARD_8, STANDARD_VALUES[8], STANDARD_NUMBERS]]) {
    const line = base.replace('letter spacing 0.12em', 'letter spacing 0.16em').replace('word spacing 0.16em', 'word spacing 0.12em');
    assert.deepEqual(missingTokens(line, values), [], `${name}: the whole-token check alone still passes`);
    assert.deepEqual(numberProblems(line, numbers), { missing: [], extra: [] }, `${name}: the number set alone still passes`);
    assert.deepEqual(missingLabeled(line), ['letter spacing 0.12em', 'word spacing 0.16em'], name);
    assert.deepEqual(missingLabeled(base.replace('letter spacing 0.12em', 'letter spacing 0.012em')), ['letter spacing 0.12em'], name);
    assert.deepEqual(missingLabeled(base.replace('word spacing 0.16em', 'word spacing 10.16em')), ['word spacing 0.16em'], name);
  }
});

test('rule 8 labels may be reworded: hyphen, `of`, `is`, colon, value first, other names, other order of the two clauses', () => {
  for (const line of [
    '8. Use letter-spacing of 0.12em and word-spacing: 0.16em.',
    '8. Word spacing 0.16em, letter spacing at 0.12em (WCAG 2.2 1.4.12).',
    '8. Text survives word spacing to 0.16em;  letter spacing=0.12em',
    ...[SKILL_8, STANDARD_8].flatMap((base) => [
      base.replace('letter spacing 0.12em and word spacing 0.16em', 'letter spacing is 0.12em and word spacing is 0.16em'),
      base.replace('letter spacing 0.12em and word spacing 0.16em', '0.12em letter spacing and 0.16em word spacing'),
      base.replace('letter spacing 0.12em and word spacing 0.16em', 'tracking 0.12em and word gap 0.16em'),
    ]),
  ]) assert.deepEqual(missingLabeled(line), [], line);
});

test('rule 8 fails when a reworded spacing clause loses its value, swaps it or holds a value of the other spacing', () => {
  const reworded = ['letter spacing is 0.12em and word spacing is 0.16em', '0.12em letter spacing and 0.16em word spacing', 'tracking 0.12em and word gap 0.16em'];
  for (const text of reworded) {
    const line = SKILL_8.replace('letter spacing 0.12em and word spacing 0.16em', text);
    const swapped = line.replace('0.12em', 'TMP').replace('0.16em', '0.12em').replace('TMP', '0.16em');
    assert.deepEqual(missingLabeled(swapped), ['letter spacing 0.12em', 'word spacing 0.16em'], `swapped: ${text}`);
    assert.deepEqual(missingLabeled(line.replace('0.12em', '0.14em')), ['letter spacing 0.12em'], `changed: ${text}`);
    assert.deepEqual(numberProblems(line.replace('0.16em', '0.16em and 0.2em'), SKILL_NUMBERS).extra, ['0.2em'], `added: ${text}`);
  }
  assert.deepEqual(missingLabeled(SKILL_8.replace('letter spacing 0.12em and ', '')), ['letter spacing 0.12em'], 'dropped');
  assert.deepEqual(missingLabeled(SKILL_8.replace('letter spacing 0.12em and word spacing', 'spacing 0.12em and')), ['letter spacing 0.12em', 'word spacing 0.16em'], 'labels dropped');
});

for (const suffix of ['_old', '7', '/x', '#top', '?v=1', ',x', ';x']) {
  test(`standard rule 7 fails when the anchor becomes #h_baselines${suffix}`, () => {
    assert.deepEqual(missingTokens(STANDARD_7.replace(`${ALREQ} `, `${ALREQ}${suffix} `), STANDARD_VALUES[7]), STANDARD_VALUES[7]);
  });
}

test('standard rule 7 fails when the alreq source is cut or only its host stays', () => {
  assert.deepEqual(missingTokens(STANDARD_7.replace(ALREQ, 'https://www.w3.org/TR/alreq/'), STANDARD_VALUES[7]), STANDARD_VALUES[7]);
  assert.deepEqual(missingTokens(STANDARD_7.replace(ALREQ, ''), STANDARD_VALUES[7]), STANDARD_VALUES[7]);
});

// A wrong WCAG value is added beside the right ones: every pinned value is still there, only the set of numbers changes.
for (const wrong of ['1.2', '1.5x', '0.14em', '0.12', '2', '3x', '0.016em', '1.5em']) {
  test(`skill rule 8 fails with the wrong value ${wrong} beside the right ones`, () => {
    const line = SKILL_8.replace('(WCAG', `and ${wrong} (WCAG`);
    assert.deepEqual(missingTokens(line, SKILL_VALUES[8]), [], 'the landed value check still passes');
    assert.deepEqual(numberProblems(line, SKILL_NUMBERS), { missing: [], extra: [wrong] });
  });

  test(`standard rule 8 fails with the wrong value ${wrong} beside the right ones`, () => {
    const line = STANDARD_8.replace('. Check', ` and ${wrong}. Check`);
    assert.deepEqual(missingTokens(line, STANDARD_VALUES[8]), [], 'the landed value check still passes');
    assert.deepEqual(numberProblems(line, STANDARD_NUMBERS), { missing: [], extra: [wrong] });
  });
}

test('rule 8 fails when one of the four WCAG values is dropped', () => {
  for (const value of WCAG_VALUES) {
    const token = value.replace(/^.* /, '');
    assert.deepEqual(numberProblems(SKILL_8.replace(value, 'x'), SKILL_NUMBERS).missing, [token], `skill ${value}`);
    assert.deepEqual(numberProblems(STANDARD_8.replace(value, 'x'), STANDARD_NUMBERS).missing, [token], `standard ${value}`);
  }
});

test('skill rule 8 fails when 1.4.12 is dropped, a changed criterion number is extra, and the standard may omit it', () => {
  assert.deepEqual(numberProblems(SKILL_8.replace('1.4.12', 'SC'), SKILL_NUMBERS).missing, ['1.4.12']);
  assert.deepEqual(numberProblems(SKILL_8.replace('1.4.12', '1.4.11'), SKILL_NUMBERS), { missing: ['1.4.12'], extra: ['1.4.11'] });
  assert.deepEqual(numberProblems(STANDARD_8.replace('(SC 1.4.12)', ''), STANDARD_NUMBERS), { missing: [], extra: [] });
  assert.deepEqual(numberProblems(STANDARD_8.replace('1.4.12', '1.4.11'), STANDARD_NUMBERS), { missing: [], extra: ['1.4.11'] });
});

test('skill rule 8 fails when the WCAG version label changes to another number', () => {
  assert.deepEqual(numberProblems(SKILL_8.replace('WCAG 2.2', 'WCAG 2.1'), SKILL_NUMBERS), { missing: [], extra: ['2.1'] });
});

test('rule 8 passes when its prose is reworded and its values stay', () => {
  const reworded = [
    '8. The text must still work with line height 1.5, paragraph spacing 2x the font size, letter spacing 0.12em and word spacing 0.16em, as WCAG 2.2 1.4.12 asks. Check: by hand.',
    '8. Check word spacing 0.16em, letter spacing 0.12em, paragraph spacing 2x and line height 1.5 (1.4.12).',
    '8. Text survives line height 1.5, paragraph spacing 2x the font size, letter spacing 0.12em and word spacing 0.16em. WCAG 2.2 SC 1.4.12 (https://www.w3.org/WAI/WCAG22/Understanding/text-spacing.html). ',
  ];
  for (const line of reworded) {
    assert.deepEqual(missingTokens(line, SKILL_VALUES[8]), [], line);
    assert.deepEqual(numberProblems(line, SKILL_NUMBERS), { missing: [], extra: [] }, line);
  }
  const standard = [
    '8. Keep line height 1.5, paragraph spacing 2x the font size, letter spacing 0.12em and word spacing 0.16em. Check: rule. Source: https://www.w3.org/WAI/WCAG22/Understanding/text-spacing.html',
    '8. Text survives line height 1.5, paragraph spacing 2x the font size, letter spacing 0.12em and word spacing 0.16em (WCAG 2.2 SC 1.4.12). Check: rule.',
  ];
  for (const line of standard) {
    assert.deepEqual(missingTokens(line, STANDARD_VALUES[8]), [], line);
    assert.deepEqual(numberProblems(line, STANDARD_NUMBERS), { missing: [], extra: [] }, line);
  }
});

test('rule lines are found with CRLF endings, a blank line, a trailing space and a re-wrapped intro', () => {
  const intro = ['These are the rules of the skill, read 2026-11-30.', 'They apply only when a product ships more than', 'one language or direction.'];
  const rewrapped = ['These are the rules of the skill, read 2026-11-30. They apply only when a product', 'ships more than one language or direction.'];
  for (const lines of [intro, rewrapped]) {
    for (const eol of ['\n', '\r\n']) {
      const text = [...lines, '', `${SKILL_6} `, '', SKILL_8, ''].join(eol);
      assert.deepEqual(missingTokens(ruleLine(text, 6), SKILL_VALUES[6]), [], `eol ${JSON.stringify(eol)}`);
      assert.deepEqual(missingTokens(ruleLine(text, 8), SKILL_VALUES[8]), []);
      assert.deepEqual(numberProblems(ruleLine(text, 8), SKILL_NUMBERS), { missing: [], extra: [] });
    }
  }
});

test('a rule line that is missing or written twice fails', () => {
  assert.throws(() => ruleLine(`${SKILL_5}\n${SKILL_8}`, 6), /rule 6/);
  assert.throws(() => ruleLine(`${SKILL_8}\n${SKILL_8}`, 8), /rule 8/);
});

for (const [number, values] of Object.entries(SKILL_VALUES)) {
  test(`i18n-build rule ${number} holds ${values.join(', ')} as whole tokens`, () => {
    const line = ruleLine(read(SKILL), number);
    assert.deepEqual(missingTokens(line, values), [], `rule ${number}: ${line}`);
  });
}

for (const [number, word] of Object.entries(OPENING)) {
  test(`i18n-build rule ${number} opens with ${word}`, () => {
    const line = ruleLine(read(SKILL), number);
    assert.ok(opensWith(line, number, word), `rule ${number}: ${line}`);
  });
}

for (const [number, values] of Object.entries(STANDARD_VALUES)) {
  test(`standards/i18n.md rule ${number} holds ${values.join(', ')} as whole tokens`, () => {
    const line = ruleLine(read(STANDARD), number);
    assert.deepEqual(missingTokens(line, values), [], `rule ${number}: ${line}`);
  });
}

test('i18n-build rule 8 holds exactly the WCAG 1.4.12 numbers', () => {
  const line = ruleLine(read(SKILL), 8);
  assert.deepEqual(numberProblems(line, SKILL_NUMBERS), { missing: [], extra: [] }, line);
});

test('standards/i18n.md rule 8 holds exactly the four WCAG 1.4.12 numbers', () => {
  const line = ruleLine(read(STANDARD), 8);
  assert.deepEqual(numberProblems(line, STANDARD_NUMBERS), { missing: [], extra: [] }, line);
});

test('i18n-build rule 8 pairs letter spacing with 0.12em and word spacing with 0.16em', () => {
  const line = ruleLine(read(SKILL), 8);
  assert.deepEqual(missingLabeled(line), [], line);
});

test('standards/i18n.md rule 8 pairs letter spacing with 0.12em and word spacing with 0.16em', () => {
  const line = ruleLine(read(STANDARD), 8);
  assert.deepEqual(missingLabeled(line), [], line);
});
