// Pins the docs text that tells the owner how the question rounds (lex-brainstorm) work: each promise is pinned as its whole
// sentence, found by its words, so a changed number or a dropped clause fails and a moved line break or comment marker does not.
// Text hidden in an HTML comment is not text a reader sees, so it does not count.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
/** A leading `/** `, `// ` or ` * ` of a code comment: a re-wrapped JSDoc line carries a new one. */
const LINE_MARKER = /^[ \t]*(?:\/\*\*|\/\/|\*)[ \t]+/gm;
/** Backticks and leading comment markers dropped and every run of white space one space: a re-wrapped or re-quoted line reads the same. */
const normalise = (text) => text.replace(LINE_MARKER, '').replaceAll('`', '').replace(/\s+/g, ' ');
/** The text a reader sees: HTML comments removed first, then normalised. */
const visible = (text) => normalise(text.replace(HTML_COMMENT, ''));
const pinned = (path) => visible(read(path));

const DAILY_USE = 'docs/daily-use.md';
const HOW_IT_WORKS = 'docs/how-it-works.md';
const ADR_0049 = 'docs/adr/0049-brainstorm-every-start.md';
const TESS_AGENT = 'home/agents/tess.md';
const AGENT_PAGE_README = 'home/tools/agent-page/README.md';
const COST_SCRIPT = 'scripts/agent-usage/cost.mjs';
const TOKEN_DOC = 'docs/token-optimization.md';
const E1_SCENARIO = 'tests/e2e/scenarios/E1.mjs';
const BOARD_README = 'home/tools/board/README.md';
const PROJECT_README = 'README.md';
const ADR_0041 = 'docs/adr/0041-the-ladder.md';

/** One test per sentence: the whole normalised sentence must be in the file. */
function assertPinned(path, sentence) {
  assert.ok(pinned(path).includes(sentence), `${path} lost: ${sentence}`);
}

