// Purpose: tests for the render key's host and tool parts (lib/render-key.mjs: renderHost, toolSha, figmaSha), so a dropped input (a font folder,
// an OS file, a keyed env name, the Intl time zone, a code folder, a Figma file) cannot stay green. Browser-free. Hermetic: every file lives in a
// temp folder, process.platform and process.arch are stubbed only around one call, os.release and os.version through the test's own mock, and
// toolSha runs on a copy of ui-check's code in a temp folder, never on the live tree. Exports: none.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CACHE_FILES } from '../lib/cache.mjs';
import { figmaSha, renderHost } from '../lib/render-key.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TOOL_ROOT = path.join(here, '..');
const COVERAGE_LIB = path.join(TOOL_ROOT, '..', 'ui-coverage', 'lib');
const HOSTLESS_PLATFORM = 'freebsd'; // no OS files, no font folders: renderHost reads nothing of the real machine
const SHA256_HEX = /^[0-9a-f]{64}$/;
const CTIME_WAIT_MS = 20;
const FIXED_TIME_S = 1_700_000_000; // a mtime we can set again after a rewrite, so only ctime tells the rewrite
const KEYED_ENV_NAMES = ['TZ', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'PLAYWRIGHT_BROWSERS_PATH', 'PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS', 'FONTCONFIG_FILE', 'FONTCONFIG_PATH'];
const UNKEYED_ENV = { FOO: 'x', HOME: '/home/someone', PATH: '/usr/bin', XDG_DATA_HOME: '/data', SystemRoot: '/win', LOCALAPPDATA: '/lad' };

