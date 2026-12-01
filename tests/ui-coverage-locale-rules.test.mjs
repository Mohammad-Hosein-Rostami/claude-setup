// Tests for `localeChecks: "rules"` of ui-coverage (lib/cells.mjs, states.mjs, scaffold.mjs, shape.mjs, init.mjs, check.mjs,
// report.mjs): the cells a locale after the first demands, the `audit: "locale"` scaffold tag, the shape and reason rules, the
// init defaults, the advice for a record that fills no cell, the `locale checks:` report line, and the `init` flags of the real
// CLI (the only part that spawns: temp folders, a clean environment).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cellKey, cellLabel, expandMatrix, expectedCells, frameWidthUpdate, mergeResults } from '../home/tools/ui-coverage/lib/cells.mjs';
import { checkMatrix } from '../home/tools/ui-coverage/lib/check.mjs';
import { fromMatrix, initMatrix, parseLocaleChecks, parseWidths } from '../home/tools/ui-coverage/lib/init.mjs';
import { formatReport } from '../home/tools/ui-coverage/lib/report.mjs';
import { scaffoldStates } from '../home/tools/ui-coverage/lib/scaffold.mjs';
import { validateRules, validateStructure } from '../home/tools/ui-coverage/lib/shape.mjs';
import { TEXT_STATES, isTextState } from '../home/tools/ui-coverage/lib/states.mjs';
import { reasonVerdictProblems } from '../home/tools/ui-coverage/lib/verdicts.mjs';
import { cleanEnv } from './clean-env.mjs';
import { makeTempDir } from './temp-dir-helpers.mjs';

const CLI = fileURLToPath(new URL('../home/tools/ui-coverage/ui-coverage.mjs', import.meta.url));

const LOCALE_WIDTHS_REASON = 'owner 2026-11-30: other languages are checked by rules and cheap checks, not a full run per language';
const SURFACE_ID = 's';
const FIRST = 'en';
const LATER = 'fa';

const LOCALES = [{ tag: FIRST, dir: 'ltr' }, { tag: LATER, dir: 'rtl' }];
const control = (id, controlClass, states) => ({ id, class: controlClass, states });
const BUTTON = control('b', 'button', ['hover', 'loading']);
const withControls = (...controls) => [{ id: SURFACE_ID, kind: 'screen', source: 'src/s.tsx', controls }];

/** The matrix of the brief: locales en and fa, widths 1 2 3, rules for fa at 1 and 3, one surface with the button `b`. */
const rulesMatrix = (extra = {}, controls = [BUTTON]) => ({
  locales: LOCALES,
  widths: [1, 2, 3],
  localeChecks: 'rules',
  localeWidths: [1, 3],
  surfaces: withControls(...controls),
  ...extra,
});

/** Labels of the cells a locale demands, in matrix order. */
const labelsOf = (matrix, locale) => expectedCells(matrix).filter((cell) => cell.locale === locale).map(cellLabel);
/** The label list of `[state, width]` pairs in one locale of the one surface: the expected side is built from plain values. */
const wanted = (locale, pairs) => pairs.map(([state, width]) => cellLabel({ surface: SURFACE_ID, state, locale, width }));

// ---- cells: what each locale demands ----

test('the first locale demands every cell at every width and a later locale only rest and the text states at localeWidths', () => {
  const matrix = rulesMatrix();
  assert.deepEqual(labelsOf(matrix, FIRST), wanted(FIRST, [
    ['rest', 1], ['rest', 2], ['rest', 3],
    ['b:hover', 1], ['b:hover', 2], ['b:hover', 3],
    ['b:loading', 1], ['b:loading', 2], ['b:loading', 3],
  ]));
  assert.deepEqual(labelsOf(matrix, LATER), wanted(LATER, [['rest', 1], ['rest', 3], ['b:loading', 1], ['b:loading', 3]]));
  assert.equal(expectedCells(matrix).length, 13);
});

test('a later locale gets no paint-only state: hover is demanded in the first locale only', () => {
  const states = expectedCells(rulesMatrix()).filter((cell) => cell.state === 'b:hover').map((cell) => cell.locale);
  assert.deepEqual(states, [FIRST, FIRST, FIRST]);
});

test('with three locales only the first is full and both later ones get the cheap cells', () => {
  const matrix = rulesMatrix({ locales: [...LOCALES, { tag: 'de', dir: 'ltr' }] });
  assert.equal(labelsOf(matrix, FIRST).length, 9);
  assert.deepEqual(labelsOf(matrix, 'de'), wanted('de', [['rest', 1], ['rest', 3], ['b:loading', 1], ['b:loading', 3]]));
  assert.deepEqual(labelsOf(matrix, LATER), wanted(LATER, [['rest', 1], ['rest', 3], ['b:loading', 1], ['b:loading', 3]]));
});

