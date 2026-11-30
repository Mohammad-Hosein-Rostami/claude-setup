// Purpose: Chromium test (needs UI_CHECK_PROJECT) of `run --random-proof` on the fixture pages of fixtures/random-proof.mjs plus a third page `cl`
// (fixed pixels, but it reads Date.now() and Math.random()): the proven state `rs` gets `randomSame: true` and reuses in the next round, the
// unstable state `nd` and the clock reader `cl` do not, `cl` is not captured again, and a run without --random-proof lets nothing reuse. The pages are
// served over http from a local server, because only an http(s) render records the document request that a reuse needs. Exports: none.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const project = process.env.UI_CHECK_PROJECT;
const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, '..', 'cli.mjs');
const fixtureScript = path.join(here, 'fixtures', 'random-proof.mjs');

const WIDTHS = [320, 768];
const JSON_INDENT = 2;
const CLOCK_STATE = 'cl';
// Fixed pixels; the clock and a random value are kept in the page but never reach a pixel.
const CLOCK_PAGE = `<!doctype html><meta charset="utf-8"><title>random-proof cl</title>
<body style="margin:0;background:#fff"><div style="width:300px;height:120px;background:#693"></div>
<script>
  document.body.dataset.clock = [Date.now(), Math.random()].join(' ');
</script>
`;

/** Playwright's browser cache. The run gets HOME=<temp folder>, so Playwright would look for its browsers under that folder; this keeps the real cache (same rule as playwright-core's computeDefaultCacheDirectory). */
function browsersPath() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  const cacheRoots = {
    win32: process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    darwin: path.join(os.homedir(), 'Library', 'Caches'),
  };
  const cacheRoot = cacheRoots[process.platform] ?? (process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'));
  return path.join(cacheRoot, 'ms-playwright');
}

