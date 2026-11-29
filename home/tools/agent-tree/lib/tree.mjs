// The agent tree of one session: joins the store files of its agents (one `<author>.jsonl` each) into nodes with a parent, a state,
// a history and token sums, plus a timeline of who sent what to whom.
// Exports: STATE, msOf(at), readSessionEvents(sessionDir), buildTree(sessionDir, { nowMs, session }).
// Invariants: reads the store only through store.mjs readEvents (a null there is "unreadable", never "no events", P3); no clock
// and no env (nowMs is passed in); a node's own facts come from its own file only, and parent facts (its start, a send to it, a
// notice, stop or decision about it) only from its parent's file; every index is built once, so 1000+ nodes cost one pass each;
// a store file is not in time order, so every before, after, oldest and newest compares msOf(at), never the line order.
import { readdirSync } from 'node:fs';
import { readEvents } from './store.mjs';

/** The state words of an agent. */
export const STATE = Object.freeze({
  RUNNING: 'running',
  WAITING: 'waiting',
  ASKING: 'asking',
  REPORTING: 'reporting',
  SENT_BACK: 'sent back',
  DONE: 'done',
  TAKEN_OVER: 'taken over',
  DROPPED: 'dropped',
  STOPPED: 'stopped',
  FAILED: 'failed',
});
const { RUNNING, WAITING, ASKING, REPORTING, SENT_BACK, DONE, TAKEN_OVER, DROPPED, STOPPED, FAILED } = STATE;
const TERMINAL = new Set([TAKEN_OVER, DROPPED, STOPPED, FAILED]);
const RESUMABLE = new Set([REPORTING, ASKING, SENT_BACK, DONE, WAITING]);
const SENDABLE = new Set([REPORTING, ASKING, DONE]);
const VERDICT_STATE = new Map([['accept', DONE], ['send-back', SENT_BACK], ['take-over', TAKEN_OVER], ['drop', DROPPED]]);
const ENDED = new Set([STOPPED, FAILED]);
const IMPLICIT = 'implicit';
const ACTIVE = 'active';
const IDLE = 'idle';
const MAIN = 'main';
const OWNER = 'owner';
const UNKNOWN = 'unknown';
const SYNTHETIC_MODEL = '<synthetic>';
const MS_PER_MIN = 60000;
const QUIET_MS = 3 * MS_PER_MIN;
const ACTIVE_MS = 5 * MS_PER_MIN;
const PREVIEW_CHARS = 300;
const AUTHOR_FILE = /^([A-Za-z0-9]{1,40})\.jsonl$/;
const SUM_FIELDS = ['calls', 'input', 'cacheWrite', 'cacheRead', 'output', 'lines', 'unknown', 'unparsed'];
const CALL_KINDS = new Set(['start', 'send', 'stop']);
const RESULT_KINDS = new Set(['started', 'sent', 'stopped']);
const AIMED_AT = new Map([['send', 'to'], ['notice', 'childId'], ['stop', 'childId'], ['decision', 'childId']]);
const ASKING_PREFIXES = ['questions:', 'needs-judgement:', 'contract-dispute:', 'verdict: blocked', 'partial (checkpoint:',
  'verdict: partial (checkpoint:'];
const LINE_DECORATION = /^[\s\-*`]+/;
const SAYS_NONE = /^[\s*`]*\(?none\b/; // the rest of `questions: none`, `**needs-judgement:** (none).`
const PIECE = /^piece: (\S+)/m;
const FEATURE = /^feature: (\S+)/m;
const PIECE_FEATURE = /^piece: [^\n]*\(feature ([^\s,]+),/m;
const JOB = /^job: (\S+)/m;
const PIECE_JOB = /^piece: [^\n]*job ([^\s)]+)\)/m;
const BRANCH = /^BRANCH: (\S+)/m;
const NO_ABOUT = new Map();

/** @returns {number} the ms of an ISO time, 0 when it is missing or not a time (every time compare goes through this) */
export function msOf(at) {
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : 0;
}

const byTime = (first, second) => msOf(first.at) - msOf(second.at);
const str = (value) => (value === undefined || value === null ? '' : String(value));
const field = (name) => (event) => str(event[name]);
const PREVIEWS = new Map([
  ['send', field('text')], ['receive', field('text')], ['owner', field('text')], ['report', field('text')],
  ['self', field('description')], ['start', field('description')], ['sent', field('outcome')], ['stop', field('childId')],
  ['stopped', field('ok')],
  ['started', (event) => `${str(event.childId)} ${str(event.status ?? event.error)}`.trim()],
  ['notice', (event) => `${str(event.status)}${event.interim ? ' (interim)' : ''}`],
  ['decision', (event) => `${str(event.verdict)}: ${str(event.why)}`],
]);

