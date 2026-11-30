// Purpose: browser-free regression guard that the Figma token never reaches an output, an error, the `meta:` line or inputs.json: a token
// with a line break or NUL inside is a UsageError before any call, edge whitespace is stripped, and a fetch failure whose message repeats the
// token (undici does that for an invalid header value) surfaces only as a fixed text plus a code-shaped system error code, with no `cause`.
// fetch is stubbed (no network) except where the real fetch's own refusal of a bad header value is the point; the CLI cases run cli.mjs in a
// child process with a temp HOME. The token is a fake string. Exports: none.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { mock } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { UsageError } from '../lib/errors.mjs';
import { fetchFileVersion, fetchImages, fetchNode, figmaToken } from '../lib/figma-api.mjs';
import { replay } from '../lib/inputs.mjs';
import { isolateEach } from './isolated-env.mjs';

const getRoot = isolateEach('figma-token-leak');
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.mjs');
const UI_CHECK_DIR = path.dirname(CLI);

// SECRET stands for the part of the token after the line break; HEAD for the part before it. Neither may appear anywhere in an error.
const SECRET = 'SECRET';
const HEAD = 'tokhead';
const GOOD_TOKEN = 'tokgood';
const FILE = 'FileKey1';
const NODE = '1:1';
const NODES_PATH = `/v1/files/${FILE}/nodes`;
const FAKE_HOME = path.join(path.sep, 'fake', 'real-home');
const TOKEN_HEADER = 'X-Figma-Token';
const KEYCHAIN_ITEM = 'the figma-token keychain item';
const ENV_NAME = 'FIGMA_TOKEN';
const CODE = 'ENOTFOUND';
const REFUSED = 'ECONNREFUSED';
const BREAKS = [['LF', '\n'], ['CR', '\r'], ['NUL', '\0']];
// A real process.env value cannot hold a NUL (the operating system ends it there), so the API calls, which read process.env, take the rest.
const PROCESS_ENV_BREAKS = BREAKS.filter(([, character]) => character !== '\0');
const CLI_USAGE_EXIT = 2;
const USAGE_PREFIX = 'usage/setup error';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const withBreak = (character) => `${HEAD}${character}${SECRET}`;
const hasSecret = (text) => String(text).includes(SECRET);

/** The error undici's fetch rejects with for a network failure: a TypeError whose message and cause message both repeat the secret. */
const leakyFetchError = (code = CODE) => new TypeError(`fetch failed: ${SECRET}`, { cause: Object.assign(new Error(`boom ${SECRET}`), { code }) });

/** Replace global fetch with `answer`; every call is recorded as {url, init}. */
function stubFetch(answer) {
  const calls = [];
  mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), init });
    return answer();
  });
  return calls;
}

const rejectWith = (reason) => () => Promise.reject(reason);

/** The token lookup as the keychain path takes it: no env token, macOS, the real home, the keychain stub answering `value`. */
const keychainLookup = (value) => () => figmaToken({ env: {}, platform: 'darwin', home: FAKE_HOME, realHome: FAKE_HOME, keychain: () => value });

/** The rejection of `promise`, or a failed assertion when it resolves. */
async function rejectionOf(promise) {
  let error;
  await promise.then(() => assert.fail('expected a rejection'), (reason) => { error = reason; });
  return error;
}

test('figmaToken: an env token with a line break or NUL inside is a UsageError that names FIGMA_TOKEN and repeats none of it', () => {
  for (const [name, character] of BREAKS) {
    assert.throws(
      () => figmaToken({ env: { FIGMA_TOKEN: withBreak(character) } }),
      (error) => {
        assert.ok(error instanceof UsageError, name);
        assert.ok(error.message.startsWith(ENV_NAME), `${name}: ${error.message}`);
        assert.ok(!hasSecret(error.message) && !error.message.includes(HEAD), `${name}: ${error.message}`);
        assert.ok(!hasSecret(error.stack), name);
        return true;
      },
    );
  }
});

test('figmaToken: a keychain token with a line break or NUL inside is a UsageError that names the keychain item and repeats none of it', () => {
  for (const [name, character] of BREAKS) {
    assert.throws(
      keychainLookup(withBreak(character)),
      (error) => {
        assert.ok(error instanceof UsageError, name);
        assert.ok(error.message.startsWith(KEYCHAIN_ITEM), `${name}: ${error.message}`);
        assert.ok(!hasSecret(error.message) && !error.message.includes(HEAD), `${name}: ${error.message}`);
        assert.ok(!hasSecret(error.stack), name);
        return true;
      },
    );
  }
});

