// The agent page: polls /api/tree (2 s) and /api/sessions (10 s), each after the last answer or failure, and draws the filter
// bar, the tree, the panel of the selected agent, the timeline (newest first) and the footer. Read-only. Every server text and
// every saved filter goes in by textContent; saved filters are checked before use. An answer equal to the last one is not drawn
// again; a redraw keeps the selection, collapsed rows, scroll and focus, and filters the tree in one pass. The state words, the
// badges, the legend and the state filter all come from STATES. The filter controls are never redrawn, so typing keeps focus.
'use strict';

const TREE_MS = 2000;
const SESSIONS_MS = 10000;
const BIG_TREE = 200; // over this many agents every main agent starts collapsed, unless a filter is on
const ID_CHARS = 8;
const TOKENS_PER_K = 1000;
const KB = 1024;
const HOUR_MS = 3600000;
const AGE_STEPS = [[60, 's', 1], [3600, 'min', 60], [86400, 'h', 3600], [Infinity, 'd', 86400]]; // [below s, unit, s per unit]
const LIVE = new Set(['running', 'waiting', 'asking', 'reporting', 'sent back']);
const STATES = new Map([ // state word -> its label and meaning, in legend and filter order
  ['running', { label: 'working', meaning: 'It is working now. Shown as "quiet N min" when it has had no record for over 3 '
    + 'minutes and waits on no call of its own.' }],
  ['waiting', { label: 'waiting', meaning: 'Its turn ended while its helpers or a background command still run.' }],
  ['asking', { label: 'needs an answer', meaning: 'Its last report asks a question or needs a decision from its manager or '
    + 'the owner.' }],
  ['reporting', { label: 'reported', meaning: 'It reported; its manager has not decided yet.' }],
  ['sent back', { label: 'sent back', meaning: 'Its manager sent it back to work after its report.' }],
  ['done', { label: 'accepted', meaning: 'Its manager accepted it, or went on without a decision.' }],
  ['taken over', { label: 'taken over', meaning: 'Its manager took the work over.' }],
  ['dropped', { label: 'dropped', meaning: 'Its manager dropped it.' }],
  ['stopped', { label: 'stopped', meaning: 'Its manager stopped it.' }],
  ['failed', { label: 'failed', meaning: 'It failed.' }],
  ['stale', { label: 'stale', meaning: 'No record for over 3 hours while not finished, so it most likely ended without a final '
    + 'record (an older session, a closed terminal). Never counted as live.' }],
  ['active', { label: 'active', meaning: 'The boss: it has a record in the last 5 minutes.' }],
  ['idle', { label: 'idle', meaning: 'The boss: no record in the last 5 minutes.' }],
]);
const BOSS_STATES = new Set(['active', 'idle']); // only the root has them, and the root is always shown: not a filter option
const LOOK = new Map([['running', 'run'], ['active', 'run'], ['waiting', 'wait'], ['reporting', 'wait'], ['sent back', 'wait'],
  ['asking', 'ask'], ['done', 'done'], ['failed', 'bad'], ['stale', 'stale']]); // any other state word is drawn grey
const NAMED = new Map([['main', 'boss'], ['owner', 'owner']]);
const MAIN_TYPES = ['lex', 'dev', 'tess', 'max']; // listed first in the type filter
const ANY = 'any';
const STATE_CHOICES = [[ANY, 'Any state'], ['live', 'Live now'],
  ...[...STATES].filter(([state]) => !BOSS_STATES.has(state)).map(([state, { label }]) => [state, label])];
const TIME_CHOICES = [[ANY, 'Any time'], ['hour', 'Last hour'], ['day', 'Last 24 hours'], ['week', 'Last 7 days']];
const TIME_MS = new Map([['hour', HOUR_MS], ['day', 24 * HOUR_MS], ['week', 7 * 24 * HOUR_MS]]);
const NO_FILTERS = { state: ANY, type: ANY, model: ANY, text: '', time: ANY };
const FILTERS_KEY = 'agent-page.filters';
const SCROLLERS = ['tree', 'panel-brief', 'panel-history', 'timeline'];
const START_COMMAND = 'node ~/.claude/tools/agent-page/agent-page.mjs';
const TIME = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };
const CLOCK = new Intl.DateTimeFormat(undefined, TIME);
const DATE_CLOCK = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', ...TIME });
const START = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' });