test('later-locale widths follow the order of widths and name a width once, however localeWidths is ordered or repeated', () => {
  const matrix = rulesMatrix({ localeWidths: [3, 1, 1] });
  assert.deepEqual(labelsOf(matrix, LATER), wanted(LATER, [['rest', 1], ['rest', 3], ['b:loading', 1], ['b:loading', 3]]));
});

test('stateWidths narrows the text states of a later locale to the localeWidths it shares', () => {
  const matrix = rulesMatrix({ stateWidths: [1, 2] });
  assert.deepEqual(labelsOf(matrix, LATER), wanted(LATER, [['rest', 1], ['rest', 3], ['b:loading', 1]]));
  assert.deepEqual(labelsOf(matrix, FIRST), wanted(FIRST, [
    ['rest', 1], ['rest', 2], ['rest', 3], ['b:hover', 1], ['b:hover', 2], ['b:loading', 1], ['b:loading', 2],
  ]));
});

test('when stateWidths shares no localeWidth the text states are demanded at the first stateWidths width, not the last', () => {
  const matrix = rulesMatrix({ localeWidths: [1], stateWidths: [2, 3] });
  assert.deepEqual(labelsOf(matrix, LATER), wanted(LATER, [['rest', 1], ['b:loading', 2]]));
});

test('when stateWidths shares no localeWidth a select still keeps its open state at the stateWidths fallback', () => {
  const select = control('sel', 'select', ['focus', 'open']);
  const matrix = rulesMatrix({ stateWidths: [2], localeWidths: [1, 3] }, [select]);
  assert.deepEqual(labelsOf(matrix, LATER), wanted(LATER, [['rest', 1], ['rest', 3], ['sel:open', 2]]));
});

test('every state of a control of class other is a text state in a later locale', () => {
  const matrix = rulesMatrix({}, [control('o', 'other', ['hover', 'zap'])]);
  assert.deepEqual(labelsOf(matrix, LATER), wanted(LATER, [
    ['rest', 1], ['rest', 3], ['o:hover', 1], ['o:hover', 3], ['o:zap', 1], ['o:zap', 3],
  ]));
});

test('a matrix without localeChecks, or with localeChecks full, demands today\'s cells in every locale', () => {
  const everything = (locale) => wanted(locale, [
    ['rest', 1], ['rest', 2], ['rest', 3], ['b:hover', 1], ['b:hover', 2], ['b:hover', 3], ['b:loading', 1], ['b:loading', 2], ['b:loading', 3],
  ]);
  for (const edit of [{ localeChecks: undefined, localeWidths: undefined }, { localeChecks: 'full', localeWidths: [1] }, { localeChecks: undefined, localeWidths: [1] }]) {
    const matrix = rulesMatrix(edit);
    assert.deepEqual(labelsOf(matrix, FIRST), everything(FIRST));
    assert.deepEqual(labelsOf(matrix, LATER), everything(LATER));
    assert.equal(expectedCells(matrix).length, 18);
  }
});

test('a single locale demands the same cells with rules as without', () => {
  const one = { locales: [LOCALES[0]] };
  const withRules = expectedCells(rulesMatrix(one)).map(cellKey);
  assert.equal(withRules.length, 9);
  assert.deepEqual(withRules, expectedCells(rulesMatrix({ ...one, localeChecks: undefined, localeWidths: undefined })).map(cellKey));
});

test('an rtl later locale still gets its rest cells', () => {
  const rtl = expectedCells(rulesMatrix()).filter((cell) => cell.locale === LATER && cell.state === 'rest').map((cell) => cell.width);
  assert.deepEqual(rtl, [1, 3]);
});

test('expandMatrix writes todo cells for exactly the demanded cells', () => {
  const matrix = rulesMatrix();
  const expanded = expandMatrix(matrix);
  assert.deepEqual(expanded.cells.map(cellKey), expectedCells(matrix).map(cellKey));
  assert.ok(expanded.cells.every((cell) => cell.status === 'todo'));
});

// ---- states: TEXT_STATES and isTextState ----

test('TEXT_STATES lists exactly the states that show translated text', () => {
  assert.deepEqual(TEXT_STATES, ['open', 'option-hover', 'selected', 'error', 'filled', 'success', 'loading', 'empty', 'shown']);
});

test('isTextState: a paint state of a button is not text, a loading button and an open select are', () => {
  assert.equal(isTextState('button', 'hover'), false);
  assert.equal(isTextState('button', 'loading'), true);
  assert.equal(isTextState('select', 'open'), true);
});

