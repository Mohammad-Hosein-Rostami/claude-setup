// Tests for lib/session-store.mjs and lib/session-lock.mjs: through the store functions on their own and through the git-tidy gate's verdict
// store (lib/tidy-gate-store.mjs), which takes the lock too. A link, FIFO, socket, folder or file planted where a store lives is never
// followed, never waited on and never cleaned up, and the caller acts as if nothing were stored. Then the lock itself: a stale lock, a
// crash midway, two writers at once. Everything is planted inside a fresh temp folder made here.
import './pin-home.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, linkSync, lstatSync, lutimesSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { withSessionLock } from '../home/hooks/lib/session-lock.mjs';
import { readSessionFile, writeSessionFile } from '../home/hooks/lib/session-store.mjs';
import { cachedVerdict, storeVerdict } from '../home/hooks/lib/tidy-gate-store.mjs';
import { cleanEnv } from './clean-env.mjs';
import { makeTempDir } from './temp-dir-helpers.mjs';

const posix = { skip: process.platform === 'win32' }; // links need extra rights on Windows, and it has no FIFOs or owner ids
const EIGHT_DAYS_AGO = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
const CHILD_TIMEOUT_MS = 20_000; // far above a normal run (about 0.2 s): reaching it means the child hung
const DIRECT_TEXT = '{"direct": true}';
const GATE_REPO = { top: '/work/proj', fingerprint: 'fp-1' };
const GATE_VERDICT = { findings: [] };

const tempDir = (prefix) => makeTempDir(prefix);
const privateEnv = () => {
  const home = tempDir('store-home-');
  return { HOME: home, USERPROFILE: home };
};
const directDir = (env) => join(env.HOME, '.claude', 'state', 'session-store-test');
const gateDir = (env) => join(env.HOME, '.claude', 'state', 'git-tidy-gate'); // tidy-gate-store.mjs keeps it private

// Two ways to use a store, through public functions. use(env) makes one request and returns true when the store worked: the text was written
// and read back, or the verdict stored under the lock and read back.
const STORES = [
  ['session-store alone (no lock)', directDir, (env) => writeSessionFile(directDir(env), 'sess-1', DIRECT_TEXT) && readSessionFile(directDir(env), 'sess-1', 100) === DIRECT_TEXT],
  ['git-tidy gate verdicts (lock and store)', gateDir, (env) => {
    storeVerdict(env, 'sess-1', GATE_REPO, GATE_VERDICT);
    return cachedVerdict(env, 'sess-1', GATE_REPO)?.findings?.length === 0;
  }],
];

const makeOld = (path) => utimesSync(path, EIGHT_DAYS_AGO, EIGHT_DAYS_AGO);
const mkfifo = (path) => assert.equal(spawnSync('mkfifo', [path]).status, 0, `mkfifo ${path}`);

/** Every entry of a folder: what it is (file text, folder, link target), its mode and mtime. */
function snapshot(dir) {
  return Object.fromEntries(readdirSync(dir).sort().map((name) => {
    const path = join(dir, name);
    const stats = lstatSync(path);
    const what = stats.isFile() ? readFileSync(path, 'utf8') : stats.isDirectory() ? 'folder' : `special ${stats.mode}`;
    return [name, `${what} | ${stats.mode} | ${stats.mtimeMs}`];
  }));
}

/** A folder of old files, some named like the stores' own files: nothing in it may change. */
function oldFilesFolder() {
  const dir = tempDir('store-target-');
  for (const name of ['other-session.json', 'abc.json.1234.tmp', 'notes.txt', 'keep.json.bak']) {
    writeFileSync(join(dir, name), `{"digests": []} ${name}`);
    makeOld(join(dir, name));
  }
  return dir;
}