const SENTENCES = {
  // The owner-silent wait (daily-use "Questions").
  [`${DAILY_USE}: a question with no answer in 5 minutes, a small reversible choice takes the recommended option`]: [DAILY_USE,
    'A question with no answer in time (5 minutes): a small, reversible choice takes the recommended option, marked not confirmed and asked again when you are back; a place found to fix is included;'],
  [`${DAILY_USE}: a choice between different builds, or a big or deleting one, waits for you while other jobs go on`]: [DAILY_USE,
    'a choice between different builds, or a big or deleting one, waits for you while other jobs go on;'],
  [`${DAILY_USE}: the closing summary with no answer lets the work start, marked not confirmed`]: [DAILY_USE,
    'the closing summary with no answer lets the work start, marked not confirmed.'],
  [`${DAILY_USE}: a fix our checks found asks the owner only when something is unclear`]: [DAILY_USE,
    'A fix our checks found asks you only when something is unclear.'],
  [`${ADR_0049}: with no answer in 5 minutes the work starts, marked UNCONFIRMED`]: [ADR_0049,
    'A job the owner started ends its rounds with a summary and "is this right?"; with no answer in 5 minutes the work starts, marked UNCONFIRMED (timeout), and the question is asked again later (owner).'],
  [`${ADR_0049}: an unattended run waits up to 5 minutes per round`]: [ADR_0049,
    'an unattended run waits up to 5 minutes per round.'],

  // Every other fix piece starts with lex-brainstorm's rounds, then `board start --fix`.
  [`${TESS_AGENT}: a layer-2 or layer-3 must-fix gets lex-brainstorm's rounds, then board start --fix`]: [TESS_AGENT,
    "then routes the fix by the ladder skill's Move up (a layer-1 run moves up; a layer-2 or layer-3 run gets lex-brainstorm's rounds, then board start --fix)."],
  [`${DAILY_USE}: the proof-fix item wakes lex-brainstorm before board start --fix`]: [DAILY_USE,
    "For any other piece the boss first wakes lex-brainstorm (found: tess, with the proof's detail file), then runs the printed command board start --fix <root>-f<n> ... --found tess --proof-of <piece> (<root> the first piece of its fix chain) with an aligned: line after the brief it prints;"],
  [`${DAILY_USE}: a failed sync becomes a fix with lex-brainstorm's rounds`]: [DAILY_USE,
    "sync failed is told to you once and becomes a fix (lex-brainstorm's rounds, then board start --fix)."],
  [`${DAILY_USE}: the must-fix re-check wakes lex-brainstorm before starting its fix`]: [DAILY_USE,
    "re-checks a must-fix on the newest main, then wakes lex-brainstorm and, on its aligned brief, starts its fix with board start --fix --found tess (--found owner for a bug you found;"],
  [`${DAILY_USE}: a failed step becomes a fix with lex-brainstorm's rounds`]: [DAILY_USE,
    "A failed step (a land or a claim refused, a sync that failed) is told to you once and becomes a fix (lex-brainstorm's rounds, then board start --fix)."],
  [`${HOW_IT_WORKS}: the proof-fix item wakes lex-brainstorm before board start --fix`]: [HOW_IT_WORKS,
    "For any other piece the boss first wakes lex-brainstorm (found: tess, with the proof's detail file), then runs board start --fix <root>-f<n> ... --found tess --proof-of <piece> (<root> the first piece of its fix chain) with an aligned: line after its brief: the fix piece carries that piece's proof and guard as its guard, dev records the fix's own proof with board set-proof, and it lands like any piece."],
  [`${HOW_IT_WORKS}: a must-fix is re-checked, then lex-brainstorm's aligned brief makes it a new piece`]: [HOW_IT_WORKS,
    "the boss re-checks a must-fix on the newest main, then wakes lex-brainstorm and, on its aligned brief, makes it a new piece, and tess-write's new tests land like any other piece."],

  // The lists of main agents name lex-brainstorm.
  [`${HOW_IT_WORKS}: the agents row lists lex-brainstorm`]: [HOW_IT_WORKS,
    'The agents (lex, lex-brainstorm, dev, tess, max and their helpers)'],
  [`${AGENT_PAGE_README}: the tree lists lex-brainstorm among the main agents`]: [AGENT_PAGE_README,
    'the main agents (lex, lex-brainstorm, dev, tess, max)'],
  [`${COST_SCRIPT}: the C2 comment counts lex-brainstorm runs`]: [COST_SCRIPT,
    'C2: per top-level lex, lex-brainstorm, dev, tess and max run, its own tokens plus those of every helper that rolls up to it.'],
  [`${TOKEN_DOC}: the C2 cost line counts lex-brainstorm runs`]: [TOKEN_DOC,
    'the tokens per lex, lex-brainstorm, dev, tess and max run with its helpers rolled up (C2)'],

  // daily-use: what lex-brainstorm is and how the boss starts and briefs it.
  [`${DAILY_USE}: lex-brainstorm never plans or builds and is not counted in the cap of 3`]: [DAILY_USE,
    'It never plans or builds and is not counted in the cap of 3.'],
  [`${DAILY_USE}: the boss starts lex-brainstorm at each start with no lex`]: [DAILY_USE,
    'It starts four main agents, at most 3 of each at once, and lex-brainstorm at each start with no lex:'],
  [`${DAILY_USE}: the lex-brainstorm brief fields name for: dev|tess|max`]: [DAILY_USE,
    "brainstorm: <job>, for: dev|tess|max, layer: (dev), repo:, out: (the aligned brief's path), for a fix found: and finding:, decisions: (the answers so far), then your words quoted."],
  [`${DAILY_USE}: lex-brainstorm bounces a bigger layer-1 job to lex like dev`]: [DAILY_USE,
    'and bounces it to lex before building when it is bigger (lex-brainstorm does the same when your answers show it); a weak result (a failed proof, a bug you find) moves the job up a layer.'],
  [`${DAILY_USE}: lex asks its question rounds before it plans`]: [DAILY_USE,
    'It works only for the boss and, before it plans, asks you its question rounds (skill brainstorm).'],

  // how-it-works: the ladder sentence.
  [`${HOW_IT_WORKS}: layer 1 is lex-brainstorm then dev, layer 2 is lex asking its rounds first, then dev`]: [HOW_IT_WORKS,
    "The boss starts each job at the lowest layer of the ladder skill that fits (1: lex-brainstorm's question rounds, then dev; 2: lex, which asks its rounds first, then dev; 3: lex's redesign), and a weak check moves it up;"],
  [`${HOW_IT_WORKS}: every job and fix opens with the owner's question rounds, linked to ADR 0049`]: [HOW_IT_WORKS,
    "every job and fix opens with the owner's question rounds (skill brainstorm, [ADR 0049](adr/0049-brainstorm-every-start.md))."],

  // The board README and the project README.
  [`${BOARD_README}: ladder --start comes before lex-brainstorm (layer 1, aligned: path in --spec) or lex (layers 2 and 3)`]: [BOARD_README,
    'The boss runs ladder --start before it starts lex-brainstorm (layer 1; start --fix follows its aligned brief, with --spec ending ; aligned: <path>) or lex (layers 2 and 3).'],
  [`${BOARD_README}: a failed sync tells the owner once, then lex-brainstorm's rounds and a Fix piece`]: [BOARD_README,
    "sync failed <n> times since <HH:MM> (<first problem>): tell the owner once, then lex-brainstorm's rounds and a Fix piece; retry:"],
  [`${BOARD_README}: a failed proof wakes lex-brainstorm first (found: tess) and sends the aligned: line`]: [BOARD_README,
    "wake lex-brainstorm first (found: tess, with tess's detail), then on its aligned brief run this as printed and send its brief with an aligned: <its brief> line after it:"],
  [`${BOARD_README}: a failing repro gets lex-brainstorm's rounds, then a Fix: piece on its branch`]: [BOARD_README,
    "(a failing repro gets lex-brainstorm's rounds, then a Fix: piece on its branch)"],
  [`${PROJECT_README}: every job opens with the owner's question rounds (brainstorm)`]: [PROJECT_README,
    "every job opens with the owner's question rounds (brainstorm);"],

  // ADR 0049 and the ADR 0041 line it supersedes in part.
  [`${ADR_0049}: lex-brainstorm runs on Opus at effort high and starts no helper`]: [ADR_0049,
    'lex-brainstorm runs on Opus (owner) at effort high, preloads brainstorm and ask-owner, reads by itself and starts no helper (no waits on the fast path).'],
  [`${ADR_0049}: the next 10 settled layer-1 runs show fewer owner-found fixes`]: [ADR_0049,
    'Over the next 10 settled layer-1 runs (board ladder): owner-found fixes and fixes charged to layer 1 fall, and the bounces from lex-brainstorm name a ladder rule each.'],
  [`${ADR_0049}: the relation to ADR 0044 links its file and keeps the site sweep`]: [ADR_0049,
    "and [0044](0044-lower-layers.md) (dev's site sweep stays; the rounds ask the owner about the sites first)."],
  [`${ADR_0049}: the cap of 3 lex does not count lex-brainstorm`]: [ADR_0049,
    "The cap of 3 lex does not count lex-brainstorm; the tick's agents line does."],
  [`${ADR_0041}: superseded in part by ADR 0049, layer 1 opens with lex-brainstorm's question rounds`]: [ADR_0041,
    "Superseded in part by [0049](0049-brainstorm-every-start.md) (layer 1 opens with lex-brainstorm's question rounds)."],

  // The e2e off-route filter: a boss start outside MAIN is the one reported.
  [`${E1_SCENARIO}: the off-route filter keeps the boss starts that are not in MAIN`]: [E1_SCENARIO,
    'bossStarts.filter((start) => !MAIN.has(start.type))'],
};

