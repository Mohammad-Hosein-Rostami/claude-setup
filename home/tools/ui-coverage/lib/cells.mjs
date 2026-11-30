// Purpose: the cell set a matrix demands, expansion into `todo` cells, and merging of ui-check result records.
// Exports: normalizeWidth, cellKey, cellLabel, expectedCells(matrix), frameWidthUpdate(matrix, sourceFrames), expandMatrix(matrix, sourceFrames, options), unmatchedAdvice, mergeResults(matrix, records).
// Invariants: pure (inputs are never mutated). A cell is identified by surface + state + locale + width; the locale tag is
//   compared exactly but ignoring letter case (`FA` is `fa`; `fa-IR` is not `fa`). State ids are
//   `rest` and `<controlId>:<state>`; EVERY state is demanded at every width of `widths` for every locale (control
//   states only at `stateWidths` when the matrix narrows them), except with `localeChecks: "rules"`: the first locale
//   is demanded as before; each later locale only `rest` at `localeWidths` and each control's text states (states.mjs
//   TEXT_STATES; every state of class `other`) at the `localeWidths` within `stateWidths` (none shared: the first
//   `stateWidths` width). A result record fills exactly its own key; there is no
//   width fallback. Merge per key: a `fail` from any source (matrix cell or any record) wins over everything, and a
//   declared na/deferred that meets a fail record becomes a `fail` carrying `declared`; a `pass` record turns a
//   todo/na/deferred cell into pass but never clears a fail. Frames (the optional Figma inventory) are never cells:
//   expandMatrix appends the frames the source file has and the matrix lacks, and gives a listed frame the source file's
//   width when it differs (frameWidthUpdate); each source frame width joins `widths` and, when the caller asks (`joinLocaleWidths`, the expand command), `localeWidths` too.
import { LOCALE_RULES, REST_STATE, controlsOf, isText, isValidWidth, normalizeNode, problem } from './shape.mjs';
import { isTextState } from './states.mjs';

/** Width as stored in a key: undefined means "no width" (null); a valid width is kept as is. */
export const normalizeWidth = (width) => (width === undefined ? null : width);

/** Locale tag as compared: letter case is ignored, nothing else (no region fallback). */
export const normalizeLocale = (locale) => (typeof locale === 'string' ? locale.toLowerCase() : locale);

/** Stable identity of a cell or result record. */
export const cellKey = (cell) => JSON.stringify([cell.surface, cell.state, normalizeLocale(cell.locale), normalizeWidth(cell.width)]);

/** Human label of a cell or record: `surface state locale @width` (no width part when it has none). */
export const cellLabel = (cell) => `${cell.surface} ${cell.state} ${cell.locale}${normalizeWidth(cell.width) === null ? '' : ` @${cell.width}`}`;

// The rest cells at `restWidths`, then each control state that `keepsState` accepts at `stateWidths`, for one surface and locale.
function surfaceCells(surface, locale, { restWidths, stateWidths, keepsState }) {
  return [
    ...restWidths.map((width) => ({ surface: surface.id, state: REST_STATE, locale, width })),
    ...controlsOf(surface).flatMap((control) =>
      (Array.isArray(control.states) ? control.states : [])
        .filter((state) => keepsState(control.class, state))
        .flatMap((state) => stateWidths.map((width) => ({ surface: surface.id, state: `${control.id}:${state}`, locale, width }))),
    ),
  ];
}

// The widths a locale after the first is demanded at under `localeChecks: "rules"`. Widths keep matrix order, so a repeated
// `localeWidths` entry makes no duplicate cell; when `stateWidths` shares none of them, its first width keeps the text states measured.
function localeCellWidths(matrix) {
  const restWidths = matrix.widths.filter((width) => matrix.localeWidths.includes(width));
  if (matrix.stateWidths === undefined) return { restWidths, stateWidths: restWidths };
  const shared = matrix.stateWidths.filter((width) => matrix.localeWidths.includes(width));
  return { restWidths, stateWidths: shared.length > 0 ? shared : [matrix.stateWidths[0]] };
}

/**
 * Returns every {surface,state,locale,width} a structurally sound matrix demands, in a stable order. With
 * `localeChecks: "rules"` the locales after the first (the base) demand only the cheap locale cells.
 */
export function expectedCells(matrix) {
  const full = { restWidths: matrix.widths, stateWidths: matrix.stateWidths ?? matrix.widths, keepsState: () => true };
  const other = matrix.localeChecks === LOCALE_RULES ? { ...localeCellWidths(matrix), keepsState: isTextState } : full;
  return matrix.surfaces.flatMap((surface) =>
    matrix.locales.flatMap(({ tag }, index) => surfaceCells(surface, tag, index === 0 ? full : other)),
  );
}

