// Purpose: `figma-refresh` - re-fetch the frames and component-set variants under a Figma node into a temp folder and
// say, per frame, whether the cache still matches Figma (spec deep-equal, baseline bytes equal).
// Exports: options, compareEntry, run.
// Invariants: first asks the file version (one Tier 3 call to /v1/files/:key/meta); when the node is a single frame or
// component with a complete cache folder of its own at this --scale and every cached meta.json of the file holds that
// version, it prints `refresh <node>: unchanged (file version <v>), no download` and makes no other call; otherwise
// (always for a page, section or component set, as --bulk pulls) it prints `meta: <why>, full refresh` and does one
// nodes call and one images call (figma-pull's fetchTargets). NEVER writes to the cache (fresh copies go under a new
// os.tmpdir() folder, printed at the end); FIGMA_TOKEN is never printed. Exit 0 when every frame is unchanged (or the
// version shortcut applies), 1 when any is changed, new or gone, 2 on a usage or API error (cli.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, need, toNumber } from '../lib/args.mjs';
import { cacheDir, cachedMetas, isCached, sameVersion, writeCache } from '../lib/cache.mjs';
import { fetchFileVersion } from '../lib/figma-api.mjs';
import { tableRow } from '../lib/report.mjs';
import { apiNodeId } from './figma-frames.mjs';
import { fetchTargets } from './figma-pull.mjs';

export const options = {
  file: { type: 'string' },
  node: { type: 'string' },
  scale: { type: 'string', default: '1' },
};

const MIN_SCALE = 0.01;
const TEMP_PREFIX = 'ui-check-refresh-';
const HEAD = ['node', 'kind', 'name', 'status', 'what differs'];

// A spec as JSON stores it: the fresh object can hold `undefined` fields, which JSON.stringify drops.
const asStored = (spec) => JSON.parse(JSON.stringify(spec));

/**
 * Compare one freshly fetched entry with the cache folder of the same node.
 * @param {string} fileKey Figma file key
 * @param {{target: {node: string, name: string, kind: string}, png: Buffer, spec: object}} entry from fetchTargets
 * @returns {{node: string, kind: string, name: string, status: 'unchanged'|'changed'|'new', differs: string}}
 */
export function compareEntry(fileKey, entry) {
  const { node, name, kind } = entry.target;
  const dir = cacheDir(fileKey, node);
  if (!isCached(dir)) return { node, kind, name, status: 'new', differs: 'not in the cache' };
  const cachedSpec = JSON.parse(fs.readFileSync(path.join(dir, 'spec.json'), 'utf8'));
  const differs = [
    ...(isDeepStrictEqual(cachedSpec, asStored(entry.spec)) ? [] : ['spec']),
    ...(fs.readFileSync(path.join(dir, 'baseline.png')).equals(entry.png) ? [] : ['baseline bytes']),
  ];
  return { node, kind, name, status: differs.length === 0 ? 'unchanged' : 'changed', differs: differs.join(', ') };
}

/** Cache folders that an earlier --bulk pull of this node wrote but that Figma no longer has under it (or hides). */
function goneRows(fileKey, node, freshNodes) {
  return cachedMetas(fileKey)
    .filter(({ meta }) => meta.pulledFrom === node && !freshNodes.has(meta.nodeId))
    .map(({ meta }) => ({ node: meta.nodeId, kind: meta.kind ?? '', name: '', status: 'gone', differs: 'cached, no longer under the node' }));
}

const tally = (rows) => Object.entries(Object.groupBy(rows, (row) => row.status)).map(([status, list]) => `${list.length} ${status}`).join(', ');

// figma-frames targetsOf: a node of these types is its own only target; any other node (a page, section or component
// set) has targets under it that only a full fetch can list.
const SINGLE_TARGET_TYPES = new Set(['FRAME', 'COMPONENT']);

/** The Figma type of the node a cache folder holds (flattenSpec lists the root first), or undefined when spec.json has none. */
const cachedType = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'spec.json'), 'utf8')).nodes?.[0]?.type;

/**
 * Why the version check cannot skip the download, or null when it can: only for a single frame or component whose own
 * cache folder is complete and pulled at this scale, when every meta.json of the file holds Figma's current version. A
 * node with targets under it (a page, section or component set, as --bulk pulls) is always fetched: no file records
 * which targets an earlier pull wrote, so a folder deleted by hand would go unseen.
 * @param {{version: string} | {status: string}} answer from fetchFileVersion
 * @param {string} fileKey Figma file key
 * @param {string} node API node id
 * @param {number} scale the refresh's --scale
 * @returns {string | null} the reason printed as `meta: <reason>, full refresh`, or null for the shortcut
 */
function fullRefreshReason(answer, fileKey, node, scale) {
  if (answer.status !== undefined) return answer.status;
  const metas = cachedMetas(fileKey).map(({ meta }) => meta);
  const dir = cacheDir(fileKey, node);
  if (!isCached(dir)) {
    const isBulk = metas.some((meta) => meta.pulledFrom === node);
    return `file version ${answer.version}, ${node} ${isBulk ? 'was pulled with --bulk: every target under it is compared' : 'not in the cache'}`;
  }
  const type = cachedType(dir);
  if (!SINGLE_TARGET_TYPES.has(type)) return `file version ${answer.version}, ${node} is a ${type ?? 'node of unknown type'}: every target under it is compared`;
  const cachedScale = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).scale;
  if (cachedScale !== scale) return `file version ${answer.version}, ${node} cached at scale ${cachedScale}, not ${scale}`;
  if (!sameVersion(metas, answer.version)) return `file version ${answer.version}, not in every cached meta.json`;
  return null;
}

/** Run figma-refresh. @returns {Promise<number>} exit code: 0 all unchanged (or the file version is the cached one), 1 something changed */
export async function run(argv) {
  const values = parse(argv, options);
  need(values, 'file', 'node');
  const scale = toNumber(values.scale, 'scale', MIN_SCALE);
  const node = apiNodeId(values.node);
  const answer = await fetchFileVersion(values.file);
  const reason = fullRefreshReason(answer, values.file, node, scale);
  if (reason === null) {
    console.log(`refresh ${node}: unchanged (file version ${answer.version}), no download`);
    return 0;
  }
  console.log(`meta: ${reason}, full refresh`);
  const { entries } = await fetchTargets(values.file, node, scale);
  const freshRoot = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX)); // unique per run; the cache is never a target
  for (const entry of entries) writeCache(cacheDir(values.file, entry.target.node, freshRoot), entry);
  const rows = [...entries.map((entry) => compareEntry(values.file, entry)), ...goneRows(values.file, node, new Set(entries.map((entry) => entry.target.node)))];
  console.log(tableRow(HEAD));
  console.log(tableRow(HEAD.map(() => '---')));
  for (const row of rows) console.log(tableRow([row.node, row.kind, row.name, row.status, row.differs]));
  console.log(`refresh ${node}: ${tally(rows)}; fresh copies: ${freshRoot} (the cache was not changed; figma-pull --bulk --refresh updates it)`);
  return rows.every((row) => row.status === 'unchanged') ? 0 : 1;
}