test('a store folder that is a link (to a folder of old files named like store files) is not used: nothing is stored, the target untouched', posix, () => {
  for (const [name, dirOf, use] of STORES) {
    const env = privateEnv();
    const target = oldFilesFolder();
    const before = snapshot(target);
    const targetMode = statSync(target).mode;
    mkdirSync(dirname(dirOf(env)), { recursive: true });
    symlinkSync(target, dirOf(env));
    for (const request of [1, 2, 3]) assert.equal(use(env), false, `${name}, request ${request}`);
    assert.deepEqual(snapshot(target), before, `${name}: every file in the target is still there, unchanged`);
    assert.equal(statSync(target).mode, targetMode, `${name}: the target's mode is unchanged`);
  }
});

// Each plants something other than a regular file of this user at <store>/sess-1.json; the store is then not used and the plant stays.
const BAD_SESSION_FILES = [
  ['a link to a JSON file', (path) => {
    const outside = join(tempDir('store-outside-'), 'victim.json');
    writeFileSync(outside, '{"digests": []}');
    symlinkSync(outside, path);
    return () => readFileSync(outside, 'utf8') === '{"digests": []}';
  }],
  ['a dangling link', (path) => {
    const missing = join(tempDir('store-outside-'), 'created-through-the-link.json');
    symlinkSync(missing, path);
    return () => readdirSync(dirname(missing)).length === 0;
  }],
  ['a folder', (path) => {
    mkdirSync(path);
    return () => lstatSync(path).isDirectory();
  }],
]; // a FIFO is tested through the hook process below: a read that blocks here would hang the whole test file

test('a session file that is a link, a dangling link or a folder is not used, and it is left as it was', posix, () => {
  for (const [store, dirOf, use] of STORES) {
    for (const [name, plant] of BAD_SESSION_FILES) {
      const env = privateEnv();
      mkdirSync(dirOf(env), { recursive: true, mode: 0o700 });
      const unchanged = plant(join(dirOf(env), 'sess-1.json'));
      for (const request of [1, 2]) assert.equal(use(env), false, `${store}, ${name}, request ${request}`);
      assert.ok(unchanged(), `${store}, ${name}: left as it was`);
    }
  }
});

/** Hard-links a root-owned file to target (macOS allows it; Linux with protected_hardlinks does not); true when target is another owner's. */
function linkRootOwnedFile(target) {
  for (const source of ['/private/etc/hosts', '/etc/hosts']) {
    try {
      linkSync(source, target);
      return lstatSync(target).uid !== process.getuid();
    } catch {
      // not linkable here (another volume, or not allowed): try the next one
    }
  }
  return false;
}

test('a session file of another owner (a hard link to a root-owned file) is not used and stays as it is', posix, (t) => {
  for (const [store, dirOf, use] of STORES) {
    const env = privateEnv();
    mkdirSync(dirOf(env), { recursive: true, mode: 0o700 });
    const file = join(dirOf(env), 'sess-1.json');
    if (!linkRootOwnedFile(file)) return t.skip('no root-owned file can be hard-linked here (Linux protected_hardlinks, or root)');
    const before = lstatSync(file);
    for (const request of [1, 2]) assert.equal(use(env), false, `${store}, request ${request}`);
    assert.deepEqual([lstatSync(file).ino, lstatSync(file).uid], [before.ino, before.uid], `${store}: the link is left in place`);
  }
});

test('a socket at the session file is not used either', posix, async () => {
  for (const [store, dirOf, use] of STORES) {
    const home = makeTempDir('ss-', '/tmp'); // a unix socket path must stay short (about 100 bytes), and the launcher's TMPDIR is long
    const env = { HOME: home, USERPROFILE: home, CLAUDE_GUARD_LOG: join(home, 'g.jsonl') };
    mkdirSync(dirOf(env), { recursive: true, mode: 0o700 });
    const server = createServer();
    await new Promise((listening) => server.listen(join(dirOf(env), 'sess-1.json'), listening));
    try {
      assert.equal(use(env), false, store);
      assert.ok(lstatSync(join(dirOf(env), 'sess-1.json')).isSocket(), store);
    } finally {
      server.close();
    }
  }
});

