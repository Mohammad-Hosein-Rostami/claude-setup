// bs-3 (brainstorm-start, ADR 0049): the boss opens every job and fix with the owner's question rounds. The skills the boss
// reads say so in ask-owner (the new section, the timeout paragraph) and ladder (intro, The path rows, the
// Then-the-rounds bullet). Each promise is pinned as a whole sentence, paragraph, bullet or table row, so a flipped or dropped
// clause fails; the text is read with backticks dropped and white space collapsed, so a re-wrapped line passes. Because
// that read cannot see a code fence, the fence lines are pinned apart: a fence around a pinned text turns it into code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');
const normalise = (text) => text.replaceAll('`', '').replace(/\s+/g, ' ').trim();
const lines = (text) => text.split(/\r?\n/);
const headingCount = (text, heading) => lines(text).filter((line) => line === heading).length;

/** The lines under one `## ` heading, up to the next `## ` heading. */
function sectionBody(text, heading) {
  const all = lines(text);
  const start = all.indexOf(heading);
  assert.notEqual(start, -1, `heading "${heading}" is missing`);
  const length = all.slice(start + 1).findIndex((line) => line.startsWith('## '));
  return all.slice(start + 1, length === -1 ? undefined : start + 1 + length).join('\n');
}

const paragraphs = (text) => text.split(/\n\s*\n/).filter((part) => part.trim() !== '').map(normalise);
const bullets = (text) => text.split(/\n(?=- )/).map(normalise);
/** The one table row (a line) that starts with `start`, normalised. */
function tableRow(text, start) {
  const found = lines(text).filter((line) => normalise(line).startsWith(start));
  assert.equal(found.length, 1, `exactly one line starts with "${start}"`);
  return normalise(found[0]);
}

