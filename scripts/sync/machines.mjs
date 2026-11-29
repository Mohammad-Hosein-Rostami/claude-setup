// Purpose: the per-machine work of scripts/sync-machines.mjs: the commands it runs here and over ssh, the claude reads before
//   and after the install, and the sync of every machine side by side (the caller holds the run lock and has verified the base).
// Exports: exec, tail, readLocalCli, readTargetCli, syncAll.
// Invariants: everything that reaches an ssh line (base, tag, repo, host, the temp folder) is validated by sync-machines.mjs
//   first; every remote command is ONE line, printed before it runs: perl's alarm (this Mac has no `timeout`), ssh, and the PATH
//   export inside the quotes with the command. Every ssh and scp call carries SSH_OPTIONS: it never waits for a password or a
//   host-key question, and gives up on a connect after 30 s. Nothing here imports sync-machines.mjs.
import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pastTipProblem } from '../../home/tools/board/lib/sync-record.mjs';
import { readLocal, sharedPart } from '../install/local-settings.mjs';
import { CLAUDE_READ, NODE_READ, afterInstallProblem, readReport } from './cli-checks.mjs';

// A non-interactive ssh shell on a target has a short PATH, so `claude`, `node` and `git` are not found: every remote command starts with this.
// On macOS path_helper then reorders it as a terminal login shell does, so install builds the tools for the same node the
// owner's terminal runs (the Volta shim first gave the wrong node ABI). path_helper puts /etc/paths first and keeps every entry
// already set after them, so ~/.local/bin (claude) stays. Linux and Windows have no path_helper: PATH stays as set.
// No single quote inside: the line sits in the '...' of the ssh command.
const REMOTE_PATH_EXPORT =
  'export PATH="$HOME/.volta/bin:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin:$PATH"; [ -x /usr/libexec/path_helper ] && eval "$(/usr/libexec/path_helper -s)";';
// ssh(1): ssh exits with the remote command's status, or 255 when ssh itself failed (refused, no route, connect timeout, auth).
const SSH_ERROR_EXIT = 255;
const READ_SECONDS = 120; // a remote read
const SYNC_SECONDS = 540; // the remote pull and install
const TRANSFER_SECONDS = 300; // the scp of the bundle over a slow link (the PC sits behind a phone relay)
const TAIL_LINES = 10;
// The temp files of a run: /tmp/sync-local-shared.json and /tmp/sync-sync-<target>.bundle, here and on each target (the names the
// removed --row option gave by default). Here they are made only under the run lock, after a killed run's leftovers are removed.
const TEMP_PREFIX = 'sync';
// A home folder at the start of the repo path (the target has its own home): /Users/<me>/ (not /Users/Shared/), /home/<me>/ or ~/.
const HOME_PREFIX = /^(?:\/Users\/(?!Shared\/)[^/]+|\/home\/[^/]+|~)\//;
const SETTINGS_READ = 'echo "== settings"; grep -E "autoUpdatesChannel|DISABLE_UPDATES" "$HOME/.claude/settings.json"; echo "== shell env"; echo "DISABLE_UPDATES=$DISABLE_UPDATES"';

/** Runs a command; resolves { status, out } (stdout and stderr together). A missing command is status 127; a kill by signal is status 128. */
export function exec(command, args, { cwd, seconds } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    const timer = seconds ? setTimeout(() => child.kill('SIGKILL'), seconds * 1000) : null;
    child.on('error', (error) => resolve({ status: 127, out: `${out}${error.message}` }));
    child.on('close', (status) => { clearTimeout(timer); resolve({ status: status ?? 128, out }); });
  });
}

// ssh_config(5), probed with `man ssh_config` on macOS: BatchMode=yes turns off password prompts and host-key questions (a script has nobody to
// answer); ConnectTimeout=30 is the seconds allowed to connect and finish the handshake, instead of the system's TCP timeout (the PC sits
// behind a flaky phone hotspot). scp passes -o on to ssh. The perl alarm of each line stays the outer limit.
const SSH_OPTIONS = '-o BatchMode=yes -o ConnectTimeout=30';
const alarmed = (seconds) => `perl -e 'alarm ${seconds}; exec @ARGV or die "exec: $!"'`;
const remoteLine = (host, seconds, script) => `${alarmed(seconds)} ssh ${SSH_OPTIONS} ${host} '${REMOTE_PATH_EXPORT} ${script}'`;
export const tail = (out) => out.trim().split('\n').slice(-TAIL_LINES).join(' | ');

