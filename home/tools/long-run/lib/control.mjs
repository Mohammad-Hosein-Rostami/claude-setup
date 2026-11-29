// Purpose: the owner's control of a run (spec 7.8, 19.2): the files in `<run>/control/` (PAUSE, STOP, <id>.pause, <id>.stop,
//   <id>.takeover, and the message and ask files of inbox.mjs), the driver's reader of them, the check that a session is open in a
//   terminal, and the lines that open a step's session by hand.
// Exports: TELL_MAX_BYTES, OPEN_WINDOW_MS, requestControl, clearControl, queueTell, makeControl, hasTranscript, sessionLooksOpen,
//   takeoverLines.
// Invariants: control is files only, so any terminal (or a controller session) can steer a run without talking to the driver;
//   ids are checked before they become file names; a tell message is at most TELL_MAX_BYTES and is one file of its own
//   (inbox.mjs, written whole by rename, so two `tell`s at once never mix; audit H14); a message is a `tell` or the owner's
//   `answer` to the question the step waits on (that question kept with it, at most QUESTION_MAX_BYTES) or an `approve` of a
//   step that waits for approval, which the wait takes only when no other unread message waits (the change request wins); a
//   `tell --now` is marked `now: true`, and the driver ends the boss at its next safe point for it while the boss has not
//   read it; a `<id>.tell` file of JSON lines from an older runner, or a line without a kind, is still read as a `tell`; the
//   message hook marks a message the boss read after a tool call (inbox.mjs), so a waiting or new start counts only unread
//   messages, the next start takes all of the unit's messages (putting the unread ones, or all of them for a fresh session,
//   in its prompt) and the unit's final drops the read ones and the unit's open asks (`long-run ask`); resume clears only
//   pause, stop and takeover files, never messages, markers, asks or `hook-ok`; printed commands quote the folder for the
//   shell they are meant for, so a `'` or a space in a path stays one argument.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { PRIVATE_FILE_MODE } from '../../account/lib/private-fs.mjs';
import { ID_PATTERN } from './job.mjs';
import {
  QUESTION_MAX_BYTES, TELL_MAX_BYTES, cutToBytes, messageFiles, openAsks, readByBoss, readMessages, removeAsks, removeMessage, writeMessage,
} from './inbox.mjs';

export { TELL_MAX_BYTES }; // its home is inbox.mjs, beside the file cap the hook reads; still exported here as before

/** A transcript written to within this window counts as an open session (spec 7.8). */
export const OPEN_WINDOW_MS = 60 * 1000;
const RUN_FILES = { pause: 'PAUSE', stop: 'STOP' };
const UNIT_KINDS = ['pause', 'stop', 'takeover'];
// The only files resume clears: a unit's pause, stop or takeover request (an allowlist, so messages and markers stay).
const UNIT_SIGNAL_FILE = new RegExp(`\\.(?:${UNIT_KINDS.join('|')})$`);

function checkId(unitId) {
  if (!ID_PATTERN.test(unitId)) throw new Error(`not a step id: ${String(unitId).slice(0, 60)}`);
}

const unitFile = (paths, unitId, kind) => {
  checkId(unitId);
  return join(paths.control, `${unitId}.${kind}`);
};

/**
 * Asks the driver to pause, stop or take over a run or one step.
 * @param {Record<string, string>} paths runPaths().
 * @param {'pause' | 'stop' | 'takeover'} kind what to do (takeover needs a step).
 * @param {string | null} unitId the step or item, or null for the whole run.
 */
export function requestControl(paths, kind, unitId) {
  const path = unitId === null ? join(paths.control, RUN_FILES[kind]) : unitFile(paths, unitId, kind);
  writeFileSync(path, `${new Date().toISOString()}\n`, { mode: PRIVATE_FILE_MODE });
}