test('a store folder that is a file, or that this user cannot write, is not used on any request', posix, () => {
  const permissionsApply = process.getuid() !== 0; // root writes anyway
  for (const [name, dirOf, use] of STORES) {
    const asFile = privateEnv();
    mkdirSync(dirname(dirOf(asFile)), { recursive: true });
    writeFileSync(dirOf(asFile), 'not a folder');
    for (const request of [1, 2]) assert.equal(use(asFile), false, `${name}: a file, request ${request}`);
    assert.equal(readFileSync(dirOf(asFile), 'utf8'), 'not a folder');
    const readOnly = privateEnv();
    mkdirSync(dirname(dirOf(readOnly)), { recursive: true });
    mkdirSync(dirOf(readOnly), { mode: 0o500 }); // recursive would make the parents 0500 too
    try {
      if (permissionsApply) for (const request of [1, 2]) assert.equal(use(readOnly), false, `${name}: read-only, request ${request}`);
      assert.equal(statSync(dirOf(readOnly)).mode & 0o777, 0o500, `${name}: an existing folder keeps its mode`);
    } finally {
      chmodSync(dirOf(readOnly), 0o700);
    }
  }
});

test('cleanup removes only the store\'s own old regular files: 500 old session and temp files go, 5 foreign entries and a fresh file stay', posix, () => {
  for (const [name, dirOf, use] of STORES) {
    const env = privateEnv();
    const dir = dirOf(env);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (let i = 0; i < 500; i++) {
      const file = join(dir, i % 2 === 0 ? `old-${i}.json` : `old-${i}.json.${i.toString(16)}.tmp`);
      writeFileSync(file, '{}');
      makeOld(file);
    }
    const victim = join(tempDir('store-outside-'), 'victim.json');
    writeFileSync(victim, 'keep');
    makeOld(victim);
    for (const foreign of ['notes.txt', 'old-x.json.bak', 'UPPER.JSON']) {
      writeFileSync(join(dir, foreign), 'keep');
      makeOld(join(dir, foreign));
    }
    mkdirSync(join(dir, 'old-folder.json'));
    makeOld(join(dir, 'old-folder.json'));
    symlinkSync(victim, join(dir, 'old-link.json'));
    lutimesSync(join(dir, 'old-link.json'), EIGHT_DAYS_AGO, EIGHT_DAYS_AGO);
    writeFileSync(join(dir, 'fresh.json'), '{}');
    assert.equal(use(env), true, name);
    const left = ['UPPER.JSON', 'fresh.json', 'notes.txt', 'old-folder.json', 'old-link.json', 'old-x.json.bak', 'sess-1.json'];
    assert.deepEqual(readdirSync(dir).sort(), left.sort(), name);
    assert.equal(readFileSync(victim, 'utf8'), 'keep', `${name}: the link's target is untouched`);
  }
});

test('readSessionFile and writeSessionFile: null before the first write, a bad id never touches a path, an oversized file is not trusted', () => {
  const dir = join(privateEnv().HOME, 'store');
  assert.equal(readSessionFile(dir, 'sess-1', 100), null, 'no folder yet');
  assert.equal(writeSessionFile(dir, 'sess-1', 'x'.repeat(50)), true);
  assert.equal(readSessionFile(dir, 'sess-1', 100), 'x'.repeat(50));
  assert.equal(readSessionFile(dir, 'sess-1', 49), undefined, 'over maxBytes');
  assert.equal(readSessionFile(dir, 'sess-2', 100), null, 'no file yet');
  for (const bad of ['../escape', 'a/b', '', 'x'.repeat(101), 42, undefined]) {
    assert.equal(writeSessionFile(dir, bad, 'x'), false, String(bad));
    assert.equal(readSessionFile(dir, bad, 100), undefined, String(bad));
  }
  assert.deepEqual(readdirSync(dirname(dir)), ['store'], 'nothing was written next to the store');
  assert.deepEqual(readdirSync(dir), ['sess-1.json'], 'no temp file is left behind');
  if (process.platform !== 'win32') assert.deepEqual([statSync(dir).mode & 0o777, statSync(join(dir, 'sess-1.json')).mode & 0o777], [0o700, 0o600]);
});

