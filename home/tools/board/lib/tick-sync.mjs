// Purpose: the tick's sync `do` steps (`sync`, `sync-failed`) and its `sync` status line, so all of the sync's words live here
//   (moved from tick-do.mjs).
// Exports: syncSteps(tick) -> step[], syncLine(tick) -> string | null.
// Invariants: pure apart from reading the clock's time zone. Every name printed goes through clean-text.mjs cleanText, and every
//   word of a command through shellWord.
import { shellWord } from '../../git-tidy/lib/shell-word.mjs';
import { cleanText } from './clean-text.mjs';
import { clockText, systemTimeZone } from './local-clock.mjs';

const SHORT_SHA = 8;
// sync-record.mjs: a target ssh did not reach has the problem `unreachable: ...`, or `<machine>: unreachable: ...`
const UNREACHABLE = 'unreachable:';
// cleanText reads only `ascii` from a look: these lines keep non-ASCII names as they are and carry no colour
const PLAIN_LOOK = { ascii: false };

const clean = (text) => cleanText(text, PLAIN_LOOK);
const short = (sha) => sha.slice(0, SHORT_SHA);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const step = (kind, text, command = null) => ({ kind, text, command });
const word = (text) => shellWord(clean(text));

/** The sync record's first problem: why the run stopped, else the first machine not synced as `<machine>: <problem>`. */
function firstProblem(record) {
  if (record.problem !== '') return clean(record.problem);
  const machine = record.machines.find((entry) => !entry.ok);
  return machine === undefined ? 'no problem recorded' : `${clean(machine.machine)}: ${clean(machine.problem)}`;
}

/** The local clock time (HH:MM) the sync began to fail; the record is a file, so a time that does not parse says so. */
function failedSinceText(record) {
  const ms = Date.parse(record.failedSince);
  return Number.isNaN(ms) ? 'an unknown time' : clockText(ms, systemTimeZone());
}

const isReadable = (record) => record !== null && record.unreadable === undefined;
/** The machine entries a base run has not synced to `sha`, in the record's order. */
const behindAt = (record, sha) => record.machines.filter((entry) => !(entry.ok && entry.sha === sha));
const namesOf = (entries, state) => entries.map((entry) => `${clean(entry.machine)} ${state}`).join(', ');
const isUnreachable = (entry) => entry.problem.startsWith(UNREACHABLE) || entry.problem.startsWith(`${entry.machine}: ${UNREACHABLE}`);
/** Whether every behind machine was out of ssh's reach: a sync again cannot reach it until it is woken. */
const isOnlyUnreachable = (behind) => behind.length > 0 && behind.every(isUnreachable);

/**
 * The sync line: a failing sync with its count and retry, else a sync while a machine is not at the base's tip (or none was
 * recorded); nothing while a sync runs, its lock cannot be read, the repository's path is one sync refuses, or the last run was
 * at the base's tip and every machine it left behind was unreachable (the `sync` status line says to wake it).
 */
export function syncSteps(tick) {
  const { sync, main } = tick;
  if (sync === null || !sync.isSyncable || sync.isRunning || sync.lockProblem !== null) return [];
  const command = `node ${word(sync.script)} --repo ${word(tick.repo)}`;
  const { record } = sync;
  if (isReadable(record) && record.failures > 0) {
    const text = `sync failed ${plural(record.failures, 'time')} since ${failedSinceText(record)} (${firstProblem(record)}): tell the owner once, then lex-brainstorm's rounds and a Fix piece; retry`;
    return [step('sync-failed', text, command)];
  }
  if (isReadable(record) && record.ok && record.sha === main.sha) return [];
  const behind = isReadable(record) ? behindAt(record, main.sha) : [];
  // the sync line says to wake it first: a retry at the same sha would fail on it again after every tick
  if (isReadable(record) && record.sha === main.sha && isOnlyUnreachable(behind)) return [];
  let synced = 'never';
  if (record !== null) synced = isReadable(record) && record.sha !== '' ? short(record.sha) : 'unknown';
  return [step('sync', `sync in the background (base ${short(main.sha)}, synced ${synced}${behind.length === 0 ? '' : `; ${namesOf(behind, 'behind')}`})`, command)];
}

/**
 * The `sync` status line, only in the setup's own repository (tick.mjs syncFacts): running, never, ok at a sha, failed with its
 * first problem and count, not every machine at the last run's sha (each `unreachable` with what to do when ssh reached none of
 * them, else each `behind`), or a record or lock that cannot be read.
 * @param {{ sync: object | null }} tick the tick's facts
 * @returns {string | null} the line, or null outside the setup's own repository
 */
export function syncLine({ sync }) {
  if (sync === null) return null;
  if (sync.lockProblem !== null) return `sync state unknown (${clean(sync.lockProblem)})`;
  if (sync.isRunning) return 'sync running';
  const { record } = sync;
  if (record === null) return 'sync never';
  if (!isReadable(record)) return `sync record unreadable (${clean(record.unreadable)})`;
  const at = record.sha === '' ? '' : ` at ${short(record.sha)}`;
  if (record.failures > 0) return `sync failed${at}: ${firstProblem(record)} (${plural(record.failures, 'time')} since ${failedSinceText(record)})`;
  if (record.ok) return `sync ok${at}`;
  const behind = behindAt(record, record.sha);
  if (isOnlyUnreachable(behind)) return `sync incomplete${at}: ${namesOf(behind, 'unreachable')} (wake ${behind.length === 1 ? 'it' : 'them'} and turn on Remote Login, then sync)`;
  return `sync incomplete${at}: ${namesOf(behind, 'behind')}`;
}
