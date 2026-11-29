// Purpose: parse frontmatter, read files, list folder entries, and format Markdown tables and sections for scripts/catalog.mjs
//   to build docs/catalog.md.
// Exports: readFrontmatter, code, read, sortedNames, table, section.
// Invariants: only read and sortedNames access the filesystem, and both are read-only. Listings omit hidden entries and sort
//   by name. Escaping `|` in table body cells keeps each row's cells intact.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Reads the frontmatter between the first two `---` lines: top-level `key: value` scalars (outer quotes dropped) and top-level
 * `key:` lists of `  - item` lines. Nested maps (such as `mcpServers`) are skipped.
 * @param {string} text the whole file
 * @returns {{ fields: Record<string, string>, lists: Record<string, string[]> }} empty when the file has no frontmatter
 */
export function readFrontmatter(text) {
  const fields = {};
  const lists = {};
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return { fields, lists };
  let listKey = null;
  for (const line of match[1].split(/\r?\n/)) {
    const top = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (top) {
      listKey = top[2] === '' ? top[1] : null;
      if (listKey) lists[listKey] = [];
      else fields[top[1]] = top[2].replace(/^(["'])(.*)\1$/, '$2');
      continue;
    }
    const item = /^\s+- (.+)$/.exec(line);
    if (listKey && item) lists[listKey].push(item[1].trim());
  }
  return { fields, lists };
}

/** A table cell: a `|` inside the text is escaped so it stays one cell. */
const cell = (text) => text.replace(/(?<!\\)\|/g, '\\|');
export const code = (text) => `\`${text}\``;
export const read = (repo, ...parts) => readFileSync(join(repo, ...parts), 'utf8');
// Hidden entries (`.DS_Store`) are never part of the catalog.
export const sortedNames = (folder, keep) => readdirSync(folder).filter((name) => !name.startsWith('.') && keep(name)).sort();

/** A markdown table: the header cells, then one row per cell list. */
export const table = (header, rows) => [
  `| ${header.join(' | ')} |`,
  `| ${header.map(() => '---').join(' | ')} |`,
  ...rows.map((cells) => `| ${cells.map(cell).join(' | ')} |`),
];

/** One `## ` section: its heading, an optional intro line and its body lines. */
export const section = (heading, intro, body) => [`## ${heading}`, '', ...(intro ? [intro, ''] : []), ...body, ''];
