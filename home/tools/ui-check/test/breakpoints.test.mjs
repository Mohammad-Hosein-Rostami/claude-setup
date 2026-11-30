// Purpose: browser-free tests for the pure parts of `breakpoints`: parseQuery (the rounding of each operator, px/em/rem, the number-first range form, merging several
// comparisons, text that holds no width comparison) and edgeWidths (floor and top, b-1 and b inside the window, extra widths, order and duplicates). Exports: none.
import assert from 'node:assert/strict';
import test from 'node:test';
import { edgeWidths, parseQuery } from '../commands/breakpoints.mjs';

const FLOOR = 320; // the default window, RESPONSIVE.widths[0] and .at(-1)
const TOP = 1920;

/** One test per row: the query text and the breakpoints it must give. */
function readsAs(title, rows) {
  for (const [query, breakpoints] of rows) {
    test(`${title}: ${query}`, () => assert.deepEqual(parseQuery(query), { breakpoints }));
  }
}

readsAs('max-width gives the next whole px above the limit', [
  ['(max-width: 900px)', [901]],
  ['(max-width: 600px)', [601]],
  ['(max-width: 899.95px)', [900]],
]);

readsAs('width <= gives the next whole px above the limit', [
  ['(width <= 600px)', [601]],
  ['(width <= 599.5px)', [600]],
]);

readsAs('width < gives the limit rounded up', [
  ['(width < 600px)', [600]],
  ['(width < 600.5px)', [601]],
]);

readsAs('width > gives the next whole px above the limit', [
  ['(width > 600px)', [601]],
  ['(width > 600.5px)', [601]],
]);

readsAs('width >= gives the limit rounded up', [
  ['(width >= 600px)', [600]],
  ['(width >= 600.2px)', [601]],
]);

readsAs('min-width gives the limit rounded up, never to the nearest', [
  ['(min-width: 600px)', [600]],
  ['(min-width: 600.2px)', [601]],
  ['(min-width: 600.7px)', [601]],
]);

readsAs('a number before width flips the operator', [
  ['(400px <= width)', [400]],
  ['(400px < width)', [401]],
  ['(400px >= width)', [401]],
  ['(400px > width)', [400]],
  ['(400px <= width <= 700px)', [400, 701]],
  ['(400px < width < 700px)', [401, 700]],
]);

readsAs('em and rem count 16 px each, in any letter case', [
  ['(min-width: 40em)', [640]],
  ['(min-width: 40rem)', [640]],
  ['(min-width: 37.5em)', [600]],
  ['(max-width: 40rem)', [641]],
  ['(max-width: 37.5em)', [601]],
  ['(MIN-WIDTH: 40EM)', [640]],
  ['(min-width: 40PX)', [40]],
]);

readsAs('several comparisons in one text are merged ascending, each width once', [
  ['(min-width: 900px) and (max-width: 599px)', [600, 900]],
  ['(min-width: 600px), (min-width: 600px) and (max-width: 899px)', [600, 900]],
  ['(min-width: 1000px) and (max-width: 499px)', [500, 1000]], // numeric order: as text 1000 sorts before 500
]);

const NOT_WIDTH_QUERIES = [
  '(prefers-color-scheme: dark)',
  '(min-height: 600px)',
  '(min-device-width: 400px)',
  '(device-width >= 400px)',
  '(max-device-width: 400px)',
  '(orientation: portrait)',
  '',
  '(min-width: 40vw)',
  '(-webkit-min-width: 400px)',
  '  (orientation: portrait)  ',
];

for (const text of NOT_WIDTH_QUERIES) {
  test(`parseQuery returns the exact text as unread and no breakpoints: ${JSON.stringify(text)}`, () => {
    assert.deepEqual(parseQuery(text), { unread: text });
  });
}

test('edgeWidths keeps the floor and the top and puts b-1 and b between them', () => {
  assert.deepEqual(edgeWidths([900]), [FLOOR, 899, 900, TOP]);
});

test('edgeWidths with no breakpoint is the floor and the top', () => {
  assert.deepEqual(edgeWidths([]), [FLOOR, TOP]);
});

test('edgeWidths sorts the extra widths in numerically, never appends them', () => {
  assert.deepEqual(edgeWidths([900], { extra: [500] }), [FLOOR, 500, 899, 900, TOP]);
  assert.deepEqual(edgeWidths([900], { extra: [1530] }), [FLOOR, 899, 900, 1530, TOP]);
});

test('edgeWidths keeps an extra width outside the window as given', () => {
  assert.deepEqual(edgeWidths([], { extra: [100, 2500] }), [100, FLOOR, TOP, 2500]);
});

test('edgeWidths lists a width once when breakpoints, extras and the window meet', () => {
  assert.deepEqual(edgeWidths([321]), [FLOOR, 321, TOP]);
  assert.deepEqual(edgeWidths([900], { extra: [900, FLOOR] }), [FLOOR, 899, 900, TOP]);
  assert.deepEqual(edgeWidths([900, 901]), [FLOOR, 899, 900, 901, TOP]);
});

test('edgeWidths drops a breakpoint edge outside [floor, top], keeps one on the border', () => {
  assert.deepEqual(edgeWidths([FLOOR, 1921]), [FLOOR, TOP]);
  assert.deepEqual(edgeWidths([0]), [FLOOR, TOP]);
  assert.deepEqual(edgeWidths([TOP]), [FLOOR, 1919, TOP]);
  assert.deepEqual(edgeWidths([200, 2500]), [FLOOR, TOP]);
});

test('edgeWidths sorts numerically, not as text', () => {
  assert.deepEqual(edgeWidths([1000, 500]), [FLOOR, 499, 500, 999, 1000, TOP]);
});

test('edgeWidths takes a custom floor and top for the window', () => {
  assert.deepEqual(edgeWidths([500], { floor: 400, top: 600 }), [400, 499, 500, 600]);
  assert.deepEqual(edgeWidths([300, 700], { floor: 400, top: 600 }), [400, 600]);
});

test('edgeWidths over a parsed max-width lists the breakpoint and the width below it', () => {
  assert.deepEqual(edgeWidths(parseQuery('(max-width: 900px)').breakpoints), [FLOOR, 900, 901, TOP]);
});
