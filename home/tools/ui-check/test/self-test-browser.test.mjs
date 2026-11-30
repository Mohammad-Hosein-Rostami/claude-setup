// Purpose: Chromium test (needs UI_CHECK_PROJECT) of `run --self-test` on the three Figma states of fixtures/self-test.mjs (two static pages, one random colour):
// the second batch captures every figma state again, compare part only, and names the one random state. Exports: none.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const project = process.env.UI_CHECK_PROJECT;
const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'cli.mjs');
const fixtureScript = path.join(here, 'fixtures', 'self-test.mjs');

/** Playwright's browser cache. The run gets HOME=<temp folder>, so Playwright would look for its browsers under that folder; this keeps the real cache (same rule as playwright-core's computeDefaultCacheDirectory). */
function browsersPath() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  const cacheRoots = {
    win32: process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    darwin: path.join(os.homedir(), 'Library', 'Caches'),
  };
  const cacheRoot = cacheRoots[process.platform] ?? (process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'));
  return path.join(cacheRoot, 'ms-playwright');
}

test('run --self-test re-captures the three figma states, compare part only, and names the random one', { skip: !project }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-check-self-test-'));
  try {
    await run(process.execPath, [fixtureScript, dir]);
    const env = { ...process.env, HOME: dir, USERPROFILE: dir, PLAYWRIGHT_BROWSERS_PATH: browsersPath() }; // USERPROFILE: os.homedir() on Windows reads it
    const args = [cli, 'run', '--matrix', 'matrix.json', '--self-test', '--out', 'o'];
    let stdout;
    try {
      ({ stdout } = await run(process.execPath, args, { cwd: dir, env }));
    } catch (error) {
      stdout = error.stdout; // the random state fails the self-test, so the run exits 1
    }
    assert.match(stdout, /^self-test: FAIL - 1 nondeterministic: s \/ nd \/ default @\d+$/m, stdout);
    const second = JSON.parse(fs.readFileSync(path.join(dir, 'o', 'self-test', 'ledger.json'), 'utf8'));
    assert.equal(second.states.length, 3, 'every figma state captured again');
    assert.equal(second.captures.length, 0, 'compare part only: no responsive capture in the second batch');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
