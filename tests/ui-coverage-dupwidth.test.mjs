// Tests for a width listed twice: ui-coverage's validateStructure reports one shape problem per repeated width in `widths` and in
// `stateWidths`, and ui-proof's renderMap / runFiles hold each lane-matrix width once, in first-seen order. Fixtures are built in code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateStructure } from '../home/tools/ui-coverage/lib/shape.mjs';
import { renderMap, runFiles } from '../home/tools/ui-proof/lib/ui-plan-proof.mjs';

const SHAPE = 'shape';
const DEFAULT_WIDTHS = [360, 768, 1280];
const LOCALES = [{ tag: 'en', dir: 'ltr' }];

/** The smallest matrix validateStructure accepts, with the given widths (and stateWidths when given). */
const matrix = (widths, stateWidths) => ({
  locales: LOCALES,
  widths,
  ...(stateWidths === undefined ? {} : { stateWidths }),
  surfaces: [{ id: 'a', kind: 'screen', source: 'x', controls: 'none: no controls on it' }],
});
const messages = (problems) => problems.map((p) => p.message);

test('a width listed twice in widths is one shape problem naming it, not the other widths', () => {
  const problems = validateStructure(matrix([320, 768, 320]));
  assert.equal(problems.length, 1, JSON.stringify(problems));
  assert.equal(problems[0].code, SHAPE);
  assert.match(problems[0].message, /duplicate width in widths/);
  assert.match(problems[0].message, /\b320\b/);
  assert.doesNotMatch(problems[0].message, /768/);
});

test('distinct widths give no problem', () => {
  assert.deepEqual(validateStructure(matrix([320, 768])), []);
});

test('a width repeated three times is one problem; two repeated widths are two problems', () => {
  assert.deepEqual(messages(validateStructure(matrix([320, 320, 320]))), ['duplicate width in widths: 320']);
  assert.deepEqual(messages(validateStructure(matrix([320, 320, 768, 768]))), ['duplicate width in widths: 320', 'duplicate width in widths: 768']);
});

test('a width repeated in stateWidths is reported as that and not as a subset problem', () => {
  const problems = validateStructure(matrix([320, 768], [320, 320]));
  assert.deepEqual(messages(problems), ['duplicate width in stateWidths: 320']);
  assert.equal(problems[0].code, SHAPE);
});

test('stateWidths that are distinct and inside widths give no problem', () => {
  assert.deepEqual(validateStructure(matrix([320, 768], [320, 768])), []);
});

test('stateWidths outside widths still give the subset problem and no duplicate problem', () => {
  assert.deepEqual(messages(validateStructure(matrix([320, 768], [320, 1024]))), ['stateWidths must be a non-empty subset of widths']);
});

test('a repeat in widths is reported once when stateWidths is clean', () => {
  assert.deepEqual(messages(validateStructure(matrix([320, 320], [320]))), ['duplicate width in widths: 320']);
});

test('a bad width is still reported as a bad width', () => {
  const problems = validateStructure(matrix([0, 320]));
  assert.equal(problems.length, 1, JSON.stringify(problems));
  assert.equal(problems[0].code, SHAPE);
  assert.match(problems[0].message, /^bad width: 0$/);
});

const SURFACES = [{ id: 's', needs: ['same'], url: 'http://x' }];

/** The widths of the render map and of the states file `ui-proof plan --write-run` writes, for a lane matrix with these widths. */
function widthsFor(laneWidths) {
  const map = renderMap({ paths: [], laneMatrix: { widths: laneWidths, locales: LOCALES }, surfaces: SURFACES });
  return { map: map.widths, states: JSON.parse(runFiles(SURFACES, map).statesText).defaults.widths };
}

test('a repeated lane-matrix width is held once in first-seen order, not sorted, in the map and the states file', () => {
  assert.deepEqual(widthsFor([768, 360, 768, 1280]), { map: [768, 360, 1280], states: [768, 360, 1280] });
});

test('distinct lane-matrix widths are kept as given, and a repeat that is not adjacent is merged', () => {
  assert.deepEqual(widthsFor([1280, 360]), { map: [1280, 360], states: [1280, 360] });
  assert.deepEqual(widthsFor([320, 320, 320]), { map: [320], states: [320] });
  assert.deepEqual(widthsFor([360, 768, 360, 1280]), { map: [360, 768, 1280], states: [360, 768, 1280] });
});

test('invalid lane-matrix widths are dropped before the merge; none left means the default widths', () => {
  assert.deepEqual(widthsFor([768, 'x', -1, 768.5, 768]), { map: [768], states: [768] });
  assert.deepEqual(widthsFor(['x', -1, 0]), { map: DEFAULT_WIDTHS, states: DEFAULT_WIDTHS });
  assert.deepEqual(widthsFor([]), { map: DEFAULT_WIDTHS, states: DEFAULT_WIDTHS });
});

test('the run matrix has one cell per width: a repeated width does not demand a cell twice', () => {
  const map = renderMap({ paths: [], laneMatrix: { widths: [768, 360, 768], locales: LOCALES }, surfaces: SURFACES });
  const cellWidths = JSON.parse(runFiles(SURFACES, map).matrixText).cells.map((cell) => cell.width);
  assert.deepEqual(cellWidths, map.states.flatMap(() => [768, 360]));
});