/** Removes every pause, stop and takeover file (resume does this); messages, their markers, asks and `hook-ok` stay. */
export function clearControl(paths) {
  if (!existsSync(paths.control)) return;
  for (const name of readdirSync(paths.control)) {
    if (Object.values(RUN_FILES).includes(name) || UNIT_SIGNAL_FILE.test(name)) rmSync(join(paths.control, name), { force: true });
  }
}

/**
 * Queues an owner message for a step, as one file of its own.
 * @param {Record<string, string>} paths runPaths().
 * @param {string} unitId the step or item.
 * @param {string} message the message, at most TELL_MAX_BYTES bytes.
 * @param {{kind?: 'tell' | 'answer' | 'approve', question?: string | null, now?: boolean}} options `answer` with the question it
 *   answers (cut to QUESTION_MAX_BYTES), `approve` (the `approve` command), or a plain `tell`; `now` marks a `tell --now`.
 * @throws {Error} for an empty or too long message.
 */
export function queueTell(paths, unitId, message, { kind = 'tell', question = null, now = false } = {}) {
  const text = String(message ?? '').trim();
  if (text === '') throw new Error('the message is empty');
  if (Buffer.byteLength(text) > TELL_MAX_BYTES) throw new Error(`the message is over ${TELL_MAX_BYTES} bytes`);
  const record = { at: new Date().toISOString(), message: text, kind, ...(question === null ? {} : { question: cutToBytes(question, QUESTION_MAX_BYTES) }), ...(now ? { now: true } : {}) };
  writeMessage(paths.control, unitId, record);
}

/**
 * Removes every message file of a unit with its markers; returns the messages the boss has not read (all of them with
 * `includeRead`, for a fresh session that never saw any), oldest first.
 */
function takeTells(paths, unitId, { includeRead = false } = {}) {
  const messages = [];
  for (const file of messageFiles(paths.control, unitId)) {
    if (includeRead || !readByBoss(file)) messages.push(...readMessages(file));
    removeMessage(file);
  }
  return messages;
}

/**
 * Takes the owner's approval of a unit that waits for it: removes its unread `approve` messages and returns true when no other
 * unread message waits; with one waiting (a change request: an `answer` or a `tell`) it returns false and that message stays
 * for the next start. A file that gives no message (inbox.mjs readMessages) is no approval.
 */
function takeApproval(paths, unitId) {
  const unread = messageFiles(paths.control, unitId).filter((file) => !readByBoss(file));
  const approvals = unread.filter((file) => {
    const messages = readMessages(file);
    return messages.length > 0 && messages.every((one) => one.kind === 'approve');
  });
  for (const file of approvals) removeMessage(file);
  return approvals.length > 0 && approvals.length === unread.length;
}

/**
 * The driver's view of the control files.
 * @param {Record<string, string>} paths runPaths().
 * @returns {{runSignal: () => 'pause' | 'stop' | null, unitSignal: (id: string) => 'pause' | 'stop' | 'takeover' | null,
 *   hasTell: (id: string) => boolean, hasUrgentTell: (id: string) => boolean,
 *   takeTells: (id: string, options?: {includeRead?: boolean}) => {message: string, kind: string, question: string | null}[],
 *   takeApproval: (id: string) => boolean, dropRead: (id: string) => void, readByBossNames: (id: string) => string[],
 *   openAsks: (id: string) => {file: string, at: string | null, question: string}[], dropAsks: (id: string) => void}} `hasTell`:
 *   a message the boss has not read waits; `hasUrgentTell`: one of those is a `tell --now`; `takeApproval`: see takeApproval
 *   above (step.mjs gate, after an approval wait); `dropRead` removes the read ones
 *   with their markers (the unit's final); `readByBossNames`: the file names of the messages the boss has read; `openAsks`:
 *   the questions the unit asked with `long-run ask` and nobody answered yet (inbox.mjs); `dropAsks` removes them (the unit's
 *   final).
 */
