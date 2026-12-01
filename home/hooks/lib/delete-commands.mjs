// Judges the deletes in one shell command for the delete-guard hook (ADR 0054): rm, unlink and mv, also behind sudo, env, nohup,
// timeout and the other wrappers (read by delete-wrappers.mjs) and inside `sh -c`, eval and `env -S`, are resolved to their real targets
// and refused when a target is a protected place (delete-targets.cjs, plus the home rules for a session HOME that is not the
// real home), a name that neither this command nor the environment sets (an export from an earlier Bash call is gone), or a
// recursive target the guard cannot place.
// delete-tools.mjs reads find -delete and -exec commands (in delete-find.mjs), rsync --delete and --remove-source-files,
// git clean -ff and xargs; delete-nested.mjs reads trap, ssh, scripts run by name, function bodies and text fed to a shell
// (heredoc, pipe, `<<<`, `<`).
// Exports: judgeCommand(command, { cwd, env, depth }) -> { reason } | null; mayDelete(text) -> boolean (the hook's prefilter).
// Words are resolved by delete-values.mjs, rm, unlink and mv words read by delete-ops.mjs and each resolved target judged by
// delete-places.mjs; this file walks the commands.
// cwd follows cd, pushd and popd; a cd inside ( ) or { } leaves it unknown. A cwd reached through `~` or a `$` keeps that origin
// (cwdThrough) until a cd to an absolute written-out path.
// Invariants: the command is model text: lexed by shell-lexer.mjs, never evaluated or run. No error is caught to hide it: it
//   reaches the hook, which allows the call (ADR 0054 item 4). A text nested deeper than MAX_DEPTH, or with `$(` open more than
//   MAX_NESTING deep, is not parsed, so the walk stays bounded: when it may delete it counts as one recursive delete of an unknown
//   target, else it is free.
import { isAbsolute, resolve } from 'node:path';
import { MAX_SCRIPTS, judgeNestedForm, judgeShellInput, judgeTraps, redirectsOf } from './delete-nested.mjs';
import { judgeDelete } from './delete-ops.mjs';
import { firstFound, sessionHomesOf, targetReason } from './delete-places.mjs';
import { judgeTool } from './delete-tools.mjs';
import { EMPTY, FRESH, MAX_VALUES, UNKNOWN, UNKNOWN_VALUE, isUnderFresh, joinValues, matchingEnd, prepare, resolveWord,
  tildeValues, wordValues } from './delete-values.mjs';
import { ASSIGNMENT, commandStart, judgeSplitString } from './delete-wrappers.mjs';
import { MAX_NESTING, heredocs, lexShell } from './shell-lexer.mjs';
import { DECLARERS, MKTEMP_WORD, basenameOf, unquote, withoutRedirects } from './shell-words.mjs';