/** Runs one printed shell line (all its parts were validated): the line the owner sees is the line that runs. */
function runLine(machine, line, seconds) {
  console.log(`[${machine}] ${line}`);
  return exec('sh', ['-c', line], { seconds: seconds + 30 });
}

/** The repo's path on a target: under the target's own home when the repo is under this machine's home, else the same path. */
function remoteCheckout(repo) {
  const relative = repo.replace(HOME_PREFIX, '');
  return relative === repo ? repo : `$HOME/${relative}`;
}

/** This machine's claude version, channel and DISABLE_UPDATES (its own settings.json or the shell). */
export async function readLocalCli() {
  const { out } = await exec('claude', ['--version']);
  let settings = {};
  try { settings = JSON.parse(readFileSync(join(homedir(), '.claude', 'settings.json'), 'utf8')); } catch { settings = {}; }
  return { version: /^(\d+\.\d+\.\d+)\b/m.exec(out)?.[1] ?? '', channel: settings.autoUpdatesChannel ?? 'latest', pinned: settings.env?.DISABLE_UPDATES === '1' || process.env.DISABLE_UPDATES === '1', checkout: true, pin: '' };
}

/**
 * A target's version, settings and pin as one remote script; the pin reads "" while a stale checkout has no local-settings.mjs.
 * `unreachable` holds ssh's own error when it did not reach the target, so that is not reported as a claude problem.
 */
export async function readTargetCli(ctx, target) {
  const emptyPin = 'echo "{\\"cliVersion\\":\\"\\"}"';
  const script = 'scripts/install/local-settings.mjs';
  const pin = `if cd "${remoteCheckout(ctx.repo)}"; then if [ -f ${script} ]; then node ${script} targets; else ${emptyPin}; fi; else echo "NO_CHECKOUT"; fi`;
  const ran = await runLine(target.name, remoteLine(target.ssh, READ_SECONDS, `${CLAUDE_READ}; ${SETTINGS_READ}; echo "== pin"; ${pin}`), READ_SECONDS);
  return { ...readReport(ran.out), unreachable: ran.status === SSH_ERROR_EXIT ? tail(ran.out) : '' };
}

/** This machine: install, then HEAD and the claude version. */
async function syncLocal(ctx) {
  const install = await exec(join(ctx.localRepo, 'scripts', 'install.sh'), [], { cwd: ctx.localRepo });
  if (install.status !== 0) return { installExit: install.status, problem: `install.sh exit ${install.status}: ${tail(install.out)}` };
  const head = await exec('git', ['-C', ctx.localRepo, 'rev-parse', 'HEAD']);
  return { installExit: install.status, sha: head.out.trim(), after: await readLocalCli() };
}

/**
 * A target: copy the bundle (under an alarm), then ONE remote script. The target follows this machine's branch: with no tracked
 * changes there and a branch checked out, a fast-forward pull when it is on the branch, else a fetch into the branch (git refuses
 * one that is not a fast-forward) and a switch to it. A detached target is refused: a switch would leave its own commits on no
 * branch. The move comes before merge-shared because a target that is
 * behind has no local-settings.mjs until the pull (a tag target is on the previous tag, never behind, so a tag merges first);
 * the version and DISABLE_UPDATES reads come after the install, which sets the pin.
 */
