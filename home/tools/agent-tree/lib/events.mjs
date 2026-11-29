// Turns whole lines of one Claude Code transcript (the session's own file or one subagent's) into agent-tree store events: which
// agent started, messaged, stopped or judged which, what each was told and reported, what the owner typed, and the token use.
// Exports: EVENT_MAX_BYTES, TEXT_MAX_BYTES, redact(text) -> string, eventsOf(author, lines, options) -> { events, unknown, ... }.
// Format read (Claude Code internal, observed 2.1.330; not a contract): JSON lines; `user` (string or `text`, `image`,
// `tool_result` blocks, `toolUseResult`, `origin`), `assistant` (`text`, `thinking`, `tool_use` blocks, `effort`; one message
// split over records repeating `message.id` and `usage`), `attachment` `queued_command`. `queue-operation` is never read.
// Invariants: pure (no fs, no env, no clock). Never copies a tool result (but the first 300 characters of a failed Agent start), a
// Bash command or another tool's input. Text fields are redacted, then cut in UTF-8 bytes at a character boundary; no event is
// over EVENT_MAX_BYTES, the store reader's cap (P6). An unknown shape counts in `unknown`, an unparsable line in `unparsed`, so a
// format change shows. Ids `<author>:<line offset>:<block index>:<kind>` (+ `:<line>` for a decision) are unique and stable.
import { Buffer } from 'node:buffer';
import { noticeOf } from './notice.mjs';

export const EVENT_MAX_BYTES = 64 * 1024;
export const TEXT_MAX_BYTES = 16 * 1024;
const MAX_PARSE_CHARS = 256 * 1024;
const RETRY_TEXT_BYTES = 1024; // the second cut, for an event still over EVENT_MAX_BYTES after the first
const ERROR_MAX_CHARS = 300;
const MAIN = 'main';
const UNKNOWN = 'unknown';
const DEFAULT_CHILD_TYPE = 'general-purpose';
// Tested on the whole line, never a prefix: an attachment's `type` comes after its whole `attachment` object.
const READ_MARKS = ['"type":"user"', '"type":"assistant"', '"queued_command"'];
const TIMESTAMP = /"timestamp":"([0-9T:.\-]+Z?)"/;
const AGENT_ID = /^a[0-9a-f]{16}$/;
const AGENT_ID_TEXT = /agentId: (\w+)/;
const RESUMED_TEXT = 'Resuming agent';
const PEER_FROM = /<agent-message from="(a[0-9a-f]{16})"/;
const DECISION = /^tree: (a[0-9a-f]{16}) (accept|send-back|take-over|drop): (.{1,200})$/;
const TRAILING_HIGH_SURROGATE = /[\uD800-\uDBFF]$/;
const UTF8_LEAD_MASK = 0xc0;
const UTF8_CONTINUATION = 0x80;
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const META_FIELDS = ['agentType', 'spawnDepth', 'parentAgentId', 'toolUseId', 'model', 'effort', 'isFork'];
const START_FIELDS = ['model', 'effort', 'isolation'];
const USAGE_TOKENS = { input: 'input_tokens', cacheWrite: 'cache_creation_input_tokens', cacheRead: 'cache_read_input_tokens',
  output: 'output_tokens' };
// A key body may sit in JSON text (a pasted service-account file), its line breaks and `/` written as `\n`, `\r`, `\/` (or with
// more backslashes, quoted again); a body without an END line is masked up to its first other character, such as a closing quote.
// An encrypted key's header lines right after BEGIN (`Proc-Type: 4,ENCRYPTED`, `DEK-Info: <cipher>,<iv>`; RFC 1421) are masked
// with it: each is a line break, a name of up to 41 characters (the bound keeps a long body line from being re-scanned), `:`, and
// its value up to the end of its line, a backslash or a quote.
const PEM_HEADER_LINE = String.raw`(?:\s|\\+[nr])+[A-Za-z][A-Za-z0-9-]{0,40}:[^\r\n\\"]*`;
const PRIVATE_KEY_BLOCK = new RegExp(String.raw`-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----(?:${PEM_HEADER_LINE})*`
  + String.raw`(?:[A-Za-z0-9+/=\s]|\\+[nr/])*(?:-----END [A-Z ]{0,40}PRIVATE KEY-----)?`, 'g');
