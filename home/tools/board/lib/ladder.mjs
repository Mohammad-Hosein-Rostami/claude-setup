// Purpose: `board ladder` records the layer the boss picked with `--start` and one-way moves up with `--move` (never from layer 1 straight to 3). With neither
//   it prints one line per open job: its job id and layer.
// Exports: LADDER_USAGE, runLadder(args) -> exit code.
// Invariants: writes are one layers.jsonl append per layer record and openRepo's base housekeeping in git config. The check and
//   append are separate. Concurrent moves can both append, and currentLayer ignores a move at or below the layer it has
//   already read. Printed jobs and reasons go through clean.
//   Exit 0 recorded or shown, 1 refused, 2 usage or unexpected failure.
import { join } from 'node:path';
import { UsageError } from '../../git-tidy/lib/git.mjs';
import { openRepo } from '../../git-tidy/lib/repo.mjs';
import { readLandEntries } from '../../land/ledger.mjs';
import { readJobPlan } from './added-pieces.mjs';
import { LAYERS_FILE, appendLayer, currentLayer, readLayers } from './layers.mjs';
import { pieceBranch } from './tick-features.mjs';
import { landsOfPlan, readJobs, repoStateDir } from './tick-jobs.mjs';
import { clean } from './tick-lines.mjs';
import { isName, isPrintableLine } from './tick-plan.mjs';

/** The usage text printed for invalid `board ladder` arguments. */
export const LADDER_USAGE = 'usage: board.mjs ladder --repo <abs main checkout> --start <job> --layer <1|2|3> --why <text>\n'
  + '       board.mjs ladder --repo <abs main checkout> --move <job> --layer <2|3> --why <text>\n'
  + '       board.mjs ladder --repo <abs main checkout>';
const EXIT = Object.freeze({ recorded: 0, shown: 0, refused: 1, usage: 2 });
const ABSOLUTE_PATH = /^(\/|[A-Za-z]:[\\/])/;
const VALUE_FLAGS = Object.freeze({
  '--repo': 'repo',
  '--start': 'start',
  '--move': 'move',
  '--layer': 'layer',
  '--why': 'why',
});
const MAX_WHY_CHARS = 300;
const FIRST_LAYER = 1;
const TOP_LAYER = 3;
const START_LAYERS = /^[1-3]$/;
const MOVE_LAYERS = /^[23]$/;

class LadderRefusal extends Error {}

function checkLayerFlags(form, { layer, why }) {
  const layers = form === 'start' ? START_LAYERS : MOVE_LAYERS;
  if (!layers.test(layer)) throw new UsageError(`--${form} needs a valid --layer. ${LADDER_USAGE}`);
  checkWhy(why);
}

function checkWhy(why) {
  if (!isPrintableLine(why, MAX_WHY_CHARS)) {
    throw new UsageError(`--why needs one printable line of at most ${MAX_WHY_CHARS} characters. ${LADDER_USAGE}`);
  }
}

function checkViewFlags({ layer, why }) {
  if ([layer, why].some((value) => value !== null)) {
    throw new UsageError(`the view takes only --repo; --layer and --why go with a write form. ${LADDER_USAGE}`);
  }
}

function checkWriteFlags(form, options) {
  const { layer, why } = options;
  const job = options[form];
  if (!isName(job)) throw new UsageError(`a job id needs letters, digits, - and _. ${LADDER_USAGE}`);
  if (layer === null) throw new UsageError(`ladder needs --layer. ${LADDER_USAGE}`);
  checkLayerFlags(form, { layer, why });
  return { job, layer: Number(layer) };
}