for (const [name, [path, sentence]] of Object.entries(SENTENCES)) {
  test(name, () => assertPinned(path, sentence));
}

const SCANNED_ROOTS = ['docs', 'home', 'scripts', 'README.md'];
const SKIPPED_DIRS = new Set(['node_modules', '.git', 'adr']);
const TEXT_EXTENSIONS = new Set(['.md', '.mjs', '.js', '.json', '.sh', '.ps1', '.jq', '.txt', '.html', '.css']);
/** "start its fix" and "starts its fix", except the step after the aligned brief ("on its aligned brief, starts its fix with ..."). */
const START_ITS_FIX = /(?<!on its aligned brief, )\bstarts? its fix\b/i;

/** Every text file under the folder (relative paths), except dependency, git and ADR history folders. */
function textFiles(relative) {
  const absolute = join(ROOT, relative);
  if (extname(relative) !== '') return TEXT_EXTENSIONS.has(extname(relative)) ? [relative] : [];
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : textFiles(join(relative, entry.name));
    return TEXT_EXTENSIONS.has(extname(entry.name)) ? [join(relative, entry.name)] : [];
  });
}

test('no doc, agent file or script says "start its fix" (a fix starts after lex-brainstorm\'s rounds)', () => {
  const files = SCANNED_ROOTS.flatMap(textFiles);
  assert.ok(files.includes(DAILY_USE) && files.includes(TESS_AGENT) && files.includes(COST_SCRIPT), 'the scan reached the known files');
  const hits = files.filter((path) => START_ITS_FIX.test(normalise(read(path))));
  assert.deepEqual(hits, []);
});

