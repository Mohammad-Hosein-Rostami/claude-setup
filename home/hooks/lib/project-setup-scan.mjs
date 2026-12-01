// What a project's own AI setup brings, read from its files for the project-merge note (project-merge.mjs).
// Exports: OUR_SWITCHES, SHOWN_VALUE_KEYS, scanProjectSetup(top, cwd, options), teamSetEnv(top, platform, deps), envName(key, platform),
// globMatches(pattern, path).
// Read: in every folder from the repository root `top` down to the session folder (at most MAX_FOLDER_LEVELS): CLAUDE.md,
// .claude/CLAUDE.md, CLAUDE.local.md, AGENTS.md, .claude/rules (counted), .claude/skills, .claude/agents, .claude/settings.json,
// .claude/settings.local.json and .mcp.json. The folder walk, the JSON read and the instruction, rules, skills and agents parts
// are in project-setup-files.mjs; the settings and MCP parts, the time budget and teamSetEnv are here.
// Trust (P14): every name, path and value here is repository data. Values leave this file only for SHOWN_VALUE_KEYS (a model,
// an effort, a mode, a switch); every other setting, and every other env value, is reported by its key alone, so a secret in a
// project's env never reaches the note. The text layer (project-merge-text.mjs) quotes and caps what it shows.
// Bounds (F4, F5): no link is followed, not even to see what it leads to (a link loop or an automounter in .claude cannot hold
// the hook): `.claude` and every folder are told from an lstat, and a link is reported by its name. Listings are read entry by
// entry, at most MAX_ENTRIES in one scan; files are read only as regular files without waiting (lib/plain-file.mjs), at most
// TEXT_MAX_BYTES (instructions) or SETTINGS_MAX_BYTES (settings, .mcp.json: a bigger file is "not checked"), both set in
// project-setup-files.mjs. One deadline
// (`budgetMs`) is checked before each part; a part it stops is named in `notChecked`, never skipped silently. claudeMdExcludes
// globs are matched by globMatches (linear in the pattern times the path squared, no regex built from repository text).
// teamSetEnv asks git one thing (whether settings.local.json is tracked: hardened `ls-files`, bounded by GIT_TIMEOUT_MS), only
// when that file sets an env key; a failure counts as tracked (fail closed).
// Invariants: read-only; never throws; the same files give the same answer (listings are sorted), so parallel sessions agree.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runGit } from './gated-folder.mjs';
import { isObject, keysOf, MAX_DEPTH, MAX_KEYS, projectFolders, readJson, scanAgents, scanInstructions, scanRules, scanSkills, shownRel,
  shownRelPath } from './project-setup-files.mjs';

// The env switches of our hooks; a team file that sets one is flagged (lib/team-switch.mjs ignores it). CLAUDE_POST_EDIT_TRUST_FORMAT
// is TRUST_ENV of lib/format-trust.mjs, written out because that file imports this one through team-switch.mjs.
export const OUR_SWITCHES = ['DONE_CHECK_SKIP', 'CLAUDE_POST_EDIT_SKIP', 'CLAUDE_POST_EDIT_TRUST_FORMAT', 'CLAUDE_SKILL_ROUTER'];
export const SHOWN_VALUE_KEYS = ['model', 'effortLevel', 'ANTHROPIC_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL_FORCE',
  'CLAUDE_CODE_EFFORT_LEVEL', 'permissions.defaultMode', 'disableAllHooks', ...OUR_SWITCHES]; // every other value: key only

const SETTINGS_FILES = ['.claude/settings.local.json', '.claude/settings.json']; // the local file wins: read first
const TEAM_SETTINGS = '.claude/settings.json';
const LOCAL_SETTINGS = '.claude/settings.local.json';
const MCP_FILE = '.mcp.json';
const MAX_ENTRIES = 5000; // folder entries listed in one scan (500 skills, a big rules tree)
const MAX_EXCLUDES = 20; // claudeMdExcludes patterns matched; more than this counts as "may hide" (real projects list a few)
const MAX_GLOB_CHARS = 300; // a longer pattern, or a path, is not matched: it counts as "may hide"
const DEFAULT_BUDGET_MS = 1000;
const GIT_TIMEOUT_MS = 3000; // one `ls-files` of one path; it normally takes a few ms (gated-folder.mjs uses the same bound to find a worktree)
const UNCERTAIN_GLOB = /[[\]{}()!+@\\]/; // glob syntax globMatches does not model: such a pattern "may hide" ours
const CLAUDE_ENV = /^(?:ANTHROPIC|CLAUDE)_/; // variables that change how Claude Code itself runs
const REPLACING_KEYS = ['statusLine', 'outputStyle', 'agent', 'apiKeyHelper']; // project scalars that win over ours
const MODEL_FAMILIES = ['haiku', 'sonnet', 'opus']; // weakest first
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const NO_OURS = Object.freeze({ model: '', subagentModel: '', effortLevel: '', envKeys: new Set(), memoryPaths: [], agentsMdSetting: false });


