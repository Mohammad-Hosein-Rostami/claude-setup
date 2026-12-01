// Pure shell-text parsing for delete-commands.mjs: no I/O, never evaluates anything.
// Exports: tokenize(command) -> {segs, nested}; segments(command) -> string[][]; stripHeredocs(command);
// redirectLength(word); OUTPUT_REDIRECT; GIT_TOPLEVEL_WORD; MKTEMP_WORD; QUOTED_MARK; lex(command) (same shape as tokenize, from shell-lexer.mjs); unquote, basenameOf, flagsOf;
// backtickAssignedNames(command); DECLARERS.
// Unquoted brace expressions are expanded the way bash does (`rm {-rf,x}` is `rm -rf x`), never in an assignment in front of the command;
// a segment flags the words whose braces cannot be listed (`.unlistedBraces`) and those holding a `$NAME` outside quotes (`.bareWords`),
// and keeps the operators that came before its first word (`.joinedBy`: `&&`, `;`, `(`, `)&&` ...).
// Words are unquoted the way a shell does: an unquoted backslash escapes the next character (`pu\sh` is `push`, `\/` is `/`,
// `\;` is a literal `;` word, a backslash-newline vanishes); inside double quotes a backslash only escapes `\ " $ \``.
// A quoted word that merely looks like a redirection (`">"`) gets QUOTED_MARK in front, so it stays a plain argument;
// an unquoted operator glued to a word (`.env>out`, `cat<.env`) is split off into its own word.
// A `$(...)` body is its own segment, but the words after its closing `)` continue the segment that held the `$`.
// Invariants: every pass is linear (or n log n) in the command length; a heredoc without a terminator line is left
// in place (so its body is still checked) rather than guessed at.

import { ANSI_C_WORD, decodeAnsiC } from './ansi-c.mjs';
import { expandRawBraces, hasUnquotedReference } from './braces.mjs';
import { markArrayList, markGlued, markJoin, markPiped, opensArrayList } from './segment-marks.mjs';
import { isSimpleSubstitutionBody, lexShell } from './shell-lexer.mjs';

// Alternation order matters: `&&`/`||` first, then words (a word may be `&>` or follow `>`), then single separators.
const WORD = '(?:"(?:\\\\[\\s\\S]|[^"\\\\])*"|' + ANSI_C_WORD + '|\'[^\']*\'|\\\\[\\s\\S]|(?<=[<>])&|(?<=>)\\||&(?=>)|[^\\s;|&()`\\\\])+';
const TOKEN = new RegExp(`(&&|\\|\\|)|(${WORD})|(;|\\||\\n|&|\\(|\\)|\`)`, 'g');
const LINE_CONTINUATION_ONLY = /^(?:\\\r?\n)+$/;
const DOUBLE_QUOTE_ESCAPABLE = '\\"$`';
// `$(git rev-parse --show-toplevel)` and its backtick form: the project root, replaced by one word so `cd` can follow it
export const GIT_TOPLEVEL = /\$\(\s*git\s+rev-parse\s+--show-toplevel\s*\)|`\s*git\s+rev-parse\s+--show-toplevel\s*`/g;

// the file descriptor a redirection may name in front of its operator: a number (`2>`) or a variable bash assigns a free one to (`{fd}>f`)
const DESCRIPTOR = String.raw`(?:\d*|\{[A-Za-z_]\w*\})`;
const REDIRECT_LIKE = new RegExp(String.raw`^(?:${DESCRIPTOR}[<>]|&>)`);
/** Prefix for a quoted word that only looks like a redirection (`">"`, `"2>"`): bash passes it on as a plain argument. */
export const QUOTED_MARK = '\u0001';

/** Stands in for `$(git rev-parse --show-toplevel)`; the `$` keeps it "unknown" for everything except `cd`. */
export const GIT_TOPLEVEL_WORD = '$__GIT_TOPLEVEL__';

/** Index of the `"` that closes the double-quoted text starting after `from`, or -1 when it is not closed. */
function closingDoubleQuote(word, from) {
  for (let i = from; i < word.length; i++) {
    if (word[i] === '\\') i++;
    else if (word[i] === '"') return i;
  }
  return -1;
}

/** Index of the `'` that closes the `$'...'` text starting after `from` (a backslash escapes the next character), or -1. */
function ansiCClose(word, from) {
  for (let i = from; i < word.length; i++) {
    if (word[i] === '\\') i++;
    else if (word[i] === "'") return i;
  }
  return -1;
}

