// Purpose: `board ladder` records the layer the boss picked with `--start`, one-way moves up with `--move` and the end of
//   a layer-1 pause with `--reopen`; `--spot` draws a layer-1 run's spot check and `--spot-rate` sets how often
//   (lib/ladder-spot.mjs). With none of them it prints the ladder view (`--files` for a change's areas, `--run` for one run).
// Exports: LADDER_USAGE, runLadder(args) -> exit code, layerLines(repoDir, { job, piece }) -> string[].
// Invariants: writes are one trust-log append per record (a layer, a ladder-open, a spot or a spot-rate) and openRepo's base housekeeping in
//   git config. The check and append are separate. Concurrent moves can both append, and currentLayer ignores a move at
//   or below the layer it has already read. Printed runs, reasons and paths go through clean.
//   Exit 0 recorded or shown, 1 refused, 2 usage or unexpected failure.
import { join } from 'node:path';
import { UsageError } from '../../git-tidy/lib/git.mjs';
import { openRepo } from '../../git-tidy/lib/repo.mjs';
import { readLandEntries } from '../../land/ledger.mjs';
import { readJobPlan } from './added-pieces.mjs';
import { ladderFacts, LAYER_NAMES } from './ladder-facts.mjs';
import { ladderLines, pauseOf } from './ladder-lines.mjs';
import { runSpot, runSpotRate } from './ladder-spot.mjs';
import { pieceBranch } from './tick-features.mjs';
import { landsOfPlan, readJobs, repoStateDir } from './tick-jobs.mjs';
import { clean } from './tick-lines.mjs';
import { isName, isPrintableLine } from './tick-plan.mjs';
import { FOUND, LAYER_STAGES, TRUST_FILE, appendTrust, currentLayer, readTrust } from './trust-log.mjs';

/** The usage text printed for invalid `board ladder` arguments. */
export const LADDER_USAGE = 'usage: board.mjs ladder --repo <abs main checkout> --start <run> --layer <1|2|3> --why <text>\n'
  + '       board.mjs ladder --repo <abs main checkout> --move <run> --layer <2|3> --stage entry|built|landed [--found owner|tess|spot|codex|other] --why <text>\n'
  + '       board.mjs ladder --repo <abs main checkout> [--files <path,...> | --run <id>]\n'
  + '       board.mjs ladder --repo <abs main checkout> --reopen --why <text>\n'
  + '       board.mjs ladder --repo <abs main checkout> --spot <run>\n'
  + '       board.mjs ladder --repo <abs main checkout> --spot-rate <0-10> --why <text>';
const EXIT = Object.freeze({ recorded: 0, shown: 0, refused: 1, usage: 2 });
const ABSOLUTE_PATH = /^(\/|[A-Za-z]:[\\/])/;
const DRIVE = /^[A-Za-z]:/; // `C:\x`, and `C:x`, which Windows reads against that drive's own folder
const LINE_OR_NUL = /[\0\r\n]/;
const VALUE_FLAGS = Object.freeze({
  '--repo': 'repo',
  '--start': 'start',
  '--move': 'move',
  '--layer': 'layer',
  '--why': 'why',
  '--stage': 'stage',
  '--found': 'found',
  '--files': 'files',
  '--run': 'run',
  '--spot': 'spot',
  '--spot-rate': 'spotRate',
});
const MAX_WHY_CHARS = 300;
const MAX_FILES = 10;
const TOP_LAYER = 3;
const START_LAYERS = /^[1-3]$/;
const MOVE_LAYERS = /^[23]$/;
const SPOT_RATES = /^(10|[0-9])$/;
const MOVE_STAGES = Object.freeze(LAYER_STAGES.filter((stage) => stage !== 'start'));

class LadderRefusal extends Error {}

function checkLayerFlags(form, { layer, why, stage, found }) {
  const layers = form === 'start' ? START_LAYERS : MOVE_LAYERS;
  if (!layers.test(layer)) throw new UsageError(`--${form} needs a valid --layer. ${LADDER_USAGE}`);
  checkWhy(why);
  if (form === 'start') {
    if (stage !== null) throw new UsageError(`--stage goes with --move. ${LADDER_USAGE}`);
    if (found !== null) throw new UsageError(`--found goes with --move. ${LADDER_USAGE}`);
    return;
  }
  if (!MOVE_STAGES.includes(stage)) throw new UsageError(`--move needs --stage ${MOVE_STAGES.join('|')}. ${LADDER_USAGE}`);
  if (found !== null && !FOUND.includes(found)) throw new UsageError(`--found takes ${FOUND.join(', ')}. ${LADDER_USAGE}`);
}

