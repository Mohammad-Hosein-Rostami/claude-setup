// Purpose: the Figma frame inventory of `check`: every frame of the design must be mapped to matrix cells (or marked not built),
// and every mapped cell needs a ui-check compare record. Also reads a frames file and builds the `frames:` summary line.
// Exports: readFramesFile(text), frameChecks(matrix, merged, records, options), frameSizeProblems(matrix, source, options),
//   framesLine(summary), frameSizesLine(summary), FRAMES_MAX_AGE_MS.
// Invariants: pure apart from the injected `readText`; never throws. The inventory is on only when the matrix has a `figma`
//   section; without one `frameChecks` reports `figma-section-missing` when compare records exist, and nothing else.
//   Node ids are compared in their API form (`12-40` is `12:40`). Problem codes: frame-source (unreadable, empty or another file),
//   frame-source-stale (the frames file was read from Figma over a day ago, or never), frame-size (a matrix frame width or
//   `widths` differs from Figma, or Figma gave the frame no usable width or height), frame-baseline (a cached baseline is missing,
//   unusable (`cacheProblem`) or has another size than Figma), frame-missing,
//   frame-unmapped, frame-cell, no-compare, figma-section-missing. A matrix frame is looked up among the frames file's `frames`, then
//   its `variants` (component-set variants; expand never adds them, so a variant is compared only when the matrix maps it by hand,
//   and is never frame-missing). `check` stays offline: it reads the frames file only, never
//   Figma; `--frames-cached` (`framesCached`) only drops the age rule. A record counts
//   as a compare record only when it carries `part: "compare"` (ui-check batch writes it); a pass from another probe, or a
//   record without `part`, does not. A frame is "passing" when it has cells and every cell passes with a passing compare record.
import { resolve } from 'node:path';
import { cellKey, cellLabel, expectedCells, unmatchedAdvice } from './cells.mjs';
import { isReason, isText, normalizeNode, problem } from './shape.mjs';

const COMPARE = 'compare';
// Owner rule (decision 18): frame sizes are read from Figma within one working day; a longer job makes one more cheap figma-frames call.
export const FRAMES_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const UNKNOWN_TIME = 'at an unknown time';
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isEntry = (entry) => isObject(entry) && isText(entry.node);
const isSize = (value) => Number.isFinite(value) && value > 0;
const sizeText = (value) => value ?? 'none';
// The Figma entries a matrix frame can name: the frames, then the component-set variants (an older frames file has none).
const figmaEntries = (source) => [...source.frames, ...(source.variants ?? [])];
// expand reads only the frames list, so a variant the matrix maps takes a new Figma width by hand.
const widthFix = (isVariant, width) => (isVariant ? `set its matrix width to ${width} and add ${width} to widths by hand (expand reads no variants)` : 'run ui-coverage expand');
const rereadCommand = (matrix, source) => `${isText(source.source) ? source.source : `ui-check figma-frames --file ${matrix.figma.file} --node <id>`} --out ${matrix.figma.framesFile}`;

/**
 * Parses the text of a frames file.
 * @param {string|null} text file text (null: no such file)
 * @returns {{file: string, source?: string, fetchedAt?: string, frames: {node: string, name?: string, width?: number|null, height?: number|null, cache?: {width: number, height: number, scale: number, fetchedAt: string|null}|null, cacheProblem?: string}[], variants?: {node: string, name?: string, set?: string, width?: number|null, height?: number|null, cache?: {width: number, height: number, scale: number, fetchedAt: string|null}|null, cacheProblem?: string}[]}|null} null when it is not a frames file
 */
export function readFramesFile(text) {
  if (text === null) return null;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null; // not JSON: the caller reports it as an unreadable frames file
  }
  const sound = isObject(data) && isText(data.file) && Array.isArray(data.frames) && data.frames.every(isEntry)
    && (data.variants === undefined || (Array.isArray(data.variants) && data.variants.every(isEntry)));
  return sound ? data : null;
}