// A child process runs the calls: a store that waited on a FIFO would hang here, and only the child's timeout may then stop it.
const FIFO_CHILD_SCRIPT = `
import { readSessionFile, writeSessionFile } from ${JSON.stringify(new URL('../home/hooks/lib/session-store.mjs', import.meta.url).href)};
import { cachedVerdict, storeVerdict } from ${JSON.stringify(new URL('../home/hooks/lib/tidy-gate-store.mjs', import.meta.url).href)};
const [directDir, repo, verdict] = process.argv.slice(1).map((json) => JSON.parse(json));
const env = { HOME: process.env.HOME, USERPROFILE: process.env.HOME };
const wrote = writeSessionFile(directDir, 'sess-1', 'text');
const read = readSessionFile(directDir, 'sess-1', 100) ?? 'unusable';
storeVerdict(env, 'sess-1', repo, verdict);
console.log(JSON.stringify({ wrote, read, cached: cachedVerdict(env, 'sess-1', repo) ?? null }));
`;

function runStoreChild(home) {
  const args = ['--input-type=module', '-e', FIFO_CHILD_SCRIPT, ...[directDir({ HOME: home }), GATE_REPO, GATE_VERDICT].map((value) => JSON.stringify(value))];
  const env = cleanEnv({ HOME: home, USERPROFILE: home, TMPDIR: home });
  const started = Date.now();
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', env, timeout: CHILD_TIMEOUT_MS });
  assert.equal(result.error, undefined, 'the child returned in time');
  assert.equal(result.status, 0, result.stderr);
  return { ms: Date.now() - started, ...JSON.parse(result.stdout) };
}

test('a FIFO at a session file or at the lock never makes a store wait: it answers at once, nothing stored, the FIFO stays', posix, () => {
  const home = privateEnv().HOME;
  const env = { HOME: home };
  for (const dir of [directDir(env), gateDir(env)]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    mkfifo(join(dir, 'sess-1.json'));
  }
  mkfifo(join(gateDir(env), 'sess-1.lock')); // the lock's own name: taken, never read through, never waited on
  const result = runStoreChild(home);
  assert.deepEqual([result.wrote, result.read, result.cached], [false, 'unusable', null]);
  assert.ok(result.ms < CHILD_TIMEOUT_MS / 4, `answered at once (${result.ms} ms)`);
  for (const path of [join(directDir(env), 'sess-1.json'), join(gateDir(env), 'sess-1.json'), join(gateDir(env), 'sess-1.lock')]) {
    assert.ok(lstatSync(path).isFIFO(), `${path} is still a FIFO`);
  }
});

// Audit of 768f9aa (M1, M3): a slow holder's lock was stolen after 0.5 s and its release then deleted the next holder's lock, so
// three writers each "won"; and status.mjs's `<stem>.lock` deleted a package manager's lock file. The lock now holds `<pid> <token>`.
const LOCK_TOKEN = /^(\d+) [0-9a-f]{32}$/;
const OTHER_TOKEN = `${process.pid} ${'f'.repeat(32)}`;
function agedLock(dir, text, ageMs) {
  const lock = join(dir, 'sess-1.lock');
  writeFileSync(lock, text);
  const then = new Date(Date.now() - ageMs);
  utimesSync(lock, then, then);
  return lock;
}
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid; // the child has exited when spawnSync returns

test('withSessionLock holds a lock naming this process with a random token, and removes it after the turn', () => {
  const dir = tempDir('lock-');
  const seen = withSessionLock(dir, 'sess-1', () => readFileSync(join(dir, 'sess-1.lock'), 'utf8'));
  assert.equal(LOCK_TOKEN.exec(seen)?.[1], String(process.pid));
  assert.deepEqual(readdirSync(dir), []);
});