const view = { session: null, tree: null, byId: new Map(), store: null, treeText: '', sessionsText: '', lastUpdate: null,
  filters: { ...NO_FILTERS }, scope: 'all', picks: new Map(), opens: new Map(), problems: { tree: null, sessions: null } };
const byId = (id) => document.getElementById(id);
/** msOf: the ms of an ISO time, null when it is missing or not a time; ofTime(make): a time text maker that shows it as `?` */
const msOf = (at) => (typeof at === 'string' && Number.isFinite(Date.parse(at)) ? Date.parse(at) : null);
const ofTime = (make) => (at) => (msOf(at) === null ? '?' : make(msOf(at)));
const timeText = ofTime((ms) => (new Date(ms).toDateString() === new Date().toDateString() ? CLOCK : DATE_CLOCK).format(ms));
const startText = ofTime((ms) => START.format(ms));
const ageText = ofTime((ms) => {
  const seconds = Math.max(0, (Date.now() - ms) / 1000);
  const [, unit, size] = AGE_STEPS.find(([below]) => seconds < below);
  return `${Math.floor(seconds / size)} ${unit} ago`;
});
const sizeText = (bytes) => (bytes < KB * KB ? `${(bytes / KB).toFixed(1)} KB` : `${(bytes / KB / KB).toFixed(1)} MB`);
const tokensK = ({ input, cacheWrite, output }) => Math.round((input + cacheWrite + output) / TOKENS_PER_K); // no cache reads
const lookOf = (node) => (node.stale ? 'stale' : node.quietMin !== null ? 'run' : LOOK.get(node.state) ?? 'quiet');
const isLive = (node) => !node.stale && (LIVE.has(node.state) || node.quietMin !== null);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const pickOf = () => view.picks.get(view.session) ?? null;
const opensOf = () => view.opens.get(view.session) ?? view.opens.set(view.session, new Map()).get(view.session);
const isOpen = (node, ctx) => opensOf().get(node.id) ?? !(ctx.total > BIG_TREE && node.depth === 1 && !ctx.filtering);
const current = () => (view.tree !== null && view.tree.session === view.session ? view.tree : null);
const sessionOf = () => view.store?.sessions.find((entry) => entry.session === view.session) ?? null;
const idsOf = (tree) => new Map([tree.root, ...tree.nodes].map((node) => [node.id, node]));
const detailOf = (tree) => (tree !== null && tree.selected?.id === pickOf() ? tree.selected : null);
const withParent = (text, node) => `${text}${node.parentUnknown ? ' (parent unknown)' : ''}`;
/** @returns {string} what an agent works on; the boss's is the session's first prompt, never the session id the tree names */
const descriptionOf = (node) => (node.depth === 0 ? sessionOf()?.prompt ?? 'this session' : withParent(node.description, node));
/** @returns {string} an id as people read it: `main` is the boss, an agent is its type and the first 8 chars of its id */
const labelOf = (id) => NAMED.get(id)
  ?? (typeof id === 'string' ? `${view.byId.get(id)?.type ?? 'agent'} ${id.slice(0, ID_CHARS)}` : '?');

const el = (tag, className = '', text = null) => Object.assign(document.createElement(tag), className ? { className } : {},
  text === null ? {} : { textContent: text });
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; }; // equal: left alone, scroll stays
const showNote = (id, shown, total) => Object.assign(byId(id),
  { hidden: total <= shown, textContent: `showing the newest ${shown} of ${total}` });
const refreshAges = () => document.querySelectorAll('[data-at]').forEach((age) => setText(age, ageText(age.dataset.at)));
function buttonOf(act, id, attributes, text = null) {
  const button = Object.assign(el('button', act, text), { type: 'button' });
  Object.assign(button.dataset, { act, id });
  for (const [name, value] of Object.entries(attributes)) button.setAttribute(name, value);
  return button;
}
/** Sets a select's options in place, so an open list stays open, then its value; options are [value, text] pairs. */
function fillSelect(select, options, value) {
  options.forEach(([optionValue, text], index) => {
    const option = select.options[index] ?? select.appendChild(el('option'));
    if (option.value !== optionValue) option.value = optionValue;
    setText(option, text);
  });
  while (select.options.length > options.length) select.lastElementChild.remove();
  select.value = value;
}

/** @returns {HTMLSpanElement} the state badge: its label (stale wins over quiet), its meaning as its title */
function badgeOf(node) {
  const { label, meaning } = STATES.get(node.state) ?? { label: String(node.state), meaning: '' };
  const [text, title] = node.stale ? ['stale', `${STATES.get('stale').meaning} Last state: ${label}.`]
    : [node.quietMin === null ? label : `quiet ${node.quietMin} min`, meaning];
  return Object.assign(el('span', `badge look-${lookOf(node)}`, text), title ? { title } : {});
}