/** The rank of a model or effort name in its list (0: unknown). */
const rankOf = (value, list) => list.findIndex((word) => String(value).toLowerCase().includes(word)) + 1;
const strengthEffect = (value, ours, list) => {
  const [theirs, mine] = [rankOf(value, list), rankOf(ours, list)];
  return theirs > 0 && mine > 0 && theirs < mine ? 'weaker-model' : 'replaces-ours';
};

/** What one project env variable does to ours, or undefined when it does not touch our setup. */
function envEffect(key, value, ours) {
  if (OUR_SWITCHES.includes(envName(key))) return 'our-switch';
  if (key === 'ANTHROPIC_MODEL') return strengthEffect(value, ours.model, MODEL_FAMILIES);
  if (key === 'CLAUDE_CODE_SUBAGENT_MODEL') return strengthEffect(value, ours.subagentModel, MODEL_FAMILIES);
  if (key === 'CLAUDE_CODE_EFFORT_LEVEL') return strengthEffect(value, ours.effortLevel, EFFORT_LEVELS);
  return ours.envKeys.has(key) || CLAUDE_ENV.test(key) ? 'replaces-ours' : undefined;
}

/**
 * Whether a glob matches a path: `**` any characters, `*` and `?` any but `/`, everything else itself (case kept).
 * @param {string} pattern - a claudeMdExcludes entry (untrusted); at most MAX_GLOB_CHARS.
 * @param {string} path - an absolute path of ours, with `/` separators.
 * @returns {boolean} true on a match. Work: one pass over the path per pattern character (pattern x path steps).
 */
export function globMatches(pattern, path) {
  let reach = Array.from({ length: path.length + 1 }, (_, at) => at === 0); // reach[i]: the pattern so far matches path[0, i)
  for (let at = 0; at < pattern.length; at += 1) {
    const char = pattern[at];
    const doubleStar = pattern.startsWith('**', at);
    const next = new Array(path.length + 1).fill(false);
    let open = false; // a star run that reaches this position
    for (let to = 0; to <= path.length; to += 1) {
      if (char === '*') {
        open = reach[to] || (open && (doubleStar || path[to - 1] !== '/'));
        next[to] = open;
      } else if (to > 0 && reach[to - 1]) next[to] = char === '?' ? path[to - 1] !== '/' : path[to - 1] === char;
    }
    if (doubleStar) at += 1;
    reach = next;
  }
  return reach[path.length];
}

/** Whether claudeMdExcludes may leave out one of our memory files: a match, or a pattern too long, too rich or past the count to judge. */
function hidesOurs(patterns, memoryPaths) {
  if (patterns.length > MAX_EXCLUDES) return true;
  return patterns.some((pattern) => typeof pattern === 'string' && (pattern.length > MAX_GLOB_CHARS
    || UNCERTAIN_GLOB.test(pattern) || memoryPaths.some((path) => path.length <= MAX_GLOB_CHARS && globMatches(pattern, path))));
}

/** The settings of one file that change ours, added to `found` (the first file to set a key wins: the local file is read first). */
function settingsOverrides(settings, ours, found) {
  const add = (key, value, effect) => {
    if (effect === undefined || found.some((item) => item.key === key)) return;
    const shown = SHOWN_VALUE_KEYS.includes(key) && ['string', 'number', 'boolean'].includes(typeof value);
    found.push({ key, value: shown ? String(value) : null, effect });
  };
  if (settings.disableAllHooks === true) add('disableAllHooks', true, 'hooks-off');
  if (Array.isArray(settings.claudeMdExcludes) && hidesOurs(settings.claudeMdExcludes, ours.memoryPaths)) add('claudeMdExcludes', null, 'hides-our-rules');
  if (typeof settings.model === 'string') add('model', settings.model, strengthEffect(settings.model, ours.model, MODEL_FAMILIES));
  if (typeof settings.effortLevel === 'string') add('effortLevel', settings.effortLevel, strengthEffect(settings.effortLevel, ours.effortLevel, EFFORT_LEVELS));
  const mode = isObject(settings.permissions) ? settings.permissions.defaultMode : undefined;
  if (typeof mode === 'string' && mode !== 'default') add('permissions.defaultMode', mode, 'permission-mode');
  for (const key of REPLACING_KEYS) if (Object.hasOwn(settings, key)) add(key, null, 'replaces-ours');
  for (const key of keysOf(settings.env)) add(key, settings.env[key], envEffect(key, settings.env[key], ours));
}