const SECRET_SHAPES = [
  [PRIVATE_KEY_BLOCK, '<redacted>'],
  [/sk-ant-[A-Za-z0-9_-]*/g, '<redacted>'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '<redacted>'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '<redacted>'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '<redacted>'],
  [/\b([A-Z0-9_]{0,64}(?:TOKEN|SECRET|PASSWORD|KEY)[A-Z0-9_]{0,64})=("[^"\n]*"|'[^'\n]*'|[^\s"']+)/g, '$1=<redacted>'],
];

/**
 * Replaces each SECRET_SHAPES match with `<redacted>`, so no store line holds a secret a transcript quoted.
 * @param {unknown} text - any value; a non-string is read as its String form
 * @returns {string} the redacted text
 */
export function redact(text) {
  return SECRET_SHAPES.reduce((out, [shape, replacement]) => out.replace(shape, replacement), String(text));
}

const asObject = (value) => (value !== null && typeof value === 'object' ? value : {});
const firstString = (...values) => values.find((value) => typeof value === 'string');
const blockText = (block) => (typeof block?.text === 'string' ? block.text : '');
const textBlocks = (blocks) => blocks.filter((block) => block?.type === 'text').map(blockText).join('\n');
const tokens = (value) => (Number.isFinite(value) ? value : 0);
const bump = (counts, key) => counts.set(key, (counts.get(key) ?? 0) + 1);
const countUnknown = (pass) => { pass.unknown += 1; };
const idOf = (pass, offset, index, kind) => `${pass.author}:${offset}:${index}:${kind}`;
const resultText = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? textBlocks(content) : '');

function pick(source, names) {
  const isScalar = (name) => ['string', 'number', 'boolean'].includes(typeof source?.[name]);
  return Object.fromEntries(names.filter(isScalar).map((name) => [name, source[name]]));
}

/** @returns {string | null} a message's text: string content, or its text blocks (images skipped); null for any other shape */
function messageText(content) {
  if (typeof content === 'string') return content;
  const isKnown = Array.isArray(content) && content.every((block) => block?.type === 'text' || block?.type === 'image');
  return isKnown ? textBlocks(content) : null;
}

/** @returns {string} the text cut to at most `maxBytes` UTF-8 bytes, never inside a character */
function cutBytes(text, maxBytes) {
  const bytes = Buffer.from(text, 'utf8');
  let end = maxBytes;
  while (end > 0 && (bytes[end] & UTF8_LEAD_MASK) === UTF8_CONTINUATION) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
}

/** @returns {object} `head` plus each text field cut to `maxBytes`, with its full size and `<field>Cut` when cut */
function withTexts(head, texts, maxBytes) {
  const event = { ...head };
  for (const [field, text] of Object.entries(texts)) {
    const bytes = Buffer.byteLength(text);
    event[field] = bytes > maxBytes ? cutBytes(text, maxBytes) : text;
    event[`${field}Bytes`] = bytes;
    if (bytes > maxBytes) event[`${field}Cut`] = true;
  }
  return event;
}

/** Adds one event: common fields, then `fields`, then the redacted and cut texts; one that cannot fit counts as unknown. */
function pushEvent(pass, id, kind, fields, texts = {}) {
  const head = { v: 1, id, at: pass.at, author: pass.author, kind, ...fields };
  const strings = Object.entries(texts).filter(([, text]) => typeof text === 'string');
  const redacted = Object.fromEntries(strings.map(([field, text]) => [field, redact(text)]));
  for (const maxBytes of [TEXT_MAX_BYTES, RETRY_TEXT_BYTES]) {
    const event = withTexts(head, redacted, maxBytes);
    if (Buffer.byteLength(JSON.stringify(event)) <= EVENT_MAX_BYTES) return void pass.events.push(event);
  }
  countUnknown(pass);
}