test('isTextState: every state of class other is text, whatever the letter case or spacing of the class', () => {
  assert.equal(isTextState('other', 'zap'), true);
  assert.equal(isTextState('Other', 'hover'), true);
  assert.equal(isTextState('button', 'zap'), false);
  assert.equal(isTextState(undefined, 'hover'), false);
});

// ---- scaffold: audit "locale" on later locales only ----

const auditsOf = (states) => states.map((entry) => `${entry.state}|${entry.locale}|${entry.widths.join(',')}|${'audit' in entry ? entry.audit : '-'}`);

test('scaffold tags each entry of a later locale audit "locale" and leaves the first locale untagged', () => {
  const { states } = scaffoldStates(rulesMatrix());
  assert.deepEqual(auditsOf(states), [
    'rest|en|1,2,3|-', 'b:hover|en|1,2,3|-', 'b:loading|en|1,2,3|-',
    'rest|fa|1,3|locale', 'b:loading|fa|1,3|locale',
  ]);
});

test('scaffold finds the first locale whatever the letter case of its tag, and tags the later one whatever the case of its own', () => {
  for (const locales of [[{ tag: 'EN', dir: 'ltr' }, { tag: LATER, dir: 'rtl' }], [{ tag: FIRST, dir: 'ltr' }, { tag: 'FA', dir: 'rtl' }]]) {
    const { states } = scaffoldStates(rulesMatrix({ locales }));
    const [base, later] = locales.map((locale) => locale.tag);
    assert.deepEqual(auditsOf(states), [
      `rest|${base}|1,2,3|-`, `b:hover|${base}|1,2,3|-`, `b:loading|${base}|1,2,3|-`,
      `rest|${later}|1,3|locale`, `b:loading|${later}|1,3|locale`,
    ]);
  }
});

test('scaffold tags nothing when the matrix has no localeChecks or localeChecks full', () => {
  for (const edit of [{ localeChecks: undefined, localeWidths: undefined }, { localeChecks: 'full', localeWidths: [1] }]) {
    const { states } = scaffoldStates(rulesMatrix(edit));
    assert.equal(states.length, 6);
    assert.ok(states.every((entry) => !('audit' in entry)), JSON.stringify(states));
  }
});

test('scaffold tags nothing for a single locale under rules: its only locale is the first', () => {
  const { states } = scaffoldStates(rulesMatrix({ locales: [LOCALES[0]] }));
  assert.deepEqual(auditsOf(states), ['rest|en|1,2,3|-', 'b:hover|en|1,2,3|-', 'b:loading|en|1,2,3|-']);
});

test('scaffold keeps an existing entry as it is, with or without audit, and tags only the entries it adds', () => {
  const plainFa = { surface: SURFACE_ID, state: 'rest', locale: LATER, widths: [1], url: '/old', steps: [] };
  const taggedEn = { surface: SURFACE_ID, state: 'rest', locale: FIRST, widths: [1], url: '/en', steps: [], audit: 'locale' };
  const { states, added } = scaffoldStates(rulesMatrix(), { defaults: {}, states: [plainFa, taggedEn] });
  assert.deepEqual(states.slice(0, 2), [plainFa, taggedEn]);
  assert.equal(added, 3);
  assert.deepEqual(auditsOf(states.slice(2)), ['b:hover|en|1,2,3|-', 'b:loading|en|1,2,3|-', 'b:loading|fa|1,3|locale']);
});

// ---- shape: localeChecks, localeWidths, localeWidthsReason ----

const sound = (extra = {}) => ({ ...rulesMatrix(), localeWidthsReason: LOCALE_WIDTHS_REASON, ...extra });
const messagesOf = (problems) => problems.map((p) => p.message);

test('validateStructure refuses rules with empty, missing or foreign localeWidths', () => {
  for (const localeWidths of [[], undefined, [1, 4], 'all']) {
    const problems = validateStructure(sound({ localeWidths }));
    assert.deepEqual(messagesOf(problems), ['localeWidths must be a non-empty subset of widths (localeChecks "rules")'], JSON.stringify(localeWidths));
    assert.equal(problems[0].code, 'shape');
  }
});

test('validateStructure accepts rules with localeWidths inside widths', () => {
  assert.deepEqual(validateStructure(sound()), []);
  assert.deepEqual(validateStructure(sound({ localeWidths: [2] })), []);
});

test('validateStructure refuses a localeChecks that is neither full nor rules', () => {
  assert.deepEqual(messagesOf(validateStructure(sound({ localeChecks: 'bogus' }))), ['localeChecks must be full or rules']);
});

