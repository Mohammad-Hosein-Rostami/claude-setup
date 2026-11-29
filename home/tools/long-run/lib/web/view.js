// Purpose: the `long-run view` page: polls /api/runs (runsData() of web-data.mjs) every 2 s and draws each run's job as a flow of
//   boxes (one per step, a parallel group as a row of item boxes) with each step's question, asks and unread messages, its hold,
//   warnings and last events; a step box is a button that opens the output panel, which polls /api/log for that step every 2 s.
//   With the launch key, each run and each unfinished step or item has the owner's control buttons (answer, approve, tell,
//   pause, stop, resume), sent to `POST /api/control` (web-view.mjs) and answered in the #control-status line.
// Exports: none (a page script).
// Invariants: every value from a run is set with textContent, never as HTML (reasons, questions, asks, log lines and event
//   details are model-written); one poll of each kind in flight at a time (the next starts 2 s after the last answer); a failed
//   poll shows its error and polling goes on; an answer for a panel that was closed or moved to another step is dropped; a
//   redraw keeps the keyboard focus on the same step box or control button; `#<run>` in the URL shows that run only; times are
//   shown in the browser's local time. The key is read once from `?k=`, kept in sessionStorage and taken out of the address
//   bar; it goes only into the X-Long-Run-Key header, never into the page, a data- attribute, the console or a URL; with no
//   key no control button is drawn. Stop and Resume always confirm, and so does any action that would resume a run with no
//   live driver (it spends usage); a confirm-only dialog starts on Cancel, so Enter never confirms by default. One request per
//   button at a time: its button stays disabled until the answer.
'use strict';

const REFRESH_MS = 2000; // the rate of `long-run live`
const MS_PER_MINUTE = 60 * 1000;
const FINISHED = new Set(['done', 'abandoned']); // hidden until "Show finished runs" (the rule `live` uses)
// State word -> colour family (view.css `.s-*`); any other word gets the plain outline and its own text. Maps, because the state
// word comes from the run files and must not find an Object property such as `constructor`.
const STATE_STYLES = new Map(Object.entries({
  running: 's-running', done: 's-done', failed: 's-bad', stopped: 's-bad', 'waiting-retry': 's-wait', 'waiting-limit': 's-wait',
  'waiting-owner': 's-wait', held: 's-owner', 'needs-owner': 's-owner', blocked: 's-owner', guard: 's-owner', paused: 's-quiet', 'taken-over': 's-quiet',
}));
const WAIT_WORDS = new Map([['waiting-retry', 'retries at'], ['waiting-limit', 'resets at']]);
const WHEN = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const SCROLL_SLACK_PX = 24; // the output keeps following new lines while it is scrolled to within this of its end
const KEY_PARAM = 'k'; // the query parameter that carries the launch key (web-view.mjs viewCommand)
const KEY_STORE = 'long-run-view-key'; // its sessionStorage name: a reload keeps it, a new tab does not
const CONTROL_PATH = '/api/control';
// The run states while a driver runs (view.mjs runState); any other unfinished state has no driver, so an action that needs one
// resumes the run.
const LIVE = new Set(['running', 'waiting-limit', 'waiting-retry', 'waiting-owner']);
const SETTLED_STEPS = new Set(['done', 'skipped']); // a step or item with one of these statuses gets no controls
const OWNER_WAITS = new Set(['waiting-owner', 'needs-owner']); // statuses that wait on the owner's answer
const ACTION_NAMES = new Map(Object.entries({ answer: 'Answer', approve: 'Approve', tell: 'Tell', pause: 'Pause', stop: 'Stop', resume: 'Resume' }));
const RESUME_NOTE = 'This resumes the run and spends usage.';
const STOP_LIVE_NOTE = 'Every session of the run ends within about 20 s; long-run resume continues it later.';
const STOP_IDLE_NOTE = 'The run is marked stopped, so nothing continues it until you resume it.';

let latest = null; // the last answer of /api/runs
let lastUpdate = null; // when it came, as a Date
let output = null; // the open output panel `{ run, step }`, or null; a new object at each open, so an old poll sees it changed
const pending = new Set(); // requestId() of each control request in flight; its button is drawn disabled
const drafts = new Map(); // requestId() -> the text typed in its dialog, kept until the server took it
let dialogFor = null; // the request the open dialog confirms, with `noun` when it takes a text, or null