test('a release removes only its own lock: a lock that now holds another token stays', () => {
  const dir = tempDir('lock-');
  const outcome = withSessionLock(dir, 'sess-1', () => {
    writeFileSync(join(dir, 'sess-1.lock'), OTHER_TOKEN); // another caller took the lock over meanwhile
    return 'ran';
  });
  assert.equal(outcome, 'ran');
  assert.equal(readFileSync(join(dir, 'sess-1.lock'), 'utf8'), OTHER_TOKEN);
});

test('a live process\'s lock older than 0.5 s but younger than the held limit is not taken: the caller gives up, the lock stays', () => {
  const dir = tempDir('lock-');
  const lock = agedLock(dir, OTHER_TOKEN, 900);
  let ran = false;
  assert.equal(withSessionLock(dir, 'sess-1', () => { ran = true; }), undefined);
  assert.equal(ran, false);
  assert.equal(readFileSync(lock, 'utf8'), OTHER_TOKEN);
});

test('a stale lock is taken when its process is gone, its owner is unknown (empty file), or it is far older than any turn', () => {
  for (const [text, ageMs] of [[`${deadPid()} ${'a'.repeat(32)}`, 600], ['', 600], [OTHER_TOKEN, 10_000]]) {
    const dir = tempDir('lock-');
    agedLock(dir, text, ageMs);
    assert.equal(withSessionLock(dir, 'sess-1', () => 'ran'), 'ran', JSON.stringify(text));
    assert.deepEqual(readdirSync(dir), [], 'our lock is gone after the turn');
  }
});

test('lockFile names the lock instead of <session>.lock; a name with a path or no extension is refused before any work', () => {
  const dir = tempDir('lock-');
  const names = withSessionLock(dir, 'STATUS', () => readdirSync(dir), { lockFile: '.STATUS.status-lock' });
  assert.deepEqual(names, ['.STATUS.status-lock']);
  for (const lockFile of ['../x.lock', 'a/b.lock', 'plain', '..', '.lock']) {
    assert.equal(withSessionLock(dir, 'STATUS', () => 'ran', { lockFile }), undefined, lockFile);
  }
  assert.deepEqual(readdirSync(dir), []);
});

// Audit of 75af2e9 (m1): a waiter that judged a lock stale and paused right before deleting it removed the lock another waiter had
// taken meanwhile, so both ran. The other waiter's take-over is put right before this caller's first change at the lock's name.
test('a lock another waiter takes just before the stale one is removed stays, and this caller does not run over it', () => {
  const dir = tempDir('lock-');
  const lock = agedLock(dir, `${deadPid()} ${'a'.repeat(32)}`, 600);
  const { rmSync: realRm, renameSync: realRename } = fs;
  let raced = false;
  const otherWaiterTakesOver = (path) => {
    if (raced || path !== lock) return;
    raced = true;
    realRm(lock); // the other waiter removed the stale lock ...
    fs.writeFileSync(lock, OTHER_TOKEN); // ... and took a new one: a live pid, fresh
  };
  fs.rmSync = (path, ...rest) => { otherWaiterTakesOver(path); return realRm(path, ...rest); };
  fs.renameSync = (from, ...rest) => { otherWaiterTakesOver(from); return realRename(from, ...rest); };
  syncBuiltinESMExports();
  let outcome;
  try {
    outcome = withSessionLock(dir, 'sess-1', () => 'ran');
  } finally {
    Object.assign(fs, { rmSync: realRm, renameSync: realRename });
    syncBuiltinESMExports();
  }
  assert.equal(raced, true, 'the take-over happened');
  assert.equal(outcome, undefined, 'the live lock is waited on, not run over');
  assert.equal(readFileSync(lock, 'utf8'), OTHER_TOKEN);
  assert.deepEqual(readdirSync(dir), ['sess-1.lock'], 'nothing moved aside is left');
});