/** Double-quoted text without its quotes: a backslash is kept unless it escapes `\`, `"`, `$` or a backtick (or a newline). */
function unescapeDoubleQuoted(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const next = text[i + 1];
    if (text[i] === '\\' && next === '\n') i++;
    else if (text[i] === '\\' && next !== undefined && DOUBLE_QUOTE_ESCAPABLE.includes(next)) out += text[++i];
    else out += text[i];
  }
  return out;
}

/** Raw word -> the text the shell passes on: quotes removed, unquoted backslash escapes resolved (`r\m` -> `rm`). Never evaluates. */
export function unquote(word) {
  let out = '';
  for (let i = 0; i < word.length; i++) {
    const c = word[i];
    const ansi = c === '$' && word[i + 1] === "'";
    const localized = c === '$' && word[i + 1] === '"'; // `$"text"` is a double-quoted word
    if (localized) continue;
    const close = ansi ? ansiCClose(word, i + 2) : c === "'" ? word.indexOf("'", i + 1) : c === '"' ? closingDoubleQuote(word, i + 1) : -1;
    if (ansi && close !== -1) {
      out += decodeAnsiC(word.slice(i + 2, close));
      i = close;
    } else if (close !== -1) {
      out += c === "'" ? word.slice(i + 1, close) : unescapeDoubleQuoted(word.slice(i + 1, close));
      i = close;
    } else if (c === '\\' && i + 1 < word.length) {
      i++;
      if (word[i] !== '\n') out += word[i];
    } else out += c;
  }
  return out;
}
export const basenameOf = (path) => path.split(/[\\/]/).pop();
/** Unquoted word text, marked with QUOTED_MARK when its leading redirect characters came from inside quotes. */
const wordOf = (raw) => {
  const word = unquote(raw);
  return REDIRECT_LIKE.test(word) && !REDIRECT_LIKE.test(raw) ? QUOTED_MARK + word : word;
};

const DESCRIPTOR_ONLY = new RegExp(`^${DESCRIPTOR}$`);
/** `.env>out` -> [`.env`, `>out`], `cat<.env` -> [`cat`, `<.env`]; an operator at the start (or after a descriptor: `2>`, `{fd}>`) stays put. */
function splitAttachedRedirect(raw) {
  let quote = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\\' && quote !== "'") i++; // an escaped character is data (`\>`, `\"`); inside `$'...'` (quote `$`) too
    else if (quote) quote = c === (quote === '$' ? "'" : quote) ? '' : quote;
    else if (c === '$' && raw[i + 1] === "'") {
      quote = '$';
      i++;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '<' || c === '>') {
      const at = c === '>' && raw[i - 1] === '&' ? i - 1 : i; // `&>` is one operator
      return DESCRIPTOR_ONLY.test(raw.slice(0, at)) ? [raw] : [raw.slice(0, at), raw.slice(at)];
    }
  }
  return [raw];
}

export const flagsOf = (args) => args.filter((a) => a.startsWith('-'));