function checkWhy(why) {
  if (!isPrintableLine(why, MAX_WHY_CHARS)) {
    throw new UsageError(`--why needs one printable line of at most ${MAX_WHY_CHARS} characters. ${LADDER_USAGE}`);
  }
}

/** The view's --files as repository paths with `/` (Windows `\`, as readPlan reads them), or a usage error for the first bad one. */
function parseFiles(text) {
  const paths = text.split(',').map((file) => file.trim().replaceAll('\\', '/'));
  const bad = paths.find((path) => path === '' || path.startsWith('/') || DRIVE.test(path) || LINE_OR_NUL.test(path) || path.split('/').includes('..'));
  if (bad !== undefined) {
    throw new UsageError(`--files ${JSON.stringify(bad)} is not a repository-relative path (empty, absolute, with .., NUL or a line break). ${LADDER_USAGE}`);
  }
  if (paths.length > MAX_FILES) throw new UsageError(`--files takes at most ${MAX_FILES} paths. ${LADDER_USAGE}`);
  return paths;
}

function checkViewFlags({ layer, why, stage, found, files, run }) {
  if ([layer, why, stage, found].some((value) => value !== null)) {
    throw new UsageError(`the view takes only --files or --run; --layer, --why, --stage and --found go with a write form. ${LADDER_USAGE}`);
  }
  if (files !== null && run !== null) throw new UsageError(`--files and --run do not go together. ${LADDER_USAGE}`);
  if (run !== null && !isName(run)) throw new UsageError(`a run id needs letters, digits, - and _. ${LADDER_USAGE}`);
  return { files: files === null ? null : parseFiles(files), viewRun: run };
}

function checkReopenFlags({ layer, stage, found, files, run, why }) {
  if ([layer, stage, found, files, run].some((value) => value !== null)) {
    throw new UsageError(`--reopen takes only --repo and --why. ${LADDER_USAGE}`);
  }
  checkWhy(why);
}

function checkSpotFlags(form, options) {
  const { layer, why, stage, found, files, run, spot, spotRate } = options;
  if (form === 'spot') {
    if ([layer, why, stage, found, files, run].some((value) => value !== null)) {
      throw new UsageError(`--spot takes only --repo. ${LADDER_USAGE}`);
    }
    if (!isName(spot)) throw new UsageError(`a run id needs letters, digits, - and _. ${LADDER_USAGE}`);
    return;
  }
  if ([layer, stage, found, files, run].some((value) => value !== null)) {
    throw new UsageError(`--spot-rate takes only --repo and --why. ${LADDER_USAGE}`);
  }
  checkWhy(why);
  if (!SPOT_RATES.test(spotRate)) throw new UsageError(`--spot-rate takes a whole number from 0 to 10. ${LADDER_USAGE}`);
}

function checkWriteFlags(form, options) {
  const { files, run: viewRun, layer, why, stage, found } = options;
  if (files !== null || viewRun !== null) throw new UsageError(`--files and --run go with the view, not --${form}. ${LADDER_USAGE}`);
  const run = options[form];
  if (!isName(run)) throw new UsageError(`a run id needs letters, digits, - and _. ${LADDER_USAGE}`);
  if (layer === null) throw new UsageError(`ladder needs --layer. ${LADDER_USAGE}`);
  checkLayerFlags(form, { layer, why, stage, found });
  return { run, layer: Number(layer) };
}

