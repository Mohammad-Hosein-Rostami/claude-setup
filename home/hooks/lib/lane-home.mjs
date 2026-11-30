// Purpose: where git-tidy keeps a repository's lane folders: <root>/.cs-lanes/<name>-<8 hex>, outside every project and on the main checkout's volume (docs/adr/0047).
// Exports: LANES_FOLDER, laneFolderName, laneHomeOf.
// Invariants: no git, no writes; reads only `statSync` of the home folder, the main checkout and its parent. The caller passes the
//   main checkout's real path. The 8 hex are of that path, case-folded on darwin and win32, so two repositories with one folder name
//   get different folders.
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';

/** Name of the folder that holds every repository's lane folders. */
export const LANES_FOLDER = '.cs-lanes';
const HASH_CHARS = 8;
const MAX_NAME_CHARS = 40;
const FALLBACK_NAME = 'repo';

/**
 * The folder name of a repository's lanes: its folder name made safe, then 8 hex of its path. Pure.
 * The hex keeps two repositories with one folder name apart.
 * @param {string} realMainDir real path of the main checkout
 * @returns {string} `<name>-<8 hex>`
 */
export function laneFolderName(realMainDir) {
  const key = process.platform === 'darwin' || process.platform === 'win32' ? realMainDir.toLowerCase() : realMainDir;
  const hash = createHash('sha256').update(key).digest('hex').slice(0, HASH_CHARS);
  const name = basename(realMainDir).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[.-]+/, '').slice(0, MAX_NAME_CHARS) || FALLBACK_NAME;
  return `${name}-${hash}`;
}

function sameDevice(a, b) {
  return statSync(a).dev === statSync(b).dev;
}

/**
 * The folder that holds a repository's lane folders. Lanes are cloned from the main checkout, so they stay on its volume.
 * @param {string} realMainDir real path of the main checkout
 * @param {string} [home] the home folder (default: the user's)
 * @returns {string} `<root>/.cs-lanes/<name>-<8 hex>`
 * @throws {Error} when `home` is not an absolute path; a failed `statSync` also throws, the caller decides
 */
export function laneHomeOf(realMainDir, home = homedir()) {
  if (!isAbsolute(home)) {
    throw new Error('no home folder to keep lane folders in: HOME (USERPROFILE on Windows) is not an absolute path');
  }
  const parent = dirname(realMainDir);
  // The home folder when it shares the main checkout's volume; else beside the main checkout, on its own volume. A main checkout
  // that is itself a volume root has no parent on its volume, so it gets the home folder.
  const root = sameDevice(home, realMainDir) || !sameDevice(parent, realMainDir) ? join(home, LANES_FOLDER) : join(parent, LANES_FOLDER);
  return join(root, laneFolderName(realMainDir));
}
