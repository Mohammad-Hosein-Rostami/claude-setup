// Tests for the `lex-brainstorm` agent's place in every registry of the setup: the agent count its test names, the docs and READMEs
// that list the main agents, scripts/agent-usage (BOSS_REPORTERS, rule B5), the agent page's type filter, the writer gate and the
// board's main-agent check. Text is read with backticks dropped and whitespace collapsed, so a re-wrap passes.
import './pin-home.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BOSS_REPORTERS } from '../scripts/agent-usage/shared.mjs';
import { bossRules } from '../scripts/agent-usage/boss-rules.mjs';
import { isWritingAgent } from '../home/hooks/lib/writer-agents.mjs';
import { isMainAgent } from '../home/tools/board/lib/tick-lines.mjs';
import { makeTempDir } from './temp-dir-helpers.mjs';

const repoPath = (...parts) => fileURLToPath(new URL(`../${parts.join('/')}`, import.meta.url));
const read = (...parts) => readFileSync(repoPath(...parts), 'utf8');
/** Text as a reader sees it: no backticks, one space between words, so a line re-wrap changes nothing. */
const plain = (text) => text.replaceAll('`', '').replace(/\s+/g, ' ');

const MAIN_AGENT_TYPES = ['lex', 'lex-brainstorm', 'dev', 'tess', 'max'];
const NUMBER_WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen',
  'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty', 'forty',
];
const TENS = new Map([[20, 'twenty'], [30, 'thirty'], [40, 'forty']]);
/** @returns {string} the English word of a count from 0 to 40 (`twenty-four`) */
function numberWord(count) {
  if (count < 20) return NUMBER_WORDS[count];
  const tens = Math.floor(count / 10) * 10;
  return count === tens ? TENS.get(tens) : `${TENS.get(tens)}-${NUMBER_WORDS[count % 10]}`;
}

/** @returns {string[]} the types a README bullet lists, in its order: `types lex, dev and max` -> `['lex', 'dev', 'max']` */
const listedTypes = (text) => text.replace(/^types /, '').split(/, | and /);

/** @returns {string[]} the main agent types named in `text`, each once (`lex-brainstorm` is not also read as `lex`) */
const mainTypesIn = (text) => [...new Set(text.match(/lex-brainstorm|lex|dev|tess|max/g) ?? [])].sort();

test('the agent-files test names as many agents as home/agents holds, in its first line and its title', () => {
  const count = readdirSync(repoPath('home', 'agents')).filter((name) => name.endsWith('.md')).length;
  const source = read('tests', 'agent-files.test.mjs');
  const firstLine = source.split('\n')[0];
  const title = /holds exactly the ([a-z-]+) agents/.exec(source)?.[1];
  assert.match(firstLine, /^\/\/ Tests for home\/agents\/\*\.md: exactly the ([a-z-]+) agents/);
  assert.equal(/exactly the ([a-z-]+) agents/.exec(firstLine)[1], numberWord(count), 'line 1 comment');
  assert.equal(title, numberWord(count), 'test title');
});

test('docs/token-optimization.md names lex-brainstorm in its Opus model line and in the per-run token line', () => {
  const doc = plain(read('docs', 'token-optimization.md'));
  const opusLine = /Opus 5\.5: (.*?) Sonnet 5\.5:/.exec(doc)?.[1];
  assert.ok(opusLine, 'the Opus 5.5 model line');
  assert.ok(mainTypesIn(opusLine.split(/\bdev-debug\b/)[0]).includes('lex-brainstorm'), 'Opus model line');
  assert.match(doc, /the tokens per lex, lex-brainstorm, dev, tess and max run with its helpers/, 'per-run token line');
});

test('docs/token-optimization.md says Opus is for lex, lex-brainstorm, dev and max in its effort paragraph', () => {
  assert.match(plain(read('docs', 'token-optimization.md')), /Opus is for lex, lex-brainstorm, dev and max, a lex part/);
});

