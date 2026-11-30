// Purpose: build the skeleton of a `ui-check batch --states` file from a coverage matrix, so the state names, surfaces,
// locales and widths agree with the matrix by construction (what `ui-coverage check --results` matches on).
// Exports: scaffoldStates(matrix, existing).
// Invariants: pure (inputs are never mutated). One entry per surface + state + locale (letter case of the locale ignored)
// that still has an open cell (anything but pass, na or deferred); its widths are the open widths, in matrix order. An
// existing states file keeps every entry and its `defaults` exactly as they are; only missing entries are appended. When
// the matrix maps a Figma frame to an entry's surface, state and locale at one of its open widths, the entry gets
// `figma: {file, node}` for that frame, or a list `[{file, node}, ...]` in matrix frame order when several frames map
// to it (ui-check compares each at its own size). With
// `localeChecks: "rules"` a new entry of a locale after the first carries `audit: "locale"`; kept entries are never changed.
import { cellKey, expandMatrix, expectedCells, normalizeLocale } from './cells.mjs';
import { LOCALE_RULES } from './shape.mjs';

const DONE = new Set(['pass', 'na', 'deferred']);
// ui-check batch skips the focus walks of a state with this audit (home/tools/ui-check/lib/states.mjs:144).
const LOCALE_AUDIT = 'locale';

const entryKey = (entry) => JSON.stringify([entry.surface, entry.state, normalizeLocale(entry.locale ?? null)]);

// The nodes of every frame, in matrix frame order, with a cell of this entry's surface, state and locale at one of its widths; empty when none.
function frameLookup(matrix) {
  const frames = matrix.figma ? matrix.frames ?? [] : [];
  return (entry) =>
    frames
      .filter((frame) => entry.widths.includes(frame.width) && (Array.isArray(frame.cells) ? frame.cells : []).some((cell) => entryKey(cell) === entryKey(entry)))
      .map((frame) => frame.node);
}

/**
 * The entries a matrix still needs, one per surface + state + locale with its open widths grouped.
 * @param {object} matrix a structurally sound matrix (cells optional; missing cells count as todo)
 * @returns {{surface: string, state: string, locale: string, widths: number[], url: string, steps: [], audit?: "locale", figma?: {file: string, node: string} | {file: string, node: string}[]}[]}
 */
function openEntries(matrix) {
  const figmaOf = frameLookup(matrix);
  const base = normalizeLocale(matrix.locales[0].tag);
  const auditOf = (locale) => (matrix.localeChecks === LOCALE_RULES && normalizeLocale(locale) !== base ? { audit: LOCALE_AUDIT } : {});
  const wanted = new Set(expectedCells(matrix).map(cellKey));
  const open = expandMatrix(matrix).cells.filter((cell) => wanted.has(cellKey(cell)) && !DONE.has(cell.status));
  const grouped = new Map();
  for (const { surface, state, locale, width } of open) {
    const key = entryKey({ surface, state, locale });
    const entry = grouped.get(key) ?? { surface, state, locale, widths: [], url: '', steps: [], ...auditOf(locale) };
    entry.widths.push(width);
    grouped.set(key, entry);
  }
  return [...grouped.values()].map((entry) => {
    const nodes = figmaOf(entry);
    if (nodes.length === 0) return entry;
    const figma = nodes.map((node) => ({ file: matrix.figma.file, node }));
    return { ...entry, figma: figma.length === 1 ? figma[0] : figma };
  });
}

/**
 * Skeleton states file for the open cells of a matrix.
 * @param {object} matrix a structurally sound matrix
 * @param {{defaults?: object, states?: object[]}|null} [existing] parsed states file to keep and extend
 * @returns {{defaults: object, states: object[], added: number}} the file content (`defaults` for the agent to fill) and how many entries were added
 */
export function scaffoldStates(matrix, existing = null) {
  const kept = existing?.states ?? [];
  const have = new Set(kept.map(entryKey));
  const added = openEntries(matrix).filter((entry) => !have.has(entryKey(entry)));
  return { defaults: existing?.defaults ?? {}, states: [...kept, ...added], added: added.length };
}
