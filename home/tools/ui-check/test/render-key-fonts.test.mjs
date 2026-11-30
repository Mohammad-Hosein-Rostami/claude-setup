// Purpose: browser-free tests for the font and fontconfig part of the render key (lib/render-key.mjs renderHost, `fonts` and `fontconfig`,
// and figmaSha for "a folder where a file is expected"): a link in a font folder is keyed by its resolved target and a linked folder by its
// files; on Linux the content of FONTCONFIG_FILE, what it includes and the folders it names are keyed; an input that cannot be keyed exactly, or
// a FIFO, device, socket or folder where a file is expected, makes the state render (a fresh random value, so two calls differ) and is never
// opened. Everything lives in temp folders; process.platform is stubbed (win32 for fonts, linux for fontconfig) and restored. Cases that can hang
// or blow the stack on a wrong build run in a child process with a timeout. Exports: none.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, mock } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { figmaSha, renderHost } from '../lib/render-key.mjs';

// A short root: a unix socket path must stay under 100 characters and os.tmpdir() on macOS is a long /var/folders path.
const SHORT_ROOT = process.platform === 'win32' ? os.tmpdir() : '/tmp';
const NEEDS_POSIX = { skip: process.platform === 'win32' && 'needs a POSIX host (FIFO, unix socket, device)' };
const RENDER_KEY_URL = pathToFileURL(path.join(import.meta.dirname, '..', 'lib', 'render-key.mjs')).href;
const CHILD_TIMEOUT_MS = 20_000;
const MTIME_PAUSE_MS = 20; // an in-place rewrite needs a later mtime and ctime than the first write
const FIXED_TIME_S = 1_700_000_000; // a whole second: set twice it gives the same mtimeMs exactly
const HOME_KEYS = ['HOME', 'USERPROFILE'];
const FONT_BYTES = 'font-bytes-0001';
const FONT_BYTES_EDITED = 'font-bytes-0002'; // same size as FONT_BYTES: only the stat time can show the edit
const CONF_BYTES = '<fontconfig><!-- one --></fontconfig>';
const CONF_BYTES_EDITED = '<fontconfig><!-- two --></fontconfig>'; // same size too
const NO_SUCH_NAME = 'no-such-render-key-name';

const made = [];
/** A new short temp folder, removed when the file's tests end. */
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(SHORT_ROOT, 'cs-test-rkf-'));
  made.push(dir);
  return dir;
};
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/** Write a file (its folders are made). */
function put(file, text = FONT_BYTES) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

/** Replace `link` (a link, or nothing) by a link to `target`. */
function link(target, linkPath) {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.rmSync(linkPath, { force: true });
  fs.symlinkSync(target, linkPath, 'dir'); // the type is read on Windows only; a link to a file works as well there
  return linkPath;
}

/** A second path to the very same file (same size, mtime and ctime): only the path differs. */
function hardLink(file, copy) {
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.linkSync(file, copy);
  return copy;
}

