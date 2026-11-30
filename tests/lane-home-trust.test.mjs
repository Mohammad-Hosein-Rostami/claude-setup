// Unit tests for the lane home in the post-edit format trust (lib/lane-home.mjs laneHomeOf, lib/format-trust.mjs trustedFormat): a project's
// own lane folders (`<HOME>/.cs-lanes/<name>-<8 hex>/lane-<n>`) count as the project when the owner trusts it; another repo's lanes, links,
// prefix look-alikes, `..` escapes and a relative or missing HOME trust nothing extra and never throw. The hooks are imported from this
// checkout, never from the installed ~/.claude/hooks. HOME is set in process for each case and every folder is a cs-test temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { makeTempDir } from './temp-dir-helpers.mjs';

const { trustedFormat } = await import(new URL('../home/hooks/lib/format-trust.mjs', import.meta.url));
const { laneHomeOf, LANES_FOLDER } = await import(new URL('../home/hooks/lib/lane-home.mjs', import.meta.url));

const TRUST_ENV = 'CLAUDE_POST_EDIT_TRUST_FORMAT';
const LANE = 'lane-1';
const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir'; // a junction needs no admin right on Windows
const NOT_ABSOLUTE = /not an absolute path/;
const RELATIVE_HOMES = ['', '.', 'relative-home', join('..', 'relative-home')];
const LANE_HOME_SHAPE = /^.+-[0-9a-f]{8}$/;

/** A fresh real folder (the real path, so a macOS /var temp folder compares like /private/var). */
function folder(label) {
  return realpathSync(makeTempDir(`lane-home-trust-${label}-`));
}

