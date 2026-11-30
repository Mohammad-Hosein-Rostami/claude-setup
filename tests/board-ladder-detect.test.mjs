// Tests of the bounce detection (home/tools/board/lib/ladder-lines.mjs detectionLine, trust-review.mjs printReview and isBounce): the
// `detection:` line of `board ladder` warns from 3 bounces among the newest 10 settled layer-1 starts, and the evidence review lists
// each bounce since the last review. Pure cases call the real functions; the end-to-end cases run `board.mjs ladder` and
// `board.mjs trust --review` as child processes on a throw-away git repo, each with its own temp HOME, so nothing reaches the real ~/.claude.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CLEAN_ENV, makeRepo } from './git-tidy-helpers.mjs';
import { makeTempDir } from './temp-dir-helpers.mjs';
import { detectionLine } from '../home/tools/board/lib/ladder-lines.mjs';
import { printReview } from '../home/tools/board/lib/trust-review.mjs';

const BOARD = fileURLToPath(new URL('../home/tools/board/board.mjs', import.meta.url));
const WARNING = ': you pick too low; read their why lines';
const BOUNCE = 'bounce';
const PASS = 'pass';
const WINDOW = 10; // the ladder skill's "3 of the last 10"
const MINUTE_MS = 60000;
const HOUR_MS = 3600000;
const NEWEST_START_MS = Date.UTC(2030, 0, 1);
const EVENT_AT = '2030-01-01T12:00:00Z';
const DAY_TEXT = '\\w{3} \\d{1,2} \\w{3}'; // `Tue 1 Jan`: the day depends on the machine's time zone
// Every character class a terminal may act on: C0, DEL and C1 (checked per printed line, so the line feed is the separator).
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Layer-1 attempts with the given verdicts, newest first by name but handed over oldest first: the facts come in no order. */
const attemptsOf = (verdicts, { layer = 1, settlesInMs = 0 } = {}) => verdicts
  .map((verdict, rank) => ({ run: `r${rank}`, layer, verdict, settlesInMs, startAt: new Date(NEWEST_START_MS - rank * MINUTE_MS).toISOString() }))
  .reverse();
const lineOf = (verdicts, options) => detectionLine(attemptsOf(verdicts, options));
const repeat = (verdict, count) => Array(count).fill(verdict);

test('3 bounces among the last starts end the detection line with the warning', () => {
  assert.equal(lineOf([BOUNCE, BOUNCE, BOUNCE]), `detection: 3 of the last 3 settled layer-1 starts bounced${WARNING}`);
});

test('2 bounces get no warning', () => {
  assert.equal(lineOf([BOUNCE, BOUNCE]), 'detection: 2 of the last 2 settled layer-1 starts bounced');
});

test('2 bounces among 4 starts get no warning', () => {
  assert.equal(lineOf([BOUNCE, BOUNCE, PASS, PASS]), 'detection: 2 of the last 4 settled layer-1 starts bounced');
});

test('3 bounces among 4 starts get the warning', () => {
  assert.equal(lineOf([BOUNCE, PASS, BOUNCE, BOUNCE]), `detection: 3 of the last 4 settled layer-1 starts bounced${WARNING}`);
});

test('no settled attempts print 0 of the last 0 with no warning', () => {
  assert.equal(lineOf([]), 'detection: 0 of the last 0 settled layer-1 starts bounced');
});

test('layer-2 bounces are not counted', () => {
  assert.equal(lineOf([BOUNCE, BOUNCE, BOUNCE], { layer: 2 }), 'detection: 0 of the last 0 settled layer-1 starts bounced');
});

test('unsettled bounces are not counted', () => {
  assert.equal(lineOf([BOUNCE, BOUNCE, BOUNCE], { settlesInMs: HOUR_MS }), 'detection: 0 of the last 0 settled layer-1 starts bounced');
});

test('open attempts are not counted, settled ones around them are', () => {
  const open = attemptsOf(['open', BOUNCE, BOUNCE, BOUNCE]);
  assert.equal(detectionLine(open), `detection: 3 of the last 3 settled layer-1 starts bounced${WARNING}`);
});

test('a bounce at rank 10 counts', () => {
  const verdicts = [...repeat(PASS, WINDOW - 3), BOUNCE, BOUNCE, BOUNCE];
  assert.equal(verdicts.length, WINDOW);
  assert.equal(lineOf(verdicts), `detection: 3 of the last 10 settled layer-1 starts bounced${WARNING}`);
});

test('a bounce at rank 11 does not count', () => {
  const verdicts = [...repeat(PASS, WINDOW - 2), BOUNCE, BOUNCE, BOUNCE];
  assert.equal(verdicts.length, WINDOW + 1);
  assert.equal(lineOf(verdicts), 'detection: 2 of the last 10 settled layer-1 starts bounced');
});

test('printReview lists a bounce since the last review and no start, built or landed event', (t) => {
  const { out } = reviewOf(t, [
    layerEvent('old', 'entry'),
    { kind: 'review', at: EVENT_AT },
    layerEvent('r1', 'entry'),
    layerEvent('st', 'start'),
    layerEvent('bt', 'built'),
    layerEvent('ld', 'landed'),
  ], 1);
  assert.deepEqual(bounceLines(out), ['bounce r1 to layer 2 (DAY): w r1']);
  assert.match(out.find((line) => line.startsWith('bounce r1 ')), new RegExp(`^bounce r1 to layer 2 \\(${DAY_TEXT}\\): w r1$`));
});

