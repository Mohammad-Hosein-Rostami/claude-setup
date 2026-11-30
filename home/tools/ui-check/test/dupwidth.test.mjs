// Purpose: tests for "a width given twice is a usage error": validateWidths (message, order of checks, distinct lists), the states file
// (`defaults.widths`, `states[i].widths`), `batch --states` exiting 2 before any browser starts, and `responsive --widths`, which drops a
// repeat instead of rejecting it. Exports: none. The responsive part runs only when UI_CHECK_PROJECT points at a project with
// Playwright and Chromium installed, like locale-browser.test.mjs; the rest is browser-free.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateWidths } from '../lib/context.mjs';
import { UsageError } from '../lib/errors.mjs';
import { parseStates } from '../lib/states.mjs';

const run = promisify(execFile);
const project = process.env.UI_CHECK_PROJECT;
const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'cli.mjs');
const BASE = '/tmp/states';
const RANGE_MESSAGE = /must be a non-empty list of integers >= 200/;
const MIN_WIDTH = 200;
const UNREACHABLE_URL = 'http://127.0.0.1:9/'; // never contacted: batch validates the file before it launches a browser
const usage = (pattern) => (error) => error instanceof UsageError && pattern.test(error.message);
const state = (name, widths) => ({ surface: name, state: 'x', url: UNREACHABLE_URL, ...(widths ? { widths } : {}) });