test('the "start its fix" scan sees both verb forms and the step after the aligned brief passes', () => {
  assert.ok(START_ITS_FIX.test('the boss will start its fix at once'));
  assert.ok(START_ITS_FIX.test('the boss starts its fix at once'));
  assert.ok(!START_ITS_FIX.test('then wakes lex-brainstorm and, on its aligned brief, starts its fix with board start --fix'));
});

test('text inside an HTML comment does not count as a pinned sentence', () => {
  const sentence = 'an unattended run waits up to 5 minutes per round.';
  assert.ok(visible(`before\n${sentence}\nafter`).includes(sentence));
  assert.ok(!visible(`before\n<!-- ${sentence} -->\nafter`).includes(sentence));
  assert.ok(!visible(`before\n<!--\n${sentence}\n-->\nafter`).includes(sentence));
});

test('a re-wrapped code comment pins the same sentence as the one-line comment', () => {
  const sentence = 'C2: per top-level lex, dev and max run, its own tokens.';
  const oneLine = '/** C2: per top-level lex, dev and max run, its own tokens. */';
  const wrapped = '/**\n * C2: per top-level lex, dev and max run,\n * its own tokens.\n */';
  const lineComment = '// C2: per top-level lex, dev\n// and max run, its own tokens.';
  for (const source of [oneLine, wrapped, lineComment]) assert.ok(visible(source).includes(sentence), source);
});

test('the e2e boss-routing check lists the same agents in MAIN, its label and its expectation', () => {
  const source = read(E1_SCENARIO);
  const main = /const MAIN = new Set\(\[([^\]]*)\]\)/.exec(source);
  assert.ok(main, 'E1 declares const MAIN = new Set([...])');
  const mainAgents = [...main[1].matchAll(/'([^']+)'/g)].map((member) => member[1]);
  const check = /checkLine\(\s*'boss Agent calls go only to ([^']+)',\s*'only ([^']+)'/.exec(source);
  assert.ok(check, 'E1 has the "boss Agent calls go only to ..." check line with its expectation');
  const labelAgents = check[1].split(/,\s*|\s+or\s+/);
  const expectedAgents = check[2].split(/,\s*/);
  const sorted = (agents) => [...agents].sort();
  assert.deepEqual(sorted(labelAgents), sorted(mainAgents), 'label agents match MAIN');
  assert.deepEqual(sorted(expectedAgents), sorted(mainAgents), 'expectation agents match MAIN');
  assert.deepEqual(sorted(mainAgents), ['dev', 'lex', 'lex-brainstorm', 'tess'], 'MAIN holds the four agents the boss starts');
});
