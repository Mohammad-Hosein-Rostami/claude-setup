// Purpose: browser-free tests for the Figma token lookup in lib/figma-api.mjs (readKeychain, figmaToken, fetchFileVersion): the
// keychain is read only through a stub `run`/`keychain`, so the real /usr/bin/security and the real keychain are never reached; the
// one case that goes through fetchFileVersion's defaults replaces node:child_process.execFileSync after proving the replacement
// reaches an already-loaded named import. The token is a fake string. Exports: none.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { format } from 'node:util';
import { UsageError } from '../lib/errors.mjs';
import { fetchFileVersion, figmaToken, readKeychain } from '../lib/figma-api.mjs';
import { isolateEach } from './isolated-env.mjs';

const getRoot = isolateEach('figma-keychain');
const TOKEN = 'fake-token-for-test';
const ENV_TOKEN = 'fake-env-token-for-test';
const FILE = 'FileKey1';
const SERVICE = 'figma-token';
const SECURITY_BINARY = '/usr/bin/security';
const KEYCHAIN_TIMEOUT_MS = 10000;
const FAKE_HOME = path.join(path.sep, 'fake', 'real-home');
const OTHER_HOME = path.join(path.sep, 'fake', 'scratch-home');
const CONSOLE_METHODS = ['log', 'error', 'warn', 'info'];

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A `run`/`keychain` stub that records its calls and returns `value` (or throws it when it is an Error). */
function stubOf(value) {
  const calls = [];
  const stub = (...args) => {
    calls.push(args);
    if (value instanceof Error) throw value;
    return value;
  };
  return { stub, calls };
}

/** Replace global fetch; every call is recorded as {url, init}. */
function stubFetch(answer) {
  const calls = [];
  mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), init });
    return answer();
  });
  return calls;
}

/**
 * Record everything printed through console.* and process.stdout/stderr .write, so a test can search it for the token.
 * The console methods are swallowed; the stream writes are recorded and still passed on, because the test runner reports
 * through them.
 */
function captureOutput() {
  const lines = [];
  for (const method of CONSOLE_METHODS) mock.method(console, method, (...args) => lines.push(format(...args)));
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    mock.method(stream, 'write', (chunk, ...rest) => {
      lines.push(String(chunk));
      return write(chunk, ...rest);
    });
  }
  return lines;
}

const leaksToken = (lines) => lines.filter((line) => line.includes(TOKEN));

test('readKeychain asks /usr/bin/security once for the item, with a 10 s timeout and stderr ignored', () => {
  const { stub, calls } = stubOf(`${TOKEN}\n`);
  readKeychain(SERVICE, stub);
  assert.equal(calls.length, 1);
  const [binary, args, options] = calls[0];
  assert.equal(binary, SECURITY_BINARY);
  assert.deepEqual(args, ['find-generic-password', '-s', SERVICE, '-w']);
  assert.deepEqual(options, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: KEYCHAIN_TIMEOUT_MS });
});

test('readKeychain names the service it was asked for', () => {
  const { stub, calls } = stubOf(TOKEN);
  readKeychain('another-item', stub);
  assert.deepEqual(calls[0][1], ['find-generic-password', '-s', 'another-item', '-w']);
});

test('readKeychain trims the trailing newline off the token', () => {
  assert.equal(readKeychain(SERVICE, stubOf(`${TOKEN}\n`).stub), TOKEN);
});

test('readKeychain returns null for empty or whitespace-only output, not an empty string', () => {
  for (const output of ['', '\n', '  \n\t ']) assert.equal(readKeychain(SERVICE, stubOf(output).stub), null, JSON.stringify(output));
});

test('readKeychain returns null instead of throwing when the run fails (missing item, timeout, denied)', () => {
  const missing = Object.assign(new Error('Command failed: security exit 44'), { status: 44 });
  const timedOut = Object.assign(new Error('spawnSync /usr/bin/security ETIMEDOUT'), { code: 'ETIMEDOUT' });
  const denied = new Error(`user denied access (${TOKEN})`);
  for (const failure of [missing, timedOut, denied]) assert.equal(readKeychain(SERVICE, stubOf(failure).stub), null, failure.message);
});

test('figmaToken: the FIGMA_TOKEN env wins and the keychain is never read', () => {
  const { stub, calls } = stubOf(TOKEN);
  const token = figmaToken({ env: { FIGMA_TOKEN: ENV_TOKEN }, platform: 'darwin', home: FAKE_HOME, realHome: FAKE_HOME, keychain: stub });
  assert.equal(token, ENV_TOKEN);
  assert.equal(calls.length, 0);
});

test('figmaToken: on linux and win32 with no env the keychain is never read and a UsageError follows', () => {
  for (const platform of ['linux', 'win32']) {
    for (const [home, realHome] of [[FAKE_HOME, FAKE_HOME], [OTHER_HOME, FAKE_HOME]]) {
      const { stub, calls } = stubOf(TOKEN);
      assert.throws(() => figmaToken({ env: {}, platform, home, realHome, keychain: stub }), UsageError, `${platform} ${home}`);
      assert.equal(calls.length, 0, `${platform} ${home}`);
    }
  }
});

test('figmaToken: on darwin under a scratch HOME (not the real one) the keychain is not read', () => {
  const { stub, calls } = stubOf(TOKEN);
  assert.throws(() => figmaToken({ env: {}, platform: 'darwin', home: OTHER_HOME, realHome: FAKE_HOME, keychain: stub }), UsageError);
  assert.equal(calls.length, 0);
});