test('an API call with a token that holds a line break rejects with the UsageError and never calls fetch', async () => {
  const calls = stubFetch(() => json({}));
  const apiCalls = [
    ['fetchNode', () => fetchNode(FILE, NODE)],
    ['fetchImages', () => fetchImages(FILE, [NODE], 1)],
    ['fetchFileVersion', () => fetchFileVersion(FILE)],
  ];
  for (const [name, character] of PROCESS_ENV_BREAKS) {
    process.env.FIGMA_TOKEN = withBreak(character);
    for (const [call, start] of apiCalls) {
      const error = await rejectionOf(start());
      const label = `${call} with ${name}`;
      assert.ok(error instanceof UsageError, label);
      assert.ok(error.message.startsWith(ENV_NAME), `${label}: ${error.message}`);
      assert.ok(!hasSecret(error.message) && !hasSecret(error.stack), label);
    }
  }
  assert.equal(calls.length, 0);
});

test('figmaToken: whitespace at the edges of an env token is dropped, a line break inside is not allowed', () => {
  for (const raw of [`${GOOD_TOKEN}\n`, `  ${GOOD_TOKEN}\r\n`, `\t${GOOD_TOKEN} `]) {
    assert.equal(figmaToken({ env: { FIGMA_TOKEN: raw } }), GOOD_TOKEN, JSON.stringify(raw));
  }
});

test('fetchFileVersion sends an env token that ends in a line break to Figma without it', async () => {
  const calls = stubFetch(() => json({ file: { version: '7' } }));
  process.env.FIGMA_TOKEN = `${GOOD_TOKEN}\n`;
  assert.deepEqual(await fetchFileVersion(FILE), { version: '7' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers[TOKEN_HEADER], GOOD_TOKEN);
});

test('a failed fetch (message and cause message repeat the token) rejects with the fixed text and the system error code, no cause', async () => {
  process.env.FIGMA_TOKEN = GOOD_TOKEN;
  stubFetch(rejectWith(leakyFetchError()));
  const error = await rejectionOf(fetchNode(FILE, NODE));
  assert.equal(error.message, `Figma API request failed for ${NODES_PATH} (${CODE})`);
  assert.equal(error.cause, undefined);
  assert.ok(!hasSecret(error.stack));
});

test('a failed fetch whose cause code is not code-shaped gives the fixed text with no parentheses', async () => {
  process.env.FIGMA_TOKEN = GOOD_TOKEN;
  const notCodeShaped = ['enotfound', 'EN OTFOUND', `bad ${SECRET} code`, `${CODE}\n${SECRET}`];
  for (const code of notCodeShaped) {
    stubFetch(rejectWith(leakyFetchError(code)));
    const error = await rejectionOf(fetchNode(FILE, NODE));
    assert.equal(error.message, `Figma API request failed for ${NODES_PATH}`, JSON.stringify(code));
    assert.equal(error.cause, undefined);
    assert.ok(!hasSecret(error.stack), JSON.stringify(code));
    mock.restoreAll();
  }
});

test('a failed fetch with no cause (a Headers TypeError) gives the fixed text only', async () => {
  process.env.FIGMA_TOKEN = GOOD_TOKEN;
  stubFetch(rejectWith(new TypeError(`Headers.append: "${HEAD}\n${SECRET}" is an invalid header value.`)));
  const error = await rejectionOf(fetchNode(FILE, NODE));
  assert.equal(error.message, `Figma API request failed for ${NODES_PATH}`);
  assert.equal(error.cause, undefined);
  assert.ok(!hasSecret(error.stack));
});

test('a fetch rejection that is not an Error (a string holding the token) gives the fixed text, not a TypeError from reading its cause', async () => {
  process.env.FIGMA_TOKEN = GOOD_TOKEN;
  stubFetch(rejectWith(`failed with ${SECRET}`));
  const error = await rejectionOf(fetchNode(FILE, NODE));
  assert.equal(error.message, `Figma API request failed for ${NODES_PATH}`);
  assert.equal(error.cause, undefined);
  assert.ok(!hasSecret(error.stack));
});

test('fetchFileVersion turns a failed fetch into `network error (CODE)` and keeps the token out of the result', async () => {
  process.env.FIGMA_TOKEN = GOOD_TOKEN;
  stubFetch(rejectWith(leakyFetchError()));
  const result = await fetchFileVersion(FILE);
  assert.deepEqual(result, { status: `network error (${CODE})` });
  assert.ok(!hasSecret(JSON.stringify(result)));
});

test('fetchFileVersion gives `network error` alone when the cause code is not code-shaped or there is no cause or no Error', async () => {
  process.env.FIGMA_TOKEN = GOOD_TOKEN;
  const failures = [
    ['a cause code holding the token', leakyFetchError(`bad ${SECRET} code`)],
    ['a lowercase cause code', leakyFetchError('enotfound')],
    ['no cause', new TypeError(`invalid header value ${SECRET}`)],
    ['a rejection that is a string', `failed with ${SECRET}`],
  ];
  for (const [name, failure] of failures) {
    stubFetch(rejectWith(failure));
    const result = await fetchFileVersion(FILE);
    assert.deepEqual(result, { status: 'network error' }, name);
    assert.ok(!hasSecret(JSON.stringify(result)), name);
    mock.restoreAll();
  }
});

test('fetchFileVersion gives `network error` when reading the answer body rejects with a message that holds the token', async () => {
  process.env.FIGMA_TOKEN = GOOD_TOKEN;
  stubFetch(() => ({ ok: true, status: 200, json: rejectWith(new Error(`body failed ${SECRET}`)) }));
  const result = await fetchFileVersion(FILE);
  assert.deepEqual(result, { status: 'network error' });
  assert.ok(!hasSecret(JSON.stringify(result)));
});

/** The replay results of one GET request, as a list of values (replay keys them by method, URL and headers). */
async function replayValues(request) {
  return [...(await replay([request])).values()];
}

const HEADER_NAME = 'x-recorded';
const REPLAY_URL = 'http://127.0.0.1:9/page.html';

test('replay: the real fetch refuses a recorded header value with a line break; the result is `request failed` and holds none of the value', async () => {
  const request = { method: 'GET', url: REPLAY_URL, headers: { [HEADER_NAME]: `a\n${SECRET}` } };
  // The precondition that makes this test mean something: undici's own error does repeat the value.
  const refusal = await rejectionOf(fetch(REPLAY_URL, { headers: request.headers }));
  assert.ok(refusal instanceof TypeError && hasSecret(refusal.message), String(refusal));
  const values = await replayValues(request);
  assert.deepEqual(values, [{ error: 'request failed' }]);
  assert.ok(!hasSecret(JSON.stringify(values)));
});

test('replay: a refused connection keeps only its system error code in the result', async () => {
  stubFetch(rejectWith(leakyFetchError(REFUSED)));
  const values = await replayValues({ method: 'GET', url: REPLAY_URL, headers: { [HEADER_NAME]: `a${SECRET}` } });
  assert.deepEqual(values, [{ error: `request failed (${REFUSED})` }]);
  assert.ok(!hasSecret(JSON.stringify(values)));
});

test('replay: a cause code that is not code-shaped gives `request failed` with no parentheses and none of the code', async () => {
  const notCodeShaped = [`bad ${SECRET}`, 'econnreset', 'ABC DEF', `${REFUSED}\n${SECRET}`];
  for (const code of notCodeShaped) {
    stubFetch(rejectWith(leakyFetchError(code)));
    const values = await replayValues({ method: 'GET', url: REPLAY_URL, headers: {} });
    assert.deepEqual(values, [{ error: 'request failed' }], JSON.stringify(code));
    assert.ok(!hasSecret(JSON.stringify(values)), JSON.stringify(code));
    mock.restoreAll();
  }
});

/** Run `cli.mjs figma-refresh` in a child process with a temp HOME and only the given extra env; stdout and stderr are returned. */
function runRefresh(extraEnv) {
  const home = path.join(getRoot(), 'home');
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: path.join(getRoot(), 'tmp'), ...extraEnv };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot; // Windows needs it to start node
  const child = spawnSync(process.execPath, [CLI, 'figma-refresh', '--file', 'K', '--node', '1-1'], { cwd: UI_CHECK_DIR, env, encoding: 'utf8', timeout: 60_000 });
  return { status: child.status, stdout: child.stdout, stderr: child.stderr, output: `${child.stdout}${child.stderr}` };
}