test('the board READMEs list lex, lex-brainstorm, dev, tess and max as the main agents the agents bullet counts', () => {
  const boardReadme = plain(read('home', 'tools', 'board', 'README.md'));
  const libReadme = plain(read('home', 'tools', 'board', 'lib', 'README.md'));
  const bullet = /\*\*agents\*\*: the main agents that run \((.*?) that the main session started/.exec(boardReadme)?.[1];
  const passes = /it passes the agents line only the main agents \((.*?) that the main session started/.exec(libReadme)?.[1];
  assert.ok(bullet, 'the agents bullet of board/README.md');
  assert.ok(passes, 'the tick-lines bullet of board/lib/README.md');
  assert.deepEqual(listedTypes(bullet), MAIN_AGENT_TYPES, 'board/README.md');
  assert.deepEqual(listedTypes(passes), MAIN_AGENT_TYPES, 'board/lib/README.md');
});

test('BOSS_REPORTERS is exactly lex, lex-brainstorm, dev, tess and max', () => {
  assert.deepEqual([...BOSS_REPORTERS].sort(), [...MAIN_AGENT_TYPES].sort());
});

/** A boss run with one agent report of `words` words per entry of `types`, as scripts/agent-usage's reader builds them. */
function bossRunWithReports(types, words) {
  const startsById = new Map(types.map((type, index) => [`toolu_${index}`, { type, effort: undefined, agentId: null, isRecent: true, plans: [] }]));
  const notices = types.map((type, index) => ({ toolUseId: `toolu_${index}`, taskId: null, words: words[index], verdict: null }));
  return { ruleCalls: [], editPaths: [], starts: [...startsById.values()], startsById, notices };
}

test('rule B5 counts a lex-brainstorm report over 150 words, ignores one at 150 and one of a type that does not report to the boss', () => {
  const OVER_CAP_WORDS = 151;
  const AT_CAP_WORDS = 150;
  const long = bossRules([bossRunWithReports(['lex-brainstorm'], [OVER_CAP_WORDS])], []).B5;
  assert.deepEqual([long.count, long.of], [1, 1], 'a 151-word lex-brainstorm report is a long report');
  const mixed = bossRules([bossRunWithReports(['lex-brainstorm', 'lex-brainstorm', 'lex-scout'], [OVER_CAP_WORDS, AT_CAP_WORDS, OVER_CAP_WORDS])], []).B5;
  assert.deepEqual([mixed.count, mixed.of], [1, 2], 'the 150-word report is short, the lex-scout report is not counted');
  assert.match(mixed.label, /lex-brainstorm/);
});

/** A boss run with one start per entry of `types`, each of effort `high` and naming the plan file `plan_a`, as scripts/agent-usage's reader builds them. */
function bossRunWithStarts(types) {
  const starts = types.map((type) => ({ type, effort: 'high', agentId: null, isRecent: true, plans: ['plan_a'] }));
  return { ruleCalls: [], editPaths: [], starts, startsById: new Map(), notices: [] };
}

test('rule B7 counts the effort of a lex start but not that of a lex-brainstorm start with the same shape', () => {
  const lexOnly = bossRules([bossRunWithStarts(['lex'])], []).B7;
  const withBrainstorm = bossRules([bossRunWithStarts(['lex', 'lex-brainstorm', 'lex-brainstorm'])], []).B7;
  assert.deepEqual(lexOnly.byPlan.plan_a.lexEfforts, { high: 1 }, 'a lex start counts');
  assert.deepEqual(withBrainstorm.byPlan.plan_a.lexEfforts, { high: 1 }, 'lex-brainstorm starts are not counted');
  assert.match(withBrainstorm.text, /^plan_a lex high 1, dev /);
});

/** Runs filtersFor on a fake page: the type select's option values after `types` were found in the tree, in the order shown. */
async function typeChoicesFor(types) {
  const selects = new Map();
  const select = () => ({
    options: [], value: '', hidden: false,
    appendChild(option) { this.options.push(option); return option; },
    get lastElementChild() { return { remove: () => this.options.pop() }; },
  });
  const fakeDocument = {
    getElementById: (id) => selects.get(id) ?? selects.set(id, select()).get(id),
    createElement: () => ({ value: '', textContent: '' }),
  };
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = fakeDocument;
  try {
    const { filtersFor } = await import(pathToFileURL(repoPath('home', 'tools', 'agent-page', 'web', 'filters.js')).href);
    filtersFor({ nodes: types.map((type) => ({ type })) });
  } finally {
    if (before) Object.defineProperty(globalThis, 'document', before);
    else delete globalThis.document;
  }
  return selects.get('filter-type').options.map((option) => option.value);
}

test('the agent page lists lex-brainstorm in the type filter right after lex and before dev, the other types after the main ones', async () => {
  const choices = await typeChoicesFor(['zeta', 'max', 'dev', 'lex-brainstorm', 'lex-scout', 'tess', 'lex']);
  assert.deepEqual(choices, ['any', 'lex', 'lex-brainstorm', 'dev', 'tess', 'max', 'lex-scout', 'zeta']);
});

test('the agent page source lists lex, lex-brainstorm, dev, tess and max, in that order, as the main types', () => {
  const literal = /const MAIN_TYPES = \[(.*?)\];/.exec(read('home', 'tools', 'agent-page', 'web', 'filters.js'))?.[1];
  assert.ok(literal, 'the MAIN_TYPES array');
  assert.deepEqual([...literal.matchAll(/'([^']+)'/g)].map((match) => match[1]), MAIN_AGENT_TYPES);
});

test('the writer gate never counts lex-brainstorm as a writer, even when a project agent file lists Write; dev still writes', () => {
  const home = makeTempDir('brainstorm-registry-home-');
  const project = makeTempDir('brainstorm-registry-project-');
  for (const root of [home, project]) {
    mkdirSync(join(root, '.claude', 'agents'), { recursive: true });
    writeFileSync(join(root, '.claude', 'agents', 'lex-brainstorm.md'), '---\nname: lex-brainstorm\ndescription: test agent\ntools: Read, Write\n---\n');
  }
  const env = { HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: project };
  assert.equal(isWritingAgent('lex-brainstorm', env), false);
  assert.equal(isWritingAgent('dev', env), true);
});

test('the board counts lex-brainstorm and lex as main agents, not lex-scout, and not a lex-brainstorm that the main session did not start', () => {
  assert.equal(isMainAgent({ type: 'lex-brainstorm' }), true);
  assert.equal(isMainAgent({ type: 'lex' }), true);
  assert.equal(isMainAgent({ type: 'lex-scout' }), false);
  assert.equal(isMainAgent({ type: 'lex-brainstorm', main: false }), false);
});
