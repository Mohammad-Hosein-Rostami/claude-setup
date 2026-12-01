// Tests for home/tools/disk-free/lib/lock-file.mjs: one holder at a time, a stale lock is broken by exactly one process (16 racers), a crashed
// breaker's claim file does not block for ever, a FIFO or link at the lock path is never waited on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs, { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { releaseLock, takeLock } from '../home/tools/disk-free/lib/lock-file.mjs';
import { posix } from './disk-clean-helpers.mjs';
import { makeTempDir } from './temp-dir-helpers.mjs';

const STALE_MS = 60_000;
const RACERS = 16;
const RACE_ROUNDS = Number(process.env.DISK_CLEAN_LOCK_ROUNDS ?? 10);
const LIB = new URL('../home/tools/disk-free/lib/lock-file.mjs', import.meta.url).href;
// Every age and nowMs of a test comes from its one T, taken before any file is written: a lock the product writes later is never older
// than its margin, however slow the machine.
const setAge = (path, ms, nowMs) => utimesSync(path, new Date(nowMs - ms), new Date(nowMs - ms));
const lockIn = () => join(makeTempDir('lock-'), 'the.lock');

test('one holder at a time; released, the next call gets it', () => {
  const T = Date.now();
  const lock = lockIn();
  assert.equal(takeLock(lock, T, STALE_MS), true);
  assert.equal(takeLock(lock, T, STALE_MS), false);
  releaseLock(lock);
  releaseLock(lock); // a lock a breaker removed already is not an error
  assert.equal(takeLock(lock, T, STALE_MS), true);
});

test('a lock younger than the limit is kept; an older one is broken and the claim file does not stay', () => {
  const T = Date.now();
  const lock = lockIn();
  takeLock(lock, T, STALE_MS);
  setAge(lock, STALE_MS - 5000, T);
  assert.equal(takeLock(lock, T, STALE_MS), false);
  setAge(lock, STALE_MS + 5000, T);
  assert.equal(takeLock(lock, T, STALE_MS), true);
  assert.equal(lstatSync(lock).mtimeMs > T - STALE_MS, true, 'a new lock, not the old file');
  assert.deepEqual(readdirSync(join(lock, '..')), ['the.lock']);
});

test('a claim file left by a crashed breaker blocks while it is young and is removed once it is old; then the next call breaks the lock', () => {
  const T = Date.now();
  const lock = lockIn();
  takeLock(lock, T, STALE_MS);
  setAge(lock, 2 * STALE_MS, T);
  const info = lstatSync(lock);
  const claim = `${lock}.break-${info.ino}-${info.mtimeMs}`;
  writeFileSync(claim, '');
  assert.equal(takeLock(lock, T, STALE_MS), false);
  assert.equal(existsSync(claim), true);
  setAge(claim, 2 * STALE_MS, T);
  assert.equal(takeLock(lock, T, STALE_MS), false, 'this call only clears the old claim');
  assert.equal(existsSync(claim), false);
  assert.equal(takeLock(lock, T, STALE_MS), true);
});

test('a lock that is a FIFO is not waited on: young means held, old is replaced', posix, () => {
  const T = Date.now();
  const lock = lockIn();
  assert.equal(spawnSync('mkfifo', [lock]).status, 0);
  assert.equal(takeLock(lock, T, STALE_MS), false);
  setAge(lock, 2 * STALE_MS, T);
  assert.equal(takeLock(lock, T, STALE_MS), true);
  assert.equal(lstatSync(lock).isFile(), true);
});

/** Starts a racer: `ready` settles when it prints its ready line (rejects with its stderr if it exits first); `closed` when it exits. */
function startRacer(script) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = new Promise((resolve) => child.on('close', resolve));
  const ready = new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    closed.then(() => reject(new Error(`a racer exited before it was ready: ${stderr}`)));
  });
  return { ready, closed };
}

/** Starts RACERS processes that all call takeLock on a stale lock once every one is ready and the go file exists; returns how many got the lock. */
async function racedTakes(lock, nowMs) {
  const goFile = `${lock}.go`;
  const script = `import { appendFileSync, existsSync } from 'node:fs';
import { takeLock } from ${JSON.stringify(LIB)};
process.stdout.write('ready\\n');
while (!existsSync(${JSON.stringify(goFile)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
if (takeLock(${JSON.stringify(lock)}, ${nowMs}, ${STALE_MS})) appendFileSync(${JSON.stringify(`${lock}.winners`)}, 'x');`;
  const racers = Array.from({ length: RACERS }, () => startRacer(script));
  try {
    await Promise.all(racers.map((racer) => racer.ready));
  } finally {
    writeFileSync(goFile, ''); // also frees the racers that are ready when another one died
  }
  await Promise.all(racers.map((racer) => racer.closed));
  return existsSync(`${lock}.winners`) ? readFileSync(`${lock}.winners`, 'utf8').length : 0;
}

test(`${RACERS} processes taking a stale lock at the same instant: exactly one gets it (${RACE_ROUNDS} rounds)`, async () => {
  const T = Date.now();
  for (let round = 0; round < RACE_ROUNDS; round += 1) {
    const lock = lockIn();
    mkdirSync(join(lock, '..'), { recursive: true });
    writeFileSync(lock, '');
    setAge(lock, 2 * STALE_MS, T);
    assert.equal(await racedTakes(lock, T), 1, `round ${round}`);
  }
});

test('a breaker that saw the stale lock before another process replaced it with a fresh one leaves the fresh lock alone (same inode or not)', posix, () => {
  const T = Date.now();
  const lock = lockIn();
  takeLock(lock, T, STALE_MS); // a fresh lock: the new one
  const real = fs.lstatSync;
  let looks = 0;
  fs.lstatSync = (path, ...rest) => {
    const info = real(path, ...rest);
    return path === lock && (looks += 1) === 1 ? Object.assign(Object.create(Object.getPrototypeOf(info)), info, { mtimeMs: info.mtimeMs - 2 * STALE_MS }) : info; // the first look: the old, stale one
  };
  syncBuiltinESMExports();
  try {
    assert.equal(takeLock(lock, T, STALE_MS), false);
  } finally {
    fs.lstatSync = real;
    syncBuiltinESMExports();
  }
  assert.equal(existsSync(lock), true);
  assert.deepEqual(readdirSync(join(lock, '..')), ['the.lock']);
});
