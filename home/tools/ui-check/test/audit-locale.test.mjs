// Purpose: browser-free tests for `audit: "locale"`, a state whose responsive widths skip the focus walks: the states-file key (read, validated,
// copied; a state key only, never a default; exit 2 from `batch --states`), `wantsFocusWalk`, `auditWidth` (no focus walk for a locale target,
// every other audit, the saved texts and boxes and the hints still run) and batch's `runPart` (the state's `audit` reaches the target, for any
// state index, with or without the page-load limiter, at one width or many). A stub browser counts the focus walks (`focusProbe` in `snapshot` mode, one per
// walk); a walk happens twice per width, normal then forced colours. Exports: none.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { describe } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { runPart } from '../commands/batch.mjs';
import { auditWidth, wantsFocusWalk } from '../commands/responsive.mjs';
import { auditInPage, collectImages } from '../lib/audit.mjs';
import { UsageError } from '../lib/errors.mjs';
import { focusProbe } from '../lib/focus-audit.mjs';
import { collectBoxesInPage } from '../lib/mirror.mjs';
import { parseStates } from '../lib/states.mjs';
import { isolateEach } from './isolated-env.mjs';

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'cli.mjs');
const root = isolateEach('audit-locale');

const LOCALE = 'locale';
const URL_UNDER_TEST = 'http://localhost:1/';
const WIDTHS = [320, 1024, 1280, 1920]; // below, at and above 1024, so no width-based shortcut hides a walk
const FIGMA_FRAME = { file: 'FILEKEY', node: '1:2' };
const NEVER_MIRRORED = ['[data-testid=logo]'];
const RAW_KEY_TEXT = { element: 'p', text: 'reset.hint', visible: true }; // a visible dotted key: the raw-i18n-key hint
const RAW_KEY_HINT = 'raw-i18n-key';
const SINGLE_WIDTH = 1280;
const PLACEHOLDER_HINT = 'bidi-placeholder?';
// An rtl field whose placeholder is aligned with `text-align: left`: the bidi-placeholder? hint of auditWidth
const LEFT_ALIGNED_PLACEHOLDER = { element: 'input', visible: true, contextDirection: 'rtl', placeholder: '\u062c\u0633\u062a\u062c\u0648', placeholderDirection: 'rtl', placeholderAlign: 'left' };
const ENGLISH_TEXT = 'Save the changes'; // Latin text in an rtl context: the untranslated? hint, unless the allow-list holds it
const ENGLISH_ON_RTL_PAGE = { element: 'p', text: ENGLISH_TEXT, visible: true, direction: 'rtl' };
const SAVED_FILES = (width) => [`texts-w${width}.json`, `boxes-w${width}.json`];
const HEIGHT = 900;
const WALKS_PER_WIDTH = 2; // the normal walk, then the forced-colours walk (focusChecks)
const AUDIT_FINDING = { check: 'overflow', element: 'body', detail: 'scrolls sideways' };
const EXIT_USAGE = 2;

/**
 * A stub browser with only the calls a width's audit makes. Every `focusProbe` snapshot is one focus walk (its first call; the walk then
 * reads `end` at once); `auditInPage` returns one layout finding so the test can see the non-focus audits ran.
 */
function stubBrowser({ texts = [], fields = [] } = {}) {
  const seen = { walks: 0, audits: 0, shots: 0, contexts: 0, mirrorSelectors: [] };
  const page = {
    goto: async () => null,
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    addStyleTag: async () => {},
    waitForFunction: async () => {},
    emulateMedia: async () => {},
    keyboard: { press: async () => {} },
    screenshot: async () => { seen.shots += 1; },
    context: () => ({ close: async () => {} }),
    evaluate: async (fn, input) => {
      if (fn === focusProbe) {
        if (input.mode === 'snapshot') seen.walks += 1;
        return input.mode === 'snapshot' ? 0 : 'end';
      }
      if (fn === auditInPage) {
        seen.audits += 1;
        return { findings: [AUDIT_FINDING], fields, texts, attributeTexts: [], blocks: [], inlineTargets: [] };
      }
      if (fn === collectImages) return { images: [] };
      if (fn === collectBoxesInPage) {
        seen.mirrorSelectors.push(input);
        return { clientWidth: 0, boxes: {} };
      }
      return undefined;
    },
  };
  const newContext = async () => {
    seen.contexts += 1;
    return { newPage: async () => page, close: async () => {} };
  };
  return { browser: { newContext }, seen };
}

