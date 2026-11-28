// Purpose: the id rule of long-run, in a module with no dependencies, so the message hook (../inbox-hook.mjs) checks a step id
//   without loading zod or the job schema on every tool call.
// Exports: ID_PATTERN (job.mjs re-exports it).
// Invariants: node only, no imports.

/** A job name and every step and item id: they become file names and branch parts. */
export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