const byId = (id) => document.getElementById(id);

/**
 * The launch key: from `?k=` once (then stored, and taken out of the address bar with the hash kept), else the stored one, else
 * null (controls off).
 */
function readKey() {
  const url = new URL(location.href);
  const fromUrl = url.searchParams.get(KEY_PARAM) || null;
  if (url.searchParams.has(KEY_PARAM)) {
    url.searchParams.delete(KEY_PARAM);
    history.replaceState(history.state, '', url.href);
  }
  try {
    if (fromUrl) sessionStorage.setItem(KEY_STORE, fromUrl);
    return sessionStorage.getItem(KEY_STORE);
  } catch {
    // Storage is blocked (a browser setting): the key from the URL serves this page only, so a reload shows the controls off.
    return fromUrl;
  }
}

const key = readKey();

/** A new element with a class and text (textContent: run values are never read as HTML). */
function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

const when = (iso) => (iso ? WHEN.format(new Date(iso)) : '-');
const minutesBetween = (fromIso, toIso) => Math.max(0, Math.floor((Date.parse(toIso) - Date.parse(fromIso)) / MS_PER_MINUTE));

/** `(in N min)`, `(in <1 min)` or `(due)` from `nowIso` until `iso` (as `live` writes it). */
function countdown(iso, nowIso) {
  const ms = Date.parse(iso) - Date.parse(nowIso);
  if (ms <= 0) return '(due)';
  if (ms < MS_PER_MINUTE) return '(in <1 min)';
  return `(in ${Math.floor(ms / MS_PER_MINUTE)} min)`;
}

/** The detail parts of one step box. */
function stepDetails(step, session, state, nowIso) {
  const until = session?.until ?? step.waitUntil;
  const ran = state === 'running' && session?.since ? `running ${minutesBetween(session.since, nowIso)} min` : step.wallMs > 0 ? `ran ${Math.round(step.wallMs / MS_PER_MINUTE)} min` : '';
  return [
    `starts ${step.starts}`, step.attempts > 0 ? `attempts ${step.attempts}` : '', step.startedAt ? `started ${when(step.startedAt)}` : '', ran,
    WAIT_WORDS.has(state) && until ? `${WAIT_WORDS.get(state)} ${when(until)} ${countdown(until, nowIso)}` : '',
    step.unread > 0 ? `tell=${step.unread} unread` : '', step.reason ?? '',
  ].filter(Boolean);
}

/** The head line of a box: its label and its state word (spans: a step box is a button, which holds no block element). */
function boxHead(label, state) {
  const head = el('span', 'box-head');
  head.append(el('span', 'label', label), el('span', 'state', state));
  return head;
}

/**
 * One box for a step or a group item, a button that opens its output; a limit or retry wait shows only on the session, so the
 * box takes the session's state. Its question and the questions it asked with `ask` show in full, each on its own line.
 */
function stepBox(view, step, nowIso) {
  const session = view.sessions.find((one) => one.step === step.id);
  const state = session?.state ?? step.status;
  const box = el('button', `box ${STATE_STYLES.get(state) ?? ''}`);
  box.type = 'button';
  box.dataset.run = view.runId;
  box.dataset.step = step.id;
  if (output?.run === view.runId && output.step === step.id) box.setAttribute('aria-current', 'true');
  box.append(boxHead(step.group ? `${step.group}/${step.id}` : step.id, state), el('span', 'details', stepDetails(step, session, state, nowIso).join(' · ')));
  if (step.question) box.append(el('span', 'question', `Question: ${step.question}`));
  if (step.asks.length > 0) box.append(el('span', 'question', `Asks: ${step.asks.join('; ')}`));
  box.addEventListener('click', () => openOutput(view.runId, step.id));
  return box;
}

/**
 * The button of `run`, `step` and `action` on the page now: a step box with no action, a run's control with no step; undefined
 * when it is not there (a redraw makes new buttons).
 */