// Frames of the source file that the matrix does not list yet, each once, as empty (unmapped) matrix frames.
function missingFrames(matrix, sourceFrames) {
  const known = new Set((matrix.frames ?? []).map((frame) => normalizeNode(frame.node)));
  const fresh = new Map(sourceFrames.filter((frame) => !known.has(normalizeNode(frame.node))).map((frame) => [normalizeNode(frame.node), { node: normalizeNode(frame.node), name: frame.name, width: frame.width ?? null, cells: [] }]));
  return [...fresh.values()];
}

const isFrameWidth = (width) => Number.isInteger(width) && width > 0;
const sortedUnique = (values) => [...new Set(values)].sort((a, b) => a - b);

// `list` with each of `added` it lacks, ascending and unique; the same array when nothing is new.
function withWidths(list, added) {
  const fresh = added.filter((width) => !list.includes(width));
  return fresh.length > 0 ? sortedUnique([...list, ...fresh]) : list;
}

/**
 * Takes the widths of the frames file into the matrix: a listed frame gets the file's width, and every file width joins
 * `widths` (an old width stays), and `localeWidths` too when the matrix has that list. Frame sizes come from a fresh Figma read (owner rule 2026-11-30), so a resized frame
 * must reach the matrix. `stateWidths` is never touched.
 * @param {object} matrix a structurally sound matrix
 * @param {{node: string, width?: number|null}[]} sourceFrames the frames of the Figma frames file; a width that is not a positive integer is ignored
 * @returns {{changes: {node: string, from: number|null|undefined, to: number}[], frames: object[], widths: number[], localeWidths?: number[]}}
 *   the changed frames, the matrix frames with the new widths, the widths with the file's widths, and (only when the matrix has them) `localeWidths` with every frame width of the file joined
 */
export function frameWidthUpdate(matrix, sourceFrames) {
  const figmaWidths = new Map(sourceFrames.filter((frame) => isFrameWidth(frame.width)).map((frame) => [normalizeNode(frame.node), frame.width]));
  const changes = [];
  const frames = (matrix.frames ?? []).map((frame) => {
    const width = figmaWidths.get(normalizeNode(frame.node));
    if (width === undefined || width === frame.width) return frame;
    changes.push({ node: frame.node, from: frame.width, to: width });
    return { ...frame, width };
  });
  const widths = withWidths(matrix.widths, [...figmaWidths.values()]);
  const localeWidths = matrix.localeWidths === undefined ? {} : { localeWidths: withWidths(matrix.localeWidths, [...figmaWidths.values()]) };
  return { changes, frames, widths, ...localeWidths };
}

/**
 * Adds a `todo` cell for every demanded cell that is missing, and an unmapped frame for every source frame the matrix
 * lacks; existing cells are kept, and a listed frame's width follows the frames file (frameWidthUpdate).
 * @param {object} matrix a structurally sound matrix
 * @param {{node: string, name?: string, width?: number|null}[]} [sourceFrames] the frames of the Figma frames file (none: frames and widths are left alone)
 * @param {{joinLocaleWidths?: boolean}} [options] the expand command sets `joinLocaleWidths` so a new or resized frame gets the
 *   later-locale cells at its own width; init leaves it off so an explicit `--locale-widths` list stays as given (init's default list already holds every frame width)
 * @returns {object} a new matrix; expanding it again returns an equal matrix
 */
export function expandMatrix(matrix, sourceFrames = [], { joinLocaleWidths = false } = {}) {
  const update = frameWidthUpdate(matrix, sourceFrames);
  const sized = { ...matrix, widths: update.widths, ...(joinLocaleWidths && update.localeWidths ? { localeWidths: update.localeWidths } : {}) };
  const cells = matrix.cells ?? [];
  const have = new Set(cells.map(cellKey));
  const added = expectedCells(sized)
    .filter((cell) => !have.has(cellKey(cell)))
    .map((cell) => ({ ...cell, status: 'todo', evidence: '', reason: '' }));
  const allFrames = [...update.frames, ...missingFrames(matrix, sourceFrames)];
  return { ...sized, cells: [...cells, ...added], ...(allFrames.length > 0 ? { frames: allFrames } : {}) };
}

const list = (values) => [...new Set(values)].join(', ');

// Why a record of a locale after the first fills no cell under `localeChecks: "rules"`; null when the rule does not apply.
function localeAdvice(matrix, record, ofSurface) {
  if (matrix.localeChecks !== LOCALE_RULES || normalizeLocale(record.locale) === normalizeLocale(matrix.locales[0].tag)) return null;
  const widths = ofSurface
    .filter((cell) => cell.state === record.state && normalizeLocale(cell.locale) === normalizeLocale(record.locale))
    .map((cell) => cell.width);
  if (widths.length === 0) return `state "${record.state}" is not demanded in locale "${record.locale}": with localeChecks "rules" a locale after the first demands rest and the text states only; measure it in ${matrix.locales[0].tag}`;
  return `state "${record.state}" in locale "${record.locale}" is demanded only at width ${list(widths)} (localeWidths): measure it there`;
}

