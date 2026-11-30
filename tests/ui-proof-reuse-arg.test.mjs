// Tests for `ui-proof record` refusing `--reuse` among the run arguments (a recorded run renders every state). Every form is refused before
// ui-check starts, so the CLI is run end to end with no browser: a temp HOME, a temp proof store and a temp working folder, and a control
// without --reuse that is not refused with that text (it stops at its missing matrix) and writes no record either.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './clean-env.mjs';
import { makeTempDir } from './temp-dir-helpers.mjs';

const CLI = fileURLToPath(new URL('../home/tools/ui-proof/ui-proof.mjs', import.meta.url));
const REFUSAL = 'record: --reuse is for build rounds; the recorded run renders every state';
const NO_RECORD = 'ui-proof: no record (the run printed no result line)';

/** `ui-proof record --as pixel-qa -- <runArgs>` in a temp folder with its own HOME and proof store; returns the child and the store folder. */
function record(runArgs) {
  const root = fs.realpathSync.native(makeTempDir('ui-proof-reuse-'));
  const home = path.join(root, 'home');
  const store = path.join(root, 'store');
  const cwd = path.join(root, 'work');
  for (const dir of [home, store, cwd]) fs.mkdirSync(dir);
  const env = cleanEnv({ HOME: home, USERPROFILE: home, TMPDIR: home, UI_PROOF_STATE_DIR: store, UI_CHECK_PROJECT: '' });
  const child = spawnSync(process.execPath, [CLI, 'record', '--as', 'pixel-qa', '--', ...runArgs], { cwd, env, encoding: 'utf8' });
  return { child, store };
}

/** The run is refused as a usage error before ui-check starts, and nothing is written to the proof store. */
function assertRefused({ child, store }, label) {
  assert.equal(child.status, 2, `${label}: ${child.stdout}${child.stderr}`);
  assert.ok(child.stderr.includes(`ui-proof: ${REFUSAL}`), `${label}: ${child.stderr}`);
  assert.ok(!child.stdout.includes(NO_RECORD), `${label}: the run must not have started: ${child.stdout}`);
  assert.deepEqual(fs.readdirSync(store), [], label);
}

test('ui-proof record: --reuse=<folder> among the run arguments is refused with exit 2 and writes no record', () => {
  assertRefused(record(['--matrix', 'm.json', '--reuse=run1']), '--reuse=run1');
});

test('ui-proof record: --reuse <folder> among the run arguments is refused with exit 2 and writes no record', () => {
  assertRefused(record(['--matrix', 'm.json', '--reuse', 'run1']), '--reuse run1');
});

test('ui-proof record: --reuse as the last run argument, with no value, is refused with exit 2 and writes no record', () => {
  assertRefused(record(['--matrix', 'm.json', '--reuse']), '--reuse');
});

test('ui-proof record: the same run without --reuse is not refused with that text (it stops at its missing matrix) and writes no record', () => {
  const { child, store } = record(['--matrix', 'missing-matrix.json']);
  assert.equal(child.status, 2, `${child.stdout}${child.stderr}`);
  assert.ok(!child.stderr.includes(REFUSAL), child.stderr);
  assert.ok(child.stdout.includes(NO_RECORD), child.stdout);
  assert.deepEqual(fs.readdirSync(store), []);
});