function pageButton(run, step, action) {
  return [...document.querySelectorAll('#runs button')].find((one) => one.dataset.run === run && one.dataset.step === step && one.dataset.action === action);
}

/** The key of one control request in `pending` and `drafts`: one per button. */
const requestId = ({ action, run, step }) => `${action}|${run}|${step ?? ''}`;

/** The actions of a step or item box: none once it is done or skipped or its run finished; Pause and Stop need a live driver. */
function stepActions(view, step) {
  if (FINISHED.has(view.state) || SETTLED_STEPS.has(step.status)) return [];
  const live = LIVE.has(view.state);
  const asked = OWNER_WAITS.has(step.status) || step.asks.length > 0;
  return [asked && 'answer', step.waitKind === 'approve' && 'approve', 'tell', live && 'pause', live && 'stop'].filter(Boolean);
}

/** The actions of a run: none once it finished; Pause and Stop while its driver runs, else Resume, and Stop unless it is stopped. */
function runActions(view) {
  if (FINISHED.has(view.state)) return [];
  if (LIVE.has(view.state)) return ['pause', 'stop'];
  return view.state === 'stopped' ? ['resume'] : ['resume', 'stop'];
}

/** One control button of a run (`step` null) or a step; its name says what it acts on, and it is disabled while its request is open. */
function controlButton(view, step, action) {
  const name = ACTION_NAMES.get(action);
  const button = el('button', '', name);
  button.type = 'button';
  button.dataset.run = view.runId;
  if (step) button.dataset.step = step.id;
  button.dataset.action = action;
  button.setAttribute('aria-label', `${name} ${step ? `step ${step.id}` : `run ${view.runId}`}`);
  button.disabled = pending.has(requestId({ action, run: view.runId, step: step?.id }));
  button.addEventListener('click', () => startAction(view, step, action));
  return button;
}

/** The row of control buttons of a run or a step, or null when there is no key or no action. */
function controlsRow(view, step, actions) {
  if (!key || actions.length === 0) return null;
  const row = el('div', 'controls');
  for (const action of actions) row.append(controlButton(view, step, action));
  return row;
}

/** A step box and its controls row under it, in one block: a button may not hold other buttons. */
function stepUnit(view, step, nowIso) {
  const unit = el('div', 'unit');
  unit.append(stepBox(view, step, nowIso));
  const row = controlsRow(view, step, stepActions(view, step));
  if (row) unit.append(row);
  return unit;
}

/** The `next` routes of a job entry as chips, e.g. `failed -> fix`. */
function chips(next) {
  const row = el('div', 'chips');
  for (const [status, target] of Object.entries(next)) row.append(el('span', 'chip', `${status} -> ${target}`));
  return row;
}

/** The block of one job entry: a step box with its controls, or a group box holding its items (each with its controls) in a row. */
function entryBox(view, entry, nowIso) {
  let block;
  if (entry.kind === 'group') {
    block = el('div', 'box group');
    block.append(boxHead(entry.id, 'parallel group'));
    const items = el('div', 'items');
    for (const item of entry.items) {
      const step = view.steps.find((one) => one.group === entry.id && one.id === item);
      if (step) items.append(stepUnit(view, step, nowIso));
    }
    block.append(items);
  } else {
    const step = view.steps.find((one) => one.id === entry.id && !one.group);
    block = step ? stepUnit(view, step, nowIso) : el('div', 'box', entry.id);
  }
  if (Object.keys(entry.next).length > 0) block.append(chips(entry.next));
  return block;
}

/** The flow: the job's entries top to bottom with a down arrow between them. */
function flowOf(run, nowIso) {
  const flow = el('div', 'flow');
  run.flow.forEach((entry, index) => {
    if (index > 0) {
      const arrow = el('div', 'arrow', '↓');
      arrow.setAttribute('aria-hidden', 'true'); // the order of the boxes already says it
      flow.append(arrow);
    }
    flow.append(entryBox(run.view, entry, nowIso));
  });
  return flow;
}