// Per cell key, the statuses of its compare records.
function compareStatuses(records) {
  const found = new Map();
  for (const record of records.filter((r) => isObject(r) && r.part === COMPARE && (r.status === 'pass' || r.status === 'fail'))) {
    found.set(cellKey(record), new Set([...(found.get(cellKey(record)) ?? []), record.status]));
  }
  return found;
}

const frameCells = (frame) => (Array.isArray(frame.cells) ? frame.cells : []).map((cell) => ({ surface: cell.surface, state: cell.state, locale: cell.locale, width: frame.width }));
const frameName = (frame) => `"${frame.name ?? ''}"`;

// `YYYY-MM-DD HH:MMZ` (UTC) of an ISO time string; null when it is not a time.
function readTime(value) {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? null : `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')}Z`;
}
const pulledDate = (fetchedAt) => (typeof fetchedAt === 'string' ? fetchedAt.slice(0, 10) : UNKNOWN_TIME);

function cellProblems(matrix, frame, wanted, compared) {
  return frameCells(frame).flatMap((cell) => {
    const key = cellKey(cell);
    if (!wanted.has(key)) {
      const advice = unmatchedAdvice(matrix, cell, wanted).join('; ');
      return [problem('frame-cell', `frame ${frame.node} maps to ${cellLabel(cell)}, which is not a matrix cell: ${advice}`, { cell: cellLabel(cell), cause: `frame cell is not a matrix cell: ${advice}` })];
    }
    if (compared.has(key)) return [];
    return [problem('no-compare', `${cellLabel(cell)} has Figma frame ${frame.node} but no compare record; a pass from another probe does not count: run ui-check batch`, { cell: cellLabel(cell), cause: 'cell has a Figma frame but no compare record' })];
  });
}

function frameProblems(matrix, frame, wanted, compared) {
  if (frameCells(frame).length > 0) return cellProblems(matrix, frame, wanted, compared);
  if (isReason(frame.notBuilt)) return [];
  return [problem('frame-unmapped', `frame ${frame.node} ${frameName(frame)} maps to no cell: add cells [{surface,state,locale}] or notBuilt with a 15+ character reason`)];
}

function sourceProblems(matrix, source) {
  const { framesFile, file } = matrix.figma;
  if (source === null) return [problem('frame-source', `figma.framesFile ${framesFile} cannot be read or is not a frames file: write it with ui-check figma-frames`)];
  if (source.frames.length === 0) return [problem('frame-source', `figma.framesFile ${framesFile} lists no frame: write it with ui-check figma-frames`)];
  if (source.file !== file) return [problem('frame-source', `figma.file ${file} does not match file ${source.file} in ${framesFile}: use one Figma file`)];
  const listed = new Set((matrix.frames ?? []).map((frame) => normalizeNode(frame.node)));
  const missing = new Map(source.frames.filter((frame) => !listed.has(normalizeNode(frame.node))).map((frame) => [normalizeNode(frame.node), frame]));
  return [...missing.values()].map((frame) => problem('frame-missing', `frame ${frame.node} ${frameName(frame)} is in ${framesFile} but not in matrix frames: run expand, then map it or mark it notBuilt`));
}

function staleProblems(matrix, source, now) {
  const readAt = readTime(source.fetchedAt);
  if (readAt !== null && now - Date.parse(source.fetchedAt) <= FRAMES_MAX_AGE_MS) return [];
  const { framesFile } = matrix.figma;
  return [problem('frame-source-stale', `figma.framesFile ${framesFile} was read from Figma ${readAt ?? 'never'}: re-read it (${rereadCommand(matrix, source)}), then run ui-coverage expand; if Figma cannot be read, run check with --frames-cached and name the copy in the report`)];
}