/** Reads the flags into one options object; `--reopen` is the only flag with no value. */
function readFlags(args) {
  const options = { repo: '', start: null, move: null, layer: null, why: null, stage: null, found: null, files: null, run: null, spot: null, spotRate: null, isReopen: false };
  for (let at = 0; at < args.length; at += 1) {
    const flag = args[at];
    if (flag === '--reopen') {
      options.isReopen = true;
      continue;
    }
    if (!Object.hasOwn(VALUE_FLAGS, flag)) throw new UsageError(`unknown argument ${JSON.stringify(flag)} for ladder. ${LADDER_USAGE}`);
    const value = args[at + 1];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} needs a value. ${LADDER_USAGE}`);
    options[VALUE_FLAGS[flag]] = value;
    at += 1;
  }
  return options;
}

/** The form the flags name: 'start', 'move', 'reopen', 'spot', 'spotRate', or 'view' when none is given. */
function formOf({ start, move, isReopen, spot, spotRate }) {
  const forms = [];
  if (start !== null) forms.push('start');
  if (move !== null) forms.push('move');
  if (isReopen) forms.push('reopen');
  if (spot !== null) forms.push('spot');
  if (spotRate !== null) forms.push('spotRate');
  if (forms.length > 1) throw new UsageError(`ladder takes at most one of --start, --move, --reopen, --spot and --spot-rate. ${LADDER_USAGE}`);
  return forms[0] ?? 'view';
}

function parseLadderArgs(args) {
  const options = readFlags(args);
  const { repo, why, stage, found } = options;
  if (!ABSOLUTE_PATH.test(repo)) throw new UsageError(`ladder needs --repo <absolute path of the main checkout>. ${LADDER_USAGE}`);
  const form = formOf(options);
  const parsed = { repo, form, run: null, layer: null, why, stage, found, files: null, viewRun: null };
  if (form === 'view') return { ...parsed, ...checkViewFlags(options) };
  if (form === 'reopen') {
    checkReopenFlags(options);
    return parsed;
  }
  if (form === 'spot' || form === 'spotRate') {
    checkSpotFlags(form, options);
    return { ...parsed, spot: options.spot, spotRate: options.spotRate };
  }
  return { ...parsed, ...checkWriteFlags(form, options) };
}

function hasLanded(repo, run) {
  const { entries } = readLandEntries(repo.dir);
  const landedBranches = new Set(entries.map((entry) => entry.branch));
  if (landedBranches.has(pieceBranch({ id: run }))) return true;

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
  if (stage === 'entry' && hasLanded(repo, run)) throw new LadderRefusal(`${run} has landed: move it with --stage built or landed`);
  recordLayer(repo, { kind: 'layer', run, layer, stage, why, ...(found !== null && { found }) });
  return `ladder: ${run} moves up from layer ${current.layer} to ${layer} (${stage})`;
}

function reopenLadder(repo, { why }) {
  const facts = ladderFacts(repo, { now: Date.now(), env: process.env });
  if (!pauseOf(facts).isPaused) throw new LadderRefusal('layer 1 is not paused');
  recordLayer(repo, { kind: 'ladder-open', why });
  return 'ladder: L1 resumes; the pause counts only runs started after now';
}

/** The view: the cleaned lines of `ladderLines` joined by line breaks, so the caller prints them as they are. */
function showLadder(repo, { files, viewRun }) {
  const now = Date.now();
  const facts = ladderFacts(repo, { now, env: process.env });
  if (viewRun !== null && !facts.attempts.some((attempt) => attempt.run === viewRun)) {
    throw new UsageError(`no layer record for run ${viewRun}`);
  }
  return ladderLines(facts, { files, run: viewRun, now }).join('\n');
}

const WRITE_FORMS = Object.freeze({ start: startRun, move: moveRun, reopen: reopenLadder });

/**
 * Runs `board ladder`, printing the recorded layer, the spot result or the ladder view on stdout, or the reason for failure
 * on stderr.
 * @param {string[]} args the arguments after `ladder`
 * @returns {number} 0 when recorded or shown, 1 when refused, 2 on usage or an unexpected failure
 */
export function runLadder(args) {
  try {
    const options = parseLadderArgs(args);
    const repo = openRepo(options.repo, null);
    if (options.form === 'view') {
      console.log(showLadder(repo, options));
      return EXIT.shown;
    }
    if (options.form === 'spot' || options.form === 'spotRate') {
      const { code, lines } = options.form === 'spot'
        ? runSpot(repo, options.spot, hasLanded)
        : runSpotRate(repo, Number(options.spotRate), options.why);
      for (const line of lines) {
        if (code === EXIT.recorded) console.log(clean(line));
        else console.error(clean(line));
      }
      return code;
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
  // A hand-edited log can hold a layer outside 1-3, which has no name to print.
  if (!Object.hasOwn(LAYER_NAMES, layer)) return [];
  return [`layer: ${layer} (${LAYER_NAMES[layer]}): ${clean(why)}`];
}