test('validateStructure accepts localeChecks full and an absent localeChecks, with no localeWidths', () => {
  assert.deepEqual(validateStructure(sound({ localeChecks: 'full', localeWidths: undefined, localeWidthsReason: undefined })), []);
  assert.deepEqual(validateStructure(sound({ localeChecks: undefined, localeWidths: undefined, localeWidthsReason: undefined })), []);
});

const localeWidthProblems = (matrix) => validateRules(matrix).filter((p) => p.code === 'locale-widths');

test('validateRules refuses a blank or missing localeWidthsReason', () => {
  for (const localeWidthsReason of ['', '   ', undefined]) {
    assert.deepEqual(messagesOf(localeWidthProblems(sound({ localeWidthsReason }))), ['localeChecks "rules" needs localeWidthsReason'], JSON.stringify(localeWidthsReason));
  }
});

test('validateRules names the stateWidths reason before the localeWidths reason when both are blank', () => {
  const problems = validateRules(sound({ stateWidths: [1, 2], stateWidthsReason: ' ', localeWidthsReason: '' }));
  assert.deepEqual(messagesOf(problems.filter((p) => ['state-widths', 'locale-widths'].includes(p.code))), [
    'stateWidths needs stateWidthsReason',
    'localeChecks "rules" needs localeWidthsReason',
  ]);
});

test('validateRules accepts any written localeWidthsReason; a short one gets a no-verdict row until the final gate says yes', () => {
  assert.deepEqual(localeWidthProblems(sound({ localeWidthsReason: 'x' })), []);
  const [row, ...others] = reasonVerdictProblems(sound({ localeWidthsReason: 'x' }));
  assert.equal(row.code, 'no-verdict');
  assert.match(row.message, /^reason: x: no verdict yet: is this a real reason\? used at localeWidthsReason;/);
  assert.deepEqual(others, []);
  const judged = { by: 'pixel-qa', rows: { 'reason: x': 'yes' } };
  assert.deepEqual(reasonVerdictProblems({ ...sound({ localeWidthsReason: 'x' }), verdicts: judged }), []);
});

test('validateRules asks for no localeWidthsReason without rules', () => {
  assert.deepEqual(localeWidthProblems(sound({ localeChecks: 'full', localeWidthsReason: undefined })), []);
  assert.deepEqual(localeWidthProblems(sound({ localeChecks: undefined, localeWidthsReason: undefined })), []);
});

// ---- init: defaults and flags ----

const FRAMES_PATH = 'frames.json';
const frame = (node, width) => ({ node, name: `frame ${node}`, width, height: 900 });
const framesSource = (...widths) => ({ path: FRAMES_PATH, data: { file: 'KEY', frames: widths.map((width, i) => frame(`1:${i + 1}`, width)) } });
const initInput = (extra = {}) => ({ locales: LOCALES, widths: [320, 1280], surfaces: [SURFACE_ID], breakpoints: [], ...extra }); // a frames file needs breakpoints given, or none
const LOCALE_KEYS = ['localeChecks', 'localeWidths', 'localeWidthsReason'];

test('init --locale-checks rules writes the keys, with the smallest width and every frame width as the default localeWidths', () => {
  const matrix = initMatrix(initInput({ localeChecks: 'rules', framesSource: framesSource(500, 900) }));
  assert.equal(matrix.localeChecks, 'rules');
  assert.deepEqual(matrix.localeWidths, [320, 500, 900]);
  assert.equal(matrix.localeWidthsReason, LOCALE_WIDTHS_REASON);
});

test('init rules without frames defaults localeWidths to the smallest and the largest width', () => {
  const matrix = initMatrix(initInput({ widths: [320, 768, 1280], localeChecks: 'rules' }));
  assert.deepEqual(matrix.localeWidths, [320, 1280]);
});

test('init rules names a width once when a frame has the smallest width', () => {
  const matrix = initMatrix(initInput({ localeChecks: 'rules', framesSource: framesSource(320, 500) }));
  assert.deepEqual(matrix.localeWidths, [320, 500]);
});

test('init rules leaves a frame width that is not a positive integer out of the default localeWidths', () => {
  const notWidths = [null, 0, -5, 1.5, '700'];
  const matrix = initMatrix(initInput({ localeChecks: 'rules', framesSource: framesSource(...notWidths, 500) }));
  assert.deepEqual(matrix.localeWidths, [320, 500]);
});

test('init rules takes an explicit localeWidths list as given, frames or not', () => {
  const matrix = initMatrix(initInput({ widths: [320, 768, 1280], localeChecks: 'rules', localeWidths: [768], framesSource: framesSource(500) }));
  assert.deepEqual(matrix.localeWidths, [768]);
});