const baseTarget = (extra = {}) => ({ url: URL_UNDER_TEST, height: HEIGHT, autofocus: false, ...extra });
const stateOf = (extra = {}) => ({ surface: 's', state: 'rest', url: URL_UNDER_TEST, widths: WIDTHS, ...extra });
const parseOne = (extra) => parseStates({ states: [stateOf(extra)] }, '/tmp/states')[0];
const parseAll = (states) => parseStates({ states }, '/tmp/states');
const second = (extra = {}) => ({ ...stateOf(extra), surface: 'second' });
/** The environment the CLI child gets: the isolated HOME and TMPDIR only, never the session's own (tests/clean-env.mjs's rule, kept short). */
const cliEnv = () => ({ HOME: path.join(root(), 'home'), USERPROFILE: path.join(root(), 'home'), TMPDIR: path.join(root(), 'tmp'), ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) });
const usage = (message) => (error) => error instanceof UsageError && error.message === message;

describe('wantsFocusWalk', () => {
  test('is false only for audit "locale"', () => {
    assert.equal(wantsFocusWalk({ audit: LOCALE }), false);
  });

  test('is true for a target with no audit, an undefined audit, or any other value', () => {
    assert.equal(wantsFocusWalk({}), true);
    assert.equal(wantsFocusWalk({ audit: undefined }), true);
    assert.equal(wantsFocusWalk({ audit: 'x' }), true);
    assert.equal(wantsFocusWalk({ audit: '' }), true);
  });

  test('is true for a spelling or type that only resembles "locale"', () => {
    assert.equal(wantsFocusWalk({ audit: 'LOCALE' }), true);
    assert.equal(wantsFocusWalk({ audit: 'Locale' }), true);
    assert.equal(wantsFocusWalk({ audit: ['locale'] }), true);
  });
});

describe('auditWidth', () => {
  for (const width of WIDTHS) {
    test(`a locale target makes no focus walk at ${width} but still audits, screenshots and reports the layout finding`, async () => {
      const { browser, seen } = stubBrowser();
      const findings = await auditWidth(browser, baseTarget({ audit: LOCALE }), width, root());
      assert.equal(seen.walks, 0, 'focus walks of a locale target');
      assert.equal(seen.audits, 1, 'the layout audit still ran');
      assert.equal(seen.shots, 1, 'the screenshot is still taken');
      assert.deepEqual(findings.map((f) => [f.width, f.check]), [[width, AUDIT_FINDING.check]]);
    });
  }

  test('a locale target still saves the texts and the boxes beside the screenshot', async () => {
    const { browser } = stubBrowser();
    await auditWidth(browser, baseTarget({ audit: LOCALE, saveTexts: true }), WIDTHS[0], root());
    for (const file of SAVED_FILES(WIDTHS[0])) assert.equal(fs.existsSync(path.join(root(), file)), true, file);
  });

  test('a locale target still reports the hints of the layout audit', async () => {
    const { browser } = stubBrowser({ texts: [RAW_KEY_TEXT] });
    const findings = await auditWidth(browser, baseTarget({ audit: LOCALE }), WIDTHS[0], root());
    assert.deepEqual(findings.filter((f) => f.hint).map((f) => f.check), [RAW_KEY_HINT]);
  });

  test('a locale target still reports the placeholder hints', async () => {
    const { browser } = stubBrowser({ fields: [LEFT_ALIGNED_PLACEHOLDER] });
    const findings = await auditWidth(browser, baseTarget({ audit: LOCALE }), WIDTHS[0], root());
    assert.deepEqual(findings.filter((f) => f.hint).map((f) => f.check), [PLACEHOLDER_HINT]);
  });

  test('a target that lists neverMirrored selectors still walks the focus twice', async () => {
    const { browser, seen } = stubBrowser();
    await auditWidth(browser, baseTarget({ saveTexts: true, neverMirrored: NEVER_MIRRORED }), WIDTHS[0], root());
    assert.equal(seen.walks, WALKS_PER_WIDTH);
  });

  test('a target with no audit walks the focus twice (normal, forced colours)', async () => {
    const { browser, seen } = stubBrowser();
    await auditWidth(browser, baseTarget(), WIDTHS[0], root());
    assert.equal(seen.walks, WALKS_PER_WIDTH);
    assert.equal(seen.audits, 1);
  });
});

