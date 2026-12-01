// Purpose: the session-start text of git-tidy-gate.mjs (spec-p3 `r9-git-line`): the branches of the session's repo not yet landed,
//   each with the kinds git-tidy gives it.
// Exports: unlandedText(top, verdict).
// Invariants: pure (no git, no files); a verdict is the slim check verdict of lib/tidy-check-child.mjs (or null: no text); names in it are
//   already plain and capped there (they are data).

/**
 * The branches not yet landed in `top`, a header and one line each (name, its kinds and tags, detail); '' when none. A branch that is both
 * an unlanded branch and an open one (two hints of one subject) is named once, by its first hint: the unlanded one, which says what to do.
 */
export function unlandedText(top, verdict) {
  const named = new Set();
  const branches = (verdict?.hints ?? []).filter(({ subject }) => !named.has(subject) && named.add(subject));
  if (branches.length === 0) return '';
  // A verdict stored by an earlier version (the store keeps one for 10 minutes) has no `tags`.
  const lineOf = ({ subject, kind, tags, detail }) => `- ${subject} [${[kind, ...(tags ?? [])].join(', ')}]: ${detail}`;
  return [`git: branches not yet landed in ${top}, each with the kinds git-tidy gives it (you judge which to land or prune):`, ...branches.map(lineOf)].join('\n');
}