test('init writes no locale key without the flag or with full', () => {
  for (const localeChecks of [undefined, 'full']) {
    const matrix = initMatrix(initInput({ localeChecks, framesSource: framesSource(500) }));
    for (const key of LOCALE_KEYS) assert.equal(key in matrix, false, `${key} with ${localeChecks}`);
  }
});

test('init refuses localeWidths without rules', () => {
  assert.throws(() => initMatrix(initInput({ localeWidths: [320] })), (error) => error instanceof TypeError && /--locale-widths needs --locale-checks rules/.test(error.message));
  assert.throws(() => initMatrix(initInput({ localeChecks: 'full', localeWidths: [320] })), TypeError);
});

test('init rules gives a later locale cells only at its localeWidths and the first locale every width', () => {
  const matrix = initMatrix(initInput({ widths: [320, 768, 1280], localeChecks: 'rules' }));
  const widthsIn = (locale) => matrix.cells.filter((cell) => cell.locale === locale).map((cell) => cell.width);
  assert.deepEqual(widthsIn(FIRST), [320, 768, 1280]);
  assert.deepEqual(widthsIn(LATER), [320, 1280]);
});

test('parseLocaleChecks returns rules and full and refuses anything else naming --locale-checks', () => {
  assert.equal(parseLocaleChecks('rules'), 'rules');
  assert.equal(parseLocaleChecks('full'), 'full');
  for (const text of ['bogus', '', 'Rules', undefined]) {
    assert.throws(() => parseLocaleChecks(text), (error) => error instanceof TypeError && /--locale-checks/.test(error.message), String(text));
  }
});

// ---- check and report ----

const TEXT_FIELD_STATES = ['empty', 'focus', 'filled', 'error', 'success', 'disabled'];
const PHONE_FA_CELLS = 5; // rest + empty, filled, error, success: the text states, at each localeWidth
const checkable = () => ({
  locales: LOCALES,
  widths: [320, 768, 1280],
  localeChecks: 'rules',
  localeWidths: [320, 1280],
  localeWidthsReason: `  ${LOCALE_WIDTHS_REASON}  `,
  searched: { backend: ['rg -il "mjml|hbs" api/ -> 1 hit'], siblings: ['rg -il tel ../web -> 2 hits'], reference: ['rg -il "validatePhone" ../ref-app -> 1 hit'] },
  deliverable: { reviewUrl: 'http://localhost:4099/review', mockExcluded: 'go build; grep -c authmock bin/app -> 0' },
  surfaces: [
    { id: 'login', kind: 'screen', source: 'src/login.tsx', controls: [{ id: 'phone', class: 'text field', component: 'src/ds/TelephoneInput.tsx', mountedAt: 'src/login.tsx:12', states: TEXT_FIELD_STATES, reference: 'web/Tel.tsx' }] },
    { id: 'welcome-email', kind: 'email', source: 'api/tpl/welcome.mjml', controls: 'none: static copy only, no controls' },
  ],
  cells: [],
  verdicts: { by: 'pixel-qa', rows: Object.fromEntries(['reuse: login phone', 'reason: static copy only, no controls', 'reason: go build; grep -c authmock bin/app -> 0', `reason: ${LOCALE_WIDTHS_REASON}`].map((key) => [key, 'yes'])) },
});
const passing = (matrix = checkable()) => ({ ...expandMatrix(matrix), cells: expandMatrix(matrix).cells.map((cell) => ({ ...cell, status: 'pass', evidence: 'out/x.png' })) });
const codesOf = (result) => result.problems.map((p) => p.code);

test('check: a rules matrix whose cells are exactly the demanded ones has no problems', () => {
  const matrix = passing();
  assert.equal(matrix.cells.filter((cell) => cell.locale === LATER && cell.surface === 'login').length, PHONE_FA_CELLS * 2);
  assert.deepEqual(checkMatrix(matrix).problems, []);
});

test('check: a later-locale cell that rules do not demand is unknown, and a demanded one that is gone is missing', () => {
  const matrix = passing();
  const extra = { surface: 'login', state: 'phone:focus', locale: LATER, width: 320, status: 'pass', evidence: 'out/x.png', reason: '' };
  assert.deepEqual(codesOf(checkMatrix({ ...matrix, cells: [...matrix.cells, extra] })), ['unknown-cell']);
  const gone = matrix.cells.filter((cell) => !(cell.state === 'phone:error' && cell.locale === LATER && cell.width === 1280));
  assert.deepEqual(codesOf(checkMatrix({ ...matrix, cells: gone })), ['missing-cell']);
});

test('check exposes localeChecks as the widths and the trimmed reason for a rules matrix', () => {
  assert.deepEqual(checkMatrix(passing()).localeChecks, { widths: [320, 1280], reason: LOCALE_WIDTHS_REASON });
});