test('when a third caller takes the free name before the moved lock is put back, its lock stays and nothing moved aside is left', () => {
  const dir = tempDir('lock-');
  const lock = agedLock(dir, `${deadPid()} ${'a'.repeat(32)}`, 600);
  const third = `${process.pid} ${'e'.repeat(32)}`;
  const { renameSync: realRename, linkSync: realLink } = fs;
  fs.renameSync = (from, ...rest) => {
    if (from === lock && readFileSync(lock, 'utf8') !== OTHER_TOKEN) {
      fs.rmSync(lock); // a second waiter removed the stale lock and took a new one, just before this caller's rename
      fs.writeFileSync(lock, OTHER_TOKEN);
    }
    return realRename(from, ...rest);
  };
  fs.linkSync = (from, to) => {
    fs.writeFileSync(to, third); // a third caller took the free name first
    return realLink(from, to);
  };
  syncBuiltinESMExports();
  let outcome;
  try {
    outcome = withSessionLock(dir, 'sess-1', () => 'ran');
  } finally {
    Object.assign(fs, { renameSync: realRename, linkSync: realLink });
    syncBuiltinESMExports();
  }
  assert.equal(outcome, undefined, 'the third caller\'s live lock is waited on');
  assert.equal(readFileSync(lock, 'utf8'), third);
  assert.deepEqual(readdirSync(dir), ['sess-1.lock']);
});

// Audit of 2ca5bb1 (S1): taking over a stale lock by renaming it aside freed the lock's name, so with several waiters a third caller took
// it, ran inside the live holder's turn, and the put-back then failed or deleted that holder's lock. Now one waiter at a time breaks a
// stale lock, behind an O_EXCL `<lock>.break` file.
const BREAKER_NAME = 'sess-1.lock.break';
const STALE_LOCK_AGE_MS = 600; // above the 0.5 s a dead holder's lock needs to count as stale
const WAITERS = 8;
const STALE_ROUNDS = 40; // each round is its own folder with its own stale lock; the old code overlapped in about 1 round in 8
const ROUND_MS = 120; // all waiters start a round together: the whole race happens in the first few ms
const TURN_MS = 3; // a turn long enough that an overlapping caller finds the other still inside
const SESSION_LOCK_URL = new URL('../home/hooks/lib/session-lock.mjs', import.meta.url).href;
const READY_LINE = 'ready\n';
// A racing child's half of the start barrier: it says it is ready, then waits for the go file the parent writes once every child is ready.
const WAIT_FOR_GO = `process.stdout.write(${JSON.stringify(READY_LINE)});
while (!existsSync(goFile)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);`;
const WAITER_SCRIPT = `
import { closeSync, existsSync, openSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { withSessionLock } from ${JSON.stringify(SESSION_LOCK_URL)};
const [root, goFile, rounds, roundMs, turnMs] = process.argv.slice(1);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
${WAIT_FOR_GO}
const startAt = statSync(goFile).mtimeMs; // every waiter paces its rounds from the one instant the go file was written
const tally = { ran: 0, overlapped: 0 };
for (let round = 0; round < Number(rounds); round++) {
  pause(Math.max(0, Number(startAt) + round * Number(roundMs) - Date.now()));
  const dir = join(root, 'round-' + round);
  const inside = join(dir, 'inside');
  withSessionLock(dir, 'sess-1', () => {
    try {
      closeSync(openSync(inside, 'wx')); // exists while a turn runs: a second turn at the same time finds it
    } catch {
      tally.overlapped++;
      return;
    }
    pause(Number(turnMs));
    unlinkSync(inside);
    tally.ran++;
  });
}
console.log(JSON.stringify(tally));
`;

/** Starts a child; `ready` settles at its ready line (rejects with its stderr if it exits first), `output` is what it printed after that line, once it exited 0. */
function startChild(args, env) {
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
  let out = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const sawReady = new Promise((resolve) => child.stdout.on('data', (chunk) => {
    out += chunk;
    if (out.startsWith(READY_LINE)) resolve();
  }));
  const output = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out.slice(READY_LINE.length)) : reject(new Error(`child exited ${code}: ${stderr}`))));
  });
  return { ready: Promise.race([sawReady, output]), output };
}

