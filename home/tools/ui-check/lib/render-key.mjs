// Purpose: the parts of a state's render key (lib/inputs.mjs inputsKey, `run --reuse`) that come from ui-check itself and from the machine it
// renders on: ui-check's own code, a state's Figma files, and the render host (the OS build, the font folders, the locale and time zone).
// Exports: toolSha, figmaSha, renderHost.
// Invariants: only reads (the bytes of ui-check's code, the Figma files and a few OS files; only the stat of each font file, never its bytes,
// since a font folder can hold gigabytes); a file or folder that cannot be read counts as the text `missing`, so it changes the key instead
// of failing the run; renderHost is used only inside the key hash and is never written to disk; the same machine and env give the same result.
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

/** A file's bytes, or the text `missing` when a file-system error (ENOENT, EACCES ...) stops the read; any other error is thrown. */
const bytesOrMissing = (file) => readOrNull(() => fs.readFileSync(file)) ?? MISSING;

/** sha256 (hex) of named files in list order: each name, then the file's bytes or the text `missing`. */
function filesSha(files) {
  const hash = crypto.createHash('sha256');
  for (const { name, file } of files) hash.update(name).update('\0').update(bytesOrMissing(file)).update('\0');
  return hash.digest('hex');
}

/**
 * sha256 (hex) of ui-check's own code, so a changed tool renders every state again.
 * @returns {string} over `cli.mjs`, every `*.mjs` of `lib/`, `commands/` and `../ui-coverage/lib/` (named `lib/x.mjs`, `../ui-coverage/lib/x.mjs`)
 *   and `node_modules/pngjs/package.json`, in name order; a file that cannot be read counts as the text `missing`
 * @throws when one of those folders cannot be listed, or on any error that is not a file-system error
 */
export function toolSha() {
  const sources = TOOL_FOLDERS.flatMap((folder) => fs.readdirSync(path.join(TOOL_DIR, folder)).filter((name) => name.endsWith('.mjs')).map((name) => `${folder}/${name}`));
  return filesSha([...TOOL_FILES, ...sources].sort().map((name) => ({ name, file: path.join(TOOL_DIR, name) })));
}

/**
 * sha256 (hex) of the Figma files a state's compare reads: baseline.png, spec.json and meta.json of its cache, then its map file when set.
 * @param {object} state normalised state
 * @returns {string} '' for a state without `figma`; a file that cannot be read counts as the text `missing` (the compare then fails on it,
 *   so no inputs.json is written for that run)
 * @throws any error that is not a file-system error
 */
export function figmaSha(state) {
  if (!state.figma) return '';
  const files = CACHE_FILES.map((name) => ({ name, file: path.join(state.figma.cache, name) }));
  if (state.figma.map) files.push({ name: state.figma.map, file: state.figma.map });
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

/** Add one file's path, size, mtime and ctime (fs.statSync follows a link), or `<path>\0missing` when the stat fails. */
function addFontEntry(hash, file) {
  const stat = readOrNull(() => fs.statSync(file));
  hash.update(stat === null ? `${file}\0${MISSING}\n` : `${file}\0${stat.size}\0${stat.mtimeMs}\0${stat.ctimeMs}\n`);
}

/** Add every file under `dir`, entries in code-unit order, or `<dir>\0missing` when the folder cannot be read. */
function addFontFolder(hash, dir) {
  const entries = readOrNull(() => fs.readdirSync(dir, { withFileTypes: true }));
  if (entries === null) {
    hash.update(`${dir}\0${MISSING}\n`);
    return;
  }
  for (const entry of entries.toSorted((a, b) => compareText(a.name, b.name))) {
    const entryPath = path.join(dir, entry.name);
    // A link to a folder is no Dirent folder: it is only stat'ed, never walked into, so a link loop cannot happen.
    if (entry.isDirectory()) addFontFolder(hash, entryPath);
    else addFontEntry(hash, entryPath);
  }
}

/** sha256 (hex) of the font folders: ctime changes on any write and no tool can set it, so an added or changed font file changes it. */
function fontsSha(dirs) {
  const hash = crypto.createHash('sha256');
  for (const dir of dirs) addFontFolder(hash, dir);
  return hash.digest('hex');
}

/**
 * The facts of the machine that change a render beyond the browser version: the exact OS build, the installed fonts, the locale and time
 * zone env, and the Intl time zone and locale the process resolved. Why: the same Chromium draws other pixels on another OS build, with
 * another font file, or with another TZ or LANG.
 * @param {Record<string, string|undefined>} [env] the environment (default process.env): its TZ, LANG, LANGUAGE, LC_*, PLAYWRIGHT_* and
 *   FONTCONFIG_* entries are keyed; SystemRoot, LOCALAPPDATA and XDG_DATA_HOME locate OS files and font folders
 * @returns {{os: {platform: string, arch: string, release: string, version: string, files: string}, fonts: string, env: Record<string, string>,
 *   intl: {timeZone: string, locale: string}}} a plain object for the key hash only (never written to disk); files and fonts are sha256 hex;
 *   env has its names sorted; the same env gives the same JSON, another TZ or LANG value other JSON
 * @throws any error that is not a file-system error
 */
export function renderHost(env = process.env) {
  const { timeZone, locale } = new Intl.DateTimeFormat().resolvedOptions();
  return {
    os: { platform: process.platform, arch: process.arch, release: os.release(), version: os.version(), files: filesSha(osFiles(env).map((file) => ({ name: file, file }))) },
    fonts: fontsSha(fontDirs(env)),
    env: Object.fromEntries(Object.keys(env).filter((name) => KEYED_ENV.test(name)).sort().map((name) => [name, env[name]])),
    intl: { timeZone, locale },
  };
}