describe('batch runPart (responsive)', () => {
  test('a state with audit "locale" reaches the audit target: no focus walk at any width, every width still audited', async () => {
    const { browser, seen } = stubBrowser();
    const records = await runPart(browser, parseOne({ audit: LOCALE }), root(), 'responsive');
    assert.equal(seen.walks, 0, 'focus walks of a locale state');
    assert.equal(seen.audits, WIDTHS.length);
    assert.deepEqual(records.map((r) => r.width), WIDTHS);
  });

  test('a locale state that also has a Figma frame still makes no focus walk at any width', async () => {
    const { browser, seen } = stubBrowser();
    await runPart(browser, parseOne({ audit: LOCALE, figma: FIGMA_FRAME }), root(), 'responsive');
    assert.equal(seen.walks, 0, 'focus walks of a locale state with figma');
    assert.equal(seen.audits, WIDTHS.length);
  });

  test('a locale state at any index in the file reaches the audit target', async () => {
    const { browser, seen } = stubBrowser();
    const states = parseAll([stateOf(), second({ audit: LOCALE })]);
    await runPart(browser, states[1], root(), 'responsive');
    assert.equal(seen.walks, 0, 'focus walks of the second state');
  });

  test('a locale state audited through the page-load limiter makes no focus walk', async () => {
    const { browser, seen } = stubBrowser();
    const limit = (fn) => fn();
    await runPart(browser, parseOne({ audit: LOCALE }), root(), 'responsive', { limit });
    assert.equal(seen.walks, 0, 'focus walks of a limited locale state');
    assert.equal(seen.audits, WIDTHS.length);
  });

  test('a locale state with one width makes no focus walk', async () => {
    const { browser, seen } = stubBrowser();
    await runPart(browser, parseOne({ audit: LOCALE, widths: [SINGLE_WIDTH] }), root(), 'responsive');
    assert.equal(seen.walks, 0, 'focus walks of a one-width locale state');
    assert.equal(seen.audits, 1);
  });

  test('a locale state keeps the neverMirrored selectors of the defaults for its boxes', async () => {
    const { browser, seen } = stubBrowser();
    const [state] = parseStates({ defaults: { neverMirrored: NEVER_MIRRORED }, states: [stateOf({ audit: LOCALE, widths: [SINGLE_WIDTH] })] }, '/tmp/states');
    await runPart(browser, state, root(), 'responsive');
    assert.deepEqual(seen.mirrorSelectors, [NEVER_MIRRORED]);
  });

  test('a locale state keeps its sameInAllLocales terms, so the untranslated? hint skips them', async () => {
    const hintsOf = async (extra) => {
      const { browser } = stubBrowser({ texts: [ENGLISH_ON_RTL_PAGE] });
      const [record] = await runPart(browser, parseOne({ audit: LOCALE, widths: [SINGLE_WIDTH], ...extra }), root(), 'responsive');
      return record.hints;
    };
    assert.equal(await hintsOf({}), 1, 'the text is untranslated without the allow-list');
    assert.equal(await hintsOf({ sameInAllLocales: [ENGLISH_TEXT] }), 0, 'the allow-list silences it');
  });

  test('a state without audit walks the focus at every width', async () => {
    const { browser, seen } = stubBrowser();
    await runPart(browser, parseOne(), root(), 'responsive');
    assert.equal(seen.walks, WIDTHS.length * WALKS_PER_WIDTH);
    assert.equal(seen.audits, WIDTHS.length);
  });
});

