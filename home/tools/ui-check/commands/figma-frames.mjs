// Purpose: `figma-frames` - list the frames under some Figma nodes, and the variants of their component sets, into a frames file that `ui-coverage` reads as the design inventory.
// Exports: options, apiNodeId, framesOf, variantsOf, targetsOf, cachedBaseline, framesFileOf, staleLines, run. A `--node` may be a URL id (`12-40`); it is sent to Figma as `12:40`.
// Invariants: framesOf is pure; the frames file is `{ file, source, fetchedAt, frames: [{ node, name, page, width, height, cache, cacheProblem? }], variants: [{ node, name, set, page, width, height, cache, cacheProblem? }] }`.
// One nodes call per --node at depth 3 through lib/figma-api.mjs (reads the token from env FIGMA_TOKEN or, on macOS, the keychain item figma-token; never prints it); it reads each listed node's cache folder (meta.json, spec.json and the first 24 bytes of baseline.png) and never writes the cache.
// A size that is not finite is written as null by JSON and named by its error line; a frame or variant whose baseline cannot be shown to have the Figma size is printed, never an exit code.
// Exit 0 ok; no token, an API error or an --out folder that does not exist is exit 2 (cli.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { parse, need } from '../lib/args.mjs';
import { UsageError } from '../lib/errors.mjs';
import { fetchNode } from '../lib/figma-api.mjs';
import { cacheDir, isCached } from '../lib/cache.mjs';

export const options = {
  file: { type: 'string' },
  node: { type: 'string', multiple: true },
  out: { type: 'string' },
};

// The nodes endpoint returns the node and three levels under it: enough for node -> frame, node -> section -> frame and node -> section -> component set -> variant.
const NODE_DEPTH = 3;
const FRAME_TYPES = new Set(['FRAME', 'COMPONENT']);
const JSON_INDENT = 2;
const ISO_DATE_LENGTH = 10; // YYYY-MM-DD of an ISO time

/** A Figma node id as the API wants it: the URL form `12-40` becomes `12:40`. */
export const apiNodeId = (node) => node.trim().replace(/^(\d+)-(\d+)$/, '$1:$2');

// A number that is not finite (Infinity, NaN) is kept, so staleLines reports it as an error instead of hiding it behind null; null only when Figma sent no number.
const sizeOf = (box, side) => (typeof box?.[side] === 'number' ? Math.ceil(box[side]) : null);

/**
 * The frames of one requested node: each FRAME or COMPONENT that is a child of the node or of a SECTION child of it.
 * @param {{name?: string, children?: object[]}} document the node document fetched with depth 2 or more
 * @returns {{node: string, name: string, page: string, width: number|null, height: number|null}[]} in document order; width and height are ceil of the bounding box (null when Figma sent none; Infinity or NaN kept as Figma sent them)
 */
export function framesOf(document) {
  const children = document.children ?? [];
  const candidates = children.flatMap((child) => (child.type === 'SECTION' ? child.children ?? [] : [child]));
  return candidates
    .filter((child) => FRAME_TYPES.has(child.type))
    .map((frame) => ({ node: frame.id, name: frame.name, page: document.name, width: sizeOf(frame.absoluteBoundingBox, 'width'), height: sizeOf(frame.absoluteBoundingBox, 'height') }));
}

const VARIANT_TYPE = 'COMPONENT';
const SET_TYPE = 'COMPONENT_SET';

const variantsOfSet = (set, page) => (set.children ?? [])
  .filter((child) => child.type === VARIANT_TYPE)
  .map((variant) => ({ node: variant.id, name: variant.name, set: set.name, page, width: sizeOf(variant.absoluteBoundingBox, 'width'), height: sizeOf(variant.absoluteBoundingBox, 'height') }));

/**
 * The variants of the component sets of one requested node: each COMPONENT inside a COMPONENT_SET that sits where
 * `framesOf` looks (a child of the node or of a SECTION child of it). `framesOf` skips component sets; these are the
 * baselines for control states (hover, focus, disabled ...).
 * @param {{name?: string, children?: object[]}} document the node document (depth 3 or the whole subtree, so the variants are in it)
 * @returns {{node: string, name: string, set: string, page: string, width: number|null, height: number|null}[]} in document order
 */
export function variantsOf(document) {
  const children = document.children ?? [];
  const candidates = children.flatMap((child) => (child.type === 'SECTION' ? child.children ?? [] : [child]));
  return candidates.filter((child) => child.type === SET_TYPE).flatMap((set) => variantsOfSet(set, document.name));
}

/**
 * What `figma-pull --bulk` and `figma-refresh` cache for one node: the node itself when it is a FRAME or COMPONENT,
 * the variants when it is a COMPONENT_SET, else its frames (`framesOf`) followed by its variants (`variantsOf`).
 * @param {{id: string, name?: string, type?: string, children?: object[]}} document the node document (whole subtree)
 * @returns {{node: string, name: string, kind: 'frame'|'variant', set?: string}[]} a node listed once, in document order
 */
