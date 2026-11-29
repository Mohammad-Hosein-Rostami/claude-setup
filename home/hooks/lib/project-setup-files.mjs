// The folder walk and the file reads of the project-setup scan (project-setup-scan.mjs): the folders from the repository root
// down to the session folder, and what their instruction files, .claude/rules, .claude/skills and .claude/agents hold.
// Exports: isObject, keysOf, readJson, shownRel, shownRelPath, MAX_KEYS, MAX_DEPTH, projectFolders(top, cwd, setup), and the
// parts scanInstructions, scanRules, scanSkills, scanAgents (each `(folders, setup, context)`, adding to `setup`).
// Bounds (F4, F5): no link is followed, not even to see what it leads to: `.claude` and every folder are told from an lstat, and
// a link is reported by its name. Listings are read entry by entry from the scan's entry budget (`state`); files are read only as
// regular files without waiting (lib/plain-file.mjs), at most TEXT_MAX_BYTES (instructions) or SETTINGS_MAX_BYTES (readJson: a
// bigger file is a problem, "not read").
// Invariants: read-only; imports nothing from project-setup-scan.mjs (that file imports this one); listings are sorted, so the
// same files give the same answer.
import { lstatSync, opendirSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { isInside } from './agent-brief.mjs';
import { readAgentFile } from './agent-file-walk.mjs';
import { frontmatterOf, plainFrontmatter } from './agent-frontmatter.mjs';
import { readHead } from './gated-folder.mjs';
import { readPlainFile } from './plain-file.mjs';
import { quotedPath, shownPath } from './shown-name.mjs';

const CLAUDE_FILES = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'];
const AGENTS_FILE = 'AGENTS.md';
const LOCAL_FILE = 'CLAUDE.local.md';
const MAX_FOLDER_LEVELS = 16; // folders below the root on the way to the session folder: deeper than real projects nest
export const MAX_DEPTH = 8; // subfolder levels walked in .claude/rules and .claude/agents
const MAX_AGENT_FILES = 100; // agent files whose frontmatter is read
export const MAX_KEYS = 200; // keys of one settings object, env or hooks map looked at
const TEXT_MAX_BYTES = 64 * 1024; // the head of an instruction file searched for an @import
const SETTINGS_MAX_BYTES = 256 * 1024; // a real settings file is a few KiB; a 5 MB one is "not checked"
const MD_FILE = /\.md$/i;
const AGENTS_IMPORT = /(?:^|\s)@(?:\.\/)?AGENTS\.md(?=\s|$)/m;
const NOTE_IMPORTS = /(?:^|\s)@(\S*project-notes\/[^\s/]+\.md)(?=\s|$)/gm; // the path of each project-notes import
const MAX_NOTE_IMPORTS = 20; // project-notes imports of one CLAUDE.local.md looked at
const PLAIN_PATH = /^[\w.-]{1,64}(?:\/[\w.-]{1,64}){0,8}$/; // a relative path shown as it is; anything else quoted

export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const byName = (a, b) => (a.name < b.name ? -1 : Number(a.name > b.name));
export const keysOf = (value) => (isObject(value) ? Object.keys(value).slice(0, MAX_KEYS) : []);
export const shownRel = (rel, name) => (rel === '' ? name : shownPath(rel, name));
/** A relative path from the repository as the note shows it: as it is when plain, else quoted and escaped. */
export const shownRelPath = (path) => {
  const cut = path.lastIndexOf('/') + 1;
  return PLAIN_PATH.test(path) ? path : quotedPath(path.slice(0, cut), path.slice(cut));
};

/** The real path of the session folder, or the input itself when it is no string or cannot be resolved. */
function realOrSelf(path) {
  try {
    return typeof path === 'string' ? realpathSync.native(path) : '';
  } catch {
    return path;
  }
}

/** lstat, or null when nothing (or nothing readable) is there. */
function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/**
 * The entries of a real folder, sorted, taking each from the scan's entry budget; `state.cut` when it ran out. A link there is
 * not followed: its shown path goes to `state.linked`, so the note names it (F4: never skipped silently).
 * @param {string} dir - the folder. @param {object} state - the scan's budget. @param {string} shown - the folder's path from the root.
 */
function listFolder(dir, state, shown) {
  const stat = lstatOrNull(dir);
  if (stat?.isSymbolicLink()) state.linked.push(shown);
  if (!stat?.isDirectory()) return [];
  const entries = [];
  let handle;
  try {
    handle = opendirSync(dir);
    for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
      if (state.entries <= 0) { state.cut = true; break; }
      state.entries -= 1;
      entries.push(entry);
    }
  } catch {
    state.cut = true; // unreadable, or gone while listed: what was read stands, the rest is "not checked"
  } finally {
    handle?.closeSync();
  }
  return entries.sort(byName);
}

