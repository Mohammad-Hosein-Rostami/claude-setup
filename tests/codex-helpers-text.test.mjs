// Text pins for the Codex second-opinion helpers (lex-codex, dev-codex, tess-codex): each is read-only and runs Codex only through
// home/tools/codex/codex.mjs, and only a Claude helper starts it; its main agent starts that helper only when the boss's brief
// has `codex: yes`. Each case asserts the rule, not the sentence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');
/** The text with every run of whitespace (line breaks included) as one space, so a rule survives re-wrapping. */
const flat = (text) => text.replace(/\s+/g, ' ');
const frontmatter = (text) => text.split('---')[1];
const field = (text, key) => new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(frontmatter(text))?.[1] ?? '';
const listed = (text, key) => field(text, key).split(',').map((item) => item.trim()).filter(Boolean);
/** The text of the `## ` section whose heading line contains `heading`, up to the next `## ` heading. */
function section(text, heading) {
  const start = text.split('\n').findIndex((line) => line.startsWith('## ') && line.includes(heading));
  assert.notEqual(start, -1, `no section "${heading}"`);
  const rest = text.split('\n').slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  return rest.slice(0, end === -1 ? rest.length : end).join('\n');
}

const MODEL = 'gpt-6.2-sol';
const WRITE_TOOLS = ['Write', 'Edit', 'NotebookEdit'];
const PARENTS = [
  { helper: 'lex-codex', parent: 'lex', heading: 'Codex second opinion', mode: 'plan-opinion' },
  { helper: 'dev-codex', parent: 'dev', heading: 'Build', mode: 'diff-opinion' },
  { helper: 'tess-codex', parent: 'tess', heading: 'Plan', mode: 'qa-opinion' },
];

for (const { helper, mode } of PARENTS) {
  const text = read(`home/agents/${helper}.md`);
  const body = text.split('---').slice(2).join('---');

  test(`${helper}: has no write tool and disallows Write and Edit`, () => {
    const tools = listed(text, 'tools');
    assert.ok(tools.length > 0, 'tools list is empty');
    for (const tool of WRITE_TOOLS) assert.ok(!tools.includes(tool), `tools lists ${tool}`);
    const disallowed = listed(text, 'disallowedTools');
    for (const tool of ['Write', 'Edit']) assert.ok(disallowed.includes(tool), `disallowedTools lacks ${tool}`);
  });

  test(`${helper}: runs Codex only through codex.mjs run with a read-only template`, () => {
    // the fixed command lives in the tool, so the model and effort are pinned there
    const run = read('home/tools/codex/lib/run.mjs');
    assert.ok(run.includes(`'${MODEL}'`), `run.mjs lacks the model ${MODEL}`);
    assert.match(run, /model_reasoning_effort="max"/);
    assert.doesNotMatch(run, /--dangerously/);
    assert.ok(body.includes(`codex.mjs run --mode ${mode}`), `the body does not run codex.mjs run --mode ${mode}`);
    assert.match(read(`home/tools/codex/prompts/${mode}.md`), /^sandbox: read-only\r?\n/);
    assert.doesNotMatch(body, /^\s*codex exec\b/m, 'the body runs codex exec itself');
  });

  test(`${helper}: forbids --dangerously flags and an API-key login, and never retries`, () => {
    const rules = flat(body);
    assert.match(rules, /never add a `--dangerously-\*` flag/);
    assert.match(rules, /never log in with an API key/);
    assert.match(rules, /never retry/i);
  });
}

for (const { parent, heading } of PARENTS) {
  test(`${parent}.md: starts second-opinion only when the brief has codex: yes`, () => {
    const text = read(`home/agents/${parent}.md`);
    const rule = flat(section(text, heading));
    assert.match(rule, new RegExp(`\`codex: yes\``), `no codex: yes in the "${heading}" section`);
    assert.match(rule, new RegExp(`\`second-opinion\``), `second-opinion is not named in the "${heading}" section`);
    // without the line the helper is not started and no Codex is used
    assert.match(rule, new RegExp(`without it you never start \`second-opinion\` and use no Codex`));
  });
}

test('tess.md: second-opinion starts once the plan is in the detail file, in the same message as the other helpers', () => {
  const text = read('home/agents/tess.md');
  const plan = flat(section(text, 'Plan'));
  assert.match(plan, /write the plan into the detail file before the first check runs/i);
  assert.match(plan, /once the plan is in the detail file, start one `second-opinion` in the same message as the other helpers/);
  // the plan section, where second-opinion starts, comes before the section that starts every other helper
  const headings = text.split('\n').filter((line) => line.startsWith('## '));
  assert.ok(headings.findIndex((h) => h.includes('Plan')) < headings.findIndex((h) => h.includes('Helpers, in one message')));
});

test('home/CLAUDE.md: Codex is only on the owner asking in chat, and the boss adds codex: yes to the lex, dev, tess or max brief', () => {
  const rule = flat(read('home/CLAUDE.md'));
  assert.match(rule, /Only when the owner asks in chat:[^.]*Codex[^.]*the boss adds `codex: yes` to [^.]*lex, dev, tess or max brief/);
});

// rules-1: tess-write's folder is created locked and freed with unlock before remove; tess's brief holds one range per land.
test('tess.md: a tess-write folder is created with --lock and unlocked before it is removed', () => {
  const text = read('home/agents/tess.md');
  const start = text.indexOf('- `tess-write`');
  assert.notEqual(start, -1, 'no tess-write bullet');
  const paragraph = flat(text.slice(start).split(/\n(?=- |## )/)[0]);
  assert.match(paragraph, /git worktree add --lock\b/);
  const unlock = paragraph.indexOf('worktree unlock');
  const remove = paragraph.indexOf('worktree remove');
  assert.notEqual(unlock, -1, 'no worktree unlock');
  assert.notEqual(remove, -1, 'no worktree remove');
  assert.ok(unlock < remove, 'worktree unlock must come before worktree remove');
});

test('tess.md: worktree remove is written on exactly one line', () => {
  const lines = read('home/agents/tess.md').split('\n').filter((line) => line.includes('worktree remove'));
  assert.equal(lines.length, 1, lines.join('\n'));
});

test('tess.md and the qa-plan skill both say the brief\'s commits: holds one range per land', () => {
  for (const path of ['home/agents/tess.md', 'home/skills/qa-plan/SKILL.md']) {
    assert.match(read(path), /one `<from>\.\.<to>` range per land/, path);
  }
});
