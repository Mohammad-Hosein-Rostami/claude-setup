// Purpose: the queue side of `board tick` (plan-core-best cb-hold-1): which waiting pieces of every job the tick reads can start
//   now and what keeps each other one back, the overlaps among lanes and pieces, the strays among the lanes' files, and the
//   `queue` line.
// Exports: queuesOf({ works, lanes, entries, clashed }) -> { queues, overlaps }, straysOf(lanes, pieces), queueLine(queue).
// Invariants: a piece is startable only when its `after` pieces have landed, each branch of its `waits` has a land in the ledger,
//   no plan names its branch twice (clash) and no lane shares a file with it: what `board start` accepts now. No startable piece is
//   demoted for sharing a file with another one: each lists the others it shares a file with (`shares`), and the boss picks (ADR
//   0056); once it starts one, `board start` refuses the other (a lane then touches its files). Pure: the lanes and
//   ledger entries come from tick.mjs. A fix piece whose run moved up (tick.mjs) sits at the end of its job's queue as `moved up
//   (lex plans it)`, never startable, in no overlap.
import { cleanText } from './clean-text.mjs';
import { pieceBranch } from './tick-features.mjs';

// cleanText reads only `ascii` from a look: these lines keep non-ASCII names as they are and carry no colour
const PLAIN_LOOK = { ascii: false };
const MOVED_STATE = 'moved up (lex plans it)';

const clean = (text) => cleanText(text, PLAIN_LOOK);
const sharedFiles = (first, second) => first.filter((path) => second.includes(path));

/**
 * `overlap` pairs: two lanes sharing a file, or a waiting piece (after-steps and waits landed) whose declared files touch a lane
 * (isPiece, with the piece's `job`: two plans may reuse a piece id).
 */
function overlapsOf(lanes, candidates) {
  const pairs = lanes.flatMap((lane, at) => lanes.slice(at + 1).map((other) => ({ first: lane.branch, second: other.branch, files: sharedFiles(lane.files, other.files), isPiece: false })));
  const touches = candidates.flatMap((piece) => lanes.map((lane) => ({ first: piece.id, job: piece.job, second: lane.branch, files: sharedFiles(piece.files, lane.files), isPiece: true })));
  return [...pairs, ...touches].filter((pair) => pair.files.length > 0);
}

/**
 * One waiting piece in its job's queue: the branch it names (null for `lane/<id>`), its files, the pieces it is after, the
 * branches it waits on that have not landed, the lanes its files touch, whether another plan names its
 * branch too (isClash), whether it can start now, and the startable pieces it shares a file with (`shares`, filled by markShared).
 */
function queueEntry(piece, { overlaps, clashed }) {
  const touched = overlaps.filter((pair) => pair.isPiece && pair.job === piece.job && pair.first === piece.id).map((pair) => pair.second);
  const isClash = clashed.has(pieceBranch(piece));
  const isStartable = piece.after.length === 0 && piece.waits.length === 0 && touched.length === 0 && !isClash;
  return { id: piece.id, branch: piece.branch, files: piece.files, after: piece.after, waits: piece.waits, overlaps: touched, isClash, isStartable, shares: [], isMoved: false };
}

/** A fix piece whose run moved up, in its job's queue: never startable, no files, so it overlaps nothing. */
const movedEntry = (id) => ({ id, branch: null, files: [], after: [], waits: [], overlaps: [], isClash: false, isStartable: false, shares: [], isMoved: true });

/**
 * Gives every startable piece the ids of the other startable pieces it shares a file with (`shares`, in queue order across every
 * job), and none is demoted. Every two startable pieces that share a file are an `overlap` pair (isPiece; plan-core-best C1).
 */
function markShared(queues) {
  const startable = queues.flat().filter((piece) => piece.isStartable);
  const sharesOf = (piece) => startable.filter((other) => other !== piece && sharedFiles(other.files, piece.files).length > 0).map((other) => other.id);
  const pairs = startable.flatMap((piece, at) => startable.slice(0, at).map((earlier) => ({ first: earlier.id, second: piece.id, files: sharedFiles(earlier.files, piece.files), isPiece: true })))
    .filter((pair) => pair.files.length > 0);
  return { queues: queues.map((queue) => queue.map((piece) => (piece.isStartable ? { ...piece, shares: sharesOf(piece) } : piece))), pairs };
}

/**
 * Every job's queue and the overlaps of the tick.
 * @param {object} facts the tick's facts
 * @param {{ plan: object, work: { waiting: object[], moved: string[] } }[]} facts.works each plan with its planState, in the list's order
 * @param {{ branch: string, files: string[] }[]} facts.lanes the lanes in flight, with the declared files of their pieces
 * @param {{ branch: string }[]} facts.entries the whole land ledger: a `waits` branch counts once it has a land there
 * @param {Set<string>} facts.clashed the branches two plans both name
 * @returns {{ queues: object[][], overlaps: object[] }} one queue per work (queueEntry's fields, `shares` included; the moved fixes last, `isMoved`),
 *   and the lane pairs, the pieces that touch a lane and the startable pieces that share a file
 */
export function queuesOf({ works, lanes, entries, clashed }) {
  const landedBranches = new Set(entries.map(({ branch }) => branch));
  const waiting = works.map(({ plan, work }) => work.waiting.map((piece) => ({ ...piece, job: plan.job, waits: (piece.waits ?? []).filter((branch) => !landedBranches.has(branch)) })));
  const candidates = waiting.flat().filter((piece) => piece.after.length === 0 && piece.waits.length === 0);
  const laneOverlaps = overlapsOf(lanes, candidates);
  const { queues, pairs } = markShared(waiting.map((pieces) => pieces.map((piece) => queueEntry(piece, { overlaps: laneOverlaps, clashed }))));
  return { queues: queues.map((queue, at) => [...queue, ...works[at].work.moved.map(movedEntry)]), overlaps: [...laneOverlaps, ...pairs] };
}

/** `stray` lanes: a lane of a plan piece (of any job) that changed files the piece does not declare. */
export function straysOf(lanes, pieces) {
  return lanes.flatMap((lane) => {
    const piece = pieces.find((entry) => pieceBranch(entry) === lane.branch);
    const files = piece === undefined ? [] : lane.files.filter((path) => !piece.files.includes(path));
    return files.length === 0 ? [] : [{ branch: lane.branch, files }];
  });
}

/** Why a waiting piece can or cannot start: `startable`, else every blocker it has, joined by `; `. */
function pieceState(piece) {
  if (piece.isMoved) return MOVED_STATE;
  if (piece.isStartable) return piece.shares.length > 0 ? `startable, shares files with ${piece.shares.map(clean).join(', ')}` : 'startable';
  return [
    piece.isClash ? 'clash' : '',
    piece.after.length > 0 ? `after ${piece.after.join(', ')}` : '',
    piece.waits.length > 0 ? `waits ${piece.waits.map(clean).join(', ')}` : '',
    piece.overlaps.length > 0 ? `overlaps ${piece.overlaps.map(clean).join(', ')}` : '',
  ].filter((text) => text !== '').join('; ');
}

/** The `queue` line of one job: each waiting piece and its state, or `queue empty`. */
export function queueLine(queue) {
  return queue.length === 0 ? 'queue empty' : `queue ${queue.map((piece) => `${piece.id} ${pieceState(piece)}`).join(' | ')}`;
}
