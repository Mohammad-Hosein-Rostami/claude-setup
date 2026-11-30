// Purpose: the parts of a state's render key (lib/inputs.mjs inputsKey, `run --reuse`) that come from ui-check itself and from the machine it
// renders on: ui-check's own code, a state's Figma files, and the render host (the OS build, the font folders, the fontconfig config on Linux,
// the locale and time zone).
// Exports: toolSha, figmaSha, renderHost.
// Invariants: only reads (the bytes of ui-check's code, the Figma files, a few OS files and the fontconfig config files, which are small text;
// only the stat of each font file, never its bytes, since a font folder can hold gigabytes; a link in a font folder by its resolved target too,
// and a linked folder by its files); a file or folder that cannot be read counts as the text `missing`, so it changes the key instead of
// failing the run; a path that is no regular file (FIFO, device, socket) is never opened as a file and adds a fresh random value, as does any
// other input that cannot be keyed exactly, so the state renders; renderHost is used only inside the key hash and is never written to disk;
// the same machine and env give the same result otherwise.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CACHE_FILES } from './cache.mjs';

const MISSING = 'missing';
const TOOL_DIR = path.dirname(import.meta.dirname); // ui-check's folder (this file is in its lib/)
const TOOL_FOLDERS = ['lib', 'commands', '../ui-coverage/lib']; // ui-check imports ui-coverage's lib
const TOOL_FILES = ['cli.mjs', 'node_modules/pngjs/package.json'];
const KEYED_ENV = /^(TZ|LANG|LANGUAGE|LC_[A-Z_]+|PLAYWRIGHT_[A-Z0-9_]+|FONTCONFIG_[A-Z_]+)$/;
const MAC_VERSION_FILES = ['/System/Library/CoreServices/SystemVersion.plist', '/System/Cryptexes/OS/System/Library/CoreServices/SystemVersion.plist'];
const LINUX_VERSION_FILES = ['/etc/os-release'];
const MAC_ASSETS_DIR = '/System/Library/AssetsV2';
const MAC_FONT_ASSETS_PREFIX = 'com_apple_MobileAsset_Font'; // fonts macOS downloads on demand
const WINDOWS_ROOT = 'C:\\Windows'; // when SystemRoot is not set
const NONBLOCKING_READ = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0); // Windows has no O_NONBLOCK and no FIFO in a file path
const XML_COMMENTS = /<!--[\s\S]*?-->/g; // a commented-out element is not loaded
const FONTCONFIG_ELEMENTS = /<(include|dir|remap-dir)(\s[^>]*)?>([^<]*)<\/\1\s*>/g; // an element naming a config file or folder, or a font folder: tag, attributes, text
const FONTCONFIG_OPENINGS = /<(include|dir|remap-dir)[\s>/]/g; // every opening of those elements, so one FONTCONFIG_ELEMENTS cannot read (CDATA text, a self-closing tag) is seen