async function syncTarget(ctx, target) {
  const bundle = ctx.bundles[target.name];
  const remoteBundle = `/tmp/${TEMP_PREFIX}-sync-${target.name}.bundle`;
  const remoteShared = `/tmp/${TEMP_PREFIX}-local-shared.json`;
  const made = await exec('git', ['-C', ctx.localRepo, 'bundle', 'create', bundle, ctx.tag ? `refs/tags/${ctx.tag}` : ctx.base]);
  if (made.status !== 0) return { problem: `git bundle create exit ${made.status}: ${tail(made.out)}` };
  const copied = await runLine(target.name, `${alarmed(TRANSFER_SECONDS)} scp ${SSH_OPTIONS} ${bundle} ${ctx.sharedFile} ${target.ssh}:/tmp/`, TRANSFER_SECONDS);
  if (copied.status !== 0) return { problem: `scp exit ${copied.status}: ${tail(copied.out)}` };
  const merge = `node scripts/install/local-settings.mjs merge-shared ${remoteShared}`;
  const chain = ctx.tag
    ? `${merge} && git fetch ${remoteBundle} refs/tags/${ctx.tag}:refs/tags/${ctx.tag} && scripts/install.sh --update --to ${ctx.tag}`
    : `{ [ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "tracked changes in the checkout: commit or undo them there"; false; }; } && { [ -n "$(git branch --show-current)" ] || { echo "the checkout is a detached HEAD: check out a branch there (git switch -c <name> keeps its commits)"; false; }; } && if [ "$(git branch --show-current)" = "${ctx.base}" ]; then git pull --ff-only ${remoteBundle} ${ctx.base}; else git fetch ${remoteBundle} ${ctx.base}:refs/heads/${ctx.base} && git switch -q ${ctx.base}; fi && ${merge} && scripts/install.sh`;
  // A tag install links ~/.claude to a worktree of the tag and leaves the checkout's HEAD where it was (scripts/install/pin.mjs),
  // so the sha that runs there is the tag's commit.
  const installed = ctx.tag ? `refs/tags/${ctx.tag}^{commit}` : 'HEAD';
  const script = `cd "${remoteCheckout(ctx.repo)}" || exit 3; ${chain}; code=$?; ${CLAUDE_READ}; ${SETTINGS_READ}; ${NODE_READ}; echo "== head"; git rev-parse ${installed}; exit $code`;
  const ran = await runLine(target.name, remoteLine(target.ssh, SYNC_SECONDS, script), SYNC_SECONDS);
  const after = readReport(ran.out);
  const installExit = ran.status;
  if (installExit === SSH_ERROR_EXIT) return { installExit, unreachable: true, problem: `unreachable: ssh did not reach it for the pull and install (sync again once it is reachable): ${tail(ran.out)}` };
  return installExit === 0 ? { installExit, sha: after.sha, node: after.node, after } : { installExit, node: after.node, problem: `pull or install exit ${installExit}: ${tail(ran.out)}` };
}

/** One machine's whole sync: install, the after-install checks, the sha against the tip. Always returns its row. */
async function syncMachine(ctx, name, target, before) {
  const row = { machine: name, synced: false, unreachable: false, sha: '', installExit: null, node: '', problem: '' };
  try {
    const moved = target ? await syncTarget(ctx, target) : await syncLocal(ctx);
    row.unreachable = moved.unreachable ?? false;
    row.sha = moved.sha ?? '';
    row.installExit = moved.installExit ?? null;
    row.node = moved.node ?? '';
    row.problem = moved.problem ?? afterInstallProblem(name, before, moved.after, Boolean(target));
    if (row.problem) return row;
    const tip = target ? ctx.tips.target : ctx.tips.local;
    if (row.sha !== tip) {
      row.problem = pastTipProblem(name, row.sha || 'an unreadable sha', tip);
      return row;
    }
    row.synced = true;
  } catch (error) {
    row.problem = `${name}: ${error.message}`;
  }
  return row;
}

/** Under the run lock: writes this run's bundle and shared files, syncs every machine without a problem side by side, and removes them. */
export async function syncAll(options, names, problems, reports) {
  const sharedFile = join(tmpdir(), `${TEMP_PREFIX}-local-shared.json`);
  const bundles = Object.fromEntries(options.targets.map((target) => [target.name, join(tmpdir(), `${TEMP_PREFIX}-sync-${target.name}.bundle`)]));
  const removeTempFiles = () => [sharedFile, ...Object.values(bundles)].forEach((path) => rmSync(path, { force: true }));
  try {
    removeTempFiles(); // a killed sync's; a link there is removed, never followed
    const shared = `${JSON.stringify(sharedPart(readLocal(join(options.localRepo, 'settings', 'local.json'))), null, 2)}\n`;
    writeFileSync(sharedFile, shared, { flag: 'wx', mode: 0o600 });
    const ctx = { ...options, sharedFile, bundles };
    return await Promise.all(names.map((name, index) => (problems[name].length > 0
      ? { machine: name, synced: false, unreachable: Boolean(reports[index].unreachable), sha: '', installExit: null, node: '', problem: problems[name].join('; ') }
      : syncMachine(ctx, name, options.targets[index - 1], reports[index]))));
  } finally {
    removeTempFiles();
  }
}
