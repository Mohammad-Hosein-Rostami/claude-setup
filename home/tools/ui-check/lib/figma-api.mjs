// Purpose: minimal Figma REST client (node trees + PNG exports) and the file version, and the token it sends (env FIGMA_TOKEN, else on macOS the keychain item figma-token). The token is never logged or put in a result or an error.
// Exports: fetchNode(fileKey, nodeId, depth?), fetchNodes(fileKey, nodeIds, depth?), fetchBaseline, fetchImages, fetchFileVersion,
// figmaToken({env, platform, home, realHome, keychain}?), readKeychain(service, run?).
// Invariants: errors and statuses carry HTTP statuses and system error codes only, never a fetch error's own message (it can repeat a
// header value, the token included); a token with a line break or NUL inside is a UsageError before any call; fetchNodes and
// fetchImages each make ONE API call however many ids they get (the image downloads that follow go to Figma's signed URLs, which
// take no token); fetchFileVersion never throws for a network, HTTP or answer failure (it returns `{ status }`), only for a token problem.
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { UsageError } from './errors.mjs';

const API = 'https://api.figma.com/v1';
const KEYCHAIN_SERVICE = 'figma-token';
// A locked keychain or an access prompt waits for a person; it must not hang a run.
const KEYCHAIN_TIMEOUT_MS = 10000;
// What Headers strips at the edges of a value (the Fetch spec's HTTP whitespace); String#trim would also strip NBSP and the like,
// which Headers keeps and refuses.
const HTTP_WHITESPACE_EDGES = /^[\t\n\r ]+|[\t\n\r ]+$/g;
// A header value can never hold these, and fetch's error for one repeats the whole value, token included.
const HEADER_BREAKERS = /[\r\n\0]/;
// A system or undici error code such as ENOTFOUND or UND_ERR_CONNECT_TIMEOUT is safe to show; the error's message is not.
const ERROR_CODE = /^[A-Z][A-Z0-9_]*$/;

/**
 * Read a generic password from the macOS keychain by service name.
 * @param {string} service keychain item name
 * @param {typeof execFileSync} [run] stub for execFileSync
 * @returns {string | null} the password, or null when none was read
 */
export function readKeychain(service, run = execFileSync) {
  try {
    const value = run('/usr/bin/security', ['find-generic-password', '-s', service, '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: KEYCHAIN_TIMEOUT_MS,
    }).trim();
    return value || null;
  } catch {
    // A missing item (security exits 44), a locked keychain, a denied prompt and a timeout all mean "no token from the
    // keychain"; figmaToken's UsageError says so.
    return null;
  }
}

/**
 * Make a token fit in an HTTP header: drop the whitespace at its edges (a token pasted with a final line break works) and
 * refuse a line break or NUL inside, because fetch's error for such a value repeats the whole value.
 * @param {string} token the raw token
 * @param {string} source where the token came from, for the error text
 * @returns {string} the token without edge whitespace
 * @throws {UsageError} when the token holds a CR, LF or NUL inside
 */
function headerSafeToken(token, source) {
  const value = token.replace(HTTP_WHITESPACE_EDGES, '');
  if (HEADER_BREAKERS.test(value)) {
    throw new UsageError(`${source} holds a line break or another character an HTTP header cannot carry; set it again on one line (see docs/setup.md)`);
  }
  return value;
}

/**
 * Add the system error code to a fixed failure text, when the fetch error has a code-shaped one. Node's fetch rejects with
 * a TypeError `fetch failed` whose `cause.code` is the system code (`ENOTFOUND`); a Headers TypeError has no cause.
 * @param {string} text the fixed text
 * @param {Error} error the error fetch rejected with; its message is never used
 * @returns {string} `text (CODE)`, or `text` alone
 */
function failedRequest(text, error) {
  const code = error.cause?.code;
  return ERROR_CODE.test(code) ? `${text} (${code})` : text;
}

/**
 * Find the Figma token: env FIGMA_TOKEN wins; else, on macOS with the real home, the keychain item figma-token. The
 * token never goes into a log or an error.
 * @param {object} [options] each field is a seam for a caller that stubs the machine
 * @returns {string} the token
 * @throws {UsageError} when neither source gives a token, or the token holds a line break or NUL inside
 */
export function figmaToken({ env = process.env, platform = process.platform, home = os.homedir(), realHome, keychain = readKeychain } = {}) {
  if (env.FIGMA_TOKEN) return headerSafeToken(env.FIGMA_TOKEN, 'FIGMA_TOKEN');
  // os.homedir() follows HOME, so a run under a temporary HOME (the tests) never reaches the keychain. realHome is read
  // only on macOS, after the env check: os.userInfo() throws for a user with no passwd entry (a container), and that
  // must not break an env token on Linux.
  const value = platform === 'darwin' && home === (realHome ?? os.userInfo().homedir) ? keychain(KEYCHAIN_SERVICE) : null;
  if (!value) throw new UsageError('FIGMA_TOKEN is not set and no figma-token keychain item was read (see docs/setup.md); or use the MCP fallback cache layout');
  return headerSafeToken(value, 'the figma-token keychain item');
}