/** @returns {string} a short text of an event for a person (empty when the kind has none) */
const previewOf = (event) => (PREVIEWS.get(event.kind)?.(event) ?? '').slice(0, PREVIEW_CHARS);

/**
 * Reads every author file of one session.
 * @param {string} sessionDir the session's store folder (a readdir error is thrown to the caller)
 * @returns {{ files: Map<string, object[]>, unreadable: string[] }} events per author; an author whose file readEvents
 *   could not read is listed in `unreadable` and is not in `files`
 */
export function readSessionEvents(sessionDir) {
  const authors = readdirSync(sessionDir).map((name) => AUTHOR_FILE.exec(name)?.[1]).filter(Boolean).sort();
  const files = new Map();
  const unreadable = [];
  for (const author of authors) {
    const events = readEvents(sessionDir, author);
    if (events === null) unreadable.push(author);
    else files.set(author, events);
  }
  return { files, unreadable };
}

function addCounts(into, counts) {
  for (const [key, calls] of Object.entries(counts ?? {})) into.set(key, (into.get(key) ?? 0) + (Number(calls) || 0));
}

/** @returns {object} the sums of every `usage` event of one file (`models` and `efforts` as Maps) */
function usageOf(events) {
  const total = { models: new Map(), efforts: new Map(), ...Object.fromEntries(SUM_FIELDS.map((name) => [name, 0])) };
  for (const event of events.filter((one) => one.kind === 'usage')) {
    for (const name of SUM_FIELDS) total[name] += Number(event[name]) || 0;
    addCounts(total.models, event.models);
    addCounts(total.efforts, event.efforts);
  }
  return total;
}

/** @returns {string | null} the key with the most calls, `ignored` left out; null when none has a call */
function topKey(counts, ignored) {
  let best = null;
  for (const [key, calls] of counts) if (key !== ignored && calls > (counts.get(best) ?? 0)) best = key;
  return best;
}

function newestAt(events) {
  let newest = null;
  for (const { at } of events) if (typeof at === 'string' && (newest === null || msOf(at) >= msOf(newest))) newest = at;
  return newest;
}

function oldestAt(events) {
  let oldest = null;
  for (const { at } of events) if (typeof at === 'string' && (oldest === null || msOf(at) < msOf(oldest))) oldest = at;
  return oldest;
}

const matchOf = (pattern, text) => pattern.exec(text)?.[1] ?? null;

function factsOf(brief) {
  const text = brief ?? '';
  return {
    piece: matchOf(PIECE, text),
    feature: matchOf(FEATURE, text) ?? matchOf(PIECE_FEATURE, text),
    job: matchOf(JOB, text) ?? matchOf(PIECE_JOB, text),
    branch: matchOf(BRANCH, text),
  };
}

/**
 * A line that says none (`questions: none`) asks nothing, and a `needs: <agent> to <task>` line is a hand-off the boss acts on,
 * not an open question, so neither makes an agent asking.
 * @returns {boolean} true when a line of a report starts like a question or a blocker for the manager and does not say none
 */
function isAsking(text) {
  return str(text).split('\n').some((line) => {
    const head = line.replace(LINE_DECORATION, '').toLowerCase();
    const prefix = ASKING_PREFIXES.find((one) => head.startsWith(one));
    return prefix !== undefined && !SAYS_NONE.test(head.slice(prefix.length));
  });
}

function ownState(state, event) {
  if (event.kind === 'self') return RUNNING;
  if (event.kind === 'report') return isAsking(event.text) ? ASKING : REPORTING;
  return RESUMABLE.has(state) ? RUNNING : state;
}

function noticeState(state, event) {
  if (event.interim) return WAITING;
  if (event.status === 'killed') return STOPPED;
  return event.status === 'failed' ? FAILED : state;
}

function parentState(state, event) {
  switch (event.kind) {
    case 'start': return RUNNING;
    case 'notice': return noticeState(state, event);
    case 'stop': return STOPPED;
    case 'send': return SENDABLE.has(state) ? SENT_BACK : state;
    case 'decision': return VERDICT_STATE.get(event.verdict) ?? state;
    case 'report': return state === REPORTING ? DONE : state; // a decision since X's last report already left REPORTING
    default: return state;
  }
}