describe('states file: audit', () => {
  test('audit "locale" is kept on the state', () => {
    assert.equal(parseOne({ audit: LOCALE }).audit, LOCALE);
  });

  test('no audit leaves it undefined and changes no other field of the state', () => {
    const plain = parseOne();
    const marked = parseOne({ audit: LOCALE });
    assert.equal(plain.audit, undefined);
    const { audit, ...rest } = marked;
    const { audit: none, ...plainRest } = plain;
    assert.deepEqual(rest, plainRest);
  });

  for (const [name, value] of [['an unknown word', 'bogus'], ['a number', 5], ['an empty string', ''], ['null', null], ['a boolean', true], ['a capitalised word', 'Locale'], ['upper case', 'LOCALE'], ['a leading space', ' locale'], ['a trailing space', 'locale '], ['a list holding "locale"', ['locale']], ['false', false], ['zero', 0]]) {
    test(`${name} is a UsageError naming the state and the field`, () => {
      assert.throws(() => parseOne({ audit: value }), usage('states[0].audit: must be "locale"'));
    });
  }

  test('the error names the real index of a later state', () => {
    const raw = { states: [stateOf(), { ...stateOf({ audit: 'bogus' }), surface: 'second' }] };
    assert.throws(() => parseStates(raw, '/tmp/states'), usage('states[1].audit: must be "locale"'));
  });

  test('the error names the index of a state far down the file', () => {
    const later = [stateOf(), second(), { ...second(), surface: 'third' }, { ...second({ audit: 'bogus' }), surface: 'fourth' }];
    assert.throws(() => parseAll(later), usage('states[3].audit: must be "locale"'));
  });

  test('the audit of one state is not carried to the states after it, nor to those before it', () => {
    const [first, next, last] = parseAll([stateOf(), second({ audit: LOCALE }), { ...second(), surface: 'third' }]);
    assert.equal(first.audit, undefined);
    assert.equal(next.audit, LOCALE);
    assert.equal(last.audit, undefined);
    const [marked, plain] = parseAll([stateOf({ audit: LOCALE }), second()]);
    assert.equal(marked.audit, LOCALE);
    assert.equal(plain.audit, undefined);
  });

  test('a state with only a Figma frame and no widths still has its audit checked and kept', () => {
    const { widths, ...figmaOnly } = stateOf({ figma: FIGMA_FRAME });
    assert.throws(() => parseAll([{ ...figmaOnly, audit: 'bogus' }]), usage('states[0].audit: must be "locale"'));
    assert.equal(parseAll([{ ...figmaOnly, audit: LOCALE }])[0].audit, LOCALE);
  });

  test('a diagnostic state has its audit checked and kept', () => {
    const diagnostic = (extra) => ({ ...stateOf(extra), diagnostic: true, proves: { surface: 's', state: 'rest' } });
    assert.throws(() => parseAll([stateOf(), diagnostic({ audit: 'bogus' })]), usage('states[1].audit: must be "locale"'));
    assert.equal(parseAll([stateOf(), diagnostic({ audit: LOCALE })])[1].audit, LOCALE);
  });

  test('audit is a state key only: defaults.audit is refused as an unknown field', () => {
    assert.throws(
      () => parseStates({ defaults: { audit: LOCALE }, states: [stateOf()] }, '/tmp/states'),
      (error) => error instanceof UsageError && error.message.startsWith('defaults: unknown field "audit"'),
    );
  });

  test('batch --states with a bad audit exits 2 with that message, before any browser starts', async () => {
    const file = path.join(root(), 'states.json');
    fs.writeFileSync(file, JSON.stringify({ states: [stateOf({ audit: 'bogus' })] }));
    const result = await run(process.execPath, [cli, 'batch', '--states', file, '--out', path.join(root(), 'out')], { env: cliEnv() })
      .then(() => ({ code: 0, stderr: '' }), (error) => ({ code: error.code, stderr: error.stderr }));
    assert.equal(result.code, EXIT_USAGE);
    assert.match(result.stderr, /states\[0\]\.audit: must be "locale"/);
  });
});