const ASK_OWNER_PATH = 'home/skills/ask-owner/SKILL.md';
const LADDER_PATH = 'home/skills/ladder/SKILL.md';
const START_HEADING = '## Brainstorm at the start of a job';
const OLD_START_HEADING = '## Ask at the start of a job';
const TIMEOUT_HEADING = '## If the box times out';
const RECORD_HEADING = '## Say it and record it';
const PICK_HEADING = '## Pick the start layer';
const QUESTIONS_HEADING = '## Questions from agents';
const FENCE_LINE = /^\s*(```|~~~)/;
const ASK_OWNER_FENCE_LINES = 2; // the one questions: example block under "Questions from agents"
const LADDER_FENCE_LINES = 0;

const OPENING_PARAGRAPH = [
  'Only the main session (the boss) can call AskUserQuestion: Claude Code removes it from every subagent, even one that lists it',
  'in tools: (code.claude.com/docs/en/sub-agents, "Available tools"). Ask the moment a decision comes up and keep background work',
  'running. Never finish with a list of open decisions.',
].join(' ');
const STALE_LAYER_1_PHRASE = /layer 1 is dev alone/i;
const NO_ROUNDS_PHRASE = /no question rounds/i;
const DEV_ALONE_IN_LADDER = 0; // the ladder no longer says "dev alone" anywhere

const START_INTRO = [
  'Every job the owner starts (a build, change, fix, research, check or ship; not a status question, a land, a sync or a push',
  'the owner commands) and every new fix job (a bug the owner or tess found, a follow-up of sites left) opens with',
  'question rounds (skill brainstorm), after its ladder --start; the parts of one aligned brief start from it with no new',
  'rounds:',
].join(' ');

const START_BULLETS = [
  '- Layers 2 and 3, and research: lex runs the rounds itself, before its plan.',
  [
    '- Layer 1 (every new job and every fix), or a check or ship the owner asks for: start lex-brainstorm in the background',
    "with brainstorm: <job>, for: dev|tess|max, layer: 1 (for dev), repo:, out: (the aligned brief's path, in the folder",
    'plans go to), for a fix found: and finding: (the finding, its repro, its detail file), decisions: (the answers so',
    "far), then the owner's words quoted whole.",
  ].join(' '),
  [
    '- Each round comes back as a questions: block: ask all of it at once (up to 4 per call, more calls if needed), beside its',
    'you will see: lines, then send the answers with the Decisions block to the same agent by its id with SendMessage; it',
    'keeps its earlier work. Repeat until it returns verdict: aligned. Send the owner\'s "enough, start" as the answer. Other',
    'jobs go on meanwhile.',
  ].join(' '),
  [
    "- verdict: aligned: start the work from its file. dev: each part in the brief's parts: starts its own dev, in order",
    "(parts that share no file may run at once): board start --fix <part> --files <the part's files> --spec '<the part's",
    "goal>; aligned: <its brief:>'. --files gets the part's whole files: list as the brief gives it, its partner tests",
    '(the tests that pin text the part changes) included; the boss never adds or drops a file. A tess or max brief',
    "carries the Decisions block, and max's spec: names the file.",
    'verdict: waiting: hold that job and ask its questions again in your next message to the owner.',
  ].join(' '),
  [
    '- Later questions only for facts that could not be known at the start. A plan from lex ends with its questions: block: ask',
    'them before any work starts.',
  ].join(' '),
];

const FOUND_SITE_CLAUSE = "a found site's recommended option includes it";
const WAIT_FOR_ME_CLAUSE = 'a question between different builds recommends "Wait for me", which holds only that job';
const TIMED_OUT_ROUND_CLAUSE = 'a round whose answers all timed out ends the rounds';
const SUMMARY_CLAUSE = [
  'the closing summary with no answer starts the work, marked UNCONFIRMED (timeout), and you ask it again in your next message',
  'to the owner',
].join(' ');
const ROUNDS_TIMEOUT_PARAGRAPH = [
  'In question rounds (skill brainstorm):',
  `${FOUND_SITE_CLAUSE}; ${WAIT_FOR_ME_CLAUSE}; ${TIMED_OUT_ROUND_CLAUSE}; ${SUMMARY_CLAUSE}.`,
  'A timeout never lowers a layer or skips a check.',
].join(' ');
const OUTCOMES_PARAGRAPH_START = 'An unanswered question takes the recommended option.';
const AFTER_TIMEOUT_PARAGRAPH_START = 'So an unattended boss asks only real owner calls and logs each default it takes.';
const UNCONFIRMED_ASKED_AGAIN_SENTENCE = [
  'Mark every answer taken by default or timeout UNCONFIRMED in the decisions block and ask it again in the next reply to the',
  "owner; a timeout answer is never the owner's decision for ui-coverage.",
].join(' ');

const LADDER_DESCRIPTION = [
  'description: Use when the boss routes a new request, an owner-found bug or a lex review verdict - every job starts at',
  'layer 1 (lex-brainstorm asks the owner, dev builds fast in small parts) unless the owner names a layer; lex\'s review of',
  'each layer-1 part lands it or sends it to layer 2; layer 3 only after layer 2 is fully used and its first check says go;',
  'nothing above 3.',
].join(' ');
const LADDER_FIRST_PARAGRAPH = [
  'The ladder is one straight path. Only lex and dev are in the layers, and work moves in small parts, part by part. Main',
  'agents read only to decide; helpers read and build. No checks, grading or land test sit anywhere on the path: a land is a',
  'rebase, a fast-forward and a push.',
].join(' ');
const EVERY_START_PARAGRAPH = [
  "Every start, at every layer, opens with the owner's question rounds (skill brainstorm, ADR 0049): the layer decides",
  'who asks them, lex-brainstorm at layer 1 and lex itself at layers 2 and 3, never whether they run.',
].join(' ');
const LAYER_1_ASK_ROW =
  '| layer 1 ask | lex-brainstorm | asks the owner in rounds; the aligned brief lists small parts | build |';
const LAYER_1_BUILD_ROW = [
  '| layer 1 build | dev | builds each part fast on its own lane, one part after another',
  '(parts that share no file may run at once) | review |',
].join(' ');
const FOUND_BUG_PARAGRAPH =
  'A bug the owner or tess finds after a job is done: the boss decides, and a fix is a new small layer-1 job.';
const BEFORE_START_BULLET_START = '- Before the start:';
const THEN_THE_ROUNDS_BULLET = [
  '- Then the rounds (skill ask-owner, Brainstorm at the start of a job): layer 1 wakes lex-brainstorm with layer: 1;',
  "layers 2 and 3 begin with lex. On verdict: aligned, each part in the brief's parts: starts its own dev, in order:",
  "board start --fix <part> --files <the part's files> --spec '<the part's goal>; aligned: <brief path>'. --files gets the",
  "part's whole files: list as the brief gives it, its partner tests (the tests that pin text the part changes)",
  'included; the boss never adds or drops a file.',
  "A sites-left follow-up or a finding's fix first runs lex-brainstorm the same way, with the finding.",
].join(' ');
const REVIEW_ROW = [
  "| review | lex | lex reads only the part's diff and the aligned brief (a Sonnet reader may do the read) and weighs only a point it flags |",
  'land: the part lands and goes no higher; layer2: layer 2 |',
].join(' ');

test('ask-owner has the Brainstorm heading exactly once and the old Ask heading no more', () => {
  const text = read(ASK_OWNER_PATH);
  assert.equal(headingCount(text, START_HEADING), 1);
  assert.equal(headingCount(text, OLD_START_HEADING), 0);
});

/** The start section is one block: the intro lines, then the list that follows with no blank line. */
function startSection() {
  const body = sectionBody(read(ASK_OWNER_PATH), START_HEADING).trim();
  assert.ok(!/\n\s*\n/.test(body), 'the section is one block, the intro then its list');
  const firstBullet = body.search(/^- /m);
  return { intro: normalise(body.slice(0, firstBullet)), list: body.slice(firstBullet) };
}

test('ask-owner start section: the intro names every job and every fix start that opens with the rounds', () => {
  assert.equal(startSection().intro, START_INTRO);
});

test('ask-owner start section: each bullet (who asks, the aligned start, later questions) is whole', () => {
  assert.deepEqual(bullets(startSection().list), START_BULLETS);
});

test('ask-owner timeout section: the rounds paragraph is whole and sits after the Outcomes list, before the closing line', () => {
  const parts = paragraphs(sectionBody(read(ASK_OWNER_PATH), TIMEOUT_HEADING));
  const outcomes = parts.findIndex((part) => part.startsWith(OUTCOMES_PARAGRAPH_START));
  assert.notEqual(outcomes, -1, 'the Outcomes paragraph exists');
  assert.equal(parts[outcomes + 1], ROUNDS_TIMEOUT_PARAGRAPH);
  assert.ok(parts[outcomes + 2].startsWith(AFTER_TIMEOUT_PARAGRAPH_START));
  assert.equal(parts.filter((part) => part.startsWith('In question rounds')).length, 1);
});

test('ask-owner timeout section: a found site\'s recommended option includes it', () => {
  const body = normalise(sectionBody(read(ASK_OWNER_PATH), TIMEOUT_HEADING));
  assert.ok(body.includes(`(skill brainstorm): ${FOUND_SITE_CLAUSE}; ${WAIT_FOR_ME_CLAUSE};`));
});

test('ask-owner timeout section: a question between builds recommends Wait for me, which holds only that job', () => {
  const body = normalise(sectionBody(read(ASK_OWNER_PATH), TIMEOUT_HEADING));
  assert.ok(body.includes(`; ${WAIT_FOR_ME_CLAUSE}; ${TIMED_OUT_ROUND_CLAUSE};`));
});

test('ask-owner timeout section: the closing summary with no answer starts the work as UNCONFIRMED and is asked again', () => {
  const body = normalise(sectionBody(read(ASK_OWNER_PATH), TIMEOUT_HEADING));
  assert.ok(body.includes(`; ${TIMED_OUT_ROUND_CLAUSE}; ${SUMMARY_CLAUSE}. A timeout never lowers a layer or skips a check.`));
});

test('ask-owner timeout section: an answer taken by default or timeout stays UNCONFIRMED and is asked again', () => {
  const body = normalise(sectionBody(read(ASK_OWNER_PATH), TIMEOUT_HEADING));
  assert.ok(body.includes(UNCONFIRMED_ASKED_AGAIN_SENTENCE));
});

test('ladder: the description starts every job at layer 1 with lex-brainstorm asking the owner', () => {
  const description = lines(read(LADDER_PATH)).find((line) => line.startsWith('description:'));
  assert.equal(normalise(description), LADDER_DESCRIPTION);
});

test('ladder: the opening paragraphs say every start opens with the rounds and the layer decides only who asks', () => {
  const text = read(LADDER_PATH);
  const [, , ...afterFrontmatter] = text.split(/^---$/m);
  const beforePath = afterFrontmatter.join('---').split(/^## The path$/m)[0];
  assert.deepEqual(paragraphs(beforePath), [LADDER_FIRST_PARAGRAPH, EVERY_START_PARAGRAPH]);
});

test('ladder: the layer 1 ask row has lex-brainstorm ask the owner in rounds', () => {
  assert.equal(tableRow(read(LADDER_PATH), '| layer 1 ask |'), LAYER_1_ASK_ROW);
});

test('ladder: the layer 1 build row has dev build each part fast, then review', () => {
  assert.equal(tableRow(read(LADDER_PATH), '| layer 1 build |'), LAYER_1_BUILD_ROW);
});

test('ladder: a bug found after a job is done is a new small layer-1 job the boss decides', () => {
  const parts = paragraphs(sectionBody(read(LADDER_PATH), PICK_HEADING));
  assert.equal(parts.filter((part) => part === FOUND_BUG_PARAGRAPH).length, 1);
});

test('ladder: the Then-the-rounds bullet follows the Before-the-start bullet and is whole', () => {
  const list = bullets(sectionBody(read(LADDER_PATH), RECORD_HEADING).trim());
  const before = list.findIndex((bullet) => bullet.startsWith(BEFORE_START_BULLET_START));
  assert.notEqual(before, -1, 'the Before-the-start bullet exists');
  assert.equal(list[before + 1], THEN_THE_ROUNDS_BULLET);
});

test('ladder: the review row lands a part or sends it to layer 2', () => {
  assert.equal(tableRow(read(LADDER_PATH), '| review |'), REVIEW_ROW);
});

const fenceLineNumbers = (text) => lines(text).flatMap((line, index) => (FENCE_LINE.test(line) ? [index] : []));

test('ask-owner: its only code fence is the questions example, so no pinned text sits inside a fence', () => {
  const text = read(ASK_OWNER_PATH);
  const questionsBody = sectionBody(text, QUESTIONS_HEADING);
  const fences = fenceLineNumbers(text);
  assert.equal(fences.length, ASK_OWNER_FENCE_LINES);
  assert.equal(fenceLineNumbers(questionsBody).length, ASK_OWNER_FENCE_LINES, 'both fence lines sit under the questions heading');
  assert.equal(fenceLineNumbers(sectionBody(text, START_HEADING)).length, 0);
  assert.equal(fenceLineNumbers(sectionBody(text, TIMEOUT_HEADING)).length, 0);
});

test('ladder: has no code fence, so no pinned text or later section turns into code', () => {
  assert.equal(fenceLineNumbers(read(LADDER_PATH)).length, LADDER_FENCE_LINES);
});

test('ask-owner: the opening paragraph says only the boss can ask, as Claude Code removes the tool from every subagent', () => {
  const [, , ...afterFrontmatter] = read(ASK_OWNER_PATH).split(/^---$/m);
  const beforeStart = afterFrontmatter.join('---').split(START_HEADING)[0];
  assert.deepEqual(paragraphs(beforeStart), [OPENING_PARAGRAPH]);
});

test('ladder and ask-owner: no stale line says layer 1 is dev alone or runs with no question rounds', () => {
  const ladder = normalise(read(LADDER_PATH));
  const askOwner = normalise(read(ASK_OWNER_PATH));
  for (const [name, text] of [['ladder', ladder], ['ask-owner', askOwner]]) {
    assert.doesNotMatch(text, STALE_LAYER_1_PHRASE, `${name} has no "Layer 1 is dev alone" line`);
    assert.doesNotMatch(text, NO_ROUNDS_PHRASE, `${name} has no "no question rounds" line`);
  }
  assert.equal(ladder.split('dev alone').length - 1, DEV_ALONE_IN_LADDER, 'ladder never says dev alone');
  assert.equal(askOwner.includes('dev alone'), false);
});