function sizeProblems(matrix, source) {
  const figmaFrames = new Map(figmaEntries(source).map((entry) => [normalizeNode(entry.node), entry]));
  const variants = new Set((source.variants ?? []).map((entry) => normalizeNode(entry.node)));
  const read = readTime(source.fetchedAt) ?? UNKNOWN_TIME;
  return (matrix.frames ?? []).flatMap((frame) => {
    const entry = figmaFrames.get(normalizeNode(frame.node));
    if (entry === undefined) return []; // a matrix frame that is not in the file is not this check
    if (!isSize(entry.width) || !isSize(entry.height)) return [problem('frame-size', `frame ${frame.node} ${frameName(frame)} has no usable size in Figma (width ${sizeText(entry.width)}, height ${sizeText(entry.height)}; read ${read}): re-read the frames file (${rereadCommand(matrix, source)}); if it stays unknown, give the node a size in Figma`)];
    const { width } = entry;
    const fix = widthFix(variants.has(normalizeNode(frame.node)), width);
    if (frame.width !== width) return [problem('frame-size', `frame ${frame.node} ${frameName(frame)} is ${width} px wide in Figma (read ${read}) but ${frame.width} in the matrix: ${fix}`)];
    // A not-built frame has no cells, so it needs no width in `widths`.
    if (frameCells(frame).length > 0 && !matrix.widths.includes(width)) return [problem('frame-size', `frame ${frame.node} width ${width} is not in widths: ${fix}`)];
    return [];
  });
}

function baselineProblems(matrix, source) {
  const mapped = new Set((matrix.frames ?? []).filter((frame) => frameCells(frame).length > 0).map((frame) => normalizeNode(frame.node)));
  return figmaEntries(source).flatMap((entry) => {
    // A frames file from an older figma-frames has no `cache` key: nothing to compare.
    if (!mapped.has(normalizeNode(entry.node)) || !Object.hasOwn(entry, 'cache')) return [];
    const pull = `ui-check figma-pull --file ${source.file} --node ${entry.node}`;
    if (!isObject(entry.cache)) {
      // figma-pull skips a complete cache folder without --refresh.
      if (isText(entry.cacheProblem)) return [problem('frame-baseline', `frame ${entry.node} baseline cannot be used (${entry.cacheProblem}): run ${pull} --refresh, then re-read the frames file`)];
      return [problem('frame-baseline', `frame ${entry.node} has no cached baseline: run ${pull}`)];
    }
    const { cache, width, height } = entry;
    // a Figma size that is not usable cannot be compared: sizeProblems lists it as frame-size
    if (!isSize(width) || !isSize(height) || (cache.width === width && cache.height === height)) return [];
    return [problem('frame-baseline', `frame ${entry.node} baseline is ${cache.width}x${cache.height} (pulled ${pulledDate(cache.fetchedAt)}) but Figma is ${width}x${height}: run ${pull} --refresh, then re-read the frames file`)];
  });
}

/**
 * The problems of frame sizes read from Figma: a stale frames file, a matrix that has other sizes, a baseline of another size.
 * @param {object} matrix a structurally sound matrix with a `figma` section
 * @param {{file: string, source?: string, fetchedAt?: string, frames: object[], variants?: object[]}} source the frames file (readFramesFile) of the matrix's Figma file; its variants are compared only when the matrix maps them
 * @param {{now?: number, framesCached?: boolean}} [options] `now`: ms since epoch (default now); `framesCached`: a saved copy counts, so the age rule is off
 * @returns {{code: string, message: string}[]} frame-source-stale, then frame-size, then frame-baseline problems
 */
export function frameSizeProblems(matrix, source, { now = Date.now(), framesCached = false } = {}) {
  return [...(framesCached ? [] : staleProblems(matrix, source, now)), ...sizeProblems(matrix, source), ...baselineProblems(matrix, source)];
}