/** Serve the .html files of `dir` on a free local port. */
async function servePages(dir) {
  const server = http.createServer((req, res) => {
    const file = path.join(dir, path.basename(new URL(req.url, 'http://localhost').pathname));
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    return res.setHeader('content-type', 'text/html').end(fs.readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

/**
 * `ui-check run --matrix matrix.json <args>` in `dir`; the output of the run. The run exits 1 in these fixtures (the ui-coverage check has only `na`
 * cells), so the exit code is ignored and the tests read files and lines, as self-test-browser.test.mjs does for its exit 1.
 */
async function runIn(dir, args) {
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, PLAYWRIGHT_BROWSERS_PATH: browsersPath() }; // USERPROFILE: os.homedir() on Windows reads it
  try {
    return (await run(process.execPath, [cli, 'run', '--matrix', 'matrix.json', ...args], { cwd: dir, env })).stdout;
  } catch (error) {
    return error.stdout;
  }
}

const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(...parts), 'utf8'));
const stateFolders = (outDir) => fs.readdirSync(outDir).filter((name) => /^\d+-/.test(name)).sort();

describe('run --random-proof on a proven page, an unstable page and a page that reads the clock', { skip: !project }, () => {
  let dir;
  let server;
  let proofRun; // output of `run --random-proof --out o`
  let proofInputs; // the three inputs.json of o right after that run, by state name
  let reuseAfterProof; // output of `run --reuse o --out o2`
  let plainRun; // output of `run --out p` (no --random-proof)
  let plainInputs;
  let reuseAfterPlain; // output of `run --reuse p --out p2`
  let reuseAfterTruthy; // output of `run --reuse o --out o3` once o's rs inputs.json says `randomSame: 1`

  const inputsOf = (outDir) => Object.fromEntries(['rs', 'nd', CLOCK_STATE].map((name, index) => [name, readJson(outDir, stateFolders(outDir)[index], 'inputs.json')]));

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-check-random-proof-'));
    await run(process.execPath, [fixtureScript, dir]);
    fs.writeFileSync(path.join(dir, `${CLOCK_STATE}.html`), CLOCK_PAGE);
    server = await servePages(dir);
    const origin = `http://127.0.0.1:${server.address().port}`;
    const statesFile = path.join(dir, 'states.json');
    const { states } = readJson(statesFile);
    const withUrl = (state) => ({ ...state, url: `${origin}/${state.state}.html` });
    fs.writeFileSync(statesFile, JSON.stringify({ states: [...states, { surface: 's', state: CLOCK_STATE, widths: WIDTHS }].map(withUrl) }, null, JSON_INDENT));

    proofRun = await runIn(dir, ['--random-proof', '--out', 'o']);
    proofInputs = inputsOf(path.join(dir, 'o'));
    reuseAfterProof = await runIn(dir, ['--reuse', 'o', '--out', 'o2']);

    plainRun = await runIn(dir, ['--out', 'p']);
    plainInputs = inputsOf(path.join(dir, 'p'));
    reuseAfterPlain = await runIn(dir, ['--reuse', 'p', '--out', 'p2']);

    // Round 1's own folder again, with the proof of rs turned into a truthy value that is not the boolean true.
    const rsInputsFile = path.join(dir, 'o', stateFolders(path.join(dir, 'o'))[0], 'inputs.json');
    fs.writeFileSync(rsInputsFile, JSON.stringify({ ...readJson(rsInputsFile), randomSame: 1 }, null, JSON_INDENT));
    reuseAfterTruthy = await runIn(dir, ['--reuse', 'o', '--out', 'o3']);
  });

  after(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('prints the random proof line: 1 of the 2 states that read only random values', () => {
    assert.match(proofRun, /^random proof: 1 of 2 states that read only random values were identical at every capture/m, proofRun);
  });

  it('writes randomSame true into the inputs.json of rs, which read only random values and painted the same pixels twice', () => {
    assert.deepEqual(proofInputs.rs.inputs.clockReads, ['Math.random', 'crypto.getRandomValues']);
    assert.equal(proofInputs.rs.randomSame, true);
  });

  it('writes no randomSame for nd, whose pixels differ on every load', () => {
    assert.deepEqual(proofInputs.nd.inputs.clockReads, ['Math.random']);
    assert.equal('randomSame' in proofInputs.nd, false);
  });

  it('w7: writes no randomSame for cl, which read the clock as well as Math.random', () => {
    assert.ok(proofInputs[CLOCK_STATE].inputs.clockReads.includes('Date.now'), proofInputs[CLOCK_STATE].inputs.clockReads.join(','));
    assert.equal('randomSame' in proofInputs[CLOCK_STATE], false);
  });

  it('w7: captures rs and nd again at both widths in the second batch and cl not at all', () => {
    const second = readJson(dir, 'o', 'self-test', 'ledger.json');
    assert.deepEqual(second.captures.map((capture) => capture.key).sort(), ['s / nd / default @320', 's / nd / default @768', 's / rs / default @320', 's / rs / default @768']);
  });

  it('the next round reuses rs only: 1 of 3 states', () => {
    assert.match(reuseAfterProof, /^reuse: 1 of 3 states reused/m, reuseAfterProof);
    const reused = readJson(dir, 'o2', 'results.json').filter((record) => record.reused !== undefined).map((record) => record.state);
    assert.deepEqual([...new Set(reused)], ['rs']);
  });

  it('a run without --random-proof writes no randomSame for any state', () => {
    for (const [name, inputs] of Object.entries(plainInputs)) assert.equal('randomSame' in inputs, false, name);
  });

  it('a run without --random-proof lets nothing reuse in the next round: 0 of 3 states', () => {
    assert.match(plainRun, /^records: 6,/m, 'the plain run rendered every state at both widths');
    assert.match(reuseAfterPlain, /^reuse: 0 of 3 states reused/m, reuseAfterPlain);
  });

  it('w2: a randomSame that is the number 1, not the boolean true, lets nothing reuse: 0 of 3 states', () => {
    assert.match(reuseAfterTruthy, /^reuse: 0 of 3 states reused/m, reuseAfterTruthy);
  });
});