/** @returns {{ state: string, decision: string | null }} the state after the time-ordered items ({ event, isParent }) */
function stateOf(items) {
  let state = RUNNING;
  let verdict = null;
  let isImplicit = false;
  for (const { event, isParent } of items) {
    if (isParent && event.kind === 'decision') verdict = event.verdict;
    if (TERMINAL.has(state)) continue;
    const next = isParent ? parentState(state, event) : ownState(state, event);
    if (isParent && event.kind === 'report' && next !== state) isImplicit = true;
    state = next;
  }
  return { state, decision: verdict ?? (isImplicit && state === DONE ? IMPLICIT : null) };
}

/** @returns {boolean} true when an own start, send or stop has no own started, sent or stopped of the same toolUseId */
function hasPendingCall(own) {
  const answered = new Set(own.filter((event) => RESULT_KINDS.has(event.kind)).map((event) => event.toolUseId));
  return own.some((event) => CALL_KINDS.has(event.kind) && !answered.has(event.toolUseId));
}

/** @returns {number | null} the whole minutes a running agent has been quiet (nothing recorded, no call waiting), else null */
function quietMinOf(state, own, lastAt, nowMs) {
  const quietMs = nowMs - msOf(lastAt);
  if (state !== RUNNING || lastAt === null || quietMs <= QUIET_MS || hasPendingCall(own)) return null;
  return Math.floor(quietMs / MS_PER_MIN);
}

function aboutKey(event) {
  if (event.kind === 'start') return `tool:${event.toolUseId}`;
  if (event.kind === 'report') return 'reports';
  return AIMED_AT.has(event.kind) ? `child:${event[AIMED_AT.get(event.kind)]}` : null;
}

/** @returns {Map<string, object[]>} one author's events that can say something about a child, by call, child or `reports` */
function aboutIndexOf(events) {
  const index = new Map();
  for (const event of events) {
    const key = aboutKey(event);
    if (key !== null) index.set(key, [...(index.get(key) ?? []), event]);
  }
  return index;
}

/** @returns {object[]} the parent's events about node `author` (its start, sends, notices, stops, decisions) and its reports */
function aboutOf(index, self, author) {
  const byCall = typeof self.toolUseId === 'string' ? index.get(`tool:${self.toolUseId}`) ?? [] : [];
  return [...byCall, ...(index.get(`child:${author}`) ?? []), ...(index.get('reports') ?? [])];
}

const pairKey = (author, toolUseId) => `${author}\0${toolUseId}`;

function indexCalls(author, events, ctx) {
  for (const event of events) {
    if (typeof event.toolUseId !== 'string') continue;
    if (event.kind === 'start' && !ctx.startOwner.has(event.toolUseId)) ctx.startOwner.set(event.toolUseId, author);
    if (event.kind === 'started' && event.childId) ctx.startedChild.set(pairKey(author, event.toolUseId), event.childId);
  }
}

/** @returns {object} every index the nodes and the timeline need, each built in one pass over the files */
function contextOf(readFiles) {
  const files = new Map([[MAIN, []], ...readFiles]);
  const ctx = { files, own: new Map(), usage: new Map(), selfOf: new Map(), about: new Map(), byToolUse: new Map(),
    startOwner: new Map(), startedChild: new Map() };
  for (const [author, events] of files) {
    ctx.own.set(author, events.filter((event) => event.kind !== 'usage'));
    ctx.usage.set(author, usageOf(events));
    ctx.about.set(author, aboutIndexOf(events));
    const self = events.find((event) => event.kind === 'self');
    if (self !== undefined) ctx.selfOf.set(author, self);
    if (typeof self?.toolUseId === 'string') ctx.byToolUse.set(self.toolUseId, author);
    indexCalls(author, events, ctx);
  }
  return ctx;
}

/** @returns {{ parentId: string, parentUnknown: boolean }} the join rule: parentAgentId, else main at spawnDepth 1, else the start call */
function parentOf(author, ctx) {
  const self = ctx.selfOf.get(author) ?? {};
  let parent = ctx.startOwner.get(self.toolUseId) ?? null;
  if (self.spawnDepth === 1) parent = MAIN;
  if (ctx.files.has(self.parentAgentId)) parent = self.parentAgentId;
  if (parent === null || parent === author) return { parentId: MAIN, parentUnknown: true };
  return { parentId: parent, parentUnknown: false };
}