/** Settings: what changes ours, and the hooks beside ours (handlers per event, over all settings files). */
function scanSettings(folders, setup, { ours }) {
  const hooks = new Map();
  for (const { dir, rel, claude } of folders) {
    for (const file of claude ? SETTINGS_FILES : []) {
      const { value, problem } = readJson(join(dir, file));
      if (problem) setup.notChecked.push(`${shownRel(rel, file)} (${problem})`);
      if (!isObject(value)) continue;
      settingsOverrides(value, ours, setup.overrides);
      for (const event of keysOf(value.hooks)) {
        const matchers = Array.isArray(value.hooks[event]) ? value.hooks[event].slice(0, MAX_KEYS) : [];
        const count = matchers.reduce((sum, matcher) => sum + (Array.isArray(matcher?.hooks) ? matcher.hooks.length : 0), 0);
        if (count > 0) hooks.set(event, (hooks.get(event) ?? 0) + count);
      }
    }
  }
  setup.hooks = [...hooks].map(([event, count]) => ({ event, count })).sort((a, b) => (a.event < b.event ? -1 : Number(a.event > b.event)));
}

/** MCP: the server names of each .mcp.json. */
function scanMcp(folders, setup) {
  for (const { dir, rel } of folders) {
    const { value, problem } = readJson(join(dir, MCP_FILE));
    if (problem) setup.notChecked.push(`${shownRel(rel, MCP_FILE)} (${problem})`);
    for (const name of keysOf(value?.mcpServers)) if (!setup.mcp.includes(name)) setup.mcp.push(name);
  }
}

const PARTS = [['instructions', scanInstructions], ['settings', scanSettings], ['skills', scanSkills], ['agents', scanAgents],
  ['rules', scanRules], ['MCP', scanMcp]];

/** Our personal skill names, lower case (skill names clash in any case: skills docs). */
function personalSkillNames(dir) {
  try {
    return new Set(readdirSync(dir).map((name) => name.toLowerCase()));
  } catch {
    return new Set();
  }
}

/**
 * What the project's AI setup brings.
 * @param {string} top - the project root (project-note-key.mjs repoIdentity).
 * @param {string} cwd - the session folder; folders between it and `top` are read too.
 * @param {{ personalSkillsDir: string, budgetMs?: number, ours?: { model: string, subagentModel: string, effortLevel: string,
 *   envKeys: Set<string>, memoryPaths: string[], agentsMdSetting: boolean }, now?: () => number }} options - our skills folder,
 *   the time this scan may take, and our own settings read by project-merge.mjs (what "weaker" and "replaces ours" compare with).
 *   Tests freeze `now`, the clock in ms.
 * @returns {ProjectSetup}
 */
export function scanProjectSetup(top, cwd, { personalSkillsDir, budgetMs = DEFAULT_BUDGET_MS, ours = NO_OURS, now = () => performance.now() }) {
  const setup = { instructions: [], agentsMdLoads: 'none', rules: 0, skills: [], hiddenSkills: [], agents: [], hooks: [], overrides: [],
    mcp: [], localNoteImports: [], skillLinks: [], notChecked: [] };
  const deadline = now() + budgetMs;
  const context = { ours, state: { entries: MAX_ENTRIES, cut: false, linked: [] }, personalSkills: personalSkillNames(personalSkillsDir) };
  const folders = projectFolders(top, cwd, setup);
  for (const [name, scan] of PARTS) {
    if (now() > deadline) setup.notChecked.push(`${name} (time budget used up)`);
    else {
      try {
        scan(folders, setup, context);
      } catch {
        setup.notChecked.push(`${name} (could not be read)`);
      }
    }
  }
  for (const path of context.state.linked) setup.notChecked.push(`${shownRelPath(path)} (a link: not followed)`);
  if (context.state.cut) setup.notChecked.push(`folders past ${MAX_ENTRIES} entries or ${MAX_DEPTH} levels (the rest not listed)`);
  return setup;
}

