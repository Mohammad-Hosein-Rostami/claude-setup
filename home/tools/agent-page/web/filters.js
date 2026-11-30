// The agent page's state words, tree filters and filter bar, an ES module that page.js imports. It owns the chosen filters and
// the filter bar's controls (index.html #filters) and the legend; it never reaches into page.js: what it needs (redraw, el)
// comes in as a parameter.
// Exports: startFilters(redraw, el), filtersFor(tree), clearFilters(), isFiltering(filters), shownOf(tree, filters),
// badgeOf(node, el), fillSelect(select, options, value).
// Invariants: STATES is the one source of the badge labels, their meanings, the legend and the state filter; a stale node is
// never live; filtering is one pass over the nodes; saved filters are untrusted text, checked before use (an unknown state or
// time, or a value that is not a string, is the default) and only ever put in by value or textContent; storage that throws
// (privacy mode) is never fatal; the filter controls are never redrawn, so typing keeps focus.

const LIVE = new Set(['running', 'waiting']); // reported, asking or sent back and not yet started again: its turn has ended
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
const MAIN_TYPES = ['lex', 'lex-brainstorm', 'dev', 'tess', 'max']; // listed first in the type filter
const HOUR_MS = 3600000;
const ANY = 'any';
const STATE_CHOICES = [[ANY, 'Any state'], ['live', 'Live now'],
  ...[...STATES].filter(([state]) => !BOSS_STATES.has(state)).map(([state, { label }]) => [state, label])];
const TIME_CHOICES = [[ANY, 'Any time'], ['hour', 'Last hour'], ['day', 'Last 24 hours'], ['week', 'Last 7 days']];
const TIME_MS = new Map([['hour', HOUR_MS], ['day', 24 * HOUR_MS], ['week', 7 * 24 * HOUR_MS]]);
const NO_FILTERS = { state: ANY, type: ANY, model: ANY, text: '', time: ANY };
const FILTERS_KEY = 'agent-page.filters';
const byId = (id) => document.getElementById(id);
let chosen = { ...NO_FILTERS }; // the chosen filters, saved on each change
let redrawPage = () => {}; // page.js's redraw, set by startFilters

/** @returns {string} the badge look of a node: stale wins over quiet, quiet looks like working */
const lookOf = (node) => (node.stale ? 'stale' : node.quietMin !== null ? 'run' : LOOK.get(node.state) ?? 'quiet');
const isLive = (node) => !node.stale && (LIVE.has(node.state) || node.quietMin !== null);
/** @returns {boolean} true when any filter differs from its default */
export const isFiltering = (filters) => Object.keys(NO_FILTERS).some((key) => filters[key].trim() !== NO_FILTERS[key]);

/** @returns {function} true when a node passes every filter */
function matcherOf({ state, type, model, text, time }) {
  const needle = text.trim().toLowerCase();
  const since = Date.now() - (TIME_MS.get(time) ?? Infinity);
  const stateOk = (node) => state === ANY || (state === 'live' ? isLive(node)
    : state === 'stale' ? node.stale : !node.stale && node.state === state);
  const textOk = (node) => needle === '' || [node.description, node.type, node.id]
    .some((value) => typeof value === 'string' && value.toLowerCase().includes(needle));
  const timeOk = (node) => time === ANY || (typeof node.lastAt === 'string' && Date.parse(node.lastAt) >= since);
  return (node) => stateOk(node) && (type === ANY || node.type === type) && (model === ANY || node.model === model)
    && textOk(node) && timeOk(node);
}

