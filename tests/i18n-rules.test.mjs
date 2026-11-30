// Pins the key values of the 14 i18n-build rules in the skill, and the WCAG 1.4.12 values and the alreq source in the standard, so an
// edit that drops a rule or changes a value fails; a reworded rule that keeps its values passes.
// Invariant: each rule is the one line starting `N. ` in its file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');

const SKILL = 'home/skills/i18n-build/SKILL.md';
const STANDARD = 'home/standards/i18n.md';

// Rule 8 holds the values of WCAG 2.2 SC 1.4.12, so a wrong one (0.14em, line height 1.2, spacing 1.5x) must fail.
const SKILL_VALUES = {
  1: ['dir=auto'],
  2: ['Isolate numbers'],
  3: ['margin-inline'],
  4: ['never mirror logos'],
  5: ['3+ lines'],
  6: ['200-300% up to 10 characters, 130% over 70'],
  7: ['Arabic and Thai'],
  8: ['line height 1.5', 'paragraph spacing 2x', '0.12em', '0.16em', '1.4.12'],
  9: ['letter-spacing', 'Arabic-script'],
  10: ['font-synthesis: none'],
  11: ['+2 pt'],
  12: ['Intl'],
  13: ['ICU message'],
  14: ['phone, email, URL', 'LTR'],
};
const STANDARD_VALUES = {
  7: ['https://www.w3.org/TR/alreq/#h_baselines'],
  8: ['line height 1.5', 'paragraph spacing 2x', '0.12em', '0.16em'],
};

/** Returns the one line of `text` that starts with `number` and a dot; fails when there are none or several. */
function ruleLine(text, number) {
  const lines = text.split(/\r?\n/).filter((line) => line.startsWith(`${number}. `));
  assert.equal(lines.length, 1, `rule ${number}: one line starting "${number}. "`);
  return lines[0];
}

for (const [number, values] of Object.entries(SKILL_VALUES)) {
  test(`i18n-build rule ${number} keeps ${values.join(', ')}`, () => {
    const line = ruleLine(read(SKILL), number);
    for (const value of values) assert.ok(line.includes(value), `rule ${number} lost "${value}": ${line}`);
  });
}

for (const [number, values] of Object.entries(STANDARD_VALUES)) {
  test(`standards/i18n.md rule ${number} keeps ${values.join(', ')}`, () => {
    const line = ruleLine(read(STANDARD), number);
    for (const value of values) assert.ok(line.includes(value), `rule ${number} lost "${value}": ${line}`);
  });
}