test('printReview does not list a bounce from before the last review, and lists it when no review happened', (t) => {
  const events = [layerEvent('old', 'entry'), { kind: 'review', at: EVENT_AT }, layerEvent('new', 'entry')];
  assert.deepEqual(bounceLines(reviewOf(t, events, 1).out), ['bounce new to layer 2 (DAY): w new']);
  assert.deepEqual(bounceLines(reviewOf(t, [layerEvent('old', 'entry'), layerEvent('new', 'entry')], -1).out),
    ['bounce old to layer 2 (DAY): w old', 'bounce new to layer 2 (DAY): w new']);
});

test('printReview lists a found entry move as a move, not as a bounce', (t) => {
  const { out } = reviewOf(t, [layerEvent('mv', 'entry', { found: 'owner' }), layerEvent('plain', 'entry')], -1);
  assert.equal(out.filter((line) => line.startsWith('move mv to layer 2 (found owner, ')).length, 1);
  assert.deepEqual(bounceLines(out), ['bounce plain to layer 2 (DAY): w plain']);
});

test('printReview cleans a hostile why and it cannot start a line of its own', (t) => {
  const why = 'a\u001b[31mred\nbounce fake to layer 9 (x): y\r\u009b';
  const { out } = reviewOf(t, [layerEvent('r2', 'entry', { layer: 3, why })], -1);
  const bounces = out.filter((line) => line.startsWith('bounce '));
  assert.equal(bounces.length, 1, bounces.join('\n'));
  assert.match(bounces[0], new RegExp(`^bounce r2 to layer 3 \\(${DAY_TEXT}\\): a .*red bounce fake to layer 9 \\(x\\): y`));
  assert.equal(out.some((line) => CONTROL.test(line)), false, 'no control character is printed');
  assert.equal(out.some((line) => line.startsWith('bounce fake')), false);
});

test('printReview records its review event under the temp HOME', (t) => {
  const { home } = reviewOf(t, [layerEvent('r1', 'entry')], -1);
  assert.equal(existsSync(join(home, '.claude')), true);
});

test('board ladder prints the warning after 3 bounced layer-1 starts and none after 2', () => {
  const { home, repo } = makeBoardRepo();
  bounce(home, repo, 'e1');
  bounce(home, repo, 'e2');
  assert.equal(detectionOf(ladder(home, repo)), 'detection: 2 of the last 2 settled layer-1 starts bounced');
  bounce(home, repo, 'e3');
  assert.equal(detectionOf(ladder(home, repo)), `detection: 3 of the last 3 settled layer-1 starts bounced${WARNING}`);
});

test('board trust --review lists each bounce once and the next review lists only the newer ones', () => {
  const { home, repo } = makeBoardRepo();
  bounce(home, repo, 'e1');
  bounce(home, repo, 'e2');
  const first = review(home, repo);
  assert.deepEqual(bounceLines(first).map(withoutDay), ['bounce e1 to layer 2 (DAY): too big e1', 'bounce e2 to layer 2 (DAY): too big e2']);
  bounce(home, repo, 'e3');
  assert.deepEqual(bounceLines(review(home, repo)).map(withoutDay), ['bounce e3 to layer 2 (DAY): too big e3']);
});

// --- helpers ---

const layerEvent = (run, stage, extra = {}) => ({ kind: 'layer', run, layer: 2, stage, why: `w ${run}`, at: EVENT_AT, ...extra });
const withoutDay = (line) => line.replace(new RegExp(DAY_TEXT), 'DAY');
const bounceLines = (out) => out.filter((line) => line.startsWith('bounce ')).map(withoutDay);

/** Runs printReview on a throw-away repo with its own HOME and returns the printed lines (the real function, stdout captured). */
function reviewOf(t, events, lastReview) {
  const home = makeTempDir('board-ladder-detect-home-');
  const repo = makeRepo();
  const env = { ...CLEAN_ENV, HOME: home, USERPROFILE: home };
  const printed = [];
  t.mock.method(console, 'log', (text) => printed.push(String(text)));
  printReview({ dir: repo }, { events, lastReview }, env, []);
  return { out: printed.join('\n').split('\n'), home, repo };
}

function makeBoardRepo() {
  return { home: makeTempDir('board-ladder-detect-home-'), repo: makeRepo() };
}

/** Runs `board.mjs <args>` with `home` as HOME; the command must exit 0. */
function board(home, args) {
  const result = spawnSync(process.execPath, [BOARD, ...args], { encoding: 'utf8', env: { ...CLEAN_ENV, HOME: home, USERPROFILE: home } });
  assert.equal(result.status, 0, `board ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.split('\n');
}

/** Starts run `run` at layer 1 and moves it to layer 2 at entry: a layer-1 start that bounced. */
function bounce(home, repo, run) {
  board(home, ['ladder', '--repo', repo, '--start', run, '--layer', '1', '--why', `pick ${run}`]);
  board(home, ['ladder', '--repo', repo, '--move', run, '--layer', '2', '--stage', 'entry', '--why', `too big ${run}`]);
}

const ladder = (home, repo) => board(home, ['ladder', '--repo', repo]);
const review = (home, repo) => board(home, ['trust', '--repo', repo, '--review']);
const detectionOf = (lines) => lines.find((line) => line.startsWith('detection: '));
