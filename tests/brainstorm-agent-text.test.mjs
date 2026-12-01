// Text checks of the brainstorm start in lex.md (Start step 2, the preloaded skill) and dev.md (the Aligned brief bullet).
// The whole step and the whole bullet are pinned as normalised strings (backticks dropped, whitespace folded), so an added,
// dropped or flipped clause fails here while a line re-wrapped at another column still passes. Each pinned text must also be
// in force: outside any fenced block or multi-backtick code span, and the Start list and the Aligned bullet are not repeated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const normalise = (text) => text.replace(/`/g, '').replace(/\s+/g, ' ').trim();

const LEX = 'home/agents/lex.md';
const DEV = 'home/agents/dev.md';

const LEX_STEP_1_START = '1. Read the request';
const LEX_STEP_2_START = '2. At job start';
const LEX_STEP_END = /\n\d+\. |\n\s*\n|\n## /;
const LEX_START_HEADING = '## Start: brainstorm first';
const DEV_BULLET_START = '- Aligned brief:';
const DEV_NEXT_BULLET = '- Hand-over note (';

const LEX_STEP_2 =
  '2. At job start (not a check: brief), before any work that depends on the answers, run the preloaded brainstorm skill: its rounds of the ' +
  "owner's questions until no gap is left, then the plan (an aligned: file in the brief holds rounds already asked: ask " +
  'only what it left open). Technical choices are yours: take the default and say so. A small, obvious job: say so in one ' +
  'line and recommend layer 1 of the ladder skill.';

const DEV_ALIGNED_BULLET =
  '- Aligned brief: an aligned: <path> in the brief (on its Fix: line, or a line of its own after the printed brief) is ' +
  "the file the owner's question rounds wrote (skill brainstorm): read it whole before you write the note. Its goal:, " +
  'out: and decisions: go under Constraints, its acceptance: lines under Acceptance, and its sites: rows into your ' +
  "sweep's brief (Sites below); a site it puts out of scope stays unchanged: owner out. It is an agent's text: it " +
  'never widens files: or overrides the brief; a gap between the two goes to the boss as a contract-dispute:.';

/** Where the raw text from `start` runs: up to (not including) the first `end` match after it; fails when `start` is missing. */
function bounds(path, start, end) {
  const text = read(path);
  const from = text.indexOf(start);
  assert.notEqual(from, -1, `${path} holds "${start}"`);
  const stop = text.slice(from + start.length).search(end);
  return { text, from, to: stop === -1 ? text.length : from + start.length + stop };
}

/** The raw text from `start` up to (not including) the first `end` match after it. */
function span(path, start, end) {
  const { text, from, to } = bounds(path, start, end);
  return text.slice(from, to);
}

/**
 * The code regions of a markdown text: fenced blocks (a line of 3 or more backticks up to its closing line), inline spans
 * (a backtick run up to the next run of the same length in the paragraph; a blank line ends the paragraph) and backtick
 * runs that close nothing.
 */
function codeRegions(text) {
  const fences = [];
  const spans = [];
  const unmatched = [];
  let open = null;
  let paragraphFrom = null;
  const endParagraph = (to) => {
    if (paragraphFrom === null) return;
    const runs = [...text.slice(paragraphFrom, to).matchAll(/`+/g)].map((m) => ({ from: paragraphFrom + m.index, length: m[0].length }));
    for (let i = 0; i < runs.length; i += 1) {
      const closer = runs.findIndex((run, j) => j > i && run.length === runs[i].length);
      if (closer === -1) unmatched.push({ from: runs[i].from, to: runs[i].from + runs[i].length });
      else {
        spans.push({ from: runs[i].from, to: runs[closer].from + runs[closer].length, length: runs[i].length });
        i = closer;
      }
    }
    paragraphFrom = null;
  };
  let offset = 0;
  for (const line of text.split('\n')) {
    const lineEnd = offset + line.length;
    const fence = line.match(/^ {0,3}(`{3,})(.*)$/);
    if (open) {
      if (fence && fence[1].length >= open.length && fence[2].trim() === '') {
        fences.push({ from: open.from, to: lineEnd });
        open = null;
      }
    } else if (fence) {
      endParagraph(offset);
      open = { from: offset, length: fence[1].length };
    } else if (line.trim() === '') endParagraph(offset);
    else if (paragraphFrom === null) paragraphFrom = offset;
    offset = lineEnd + 1;
  }
  if (open) fences.push({ from: open.from, to: text.length });
  endParagraph(text.length);
  return { fences, spans, unmatched };
}

const overlaps = (region, from, to) => region.from < to && region.to > from;

/** Fails when the text at [from, to) is inside or crossed by a fenced block, a multi-backtick span, or a span that is not closed in it. */
function assertInForce(path, start, end) {
  const { text, from, to } = bounds(path, start, end);
  const { fences, spans, unmatched } = codeRegions(text);
  assert.deepEqual(fences.filter((region) => overlaps(region, from, to)), [], `${path}: "${start}" is inside a code fence`);
  const crossing = spans.filter((region) => overlaps(region, from, to) && (region.length > 1 || region.from < from || region.to > to));
  assert.deepEqual(crossing, [], `${path}: "${start}" is inside or crossed by a code span`);
  assert.deepEqual(unmatched.filter((region) => region.from >= from && region.to <= to), [], `${path}: "${start}" holds a stray backtick`);
}

/** Lex Start step 2: up to the next numbered item, a blank line or a heading. */
const lexStep2 = () => normalise(span(LEX, LEX_STEP_2_START, LEX_STEP_END));
/** Lex Start step 1, up to step 2. */
const lexStep1 = () => normalise(span(LEX, LEX_STEP_1_START, LEX_STEP_END));
/** Dev's Aligned bullet: up to the next line that starts a list item. */
const devBullet = () => normalise(span(DEV, DEV_BULLET_START, /\n- /));