/** Reads the flags into one options object; every flag takes a value. */
function readFlags(args) {
  const options = { repo: '', start: null, move: null, layer: null, why: null };
  for (let at = 0; at < args.length; at += 1) {
    const flag = args[at];
    if (!Object.hasOwn(VALUE_FLAGS, flag)) throw new UsageError(`unknown argument ${JSON.stringify(flag)} for ladder. ${LADDER_USAGE}`);
    const value = args[at + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} needs a value. ${LADDER_USAGE}`);
    options[VALUE_FLAGS[flag]] = value;
    at += 1;
  }
  return options;
}

/** The form the flags name: 'start', 'move', or 'view' when none is given. */
function formOf({ start, move }) {
  if (start !== null && move !== null) throw new UsageError(`ladder takes at most one of --start and --move. ${LADDER_USAGE}`);
  if (start !== null) return 'start';
  return move !== null ? 'move' : 'view';
}

function parseLadderArgs(args) {
  const options = readFlags(args);
  const { repo, why } = options;
  if (!ABSOLUTE_PATH.test(repo)) throw new UsageError(`ladder needs --repo <absolute path of the main checkout>. ${LADDER_USAGE}`);
  const form = formOf(options);
  const parsed = { repo, form, job: null, layer: null, why };
  if (form === 'view') {
    checkViewFlags(options);
    return parsed;
  }
  return { ...parsed, ...checkWriteFlags(form, options) };
}

function hasLanded(repo, job) {
  const { entries } = readLandEntries(repo.dir);
  const landedBranches = new Set(entries.map((entry) => entry.branch));
  if (landedBranches.has(pieceBranch({ id: job }))) return true;

  const jobs = readJobs(repo.dir);
  if (jobs.problem !== null) throw new LadderRefusal(`the remembered plans cannot be read: ${jobs.problem}`);
  for (const path of jobs.plans) {
    let plan;
    try {
      plan = readJobPlan(path, repo);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      // A stale or invalid remembered plan should leave the other plans usable.
      continue;
    }
    if (plan.pieces.some((piece) => piece.id === job && landedBranches.has(pieceBranch(piece)))) return true;
    if (plan.job === job && landsOfPlan(repo, plan, entries).length > 0) return true;
  }
  return false;
}

function recordLayer(repo, event) {
  if (appendLayer(repo.dir, event)) return;
  throw new LadderRefusal(`the record was not written: ${join(repoStateDir(repo.dir), LAYERS_FILE)}`);
}

function startRun(repo, { job, layer, why }) {
  const { events } = readLayers(repo.dir);
  if (events.some((event) => event.job === job && event.kind === 'move')) throw new LadderRefusal(`${job} has moved: its start is fixed`);
  if (hasLanded(repo, job)) throw new LadderRefusal(`${job} has landed: its start is fixed`);
  recordLayer(repo, { kind: 'start', job, layer, why });
  return `ladder: ${job} starts at layer ${layer}`;
}

// a job with no record is at the first layer, so a move needs no start before it
function moveRun(repo, { job, layer, why }) {
  const { events } = readLayers(repo.dir);
  const from = currentLayer(events, job)?.layer ?? FIRST_LAYER;
  if (from === TOP_LAYER) throw new LadderRefusal(`layer ${TOP_LAYER} is the top: stop and ask the owner`);
  if (from === FIRST_LAYER && layer === TOP_LAYER) {
    throw new LadderRefusal(`${job} is at layer ${FIRST_LAYER}: layer ${TOP_LAYER} comes only after layer 2 was fully used; move it to layer 2 first`);
  }
  if (layer <= from) throw new LadderRefusal(`moves are one-way: ${job} is at layer ${from}`);
  recordLayer(repo, { kind: 'move', job, layer, why });
  return `ladder: ${job} moves up from layer ${from} to ${layer}`;
}

/** The view: one line per job with a layer record that has not landed, then the unreadable-line count. */
function showLadder(repo) {
  const { events, unreadable } = readLayers(repo.dir);
  const jobs = [...new Set(events.filter((event) => event.kind !== 'check').map((event) => event.job))];
  const lines = [];
  for (const job of jobs) {
    const current = currentLayer(events, job);
    if (current === null || hasLanded(repo, job)) continue;
    lines.push(`${clean(job)}: layer ${current.layer}`);
  }
  if (lines.length === 0) lines.push('ladder: no open jobs');
  if (unreadable > 0) lines.push(`layers: ${unreadable} unreadable lines`);
  return lines.join('\n');
}

const WRITE_FORMS = Object.freeze({ start: startRun, move: moveRun });

/**
 * Runs `board ladder`, printing the recorded layer or the ladder view on stdout, or the reason for failure
 * on stderr.
 * @param {string[]} args the arguments after `ladder`
 * @returns {number} 0 when recorded or shown, 1 when refused, 2 on usage or an unexpected failure
 */
export function runLadder(args) {
  try {
    const options = parseLadderArgs(args);
    const repo = openRepo(options.repo, null);
    if (options.form === 'view') {
      console.log(showLadder(repo));
      return EXIT.shown;
    }
    console.log(clean(WRITE_FORMS[options.form](repo, options)));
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