// Counts for the `frames:` line and the facts of the `frame sizes:` line; `accepted` holds the keys of cells with a difference accepted with a reason.
function summarize(matrix, source, merged, compared, { accepted, framesCached }) {
  const frames = matrix.frames ?? [];
  const status = new Map(merged.cells.map((cell) => [cellKey(cell), cell.status]));
  const passes = (cell) => status.get(cellKey(cell)) === 'pass' && compared.get(cellKey(cell))?.has('pass');
  const settled = (frame) => frameCells(frame).length > 0 && frameCells(frame).every((cell) => passes(cell) || accepted.has(cellKey(cell)));
  const hasAccepted = (frame) => frameCells(frame).some((cell) => accepted.has(cellKey(cell)));
  return {
    inventory: true,
    total: new Set([...frames, ...(source?.frames ?? [])].map((frame) => normalizeNode(frame.node))).size,
    passing: frames.filter((frame) => settled(frame) && !hasAccepted(frame)).length,
    accepted: frames.filter((frame) => settled(frame) && hasAccepted(frame)).length,
    notBuilt: frames.filter((frame) => frameCells(frame).length === 0 && isReason(frame.notBuilt)).length,
    framesFile: matrix.figma.framesFile,
    readAt: typeof source?.fetchedAt === 'string' ? source.fetchedAt : null,
    cached: framesCached,
  };
}

/**
 * The frame problems and the frames summary of one check.
 * @param {object} matrix a structurally sound matrix
 * @param {{cells: object[]}} merged the result of mergeResults
 * @param {unknown[]} records ui-check result records
 * @param {{baseDir: string, readText: (path: string) => string|null, accepted?: Set<string>, now?: number, framesCached?: boolean}} options
 *   `accepted`: cell keys accepted with a reason (accepted.mjs); `now`: ms since epoch for the age rule (default now);
 *   `framesCached`: a saved frames file counts and the age rule is off
 * @returns {{problems: object[], summary: {inventory: boolean, total?: number, passing?: number, accepted?: number, notBuilt?: number, framesFile?: string, readAt?: string|null, cached?: boolean}}}
 *   `readAt` is the `fetchedAt` of the frames file (null when it has none or cannot be read)
 */
export function frameChecks(matrix, merged, records, { baseDir, readText, accepted = new Set(), now = Date.now(), framesCached = false }) {
  const compared = compareStatuses(records);
  if (!isObject(matrix.figma)) {
    const count = records.filter((record) => isObject(record) && record.part === COMPARE).length;
    const problems = count > 0 ? [problem('figma-section-missing', `results hold ${count} compare records but the matrix has no figma section: add figma.file and figma.framesFile`)] : [];
    return { problems, summary: { inventory: false } };
  }
  const source = readFramesFile(readText ? readText(resolve(baseDir, matrix.figma.framesFile)) : null);
  const wanted = new Map(expectedCells(matrix).map((cell) => [cellKey(cell), cell]));
  const found = sourceProblems(matrix, source);
  const sizes = found.some((p) => p.code === 'frame-source') ? [] : frameSizeProblems(matrix, source, { now, framesCached });
  const problems = [...found, ...sizes, ...(matrix.frames ?? []).flatMap((frame) => frameProblems(matrix, frame, wanted, compared))];
  return { problems, summary: summarize(matrix, source, merged, compared, { accepted, framesCached }) };
}

/** The `frames:` line of the report. */
export function framesLine(summary) {
  if (!summary.inventory) return 'frames: inventory off (no figma section; add figma.file and figma.framesFile, then run expand)';
  return `frames: ${summary.passing}/${summary.total} compared and passing, ${summary.accepted} accepted, ${summary.notBuilt} not built`;
}

/** The `frame sizes:` line of the report; null when the matrix has no figma section. */
export function frameSizesLine(summary) {
  if (!summary.inventory) return null;
  const read = readTime(summary.readAt);
  if (summary.cached) return `frame sizes: saved copy read ${read ?? UNKNOWN_TIME} (Figma not read; name it in the report)`;
  if (read === null) return `frame sizes: never read from Figma (${summary.framesFile})`;
  return `frame sizes: read from Figma ${read} (${summary.framesFile})`;
}