export function makeControl(paths) {
  const readFiles = (unitId) => messageFiles(paths.control, unitId).filter(readByBoss);
  return {
    runSignal: () => (existsSync(join(paths.control, RUN_FILES.stop)) ? 'stop' : existsSync(join(paths.control, RUN_FILES.pause)) ? 'pause' : null),
    unitSignal: (unitId) => UNIT_KINDS.find((kind) => existsSync(unitFile(paths, unitId, kind))) ?? null,
    hasTell: (unitId) => messageFiles(paths.control, unitId).some((file) => !readByBoss(file)),
    hasUrgentTell: (unitId) => messageFiles(paths.control, unitId).some((file) => !readByBoss(file) && readMessages(file).some((one) => one.now)),
    takeTells: (unitId, options) => takeTells(paths, unitId, options),
    takeApproval: (unitId) => takeApproval(paths, unitId),
    dropRead: (unitId) => { for (const file of readFiles(unitId)) removeMessage(file); },
    readByBossNames: (unitId) => readFiles(unitId).map((file) => basename(file)),
    openAsks: (unitId) => openAsks(paths.control, unitId),
    dropAsks: (unitId) => removeAsks(openAsks(paths.control, unitId).map((one) => one.file)),
  };
}

const configDirOf = (env) => env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude');

/** The stats of every transcript of `sessionId` (Claude Code keeps it at `<config>/projects/<project>/<session>.jsonl`). */
function transcriptStats(configDir, sessionId) {
  const projects = join(configDir, 'projects');
  if (!existsSync(projects)) return [];
  return readdirSync(projects).flatMap((project) => statSync(join(projects, project, `${sessionId}.jsonl`), { throwIfNoEntry: false }) ?? []);
}

const transcriptFresh = (configDir, sessionId, now) => transcriptStats(configDir, sessionId).some((stat) => now.getTime() - stat.mtimeMs < OPEN_WINDOW_MS);

/**
 * Whether Claude Code has a transcript of `sessionId`, so `--resume` can find it (a crash before the spawn, or the 30-day
 * transcript cleanup, leaves none).
 * @param {{sessionId: string, env?: object}} session
 * @returns {boolean}
 */
export const hasTranscript = ({ sessionId, env = process.env }) => transcriptStats(configDirOf(env), sessionId).length > 0;

function processHolds(sessionId, platform, runner) {
  const run = platform === 'win32'
    ? runner('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }'], { encoding: 'utf8', windowsHide: true })
    : runner('ps', ['-axo', 'pid,args'], { encoding: 'utf8' });
  if (run.status !== 0) return false;
  return String(run.stdout).split('\n').some((line) => line.includes(sessionId));
}

/**
 * Why a session looks open in a terminal (its transcript changed in the last minute, or a process names its id), or null.
 * @param {{sessionId: string, env?: object, now?: Date, platform?: string, runner?: Function}} check `runner` stands in for spawnSync.
 * @returns {string | null}
 */
export function sessionLooksOpen({ sessionId, env = process.env, now = new Date(), platform = process.platform, runner = spawnSync }) {
  if (transcriptFresh(configDirOf(env), sessionId, now)) return `its transcript changed in the last ${OPEN_WINDOW_MS / 1000} s`;
  if (processHolds(sessionId, platform, runner)) return 'a running process names its session id';
  return null;
}

const quoteZsh = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;
const quotePowerShell = (text) => `'${String(text).replace(/'/g, "''")}'`;

/**
 * The lines that open a step's session by hand, with its account and folder.
 * @param {{account: string, folder: string, sessionId: string, model: string, platform?: string}} session
 * @returns {string[]} three zsh lines, or one PowerShell line on win32.
 */
export function takeoverLines({ account, folder, sessionId, model, platform = process.platform }) {
  const resume = `claude --resume ${sessionId} --model ${model}`;
  if (platform === 'win32') return [`claude-as ${account}; Set-Location -LiteralPath ${quotePowerShell(folder)}; ${resume}`];
  return [`claude-as ${account}`, `cd ${quoteZsh(folder)}`, resume];
}