/** The last events, newest first: local time, step, event, detail. */
function eventsTable(events) {
  const wrap = el('div', 'events');
  const table = el('table');
  const head = el('tr');
  for (const name of ['Time', 'Step', 'Event', 'Detail']) head.append(el('th', '', name));
  table.append(el('thead'), el('tbody'));
  table.tHead.append(head);
  for (const event of [...events].reverse()) {
    const row = el('tr');
    row.append(el('td', '', when(event.t)), el('td', '', event.step ?? '-'), el('td', '', event.event ?? '-'), el('td', 'detail', event.detail ?? ''));
    table.tBodies[0].append(row);
  }
  wrap.append(table);
  return wrap;
}

/** The title line of a run: `run id - state - account - n/m done`. */
function runTitle(view) {
  const done = view.steps.filter((step) => step.status === 'done').length;
  const title = el('h2');
  title.append(`${view.runId} - `, el('span', `run-state ${STATE_STYLES.get(view.state) ?? ''}`, view.state), ` - ${view.account ?? '-'} - ${done}/${view.steps.length} done`);
  return title;
}

/** One run's card, or its error card when its files could not be read. */
function runCard(run, nowIso) {
  const card = el('section', 'run');
  if (run.error) {
    card.append(el('h2', '', `${run.runId} - unreadable`), el('p', 'warning', run.error));
    return card;
  }
  const { view } = run;
  card.append(runTitle(view));
  const controls = controlsRow(view, null, runActions(view));
  if (controls) card.append(controls);
  if (view.warnings.length > 0) {
    const list = el('ul', 'warning');
    for (const line of view.warnings) list.append(el('li', '', line));
    card.append(list);
  }
  if (view.hold) card.append(el('p', 'hold', `Held at ${view.hold.stepId}: ${view.hold.status}${view.hold.question ? ` - ${view.hold.question}` : ''}`));
  card.append(flowOf(run, nowIso));
  if (run.events.length > 0) card.append(el('h3', '', 'Recent events'), eventsTable(run.events));
  return card;
}

/** The runs to draw and the line to show when there are none. */
function shownRuns(runs) {
  const wanted = location.hash.slice(1); // a run id is plain [a-z0-9-], so no decoding
  if (wanted) return { shown: runs.filter((run) => run.runId === wanted), empty: `Run ${wanted} is not among the newest runs.` };
  if (runs.length === 0) return { shown: [], empty: 'No runs yet. Start one with long-run start <job.json>.' };
  const showFinished = document.getElementById('show-finished').checked;
  return { shown: runs.filter((run) => showFinished || run.error || !FINISHED.has(run.view.state)), empty: 'No live runs. Tick Show finished runs to see the others.' };
}

/** Draws the page from the last answer; a step box or control button that had the keyboard focus has it again after the redraw. */
function render() {
  document.getElementById('all-runs').hidden = location.hash.length <= 1;
  if (!latest) return;
  const { shown, empty } = shownRuns(latest.runs);
  const main = document.getElementById('runs');
  const focused = main.contains(document.activeElement) ? document.activeElement.dataset : null;
  main.replaceChildren(...(shown.length > 0 ? shown.map((run) => runCard(run, latest.now)) : [el('p', 'muted', empty)]));
  if (focused?.run) pageButton(focused.run, focused.step, focused.action)?.focus();
}

/** Shows the panel's status line (an empty text hides it). */
function outputStatus(text) {
  const status = document.getElementById('output-status');
  status.textContent = text;
  status.hidden = !text;
}

/** Puts the log lines in the panel; unchanged lines are not redrawn (nothing new to announce), and the end stays in view. */
function showLines(lines) {
  const pre = document.getElementById('output-lines');
  const text = lines.join('\n');
  if (text === pre.textContent) return;
  const atEnd = pre.scrollHeight - pre.scrollTop - pre.clientHeight < SCROLL_SLACK_PX;
  pre.textContent = text;
  if (atEnd) pre.scrollTop = pre.scrollHeight;
}