test('check gives stateWidths and localeChecks each its own reason when both lists carry one', () => {
  const STATE_REASON = 'owner 2026-11-30: text states are measured at the narrow and the middle width only';
  const matrix = passing({ ...checkable(), stateWidths: [320, 768], stateWidthsReason: `  ${STATE_REASON}  ` });
  const result = checkMatrix(matrix);
  assert.deepEqual(result.stateWidths, { widths: [320, 768], reason: STATE_REASON });
  assert.deepEqual(result.localeChecks, { widths: [320, 1280], reason: LOCALE_WIDTHS_REASON });
});

test('check exposes localeChecks null for a full matrix and for one without localeChecks', () => {
  assert.equal(checkMatrix(passing({ ...checkable(), localeChecks: 'full' })).localeChecks, null);
  const { localeChecks, localeWidths, localeWidthsReason, ...plain } = checkable();
  assert.equal(checkMatrix(passing(plain)).localeChecks, null);
});

const REPORT_RESULT = { problems: [], cells: [], counts: {}, notes: [], stateWidths: null };
const lineOf = (text, prefix) => text.split('\n').filter((line) => line.startsWith(prefix));

test('report prints the locale checks line with widths, text states only and the reason, in the default mode', () => {
  const text = formatReport({ ...REPORT_RESULT, localeChecks: { widths: [320, 1280], reason: LOCALE_WIDTHS_REASON } });
  assert.deepEqual(lineOf(text, 'locale checks:'), [`locale checks: rules at 320, 1280, text states only (${LOCALE_WIDTHS_REASON})`]);
});

test('report prints the locale checks line of a checked rules matrix', () => {
  const text = formatReport(checkMatrix(passing()));
  assert.deepEqual(lineOf(text, 'locale checks:'), [`locale checks: rules at 320, 1280, text states only (${LOCALE_WIDTHS_REASON})`]);
});

test('report prints no locale checks line when localeChecks is null or absent', () => {
  assert.deepEqual(lineOf(formatReport({ ...REPORT_RESULT, localeChecks: null }), 'locale checks:'), []);
  assert.deepEqual(lineOf(formatReport(REPORT_RESULT), 'locale checks:'), []);
});

// ---- cells: a record that fills no cell gets the locale advice ----

const unmatchedMessage = (matrix, record) => mergeResults(matrix, [{ surface: SURFACE_ID, status: 'pass', evidence: 'out/x.png', ...record }])
  .problems.filter((p) => p.code === 'unmatched-result').map((p) => p.message);
const unmatchedPrefix = (state, locale, width) => `result matches no cell: ${SURFACE_ID} ${state} ${locale} ${width} - `;

test('a record of a state a later locale does not demand is told to measure it in the first locale', () => {
  assert.deepEqual(unmatchedMessage(rulesMatrix(), { state: 'b:hover', locale: LATER, width: 1 }), [
    `${unmatchedPrefix('b:hover', LATER, 1)}state "b:hover" is not demanded in locale "fa": with localeChecks "rules" a locale after the first demands rest and the text states only; measure it in en`,
  ]);
});

test('a record of a later locale at a width outside localeWidths is told the localeWidths it is demanded at', () => {
  assert.deepEqual(unmatchedMessage(rulesMatrix(), { state: 'b:loading', locale: LATER, width: 2 }), [
    `${unmatchedPrefix('b:loading', LATER, 2)}state "b:loading" in locale "fa" is demanded only at width 1, 3 (localeWidths): measure it there`,
  ]);
});

test('the locale advice names the locale as the record spells it, whatever its letter case', () => {
  assert.deepEqual(unmatchedMessage(rulesMatrix(), { state: 'b:loading', locale: 'FA', width: 2 }), [
    `${unmatchedPrefix('b:loading', 'FA', 2)}state "b:loading" in locale "FA" is demanded only at width 1, 3 (localeWidths): measure it there`,
  ]);
});

test('a record of the first locale, in any letter case, gets the stateWidths advice and never the locale advice', () => {
  const matrix = rulesMatrix({ stateWidths: [1, 2] });
  const stateWidthsAdvice = 'state "b:hover" is demanded only at width 1, 2 (stateWidths): measure it there, or remove stateWidths';
  for (const locale of [FIRST, 'EN']) {
    assert.deepEqual(unmatchedMessage(matrix, { state: 'b:hover', locale, width: 3 }), [`${unmatchedPrefix('b:hover', locale, 3)}${stateWidthsAdvice}`], locale);
  }
});