/** Starts `count` children of one script, writes the go file once every one is ready, and resolves with what each printed. */
async function runTogether(count, args, goFile, env) {
  const children = Array.from({ length: count }, () => startChild(args, env));
  try {
    await Promise.all(children.map((child) => child.ready));
  } finally {
    writeFileSync(goFile, ''); // also frees the children that are ready when another one died
  }
  return Promise.all(children.map((child) => child.output));
}

async function runWaiters(root) {
  const goFile = join(root, 'go');
  const args = ['--input-type=module', '-e', WAITER_SCRIPT, root, goFile, String(STALE_ROUNDS), String(ROUND_MS), String(TURN_MS)];
  return (await runTogether(WAITERS, args, goFile)).map((output) => JSON.parse(output));
}

test('several waiters on one stale lock never run two turns at once', posix, async () => {
  const root = tempDir('lock-race-');
  for (let round = 0; round < STALE_ROUNDS; round++) {
    const dir = join(root, `round-${round}`);
    mkdirSync(dir, { mode: 0o700 });
    agedLock(dir, `${deadPid()} ${'a'.repeat(32)}`, STALE_LOCK_AGE_MS);
  }
  const tallies = await runWaiters(root);
  const total = (key) => tallies.reduce((sum, tally) => sum + tally[key], 0);
  assert.equal(total('overlapped'), 0, 'two turns ran at the same time');
  assert.ok(total('ran') >= STALE_ROUNDS, 'every round was taken over by someone');
});

test('a waiter that cannot create <lock>.break treats a stale lock as busy and leaves it where it is', () => {
  const dir = tempDir('lock-');
  const lock = agedLock(dir, `${deadPid()} ${'a'.repeat(32)}`, STALE_LOCK_AGE_MS);
  const breaker = join(dir, BREAKER_NAME);
  writeFileSync(breaker, OTHER_TOKEN); // another waiter is breaking this lock right now
  assert.equal(withSessionLock(dir, 'sess-1', () => 'ran'), undefined);
  assert.deepEqual(readdirSync(dir).sort(), ['sess-1.lock', BREAKER_NAME]);
  assert.equal(readFileSync(lock, 'utf8').endsWith('a'.repeat(32)), true, 'the stale lock was not touched');
});

test('a .break file left by a killed waiter is removed once it is stale, and the lock is then taken over', () => {
  const dir = tempDir('lock-');
  agedLock(dir, `${deadPid()} ${'a'.repeat(32)}`, STALE_LOCK_AGE_MS);
  const breaker = join(dir, BREAKER_NAME);
  writeFileSync(breaker, `${deadPid()} ${'b'.repeat(32)}`);
  const then = new Date(Date.now() - STALE_LOCK_AGE_MS);
  utimesSync(breaker, then, then);
  assert.equal(withSessionLock(dir, 'sess-1', () => 'ran'), 'ran');
  assert.deepEqual(readdirSync(dir), [], 'neither the lock nor the breaker file is left');
});

test('a link planted at the .break name is never followed: the store is unusable and the link target is untouched', posix, () => {
  const dir = tempDir('lock-');
  agedLock(dir, `${deadPid()} ${'a'.repeat(32)}`, STALE_LOCK_AGE_MS);
  const victim = join(tempDir('lock-outside-'), 'victim.txt');
  writeFileSync(victim, 'keep');
  symlinkSync(victim, join(dir, BREAKER_NAME));
  assert.equal(withSessionLock(dir, 'sess-1', () => 'ran'), undefined);
  assert.equal(readFileSync(victim, 'utf8'), 'keep');
});