/** One poll of the open panel's step; the next starts REFRESH_MS after this one, while the panel still shows that step. */
async function pollOutput(wanted) {
  try {
    const response = await fetch(`/api/log?${new URLSearchParams({ run: wanted.run, step: wanted.step })}`, { cache: 'no-store' });
    const answer = await response.json();
    if (output !== wanted) return;
    if (!response.ok) throw new Error(answer.error ?? `status ${response.status}`);
    showLines(answer.lines);
    outputStatus(answer.lines.length === 0 ? 'No output yet.' : '');
  } catch (error) {
    if (output === wanted) outputStatus(`Could not read the output (${error.message}); trying again.`);
  } finally {
    if (output === wanted) setTimeout(() => pollOutput(wanted), REFRESH_MS);
  }
}

/** Opens the output panel on a step (or moves it there) and moves the focus to its close button. */
function openOutput(run, step) {
  output = { run, step };
  document.getElementById('output-title').textContent = `Output of ${step} (${run})`;
  document.getElementById('output-lines').textContent = '';
  outputStatus('Loading the output.');
  document.getElementById('output').hidden = false;
  document.documentElement.classList.add('with-output');
  render();
  document.getElementById('output-close').focus();
  pollOutput(output);
}

/** Closes the output panel and gives the focus back to the step box it showed. */
function closeOutput() {
  if (!output) return;
  const { run, step } = output;
  output = null;
  document.getElementById('output').hidden = true;
  document.documentElement.classList.remove('with-output');
  render();
  pageButton(run, step)?.focus();
}

/** Shows the result of a control request in the status line (every text through textContent). */
function controlStatus(text) {
  byId('control-status').textContent = text;
}

/**
 * One `POST /api/control` (web-view.mjs controlAnswer), the launch key in its header. The default fetch mode on purpose: under
 * the page's no-referrer policy, mode 'same-origin' or 'no-cors' sends `Origin: null`, which the server refuses (403).
 * @returns {Promise<{lines: string[]} | {error: string}>} the server's lines, or its refusal.
 * @throws {TypeError} when the server cannot be reached.
 */
async function control({ action, run, step, text, now }) {
  const response = await fetch(CONTROL_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Long-Run-Key': key },
    body: JSON.stringify({ action, run, step, text, now }), // JSON leaves out the fields that are undefined
    cache: 'no-store',
  });
  const answer = await response.json().catch(() => ({})); // a refusal before the JSON routes (the Host check) is plain text
  if (!response.ok || !Array.isArray(answer.lines)) return { error: answer.error ?? `status ${response.status}` };
  return { lines: answer.lines };
}

/**
 * Sends one control request and shows its result; its button is disabled until the answer, so a double click sends one
 * request. Then the focus goes back to that button when it fell to the page (a disabled button loses it).
 */
async function sendAction(request) {
  const id = requestId(request);
  if (pending.has(id)) return;
  pending.add(id);
  render();
  try {
    const answer = await control(request);
    if (answer.error) {
      controlStatus(`Could not ${request.action}: ${answer.error}`);
    } else {
      drafts.delete(id);
      controlStatus(answer.lines.length > 0 ? answer.lines.join('\n') : 'Done.');
    }
  } catch (error) {
    controlStatus(`Could not reach the view server (${error.message}).`);
  } finally {
    pending.delete(id);
    render();
    if (!document.activeElement || document.activeElement === document.body) pageButton(request.run, request.step, request.action)?.focus();
  }
}

/**
 * The dialog of an action, or null for one that is sent at once (Pause, and Approve while a driver runs): `{ title, message }`,
 * plus `label` and `noun` for an action that takes a text.
 */
function dialogSpec(view, step, action) {
  const live = LIVE.has(view.state);
  const resumes = live ? '' : RESUME_NOTE;
  if (action === 'answer') return { title: `Answer ${step.id}`, message: resumes, label: step.waitKind === 'approve' ? 'The changes you want' : 'Your answer', noun: 'answer' };
  if (action === 'tell') return { title: `Tell ${step.id}`, message: resumes, label: 'Message', noun: 'message' };
  if (action === 'approve') return live ? null : { title: `Approve step ${step.id}?`, message: RESUME_NOTE };
  if (action === 'resume') return { title: `Resume run ${view.runId}?`, message: RESUME_NOTE };
  if (action !== 'stop') return null;
  if (step) return { title: `Stop step ${step.id}?`, message: 'Its session ends within about 20 s.' };
  return { title: `Stop run ${view.runId}?`, message: live ? STOP_LIVE_NOTE : STOP_IDLE_NOTE };
}

