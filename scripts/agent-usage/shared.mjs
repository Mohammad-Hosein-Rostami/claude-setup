// Purpose: the names that two or more parts of scripts/agent-usage.mjs use (the entry, agent-usage/boss-rules.mjs,
//   agent-usage/cost.mjs and agent-usage/builders.mjs), kept in one place so no copy drifts from another. A name only one
//   part uses lives in that part.
// Exports: median, sum, share, tokens (number helpers for the rule lines); MINUTE_MS; BOSS_REPORTERS (the agents that report
//   to the boss: B5, C2); BOSS_OWN_FILES (the notes and reports the boss may touch: M3, B6); REPORT_OK and REPORT_MUST_FIX
//   (tess's verdict line: C5, C7).
// Invariants: pure; no file or process access.

export const MINUTE_MS = 60 * 1000;
export const BOSS_OWN_FILES = /REPORT-|detail-|HANDOFF|\/scratchpad\/|claude-setup-reports/; // M3: notes and reports the boss may touch
export const BOSS_REPORTERS = new Set(['lex', 'lex-brainstorm', 'dev', 'tess', 'max']);
export const REPORT_OK = /\bmain:\s*ok\b/; // C5, C7: tess's verdict line, `main: ok` or `main: must-fix <n>`
export const REPORT_MUST_FIX = /\bmain:\s*must-fix\b/;

export const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
export const sum = (values) => values.reduce((total, value) => total + value, 0);
export const share = (count, of) => ({ count, of, text: of === 0 ? 'no runs' : `${count} of ${of} (${Math.round((100 * count) / of)}%)` });
export const tokens = (count) => (count >= 1e6 ? `${(count / 1e6).toFixed(1)}M` : `${(count / 1e3).toFixed(1)}k`);
