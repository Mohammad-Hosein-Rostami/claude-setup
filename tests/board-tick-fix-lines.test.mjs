// Tests of the `do` line that opens a fix with lex-brainstorm's rounds (bs-f2; home/tools/board/lib/tick-sync.mjs syncSteps) and of
// the README line that mirrors it (home/tools/board/README.md). The sync-failed line is syncSteps on a failed sync record, since
// the tick builds a sync step only in the setup's own repository.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { syncSteps } from '../home/tools/board/lib/tick-sync.mjs';

const README = fileURLToPath(new URL('../home/tools/board/README.md', import.meta.url));
const SYNC_TAIL = "tell the owner once, then lex-brainstorm's rounds and a Fix piece; retry";

/** The `sync failed` line's step for a record that has failed 3 times since 09:05 local time. */
const FAILED_AT_HOUR = 9;
const FAILED_AT_MINUTE = 5;
const SYNC_FAILURES = 3;
const SYNC_PROBLEM = 'verify failed: tests red';
const SYNC_SCRIPT = '/work/setup/scripts/sync-machines.mjs';
const SYNC_REPO = '/work/setup';

function failedSyncStep() {
  const failedSince = new Date(2026, 0, 15, FAILED_AT_HOUR, FAILED_AT_MINUTE).toISOString(); // local time, so HH:MM reads 09:05 in any zone
  const sync = {
    script: SYNC_SCRIPT, isSyncable: true, isRunning: false, lockProblem: null,
    record: { at: failedSince, repo: SYNC_REPO, sha: '', ok: false, problem: SYNC_PROBLEM, failures: SYNC_FAILURES, failedSince, machines: [] },
  };
  const steps = syncSteps({ repo: SYNC_REPO, main: { sha: 'f'.repeat(40) }, sync });
  assert.equal(steps.length, 1, JSON.stringify(steps));
  return steps[0];
}

test('a failing sync prints the lex-brainstorm text with its count, time and first problem, and the unchanged sync command', () => {
  const step = failedSyncStep();
  assert.equal(step.kind, 'sync-failed');
  assert.equal(step.text, `sync failed ${SYNC_FAILURES} times since 09:05 (${SYNC_PROBLEM}): ${SYNC_TAIL}`);
  assert.equal(step.command, `node ${SYNC_SCRIPT} --repo ${SYNC_REPO}`);
});

/** The README line that starts `do <n>: <opening>`, without that `do <n>: ` start. */
function readmeLineOf(opening) {
  const found = readFileSync(README, 'utf8').split('\n').filter((line) => line.startsWith(`do <n>: ${opening}`));
  assert.equal(found.length, 1, `exactly one README line starts "do <n>: ${opening}": ${found.length}`);
  return found[0].slice('do <n>: '.length).trimEnd(); // trailing blanks are no change of the line
}

/**
 * A printed `do N: ...` line, command included, with each value put back to the README's placeholder. A value the line does not
 * hold fails, so a wrong value never passes; each pair is replaced once, in order, so a later pair never matches inside an earlier one.
 */
function templateOf(line, pairs) {
  return pairs.reduce((text, [value, placeholder]) => {
    assert.ok(text.includes(value), `${JSON.stringify(value)} in ${text}`);
    return text.replace(value, () => placeholder);
  }, line.slice(line.indexOf(': ') + 2));
}

test('the README sync-failed line, command included, is what the tick prints for a failing sync', () => {
  const step = failedSyncStep();
  const printed = templateOf(`do 1: ${step.text}: ${step.command}`, [
    [`sync failed ${SYNC_FAILURES} times since 09:05 (${SYNC_PROBLEM})`, 'sync failed <n> times since <HH:MM> (<first problem>)'],
    [`node ${SYNC_REPO}/scripts`, 'node <repo>/scripts'],
    [`--repo ${SYNC_REPO}`, '--repo <repo>'],
  ]);
  assert.equal(printed, readmeLineOf('sync failed <n> times since <HH:MM> (<first problem>)'));
});
