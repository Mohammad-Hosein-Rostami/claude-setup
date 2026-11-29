// Reads Claude Code's <task-notification> text for the agent-tree history and the board.
// Exports: NOTICE_TAG, noticeOf(text) -> { childId, toolUseId, status, interim } | null.
// Format read (Claude Code internal, observed 2.1.330; not a contract): <task-notification> <task-id>ID</task-id>
// <tool-use-id>ID</tool-use-id> ... <status>completed|failed|killed</status> <summary>...</summary>
// Invariants: pure (no fs, no env, no clock). Reads one notice using the first match for each field in the text.

export const NOTICE_TAG = '<task-notification>';
const NOTICE_FIELDS = { childId: /<task-id>(\w+)<\/task-id>/, toolUseId: /<tool-use-id>(\w+)<\/tool-use-id>/,
  status: /<status>(\w+)<\/status>/ };
const NOTICE_SUMMARY = /<summary>([^<]{0,2000})<\/summary>/; // the interim words, never the result text that may quote them
const INTERIM_TEXT = 'is waiting on its own background work';

/**
 * Reads task notice fields so the history and the board interpret the same text the same way.
 * @param {string} text - the message text
 * @returns {{ childId: string | null, toolUseId: string | null, status: string | null, interim: boolean } | null}
 *   The first notice's fields, or null when the text has no <task-notification> tag.
 */
export function noticeOf(text) {
  if (!text.includes(NOTICE_TAG)) return null;
  const fields = Object.fromEntries(Object.entries(NOTICE_FIELDS).map(([field, tag]) => [field, tag.exec(text)?.[1] ?? null]));
  return { ...fields, interim: (NOTICE_SUMMARY.exec(text)?.[1] ?? '').includes(INTERIM_TEXT) };
}