const MAX_DEPTH = 3; // sh -c, eval, env -S and $(..) bodies judged inside each other; a deeper text is not parsed (judgeText)
const NESTED_OP = 'a nested delete'; // the op a refusal names for a text nested deeper than MAX_DEPTH
// a word that may start a delete the guard reads; a command without one is allowed at once unless it names a path or runs
// env -S text (namesPathCommand)
const MAY_DELETE = /\b(rm|unlink|mv|find|rsync|clean|xargs|eval|trap|ssh|source|sh|bash|zsh|dash)\b|(^|[;&|(\s])\.\s|\.(sh|bash|zsh)\b/;
const QUOTING = /["'\\]/g;
const UNKNOWN_TEXT = '$RANDOM'; // an unknown part, written back into the text a nested shell reads
const DELETERS = new Set(['rm', 'unlink', 'mv']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const CWD_MOVERS = new Set(['cd', 'pushd', 'popd']);
const READERS = new Set(['read', 'mapfile', 'readarray']);
const LEADING_WORDS = new Set(['{', '}', '!', 'if', 'then', 'do', 'else', 'elif', 'while', 'until']);
const FUNCTION_WORD = 'function'; // `function NAME { .. }`: the name is no command, the body is judged where it is defined
const NAME = /^[A-Za-z_]\w*$/;
const commandName = (raw) => basenameOf(unquote(raw ?? ''));
// delete-nested.mjs's way back into the walk (function declarations are hoisted, so this is complete before any call)
const WALKERS = { judgeText, shellContext, textsOf };

/**
 * The prefilter: whether a text may hold a delete the guard reads. It is tested as written and again with quotes and
 * backslashes stripped, so `"r"m` and `r\m` count (ADR 0054 item 5).
 * @param {string} text a command, or a text nested in one
 * @returns {boolean} false when the text can hold no delete, so it needs no parsing
 */
export function mayDelete(text) {
  return [text, text.replace(QUOTING, '')].some((copy) => MAY_DELETE.test(copy) || namesPathCommand(copy));
}

/** Whether a command runs by a path (`./cleanup`, `sudo /opt/x`: a script with a shell shebang is read) or runs env -S text. Linear. */
function namesPathCommand(text) {
  return text.split(/[;&|()\n]/).some((part) => {
    const words = part.split(/\s+/).filter(Boolean);
    let i = 0;
    while (ASSIGNMENT.test(words[i] ?? '')) i++;
    const at = commandStart(words, i);
    return (words[at] ?? '').includes('/') || commandName(words[at]) === 'env'; // an env -S: its text is the command, so it is read
  });
}

/** `NAME=value` -> [name, values]; an assignment never globs, and `+=` is unknown. */
function assignmentOf(raw, ctx) {
  const [whole, name, append] = ASSIGNMENT.exec(raw);
  const values = append === '+' ? [UNKNOWN_VALUE] : resolveWord(raw.slice(whole.length), ctx);
  return [name, values.map((value) => ({ ...value, glob: false }))];
}

/** The words after any wrappers (see delete-wrappers.mjs); `NAME=value` words of `sudo` and `env` join `prefix`. */
function unwrap(words, prefix, ctx) {
  return words.slice(commandStart(words, 0, (word) => prefix.push(assignmentOf(word, ctx))));
}

/** The texts a nested shell reads from these words, joined by spaces; unknown parts become UNKNOWN_TEXT, FRESH the mktemp word. */
function textsOf(words, ctx) {
  let results = [EMPTY];
  for (const [index, word] of words.entries()) {
    const values = wordValues(word, ctx);
    results = joinValues(results, index === 0 ? values : values.map((value) => ({ ...value, text: ` ${value.text}` })), true);
  }
  return results.map(({ text }) => text.replaceAll(UNKNOWN, UNKNOWN_TEXT).replaceAll(FRESH, MKTEMP_WORD));
}

/** A `sh -c` shell sees exported and environment names and the call's own `NAME=value` words; `$0`, `$1`.. are its words. */
function shellContext(args, prefix, ctx) {
  const vars = new Map([...ctx.vars].filter(([name]) => ctx.exported.has(name) || typeof ctx.env[name] === 'string'));
  for (const [name, values] of prefix) vars.set(name, values);
  const positional = args.map((word) => wordValues(word, ctx));
  return { ...ctx, depth: ctx.depth + 1, vars, exported: new Set(vars.keys()), positional, groups: [] };
}

/** `sh|bash|zsh|dash [options] -c '<text>' [$0 $1 ..]`: the text judged one level deeper; without -c, a script by name (delete-nested.mjs). */
function judgeShell(args, prefix, ctx) {
  let hasText = false;
  let i = 0;
  for (; i < args.length && /^[-+]./.test(unquote(args[i])); i++) {
    const flag = unquote(args[i]);
    if (/^[-+][oO]$/.test(flag)) i++;
    else if (/^-[^-]*c/.test(flag)) hasText = true;
  }
  if (!hasText) return judgeShellInput(args, prefix, ctx, WALKERS);
  if (i >= args.length) return null;
  const inner = shellContext(args.slice(i + 1), prefix, ctx);
  return firstFound(textsOf([args[i]], ctx), (text) => judgeText(text, inner));
}

/**
 * The folder a cd, pushd or popd word leads to: FRESH under a mktemp folder (not when it climbs out with `..`), null when the
 * guard cannot place it.
 */
function placeOf(text, cwd) {
  if (isUnderFresh(text)) return FRESH;
  if (text === '') return cwd;
  if (text.includes(UNKNOWN) || text.includes(FRESH)) return null;
  if (isAbsolute(text)) return resolve(text);
  return cwd === null || cwd === FRESH ? cwd : resolve(cwd, text);
}

function moveCwd(name, args, ctx) {
  const word = args.find((arg) => !/^-[LPe@]+$/.test(unquote(arg)));
  const isUnknown = name === 'popd' || (word === undefined ? name === 'pushd' : /^[-+]/.test(unquote(word)));
  const values = isUnknown ? [UNKNOWN_VALUE] : word === undefined ? tildeValues('', ctx) : wordValues(word, ctx);
  const [value] = values;
  const isPlaced = values.length === 1 && value.lost === null && !value.glob;
  ctx.cwd = isPlaced ? placeOf(value.text, ctx.cwd) : null;
  // a relative cd keeps the origin of the cwd it starts from (ADR 0054 item 6)
  if (isPlaced && value.through !== null) ctx.cwdThrough = `cd ${value.through}`;
  else if (isPlaced && isAbsolute(value.text)) ctx.cwdThrough = null;
  if (ctx.groups.length > 0) ctx.groups[ctx.groups.length - 1] = true;
}

function declare(name, args, ctx) {
  const isExport = name === 'export' || args.some((word) => /^-\w*x/.test(word));
  for (const word of args.filter((arg) => !arg.startsWith('-'))) {
    const [varName, values] = ASSIGNMENT.test(word) ? assignmentOf(word, ctx) : [unquote(word), null];
    if (values !== null) ctx.vars.set(varName, values);
    if (isExport) ctx.exported.add(varName);
  }
}

function loopOver([name = '', keyword = '', ...words], ctx) {
  if (!NAME.test(unquote(name))) return;
  const values = unquote(keyword) === 'in' ? words.flatMap((word) => wordValues(word, ctx)) : [UNKNOWN_VALUE];
  ctx.vars.set(unquote(name), values.length > MAX_VALUES ? [UNKNOWN_VALUE] : values);
}

/** read, mapfile and readarray set their names from input the guard cannot see: unknown. */
function readInto(args, ctx) {
  for (const name of args.map(unquote).filter((word) => NAME.test(word))) ctx.vars.set(name, [UNKNOWN_VALUE]);
}

function judgeCall(words, prefix, ctx) {
  const unwrapped = unwrap(words, prefix, ctx);
  const [command, ...args] = unwrapped;
  const name = commandName(command);
  if (DELETERS.has(name)) return judgeDelete(name, args, ctx);
  if (SHELLS.has(name)) return judgeShell(args, prefix, ctx);
  if (name === 'env') return judgeSplitString(unwrapped, prefix, ctx, WALKERS); // commandStart stops only at an env with -S
  if (name === 'eval') return firstFound(textsOf(args, ctx), (text) => judgeText(text, { ...ctx, depth: ctx.depth + 1 }));
  const toolReason = judgeTool(name, args, ctx, { judgeText, judgeCall, mayDelete, unwrap });
  if (toolReason !== undefined) return toolReason;
  const nestedReason = judgeNestedForm(unwrapped, prefix, ctx, WALKERS);
  if (nestedReason !== undefined) return nestedReason;
  if (CWD_MOVERS.has(name)) moveCwd(name, args, ctx);
  else if (DECLARERS.has(name)) declare(name, args, ctx);
  else if (name === 'for') loopOver(args, ctx);
  else if (READERS.has(name)) readInto(args, ctx);
  return null;
}

/** Opens a group for `(` or `{`; closing one after a cd inside it leaves cwd unknown (the plan's rule). */
function moveGroup(mark, ctx) {
  if (mark === '(' || mark === '{') ctx.groups.push(false);
  else if (ctx.groups.pop() === true) ctx.cwd = null;
}

/** Follows the ( ) and { } around a segment and drops its leading reserved words (`if`, `do`, `{` ...) and `function NAME`. */
function enterGroups(seg, ctx) {
  for (const mark of seg.joinedBy ?? '') {
    if (mark === '(' || mark === ')') moveGroup(mark, ctx);
  }
  let start = 0;
  for (; start < seg.length && (LEADING_WORDS.has(seg[start]) || seg[start] === FUNCTION_WORD); start++) {
    if (seg[start] === FUNCTION_WORD) start++;
    else if (seg[start] === '{' || seg[start] === '}') moveGroup(seg[start], ctx);
  }
  return seg.slice(start);
}

function judgeSegment(seg, ctx) {
  const raw = enterGroups(seg, ctx);
  ctx.pipedHeredoc = seg.piped === true ? (ctx.redirects?.feeds ?? null) : null; // what a `cat`, `echo` or `printf` feeds
  ctx.redirects = redirectsOf(raw, ctx, WALKERS);
  const words = withoutRedirects(raw);
  if (seg.arrayList === true) {
    const name = ASSIGNMENT.exec(seg.gluedTo ?? '')?.[1]; // `X=(a b)`: an array, its elements unknown here
    if (name !== undefined) ctx.vars.set(name, [UNKNOWN_VALUE]);
    return null;
  }
  const first = words.findIndex((word) => !ASSIGNMENT.test(word));
  const assignments = words.slice(0, first === -1 ? words.length : first).map((word) => assignmentOf(word, ctx));
  if (first !== -1) return judgeCall(words.slice(first), assignments, ctx);
  for (const [name, values] of assignments) ctx.vars.set(name, values);
  return null;
}

/**
 * Puts back the whole `$(..)` that the lexer splits off a word (it keeps only the `$`), so a reason names the word as written
 * (`$(ls -d build*)`); the word resolves to the same unknown part. The lexer keeps each word as written, a segment's words in
 * order and the segments in the order they start, so each word is looked up in `text` after the one before it.
 */
function restoreSubstitutions(text, segs) {
  let segStart = 0;
  for (const seg of segs) {
    let at = segStart;
    for (const [index, word] of seg.entries()) {
      at = text.indexOf(word, at);
      if (at === -1) break;
      if (index === 0) segStart = at + 1;
      let end = at + word.length;
      if (word.endsWith('$') && text[end] === '(' && text[end - 2] !== '\\') {
        end = matchingEnd(text, end, '(', ')');
        seg[index] = text.slice(at, end);
      }
      at = end;
    }
  }
}

/**
 * The deepest the `$(` of a text are open at once (quoting is ignored). One cheap pass before lexing, because the cost of the
 * walk grows with the square of the nesting.
 */
function substitutionDepth(text) {
  let depth = 0;
  let deepest = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '$' && text[i + 1] === '(') deepest = Math.max(deepest, ++depth);
    else if (text[i] === ')' && depth > 0) depth--;
  }
  return deepest;
}

/**
 * Judges each command of a text in order; `$(..)` bodies inside double quotes run in a copy of the context. A text nested
 * deeper than MAX_DEPTH, or with `$(` open more than MAX_NESTING deep, is not parsed: when it may delete it counts as one
 * recursive delete of an unknown target (ADR 0054 item 4).
 */
function judgeText(command, ctx) {
  if (ctx.depth > MAX_DEPTH || substitutionDepth(command) > MAX_NESTING) {
    const unknownDelete = { op: NESTED_OP, word: command, value: UNKNOWN_VALUE, recursive: true };
    return mayDelete(command) ? targetReason(unknownDelete, ctx) : null;
  }
  ctx.heredocs = command.includes('<<') ? heredocs(command) : []; // each `<<` of this text takes one (delete-nested.mjs)
  const text = prepare(command);
  const { rawSegs, nested } = lexShell(text);
  restoreSubstitutions(text, rawSegs);
  const subshell = () => ({ ...ctx, depth: ctx.depth + 1, vars: new Map(ctx.vars), groups: [] });
  const judgeInOrder = ([index, seg]) => {
    ctx.pipedFrom = seg.piped === true ? (rawSegs[index - 1] ?? null) : null;
    return judgeSegment(seg, ctx);
  };
  return firstFound(nested, (body) => judgeText(body, subshell())) ?? firstFound(rawSegs.entries(), judgeInOrder);
}

/**
 * Judges the deletes of one shell command.
 * @param {string} command the Bash command text (model text: lexed, never run)
 * @param {{ cwd: unknown, env: Record<string, string | undefined>, depth?: number }} options cwd from the hook input (unknown
 *   unless an absolute path), env the hook's environment (process.env), depth the nesting already judged
 * @returns {{ reason: string } | null} a `delete guard:` reason when a delete must be refused, else null
 * @throws {Error} when a file-system read fails in an unexpected way (the hook then allows the call)
 */
export function judgeCommand(command, { cwd, env, depth = 0 }) {
  const ctx = {
    cwd: typeof cwd === 'string' && isAbsolute(cwd) ? cwd : null,
    cwdThrough: null,
    env,
    depth,
    vars: new Map(),
    exported: new Set(),
    positional: null,
    groups: [],
    pipedFrom: null, // the raw words of the command whose output a `|` feeds into the one judged now (xargs reads them)
    sessionHomes: sessionHomesOf(env),
    budget: { scripts: MAX_SCRIPTS }, // script reads left (delete-nested.mjs); every copy of the context shares this one object
    written: new Map(), // path -> the heredoc body a `cat` or `tee` of this command wrote there, shared the same way
    traps: [], // trap texts, judged after the walk (judgeTraps in delete-nested.mjs); shared the same way
  };
  const reason = judgeText(command, ctx) ?? judgeTraps(ctx, WALKERS);
  return reason === null ? null : { reason };
}