/** A click on a control button: its dialog, or the request at once. */
function startAction(view, step, action) {
  const request = { action, run: view.runId, step: step?.id };
  const spec = dialogSpec(view, step, action);
  if (spec) openDialog(request, spec);
  else sendAction(request);
}

/** Shows or clears the text box's inline error. */
function fieldError(text) {
  const error = byId('control-error');
  error.textContent = text;
  error.hidden = !text;
  byId('control-text').setAttribute('aria-invalid', String(Boolean(text)));
}

/** Opens the dialog of `spec` for `request`; a text dialog starts in its text box, a confirm-only one on Cancel (P10). */
function openDialog(request, spec) {
  dialogFor = { ...request, noun: spec.noun };
  byId('control-title').textContent = spec.title;
  byId('control-message').textContent = spec.message;
  byId('control-message').hidden = !spec.message;
  byId('control-field').hidden = !spec.noun;
  byId('control-label').textContent = spec.label ?? '';
  byId('control-text').value = drafts.get(requestId(request)) ?? '';
  fieldError('');
  byId('control-now-field').hidden = request.action !== 'tell';
  byId('control-now').checked = false;
  byId('control-confirm').textContent = ACTION_NAMES.get(request.action);
  byId('control-dialog').showModal();
  byId(spec.noun ? 'control-text' : 'control-cancel').focus();
}

/** Keeps the text of the open dialog, so it is there again when the dialog opens for the same button. */
function keepDraft() {
  if (dialogFor?.noun) drafts.set(requestId(dialogFor), byId('control-text').value);
}

/** The confirm button: an empty text keeps the dialog open with its error, else the dialog closes and the request goes. */
function confirmDialog() {
  const request = dialogFor;
  if (!request) return;
  const text = byId('control-text').value;
  if (request.noun && !text.trim()) {
    fieldError(`Write the ${request.noun} first.`);
    byId('control-text').focus();
    return;
  }
  keepDraft();
  const { action, run, step, noun } = request;
  const now = action === 'tell' ? byId('control-now').checked : undefined;
  byId('control-dialog').close();
  sendAction({ action, run, step, text: noun ? text : undefined, now });
}

/** On close the focus goes back to the button that opened the dialog, found again (a redraw replaces it), else its step box. */
function dialogClosed() {
  const request = dialogFor;
  dialogFor = null;
  if (request) (pageButton(request.run, request.step, request.action) ?? pageButton(request.run, request.step))?.focus();
}

/** One poll; the next one starts REFRESH_MS after this one answered or failed. */
async function poll() {
  const lost = document.getElementById('lost');
  try {
    const response = await fetch('/api/runs', { cache: 'no-store' });
    const answer = await response.json();
    if (!response.ok) throw new Error(answer.error ?? `status ${response.status}`);
    latest = answer;
    lastUpdate = new Date();
    lost.hidden = true;
    document.getElementById('updated').textContent = `Last update ${CLOCK.format(lastUpdate)}`;
    render();
  } catch {
    // The server is gone or failed this once: say so and keep polling, so the page recovers when it answers again.
    lost.textContent = `The view server stopped (last update ${lastUpdate ? CLOCK.format(lastUpdate) : '-'}). Run long-run view again.`;
    lost.hidden = false;
  } finally {
    setTimeout(poll, REFRESH_MS);
  }
}

document.getElementById('show-finished').addEventListener('change', render);
document.getElementById('output-close').addEventListener('click', closeOutput);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !byId('control-dialog').open) closeOutput(); // Esc on the dialog closes the dialog only
});
byId('controls-off').hidden = Boolean(key);
byId('control-confirm').addEventListener('click', confirmDialog);
byId('control-cancel').addEventListener('click', () => {
  keepDraft();
  byId('control-dialog').close();
});
byId('control-dialog').addEventListener('cancel', keepDraft); // Esc
byId('control-dialog').addEventListener('close', dialogClosed);
window.addEventListener('hashchange', render);
render();
poll();
