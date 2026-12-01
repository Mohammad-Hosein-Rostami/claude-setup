// Heredoc scanning for shell-lexer.mjs, the delete guard's lexer: reads the delimiter after a `<<` and drops the body that follows the line.
// Exports: heredocDelimiter(text, at), skipHeredocBodies(state, from); the state is the lexer's (text, pending, removed, heredocs, missing).
// Invariants: pure, no I/O; a heredoc without a terminator line is left in place, so its body is still checked as commands.

const HEREDOC_START = /<<-?[ \t]*/y;

/** The delimiter word after the `<<` at `at`, with quotes and backslashes removed from the WHOLE word (`"E"OF`, `E\\OF`, `'E'OF` all mean EOF), and whether it was quoted or escaped; or undefined. */
export function heredocDelimiter(text, at) {
  HEREDOC_START.lastIndex = at;
  if (!HEREDOC_START.test(text)) return undefined;
  let delimiter = '';
  let quoted = false;
  for (let i = HEREDOC_START.lastIndex; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"') {
      quoted = true;
      const close = text.indexOf(c, i + 1);
      delimiter += text.slice(i + 1, close === -1 ? text.length : close);
      i = close === -1 ? text.length : close;
    } else if (c === '\\') {
      quoted = true;
      delimiter += text[++i] ?? '';
    } else if (/[\s;|&()<>]/.test(c)) break;
    else delimiter += c;
  }
  return delimiter === '' ? undefined : { delimiter, quoted };
}

/** Index after the line that holds only `delimiter` (surrounding blanks allowed), searching from `from`; -1 when there is none. */
function terminatorEnd(state, delimiter, from) {
  if (state.missing.has(delimiter)) return -1;
  const { text } = state;
  for (let at = from; at < text.length; ) {
    const newline = text.indexOf('\n', at);
    const end = newline === -1 ? text.length : newline;
    if (text.slice(at, end).trim() === delimiter) return newline === -1 ? text.length : newline + 1;
    at = end + 1;
  }
  state.missing.add(delimiter); // a later search starts further on, so it cannot succeed either
  return -1;
}

/** Called with the index after a newline: drops the bodies of the heredocs opened on that line, records them in `state.heredocs`, and returns where scanning goes on. */
export function skipHeredocBodies(state, from) {
  if (state.pending.length === 0) return from;
  let position = from;
  const found = [];
  for (const { delimiter, quoted } of state.pending.splice(0)) {
    const start = position;
    position = terminatorEnd(state, delimiter, start);
    if (position === -1) return from; // no terminator: the text is not a heredoc body, check it as commands
    found.push({ delimiter, quoted, body: state.text.slice(start, state.text.lastIndexOf('\n', position - 2) + 1), start }); // the terminator line starts after the newline before `position - 1`
  }
  state.heredocs.push(...found);
  state.removed.push([from, position]);
  return position;
}