/** Code-unit order, the same on every machine (localeCompare follows the machine's locale). */
function compareText(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** The result of `read()`, or null when a file-system error (ENOENT, EACCES ...) stops it; any other error is thrown. */
function readOrNull(read) {
  try {
    return read();
  } catch (error) {
    if (typeof error.code === 'string') return null;
    throw error;
  }
}

/**
 * A line that matches no other run (a fresh random value), so a key holding it reuses nothing and the state renders; used for an input that
 * cannot be keyed exactly.
 */
const unkeyable = (what) => `${what}\0unkeyable\0${crypto.randomUUID()}\n`;

/**
 * A regular file's bytes; the text `missing` when a file-system error (ENOENT, EACCES ...) stops it; null when the path is no regular file (a
 * FIFO, device, socket or folder), which is never opened (opening a device can act) nor read (a FIFO blocks a read forever), so its key
 * cannot be pinned. Stat'ed before the open; then opened non-blocking and checked again with fstat on the open file, so a file swapped for a
 * FIFO between the two still never blocks. Any other error is thrown.
 */
function regularFileBytes(file) {
  const before = readOrNull(() => fs.statSync(file));
  if (before === null) return MISSING;
  if (!before.isFile()) return null;
  const fd = readOrNull(() => fs.openSync(file, NONBLOCKING_READ));
  if (fd === null) return MISSING;
  try {
    const stat = readOrNull(() => fs.fstatSync(fd));
    if (stat === null) return MISSING;
    if (!stat.isFile()) return null;
    return readOrNull(() => fs.readFileSync(fd)) ?? MISSING;
  } finally {
    fs.closeSync(fd);
  }
}

/** sha256 (hex) of named files in list order: each name, then the file's bytes or the text `missing`; a path that is no regular file adds a
 *  fresh random value (the state renders). */
function filesSha(files) {
  const hash = crypto.createHash('sha256');
  for (const { name, file } of files) {
    const bytes = regularFileBytes(file);
    hash.update(name).update('\0').update(bytes ?? unkeyable('not a regular file')).update('\0');
  }
  return hash.digest('hex');
}

/**
 * sha256 (hex) of ui-check's own code, so a changed tool renders every state again.
 * @returns {string} over `cli.mjs`, every `*.mjs` of `lib/`, `commands/` and `../ui-coverage/lib/` (named `lib/x.mjs`, `../ui-coverage/lib/x.mjs`)
 *   and `node_modules/pngjs/package.json`, in name order; a file that cannot be read counts as the text `missing`, a path that is no regular
 *   file adds a fresh random value (the state renders)
 * @throws when one of those folders cannot be listed, or on any error that is not a file-system error
 */
export function toolSha() {
  const sources = TOOL_FOLDERS.flatMap((folder) => fs.readdirSync(path.join(TOOL_DIR, folder)).filter((name) => name.endsWith('.mjs')).map((name) => `${folder}/${name}`));
  return filesSha([...TOOL_FILES, ...sources].sort().map((name) => ({ name, file: path.join(TOOL_DIR, name) })));
}

/**
 * sha256 (hex) of the Figma files a state's compare reads, for every frame in order (`state.frames ?? [state.figma]`): baseline.png, spec.json and meta.json of its cache, then its map file when set.
 * @param {object} state normalised state
 * @returns {string} '' for a state without `figma`; a file that cannot be read counts as the text `missing` (the compare then fails on it,
 *   so no inputs.json is written for that run); a path that is no regular file adds a fresh random value (the state renders)
 * @throws any error that is not a file-system error
 */
export function figmaSha(state) {
  if (!state.figma) return '';
  const files = [];
  for (const frame of state.frames ?? [state.figma]) {
    files.push(...CACHE_FILES.map((name) => ({ name, file: path.join(frame.cache, name) })));
    if (frame.map) files.push({ name: frame.map, file: frame.map });
  }
  return filesSha(files);
}

const windowsRoot = (env) => env.SystemRoot || WINDOWS_ROOT;

/** The OS files whose bytes name the exact OS build (os.release() misses macOS and Windows update builds); DWrite.dll is the font rasteriser. */
function osFiles(env) {
  if (process.platform === 'darwin') return MAC_VERSION_FILES;
  if (process.platform === 'linux') return LINUX_VERSION_FILES;
  if (process.platform === 'win32') return [path.join(windowsRoot(env), 'System32', 'DWrite.dll')];
  return [];
}

/** The macOS on-demand font folders (`/System/Library/AssetsV2/com_apple_MobileAsset_Font*`) in name order; none when that folder cannot be read. */
function macFontAssetDirs() {
  const names = readOrNull(() => fs.readdirSync(MAC_ASSETS_DIR)) ?? [];
  return names.filter((name) => name.startsWith(MAC_FONT_ASSETS_PREFIX)).sort().map((name) => path.join(MAC_ASSETS_DIR, name));
}

/** The font folders the browser can draw from on this platform, in a fixed order (fontconfig's own config folder on Linux too). */
function fontDirs(env) {
  const home = os.homedir();
  if (process.platform === 'darwin') return ['/System/Library/Fonts', '/Library/Fonts', path.join(home, 'Library', 'Fonts'), '/Network/Library/Fonts', ...macFontAssetDirs()];
  if (process.platform === 'linux') {
    const xdgFonts = env.XDG_DATA_HOME ? [path.join(env.XDG_DATA_HOME, 'fonts')] : [];
    return ['/usr/share/fonts', '/usr/local/share/fonts', path.join(home, '.fonts'), path.join(home, '.local', 'share', 'fonts'), ...xdgFonts, '/etc/fonts'];
  }
  if (process.platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [path.join(windowsRoot(env), 'Fonts'), path.join(localAppData, 'Microsoft', 'Windows', 'Fonts')];
  }
  return [];
}

/** Add one file's path, size, mtime and ctime (fs.statSync follows a link), `<path>\0missing` when the stat fails, or a fresh random value when
 *  it is no regular file (a FIFO, device or socket: no font, and its key cannot be pinned). */
function addFontEntry(hash, file) {
  const stat = readOrNull(() => fs.statSync(file));
  if (stat === null) hash.update(`${file}\0${MISSING}\n`);
  else if (!stat.isFile()) hash.update(unkeyable(file));
  else hash.update(`${file}\0${stat.size}\0${stat.mtimeMs}\0${stat.ctimeMs}\n`);
}

/**
 * Add every file under `dir`, entries in code-unit order: the resolved path of `dir` first (a link to another folder changes the key), links
 * walked as what they point to. `walked` holds the resolved folders already added. `<dir>\0missing` when the folder cannot be read.
 */
function addFontFolder(hash, dir, walked) {
  const real = readOrNull(() => fs.realpathSync(dir));
  if (real === null) {
    hash.update(`${dir}\0${MISSING}\n`);
    return;
  }
  hash.update(`${dir}\0${real}\n`);
  // Reached again (a link back up the tree, or two links to one folder): its files are in the hash already, so a link loop ends here.
  if (walked.has(real)) return;
  walked.add(real);
  const entries = readOrNull(() => fs.readdirSync(dir, { withFileTypes: true }));
  if (entries === null) {
    hash.update(`${dir}\0${MISSING}\n`);
    return;
  }
  for (const entry of entries.toSorted((a, b) => compareText(a.name, b.name))) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) addFontFolder(hash, entryPath, walked);
    else if (entry.isSymbolicLink()) addFontLink(hash, entryPath, walked);
    else addFontEntry(hash, entryPath);
  }
}