/** Why a well-formed record or frame cell fills no cell, and what to change; one sentence per wrong part (a locale rule or stateWidths when all else matches). */
export function unmatchedAdvice(matrix, record, wanted) {
  const cells = [...wanted.values()];
  const ofSurface = cells.filter((cell) => cell.surface === record.surface);
  if (ofSurface.length === 0) return [`unknown surface "${record.surface}": use a matrix surface id (${list(cells.map((cell) => cell.surface))})`];
  const advice = [];
  const locale = normalizeLocale(record.locale);
  if (!ofSurface.some((cell) => cell.state === record.state)) advice.push(`unknown state "${record.state}": use rest or <control>:<state>; run \`ui-coverage states\``);
  if (!matrix.locales.some((entry) => normalizeLocale(entry.tag) === locale)) {
    const near = matrix.locales.find((entry) => locale.startsWith(`${normalizeLocale(entry.tag)}-`) || normalizeLocale(entry.tag).startsWith(`${locale}-`));
    advice.push(near
      ? `locale "${record.locale}" does not match "${near.tag}": tags match exactly (letter case aside); use "${near.tag}" in the record, or add "${record.locale}" to locales`
      : `unknown locale "${record.locale}": add it to locales, or use one of ${list(matrix.locales.map((entry) => entry.tag))}`);
  }
  if (record.width === null || record.width === undefined) advice.push('no width: a record needs the viewport width it was measured at, as an integer (ui-check batch writes it)');
  else if (!matrix.widths.includes(record.width)) advice.push(`width ${record.width} is not in widths: add the design frame width ${record.width} to widths, or measure at one of ${list(matrix.widths)}`);
  if (advice.length > 0) return advice;
  const forLocale = localeAdvice(matrix, record, ofSurface);
  if (forLocale !== null) return [forLocale];
  const stateWidths = ofSurface.filter((cell) => cell.state === record.state).map((cell) => cell.width);
  return [`state "${record.state}" is demanded only at width ${list(stateWidths)} (stateWidths): measure it there, or remove stateWidths`];
}

function recordProblem(record) {
  if (typeof record !== 'object' || record === null) return `not an object: ${JSON.stringify(record)}`;
  if (![record.surface, record.state, record.locale].every(isText)) return `needs surface, state and locale: ${JSON.stringify(record)}`;
  if (record.status !== 'pass' && record.status !== 'fail') return `status must be pass or fail: ${JSON.stringify(record)}`;
  if (!isValidWidth(record.width)) return `width must be a positive integer or null: ${JSON.stringify(record)}`;
  return null;
}

// One cell from its declared form plus the records that hit its key (see the invariants above).
function resolveCell(base, group) {
  const failRecord = group.find((record) => record.status === 'fail');
  if (failRecord || base.status === 'fail') {
    const declared = failRecord && (base.status === 'na' || base.status === 'deferred') ? { declared: base.status } : {};
    return { ...base, ...declared, status: 'fail', evidence: failRecord?.evidence ?? base.evidence ?? '', findings: failRecord?.findings ?? base.findings };
  }
  const passRecord = group.find((record) => record.status === 'pass');
  return passRecord ? { ...base, status: 'pass', evidence: passRecord.evidence ?? '' } : base;
}

/**
 * Applies result records to the matrix cells.
 * @param {object} matrix a structurally sound matrix
 * @param {unknown[]} records ui-check result records
 * @returns {{cells: object[], recorded: Set<string>, problems: {code:string,message:string}[]}} merged cells (duplicates
 *   reported, first kept; a failing cell carries the `findings` of its fail record), the keys that at least one record
 *   filled, plus `bad-result`, `unmatched-result` and `duplicate-cell` problems
 */
export function mergeResults(matrix, records) {
  const problems = [];
  const byKey = new Map();
  for (const cell of matrix.cells ?? []) {
    if (byKey.has(cellKey(cell))) problems.push(problem('duplicate-cell', `duplicate cell: ${cell.surface} ${cell.state} ${cell.locale} ${normalizeWidth(cell.width)}`));
    else byKey.set(cellKey(cell), cell);
  }
  const wanted = new Map(expectedCells(matrix).map((cell) => [cellKey(cell), cell]));
  const grouped = new Map();
  for (const record of records) {
    const bad = recordProblem(record);
    if (bad) {
      problems.push(problem('bad-result', `bad result record, ${bad}`));
    } else if (wanted.has(cellKey(record))) {
      grouped.set(cellKey(record), [...(grouped.get(cellKey(record)) ?? []), record]);
    } else {
      problems.push(problem('unmatched-result', `result matches no cell: ${record.surface} ${record.state} ${record.locale} ${normalizeWidth(record.width)} - ${unmatchedAdvice(matrix, record, wanted).join('; ')}`));
    }
  }
  for (const [key, group] of grouped) byKey.set(key, resolveCell(byKey.get(key) ?? { ...wanted.get(key), status: 'todo', evidence: '', reason: '' }, group));
  return { cells: [...byKey.values()], recorded: new Set(grouped.keys()), problems };
}
