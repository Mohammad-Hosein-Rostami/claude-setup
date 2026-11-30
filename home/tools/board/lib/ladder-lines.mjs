// Purpose: the text of `board ladder`'s view, and the pause check `--reopen` uses, both read from the ladder facts.
// Exports: isSettled(attempt) -> boolean, pauseOf(facts) -> { isPaused, fails, owner, count },
//   detectionLine(attempts) -> string, ladderLines(facts, { files, run, now }) -> string[].
// Invariants: pure functions of the facts: no I/O and no clock (`now` is an argument). Every run, why, area and path
//   printed goes through clean; no sha is printed. The view lines come in the order: pause, L1-L3, closed areas,
//   detection, spot checks, counts, --files lines.
import { AREA_WINDOW, LAST, LAYER_NAMES, SETTLE_MS, areaOf } from './ladder-facts.mjs';
import { spotRateText } from './ladder-spot.mjs';
import { clean } from './tick-lines.mjs';

const PAUSE_FAILS = 3;
const PAUSE_OWNER = 2;
const AREA_FAILS = 2;
const AREA_OWNER = 1;
const AREA_NAMES = 5;
const BOUNCE_PICKS = 3; // the ladder skill's "3 of the last 10 ... bounced means you pick too low"
const HOUR_MS = 3600000;
const LAYERS = Object.keys(LAYER_NAMES).map(Number);

/** True when the attempt has a final verdict: not open and not still inside its settling time. */
export const isSettled = (attempt) => attempt.verdict !== 'open' && attempt.settlesInMs === 0;

const startMs = (attempt) => Date.parse(attempt.startAt);
const sum = (items, pick) => items.reduce((total, item) => total + pick(item), 0);
const countVerdict = (attempts, verdict) => attempts.filter((attempt) => attempt.verdict === verdict).length;
const countOwnerFails = (attempts) => attempts.filter((attempt) => attempt.verdict === 'fail' && attempt.owner).length;

/** The `k` attempts with the newest `startAt`. Facts come in no order, so every use sorts. */
function newest(attempts, k) {
  return [...attempts].sort((a, b) => startMs(b) - startMs(a)).slice(0, k);
}

const settledOf = (attempts, layer) => newest(attempts.filter((attempt) => attempt.layer === layer && isSettled(attempt)), LAST);
const countOpen = (attempts, layer) => attempts.filter((attempt) => attempt.layer === layer && !isSettled(attempt)).length;

/**
 * Whether layer 1 is paused: the newest LAST settled layer-1 attempts started after the last reopen hold
 * PAUSE_FAILS fails or PAUSE_OWNER owner- or spot-found fails.
 * @param {object} facts from ladderFacts
 * @returns {{ isPaused: boolean, fails: number, owner: number, count: number }}
 */
export function pauseOf(facts) {
  const reopenMs = facts.reopenAt === null ? -Infinity : Date.parse(facts.reopenAt);
  const since = facts.attempts.filter((attempt) => attempt.layer === 1 && isSettled(attempt) && startMs(attempt) > reopenMs);
  const recent = newest(since, LAST);
  const fails = countVerdict(recent, 'fail');
  const owner = countOwnerFails(recent);
  return { isPaused: fails >= PAUSE_FAILS || owner >= PAUSE_OWNER, fails, owner, count: recent.length };
}

function pauseLine(facts) {
  const pause = pauseOf(facts);
  if (pause.isPaused) {
    return `ladder: L1 paused (${pause.fails} fails, ${pause.owner} owner- or spot-found in the last ${pause.count}): `
      + 'start every job at layer 2 until the evidence review runs board ladder --reopen';
  }
  return facts.attempts.length === 0 ? 'ladder: L1 open (no runs recorded yet)' : 'ladder: L1 open';
}

function layerLine(attempts, n) {
  const settled = settledOf(attempts, n);
  const open = countOpen(attempts, n);
  if (settled.length === 0) return `L${n}: no settled runs; open ${open}`;
  const checked = n === 1 ? ` (checked ${settled.filter((attempt) => attempt.verdict === 'pass' && attempt.checked === true).length})` : '';
  return `L${n} last ${settled.length}: pass ${countVerdict(settled, 'pass')}${checked}, unproved ${countVerdict(settled, 'unproved')}, `
    + `fail ${countVerdict(settled, 'fail')} (owner or spot ${countOwnerFails(settled)}), `
    + `bounce ${countVerdict(settled, 'bounce')}; open ${open}`;
}

/** The closed areas by name, each with its layer-1 fail and owner- or spot-found counts over its newest AREA_WINDOW attempts. */
function closedAreas(attempts) {
  const settled = attempts.filter((attempt) => isSettled(attempt) && attempt.files !== null);
  const areas = [...new Set(settled.flatMap((attempt) => attempt.files.map(areaOf)))].sort();
  const closed = new Map();
  for (const area of areas) {
    const recent = newest(settled.filter((attempt) => attempt.files.some((path) => areaOf(path) === area)), AREA_WINDOW);
    const layerOne = recent.filter((attempt) => attempt.layer === 1);
    const fails = countVerdict(layerOne, 'fail');
    const owner = countOwnerFails(layerOne);
    if (fails >= AREA_FAILS || owner >= AREA_OWNER) closed.set(area, { fails, owner, window: recent.length });
  }
  return closed;
}

function areasLine(closed) {
  if (closed.size === 0) return 'closed for L1: none';
  const entries = [...closed].map(([area, c]) => `${clean(area)} (${c.fails} fails, ${c.owner} owner- or spot-found in its last ${c.window})`);
  const more = entries.length > AREA_NAMES ? `, +${entries.length - AREA_NAMES} more` : '';
  return `closed for L1: ${entries.slice(0, AREA_NAMES).join(', ')}${more}`;
}