test('a matrix without rules gives the stateWidths advice for a later locale too', () => {
  const matrix = rulesMatrix({ localeChecks: undefined, localeWidths: undefined, stateWidths: [1, 2] });
  assert.deepEqual(unmatchedMessage(matrix, { state: 'b:hover', locale: LATER, width: 3 }), [
    `${unmatchedPrefix('b:hover', LATER, 3)}state "b:hover" is demanded only at width 1, 2 (stateWidths): measure it there, or remove stateWidths`,
  ]);
});

test('the unknown-surface advice names each matrix surface once, however many cells it has', () => {
  const matrix = rulesMatrix();
  assert.ok(expectedCells(matrix).filter((cell) => cell.surface === SURFACE_ID).length > 1);
  assert.deepEqual(mergeResults(matrix, [{ surface: 'nope', state: 'rest', locale: FIRST, width: 1, status: 'pass', evidence: 'out/x.png' }])
    .problems.filter((p) => p.code === 'unmatched-result').map((p) => p.message), [
    `result matches no cell: nope rest en 1 - unknown surface "nope": use a matrix surface id (${SURFACE_ID})`,
  ]);
});

// ---- frames: a new frame width joins localeWidths when the caller asks ----

test('frameWidthUpdate and expandMatrix with joinLocaleWidths give a later locale its cells at a new frame width', () => {
  const frames = [{ node: '1:1', name: 'wide', width: 2 }];
  const matrix = rulesMatrix({ widths: [1, 3], localeWidths: [1] });
  assert.deepEqual(frameWidthUpdate(matrix, frames).localeWidths, [1, 2]);
  const joined = expandMatrix(matrix, frames, { joinLocaleWidths: true });
  assert.deepEqual(joined.localeWidths, [1, 2]);
  assert.deepEqual(joined.cells.filter((cell) => cell.locale === LATER).map(cellLabel), wanted(LATER, [['rest', 1], ['rest', 2], ['b:loading', 1], ['b:loading', 2]]));
  assert.deepEqual(expandMatrix(matrix, frames).localeWidths, [1]);
});

test('frameWidthUpdate lists the widths and the localeWidths in ascending numeric order, whatever the order of the frames', () => {
  const frames = [{ node: '1:1', name: 'wide', width: 900 }, { node: '1:2', name: 'mid', width: 500 }];
  const update = frameWidthUpdate(rulesMatrix({ widths: [320, 1280], localeWidths: [320, 1280] }), frames);
  assert.deepEqual(update.widths, [320, 500, 900, 1280]);
  assert.deepEqual(update.localeWidths, [320, 500, 900, 1280]);
});

// ---- init: --from copies the locale keys, the default list is ascending ----

test('init --from copies localeChecks, localeWidths and localeWidthsReason', () => {
  const copy = fromMatrix(sound({ localeWidths: [1, 3] }));
  assert.equal(copy.localeChecks, 'rules');
  assert.deepEqual(copy.localeWidths, [1, 3]);
  assert.equal(copy.localeWidthsReason, LOCALE_WIDTHS_REASON);
  assert.deepEqual(localeWidthProblems({ ...copy, surfaces: sound().surfaces }), []);
});

test('init --from copies no locale key from a matrix that has none', () => {
  const copy = fromMatrix(sound({ localeChecks: undefined, localeWidths: undefined, localeWidthsReason: undefined }));
  for (const key of LOCALE_KEYS) assert.equal(key in copy, false, key);
});

test('init lists the default localeWidths in ascending order, whatever the order of the frames', () => {
  const matrix = initMatrix(initInput({ localeChecks: 'rules', framesSource: framesSource(1000, 500) }));
  assert.deepEqual(matrix.localeWidths, [320, 500, 1000]);
});

test('parseWidths names the flag it is given in its error, and --widths by default', () => {
  assert.throws(() => parseWidths('abc', '--locale-widths'), (error) => error instanceof TypeError && error.message.startsWith('--locale-widths needs positive integers'));
  assert.throws(() => parseWidths('abc'), (error) => error instanceof TypeError && error.message.startsWith('--widths needs positive integers'));
});

// ---- check: na rules are unchanged under rules ----

const withCell = (matrix, state, locale, patch, width) => ({
  ...matrix,
  cells: matrix.cells.map((cell) => (cell.surface === 'login' && cell.state === state && cell.locale === locale && cell.width === width ? { ...cell, ...patch } : cell)),
});
const NA = { status: 'na', evidence: '', reason: 'not rendered at this width, shown by design' };

test('check: na in a later locale is a problem unless the first locale is na for the same cell, also under rules', () => {
  const judged = (matrix) => ({ ...matrix, verdicts: { by: 'pixel-qa', rows: { ...matrix.verdicts.rows, [`reason: ${NA.reason}`]: 'yes' } } });
  const lone = judged(withCell(passing(), 'rest', LATER, NA, 320));
  assert.deepEqual(codesOf(checkMatrix(lone)), ['na-locale']);
  const both = withCell(lone, 'rest', FIRST, NA, 320);
  assert.deepEqual(codesOf(checkMatrix(both)), []);
});