function mergeItems(own, about) {
  const items = [...about.map((event) => ({ event, isParent: true })), ...own.map((event) => ({ event, isParent: false }))];
  return items.sort((first, second) => byTime(first.event, second.event));
}

function historyOf(items) {
  return items.filter(({ event, isParent }) => !(isParent && event.kind === 'report'))
    .map(({ event }) => ({ at: event.at ?? null, kind: event.kind, text: previewOf(event) }));
}

/** @returns {object} the fields root and nodes share, read from one author's own file (`start`: the parent's start, or null) */
function statsOf(author, ctx, start) {
  const usage = ctx.usage.get(author);
  const self = ctx.selfOf.get(author) ?? {};
  return {
    model: topKey(usage.models, SYNTHETIC_MODEL) ?? self.model ?? start?.model ?? null,
    effort: topKey(usage.efforts, UNKNOWN) ?? self.effort ?? start?.effort ?? null,
    lastAt: newestAt(ctx.files.get(author)),
    rounds: ctx.own.get(author).filter((event) => event.kind === 'report').length,
    tokens: { input: usage.input, cacheWrite: usage.cacheWrite, cacheRead: usage.cacheRead, output: usage.output },
    calls: usage.calls,
  };
}

function nodeOf(author, ctx, nowMs) {
  const own = ctx.own.get(author);
  const self = ctx.selfOf.get(author) ?? {};
  const { parentId, parentUnknown } = parentOf(author, ctx);
  const about = parentUnknown ? [] : aboutOf(ctx.about.get(parentId) ?? NO_ABOUT, self, author);
  const start = about.find((event) => event.kind === 'start') ?? null;
  const items = mergeItems(own, about);
  const { state, decision } = stateOf(items);
  const stats = statsOf(author, ctx, start);
  const brief = self.brief ?? start?.brief ?? null;
  return {
    id: author, type: self.agentType ?? start?.childType ?? UNKNOWN, description: start?.description ?? self.description ?? '',
    depth: 0, parentId, parentUnknown, children: [], ...stats, brief, facts: factsOf(brief),
    startedAt: start?.at ?? self.at ?? oldestAt(ctx.files.get(author)),
    state, quietMin: quietMinOf(state, own, stats.lastAt, nowMs), decision, movedFrom: null, history: historyOf(items),
  };
}

function rootOf(session, nowMs, ctx) {
  const stats = statsOf(MAIN, ctx, null);
  const isActive = nowMs - msOf(stats.lastAt) < ACTIVE_MS;
  return {
    id: MAIN, type: 'boss', description: session, depth: 0, parentId: null, parentUnknown: false, children: [], ...stats,
    brief: null, facts: factsOf(null), startedAt: ctx.selfOf.get(MAIN)?.at ?? null, state: isActive ? ACTIVE : IDLE, quietMin: null,
    decision: null, movedFrom: null, history: historyOf(mergeItems(ctx.own.get(MAIN), [])),
  };
}

const byStart = (first, second) => msOf(first.startedAt) - msOf(second.startedAt) || (first.id < second.id ? -1 : 1);

/** Sets depth and children of every node reached from the root; @returns {object[]} the nodes depth-first, children by start */
function arrange(root, byId) {
  const childrenOf = new Map();
  for (const node of byId.values()) childrenOf.set(node.parentId, [...(childrenOf.get(node.parentId) ?? []), node]);
  const ordered = [];
  const visit = (node, depth) => {
    const kids = (childrenOf.get(node.id) ?? []).sort(byStart);
    Object.assign(node, { depth, children: kids.map((kid) => kid.id) });
    for (const kid of kids) {
      ordered.push(kid);
      visit(kid, depth + 1);
    }
  };
  visit(root, 0);
  return ordered;
}

/** Sets `movedFrom`: the newest earlier node of the same piece that was stopped or failed. */
function setMovedFrom(nodes) {
  const byPiece = new Map();
  for (const node of nodes) if (node.facts.piece !== null) byPiece.set(node.facts.piece, [...(byPiece.get(node.facts.piece) ?? []), node]);
  for (const group of byPiece.values()) {
    for (const node of group) {
      const earlier = group.filter((other) => ENDED.has(other.state) && msOf(other.startedAt) < msOf(node.startedAt));
      node.movedFrom = earlier.sort(byStart).at(-1)?.id ?? null;
    }
  }
}

