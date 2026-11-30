// Purpose: `frame` - print a cached Figma frame's size and every node's box and style values to build from (no Figma call).
// Exports: options, frameLines, run.
// Exit 0; 2 when the cache is incomplete (readCache's message) or a flag is wrong.
// Invariants: frameLines is pure; reads the cache, never writes it; one line per node, no cap.
import { parse, need } from '../lib/args.mjs';
import { readCache } from '../lib/cache.mjs';

export const options = {
  cache: { type: 'string' }, // a figma-pull cache folder holding baseline.png, spec.json and meta.json
};

const TEXT_LENGTH = 60; // characters of a text node's wording shown
const ISO_DATE_LENGTH = 10; // YYYY-MM-DD of an ISO time

const pulledDate = (fetchedAt) => (typeof fetchedAt === 'string' ? fetchedAt.slice(0, ISO_DATE_LENGTH) : 'unknown');
const styleValue = (value) => (typeof value === 'object' ? JSON.stringify(value) : String(value));

function nodeLine(node) {
  const parts = [node.id, node.type, node.name, `${node.x},${node.y} ${node.w}x${node.h}`];
  // Array.from counts characters, so an emoji is never cut in half; JSON.stringify keeps a newline or quote on the one line.
  if (node.text !== undefined) parts.push(`text ${JSON.stringify(Array.from(node.text).slice(0, TEXT_LENGTH).join(''))}`);
  const style = Object.entries(node.style)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${styleValue(value)}`);
  if (style.length > 0) parts.push(style.join('; '));
  return parts.join(' | ');
}

/**
 * The frame's size and one line per node, so the agent builds from exact numbers instead of reading crops.
 * @param {{root: {name: string}, nodes: object[]}} spec flattened spec.json
 * @param {{width: number, height: number, scale: number, fetchedAt?: string}} meta meta.json
 * @returns {string[]} line 1 (name, size, scale, pull date), then one line per spec node in its order
 */
export function frameLines(spec, meta) {
  return [`frame: ${spec.root.name} ${meta.width} x ${meta.height} @${meta.scale}x, pulled ${pulledDate(meta.fetchedAt)}`, ...spec.nodes.map(nodeLine)];
}

/** Run frame. @param {string[]} argv @returns {Promise<number>} exit code */
export async function run(argv) {
  const values = parse(argv, options);
  need(values, 'cache');
  const { spec, meta } = readCache(values.cache);
  console.log(frameLines(spec, meta).join('\n'));
  return 0;
}