// ---- CLI: init flags ----

const initCli = (dir, ...args) => spawnSync(process.execPath, [CLI, 'init', join(dir, 'matrix.json'), '--locales', 'en:ltr,fa:rtl', '--widths', '320,768,1280', '--surfaces', SURFACE_ID, ...args], {
  encoding: 'utf8',
  env: cleanEnv({ HOME: dir, USERPROFILE: dir, TMPDIR: dir }),
});
const writtenMatrix = async (dir) => JSON.parse(await readFile(join(dir, 'matrix.json'), 'utf8'));

test('ui-coverage init --locale-checks rules --locale-widths writes the three keys and the later-locale cells', async () => {
  const dir = makeTempDir('ui-locale-init-');
  const result = initCli(dir, '--locale-checks', 'rules', '--locale-widths', '320,1280');
  assert.equal(result.status, 0, result.stderr);
  const matrix = await writtenMatrix(dir);
  assert.equal(matrix.localeChecks, 'rules');
  assert.deepEqual(matrix.localeWidths, [320, 1280]);
  assert.equal(matrix.localeWidthsReason, LOCALE_WIDTHS_REASON);
  assert.deepEqual(matrix.cells.filter((cell) => cell.locale === LATER).map((cell) => cell.width), [320, 1280]);
});

test('ui-coverage init --locale-checks rules alone writes the default localeWidths', async () => {
  const dir = makeTempDir('ui-locale-init-');
  assert.equal(initCli(dir, '--locale-checks', 'rules').status, 0);
  assert.deepEqual((await writtenMatrix(dir)).localeWidths, [320, 1280]);
});

test('ui-coverage init without --locale-checks, or with full, writes no locale key', async () => {
  for (const args of [[], ['--locale-checks', 'full']]) {
    const dir = makeTempDir('ui-locale-init-');
    assert.equal(initCli(dir, ...args).status, 0);
    const matrix = await writtenMatrix(dir);
    for (const key of LOCALE_KEYS) assert.equal(key in matrix, false, `${key} with ${args.join(' ')}`);
  }
});

test('ui-coverage init exits 2 naming --locale-checks for a value that is not rules or full', () => {
  const result = initCli(makeTempDir('ui-locale-init-'), '--locale-checks', 'bogus');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--locale-checks is rules .* or full .*, got "bogus"/);
});

test('ui-coverage init exits 2 naming --locale-widths for a list that is not widths, and for widths without rules', () => {
  const bad = initCli(makeTempDir('ui-locale-init-'), '--locale-checks', 'rules', '--locale-widths', 'abc');
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--locale-widths needs positive integers like 320,768,1280, got "abc"/);
  const without = initCli(makeTempDir('ui-locale-init-'), '--locale-widths', '320');
  assert.equal(without.status, 2);
  assert.match(without.stderr, /--locale-widths needs --locale-checks rules/);
});

const FRAMES_FILE = 'frames.json';
const NEW_FRAME_WIDTH = 500;

test('ui-coverage expand joins a new frame width to localeWidths and writes the later-locale cells at it', async () => {
  const dir = makeTempDir('ui-locale-expand-');
  const framesPath = join(dir, FRAMES_FILE);
  await writeFile(framesPath, `${JSON.stringify({ file: 'KEY', frames: [{ node: '1:1', name: 'frame 1:1', width: NEW_FRAME_WIDTH, height: 900 }] })}\n`);
  const created = initCli(dir, '--frames', framesPath, '--breakpoints', 'none', '--locale-checks', 'rules', '--locale-widths', '320,1280');
  assert.equal(created.status, 0, created.stderr);
  const matrixPath = join(dir, 'matrix.json');
  const before = await writtenMatrix(dir);
  await writeFile(matrixPath, `${JSON.stringify({ ...before, widths: [320, 768, 1280], cells: [] })}\n`);
  const result = spawnSync(process.execPath, [CLI, 'expand', matrixPath], { encoding: 'utf8', env: cleanEnv({ HOME: dir, USERPROFILE: dir, TMPDIR: dir }) });
  assert.equal(result.status, 0, result.stderr);
  const matrix = await writtenMatrix(dir);
  assert.deepEqual(matrix.localeWidths, [320, NEW_FRAME_WIDTH, 1280]);
  assert.deepEqual([...new Set(matrix.cells.filter((cell) => cell.locale === LATER).map((cell) => cell.width))], [320, NEW_FRAME_WIDTH, 1280]);
});