/** Takes a record's time: the `at` of later records without one, and the call's oldest and newest. */
function noteTime(pass, stamp) {
  const ms = typeof stamp === 'string' ? Date.parse(stamp) : Number.NaN;
  if (!Number.isFinite(ms)) return;
  pass.at = stamp;
  if (pass.oldestAt === null || ms < Date.parse(pass.oldestAt)) pass.oldestAt = stamp;
  if (pass.newestAt === null || ms > Date.parse(pass.newestAt)) pass.newestAt = stamp;
}

/** The `self` event, once, from the first user or assistant record of a call that starts at offset 0. */
function noteSelf(pass, record) {
  if (pass.hasSelf) return;
  pass.hasSelf = true;
  const id = `${pass.author}:self`;
  if (pass.author === MAIN) return pushEvent(pass, id, 'self', pick(record, ['cwd', 'entrypoint', 'version']));
  const brief = record.type === 'user' ? messageText(record.message?.content) : null;
  const fields = { ...pick(pass.meta, META_FIELDS), ...pick(record, ['cwd']) };
  pushEvent(pass, id, 'self', fields, { description: pass.meta?.description, brief });
}

/** @returns {boolean} whether an assistant record is a call not counted yet: a message's records repeat its id and usage */
function isNewCall(pass, { id, usage }) {
  if (usage === null || typeof usage !== 'object' || (id && id === pass.lastMessageId)) return false;
  pass.lastMessageId = firstString(id) ?? null;
  return true;
}

function countUsage(pass, record) {
  const message = asObject(record.message);
  if (!isNewCall(pass, message)) return;
  const total = pass.usage;
  total.calls += 1;
  for (const [field, key] of Object.entries(USAGE_TOKENS)) total[field] += tokens(message.usage[key]);
  bump(total.models, firstString(message.model) ?? UNKNOWN);
  bump(total.efforts, firstString(record.effort, pass.meta?.effort) ?? UNKNOWN);
  total.firstAt ??= pass.at;
  total.lastAt = pass.at;
}

/** The `start`, `send` and `stop` events of a tool_use; no other tool's input is read. */
function readToolUse(pass, offset, index, block) {
  const { id, name } = block;
  const input = asObject(block.input);
  if (AGENT_TOOLS.has(name)) {
    pass.starts.add(id);
    const childType = firstString(input.subagent_type) ?? DEFAULT_CHILD_TYPE;
    const background = input.run_in_background === true || input.run_in_background === 'true'; // observed as the string
    const fields = { toolUseId: id, childType, background, ...pick(input, START_FIELDS) };
    pushEvent(pass, idOf(pass, offset, index, 'start'), 'start', fields, { description: input.description, brief: input.prompt });
  } else if (name === 'SendMessage') {
    pass.sends.add(id);
    const fields = { toolUseId: id, to: firstString(input.to, input.recipient) ?? null };
    const texts = { summary: input.summary, text: firstString(input.message, input.content) };
    pushEvent(pass, idOf(pass, offset, index, 'send'), 'send', fields, texts);
  } else if (name === 'TaskStop' && typeof input.task_id === 'string' && AGENT_ID.test(input.task_id)) {
    pass.stops.add(id);
    pushEvent(pass, idOf(pass, offset, index, 'stop'), 'stop', { toolUseId: id, childId: input.task_id });
  }
}

function readDecisions(pass, offset, index, text) {
  text.split('\n').forEach((line, lineIndex) => {
    const match = DECISION.exec(line);
    if (match === null) return;
    const id = `${idOf(pass, offset, index, 'decision')}:${lineIndex}`;
    pushEvent(pass, id, 'decision', { childId: match[1], verdict: match[2] }, { why: match[3] });
  });
}