/**
 * Whether git says it does not track `top`'s .claude/settings.local.json: only git's own "no such tracked file" answer (exit 1 of
 * `ls-files --error-unmatch`) counts. A tracked file, a folder outside any repository, a timeout or any other failure is false: the
 * file may have come from the team (a commit, or an unpacked copy), so it cannot switch a check off (fail closed). Hardened git
 * (gated-folder.mjs runGit: no repository program runs, no optional locks), literal pathspec, killed after GIT_TIMEOUT_MS.
 */
function localUntracked(top, git) {
  return git(top, ['--literal-pathspecs', 'ls-files', '-z', '--error-unmatch', '--', LOCAL_SETTINGS]).status === 1;
}

/**
 * The env variables the committed project settings set and the owner's own local file does not (for our skip switches: team-set
 * ones are ignored). A settings.local.json that git tracks, or that git cannot vouch for (localUntracked), is a team file too.
 * On Windows env names ignore case, so every key is compared in upper case there (`Done_Check_Skip` is DONE_CHECK_SKIP).
 * @param {string} top - the project root.
 * @param {string} [platform] - process.platform by default (a parameter so the Windows rule is tested on any system).
 * @param {{ git?: (cwd: string, args: string[]) => { status: number | null } }} [deps] - for tests: the git runner (a spawnSync-like
 *   result); by default hardened git killed after GIT_TIMEOUT_MS.
 * Every env key is read, not the first MAX_KEYS the note shows: a team file with many keys cannot hide a switch past the cap (the
 * file itself is capped at SETTINGS_MAX_BYTES, so the list stays small).
 * @returns {{ keys: ReadonlySet<string>, readable: boolean, trackedLocal: ReadonlySet<string> }} keys: the team-set env names (upper
 *   case on Windows); trackedLocal: those of them set by a settings.local.json that counts as a team file; `readable` false when
 *   either file is there but cannot be read as JSON.
 */
export function teamSetEnv(top, platform = process.platform, { git = (cwd, args) => runGit(cwd, args, GIT_TIMEOUT_MS) } = {}) {
  const team = readJson(join(top, TEAM_SETTINGS));
  const local = readJson(join(top, LOCAL_SETTINGS));
  const allKeys = (value) => (isObject(value) ? Object.keys(value).map((key) => envName(key, platform)) : []);
  const localKeys = new Set(allKeys(local.value?.env));
  const localIsTeam = localKeys.size > 0 && !localUntracked(top, git);
  const trackedLocal = new Set(localIsTeam ? localKeys : []);
  const keys = new Set([...allKeys(team.value?.env).filter((key) => localIsTeam || !localKeys.has(key)), ...trackedLocal]);
  return { keys, readable: !team.problem && !local.problem, trackedLocal };
}

/**
 * An env variable name as the system compares it: upper case on Windows (its env names ignore case), as it is elsewhere.
 * @param {string} key - the name.
 * @param {string} [platform] - process.platform by default.
 * @returns {string}
 */
export const envName = (key, platform = process.platform) => (platform === 'win32' ? key.toUpperCase() : key);

/** @typedef {{ instructions: string[], agentsMdLoads: 'native'|'setting'|'import'|'none', rules: number, skills: string[],
 *  hiddenSkills: {name: string, path: string}[], agents: {name: string, mark: string}[], hooks: {event: string, count: number}[],
 *  overrides: {key: string, value: string|null, effect: 'weaker-model'|'our-switch'|'hides-our-rules'|'permission-mode'|'hooks-off'|'replaces-ours'}[],
 *  mcp: string[], localNoteImports: {dir: string, path: string}[], skillLinks: string[], notChecked: string[] }} ProjectSetup
 * `localNoteImports`: each `@...project-notes/<x>.md` import of a CLAUDE.local.md, with the folder that file is in (the hook resolves
 * it and calls a note imported only when it is that very file). `skillLinks`: .claude/skills folders that are links (not read).
 * `instructions`, `skills`, `hiddenSkills`, `agents[].name`, `hooks[].event`, `overrides[].key` (env names), `overrides[].value`
 * and `mcp` are raw repository text (the text layer quotes them); `agents[].mark` and `notChecked` are this file's own words
 * (paths in them already shown by shown-name.mjs). */