/** @returns {HTMLElement[]} the parts of an agent's line: its state badge, type, description, and model, reports, tokens, age */
function summaryOf(node) {
  const age = el('span', 'age', ageText(node.lastAt));
  age.dataset.at = node.lastAt ?? '';
  const tokens = Object.assign(el('span', 'tokens', `${tokensK(node.tokens)}k tokens`),
    { title: 'input, cache writes and output; cache reads are left out' });
  const meta = el('span', 'meta', `${node.model ?? '?'} · ${node.effort ?? '?'} effort · ${plural(node.rounds, 'report')} · `);
  meta.append(tokens, ' · ', age);
  return [badgeOf(node), el('span', 'type', node.type), el('span', 'description', descriptionOf(node)), meta];
}

/** @returns {function} true when a node passes every filter */
function matcherOf({ state, type, model, text, time }) {
  const needle = text.trim().toLowerCase();
  const since = Date.now() - (TIME_MS.get(time) ?? Infinity);
  const stateOk = (node) => state === ANY || (state === 'live' ? isLive(node)
    : state === 'stale' ? node.stale : !node.stale && node.state === state);
  const textOk = (node) => needle === '' || [node.description, node.type, node.id]
    .some((value) => typeof value === 'string' && value.toLowerCase().includes(needle));
  return (node) => stateOk(node) && (type === ANY || node.type === type) && (model === ANY || node.model === model)
    && textOk(node) && (time === ANY || (msOf(node.lastAt) ?? -Infinity) >= since);
}

/** @returns {{shown: Set<string>, matched: number}} the root, each match and each match's ancestors; the match count */
function shownOf(tree, filters) {
  const matches = matcherOf(filters);
  const shown = new Set([tree.root.id]);
  let matched = 0;
  for (const node of [...tree.nodes].reverse()) { // depth-first order reversed: every child comes before its parent
    const hit = matches(node);
    if (hit) matched += 1;
    if (hit || node.children.some((kid) => shown.has(kid))) shown.add(node.id);
  }
  return { shown, matched };
}

/** @returns {HTMLLIElement} a node's row (a disclosure button when it has shown children, a select button), then its children */
function branchOf(node, ctx) {
  const kids = node.children.filter((id) => ctx.shown.has(id));
  const open = kids.length > 0 && isOpen(node, ctx);
  const item = el('li', 'node');
  const row = item.appendChild(el('div', 'row'));
  row.style.setProperty('--depth', String(node.depth));
  const pick = buttonOf('pick', node.id, pickOf() === node.id ? { 'aria-current': 'true' } : {});
  pick.append(...summaryOf(node));
  const toggle = kids.length === 0 ? el('span', 'gap')
    : buttonOf('toggle', node.id, { 'aria-expanded': String(open), 'aria-label': `Helpers of ${labelOf(node.id)}` }, '▸');
  row.append(toggle, pick);
  if (!open) return item;
  const list = item.appendChild(el('ul', 'branch'));
  for (const id of kids) list.append(branchOf(view.byId.get(id), ctx));
  return item;
}

function renderTree(tree, filters) {
  const top = el('ul', 'branch');
  const { shown, matched } = shownOf(tree, filters);
  const filtering = Object.keys(NO_FILTERS).some((key) => filters[key].trim() !== NO_FILTERS[key]);
  top.append(branchOf(tree.root, { shown, total: tree.nodes.length, filtering }));
  setText(byId('filter-count'), `Showing ${matched} of ${plural(tree.nodes.length, 'agent')}`);
  if (tree.nodes.length === 0) top.append(el('li', 'muted none', 'No agents in this session yet.'));
  else if (matched === 0) {
    const none = el('li', 'muted none', 'No agent matches these filters. ');
    none.append(buttonOf('clear', '', {}, 'Clear filters'));
    top.append(none);
  }
  byId('tree').replaceChildren(top);
}

/** @returns {{types: string[], models: string[]}} the agent types (lex, dev, tess, max first) and models in the tree, no root */
function choicesOf(nodes) {
  const types = new Set(nodes.map((node) => node.type).filter((type) => typeof type === 'string'));
  const models = new Set(nodes.map((node) => node.model).filter((model) => typeof model === 'string'));
  const rest = [...types].filter((type) => !MAIN_TYPES.includes(type)).sort();
  return { types: [...MAIN_TYPES.filter((type) => types.has(type)), ...rest], models: [...models].sort() };
}

