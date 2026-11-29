// Purpose: `board ladder` records the layer the boss picked with `--start` and one-way moves up with `--move`.
//   The view forms come with ldr-view.
// Exports: LADDER_USAGE, runLadder(args) -> exit code, layerLines(repoDir, { job, piece }) -> string[].
// Invariants: writes are one trust-log append per record and openRepo's base housekeeping in git config.
//   The check and append are separate. Concurrent moves can both append, and currentLayer ignores a move at or below
//   the layer it has already read. Printed runs, reasons and paths go through clean.
//   Exit 0 recorded, 1 refused, 2 usage or unexpected failure.
import { join } from 'node:path';
import { UsageError } from '../../git-tidy/lib/git.mjs';
import { openRepo } from '../../git-tidy/lib/repo.mjs';
import { readLandEntries } from '../../land/ledger.mjs';
import { pieceBranch } from './tick-features.mjs';
import { landsOfPlan, readJobs, repoStateDir } from './tick-jobs.mjs';
import { clean } from './tick-lines.mjs';
import { isName, isPrintableLine, readPlan } from './tick-plan.mjs';
import { FOUND, LAYER_STAGES, TRUST_FILE, appendTrust, currentLayer, readTrust } from './trust-log.mjs';

/** The usage text printed for invalid `board ladder` arguments. */
export const LADDER_USAGE = 'usage: board.mjs ladder --repo <abs main checkout> --start <run> --layer <1|2|3> --why <text>\n'
  + '       board.mjs ladder --repo <abs main checkout> --move <run> --layer <2|3> --stage entry|built|landed [--found owner|tess|codex|other] --why <text>';
const EXIT = Object.freeze({ recorded: 0, refused: 1, usage: 2 });
const ABSOLUTE_PATH = /^(\/|[A-Za-z]:[\\/])/;
const VALUE_FLAGS = Object.freeze({
  '--repo': 'repo',
  '--start': 'start',
  '--move': 'move',
  '--layer': 'layer',
  '--why': 'why',
  '--stage': 'stage',
  '--found': 'found',
});
const MAX_WHY_CHARS = 300;
const LAYER_NAMES = Object.freeze({ 1: 'fast', 2: 'planned', 3: 'deep' });
const TOP_LAYER = 3;
const START_LAYERS = /^[1-3]$/;
const MOVE_LAYERS = /^[23]$/;
const MOVE_STAGES = Object.freeze(LAYER_STAGES.filter((stage) => stage !== 'start'));

class LadderRefusal extends Error {}

function checkLayerFlags(form, { layer, why, stage, found }) {
  const layers = form === 'start' ? START_LAYERS : MOVE_LAYERS;
  if (!layers.test(layer)) throw new UsageError(`--${form} needs a valid --layer. ${LADDER_USAGE}`);
  if (!isPrintableLine(why, MAX_WHY_CHARS)) {
    throw new UsageError(`--why needs one printable line of at most ${MAX_WHY_CHARS} characters. ${LADDER_USAGE}`);
  }
  if (form === 'start') {
    if (stage !== null) throw new UsageError(`--stage goes with --move. ${LADDER_USAGE}`);
    if (found !== null) throw new UsageError(`--found goes with --move. ${LADDER_USAGE}`);
    return;
  }
  if (!MOVE_STAGES.includes(stage)) throw new UsageError(`--move needs --stage ${MOVE_STAGES.join('|')}. ${LADDER_USAGE}`);
  if (found !== null && !FOUND.includes(found)) throw new UsageError(`--found takes ${FOUND.join(', ')}. ${LADDER_USAGE}`);
}