/** `*.md` files under a folder, subfolders included up to MAX_DEPTH; a link is listed by name (`link`), never entered. */
function markdownFiles(dir, rel, state, depth = 0) {
  const found = [];
  for (const entry of listFolder(dir, state, rel.slice(0, -1))) {
    const path = join(dir, entry.name);
    const isMarkdown = MD_FILE.test(entry.name);
    if (entry.isSymbolicLink() && !isMarkdown) state.linked.push(`${rel}${entry.name}`); // a linked subfolder
    else if (entry.isDirectory() && depth < MAX_DEPTH) found.push(...markdownFiles(path, `${rel}${entry.name}/`, state, depth + 1));
    else if (entry.isDirectory()) state.cut = true;
    else if ((entry.isFile() || entry.isSymbolicLink()) && isMarkdown) found.push({ path, name: entry.name, link: entry.isSymbolicLink() });
  }
  return found;
}

/** The folders from the root down to the session folder, each with its `.claude` folder when that is a real folder. */
export function projectFolders(top, cwd, setup) {
  const here = realOrSelf(cwd); // git prints real paths; the session folder may be spelled through a link (/tmp, a linked HOME)
  const below = here !== '' && here !== top && isInside(here, top) ? relative(top, here).split(sep) : [];
  const folders = [];
  for (let level = 0; level <= Math.min(below.length, MAX_FOLDER_LEVELS); level += 1) {
    const parts = below.slice(0, level);
    const dir = join(top, ...parts);
    const way = level > 0 ? lstatOrNull(dir) : null;
    if (way?.isSymbolicLink()) setup.notChecked.push(`${shownRelPath(parts.join('/'))} (a link on the way to the session folder: it and the folders below it not read)`);
    if (level > 0 && !way?.isDirectory()) break;
    const rel = parts.length ? `${parts.join('/')}/` : '';
    const claude = lstatOrNull(join(dir, '.claude'));
    if (claude?.isSymbolicLink()) setup.notChecked.push(`${shownRel(rel, '.claude')} (a link: not followed)`);
    folders.push({ dir, rel, claude: claude?.isDirectory() ? join(dir, '.claude') : null });
  }
  return folders;
}

/** A JSON file: { value } (undefined when missing) or { problem } (a link, not a regular file, too big, not JSON). */
export function readJson(path) {
  const stat = lstatOrNull(path);
  if (stat === null) return { value: undefined };
  if (stat.isSymbolicLink()) return { problem: 'a link: not read' };
  if (!stat.isFile()) return { problem: 'not a regular file' };
  if (stat.size > SETTINGS_MAX_BYTES) return { problem: `larger than ${SETTINGS_MAX_BYTES / 1024} KiB: not read` };
  try {
    return { value: JSON.parse(readPlainFile(path, SETTINGS_MAX_BYTES)) };
  } catch {
    return { problem: 'unreadable or not JSON' };
  }
}

/** The first TEXT_MAX_BYTES of a regular instruction file (a longer one too), '' when it is a link or unreadable (it is still listed). */
const instructionHead = (path) => readHead(path, TEXT_MAX_BYTES) ?? '';