/** Fills the type and model filters from the tree. @returns {object} the filters in use (a type or model not in it: any) */
function renderFilters(tree) {
  const { types, models } = choicesOf(tree?.nodes ?? []);
  const type = types.includes(view.filters.type) ? view.filters.type : ANY;
  const model = models.includes(view.filters.model) ? view.filters.model : ANY;
  fillSelect(byId('filter-type'), [[ANY, 'Any type'], ...types.map((one) => [one, one])], type);
  fillSelect(byId('filter-model'), [[ANY, 'Any model'], ...models.map((one) => [one, one])], model);
  byId('filter-count').hidden = tree === null;
  return { ...view.filters, type, model };
}

function factsOf(node) {
  const { input, cacheWrite, cacheRead, output } = node.tokens;
  const parent = node.parentId === null ? 'none' : withParent(labelOf(node.parentId), node);
  return [['Id', node.id], ['Parent', parent], ['Model', node.model ?? '?'], ['Effort', node.effort ?? '?'],
    ['Tokens', `${tokensK(node.tokens)}k: input ${input}, cache write ${cacheWrite}, output ${output}, cache read ${cacheRead}`],
    ['Reports', String(node.rounds)], ['Started', timeText(node.startedAt)], ['Decision', node.decision ?? 'none'],
    ['Moved from', node.movedFrom === null ? 'none' : labelOf(node.movedFrom)], ['Piece', node.facts.piece ?? 'none'],
    ['Feature', node.facts.feature ?? 'none'], ['Job', node.facts.job ?? 'none'], ['Branch', node.facts.branch ?? 'none']];
}

/** @returns {DocumentFragment} one list item per entry, newest first, or one item with the empty text */
function itemsOf(entries, withRoute, emptyText) {
  const fragment = document.createDocumentFragment();
  for (const entry of [...entries].reverse()) {
    const item = el('li', 'event');
    item.append(el('span', 'when', timeText(entry.at)), el('span', 'kind', entry.kind));
    if (withRoute) item.append(el('span', 'route', `${labelOf(entry.from)} -> ${labelOf(entry.to)}`));
    item.append(el('p', 'text', entry.text ?? ''));
    fragment.append(item);
  }
  if (entries.length === 0) fragment.append(el('li', 'muted', emptyText));
  return fragment;
}

function renderPanel(tree) {
  const pick = pickOf();
  const detail = detailOf(tree);
  const missing = tree !== null && pick !== null && !view.byId.has(pick);
  setText(byId('panel-empty'), pick === null ? 'Select an agent to see its brief and history.'
    : missing ? 'That agent is not in this session. Select another one.' : 'Loading its brief and history.');
  byId('panel-empty').hidden = detail !== null;
  byId('panel-body').hidden = detail === null;
  if (detail === null) return;
  byId('panel-head').replaceChildren(...summaryOf(detail));
  byId('panel-facts').replaceChildren(...factsOf(detail).flatMap(([term, value]) => [el('dt', '', term), el('dd', '', value)]));
  setText(byId('panel-brief'), detail.brief ?? 'No brief.');
  showNote('history-note', detail.history.length, detail.historyTotal);
  byId('panel-history').replaceChildren(itemsOf(detail.history, false, 'No history yet.'));
}
function renderTimeline(tree) {
  const source = view.scope === 'all' ? tree : detailOf(tree);
  const waiting = tree !== null && pickOf() === null ? 'Select an agent to see its messages.' : 'Loading the timeline.';
  showNote('timeline-note', source?.timeline.length ?? 0, source?.timelineTotal ?? 0);
  const items = source === null ? el('li', 'muted', waiting) : itemsOf(source.timeline, true, 'No messages yet.');
  byId('timeline').replaceChildren(items);
}
function renderFooter(tree) {
  const sync = view.store?.lastSync;
  const synced = view.store === null ? '?' : sync === null || sync === undefined ? 'none yet' : sync.unreadable ? 'unreadable'
    : `${timeText(sync.at)} ${sync.ok ? 'ok' : sync.problem ?? 'failed'}`;
  setText(byId('store-size'), `Store size: ${view.store === null ? '?' : sizeText(view.store.storeBytes)}`);
  setText(byId('last-sync'), `Last sync: ${synced}`);
  const counts = tree === null ? '?' : `${tree.counts.unknown} of ${tree.counts.lines} lines in this session`;
  setText(byId('unknown'), `Unknown records: ${counts}`);
  const unreadable = tree?.unreadable ?? [];
  byId('unreadable').hidden = unreadable.length === 0;
  setText(byId('unreadable'), `Unreadable store files: ${unreadable.map(labelOf).join(', ')}`);
}