test('cli figma-refresh with a token that holds a line break exits 2 as a usage error and prints none of the token', () => {
  const child = runRefresh({ FIGMA_TOKEN: withBreak('\n') });
  assert.equal(child.status, CLI_USAGE_EXIT, child.output);
  assert.ok(child.stderr.includes(USAGE_PREFIX), child.stderr);
  assert.ok(child.stderr.includes(ENV_NAME), child.stderr);
  assert.ok(!hasSecret(child.output) && !child.output.includes(HEAD), child.output);
});

test('cli figma-refresh with a failing network prints `meta: network error (CODE)` and never the token, which the error message repeats', () => {
  const secretToken = `${SECRET}TOKEN`;
  const preload = path.join(getRoot(), 'tmp', 'failing-fetch.mjs');
  fs.writeFileSync(preload, `globalThis.fetch = async () => {
  throw new TypeError('fetch failed ${secretToken}', { cause: Object.assign(new Error('x ${secretToken}'), { code: '${CODE}' }) });
};
`);
  const child = runRefresh({ FIGMA_TOKEN: secretToken, NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` });
  assert.equal(child.status, CLI_USAGE_EXIT, child.output);
  assert.ok(child.stdout.includes(`meta: network error (${CODE}), full refresh`), child.stdout);
  assert.ok(child.stderr.includes(`Figma API request failed for ${NODES_PATH.replace(FILE, 'K')} (${CODE})`), child.stderr);
  assert.ok(!child.output.includes(secretToken) && !hasSecret(child.output), child.output);
});
