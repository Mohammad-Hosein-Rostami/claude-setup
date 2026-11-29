// Reads the logs a scenario's checks judge by, besides transcripts. Exports: toolLogCalls(file).
// Sources: the quiet tools' log (`<tool> <args>`, one line per call, clean-env.mjs and shims.mjs).
// Invariants: a missing log is an empty one (a check that needs a line then FAILs); nothing here throws.
import { readFileSync } from 'node:fs';

const linesOf = (file) => {
  try {
    return readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '');
  } catch {
    return [];
  }
};

/** @returns {{tool: string, args: string}[]} the calls a shim or quiet tool logged */
export const toolLogCalls = (file) => linesOf(file).map((line) => {
  const space = line.indexOf(' ');
  return space === -1 ? { tool: line, args: '' } : { tool: line.slice(0, space), args: line.slice(space + 1) };
});