const made = [];
/** A new cs-test temp folder, removed when the file's tests end. */
const tempDir = (label) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cs-test-rk-${label}-`));
  made.push(dir);
  return dir;
};
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/** The run of `read` with process.platform and process.arch set to the given values (kept as they are when omitted), restored after it. */
function withProcess({ platform, arch }, read) {
  const saved = { platform: Object.getOwnPropertyDescriptor(process, 'platform'), arch: Object.getOwnPropertyDescriptor(process, 'arch') };
  try {
    if (platform) Object.defineProperty(process, 'platform', { ...saved.platform, value: platform });
    if (arch) Object.defineProperty(process, 'arch', { ...saved.arch, value: arch });
    return read();
  } finally {
    Object.defineProperty(process, 'platform', saved.platform);
    Object.defineProperty(process, 'arch', saved.arch);
  }
}

/** renderHost(env) as another platform (default one that reads nothing of the real machine). */
const hostOf = (env, process_ = { platform: HOSTLESS_PLATFORM }) => withProcess(process_, () => renderHost(env));

/** A fake Windows machine in a temp folder: its env (SystemRoot, LOCALAPPDATA), its two font folders and its OS file folder. */
function windowsMachine() {
  const root = tempDir('win');
  const dirs = { systemFonts: path.join(root, 'win', 'Fonts'), userFonts: path.join(root, 'lad', 'Microsoft', 'Windows', 'Fonts'), system32: path.join(root, 'win', 'System32') };
  Object.values(dirs).forEach((dir) => fs.mkdirSync(dir, { recursive: true }));
  const env = { SystemRoot: path.join(root, 'win'), LOCALAPPDATA: path.join(root, 'lad') };
  return { env, dwrite: path.join(dirs.system32, 'DWrite.dll'), ...dirs, host: () => hostOf(env, { platform: 'win32' }) };
}

test('fonts: the same font folders give the same fonts value, and it is a sha256', () => {
  const machine = windowsMachine();
  fs.writeFileSync(path.join(machine.systemFonts, 'a.ttf'), 'AAAA');
  const first = machine.host().fonts;
  assert.match(first, SHA256_HEX);
  assert.equal(machine.host().fonts, first);
});

for (const folder of ['systemFonts', 'userFonts']) {
  test(`fonts: a font file added to the ${folder} folder (SystemRoot/Fonts, LOCALAPPDATA/Microsoft/Windows/Fonts) changes the key`, () => {
    const machine = windowsMachine();
    const before = machine.host().fonts;
    fs.writeFileSync(path.join(machine[folder], 'new.ttf'), 'AAAA');
    assert.notEqual(machine.host().fonts, before);
  });
}

test('fonts: a font file changed to other bytes of another size changes the key', () => {
  const machine = windowsMachine();
  const font = path.join(machine.systemFonts, 'a.ttf');
  fs.writeFileSync(font, 'AAAA');
  const before = machine.host().fonts;
  fs.writeFileSync(font, 'AAAAAAAA');
  assert.notEqual(machine.host().fonts, before);
});

test('fonts: a font file rewritten in place with other bytes of the same size and the same mtime changes the key (ctime)', async () => {
  const machine = windowsMachine();
  const font = path.join(machine.systemFonts, 'a.ttf');
  fs.writeFileSync(font, 'AAAA');
  fs.utimesSync(font, FIXED_TIME_S, FIXED_TIME_S);
  const before = machine.host().fonts;
  await new Promise((resolve) => setTimeout(resolve, CTIME_WAIT_MS)); // the ctime must differ from the one of the first write
  fs.writeFileSync(font, 'AAAB');
  fs.utimesSync(font, FIXED_TIME_S, FIXED_TIME_S);
  assert.notEqual(machine.host().fonts, before);
});

test('fonts: a font file removed changes the key', () => {
  const machine = windowsMachine();
  const font = path.join(machine.userFonts, 'a.ttf');
  fs.writeFileSync(font, 'AAAA');
  const before = machine.host().fonts;
  fs.rmSync(font);
  assert.notEqual(machine.host().fonts, before);
});

test('os.files: the bytes of the Windows font rasteriser DWrite.dll change the key, and unchanged bytes do not', () => {
  const machine = windowsMachine();
  fs.writeFileSync(machine.dwrite, 'AAAA');
  const before = machine.host().os.files;
  assert.match(before, SHA256_HEX);
  assert.equal(machine.host().os.files, before);
  fs.writeFileSync(machine.dwrite, 'AAAB');
  assert.notEqual(machine.host().os.files, before);
});

test('os.files: a missing DWrite.dll is a stable value, and creating the file changes it', () => {
  const machine = windowsMachine();
  const missing = machine.host().os.files;
  assert.equal(machine.host().os.files, missing);
  fs.writeFileSync(machine.dwrite, 'AAAA');
  assert.notEqual(machine.host().os.files, missing);
});

test('os: release and version are the OS ones, and another release, version, platform or arch gives another os value', (t) => {
  let release = 'release-1';
  let version = 'version-1';
  t.mock.method(os, 'release', () => release);
  t.mock.method(os, 'version', () => version);
  const base = hostOf({}).os;
  assert.equal(base.release, 'release-1');
  assert.equal(base.version, 'version-1');

  release = 'release-2';
  const otherRelease = hostOf({}).os;
  assert.equal(otherRelease.release, 'release-2');
  assert.notDeepEqual(otherRelease, base);
  release = 'release-1';

  version = 'version-2';
  const otherVersion = hostOf({}).os;
  assert.equal(otherVersion.version, 'version-2');
  assert.notDeepEqual(otherVersion, base);
  version = 'version-1';

  const otherPlatform = hostOf({}, { platform: 'sunos' }).os;
  assert.equal(otherPlatform.platform, 'sunos');
  assert.notDeepEqual(otherPlatform, base);

  const otherArch = hostOf({}, { platform: HOSTLESS_PLATFORM, arch: 'riscv64' }).os;
  assert.equal(otherArch.arch, 'riscv64');
  assert.notDeepEqual(otherArch, base);
});

for (const name of KEYED_ENV_NAMES) {
  test(`env: ${name} is kept with its value, and another value gives another env`, () => {
    const one = hostOf({ ...UNKEYED_ENV, [name]: 'value-a' }).env;
    assert.deepEqual(one, { [name]: 'value-a' });
    const other = hostOf({ ...UNKEYED_ENV, [name]: 'value-b' }).env;
    assert.deepEqual(other, { [name]: 'value-b' });
    assert.notEqual(JSON.stringify(other), JSON.stringify(one));
  });
}

test('env: only the keyed names are held, sorted by name, whatever the order they are given in', () => {
  const given = Object.fromEntries([...KEYED_ENV_NAMES].reverse().map((name) => [name, `value-of-${name}`]));
  const env = hostOf({ ...UNKEYED_ENV, ...given }).env;
  assert.deepEqual(Object.keys(env), [...KEYED_ENV_NAMES].sort());
  assert.deepEqual(env, Object.fromEntries(Object.keys(env).map((name) => [name, `value-of-${name}`])));
  for (const name of Object.keys(UNKEYED_ENV)) assert.equal(name in env, false, `${name} is not keyed`);
});

test('env: the same env gives the same JSON, and the same whole host while no input changes', () => {
  const env = { TZ: 'UTC', LANG: 'en_US.UTF-8', FOO: 'x' };
  assert.equal(JSON.stringify(hostOf(env).env), JSON.stringify(hostOf(env).env));
  assert.equal(JSON.stringify(hostOf(env)), JSON.stringify(hostOf(env)));
});

/** The Intl time zone and locale a fresh node process resolves under the given TZ and LC_ALL, from lib/render-key.mjs. */
function intlIn({ TZ, LC_ALL }) {
  const url = pathToFileURL(path.join(TOOL_ROOT, 'lib', 'render-key.mjs')).href;
  const script = `Object.defineProperty(process, 'platform', { value: ${JSON.stringify(HOSTLESS_PLATFORM)} });
    const { renderHost } = await import(${JSON.stringify(url)});
    console.log(JSON.stringify(renderHost({}).intl));`;
  const env = { TZ, LC_ALL, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

test('intl: another process time zone and locale give another intl value, the same ones the same value', () => {
  const utc = intlIn({ TZ: 'UTC', LC_ALL: 'en_US.UTF-8' });
  const tokyo = intlIn({ TZ: 'Asia/Tokyo', LC_ALL: 'de_DE.UTF-8' });
  assert.notEqual(tokyo.timeZone, utc.timeZone);
  assert.notEqual(tokyo.locale, utc.locale);
  assert.deepEqual(intlIn({ TZ: 'UTC', LC_ALL: 'en_US.UTF-8' }), utc);
});

/**
 * A copy of ui-check's code in the layout toolSha reads (<root>/ui-check/{cli.mjs, lib, commands, node_modules/pngjs/package.json} and
 * <root>/ui-coverage/lib), with the copy's own toolSha (a fresh import of the copy's render-key.mjs), so no test reads the live tree.
 */
async function toolCopy() {
  const root = tempDir('tool');
  const tool = path.join(root, 'ui-check');
  for (const folder of ['lib', 'commands']) fs.cpSync(path.join(TOOL_ROOT, folder), path.join(tool, folder), { recursive: true });
  fs.cpSync(COVERAGE_LIB, path.join(root, 'ui-coverage', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(TOOL_ROOT, 'cli.mjs'), path.join(tool, 'cli.mjs'));
  const pngjs = path.join(tool, 'node_modules', 'pngjs', 'package.json');
  fs.mkdirSync(path.dirname(pngjs), { recursive: true });
  fs.writeFileSync(pngjs, '{"name":"pngjs","version":"0.0.0"}\n');
  const module = await import(`${pathToFileURL(path.join(tool, 'lib', 'render-key.mjs')).href}?copy=${path.basename(root)}`);
  return { tool, root, toolSha: module.toolSha, file: (name) => path.join(tool, name) };
}

test('toolSha: unchanged code gives the same sha256 twice', async () => {
  const copy = await toolCopy();
  const first = copy.toolSha();
  assert.match(first, SHA256_HEX);
  assert.equal(copy.toolSha(), first);
});

const TOOL_EDITS = [
  ['cli.mjs', (copy) => copy.file('cli.mjs')],
  ['a lib/ file', (copy) => copy.file('lib/cache.mjs')],
  ['a commands/ file', (copy) => copy.file('commands/run.mjs')],
  ['a ../ui-coverage/lib file', (copy) => path.join(copy.root, 'ui-coverage', 'lib', 'accepted.mjs')],
  ['node_modules/pngjs/package.json', (copy) => copy.file('node_modules/pngjs/package.json')],
];
for (const [label, locate] of TOOL_EDITS) {
  test(`toolSha: a changed byte in ${label} changes it`, async () => {
    const copy = await toolCopy();
    const before = copy.toolSha();
    fs.appendFileSync(locate(copy), '\n');
    assert.notEqual(copy.toolSha(), before);
  });
}

test('toolSha: a file that is not .mjs added to lib/ does not change it', async () => {
  const copy = await toolCopy();
  const before = copy.toolSha();
  fs.writeFileSync(copy.file('lib/notes.txt'), 'x');
  fs.writeFileSync(copy.file('lib/data.json'), '{}');
  assert.equal(copy.toolSha(), before);
});

test('toolSha: a .mjs file added to lib/, and one renamed there, change it', async () => {
  const copy = await toolCopy();
  const before = copy.toolSha();
  fs.writeFileSync(copy.file('lib/extra.mjs'), 'export {};\n');
  const added = copy.toolSha();
  assert.notEqual(added, before);
  fs.renameSync(copy.file('lib/extra.mjs'), copy.file('lib/other.mjs'));
  assert.notEqual(copy.toolSha(), added);
});

/** A Figma cache folder with its three files, and a map file, in a temp folder. */
function figmaFiles() {
  const root = tempDir('figma');
  const cache = path.join(root, 'cache');
  fs.mkdirSync(cache);
  for (const name of CACHE_FILES) fs.writeFileSync(path.join(cache, name), `${name} AAAA`);
  const map = path.join(root, 'map.json');
  fs.writeFileSync(map, 'map AAAA');
  return { cache, map, state: { figma: { cache, map } }, noMap: { figma: { cache } } };
}

test('figmaSha: a state without figma gives the empty text, and one with figma gives a sha256', () => {
  const files = figmaFiles();
  assert.equal(figmaSha({}), '');
  assert.match(figmaSha(files.state), SHA256_HEX);
});

test('figmaSha: the same Figma files give the same sha twice', () => {
  const files = figmaFiles();
  assert.equal(figmaSha(files.state), figmaSha(files.state));
});

for (const name of CACHE_FILES) {
  test(`figmaSha: one byte changed in the cache's ${name} changes it`, () => {
    const files = figmaFiles();
    const before = figmaSha(files.state);
    fs.writeFileSync(path.join(files.cache, name), `${name} AAAB`);
    assert.notEqual(figmaSha(files.state), before);
  });
}

test('figmaSha: a changed map file changes it, and a state with no map ignores the map file', () => {
  const files = figmaFiles();
  const before = figmaSha(files.state);
  const beforeNoMap = figmaSha(files.noMap);
  assert.notEqual(beforeNoMap, before);
  fs.writeFileSync(files.map, 'map AAAB');
  assert.notEqual(figmaSha(files.state), before);
  assert.equal(figmaSha(files.noMap), beforeNoMap);
});

test('figmaSha: a missing baseline.png is a stable value that differs from the present file', () => {
  const files = figmaFiles();
  const present = figmaSha(files.state);
  fs.rmSync(path.join(files.cache, 'baseline.png'));
  const missing = figmaSha(files.state);
  assert.equal(figmaSha(files.state), missing);
  assert.notEqual(missing, present);
});