/** Run the CLI; a non-zero exit is a result, not a throw. */
async function ui(args, env = process.env) {
  try {
    const { stdout, stderr } = await run(process.execPath, [cli, ...args], { env });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

describe('validateWidths', () => {
  test('a repeated width throws a UsageError naming the label and that width, not the others', () => {
    assert.throws(() => validateWidths([320, 1024, 320], 'states[1].widths'), (error) => (
      error instanceof UsageError && error.message.includes('states[1].widths') && /\b320\b/.test(error.message) && /twice/.test(error.message) && !/1024/.test(error.message)
    ));
    assert.throws(() => validateWidths([390, 1280, 390], 'widths'), (error) => error instanceof UsageError && /\b390\b/.test(error.message) && !/1280/.test(error.message));
  });

  test('the message names the repeated width, not the first width of the list', () => {
    assert.throws(() => validateWidths([320, 390, 390], 'w'), (error) => error instanceof UsageError && /\b390\b/.test(error.message) && !/320/.test(error.message));
    assert.throws(() => validateWidths([768, 320, 320], 'w'), (error) => error instanceof UsageError && /\b320\b/.test(error.message) && !/768/.test(error.message));
  });

  test('widths in the same hundred are distinct widths and are accepted', () => {
    assert.deepEqual(validateWidths([320, 390], 'w'), [320, 390]);
    assert.deepEqual(validateWidths([320, 350, 399], 'w'), [320, 350, 399]);
  });

  test('a repeat that is not next to its first is rejected too', () => {
    assert.throws(() => validateWidths([320, 768, 1024, 320], 'widths'), usage(/width 320 is given twice/));
    assert.throws(() => validateWidths([320, 320, 768], 'widths'), usage(/width 320 is given twice/));
  });

  test('distinct widths are returned as given, the smallest allowed width included', () => {
    const widths = [320, 1024];
    assert.equal(validateWidths(widths, 'widths'), widths);
    assert.deepEqual(validateWidths([MIN_WIDTH], 'widths'), [MIN_WIDTH]);
    assert.deepEqual(validateWidths([1280, 360, 768], 'widths'), [1280, 360, 768]);
  });

  test('the range check still comes first: a bad list gets the range message, even with a repeat', () => {
    assert.throws(() => validateWidths([100, 100], 'w'), (error) => error instanceof UsageError && RANGE_MESSAGE.test(error.message) && !/twice/.test(error.message));
    for (const bad of [[], [320.5], [MIN_WIDTH - 1], 'x', undefined]) assert.throws(() => validateWidths(bad, 'w'), usage(RANGE_MESSAGE));
    assert.throws(() => validateWidths([320.5, 320.5], 'w'), usage(RANGE_MESSAGE));
    assert.throws(() => validateWidths([320, 100, 320], 'w'), (error) => error instanceof UsageError && RANGE_MESSAGE.test(error.message) && !/twice/.test(error.message));
  });
});

describe('the states file', () => {
  test('a repeat in one state names that state index and the width, not the state before it', () => {
    const raw = { states: [state('a', [320, 1024]), state('b', [390, 1280, 390])] };
    assert.throws(() => parseStates(raw, BASE), (error) => (
      error instanceof UsageError && error.message.includes('states[1]') && /\b390\b/.test(error.message) && /twice/.test(error.message) && !error.message.includes('states[0]')
    ));
  });

  test('a repeat in defaults.widths names defaults.widths', () => {
    const raw = { defaults: { widths: [320, 320] }, states: [state('a')] };
    assert.throws(() => parseStates(raw, BASE), usage(/^defaults\.widths: width 320 is given twice/));
  });

  test('a state without widths of its own inherits the defaults', () => {
    const [inheriting] = parseStates({ defaults: { widths: [320, 1024] }, states: [state('a')] }, BASE);
    assert.deepEqual(inheriting.widths, [320, 1024]);
  });

  test('distinct widths in the defaults and in a state are accepted', () => {
    const states = parseStates({ defaults: { widths: [320, 1024] }, states: [state('a'), state('b', [390, 1280])] }, BASE);
    assert.deepEqual(states.map((s) => s.widths), [[320, 1024], [390, 1280]]);
  });
});

describe('batch --states', () => {
  test('exits 2 naming the repeating state and width, before any browser starts', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-check-dupwidth-'));
    try {
      const file = path.join(dir, 'states.json');
      fs.writeFileSync(file, JSON.stringify({ states: [state('a', [320, 1024]), state('b', [390, 1280, 390])] }));
      const env = { ...process.env, HOME: dir, USERPROFILE: dir };
      const result = await ui(['batch', '--states', file, '--out', path.join(dir, 'out')], env);
      assert.equal(result.code, 2, result.stdout + result.stderr);
      assert.match(result.stderr, /states\[1\]/);
      assert.match(result.stderr, /\b390\b/);
      assert.match(result.stderr, /twice/);
      assert.doesNotMatch(result.stderr, /states\[0\]/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Playwright's browser cache: the run gets a temp HOME, so keep the real cache (same rule as self-test-browser.test.mjs). */
function browsersPath() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  const cacheRoots = {
    win32: process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    darwin: path.join(os.homedir(), 'Library', 'Caches'),
  };
  const cacheRoot = cacheRoots[process.platform] ?? (process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'));
  return path.join(cacheRoot, 'ms-playwright');
}

describe('responsive --widths', { skip: !project }, () => {
  const PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Hi</h1></main></body></html>';
  let dir;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-check-dupwidth-'));
    fs.writeFileSync(path.join(dir, 'page.html'), PAGE);
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** Run `responsive` on the page at the given --widths text and return the exit code and the report.json summary line "widths: ...". */
  async function responsive(widthsText, name) {
    const out = path.join(dir, name);
    const env = { ...process.env, HOME: dir, USERPROFILE: dir, PLAYWRIGHT_BROWSERS_PATH: browsersPath() };
    const args = ['responsive', '--url', pathToFileURL(path.join(dir, 'page.html')).href, '--widths', widthsText, '--out', out, '--project', project];
    const result = await ui(args, env);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const summary = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')).summary;
    return { summary: summary.find((line) => line.startsWith('widths: ')), shots: fs.readdirSync(out).filter((file) => file.endsWith('.png')).sort() };
  }

  test('a width given twice is rendered once, and the run is not rejected', async () => {
    const result = await responsive('390,390', 'same');
    assert.equal(result.summary, 'widths: 390');
    assert.deepEqual(result.shots, ['w390.png']);
  });

  test('a repeat among other widths is dropped, keeping the first-seen order', async () => {
    const result = await responsive('320,1024,320', 'mixed');
    assert.equal(result.summary, 'widths: 320, 1024');
    assert.deepEqual(result.shots, ['w1024.png', 'w320.png']);
  });

  test('distinct widths are all rendered, as given', async () => {
    const result = await responsive('390,320,1024', 'distinct');
    assert.equal(result.summary, 'widths: 390, 320, 1024');
    assert.deepEqual(result.shots, ['w1024.png', 'w320.png', 'w390.png']);
  });
});