/** Instructions: which files exist, whether AGENTS.md loads, whether CLAUDE.local.md imports a project note. */
export function scanInstructions(folders, setup, { ours }) {
  let claudeFiles = 0;
  let imported = false;
  let hasAgents = false;
  for (const { dir, rel, claude } of folders) {
    for (const name of [...CLAUDE_FILES, AGENTS_FILE]) {
      if (name.startsWith('.claude/') && claude === null) continue;
      const stat = lstatOrNull(join(dir, name));
      if (!stat?.isFile() && !stat?.isSymbolicLink()) continue;
      setup.instructions.push(`${rel}${name}`);
      if (name === AGENTS_FILE) { hasAgents = true; continue; }
      claudeFiles += 1;
      const head = stat.isFile() ? instructionHead(join(dir, name)) : '';
      imported ||= AGENTS_IMPORT.test(head);
      if (name === LOCAL_FILE) {
        const paths = [...head.matchAll(NOTE_IMPORTS)].slice(0, MAX_NOTE_IMPORTS).map((match) => match[1]);
        setup.localNoteImports.push(...paths.map((path) => ({ dir, path })));
      }
    }
  }
  if (!hasAgents) setup.agentsMdLoads = 'none';
  else if (claudeFiles === 0) setup.agentsMdLoads = 'native';
  else if (imported) setup.agentsMdLoads = 'import';
  else setup.agentsMdLoads = ours.agentsMdSetting ? 'setting' : 'none';
}

/** Rules: the `*.md` files under each .claude/rules. */
export function scanRules(folders, setup, { state }) {
  for (const { claude, rel } of folders) if (claude) setup.rules += markdownFiles(join(claude, 'rules'), `${rel}.claude/rules/`, state).length;
}

/** Skills: each .claude/skills/<name> holding a SKILL.md (or a link, listed by name); hidden when ours has that name (any case). */
export function scanSkills(folders, setup, { state, personalSkills }) {
  for (const { claude, rel } of folders) {
    if (!claude) continue;
    const dir = join(claude, 'skills');
    if (lstatOrNull(dir)?.isSymbolicLink()) setup.skillLinks.push(`${rel}.claude/skills`);
    for (const entry of listFolder(dir, state, `${rel}.claude/skills`)) {
      const skillFile = entry.isDirectory() ? lstatOrNull(join(dir, entry.name, 'SKILL.md')) : null;
      const isSkill = entry.isSymbolicLink() || skillFile?.isFile() || skillFile?.isSymbolicLink();
      if (!isSkill) continue;
      setup.skills.push(entry.name);
      if (personalSkills.has(entry.name.toLowerCase())) setup.hiddenSkills.push({ name: entry.name, path: `${rel}.claude/skills/${entry.name}/SKILL.md` });
    }
  }
}

/** One agent file as the note names it: its frontmatter name when plain, else the file's base name with why. */
function agentOf({ path, name, link }) {
  const baseName = name.replace(MD_FILE, '');
  if (link) return { name: baseName, mark: 'a link: not read' };
  const read = readAgentFile(path);
  if (read.kind !== 'file') return { name: baseName, mark: 'not read' };
  const frontmatter = frontmatterOf(read.head);
  if (frontmatter.kind === 'none') return undefined; // Claude Code loads no agent from it
  const plain = frontmatter.kind === 'closed' ? plainFrontmatter(frontmatter.text) : { plain: false };
  if (!plain.plain) return { name: baseName, mark: 'frontmatter not plain' };
  return plain.name === '' ? undefined : { name: plain.name, mark: plain.turns };
}

/** Agents: every `*.md` under .claude/agents, the first MAX_AGENT_FILES read for their name and maxTurns. */
export function scanAgents(folders, setup, { state }) {
  const files = folders.flatMap(({ claude, rel }) => (claude ? markdownFiles(join(claude, 'agents'), `${rel}.claude/agents/`, state) : []));
  for (const file of files.slice(0, MAX_AGENT_FILES)) {
    const agent = agentOf(file);
    if (agent) setup.agents.push(agent);
  }
  if (files.length > MAX_AGENT_FILES) setup.notChecked.push(`${files.length - MAX_AGENT_FILES} agent files past ${MAX_AGENT_FILES} (not read)`);
}