export function targetsOf(document) {
  if (FRAME_TYPES.has(document.type)) return [{ node: document.id, name: document.name, kind: 'frame' }];
  const variants = document.type === SET_TYPE ? variantsOfSet(document, document.name) : variantsOf(document);
  const frames = document.type === SET_TYPE ? [] : framesOf(document);
  return [
    ...frames.map(({ node, name }) => ({ node, name, kind: 'frame' })),
    ...variants.map(({ node, name, set }) => ({ node, name, kind: 'variant', set })),
  ];
}

// A PNG starts with its signature, then the IHDR chunk: length, type "IHDR", width and height, 4 bytes each, big-endian.
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_HEAD_BYTES = 24;
const IHDR_TYPE_AT = 12;
const PNG_WIDTH_AT = 16;
const PNG_HEIGHT_AT = 20;
const WHOLE_PIXEL = 1;
const RENDER_MATCH_PX = 1; // as commands/compare.mjs

const isPositive = (value) => Number.isFinite(value) && value > 0;
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const near = (a, b) => Math.abs(a - b) <= RENDER_MATCH_PX;

/** The size of a PNG in px from its header only, never the image; null when the file does not start as a PNG (a short file reads as zeros). */
function pngSize(file) {
  const head = Buffer.alloc(PNG_HEAD_BYTES);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, head, 0, PNG_HEAD_BYTES, 0);
  } finally {
    fs.closeSync(fd);
  }
  const isPng = head.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) && head.toString('latin1', IHDR_TYPE_AT, PNG_WIDTH_AT) === 'IHDR';
  return isPng ? { width: head.readUInt32BE(PNG_WIDTH_AT), height: head.readUInt32BE(PNG_HEIGHT_AT) } : null;
}

function readCacheFile(dir, name, read) {
  try {
    return read(path.join(dir, name));
  } catch (error) {
    throw new Error(`${name}: ${error.message}`, { cause: error }); // the error names the file, so the stale line can say which one
  }
}

// figma-pull exports the node box (use_absolute_bounds), so its PNG is the box x scale rounded to a whole pixel, up or down; an integer size must match exactly.
const isBoxExport = (png, meta) => Math.abs(png.width - meta.width * meta.scale) < WHOLE_PIXEL && Math.abs(png.height - meta.height * meta.scale) < WHOLE_PIXEL;

// Figma's own export (figma-pull --from-export) may hold the render bounds; the same rule as renderCapture in commands/compare.mjs.
function isRenderExport(png, root, scale) {
  const { render } = root;
  if (!render || (render.x === 0 && render.y === 0 && render.w === root.w && render.h === root.h)) return false;
  return near(png.width, render.w * scale) && near(png.height, render.h * scale);
}

/** Why the three cache files do not show the size meta.json names, or null when they agree. */
function baselineProblem({ meta, spec, png }) {
  // the rule of readCache (lib/cache.mjs): width, height and scale are positive numbers
  if (!isPositive(meta?.width) || !isPositive(meta.height) || !isPositive(meta.scale)) return 'meta.json has no positive width, height and scale';
  const root = spec?.root;
  if (root?.w !== meta.width || root.h !== meta.height) return `spec.json root is ${root?.w ?? 'none'}x${root?.h ?? 'none'}, meta.json ${meta.width}x${meta.height}`;
  if (png === null) return 'baseline.png is not a PNG';
  if (isBoxExport(png, meta) || isRenderExport(png, root, meta.scale)) return null;
  return `baseline.png is ${png.width}x${png.height} px, meta.json ${meta.width}x${meta.height} at scale ${meta.scale}`;
}

/**
 * The baseline cached for one node: meta.json, spec.json and the baseline.png header must agree on its size (never written).
 * @param {string} fileKey Figma file key
 * @param {string} node node id (`12:40`)
 * @param {string} [root] another cache root (default ~/.cache/figma)
 * @returns {{cache: {width: number, height: number, scale: number, fetchedAt: string|null}|null, cacheProblem?: string}} cache width and height are CSS px rounded up, so they compare with the Figma size; cache is null with no cacheProblem when the folder is not complete, and null with a cacheProblem when a file cannot be read or the three files disagree
 */
export function cachedBaseline(fileKey, node, root) {
  const dir = cacheDir(fileKey, node, root);
  if (!isCached(dir)) return { cache: null };
  let files;
  try {
    files = {
      meta: readCacheFile(dir, 'meta.json', readJson),
      spec: readCacheFile(dir, 'spec.json', readJson),
      png: readCacheFile(dir, 'baseline.png', pngSize),
    };
  } catch (error) {
    return { cache: null, cacheProblem: error.message }; // a file that cannot be read is listed with its reason, never thrown
  }
  const problem = baselineProblem(files);
  if (problem !== null) return { cache: null, cacheProblem: problem };
  const { meta } = files;
  return { cache: { width: Math.ceil(meta.width), height: Math.ceil(meta.height), scale: meta.scale, fetchedAt: typeof meta.fetchedAt === 'string' ? meta.fetchedAt : null } };
}