/** @returns {{shown: Set<string>, matched: number}} the root, each match and each match's ancestors; the match count */
export function shownOf(tree, filters) {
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

/**
 * @returns {{types: string[], models: string[]}} the agent types (lex, lex-brainstorm, dev, tess, max first) and models in
 *   the tree, no root
 */
function choicesOf(nodes) {
  const types = new Set(nodes.map((node) => node.type).filter((type) => typeof type === 'string'));
  const models = new Set(nodes.map((node) => node.model).filter((model) => typeof model === 'string'));
  const rest = [...types].filter((type) => !MAIN_TYPES.includes(type)).sort();
  return { types: [...MAIN_TYPES.filter((type) => types.has(type)), ...rest], models: [...models].sort() };
}

/** @returns {object} the saved filters, each checked: an unknown state or time, or a value that is not a string, is any */
function savedFilters() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(FILTERS_KEY)); } catch { return { ...NO_FILTERS }; } // blocked or unreadable
  const valueOf = (key, known) => (typeof saved?.[key] === 'string' && known(saved[key]) ? saved[key] : NO_FILTERS[key]);
  const among = (choices) => (value) => choices.some(([choice]) => choice === value);
  return { state: valueOf('state', among(STATE_CHOICES)), type: valueOf('type', () => true),
    model: valueOf('model', () => true), text: valueOf('text', () => true), time: valueOf('time', among(TIME_CHOICES)) };
}
function saveFilters() {
  try { localStorage.setItem(FILTERS_KEY, JSON.stringify(chosen)); } catch { /* storage blocked or full: not kept */ }
}

/** @returns {HTMLElement[]} the legend's terms and meanings, one pair per state: the badge as it is drawn, then its meaning */
function legendOf(el) {
  return [...STATES].flatMap(([state, { label, meaning }]) => {
    const term = el('dt');
    term.append(el('span', `badge look-${lookOf({ state, stale: state === 'stale', quietMin: null })}`, label));
    return [term, el('dd', '', meaning)];
  });
}

/** @returns {HTMLSpanElement} the state badge: its label (stale wins over quiet), its meaning as its title */
export function badgeOf(node, el) {
  const { label, meaning } = STATES.get(node.state) ?? { label: String(node.state), meaning: '' };
  const [text, title] = node.stale ? ['stale', `${STATES.get('stale').meaning} Last state: ${label}.`]
    : [node.quietMin === null ? label : `quiet ${node.quietMin} min`, meaning];
  return Object.assign(el('span', `badge look-${lookOf(node)}`, text), title ? { title } : {});
}

/** Sets a select's options in place, so an open list stays open, then its value; options are [value, text] pairs. */
export function fillSelect(select, options, value) {
  options.forEach(([optionValue, text], index) => {
    const option = select.options[index] ?? select.appendChild(document.createElement('option'));
    if (option.value !== optionValue) option.value = optionValue;
    if (option.textContent !== text) option.textContent = text; // equal: left alone, an open list stays open
  });
  while (select.options.length > options.length) select.lastElementChild.remove();
  select.value = value;
}

/** Fills the type and model filters from the tree. @returns {object} the filters in use (a type or model not in it: any) */
export function filtersFor(tree) {
  const { types, models } = choicesOf(tree?.nodes ?? []);
  const type = types.includes(chosen.type) ? chosen.type : ANY;
  const model = models.includes(chosen.model) ? chosen.model : ANY;
  fillSelect(byId('filter-type'), [[ANY, 'Any type'], ...types.map((one) => [one, one])], type);
  fillSelect(byId('filter-model'), [[ANY, 'Any model'], ...models.map((one) => [one, one])], model);
  byId('filter-count').hidden = tree === null;
  return { ...chosen, type, model };
}

/** Puts the filters into the state, time and search controls (type and model follow at the next redraw). */
function showFilters() {
  fillSelect(byId('filter-state'), STATE_CHOICES, chosen.state);
  fillSelect(byId('filter-time'), TIME_CHOICES, chosen.time);
  byId('filter-text').value = chosen.text;
}
export function clearFilters() {
  chosen = { ...NO_FILTERS };
  saveFilters();
  showFilters();
  redrawPage();
}
function onFilter(event) {
  const key = event.target.dataset.filter;
  if (!(key in NO_FILTERS)) return;
  chosen[key] = event.target.value;
  saveFilters();
  redrawPage();
}

/** Starts the filter bar: the saved filters into its controls, the legend, and a redraw on each change. */
export function startFilters(redraw, el) {
  redrawPage = redraw;
  chosen = savedFilters();
  showFilters();
  byId('legend-list').replaceChildren(...legendOf(el));
  byId('filters').addEventListener('input', onFilter);
  byId('filters-clear').addEventListener('click', clearFilters);
}