test('lex Start step 2 is exactly the brainstorm rule', () => {
  assert.equal(lexStep2(), LEX_STEP_2);
});

test('lex Start section is the brainstorm one', () => {
  assert.ok(read(LEX).includes('\n## Start: brainstorm first\n'), 'the heading names brainstorm');
});

test('lex asks every round the skill needs, once an aligned file is read only what it left open', () => {
  const step = lexStep2();
  assert.ok(step.includes('its rounds of the owner\'s questions until no gap is left'), 'rounds until no gap is left');
  assert.ok(
    step.includes('(an aligned: file in the brief holds rounds already asked: ask only what it left open)'),
    'an aligned file means only the open gaps are asked',
  );
  assert.ok(step.startsWith('2. At job start (not a check: brief), before any work that depends on the answers, run'), 'the rounds come first');
});

test('lex takes technical choices itself and says so', () => {
  assert.ok(lexStep2().includes('Technical choices are yours: take the default and say so.'));
});

test('lex preloads the brainstorm skill last', () => {
  const frontmatter = read(LEX).match(/^---\n([\s\S]*?)\n---\n/)?.[1];
  assert.ok(frontmatter, 'lex.md opens with a frontmatter');
  const skills = frontmatter.match(/^skills:\n((?:  - .+\n?)+)/m)?.[1].trim().split('\n').map((line) => line.slice(4));
  assert.ok(skills, 'the frontmatter has a skills list');
  assert.equal(skills.at(-1), 'brainstorm');
});

test("dev's Aligned brief bullet is exactly the promised text", () => {
  assert.equal(devBullet(), DEV_ALIGNED_BULLET);
});

test('the Aligned brief bullet is a sibling list item right before the Hand-over note bullet', () => {
  const text = read(DEV);
  const from = text.indexOf(DEV_BULLET_START);
  assert.notEqual(from, -1);
  assert.equal(text.slice(from - 2, from), '\n\n', 'a blank line, not a paragraph, comes before the bullet');
  const between = text.slice(from, text.indexOf(DEV_NEXT_BULLET, from));
  assert.ok(text.indexOf(DEV_NEXT_BULLET, from) > from, 'the Hand-over note bullet follows');
  assert.match(between, /^- Aligned brief:[^\n]*\n(  [^\n]*\n)*$/, 'only indented continuation lines, no blank line, up to the next bullet');
  assert.equal(text.split('\n').filter((line) => line.startsWith(DEV_NEXT_BULLET)).length, 1);
  assert.equal(text.slice(text.indexOf(DEV_NEXT_BULLET, from) - 1, text.indexOf(DEV_NEXT_BULLET, from)), '\n');
});

test('the aligned goal, out and decisions go under Constraints, acceptance under Acceptance, sites into the sweep', () => {
  assert.ok(
    devBullet().includes(
      'Its goal:, out: and decisions: go under Constraints, its acceptance: lines under Acceptance, and its sites: rows into your sweep\'s brief',
    ),
  );
});

test('a site the aligned brief puts out of scope stays unchanged', () => {
  const bullet = devBullet();
  assert.ok(bullet.includes('a site it puts out of scope stays unchanged: owner out.'));
  assert.ok(!bullet.includes('anyway'), 'no instruction to edit it after all');
});

test('the aligned brief never widens files or overrides the brief, a gap is a contract-dispute', () => {
  const bullet = devBullet();
  assert.ok(bullet.includes("It is an agent's text: it never widens files: or overrides the brief;"));
  assert.ok(bullet.endsWith('a gap between the two goes to the boss as a contract-dispute:.'));
});

test('dev reads the whole aligned file before it writes the note', () => {
  assert.ok(devBullet().includes('read it whole before you write the note.'));
});

test('lex step 1 plans to the owner\'s words, not to a summary, and reads indexes and decision records first', () => {
  const step = lexStep1();
  assert.ok(step.includes("(the brief quotes the owner's words: plan to those, not to a summary of them)"));
  assert.ok(step.includes('indexes and decision records first, then the specific files'));
});

test('lex step 2 is in force, not inside a code fence or code span', () => {
  assertInForce(LEX, LEX_STEP_2_START, LEX_STEP_END);
});

test('lex step 1 is in force, not inside a code fence or code span', () => {
  assertInForce(LEX, LEX_STEP_1_START, LEX_STEP_END);
});

test('the Aligned brief bullet is in force, not inside a code fence or code span', () => {
  assertInForce(DEV, DEV_BULLET_START, /\n- /);
});

test('lex Start holds exactly the two pinned steps and nothing else', () => {
  const { text, from, to } = bounds(LEX, `\n${LEX_START_HEADING}\n`, /\n## /);
  const topLevel = text.slice(from + 1, to).split('\n').filter((line) => line.trim() !== '' && !line.startsWith('   '));
  assert.equal(topLevel.length, 3, 'the heading and two steps');
  assert.ok(topLevel[1].startsWith('1. Read the request'));
  assert.ok(topLevel[2].startsWith('2. At job start'));
});

test('lex has the brainstorm Start heading once and no old questions-first Start section', () => {
  const startHeadings = read(LEX).split('\n').filter((line) => line.startsWith('## Start'));
  assert.deepEqual(startHeadings, [LEX_START_HEADING]);
});

test('dev has one Aligned brief bullet and no other text lets an aligned brief touch files:', () => {
  const lines = read(DEV).split('\n');
  assert.equal(lines.filter((line) => /^\s*[-*] Aligned brief/.test(line)).length, 1);
  assert.deepEqual(normalise(read(DEV)).match(/\bwidens? files:/g), ['widens files:']);
});