/** Add a link inside a font folder: a link to a folder is walked as that folder; any other link adds its resolved target (`missing` when it
 *  dangles), then the target's stat. */
function addFontLink(hash, link, walked) {
  if (readOrNull(() => fs.statSync(link))?.isDirectory()) {
    addFontFolder(hash, link, walked);
    return;
  }
  hash.update(`${link}\0${readOrNull(() => fs.realpathSync(link)) ?? MISSING}\n`);
  addFontEntry(hash, link);
}

/** sha256 (hex) of the font folders: ctime changes on any write and no tool can set it, so an added or changed font file changes it; a link is
 *  keyed by its target, a linked folder by its files. */
function fontsSha(dirs) {
  const hash = crypto.createHash('sha256');
  const walked = new Set();
  for (const dir of dirs) addFontFolder(hash, dir, walked);
  return hash.digest('hex');
}

/** True when `name` is a path this code resolves exactly as fontconfig does: absolute, no surrounding space, no XML entity, no prefix attribute. */
const isExactPath = (name, attributes) => path.isAbsolute(name) && name === name.trim() && !name.includes('&') && !/\bprefix\b/.test(attributes);

/** Add one config file's path and bytes (`missing` when unreadable), then each file it includes and each font folder it names; `seen` holds
 *  the config files already added (an include loop ends) and the walked font folders. A name in a form this code does not resolve exactly, or
 *  an element it cannot read, adds an unkeyable line; so does a path that is no regular file: unkeyable, never read. */
function addConfigFile(hash, file, seen) {
  if (seen.files.has(file)) return;
  seen.files.add(file);
  const bytes = regularFileBytes(file);
  if (bytes === null) {
    hash.update(unkeyable(file));
    return;
  }
  hash.update(file).update('\0').update(bytes).update('\0');
  if (bytes === MISSING) return;
  const text = bytes.toString('utf8').replace(XML_COMMENTS, '');
  const elements = [...text.matchAll(FONTCONFIG_ELEMENTS)];
  if (elements.length !== (text.match(FONTCONFIG_OPENINGS) ?? []).length) {
    hash.update(unkeyable(file));
    return;
  }
  for (const [, tag, attributes = '', name] of elements) {
    if (!isExactPath(name, attributes)) hash.update(unkeyable(`${file}\0${tag}`));
    else if (tag === 'include') addConfigInclude(hash, name, seen);
    else addFontFolder(hash, name, seen.walked);
  }
}