function parseLadderArgs(args) {
  const options = { repo: '', start: null, move: null, layer: null, why: null, stage: null, found: null };
  for (let at = 0; at < args.length; at += 2) {
    const flag = args[at];
    if (!Object.hasOwn(VALUE_FLAGS, flag)) throw new UsageError(`unknown argument ${JSON.stringify(flag)} for ladder. ${LADDER_USAGE}`);
    const value = args[at + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} needs a value. ${LADDER_USAGE}`);
    options[VALUE_FLAGS[flag]] = value;
  }
  const { repo, start, move, layer, why, stage, found } = options;
  if (!ABSOLUTE_PATH.test(repo)) throw new UsageError(`ladder needs --repo <absolute path of the main checkout>. ${LADDER_USAGE}`);
  const hasStart = start !== null;
  const hasMove = move !== null;
  if (hasStart === hasMove) throw new UsageError(`ladder needs exactly one of --start and --move. ${LADDER_USAGE}`);
  const form = hasStart ? 'start' : 'move';
  const run = options[form];
  if (!isName(run)) throw new UsageError(`a run id needs letters, digits, - and _. ${LADDER_USAGE}`);
  if (layer === null) throw new UsageError(`ladder needs --layer. ${LADDER_USAGE}`);
  checkLayerFlags(form, { layer, why, stage, found });
  return { repo, form, run, layer: Number(layer), why, stage, found };
}

function hasLanded(repo, run) {
  const { entries } = readLandEntries(repo.dir);
  const landedBranches = new Set(entries.map((entry) => entry.branch));
  if (landedBranches.has(pieceBranch({ id: run }))) return true;

  for (const path of readJobs(repo.dir).plans) {
    let plan;
    try {
      plan = readPlan(path, repo);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      // A stale or invalid remembered plan should leave the other plans usable.
      continue;
    }
    if (plan.pieces.some((piece) => piece.id === run && landedBranches.has(pieceBranch(piece)))) return true;
    if (plan.job === run && landsOfPlan(repo, plan, entries).length > 0) return true;
  }
  return false;
}

function recordLayer(repo, event) {
  if (appendTrust(repo.dir, event)) return;
  throw new LadderRefusal(`the record was not written: ${join(repoStateDir(repo.dir), TRUST_FILE)}`);
}

function startRun(repo, { run, layer, why }) {
  const { events } = readTrust(repo.dir);
  const current = currentLayer(events, run);
  if (current !== null && current.stage !== 'start') throw new LadderRefusal(`${run} has moved: its start is fixed`);
  if (hasLanded(repo, run)) throw new LadderRefusal(`${run} has landed: its start is fixed`);
  recordLayer(repo, { kind: 'layer', run, layer, stage: 'start', why });
  return `ladder: ${run} starts at layer ${layer}`;
}

function moveRun(repo, { run, layer, stage, why, found }) {
  const { events } = readTrust(repo.dir);
  const current = currentLayer(events, run);
  if (current === null) throw new LadderRefusal(`${run} has no start: run --start first`);
  if (current.layer === TOP_LAYER) throw new LadderRefusal(`layer ${TOP_LAYER} is the top: stop and ask the owner`);
  if (layer <= current.layer) throw new LadderRefusal(`moves are one-way: ${run} is at layer ${current.layer}`);
  recordLayer(repo, { kind: 'layer', run, layer, stage, why, ...(found !== null && { found }) });
  return `ladder: ${run} moves up from layer ${current.layer} to ${layer} (${stage})`;
}

/**
 * Runs `board ladder`, printing the recorded layer on stdout or the reason for failure on stderr.
 * @param {string[]} args the arguments after `ladder`
 * @returns {number} 0 when recorded, 1 when refused, 2 on usage or an unexpected failure
 */
export function runLadder(args) {
  try {
    const options = parseLadderArgs(args);
    const repo = openRepo(options.repo, null);
    const line = options.form === 'start' ? startRun(repo, options) : moveRun(repo, options);
    console.log(clean(line));
    return EXIT.recorded;
  } catch (error) {
    if (error instanceof LadderRefusal) {
      console.error(`ladder refused: ${clean(error.message)}`);
      return EXIT.refused;
    }
    // Clean paths from errors while keeping the usage text on separate lines.
    const message = error.message.split('\n').map(clean).join('\n');
    console.error(`board ladder: ${error instanceof UsageError ? '' : 'unexpected failure: '}${message}`);
    return EXIT.usage;
  }
}

/**
 * Formats the job's layer for dev's brief, falling back to the piece's layer.
 * @param {string} repoDir any folder of the repository
 * @param {{ job: string, piece: string }} options the plan's job and the piece id
 * @returns {string[]} one cleaned line, or an empty list without a readable layer record
 */
export function layerLines(repoDir, { job, piece }) {
  let events;
  try {
    ({ events } = readTrust(repoDir));
  } catch {
    // Dev can work from the brief when the trust log is unreadable.
    return [];
  }
  const record = currentLayer(events, job) ?? currentLayer(events, piece);
  if (record === null) return [];
  const { layer, why } = record;
  return [`layer: ${layer} (${LAYER_NAMES[layer]}): ${clean(why)}`];
}