/** GET a Figma API url with the token and return its JSON; an error carries the HTTP status or the system error code, never a fetch error's message. */
async function getJson(url) {
  const headers = { 'X-Figma-Token': figmaToken() };
  const { pathname } = new URL(url);
  const res = await fetch(url, { headers }).catch((error) => {
    // No cause: the fetch error's message can repeat a header value, the token included.
    throw new Error(failedRequest(`Figma API request failed for ${pathname}`, error));
  });
  if (!res.ok) throw new Error(`Figma API ${res.status} for ${pathname}`);
  return res.json();
}

const idList = (nodeIds) => nodeIds.map(encodeURIComponent).join(',');

/**
 * Fetch several node documents with one call to /v1/files/:key/nodes.
 * @param {string} fileKey Figma file key
 * @param {string[]} nodeIds API node ids (`12:40`)
 * @param {number} [depth] levels of children to return (the whole subtree when omitted)
 * @returns {Promise<Map<string, object>>} node id -> document, in the order asked
 * @throws {Error} on an API error or when a node is missing from the answer
 */
export async function fetchNodes(fileKey, nodeIds, depth) {
  const limit = depth === undefined ? '' : `&depth=${depth}`;
  const body = await getJson(`${API}/files/${encodeURIComponent(fileKey)}/nodes?ids=${idList(nodeIds)}${limit}`);
  const documents = new Map();
  for (const nodeId of nodeIds) {
    const document = body.nodes?.[nodeId]?.document;
    if (!document) throw new Error(`node ${nodeId} not found in file ${fileKey}`);
    documents.set(nodeId, document);
  }
  return documents;
}

/** Fetch one node's document from /v1/files/:key/nodes; `depth` limits how many levels of children come back (the whole subtree when omitted). */
export async function fetchNode(fileKey, nodeId, depth) {
  return (await fetchNodes(fileKey, [nodeId], depth)).get(nodeId);
}

async function download(imageUrl, nodeId) {
  if (!imageUrl) throw new Error(`Figma returned no image for node ${nodeId}`);
  const res = await fetch(imageUrl);
  if (!res.ok) throw new Error(`image download failed: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Export several nodes as exact-bounds PNGs with one call to /v1/images, then download each image.
 * @param {string} fileKey Figma file key
 * @param {string[]} nodeIds API node ids; an empty list makes no call
 * @param {number} scale export scale (1 = CSS pixels)
 * @returns {Promise<Map<string, Buffer>>} node id -> PNG bytes
 * @throws {Error} on an API error, a node Figma rendered no image for, or a failed download
 */
export async function fetchImages(fileKey, nodeIds, scale) {
  const images = new Map();
  if (nodeIds.length === 0) return images;
  const query = `ids=${idList(nodeIds)}&scale=${scale}&format=png&use_absolute_bounds=true`;
  const body = await getJson(`${API}/images/${encodeURIComponent(fileKey)}?${query}`);
  for (const nodeId of nodeIds) images.set(nodeId, await download(body.images?.[nodeId], nodeId));
  return images;
}

/** Download the exact-bounds PNG export of a node at the given scale. */
export async function fetchBaseline(fileKey, nodeId, scale) {
  return (await fetchImages(fileKey, [nodeId], scale)).get(nodeId);
}

/**
 * Ask Figma for the file's current version with one call to /v1/files/:key/meta (rate-limit Tier 3, cheaper than the
 * Tier 1 nodes and images calls). The version changes whenever the file is modified.
 * @param {string} fileKey Figma file key
 * @returns {Promise<{version: string} | {status: string}>} the version, or why there is none: the HTTP status (`403`: the
 *   token lacks the file_metadata:read scope), `no version in the answer`, or `network error`, with the system error code
 *   when there is one (`network error (ENOTFOUND)`)
 * @throws {UsageError} only when no token is found or the token cannot go in a header (figmaToken), as every call here; never for a network, HTTP or answer failure
 */
export async function fetchFileVersion(fileKey) {
  const headers = { 'X-Figma-Token': figmaToken() };
  try {
    const res = await fetch(`${API}/files/${encodeURIComponent(fileKey)}/meta`, { headers });
    if (!res.ok) return { status: String(res.status) };
    const version = (await res.json())?.file?.version;
    return typeof version === 'string' ? { version } : { status: 'no version in the answer' };
  } catch (error) {
    // The fetch error's message can repeat a header value (the token), so only its code is kept.
    return { status: failedRequest('network error', error) };
  }
}