/** `$(pwd)` is the working directory: one word, so `rm -rf $(pwd)/dist` is judged like `$PWD/dist`. */
const PWD_SUBSTITUTION = /\$\(\s*pwd\s*\)|`\s*pwd\s*`/g;
/** Stands in for `$(mktemp -d)` / `` `mktemp` `` (default location): a fresh directory inside the temp dir. */
export const MKTEMP_WORD = '$__MKTEMP__';
const MKTEMP_START = /\$\(\s*mktemp\b|`\s*mktemp\b/g;
const MKTEMP_LEAVES_TEMP = /[/~]|(?:^|\s)-p|--tmpdir=/; // an explicit directory or template can point anywhere

/**
 * Each `$(mktemp ..)` and `` `mktemp ..` `` in the command as MKTEMP_WORD, unless its body leaves the temp dir. A substitution
 * ends at the first `)` or backtick after `mktemp`, as `/\$\(\s*mktemp\b([^)]*)\)|`\s*mktemp\b([^`]*)`/g` matched it, but in one
 * pass: that regex rescanned to the end of the command at every unclosed `$(mktemp` (quadratic near the hook's 1 MiB input cap).
 */
function replaceMktemp(command) {
  const lastParen = command.lastIndexOf(')');
  let replaced = '';
  let copied = 0;
  MKTEMP_START.lastIndex = 0;
  for (let start; (start = MKTEMP_START.exec(command)); ) {
    const bodyStart = MKTEMP_START.lastIndex;
    const isParen = start[0][0] === '$';
    // no `)` after this start means none after any later one either: no scan
    const end = isParen && lastParen < bodyStart ? -1 : command.indexOf(isParen ? ')' : '`', bodyStart);
    if (end === -1) {
      MKTEMP_START.lastIndex = start.index + 1; // as the regex did: try again one character later
      continue;
    }
    const whole = command.slice(start.index, end + 1);
    replaced += command.slice(copied, start.index) + (MKTEMP_LEAVES_TEMP.test(command.slice(bodyStart, end)) ? whole : MKTEMP_WORD);
    copied = MKTEMP_START.lastIndex = end + 1;
  }
  return replaced + command.slice(copied);
}

const prepare = (command) =>
  replaceMktemp(command.replace(GIT_TOPLEVEL, () => GIT_TOPLEVEL_WORD).replace(PWD_SUBSTITUTION, '$PWD'));

// `NAME=` glued to an unquoted backtick (maybe after some text): both parsers end the word at the backtick, so the value is lost
// The backtick is optional so a word without one is matched whole and skipped (a required backtick made every later `NAME=` in that
// word rescan it: quadratic); only matches that end in a backtick count.
const BACKTICK_ASSIGNMENT = /(?<![\w$]|\$\{)([A-Za-z_]\w*)\+?=[^\s;&|<>()`]*(`?)/g;

/**
 * The names a command line assigns from a backtick substitution (`X=`cat f``): their values are unknown, as after `$(...)`, and not
 * the empty text the parsers leave. The substitutions prepare() reads (`pwd`, mktemp, the project root) stay known.
 */
export const backtickAssignedNames = (command) =>
  command.includes('`') // most text has none
    ? new Set(
        [...prepare(command).matchAll(BACKTICK_ASSIGNMENT)].filter(([, , backtick]) => backtick).map(([, name]) => name),
      )
    : new Set();

/** Drops heredoc bodies (data, not commands) so prose lines are not read as `rm` or `git`; quotes, comments and `$((1<<X))` are respected. */
export const stripHeredocs = (command) => lexShell(command).stripped;

/** Builtins whose `NAME=value` words are assignments (bash still brace-expands them, zsh does not). */
export const DECLARERS = new Set(['export', 'declare', 'local', 'readonly', 'typeset']);
// words after which the next word is still in front of the command (`! X=1 cmd`, `if X=1 cmd`)
const RESERVED_WORDS = new Set(['{', '}', '!', 'if', 'then', 'do', 'else', 'elif', 'while', 'until']);
const ASSIGNMENT_WORD = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/;

/** The raw words a segment word stands for after brace expansion (see wordsOfSegment), or null when they cannot be listed. */
function expandedPieces(piece, { leading, declaration }) {
  const assignment = ASSIGNMENT_WORD.test(piece);
  if (leading && assignment) return [piece]; // `X={a,b} cmd` and `X={a,b}`: bash and zsh keep the braces
  const expanded = expandRawBraces(piece);
  return expanded !== null && declaration && assignment && expanded.length > 1 ? [piece, ...expanded] : expanded;
}

/**
 * The raw words of one segment -> its unquoted words, keeping the segment's flags (`.piped`, `.arrayList`). Unquoted brace expressions
 * are expanded as bash does (lib/braces.mjs); after export/declare/local/readonly/typeset an assignment keeps its own word too, since zsh
 * does not expand it there. Two more flags: `.unlistedBraces` holds the indices of words whose braces cannot be listed (kept as written),
 * `.bareWords` those with a `$NAME` outside quotes, which bash splits into words at blanks.
 */
function wordsOfSegment(raws) {
  const words = [];
  const unlisted = [];
  const bare = new Set();
  const state = { leading: true, declaration: false };
  for (const piece of raws.filter((raw) => !LINE_CONTINUATION_ONLY.test(raw)).flatMap(splitAttachedRedirect)) {
    if (state.leading && !ASSIGNMENT_WORD.test(piece) && !RESERVED_WORDS.has(piece)) {
      state.leading = false;
      state.declaration = DECLARERS.has(basenameOf(unquote(piece)));
    }
    const pieces = expandedPieces(piece, state);
    if (pieces === null) unlisted.push(words.length);
    for (const word of pieces ?? [piece]) {
      if (hasUnquotedReference(word)) bare.add(words.length);
      words.push(wordOf(word));
    }
  }
  if (raws.piped === true) markPiped(words);
  if (raws.arrayList === true) markArrayList(words);
  if (raws.joinedBy !== undefined) markJoin(words, raws.joinedBy);
  if (raws.gluedTo !== undefined) markGlued(words, raws.gluedTo);
  if (unlisted.length > 0) Object.defineProperty(words, 'unlistedBraces', { value: unlisted });
  if (bare.size > 0) Object.defineProperty(words, 'bareWords', { value: bare });
  return words;
}

/** Starts a new segment after `current`; `piped` marks one fed by `|` (an empty segment is reused, so `a |<newline> b` stays piped). Returns the segment to fill next. */
function startSegment(segs, current, piped) {
  if (current.length > 0) {
    const next = piped ? markPiped([]) : [];
    segs.push(next);
    return next;
  }
  return piped ? markPiped(current) : current;
}

/** Command text -> `{ segs, nested }`: segs are lists of unquoted words (`.piped` when a `|` fed it); nested are `$(...)`/backtick bodies found inside double quotes. */
export function tokenize(command) {
  const prepared = prepare(command);
  const { chained, nested } = lexShell(prepared);
  const segs = [[]];
  const opened = []; // per open `(`: {outer, at} (the segment holding its `$`, and where it is) when it starts a substitution, else null
  let current = segs[0];
  let joined = ''; // the operators since the last word: the join of the segment the next word opens
  let wordEnd = -1; // where the last word ended: a `(` there touches it (`src/*(.)`)
  for (const m of chained.matchAll(TOKEN)) {
    if (m[2] !== undefined) {
      if (LINE_CONTINUATION_ONLY.test(m[2])) continue;
      if (current.length === 0) markJoin(current, joined);
      joined = '';
      current.push(m[2]); // raw words; wordsOfSegment unquotes them once the segment is whole
      wordEnd = m.index + m[0].length;
      continue;
    }
    const touched = m[3] === '(' && m.index === wordEnd ? current.at(-1) : undefined;
    joined += m[0];
    if (m[3] === '(') opened.push(chained[m.index - 1] === '$' && chained[m.index - 2] !== '\\' ? { outer: current, at: m.index } : null);
    const arrayList = m[3] === '(' && chained[m.index - 1] === '=' && opensArrayList(current.at(-1));
    current = startSegment(segs, current, m[3] === '|');
    if (arrayList) markArrayList(current);
    if (touched !== undefined) markGlued(current, touched);
    // the words after the `)` closing a simple `$(` belong to the segment that held the `$` (`echo $(a) $(b)`: one echo, not a command `$`)
    if (m[3] === ')') {
      const sub = opened.pop();
      if (sub && isSimpleSubstitutionBody(chained.slice(sub.at + 1, m.index))) current = sub.outer;
    }
  }
  return { segs: segs.filter((s) => s.length).map(wordsOfSegment), nested };
}

/** Same result shape as tokenize, from the character-level lexer: the independent second parse behind the guard's raw-text backstop. */
export function lex(command) {
  const { rawSegs, nested } = lexShell(prepare(command));
  return { segs: rawSegs.map(wordsOfSegment).filter((s) => s.length), nested };
}

/** Command text -> list of segments, each a list of unquoted-word tokens (adjacent quoted parts joined, operators split). */
export function segments(command) {
  return tokenize(command).segs;
}

// every operator of bash and zsh, standing alone with its target in the next word: `<`, `<<`, `<<-`, `<<<`, `<>`, `<&`, `>`, `>>`, `>&`, `>>&`,
// `&>`, `&>>`, and zsh's clobbering `>|`, `>!`, `>>|`, `&>|` ... (G2: a leading `<<< x` or `>| f` must not make its target the command word)
const REDIRECT_OPERATOR_ONLY = new RegExp(String.raw`^(?:${DESCRIPTOR}(?:<<<|<<-?|<>|<&|<|>>?&?[|!]?)|&>>?[|!]?)$`);

/**
 * How many words a redirection at the start of `word` takes: 0 when `word` is none, 2 when the operator stands alone (its target is the
 * next word: `2>`, `>>`, `<<<`, `>|`, `{fd}>`), else 1 (`2>/dev/null`, `2>&1`, `{fd}>f`).
 */
export const redirectLength = (word) => (!REDIRECT_LIKE.test(word) ? 0 : REDIRECT_OPERATOR_ONLY.test(word) ? 2 : 1);

/**
 * A word that sends output somewhere: group 1 the operator, group 2 the target glued to it ('' when the target is the next word). Every output
 * operator counts (`>`, `>>`, `&>`, `&>>`, `>&f`, `{fd}>`, zsh's `>|`, `>!`, `>>|`); a copy of a descriptor keeps its `&` in the target (`2>&1` -> `&1`).
 */
export const OUTPUT_REDIRECT = new RegExp(String.raw`^(${DESCRIPTOR}>>?(?:&(?![\d-]))?[|!]?|&>>?[|!]?)([\s\S]*)$`);

/**
 * Drops redirections (`2>&1`, `> file`) so they are not mistaken for targets.
 * @param {string[]} args a command's words
 * @returns {string[]} the words without each redirection and its target
 */
export function withoutRedirects(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const length = redirectLength(args[i]);
    if (length === 0) out.push(args[i]);
    else i += length - 1; // an operator standing alone: its target is the next word
  }
  return out;
}