/** Draws the views again, then puts back the scroll of each scrolled part and the focus on the control of the same node. */
function redraw() {
  const tops = SCROLLERS.map((id) => byId(id).scrollTop);
  const { act, id } = document.activeElement?.dataset ?? {};
  const tree = current();
  byId('views').hidden = view.session === null;
  const filters = renderFilters(tree);
  if (tree !== null) renderTree(tree, filters);
  else byId('tree').replaceChildren(el('p', 'muted', view.problems.tree ? 'No tree to show.' : 'Loading the agent tree.'));
  renderPanel(tree);
  renderTimeline(tree);
  renderFooter(tree);
  SCROLLERS.forEach((scroller, index) => { byId(scroller).scrollTop = tops[index]; });
  if (act && id) document.querySelector(`[data-act="${act}"][data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}

/** @returns {string} a session as people read it: live mark, folder, start time and first prompt */
function sessionText({ project, cwd, active, firstAt, prompt }) {
  const place = cwd?.split(/[\\/]/).filter(Boolean).at(-1) ?? project; // the folder's last part, else the project key
  return `${active ? 'live now · ' : ''}${place} · ${startText(firstAt)} · ${prompt ?? 'no prompt recorded'}`;
}

function renderSessions() {
  const { sessions } = view.store;
  const options = sessions.map((entry) => [entry.session, sessionText(entry)]);
  const unlisted = view.session !== null && !sessions.some((entry) => entry.session === view.session);
  if (unlisted) options.unshift([view.session, `${view.session.slice(0, ID_CHARS)} (not listed)`]);
  const select = byId('session');
  fillSelect(select, options, view.session ?? '');
  select.disabled = options.length === 0;
  const shown = sessionOf();
  setText(byId('session-id'), view.session === null ? '' : shown === null ? `id ${view.session} · not in the list`
    : `id ${view.session} · ${plural(shown.nodes, 'agent')}`);
  byId('empty-store').hidden = sessions.length > 0;
}

/** Notes one answer: a problem shows in the banner (the live region speaks only when its text changes), null is a good answer. */
function noteAnswer(which, problem) {
  view.problems[which] = problem;
  if (problem === null) view.lastUpdate = Date.now();
  if (view.lastUpdate !== null) setText(byId('updated'), `Last update ${CLOCK.format(view.lastUpdate)}`);
  const shown = view.problems.tree ?? view.problems.sessions;
  byId('problem').hidden = shown === null;
  setText(byId('problem'), shown ?? '');
  setText(byId('status'), shown ?? '');
}

const parsed = (text) => { try { return JSON.parse(text); } catch { return null; } };
/** @returns {Promise<{text: string, answer: object} | {problem: string}>} the answer, or the problem to show */
async function getJson(url) {
  try {
    const response = await fetch(url, { cache: 'no-store' });
    const text = await response.text();
    const answer = parsed(text);
    if (!response.ok) return { problem: String(answer?.error ?? `The page server answered ${response.status}.`) };
    return answer === null ? { problem: 'The page server sent an answer this page cannot read.' } : { text, answer };
  } catch {
    const last = view.lastUpdate === null ? '?' : CLOCK.format(view.lastUpdate);
    return { problem: `The page server stopped answering (last update ${last}). Start it again with: ${START_COMMAND}` };
  }
}

function takeTree({ problem = null, text, answer }) {
  noteAnswer('tree', problem);
  if (problem !== null && current() !== null) return; // a tree already shown stays, under the banner
  if (text === view.treeText) return refreshAges(); // unchanged: only the ages move on
  if (problem === null) Object.assign(view, { treeText: text, tree: answer, byId: idsOf(answer) });
  redraw();
}

function takeSessions({ problem = null, text, answer }) {
  noteAnswer('sessions', problem);
  if (problem !== null || text === view.sessionsText) return;
  Object.assign(view, { sessionsText: text, store: answer });
  if (view.session === null && answer.sessions.length > 0) view.session = answer.sessions[0].session;
  renderSessions();
  redraw();
  if (current() === null) pollTree(); // the first session, or one the hash named before the list came
}

/** @returns {function} polls now, or after the poll on the way; an answer to a URL no longer asked is dropped and asked again */
function pollerOf(urlOf, ms, take) {
  const state = { timer: 0, busy: false, again: false };
  const run = async () => {
    state.busy = true;
    const url = urlOf();
    try {
      const result = url === null ? null : await getJson(url);
      if (result !== null && url === urlOf()) take(result);
    } catch {
      take({ problem: 'The page could not show the last answer. Reload the page.' });
    } finally {
      state.busy = false;
      state.timer = setTimeout(run, state.again || url !== urlOf() ? 0 : ms);
      state.again = false;
    }
  };
  return () => {
    state.again = state.busy;
    if (state.busy) return;
    clearTimeout(state.timer);
    run();
  };
}

/** @returns {object} the saved filters, each checked: an unknown state or time, or a value that is not a string, is any */
function savedFilters() {
  let saved = null;
  try { saved = parsed(localStorage.getItem(FILTERS_KEY)); } catch { return { ...NO_FILTERS }; } // blocked (privacy mode): none
  const valueOf = (key, known) => (typeof saved?.[key] === 'string' && known(saved[key]) ? saved[key] : NO_FILTERS[key]);
  const among = (choices) => (value) => choices.some(([choice]) => choice === value);
  return { state: valueOf('state', among(STATE_CHOICES)), type: valueOf('type', () => true),
    model: valueOf('model', () => true), text: valueOf('text', () => true), time: valueOf('time', among(TIME_CHOICES)) };
}
function saveFilters() {
  try { localStorage.setItem(FILTERS_KEY, JSON.stringify(view.filters)); } catch { /* storage blocked or full: not kept */ }
}
/** Puts the filters into the state, time and search controls (type and model follow at the next redraw). */
function showFilters() {
  fillSelect(byId('filter-state'), STATE_CHOICES, view.filters.state);
  fillSelect(byId('filter-time'), TIME_CHOICES, view.filters.time);
  byId('filter-text').value = view.filters.text;
}
function clearFilters() {
  view.filters = { ...NO_FILTERS };
  saveFilters();
  showFilters();
  redraw();
}
function onFilter(event) {
  const key = event.target.dataset.filter;
  if (!(key in NO_FILTERS)) return;
  view.filters[key] = event.target.value;
  saveFilters();
  redraw();
}
function fillLegend() {
  byId('legend-list').replaceChildren(...[...STATES].flatMap(([state, { label, meaning }]) => {
    const term = el('dt');
    term.append(el('span', `badge look-${lookOf({ state, stale: state === 'stale', quietMin: null })}`, label));
    return [term, el('dd', '', meaning)];
  }));
}

const nodeQuery = () => (pickOf() === null ? '' : `&node=${encodeURIComponent(pickOf())}`);
const treeUrl = () => (view.session === null ? null : `/api/tree?session=${encodeURIComponent(view.session)}${nodeQuery()}`);
const pollTree = pollerOf(treeUrl, TREE_MS, takeTree);
const pollSessions = pollerOf(() => '/api/sessions', SESSIONS_MS, takeSessions);
const fromHash = () => location.hash.slice(1) || null;
function onTreeClick(event) {
  const button = event.target.closest('button[data-act]');
  if (button === null) return;
  const { act, id } = button.dataset;
  if (act === 'clear') {
    clearFilters();
    byId('filter-state').focus(); // the button is gone with the empty text: focus goes to the first filter
    return;
  }
  if (act === 'pick') view.picks.set(view.session, id);
  else opensOf().set(id, button.getAttribute('aria-expanded') !== 'true');
  redraw();
  if (act === 'pick') pollTree();
}
function onHash() {
  if (fromHash() === null || fromHash() === view.session) return;
  view.session = fromHash();
  if (view.store !== null) renderSessions();
  redraw();
  pollTree();
}
byId('tree').addEventListener('click', onTreeClick);
byId('session').addEventListener('change', (event) => { location.hash = event.target.value; });
window.addEventListener('hashchange', onHash);
byId('filters').addEventListener('input', onFilter);
byId('filters-clear').addEventListener('click', clearFilters);
byId('scope').addEventListener('change', (event) => { view.scope = event.target.value; redraw(); });
view.filters = savedFilters();
showFilters();
fillLegend();
view.session = fromHash();
pollSessions();
pollTree();
