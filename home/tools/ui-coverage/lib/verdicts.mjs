// Purpose: the facts `check` needs from the final gate for what a script cannot judge: is this reason real, is this difference
//   accepted, does this control use its component. The gate writes each answer in the matrix; `check` fails a row with no answer.
// Exports: VERDICT_BY, verdictsStructure(matrix), verdictProblem(matrix, key, {question, no, ...extra}), reasonVerdictProblems(matrix).
// Invariants: pure; never throws. The matrix key is `verdicts: {by: "pixel-qa"|"tess", rows: {"<row key>": "yes"|"no"}}` and is
//   optional. Only the final gate (pixel-qa, or tess for non-pixel UI) writes it, never a builder. Row keys: `reason: <text>`,
//   `accepted: <node> <surface> <state> <locale>` (accepted.mjs), `reuse: <surface> <control>` (reuse.mjs). A placeholder
//   reason (`TODO...`) is not a row: `validateRules` already reports it. Imports `problem` and the traversal helpers from shape.mjs,
//   which imports verdictsStructure back: both sides use the other only inside functions, so the cycle is safe.
import { controlsOf, hasReason, isPlaceholder, noneReason, problem } from './shape.mjs';

export const VERDICT_BY = ['pixel-qa', 'tess'];
const VERDICT_VALUES = ['yes', 'no'];

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Checks the shape of the optional `verdicts` key.
 * @param {object} matrix the parsed matrix.json
 * @returns {{code:string,message:string}[]} `shape` problems; empty when `verdicts` is absent or sound
 */
export function verdictsStructure(matrix) {
  const { verdicts } = matrix;
  if (verdicts === undefined) return [];
  if (!isObject(verdicts) || !VERDICT_BY.includes(verdicts.by)) return [problem('shape', `verdicts: by must be ${VERDICT_BY.join(' or ')} (the final gate records them, never a builder)`)];
  if (!isObject(verdicts.rows)) return [problem('shape', 'verdicts.rows must be an object of "<row key>": "yes" or "no"')];
  return Object.entries(verdicts.rows)
    .filter(([, verdict]) => !VERDICT_VALUES.includes(verdict))
    .map(([key]) => problem('shape', `verdicts.rows["${key}"] must be "yes" or "no"`));
}

/**
 * The problem of one row that needs the final gate's verdict.
 * @param {object} matrix a structurally sound matrix
 * @param {string} key the row key
 * @param {{question: string, no: string}} text `question` is what the gate answers; `no` says what a "no" means
 * @param {object} [extra] fields the problem carries too (`cell`, `cause`), so problems group by root cause
 * @returns {{code:string,message:string}|null} null when the verdict is "yes"; `verdict-no` or `no-verdict` otherwise
 */
export function verdictProblem(matrix, key, { question, no, ...extra }) {
  const verdict = matrix.verdicts?.rows?.[key];
  if (verdict === 'yes') return null;
  if (verdict === 'no') return problem('verdict-no', `${key}: the final gate's verdict is no: ${no}`, extra);
  return problem('no-verdict', `${key}: no verdict yet: ${question}; the final gate (pixel-qa, or tess) records "yes" or "no" at verdicts.rows`, extra);
}

// A control's reasons: a new component, each dropped default state and a "none:" reference.
function controlReasons(surface, control) {
  const where = `${surface.id} ${control.id}`;
  const dropped = isObject(control.dropped) ? Object.entries(control.dropped) : [];
  return [
    [`${where} component.new`, control.component?.new],
    ...dropped.map(([state, text]) => [`${where} dropped ${state}`, text]),
    [`${where} reference`, noneReason(control.reference)],
  ];
}

// Every [where, text] a reason is written at, in the matrix as written (the cells before merging).
function reasonSites(matrix) {
  const cells = (matrix.cells ?? []).filter((cell) => cell.status === 'na' || cell.status === 'deferred');
  return [
    ...cells.map((cell) => [`${cell.surface} ${cell.state} ${cell.locale}`, cell.reason]),
    ...matrix.surfaces.flatMap((surface) => [[`${surface.id} controls`, noneReason(surface.controls)], ...controlsOf(surface).flatMap((control) => controlReasons(surface, control))]),
    ['deliverable.mockExcluded', matrix.deliverable?.mockExcluded],
    ['stateWidthsReason', matrix.stateWidthsReason],
    ['localeWidthsReason', matrix.localeWidthsReason],
    ...(matrix.frames ?? []).map((frame) => [`frame ${frame.node} notBuilt`, frame.notBuilt]),
  ];
}

/**
 * One verdict row per distinct reason text written in the matrix: the checker judges whether it is a real reason.
 * @param {object} matrix a structurally sound matrix
 * @returns {{code:string,message:string}[]} `no-verdict` or `verdict-no` problems, keyed `reason: <text>`
 */
export function reasonVerdictProblems(matrix) {
  const places = new Map();
  for (const [where, value] of reasonSites(matrix)) {
    if (!hasReason(value) || isPlaceholder(value)) continue;
    const text = value.trim();
    places.set(text, [...(places.get(text) ?? []), where]);
  }
  return [...places].map(([text, wheres]) => {
    const more = wheres.length > 1 ? ` (+${wheres.length - 1} more)` : '';
    return verdictProblem(matrix, `reason: ${text}`, { question: `is this a real reason? used at ${wheres[0]}${more}`, no: 'not a real reason' });
  }).filter(Boolean);
}