const item = (event, kind, from, to) => ({ at: event.at ?? null, kind, from, to, text: previewOf(event) });
// A node whose parent is unknown sits under main only as a fallback: it is nobody's child and has no known parent here.
const isChildOf = (author, childId, ctx) => {
  const child = ctx.nodes.get(childId);
  return child !== undefined && !child.parentUnknown && child.parentId === author;
};
const upOf = (author, ctx) => {
  if (author === MAIN) return OWNER;
  const node = ctx.nodes.get(author);
  return node.parentUnknown ? null : node.parentId;
};

/** @returns {object | null} the newest event at or before `ms` (store files are not in time order; a tie keeps the later line) */
function newestUpTo(events, ms) {
  let newest = null;
  for (const event of events) if (msOf(event.at) <= ms && (newest === null || msOf(event.at) >= msOf(newest.at))) newest = event;
  return newest;
}

function sendItem(author, event, ctx) {
  if (!isChildOf(author, event.to, ctx)) {
    const up = upOf(author, ctx);
    return item(event, up !== null && event.to === up ? 'up' : 'side', author, event.to);
  }
  const last = newestUpTo(ctx.own.get(event.to), msOf(event.at));
  return item(event, last?.kind === 'report' ? 'back' : 'down', author, event.to);
}

const ITEM_BUILDERS = new Map([
  ['start', (author, event, ctx) => item(event, 'down', author,
    ctx.byToolUse.get(event.toolUseId) ?? ctx.startedChild.get(pairKey(author, event.toolUseId)) ?? null)],
  ['send', sendItem],
  ['report', (author, event, ctx) => item(event, 'up', author, upOf(author, ctx))],
  ['notice', (author, event) => item(event, 'up', event.childId, author)],
  ['owner', (author, event) => item(event, OWNER, OWNER, author)],
  ['stop', (author, event) => item(event, 'stop', author, event.childId)],
  ['decision', (author, event, ctx) => item(event, isChildOf(author, event.childId, ctx) ? 'decision' : 'side', author, event.childId)],
  ['receive', (author, event, ctx) => (event.from === MAIN || ctx.files.has(event.from) ? null : item(event, 'side', event.from, author))],
]);

/** @returns {object[]} the timeline items of one author's events in time order, each with the owner message or notice that caused it */
function itemsOf(author, events, ctx) {
  const items = [];
  let cause = null;
  for (const event of [...events].sort(byTime)) {
    const built = ITEM_BUILDERS.get(event.kind)?.(author, event, ctx) ?? null;
    if (built === null) continue;
    const isCause = event.kind === 'owner' || event.kind === 'notice';
    items.push({ ...built, cause: isCause ? null : cause, id: event.id });
    if (isCause) cause = event.id;
    else if (event.kind === 'report') cause = null;
  }
  return items;
}

function countsOf(ctx, nodes) {
  const counts = { agents: nodes.length, events: 0, lines: 0, unknown: 0, unparsed: 0, states: {} };
  for (const [author, events] of ctx.files) {
    const { lines, unknown, unparsed } = ctx.usage.get(author);
    Object.assign(counts, { events: counts.events + events.length, lines: counts.lines + lines, unknown: counts.unknown + unknown,
      unparsed: counts.unparsed + unparsed });
  }
  for (const { state } of nodes) counts.states[state] = (counts.states[state] ?? 0) + 1;
  return counts;
}

/**
 * Builds the tree of one session from its store files.
 * @param {string} sessionDir the session's store folder (a readdir error is thrown to the caller)
 * @param {{ nowMs: number, session: string }} options now (epoch ms) and the session id shown on the root
 * @returns {{ root: object, nodes: object[], timeline: object[], counts: object, unreadable: string[] }} the `main` root; every
 *   agent node depth-first (children by start time, then id); the timeline oldest first; sums; the authors that could not be read
 */
export function buildTree(sessionDir, { nowMs, session }) {
  const { files, unreadable } = readSessionEvents(sessionDir);
  const ctx = contextOf(files);
  const byId = new Map();
  for (const author of files.keys()) if (author !== MAIN) byId.set(author, nodeOf(author, ctx, nowMs));
  const root = rootOf(session, nowMs, ctx);
  const nodes = arrange(root, byId);
  setMovedFrom(nodes);
  const timelineCtx = { ...ctx, nodes: byId };
  const timeline = [...ctx.files].flatMap(([author, events]) => itemsOf(author, events, timelineCtx)).sort(byTime);
  return { root, nodes, timeline, counts: countsOf(ctx, nodes), unreadable };
}