test('figmaToken: on darwin with the real home the keychain item figma-token gives the token', () => {
  const { stub, calls } = stubOf(TOKEN);
  const token = figmaToken({ env: {}, platform: 'darwin', home: FAKE_HOME, realHome: FAKE_HOME, keychain: stub });
  assert.equal(token, TOKEN);
  assert.deepEqual(calls, [[SERVICE]]);
});

test('the keychain token is never printed when readKeychain and figmaToken return it', () => {
  const output = captureOutput();
  assert.equal(readKeychain(SERVICE, stubOf(`${TOKEN}\n`).stub), TOKEN);
  assert.equal(figmaToken({ env: {}, platform: 'darwin', home: FAKE_HOME, realHome: FAKE_HOME, keychain: stubOf(TOKEN).stub }), TOKEN);
  assert.deepEqual(leaksToken(output), []);
});

test('figmaToken: an empty FIGMA_TOKEN falls through to the keychain', () => {
  const token = figmaToken({ env: { FIGMA_TOKEN: '' }, platform: 'darwin', home: FAKE_HOME, realHome: FAKE_HOME, keychain: stubOf(TOKEN).stub });
  assert.equal(token, TOKEN);
});

test('figmaToken: a null or empty keychain value is a UsageError naming FIGMA_TOKEN and the keychain item, without any token', () => {
  for (const value of [null, '']) {
    assert.throws(
      () => figmaToken({ env: {}, platform: 'darwin', home: FAKE_HOME, realHome: FAKE_HOME, keychain: stubOf(value).stub }),
      (error) => error instanceof UsageError && error.message.includes('FIGMA_TOKEN') && error.message.includes(SERVICE) && !error.message.includes(TOKEN),
      JSON.stringify(value),
    );
  }
});

test('fetchFileVersion with only the keychain on darwin: sends the keychain value as X-Figma-Token, returns the version and prints no token', (t) => {
  if (process.platform !== 'darwin') {
    t.skip('the keychain default applies only when process.platform is darwin');
    return Promise.resolve();
  }
  return keychainOnlyFetchFileVersion();
});

/**
 * fetchFileVersion calls figmaToken() with its defaults, so the keychain read goes through the default `run`, the named
 * import execFileSync of lib/figma-api.mjs. Replace it on node:child_process and re-sync the builtin's ES exports; before any
 * figma-api call, prove with a probe module that was loaded BEFORE the replacement (as figma-api was) that the replacement
 * reaches a live named import. If it does not, the test fails here and the real /usr/bin/security is never run.
 */
async function keychainOnlyFetchFileVersion() {
  const probePath = path.join(getRoot(), 'tmp', 'probe-exec-file-sync.mjs');
  fs.writeFileSync(probePath, "import { execFileSync } from 'node:child_process';\nexport const current = () => execFileSync;\n");
  const probe = await import(pathToFileURL(probePath).href);
  const output = captureOutput();

  const { stub, calls } = stubOf(`${TOKEN}\n`);
  const original = childProcess.execFileSync;
  childProcess.execFileSync = stub;
  syncBuiltinESMExports();
  try {
    assert.equal(probe.current(), stub, 'the replacement must reach an already-loaded named import before figma-api is called');
    assert.notEqual(probe.current(), original);
    // os.homedir() follows HOME: set it to the real home so figmaToken's real-home test passes, which is safe only
    // because the replacement above is proven to be what the default `run` calls.
    process.env.HOME = os.userInfo().homedir;
    const requests = stubFetch(() => json({ file: { version: '987654' } }));

    const result = await fetchFileVersion(FILE);

    assert.deepEqual(result, { version: '987654' });
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].init, { headers: { 'X-Figma-Token': TOKEN } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], SECURITY_BINARY);
    assert.deepEqual(calls[0][1], ['find-generic-password', '-s', SERVICE, '-w']);
    assert.deepEqual(leaksToken(output), []);
  } finally {
    childProcess.execFileSync = original;
    syncBuiltinESMExports();
  }
}

test('the token is never logged or returned in a failure: failing fetchFileVersion and failing figmaToken', async () => {
  const output = captureOutput();
  process.env.FIGMA_TOKEN = TOKEN;

  stubFetch(() => {
    throw new Error('connect ECONNRESET');
  });
  const networkFailure = await fetchFileVersion(FILE);
  stubFetch(() => json({ message: 'Forbidden' }, 403));
  const httpFailure = await fetchFileVersion(FILE);
  stubFetch(() => json({ file: {} }));
  const noVersion = await fetchFileVersion(FILE);

  delete process.env.FIGMA_TOKEN;
  const leakyRun = stubOf(new Error(`security failed for ${TOKEN}`)).stub;
  assert.throws(
    () => figmaToken({ env: {}, platform: 'darwin', home: FAKE_HOME, realHome: FAKE_HOME, keychain: (service) => readKeychain(service, leakyRun) }),
    (error) => error instanceof UsageError && !error.message.includes(TOKEN),
  );

  assert.deepEqual([networkFailure, httpFailure, noVersion], [{ status: 'connect ECONNRESET' }, { status: '403' }, { status: 'no version in the answer' }]);
  assert.deepEqual(leaksToken(output), []);
  assert.ok(!JSON.stringify([networkFailure, httpFailure, noVersion]).includes(TOKEN));
});