function readAssistant(pass, offset, record) {
  noteSelf(pass, record);
  countUsage(pass, record);
  const content = record.message?.content;
  if (!Array.isArray(content)) return countUnknown(pass);
  content.forEach((block, index) => {
    if (block?.type === 'tool_use') readToolUse(pass, offset, index, block);
    else if (block?.type === 'text') readDecisions(pass, offset, index, blockText(block));
    else if (block?.type !== 'thinking') countUnknown(pass);
  });
  const has = (type) => content.some((block) => block?.type === type);
  if (record.message.stop_reason !== 'end_turn' || !has('text') || has('tool_use')) return;
  pushEvent(pass, idOf(pass, offset, 0, 'report'), 'report', {}, { text: textBlocks(content) });
}

/** @returns {'started' | 'sent' | 'stopped' | null} what a tool result answers: a tool_use of this call, else its own fields */
function resultKind(pass, toolUseId, structured) {
  if (pass.starts.has(toolUseId)) return 'started';
  if (pass.sends.has(toolUseId)) return 'sent';
  if (pass.stops.has(toolUseId)) return 'stopped';
  if (typeof structured.agentId === 'string') return 'started';
  if ('success' in structured && 'message' in structured) return 'sent';
  return structured.task_type === 'local_agent' ? 'stopped' : null;
}

function sendOutcome(structured, text, isError) {
  if (isError || structured.success === false) return 'error';
  return typeof structured.resumedAgentId === 'string' || text.includes(RESUMED_TEXT) ? 'resumed' : 'queued';
}

function readResult(pass, offset, index, block, result) {
  const structured = asObject(result);
  const text = resultText(block.content);
  const toolUseId = block.tool_use_id;
  const kind = resultKind(pass, toolUseId, structured);
  if (kind === null) return;
  const id = idOf(pass, offset, index, kind);
  const isError = block.is_error === true;
  if (kind === 'sent') return pushEvent(pass, id, kind, { toolUseId, outcome: sendOutcome(structured, text, isError) });
  if (kind === 'stopped') return pushEvent(pass, id, kind, { toolUseId, ok: !isError });
  const childId = firstString(structured.agentId) ?? AGENT_ID_TEXT.exec(text)?.[1] ?? null;
  if (!isError) return pushEvent(pass, id, kind, { toolUseId, childId, ...pick(structured, ['status', 'resolvedModel']) });
  if (!pass.starts.has(toolUseId)) return;
  pushEvent(pass, id, kind, { toolUseId }, { error: redact(text).slice(0, ERROR_MAX_CHARS).replace(TRAILING_HIGH_SURROGATE, '') });
}

/** The `notice` event of a task notification: its ids, status and whether it is interim, never its result text. */
function pushNotice(pass, id, text) {
  const notice = noticeOf(text);
  if (notice === null) return countUnknown(pass);
  pushEvent(pass, id, 'notice', notice);
}

/** @returns {string | null} a peer's agent id: `origin.from`, else the `<agent-message from>` of its text */
function peerOf(origin, text) {
  if (typeof origin.from === 'string' && AGENT_ID.test(origin.from)) return origin.from;
  return PEER_FROM.exec(text)?.[1] ?? null;
}

/** A message by its `origin.kind`: `receive` (coordinator, peer), `owner` (human) or `notice` (task-notification). */
function pushMessage(pass, offset, origin, text, isQueued) {
  const via = isQueued ? 'queued' : 'resume';
  const receiveId = idOf(pass, offset, 0, 'receive');
  switch (origin.kind) {
    case 'coordinator': return pushEvent(pass, receiveId, 'receive', { from: MAIN, via }, { text });
    case 'peer': return pushEvent(pass, receiveId, 'receive', { from: peerOf(origin, text), via }, { text });
    case 'human': return pushEvent(pass, idOf(pass, offset, 0, 'owner'), 'owner', { via: isQueued ? 'queued' : 'typed' }, { text });
    case 'task-notification': return pushNotice(pass, idOf(pass, offset, 0, 'notice'), text);
    default: return countUnknown(pass);
  }
}