// Two writers at once and a crash midway, through the store itself: each writer reads the session file, adds one and writes it back inside
// the lock. Without the lock two writers read the same number and one of the two changes is lost.
const COUNTER_WRITERS = 4;
const COUNTER_ROUNDS = 25;
const SESSION_STORE_URL = new URL('../home/hooks/lib/session-store.mjs', import.meta.url).href;
const COUNTER_SCRIPT = `
import { existsSync } from 'node:fs';
import { readSessionFile, writeSessionFile } from ${JSON.stringify(SESSION_STORE_URL)};
import { withSessionLock } from ${JSON.stringify(SESSION_LOCK_URL)};
const [dir, goFile, rounds] = process.argv.slice(1);
${WAIT_FOR_GO}
let added = 0;
for (let round = 0; round < Number(rounds); round++) {
  added += withSessionLock(dir, 'sess-1', () => {
    const now = Number(readSessionFile(dir, 'sess-1', 100) ?? 0);
    return writeSessionFile(dir, 'sess-1', String(now + 1)) ? 1 : 0;
  }) ?? 0;
}
console.log(added);
`;

test('writers that each add one to a session file at the same moment never lose a change', posix, async () => {
  const dir = join(tempDir('lock-counter-'), 'store');
  const goFile = join(dirname(dir), 'go');
  const args = ['--input-type=module', '-e', COUNTER_SCRIPT, dir, goFile, String(COUNTER_ROUNDS)];
  const added = (await runTogether(COUNTER_WRITERS, args, goFile, cleanEnv({}))).map(Number);
  const total = added.reduce((sum, count) => sum + count, 0);
  assert.equal(readSessionFile(dir, 'sess-1', 100), String(total), 'the file holds exactly the changes that were stored');
  assert.ok(total >= (COUNTER_WRITERS * COUNTER_ROUNDS) / 2, `most turns got the lock (${total} of ${COUNTER_WRITERS * COUNTER_ROUNDS})`);
  assert.deepEqual(readdirSync(dir), ['sess-1.json'], 'no lock or temp file is left');
});

// The child takes the lock, then is killed (SIGKILL) at the moment its write would rename the temp file over the session file.
const CRASH_SCRIPT = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { writeSessionFile } from ${JSON.stringify(SESSION_STORE_URL)};
import { withSessionLock } from ${JSON.stringify(SESSION_LOCK_URL)};
const dir = process.argv[1];
fs.renameSync = () => process.kill(process.pid, 'SIGKILL'); // the crash, after the temp file is written and before the rename
syncBuiltinESMExports();
withSessionLock(dir, 'sess-1', () => writeSessionFile(dir, 'sess-1', 'half-done'));
`;

test('a writer killed between its temp file and the rename leaves the old file whole; the next caller takes over the stale lock and writes', posix, async () => {
  const dir = join(tempDir('lock-crash-'), 'store');
  assert.equal(writeSessionFile(dir, 'sess-1', 'before'), true);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', CRASH_SCRIPT, dir], { env: cleanEnv({}), timeout: CHILD_TIMEOUT_MS });
  assert.equal(child.signal, 'SIGKILL', `the child crashed at the rename (status ${child.status}, ${child.stderr})`);
  const left = readdirSync(dir).sort();
  assert.equal(left.length, 3, `session file, the dead holder's lock and the temp file: ${left}`);
  assert.deepEqual(left.filter((name) => !name.endsWith('.tmp')), ['sess-1.json', 'sess-1.lock']);
  assert.equal(readSessionFile(dir, 'sess-1', 100), 'before', 'a reader sees the old whole file, never the half-written one');
  // the dead holder's lock is stale once it is 0.5 s old: this call waits for that inside withSessionLock (its own bounded wait)
  assert.equal(withSessionLock(dir, 'sess-1', () => writeSessionFile(dir, 'sess-1', 'after')), true, 'the lock was taken over');
  assert.equal(readSessionFile(dir, 'sess-1', 100), 'after');
  assert.deepEqual(readdirSync(dir).filter((name) => !name.endsWith('.tmp')), ['sess-1.json'], 'the dead holder\'s lock is gone');
});