/** Add an included config: a folder adds every file in it in code-unit order (all of them, a superset of the ones fontconfig loads); anything
 *  else is added as a file. */
function addConfigInclude(hash, name, seen) {
  const names = readOrNull(() => fs.statSync(name))?.isDirectory() ? readOrNull(() => fs.readdirSync(name)) : null;
  if (names === null) {
    addConfigFile(hash, name, seen);
    return;
  }
  for (const entry of names.toSorted(compareText)) addConfigFile(hash, path.join(name, entry), seen);
}

/**
 * sha256 (hex) of the fontconfig setup the env names, on Linux (Chromium draws through fontconfig there, not on macOS or Windows): the bytes of
 * FONTCONFIG_FILE (a folder: every file in it, as an include) and of every file it includes, and the files of every font folder they name.
 * '' when no FONTCONFIG_FILE, FONTCONFIG_PATH or
 * FONTCONFIG_SYSROOT is set (the default config lives in /etc/fonts, a font folder already). FONTCONFIG_SYSROOT, or a FONTCONFIG_FILE that is
 * unset or relative (looked up in FONTCONFIG_PATH), cannot be resolved exactly: unkeyable.
 */
function fontconfigSha(env) {
  if (process.platform !== 'linux' || !(env.FONTCONFIG_FILE || env.FONTCONFIG_PATH || env.FONTCONFIG_SYSROOT)) return '';
  const hash = crypto.createHash('sha256');
  if (env.FONTCONFIG_SYSROOT || !path.isAbsolute(env.FONTCONFIG_FILE ?? '')) hash.update(unkeyable('FONTCONFIG_FILE'));
  else addConfigInclude(hash, env.FONTCONFIG_FILE, { files: new Set(), walked: new Set() });
  return hash.digest('hex');
}

/**
 * The facts of the machine that change a render beyond the browser version: the exact OS build, the installed fonts, the fontconfig
 * config (Linux), the locale and time zone env, and the Intl time zone and locale the process resolved. Why: the same Chromium draws
 * other pixels on another OS build, with another font file, or with another TZ or LANG.
 * @param {Record<string, string|undefined>} [env] the environment (default process.env): its TZ, LANG, LANGUAGE, LC_*, PLAYWRIGHT_* and
 *   FONTCONFIG_* entries are keyed; SystemRoot, LOCALAPPDATA, XDG_DATA_HOME and (fontconfig, Linux) FONTCONFIG_FILE, FONTCONFIG_PATH and
 *   FONTCONFIG_SYSROOT locate OS files, font folders and config files
 * @returns {{os: {platform: string, arch: string, release: string, version: string, files: string}, fonts: string, fontconfig: string,
 *   env: Record<string, string>, intl: {timeZone: string, locale: string}}} a plain object for the key hash only (never written to disk);
 *   files, fonts and fontconfig are sha256 hex (fontconfig is '' off Linux or with no FONTCONFIG_FILE, FONTCONFIG_PATH or FONTCONFIG_SYSROOT);
 *   env has its names sorted; the same env gives the same JSON unless an input cannot be keyed exactly (then a fresh random value, so no
 *   reuse), another TZ or LANG value other JSON
 * @throws any error that is not a file-system error
 */
export function renderHost(env = process.env) {
  const { timeZone, locale } = new Intl.DateTimeFormat().resolvedOptions();
  return {
    os: { platform: process.platform, arch: process.arch, release: os.release(), version: os.version(), files: filesSha(osFiles(env).map((file) => ({ name: file, file }))) },
    fonts: fontsSha(fontDirs(env)),
    fontconfig: fontconfigSha(env),
    env: Object.fromEntries(Object.keys(env).filter((name) => KEYED_ENV.test(name)).sort().map((name) => [name, env[name]])),
    intl: { timeZone, locale },
  };
}