/** A user text or a queued command; a user text with no `origin` (a brief, a reminder) gives nothing. */
function readMessage(pass, offset, origin, text, isQueued) {
  if (text === null || (origin === undefined && isQueued)) countUnknown(pass);
  else if (origin !== undefined) pushMessage(pass, offset, asObject(origin), text, isQueued);
}

function readUser(pass, offset, record) {
  noteSelf(pass, record);
  const content = record.message?.content;
  const hasResults = Array.isArray(content) && content.some((block) => block?.type === 'tool_result');
  if (!hasResults) return readMessage(pass, offset, record.origin, messageText(content), false);
  content.forEach((block, index) => {
    if (block?.type === 'tool_result') readResult(pass, offset, index, block, record.toolUseResult);
    else if (block?.type !== 'text' && block?.type !== 'image') countUnknown(pass);
  });
}

/** One parsed line; it holds a read mark outside any string, so it is an object or an array, never null. */
function readRecord(pass, offset, record) {
  noteTime(pass, record.timestamp);
  const { type, attachment } = record;
  if (type === 'assistant') readAssistant(pass, offset, record);
  else if (type === 'user') readUser(pass, offset, record);
  else if (type === 'attachment' && attachment?.type === 'queued_command') {
    readMessage(pass, offset, attachment.origin, messageText(attachment.prompt), true);
  }
}

/** One whole line: parsed only when small and holding a read mark; any other line gives only its timestamp. */
function readLine(pass, { offset, text }) {
  if (text === null) return void (pass.unparsed += 1);
  const isOversize = text.length > MAX_PARSE_CHARS;
  if (isOversize || !READ_MARKS.some((mark) => text.includes(mark))) {
    if (isOversize) pass.unparsed += 1;
    return noteTime(pass, TIMESTAMP.exec(text)?.[1]);
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    return void (pass.unparsed += 1); // a torn or foreign line: counted, nothing else read from it
  }
  readRecord(pass, offset, record);
}

function pushUsage(pass, lines) {
  const { models, efforts } = pass.usage; // spread first, so each total keeps its place in the event
  const fields = { ...pass.usage, models: Object.fromEntries(models), efforts: Object.fromEntries(efforts), lines };
  pushEvent(pass, `${pass.author}:usage:${pass.startOffset}`, 'usage', { ...fields, unknown: pass.unknown, unparsed: pass.unparsed });
}

/**
 * Reads whole lines of one transcript, in file order, into store events; the same lines give the same events and ids.
 * @param {string} author - `main` for the session transcript, else the agent id
 * @param {{ offset: number, text: string | null }[]} lines - whole lines; `text: null` is one the reader skipped as too long
 * @param {object} options - `meta` (`{}` when none), `startOffset` (0 gives `self`), the earlier calls' `lastAt`, `lastMessageId`
 * @returns {object} `{ events, unknown, unparsed, firstAt, lastAt, lastMessageId }`: the events (`usage` last), the call's counts
 */
export function eventsOf(author, lines, { meta = {}, startOffset, lastAt = null, lastMessageId = null }) {
  const usage = { calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, models: new Map(), efforts: new Map(),
    firstAt: null, lastAt: null };
  const pass = { author, meta, startOffset, events: [], unknown: 0, unparsed: 0, at: lastAt, oldestAt: null, newestAt: null,
    hasSelf: startOffset !== 0, starts: new Set(), sends: new Set(), stops: new Set(), lastMessageId, usage };
  for (const line of lines) readLine(pass, line);
  if (lines.length > 0) pushUsage(pass, lines.length);
  const { events, unknown, unparsed, oldestAt, newestAt } = pass;
  return { events, unknown, unparsed, firstAt: oldestAt, lastAt: newestAt ?? lastAt, lastMessageId: pass.lastMessageId };
}