/**
 * The frames file: the frames and variants from Figma, each with its cached baseline.
 * @param {{file: string, source: string, frames: object[], variants?: object[], now: number, cacheRoot?: string}} input `variants` defaults to none; `now` is ms since epoch (the time after the last nodes call); `cacheRoot` is optional (tests point it at a temp folder)
 * @returns {{file: string, source: string, fetchedAt: string, frames: object[], variants: object[]}} the object written to --out
 */
export function framesFileOf({ file, source, frames, variants = [], now, cacheRoot }) {
  const withBaseline = (entry) => ({ ...entry, ...cachedBaseline(file, entry.node, cacheRoot) });
  return { file, source, fetchedAt: new Date(now).toISOString(), frames: frames.map(withBaseline), variants: variants.map(withBaseline) };
}

// Only an exact match of both sides is not listed: anything that cannot be compared exactly is listed.
const matchesFigma = ({ width, height, cache }) => Number.isFinite(width) && Number.isFinite(height)
  && cache !== null && cache.width === width && cache.height === height;
const isNotFinite = (value) => typeof value === 'number' && !Number.isFinite(value);
const pulledText = (fetchedAt) => (fetchedAt === null ? 'at an unknown time' : fetchedAt.slice(0, ISO_DATE_LENGTH));

function cacheText({ cache, cacheProblem }) {
  if (cache !== null) return `${cache.width}x${cache.height} (pulled ${pulledText(cache.fetchedAt)})`;
  return cacheProblem === undefined ? 'none' : `unusable (${cacheProblem})`;
}

const figmaText = ({ width, height }) => (Number.isFinite(width) && Number.isFinite(height)
  ? `${width}x${height}`
  : `size unknown (width ${width ?? 'none'}, height ${height ?? 'none'})`);

function lineOf(entry, file) {
  const side = ['width', 'height'].find((key) => isNotFinite(entry[key]));
  if (side !== undefined) return `error: ${entry.node} "${entry.name}": Figma sent ${side} ${entry[side]}, which is not a size, so its baseline cannot be compared`;
  return `stale baseline ${entry.node} "${entry.name}": cache ${cacheText(entry)}, Figma ${figmaText(entry)}: run ui-check figma-pull --file ${file} --node ${entry.node} --refresh`;
}

/**
 * One line per frame or variant whose baseline cannot be shown to have the Figma size: a stale line when the cache is missing, unusable or has another width or height, or a Figma side is missing; an error line when a Figma side is a number that is not finite.
 * @param {{file: string, frames: object[], variants: object[]}} data a frames file from `framesFileOf`
 * @returns {string[]} frames first, then variants, each in order
 */
export function staleLines(data) {
  return [...data.frames, ...data.variants].filter((entry) => !matchesFigma(entry)).map((entry) => lineOf(entry, data.file));
}

/** Run figma-frames. @returns {Promise<number>} exit code */
export async function run(argv) {
  const values = parse(argv, options);
  need(values, 'file', 'node', 'out');
  if (!fs.statSync(path.dirname(path.resolve(values.out)), { throwIfNoEntry: false })?.isDirectory()) {
    throw new UsageError(`cannot write ${values.out}: the folder does not exist`); // checked before any request
  }
  const nodes = values.node.map(apiNodeId);
  const frames = new Map();
  const variants = new Map();
  for (const node of nodes) {
    const document = await fetchNode(values.file, node, NODE_DEPTH);
    for (const frame of framesOf(document)) frames.set(frame.node, frame);
    for (const variant of variantsOf(document)) variants.set(variant.node, variant);
  }
  // a component set asked for by its own --node lists its variants as frames (framesOf), so each node is listed once
  const listedVariants = [...variants.values()].filter((variant) => !frames.has(variant.node));
  const source = `ui-check figma-frames --file ${values.file} ${nodes.map((node) => `--node ${node}`).join(' ')}`;
  const data = framesFileOf({ file: values.file, source, frames: [...frames.values()], variants: listedVariants, now: Date.now() });
  fs.writeFileSync(values.out, `${JSON.stringify(data, null, JSON_INDENT)}\n`);
  const stale = staleLines(data);
  for (const line of stale) console.log(line);
  console.log(`${values.out}: ${frames.size} frames and ${listedVariants.length} variants from ${nodes.length} node${nodes.length === 1 ? '' : 's'}, ${stale.length} stale baseline${stale.length === 1 ? '' : 's'}`);
  return 0;
}