/** The detection line: how many of the newest settled layer-1 attempts bounced, with a warning from BOUNCE_PICKS bounces on. */
export function detectionLine(attempts) {
  const starts = settledOf(attempts, 1);
  const bounces = countVerdict(starts, 'bounce');
  const warning = bounces >= BOUNCE_PICKS ? ': you pick too low; read their why lines' : '';
  return `detection: ${bounces} of the last ${starts.length} settled layer-1 starts bounced${warning}`;
}

function spotLine({ rate, why, at }) {
  const text = `spot checks: ${spotRateText(rate)}`;
  if (at === null) return `${text} (default)`;
  return `${text} (set ${at.slice(0, 10)}${typeof why === 'string' ? `: ${clean(why)}` : ''})`;
}

function countsLines(facts) {
  const counted = [
    [facts.unreadable, (n) => `trust: ${n} unreadable lines`],
    [facts.skippedLedger, (n) => `ledger: ${n} unreadable lines`],
    [facts.unattributed, (n) => `unattributed: ${n} fixes`],
    [facts.pendingFixes ?? 0, (n) => `fixes not landed: ${n} (they charge no one until they land)`],
  ];
  return counted.filter(([n]) => n > 0).map(([n, text]) => text(n));
}

/** The newest land of any attempt that holds `path` and is under SETTLE_MS old, or null. */
function newestRepeat(attempts, path, now) {
  const recent = attempts
    .filter((attempt) => attempt.files !== null)
    .flatMap((attempt) => attempt.lands
      .filter((land) => land.files.includes(path) && now - Date.parse(land.at) < SETTLE_MS)
      .map((land) => ({ run: attempt.run, layer: attempt.layer, at: Date.parse(land.at) })));
  return recent.sort((a, b) => b.at - a.at)[0] ?? null;
}

function fileLine(path, closed, attempts, now) {
  const area = areaOf(path);
  const line = `file ${clean(path)}: ${clean(area)} ${closed.has(area) ? 'closed' : 'open'} for L1`;
  const repeat = newestRepeat(attempts, path, now);
  if (repeat === null) return line;
  return `${line}; repeat: run ${clean(repeat.run)} (layer ${repeat.layer}) landed it ${Math.floor((now - repeat.at) / HOUR_MS)} h ago`;
}

// A hand-edited log can hold a layer outside 1-3, which has no name.
const layerName = (n) => (Object.hasOwn(LAYER_NAMES, n) ? ` (${LAYER_NAMES[n]})` : '');

function runStatus(last) {
  const from = last.from === null ? '' : ` from layer ${last.from}: ${clean(last.why)}`;
  const settles = last.settlesInMs > 0 ? ` so far, settles in ${Math.ceil(last.settlesInMs / HOUR_MS)} h` : '';
  const reason = last.openReason === null ? '' : ` (${clean(last.openReason)})`;
  return `layer ${last.layer}${layerName(last.layer)}${from} -> ${last.verdict}${settles}${reason}`;
}

function runCounts(mine, last, settled) {
  const landed = last.pieces.filter((piece) => piece.landedTo !== null);
  const proved = landed.filter((piece) => piece.hasProof);
  const firstTry = proved.filter(({ firstResult }) => firstResult?.verdict === 'pass').length;
  const strong = proved.filter(({ firstResult }) => firstResult?.verdict === 'pass' && firstResult.strength === 'strong').length;
  const vacuous = proved.filter(({ firstResult }) => firstResult?.verdict === 'vacuous').length;
  const foundBy = (attempt) => typeof attempt.next?.found === 'string';
  const fixes = sum(mine, (attempt) => attempt.fixes.all) + mine.filter(foundBy).length;
  const isOwnerFound = (attempt) => ['owner', 'spot'].includes(attempt.next?.found);
  const owner = sum(mine, (attempt) => attempt.fixes.owner) + mine.filter(isOwnerFound).length;
  return `landed ${landed.length}/${last.pieces.length}, proofs first try ${firstTry}/${proved.length} (strong ${strong}, vacuous ${vacuous}), `
    + `fixes after land ${fixes} (owner or spot ${owner}); layer ${last.layer} last ${settled.length}: `
    + `pass ${countVerdict(settled, 'pass')}, fail ${countVerdict(settled, 'fail')}`;
}

function runLine(attempts, run) {
  const mine = attempts.filter((attempt) => attempt.run === run);
  const last = mine.find((attempt) => attempt.next === null);
  return `ladder ${clean(run)}: ${runStatus(last)}; ${runCounts(mine, last, settledOf(attempts, last.layer))}`;
}

/**
 * The lines `board ladder` prints: the run line when `run` is a string (the caller has checked it has attempts),
 * else the pause, layer, closed-area, detection, spot-rate and count lines, then one line per `--files` path.
 * @param {object} facts from ladderFacts
 * @param {{ files: string[] | null, run: string | null, now: number }} view paths already split on '/', run id, ms clock
 * @returns {string[]}
 */
export function ladderLines(facts, { files, run, now }) {
  const { attempts } = facts;
  if (typeof run === 'string') return [runLine(attempts, run)];
  const closed = closedAreas(attempts);
  const fileLines = Array.isArray(files) ? files.map((path) => fileLine(path, closed, attempts, now)) : [];
  return [
    pauseLine(facts),
    ...LAYERS.map((n) => layerLine(attempts, n)),
    areasLine(closed),
    detectionLine(attempts),
    spotLine(facts.spotRate),
    ...countsLines(facts),
    ...fileLines,
  ];
}
