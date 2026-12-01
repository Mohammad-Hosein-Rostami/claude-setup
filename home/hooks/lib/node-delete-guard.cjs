// Purpose: a `--require` preload (settings/base.json `env.NODE_OPTIONS`) that makes every node process Claude starts refuse a
//   recursive delete of a protected place (the home folder, a temp root, a project...; the rules are in delete-targets.cjs).
//   The preload also protects the process's absolute HOME and its home places unless HOME is the root folder, a temp root or
//   inside one.
// Exports: none; it patches `fs` (rmSync, rmdirSync, rm, rmdir) and `fs.promises` (rm, rmdir).
// Invariants: loading never throws or prints (a throw here stops every node start); loading twice wraps once; only a recursive
//   delete of a protected place is refused, everything else reaches the original function untouched; a symlink target passes.
//   CommonJS because --require takes CommonJS on every Node 22 release.
'use strict';

const fs = require('node:fs');
const { isAbsolute } = require('node:path');
const { fileURLToPath } = require('node:url');

const GUARD_MARK = Symbol.for('cs.nodeDeleteGuard');

/** The path a delete call names, or null for a target fs itself rejects. */
function toPathString(target) {
  if (typeof target === 'string') return target;
  if (Buffer.isBuffer(target)) return target.toString();
  if (target instanceof URL && target.protocol === 'file:') return fileURLToPath(target);
  return null;
}

/** Builds `refusalFor(target, options)`: the EPERM error for a recursive delete of a protected place, else null. */
function makeRefusalFor(reasonFor) {
  return (target, options) => {
    if (options?.recursive !== true) return null;
    try {
      const path = toPathString(target);
      if (path === null) return null;
      if (fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
      const reason = reasonFor(path);
      if (reason === null) return null;
      const message = `delete guard: refused a recursive delete of ${path}: ${reason}. Delete what you meant by its full path inside it.`;
      return Object.assign(new Error(message), { code: 'EPERM', syscall: 'rm', path });
    } catch {
      // A fault in the guard itself must never break an ordinary delete in every node process: the original call then runs and reports its own errors.
      return null;
    }
  };
}

function guardSync(original, owner, refusalFor) {
  return (...args) => {
    const refusal = refusalFor(args[0], args[1]);
    if (refusal) throw refusal;
    return original.apply(owner, args);
  };
}

function guardCallback(original, owner, refusalFor) {
  return (...args) => {
    const refusal = refusalFor(args[0], args[1]);
    const callback = args[args.length - 1];
    if (refusal && typeof callback === 'function') {
      process.nextTick(callback, refusal);
      return undefined;
    }
    return original.apply(owner, args); // no callback: the original throws its own ERR_INVALID_ARG_TYPE before it deletes
  };
}

function guardPromise(original, owner, refusalFor) {
  return async (...args) => {
    const refusal = refusalFor(args[0], args[1]);
    if (refusal) throw refusal;
    return original.apply(owner, args);
  };
}

/**
 * The refusal reason for `target` under the process HOME rules, or null. Read HOME at each call because the process can
 * change it. The temp exemption lets a process clean up its scratch HOME; a HOME that is the root folder or a temp root names
 * no home of its own.
 */
function processHomeReason(target, { isInsideTemp, isRootOrTempRoot, homePlaceReason }) {
  const home = process.env.HOME;
  if (typeof home !== 'string' || !isAbsolute(home) || isInsideTemp(home) || isRootOrTempRoot(home)) return null;
  return homePlaceReason(target, home);
}

function installGuard() {
  if (fs[GUARD_MARK]) return;
  const targets = require('./delete-targets.cjs');
  const refusalFor = makeRefusalFor((target) => targets.protectedReason(target) ?? processHomeReason(target, targets));
  const wrappedFunctions = [
    [guardSync, fs, ['rmSync', 'rmdirSync']],
    [guardCallback, fs, ['rm', 'rmdir']],
    [guardPromise, fs.promises, ['rm', 'rmdir']],
  ];
  for (const [guard, owner, names] of wrappedFunctions) {
    for (const name of names) owner[name] = guard(owner[name], owner, refusalFor);
  }
  fs[GUARD_MARK] = true;
  require('node:module').syncBuiltinESMExports(); // ESM `import { rmSync } from 'node:fs'` then sees the wrappers
}

try {
  installGuard();
} catch {
  // Never throw or print while loading: node would fail to start in every process that carries this preload.
}