/** Runs `run` with HOME and USERPROFILE (what os.homedir reads) set to `home`, or unset when it is undefined; restores both after. */
function withHome(home, run) {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  for (const name of Object.keys(saved)) {
    if (home === undefined) delete process.env[name];
    else process.env[name] = home;
  }
  try {
    return run();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** A lane folder `<lane home of project>/lane-1` that exists (so its real path resolves), with `home` as HOME. */
function laneOf(project, home, name = LANE) {
  const lane = join(laneHomeOf(project, home), name);
  mkdirSync(lane, { recursive: true });
  return lane;
}

/** Whether the format scripts of a package in `packageDir` are trusted for a session in `project`, with HOME `home` and the switch on. */
function trusted(project, packageDir, home, env = { [TRUST_ENV]: '1' }) {
  return withHome(home, () => trustedFormat({ ...env, CLAUDE_PROJECT_DIR: project }, project, packageDir).trusted);
}

test('laneHomeOf throws a clear error for a HOME that is not an absolute path', () => {
  const project = folder('project');
  for (const home of RELATIVE_HOMES) assert.throws(() => laneHomeOf(project, home), NOT_ABSOLUTE, JSON.stringify(home));
});

test('laneHomeOf with no home argument reads HOME and throws when it is relative', () => {
  const project = folder('project');
  for (const home of RELATIVE_HOMES) assert.throws(() => withHome(home, () => laneHomeOf(project)), NOT_ABSOLUTE, JSON.stringify(home));
});

test('laneHomeOf puts a project in <HOME>/.cs-lanes/<name>-<8 hex>, and another project in another folder', () => {
  const home = folder('home');
  const first = folder('first');
  const second = folder('second');
  const got = laneHomeOf(first, home);
  assert.equal(join(got, '..'), join(home, LANES_FOLDER));
  assert.match(basename(got), LANE_HOME_SHAPE);
  assert.ok(basename(got).startsWith(basename(first)), `${got} is named after ${first}`);
  assert.notEqual(laneHomeOf(second, home), got);
});

test('trustedFormat with a relative or empty HOME does not throw, trusts the project itself and nothing outside it', () => {
  const project = folder('project');
  const outside = folder('outside');
  for (const home of RELATIVE_HOMES) {
    assert.equal(trusted(project, project, home), true, `project, HOME ${JSON.stringify(home)}`);
    assert.equal(trusted(project, join(project, 'pkg'), home), true, `inside the project, HOME ${JSON.stringify(home)}`);
    assert.equal(trusted(project, outside, home), false, `outside, HOME ${JSON.stringify(home)}`);
  }
});

test('trustedFormat with no HOME at all does not throw, trusts the project itself and not a folder outside it', () => {
  const project = folder('project');
  const outside = folder('outside');
  assert.equal(trusted(project, project, undefined), true);
  assert.equal(trusted(project, outside, undefined), false);
});

test('trustedFormat trusts the project folder and a folder inside it', () => {
  const home = folder('home');
  const project = folder('project');
  mkdirSync(join(project, 'packages', 'app'), { recursive: true });
  assert.equal(trusted(project, project, home), true);
  assert.equal(trusted(project, join(project, 'packages', 'app'), home), true);
});

test('trustedFormat trusts a folder in the lane home of the session project, also when cwd is the only project folder', () => {
  const home = folder('home');
  const project = folder('project');
  const lane = laneOf(project, home);
  mkdirSync(join(lane, 'packages', 'app'), { recursive: true });
  assert.equal(trusted(project, lane, home), true, 'the lane folder');
  assert.equal(trusted(project, join(lane, 'packages', 'app'), home), true, 'a folder inside the lane');
  const fromCwd = withHome(home, () => trustedFormat({ [TRUST_ENV]: '1' }, project, lane).trusted);
  assert.equal(fromCwd, true, 'CLAUDE_PROJECT_DIR unset, the hook cwd is the project');
});

test('trustedFormat trusts the own lane when HOME is a link to the real home folder', () => {
  const realHome = folder('home');
  const project = folder('project');
  const linkedHome = join(folder('links'), 'home-link');
  symlinkSync(realHome, linkedHome, LINK_TYPE);
  const lane = laneOf(project, realHome);
  assert.equal(trusted(project, lane, linkedHome), true, 'the lane folder through the real path');
  assert.equal(trusted(project, join(linkedHome, LANES_FOLDER, basename(laneHomeOf(project, realHome)), LANE), linkedHome), true, 'the lane folder through the link');
});

test('trustedFormat does not trust the own lane without the switch, or with a value other than "1"', () => {
  const home = folder('home');
  const project = folder('project');
  const lane = laneOf(project, home);
  for (const env of [{}, { [TRUST_ENV]: '0' }, { [TRUST_ENV]: 'true' }, { [TRUST_ENV]: '' }]) {
    assert.equal(trusted(project, lane, home, env), false, JSON.stringify(env));
    assert.equal(trusted(project, project, home, env), false, `project, ${JSON.stringify(env)}`);
  }
});

test('trustedFormat does not trust a lane of another repo, nor the lane home folder or .cs-lanes folder itself of another repo', () => {
  const home = folder('home');
  const project = folder('project');
  const other = folder('other');
  laneOf(project, home);
  const otherLane = laneOf(other, home);
  assert.equal(trusted(project, otherLane, home), false, 'a lane of another repo');
  assert.equal(trusted(project, join(otherLane, '..'), home), false, 'the lane home of another repo');
  assert.equal(trusted(project, join(home, LANES_FOLDER), home), false, 'the folder of every repo\'s lane homes');
  assert.equal(trusted(project, join(home, 'lane-1'), home), false, 'a lane-shaped folder straight in HOME');
});

test('trustedFormat does not trust a folder whose name only starts like the project or its lane home (no path separator)', () => {
  const home = folder('home');
  const project = folder('project');
  laneOf(project, home);
  const laneHome = laneHomeOf(project, home);
  const lookalikes = [`${project}-other`, `${laneHome}-evil`, join(`${laneHome}-evil`, LANE), `${laneHome}x`];
  for (const path of lookalikes) mkdirSync(path, { recursive: true });
  for (const path of lookalikes) assert.equal(trusted(project, path, home), false, path);
});

test('trustedFormat does not trust a package reached with .. out of the project or out of its lane home', () => {
  const home = folder('home');
  const project = folder('project');
  const outside = folder('outside');
  const lane = laneOf(project, home);
  mkdirSync(join(project, 'sub'), { recursive: true });
  const otherLane = laneOf(folder('other'), home);
  const escapes = [
    [project, `${project}${sep}sub${sep}..${sep}..${sep}${basename(outside)}`, 'out of the project, folder exists'],
    [project, `${project}${sep}missing${sep}..${sep}..${sep}${basename(outside)}`, 'out of the project, no such folder in the way'],
    [project, `${lane}${sep}..${sep}..${sep}${basename(laneHomeOf(folder('third'), home))}`, 'out of the lane into a lane home that is not there'],
    [project, `${lane}${sep}..${sep}..${sep}${basename(join(otherLane, '..'))}${sep}${LANE}`, 'out of the lane into the lane of another repo'],
  ];
  for (const [session, packageDir, why] of escapes) assert.equal(trusted(session, packageDir, home), false, why);
});

test('trustedFormat does not trust a link inside the project or inside its lane that points outside', () => {
  const home = folder('home');
  const project = folder('project');
  const lane = laneOf(project, home);
  const outside = folder('outside');
  const otherLane = laneOf(folder('other'), home);
  const links = [
    [join(project, 'to-outside'), outside],
    [join(project, 'to-other-lane'), otherLane],
    [join(lane, 'to-outside'), outside],
    [join(lane, 'to-other-lane'), otherLane],
  ];
  for (const [link, target] of links) {
    symlinkSync(target, link, LINK_TYPE);
    assert.equal(trusted(project, link, home), false, link);
  }
});