function makeFifo(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const result = spawnSync('mkfifo', [file], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return file;
}

/** Listen on a unix socket file while `run()` works; the socket file is removed when the server closes. */
async function withSocket(file, run) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(file, resolve);
  });
  try {
    await run();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

/** One test's folders: the font folder the win32 stub reads, a store outside it for link targets, a HOME, and the env that names them. */
function layout() {
  const root = tempDir();
  const windows = path.join(root, 'win');
  return {
    root,
    home: path.join(root, 'home'),
    fontDir: path.join(windows, 'Fonts'),
    store: path.join(root, 'store'),
    confDir: path.join(root, 'conf'),
    fontsEnv: { SystemRoot: windows, LOCALAPPDATA: path.join(root, 'lad') },
    xdg: path.join(root, 'xdg'),
  };
}

/** `read()` with process.platform stubbed and HOME pointing at `home`; both restored afterwards. */
function withHost(platform, home, read) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  const saved = Object.fromEntries(HOME_KEYS.map((key) => [key, process.env[key]]));
  Object.defineProperty(process, 'platform', { value: platform });
  for (const key of HOME_KEYS) process.env[key] = home;
  try {
    return read();
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** The `fonts` hash of the layout's font folder, read as Windows. */
const fontsOf = (lay) => withHost('win32', lay.home, () => renderHost(lay.fontsEnv).fonts);

/** The env of a Linux fontconfig case: the layout's XDG folder, plus `extra`. */
const confEnv = (lay, extra) => ({ XDG_DATA_HOME: lay.xdg, ...extra });

/** The `fontconfig` hash of `env`, read as `platform` (Linux by default). */
const fontconfigOf = (lay, env, platform = 'linux') => withHost(platform, lay.home, () => renderHost(env).fontconfig);

const confText = (body) => `<?xml version="1.0"?>\n<fontconfig>\n${body}\n</fontconfig>\n`;
const includeOf = (file, attributes = '') => `<include${attributes}>${file}</include>`;

/** Same input twice gives the same key; after `change()` it gives another. */
async function assertKeyedAndChanges(read, change) {
  const before = read();
  assert.equal(read(), before, 'an unchanged input must key the same twice');
  await sleep(MTIME_PAUSE_MS);
  change();
  assert.notEqual(read(), before, 'the change must change the key');
}

/** Two calls on one input give two keys: the state renders. */
function assertRenders(read) {
  assert.notEqual(read(), read(), 'an input that cannot be keyed exactly must add a fresh random value');
}

/** Source of the child process: renderHost under a stubbed platform, `fs.openSync` recorded; argv: module url, platform, env JSON, calls, and optionally a path whose
 *  stat is answered with the stat of a regular file (a file that is a FIFO once opened: swapped after the stat) plus that regular file. */
const CHILD_SOURCE = `
import fs from 'node:fs';
const [moduleUrl, platform, envJson, calls, swapped, regular] = process.argv.slice(1);
Object.defineProperty(process, 'platform', { value: platform });
if (swapped) {
  const statSync = fs.statSync;
  fs.statSync = (...args) => statSync(args[0] === swapped ? regular : args[0], ...args.slice(1));
}
const opened = [];
const openSync = fs.openSync;
fs.openSync = (...args) => {
  opened.push(String(args[0]));
  return openSync(...args);
};
const { renderHost } = await import(moduleUrl);
const env = JSON.parse(envJson);
const results = Array.from({ length: Number(calls) }, () => renderHost(env));
console.log(JSON.stringify({ fonts: results.map((result) => result.fonts), fontconfig: results.map((result) => result.fontconfig), opened }));
`;

/** renderHost twice in a child with a timeout (a hang or a stack overflow is a failure, not a stuck runner); its keys and every path it opened. */
function inChild(lay, platform, env, { calls = 2, swapped = '', regular = '' } = {}) {
  const args = [RENDER_KEY_URL, platform, JSON.stringify(env), String(calls), swapped, regular];
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD_SOURCE, ...args], {
    env: { HOME: lay.home, USERPROFILE: lay.home, TMPDIR: lay.root, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
    encoding: 'utf8',
    timeout: CHILD_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  assert.equal(child.error, undefined, `the child did not end within ${CHILD_TIMEOUT_MS} ms: ${child.error}`);
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

const fontsInChild = (lay) => inChild(lay, 'win32', lay.fontsEnv);
const fontconfigInChild = (lay, env, options) => inChild(lay, 'linux', env, options);

const assertNeverOpened = (opened, file) => assert.deepEqual(opened.filter((name) => name.endsWith(path.basename(file))), [], `${file} must never be opened`);
const assertTwoDifferent = (keys) => assert.notEqual(keys[0], keys[1], 'two calls must give two keys (the state renders)');

// ---- fonts: links in a font folder (X1) ----

test('a link to a font file: an in-place edit of the target changes the fonts key', async () => {
  const lay = layout();
  const target = put(path.join(lay.store, 'real.ttf'));
  link(target, path.join(lay.fontDir, 'linked.ttf'));
  await assertKeyedAndChanges(() => fontsOf(lay), () => put(target, FONT_BYTES_EDITED));
});

test('a font file rewritten in place with the same size and the old mtime restored still changes the fonts key (ctime)', async () => {
  const lay = layout();
  const file = put(path.join(lay.fontDir, 'regular.ttf'));
  fs.utimesSync(file, FIXED_TIME_S, FIXED_TIME_S);
  await assertKeyedAndChanges(() => fontsOf(lay), () => {
    put(file, FONT_BYTES_EDITED);
    fs.utimesSync(file, FIXED_TIME_S, FIXED_TIME_S);
  });
});

test('a link to a font file: retargeting it to another file of the same size, time and content changes the fonts key (the resolved path is keyed)', async () => {
  const lay = layout();
  const first = put(path.join(lay.store, 'first.ttf'));
  const second = hardLink(first, path.join(lay.store, 'second.ttf'));
  const linkPath = link(first, path.join(lay.fontDir, 'linked.ttf'));
  await assertKeyedAndChanges(() => fontsOf(lay), () => link(second, linkPath));
});

test('a dangling link in a font folder keys the same twice, and creating its target changes the fonts key', async () => {
  const lay = layout();
  const target = path.join(lay.store, 'later.ttf');
  fs.mkdirSync(lay.store, { recursive: true });
  link(target, path.join(lay.fontDir, 'dangling.ttf'));
  await assertKeyedAndChanges(() => fontsOf(lay), () => put(target));
});

test('a link to a folder: an in-place edit of a file inside the target changes the fonts key (X1)', async () => {
  const lay = layout();
  const file = put(path.join(lay.store, 'family', 'regular.ttf'));
  put(path.join(lay.store, 'family', 'bold.ttf'));
  link(path.dirname(file), path.join(lay.fontDir, 'family'));
  await assertKeyedAndChanges(() => fontsOf(lay), () => put(file, FONT_BYTES_EDITED));
});

test('a link to a folder: a file added to the target changes the fonts key', async () => {
  const lay = layout();
  put(path.join(lay.store, 'family', 'regular.ttf'));
  link(path.join(lay.store, 'family'), path.join(lay.fontDir, 'family'));
  await assertKeyedAndChanges(() => fontsOf(lay), () => put(path.join(lay.store, 'family', 'added.ttf')));
});

test('a link to a folder: a file removed from the target changes the fonts key', async () => {
  const lay = layout();
  put(path.join(lay.store, 'family', 'regular.ttf'));
  const removed = put(path.join(lay.store, 'family', 'bold.ttf'));
  link(path.join(lay.store, 'family'), path.join(lay.fontDir, 'family'));
  await assertKeyedAndChanges(() => fontsOf(lay), () => fs.rmSync(removed));
});

test('a link to a folder: retargeting it to another folder with the same file names changes the fonts key (the resolved path is keyed)', async () => {
  const lay = layout();
  const first = put(path.join(lay.store, 'first', 'regular.ttf'));
  hardLink(first, path.join(lay.store, 'second', 'regular.ttf'));
  const linkPath = link(path.join(lay.store, 'first'), path.join(lay.fontDir, 'family'));
  await assertKeyedAndChanges(() => fontsOf(lay), () => link(path.join(lay.store, 'second'), linkPath));
});

test('a link to a folder: a link inside the target to a second folder is keyed by its files too', async () => {
  const lay = layout();
  const deep = put(path.join(lay.store, 'deep', 'regular.ttf'));
  put(path.join(lay.store, 'outer', 'other.ttf'));
  link(path.dirname(deep), path.join(lay.store, 'outer', 'inner'));
  link(path.join(lay.store, 'outer'), path.join(lay.fontDir, 'family'));
  await assertKeyedAndChanges(() => fontsOf(lay), () => put(deep, FONT_BYTES_EDITED));
});

test('the font folder itself being a link: an in-place edit of a file in the target changes the fonts key', async () => {
  const lay = layout();
  const file = put(path.join(lay.store, 'fonts', 'regular.ttf'));
  link(path.dirname(file), lay.fontDir);
  await assertKeyedAndChanges(() => fontsOf(lay), () => put(file, FONT_BYTES_EDITED));
});

test('the font folder itself being a link: retargeting it to another folder with the same files changes the fonts key', async () => {
  const lay = layout();
  const first = put(path.join(lay.store, 'first', 'regular.ttf'));
  hardLink(first, path.join(lay.store, 'second', 'regular.ttf'));
  link(path.join(lay.store, 'first'), lay.fontDir);
  await assertKeyedAndChanges(() => fontsOf(lay), () => link(path.join(lay.store, 'second'), lay.fontDir));
});

test('a link back to the parent folder ends, keys the same twice, and still keys the files', async () => {
  const lay = layout();
  const file = put(path.join(lay.fontDir, 'regular.ttf'));
  // Two links per level: without the walked-folder guard the walk branches twice per level and never ends.
  link(lay.fontDir, path.join(lay.fontDir, 'up-one'));
  link(lay.fontDir, path.join(lay.fontDir, 'up-two'));
  const before = fontsInChild(lay).fonts;
  assert.equal(before[0], before[1]);
  await sleep(MTIME_PAUSE_MS);
  put(file, FONT_BYTES_EDITED);
  assert.notEqual(fontsInChild(lay).fonts[0], before[0]);
});

test('two links to one folder end, key the same twice, and key the shared files', async () => {
  const lay = layout();
  const file = put(path.join(lay.store, 'shared', 'regular.ttf'));
  link(path.dirname(file), path.join(lay.fontDir, 'one'));
  link(path.dirname(file), path.join(lay.fontDir, 'two'));
  const before = fontsInChild(lay).fonts;
  assert.equal(before[0], before[1]);
  await sleep(MTIME_PAUSE_MS);
  put(file, FONT_BYTES_EDITED);
  assert.notEqual(fontsInChild(lay).fonts[0], before[0]);
});

test('a link cycle a -> b -> a ends and keys the same twice', () => {
  const lay = layout();
  put(path.join(lay.fontDir, 'a', 'regular.ttf'));
  fs.mkdirSync(path.join(lay.fontDir, 'b'), { recursive: true });
  for (const name of ['one', 'two']) {
    link(path.join(lay.fontDir, 'b'), path.join(lay.fontDir, 'a', `to-b-${name}`));
    link(path.join(lay.fontDir, 'a'), path.join(lay.fontDir, 'b', `to-a-${name}`));
  }
  const keys = fontsInChild(lay).fonts;
  assert.equal(keys[0], keys[1]);
});

test('a FIFO in a font folder is never opened and makes the fonts key differ between two calls', NEEDS_POSIX, () => {
  const lay = layout();
  put(path.join(lay.fontDir, 'regular.ttf'));
  const fifo = makeFifo(path.join(lay.fontDir, 'pipe.ttf'));
  const result = fontsInChild(lay);
  assertNeverOpened(result.opened, fifo);
  assertTwoDifferent(result.fonts);
});

test('a unix socket in a font folder is never opened and makes the fonts key differ between two calls', NEEDS_POSIX, async () => {
  const lay = layout();
  put(path.join(lay.fontDir, 'regular.ttf'));
  const socket = path.join(lay.fontDir, 'sock.ttf');
  await withSocket(socket, () => {
    const result = fontsInChild(lay);
    assertNeverOpened(result.opened, socket);
    assertTwoDifferent(result.fonts);
  });
});

test('a link to a character device in a font folder is never opened and makes the fonts key differ between two calls', NEEDS_POSIX, () => {
  const lay = layout();
  put(path.join(lay.fontDir, 'regular.ttf'));
  const device = link('/dev/null', path.join(lay.fontDir, 'null.ttf'));
  const result = fontsInChild(lay);
  assertNeverOpened(result.opened, device);
  assertTwoDifferent(result.fonts);
});

test('the fonts key does not depend on the order the file system lists a folder', () => {
  const lay = layout();
  for (const name of ['b.ttf', 'a.ttf', 'c.ttf']) put(path.join(lay.fontDir, name));
  link(path.join(lay.store), path.join(lay.fontDir, 'd-link'));
  const listed = fs.readdirSync;
  const before = fontsOf(lay);
  const reversed = mock.method(fs, 'readdirSync', (...args) => listed(...args).reverse());
  try {
    assert.equal(fontsOf(lay), before);
    assert.ok(reversed.mock.callCount() > 0, 'the folder must have been listed through the stub');
  } finally {
    reversed.mock.restore();
  }
});

// ---- fontconfig (X2), read as Linux ----

test('no FONTCONFIG_FILE, FONTCONFIG_PATH or FONTCONFIG_SYSROOT gives an empty fontconfig key', () => {
  const lay = layout();
  assert.equal(fontconfigOf(lay, confEnv(lay, {})), '');
});

test('off Linux a FONTCONFIG_FILE is not keyed: the fontconfig key is empty (macOS and Windows)', () => {
  const lay = layout();
  const file = put(path.join(lay.confDir, 'fonts.conf'), confText(''));
  const env = confEnv(lay, { FONTCONFIG_FILE: file, FONTCONFIG_SYSROOT: lay.root });
  for (const platform of ['darwin', 'win32']) assert.equal(fontconfigOf(lay, env, platform), '', platform);
});

test('an absolute FONTCONFIG_FILE: a change of its bytes changes the fontconfig key', async () => {
  const lay = layout();
  const file = put(path.join(lay.confDir, 'fonts.conf'), CONF_BYTES);
  const env = confEnv(lay, { FONTCONFIG_FILE: file });
  await assertKeyedAndChanges(() => fontconfigOf(lay, env), () => put(file, CONF_BYTES_EDITED));
});

test('an absolute FONTCONFIG_FILE that is missing keys the same twice, and creating it changes the key', async () => {
  const lay = layout();
  const file = path.join(lay.confDir, 'fonts.conf');
  const env = confEnv(lay, { FONTCONFIG_FILE: file });
  await assertKeyedAndChanges(() => fontconfigOf(lay, env), () => put(file, CONF_BYTES));
});

test('an included file: a change of its bytes changes the fontconfig key', async () => {
  const lay = layout();
  const other = put(path.join(lay.confDir, 'other.conf'), CONF_BYTES);
  const root = put(path.join(lay.confDir, 'fonts.conf'), confText(includeOf(other)));
  const env = confEnv(lay, { FONTCONFIG_FILE: root });
  await assertKeyedAndChanges(() => fontconfigOf(lay, env), () => put(other, CONF_BYTES_EDITED));
});

test('an included file with an attribute (ignore_missing): a change of its bytes changes the fontconfig key', async () => {
  const lay = layout();
  const other = put(path.join(lay.confDir, 'other.conf'), CONF_BYTES);
  const root = put(path.join(lay.confDir, 'fonts.conf'), confText(includeOf(other, ' ignore_missing="yes"')));
  const env = confEnv(lay, { FONTCONFIG_FILE: root });
  await assertKeyedAndChanges(() => fontconfigOf(lay, env), () => put(other, CONF_BYTES_EDITED));
});

test('an included file that is missing keys the same twice, and creating it changes the fontconfig key', async () => {
  const lay = layout();
  const other = path.join(lay.confDir, 'other.conf');
  const root = put(path.join(lay.confDir, 'fonts.conf'), confText(includeOf(other, ' ignore_missing="yes"')));
  const env = confEnv(lay, { FONTCONFIG_FILE: root });
  await assertKeyedAndChanges(() => fontconfigOf(lay, env), () => put(other, CONF_BYTES));
});

test('an included folder: a changed file in it changes the fontconfig key', async () => {
  const lay = layout();
  const file = put(path.join(lay.confDir, 'conf.d', '10-a.conf'), CONF_BYTES);
  put(path.join(lay.confDir, 'conf.d', '20-b.conf'), CONF_BYTES);
  const root = put(path.join(lay.confDir, 'fonts.conf'), confText(includeOf(path.join(lay.confDir, 'conf.d'))));
  const env = confEnv(lay, { FONTCONFIG_FILE: root });
  await assertKeyedAndChanges(() => fontconfigOf(lay, env), () => put(file, CONF_BYTES_EDITED));
});

test('an included folder: a file added to it changes the fontconfig key', async () => {
  const lay = layout();
  put(path.join(lay.confDir, 'conf.d', '10-a.conf'), CONF_BYTES);
  const root = put(path.join(lay.confDir, 'fonts.conf'), confText(includeOf(path.join(lay.confDir, 'conf.d'))));
  const env = confEnv(lay, { FONTCONFIG_FILE: root });
  await assertKeyedAndChanges(() => fontconfigOf(lay, env), () => put(path.join(lay.confDir, 'conf.d', '20-added.conf'), CONF_BYTES));
});

test('a file included by a file in an included folder is keyed too', async () => {
  const lay = layout();
  const deep = put(path.join(lay.confDir, 'deep.conf'), CONF_BYTES);
  put(path.join(lay.confDir, 'conf.d', '10-a.conf'), confText(includeOf(deep)));
  const root = put(path.join(lay.confDir, 'fonts.conf'), confText(includeOf(path.join(lay.confDir, 'conf.d'))));
  const env = confEnv(lay, { FONTCONFIG_FILE: root });
  await assertKeyedAndChanges(() => fontconfigOf(lay, env), () => put(deep, CONF_BYTES_EDITED));
});

test('an include loop (a includes b includes a) ends and keys the same twice', () => {
  const lay = layout();
  const first = path.join(lay.confDir, 'a.conf');
  const second = path.join(lay.confDir, 'b.conf');
  put(first, confText(includeOf(second)));
  put(second, confText(includeOf(first)));
  const keys = fontconfigInChild(lay, confEnv(lay, { FONTCONFIG_FILE: first })).fontconfig;
  assert.equal(keys[0], keys[1]);
});

test('a commented-out include is not followed: its target changing changes nothing and it adds no unkeyable line', async () => {
  const lay = layout();
  const other = put(path.join(lay.confDir, 'other.conf'), CONF_BYTES);
  const root = put(path.join(lay.confDir, 'fonts.conf'), confText(`<!-- ${includeOf(other)} -->\n<!-- <dir>${NO_SUCH_NAME}</dir> -->`));
  const env = confEnv(lay, { FONTCONFIG_FILE: root });
  const before = fontconfigOf(lay, env);
  assert.equal(fontconfigOf(lay, env), before);
  await sleep(MTIME_PAUSE_MS);
  put(other, CONF_BYTES_EDITED);
  assert.equal(fontconfigOf(lay, env), before);
});

for (const tag of ['dir', 'remap-dir']) {
  test(`a <${tag}> folder: a font file edited in place inside it changes the fontconfig key`, async () => {
    const lay = layout();
    const font = put(path.join(lay.store, 'fonts', 'regular.ttf'));
    const root = put(path.join(lay.confDir, 'fonts.conf'), confText(`<${tag}>${path.dirname(font)}</${tag}>`));
    const env = confEnv(lay, { FONTCONFIG_FILE: root });
    await assertKeyedAndChanges(() => fontconfigOf(lay, env), () => put(font, FONT_BYTES_EDITED));
  });

  test(`a <${tag}> folder: a link in it to a folder is keyed by that folder's files too`, async () => {
    const lay = layout();
    const font = put(path.join(lay.store, 'linked', 'regular.ttf'));
    put(path.join(lay.store, 'fonts', 'other.ttf'));
    link(path.dirname(font), path.join(lay.store, 'fonts', 'family'));
    const root = put(path.join(lay.confDir, 'fonts.conf'), confText(`<${tag}>${path.join(lay.store, 'fonts')}</${tag}>`));
    const env = confEnv(lay, { FONTCONFIG_FILE: root });
    await assertKeyedAndChanges(() => fontconfigOf(lay, env), () => put(font, FONT_BYTES_EDITED));
  });
}

test('a FONTCONFIG_FILE that names a folder keys every file in it: a changed file changes the fontconfig key', async () => {
  const lay = layout();
  const file = put(path.join(lay.confDir, 'conf.d', '10-a.conf'), CONF_BYTES);
  put(path.join(lay.confDir, 'conf.d', '20-b.conf'), CONF_BYTES);
  const env = confEnv(lay, { FONTCONFIG_FILE: path.join(lay.confDir, 'conf.d') });
  await assertKeyedAndChanges(() => fontconfigOf(lay, env), () => put(file, CONF_BYTES_EDITED));
});

test('a FONTCONFIG_FILE that names a folder keys every file in it: an added file changes the fontconfig key', async () => {
  const lay = layout();
  put(path.join(lay.confDir, 'conf.d', '10-a.conf'), CONF_BYTES);
  const env = confEnv(lay, { FONTCONFIG_FILE: path.join(lay.confDir, 'conf.d') });
  await assertKeyedAndChanges(() => fontconfigOf(lay, env), () => put(path.join(lay.confDir, 'conf.d', '20-added.conf'), CONF_BYTES));
});

test('the fontconfig key does not depend on the order the file system lists an included folder', () => {
  const lay = layout();
  for (const name of ['20-b.conf', '10-a.conf', '30-c.conf']) put(path.join(lay.confDir, 'conf.d', name), `${CONF_BYTES}<!-- ${name} -->`);
  const env = confEnv(lay, { FONTCONFIG_FILE: path.join(lay.confDir, 'conf.d') });
  const listed = fs.readdirSync;
  const before = fontconfigOf(lay, env);
  const reversed = mock.method(fs, 'readdirSync', (...args) => listed(...args).reverse());
  try {
    assert.equal(fontconfigOf(lay, env), before);
    assert.ok(reversed.mock.callCount() > 0, 'the folder must have been listed through the stub');
  } finally {
    reversed.mock.restore();
  }
});

// ---- fontconfig that cannot be keyed exactly: the state renders ----

/** A config file with absolute, exact names (an include of an existing file, a font folder) plus `extra` lines; its FONTCONFIG_FILE env. */
function configWith(lay, extra) {
  const other = put(path.join(lay.confDir, 'other.conf'), CONF_BYTES);
  const fonts = path.dirname(put(path.join(lay.store, 'fonts', 'regular.ttf')));
  const root = put(path.join(lay.confDir, 'fonts.conf'), confText([includeOf(other), `<dir>${fonts}</dir>`, ...extra(lay, other, fonts)].join('\n')));
  return confEnv(lay, { FONTCONFIG_FILE: root });
}

test('a config with only absolute, exact names is keyed: the same twice (the control of the unkeyable cases)', () => {
  const lay = layout();
  const env = configWith(lay, () => []);
  const first = fontconfigOf(lay, env);
  assert.notEqual(first, '');
  assert.equal(fontconfigOf(lay, env), first);
});

test('FONTCONFIG_SYSROOT set renders, even with an absolute FONTCONFIG_FILE', () => {
  const lay = layout();
  const env = { ...configWith(lay, () => []), FONTCONFIG_SYSROOT: lay.root };
  assertRenders(() => fontconfigOf(lay, env));
});

test('a relative FONTCONFIG_FILE renders', () => {
  const lay = layout();
  assertRenders(() => fontconfigOf(lay, confEnv(lay, { FONTCONFIG_FILE: `${NO_SUCH_NAME}.conf` })));
});

test('FONTCONFIG_PATH alone (no FONTCONFIG_FILE) renders', () => {
  const lay = layout();
  assertRenders(() => fontconfigOf(lay, confEnv(lay, { FONTCONFIG_PATH: lay.confDir })));
});

// One variable alone must open the gate of fontconfigSha: each of the three names has its own test (an empty key means the state is reused).
test('FONTCONFIG_SYSROOT alone is not an empty fontconfig key and renders', () => {
  const lay = layout();
  const env = confEnv(lay, { FONTCONFIG_SYSROOT: lay.root });
  assert.notEqual(fontconfigOf(lay, env), '');
  assertRenders(() => fontconfigOf(lay, env));
});

test('FONTCONFIG_PATH alone is not an empty fontconfig key and renders', () => {
  const lay = layout();
  const env = confEnv(lay, { FONTCONFIG_PATH: lay.confDir });
  assert.notEqual(fontconfigOf(lay, env), '');
  assertRenders(() => fontconfigOf(lay, env));
});

test('an absolute FONTCONFIG_FILE alone is not an empty fontconfig key and keys the same twice', () => {
  const lay = layout();
  const env = confEnv(lay, { FONTCONFIG_FILE: put(path.join(lay.confDir, 'fonts.conf'), CONF_BYTES) });
  const first = fontconfigOf(lay, env);
  assert.notEqual(first, '');
  assert.equal(fontconfigOf(lay, env), first);
});

const UNKEYABLE_ELEMENTS = [
  ['a relative include name', () => [includeOf('conf.d')]],
  ['a relative dir name', () => [`<dir>${NO_SUCH_NAME}</dir>`]],
  ['a relative remap-dir name', () => [`<remap-dir>${NO_SUCH_NAME}</remap-dir>`]],
  ['a dir with a prefix attribute and a relative name', () => ['<dir prefix="xdg">fonts</dir>']],
  ['a dir with a prefix attribute and an absolute name', (lay, other, fonts) => [`<dir prefix="xdg">${fonts}</dir>`]],
  ['an include with a prefix attribute and an absolute name', (lay, other) => [includeOf(other, ' prefix="xdg"')]],
  ['an include name with surrounding spaces', (lay, other) => [`<include> ${other} </include>`]],
  ['a dir name with surrounding spaces', (lay, other, fonts) => [`<dir> ${fonts} </dir>`]],
  ['an include name with a trailing space only', (lay, other) => [`<include>${other} </include>`]],
  ['a dir name with a trailing newline only', (lay, other, fonts) => [`<dir>${fonts}\n</dir>`]],
  ['a dir name with an XML entity', (lay, other, fonts) => [`<dir>${fonts}&amp;x</dir>`]],
  ['a self-closing include', () => ['<include/>']],
  ['a dir whose text is CDATA', (lay, other, fonts) => [`<dir><![CDATA[${fonts}]]></dir>`]],
];
for (const [name, extra] of UNKEYABLE_ELEMENTS) {
  test(`${name} renders`, () => {
    const lay = layout();
    const env = configWith(lay, extra);
    assertRenders(() => fontconfigOf(lay, env));
  });
}

// ---- a FIFO, device, socket or folder where a file is expected: never opened, the state renders ----

test('a FONTCONFIG_FILE that is a FIFO is never opened and renders', NEEDS_POSIX, () => {
  const lay = layout();
  const fifo = makeFifo(path.join(lay.confDir, 'pipe.conf'));
  const result = fontconfigInChild(lay, confEnv(lay, { FONTCONFIG_FILE: fifo }));
  assertNeverOpened(result.opened, fifo);
  assertTwoDifferent(result.fontconfig);
});

test('a FONTCONFIG_FILE that is /dev/zero is never opened and renders', NEEDS_POSIX, () => {
  const lay = layout();
  const result = fontconfigInChild(lay, confEnv(lay, { FONTCONFIG_FILE: '/dev/zero' }));
  assertNeverOpened(result.opened, '/dev/zero');
  assertTwoDifferent(result.fontconfig);
});

test('a FONTCONFIG_FILE that is a unix socket is never opened and renders', NEEDS_POSIX, async () => {
  const lay = layout();
  const socket = path.join(lay.confDir, 'sock.conf');
  await withSocket(socket, () => {
    const result = fontconfigInChild(lay, confEnv(lay, { FONTCONFIG_FILE: socket }));
    assertNeverOpened(result.opened, socket);
    assertTwoDifferent(result.fontconfig);
  });
});

test('an include that names a FIFO is never opened and renders', NEEDS_POSIX, () => {
  const lay = layout();
  const fifo = makeFifo(path.join(lay.confDir, 'pipe.conf'));
  const root = put(path.join(lay.confDir, 'fonts.conf'), confText(includeOf(fifo)));
  const result = fontconfigInChild(lay, confEnv(lay, { FONTCONFIG_FILE: root }));
  assertNeverOpened(result.opened, fifo);
  assertTwoDifferent(result.fontconfig);
});

test('a FONTCONFIG_FILE that is swapped for a FIFO after its stat is opened without blocking, read as no regular file and renders', NEEDS_POSIX, () => {
  const lay = layout();
  const fifo = makeFifo(path.join(lay.confDir, 'swapped.conf'));
  const regular = put(path.join(lay.confDir, 'regular.conf'), CONF_BYTES);
  const result = fontconfigInChild(lay, confEnv(lay, { FONTCONFIG_FILE: fifo }), { swapped: fifo, regular });
  assertTwoDifferent(result.fontconfig);
});

test('a config folder holding a subfolder where a file is expected never opens it and renders', () => {
  const lay = layout();
  put(path.join(lay.confDir, 'conf.d', '10-a.conf'), CONF_BYTES);
  const subfolder = path.join(lay.confDir, 'conf.d', 'sub-folder-not-a-file');
  fs.mkdirSync(subfolder);
  const result = fontconfigInChild(lay, confEnv(lay, { FONTCONFIG_FILE: path.join(lay.confDir, 'conf.d') }));
  assertNeverOpened(result.opened, subfolder);
  assertTwoDifferent(result.fontconfig);
});

test('a Figma baseline.png that is a folder is never opened as a file and renders', () => {
  const lay = layout();
  const cache = path.join(lay.root, 'cache');
  const state = { figma: { cache } };
  const baseline = path.join(cache, 'baseline.png');
  fs.mkdirSync(baseline, { recursive: true });
  put(path.join(cache, 'spec.json'), '{}');
  put(path.join(cache, 'meta.json'), '{}');
  const openSync = mock.method(fs, 'openSync');
  try {
    const keys = [figmaSha(state), figmaSha(state)];
    assertTwoDifferent(keys);
    assert.deepEqual(openSync.mock.calls.map((call) => String(call.arguments[0])).filter((name) => name === baseline), [], 'the folder must never be opened');
  } finally {
    openSync.mock.restore();
  }
});

test('a Figma cache of regular files keys the same twice and a changed baseline changes it (the control of the folder case)', () => {
  const lay = layout();
  const cache = path.join(lay.root, 'cache');
  const baseline = put(path.join(cache, 'baseline.png'), 'png-one');
  put(path.join(cache, 'spec.json'), '{}');
  put(path.join(cache, 'meta.json'), '{}');
  const state = { figma: { cache } };
  const before = figmaSha(state);
  assert.equal(figmaSha(state), before);
  put(baseline, 'png-two');
  assert.notEqual(figmaSha(state), before);
});

// ---- same row: nothing random without an unkeyable input ----

test('a fixed hermetic font folder (a file, a link to a file, a link to a folder) gives the same renderHost JSON twice', () => {
  const lay = layout();
  put(path.join(lay.fontDir, 'regular.ttf'));
  link(put(path.join(lay.store, 'real.ttf')), path.join(lay.fontDir, 'linked.ttf'));
  link(path.dirname(put(path.join(lay.store, 'family', 'bold.ttf'))), path.join(lay.fontDir, 'family'));
  const read = () => JSON.stringify(withHost('win32', lay.home, () => renderHost(lay.fontsEnv)));
  assert.equal(read(), read());
});

test('a fixed hermetic fontconfig (a file, an include, a folder of configs, a font folder) gives the same renderHost JSON twice', () => {
  const lay = layout();
  put(path.join(lay.confDir, 'conf.d', '10-a.conf'), CONF_BYTES);
  const env = configWith(lay, () => [includeOf(path.join(lay.confDir, 'conf.d'))]);
  const read = () => JSON.stringify(withHost('linux', lay.home, () => renderHost(env)));
  const first = read();
  assert.notEqual(JSON.parse(first).fontconfig, '');
  assert.equal(read(), first);
});
