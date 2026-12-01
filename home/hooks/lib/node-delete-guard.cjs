// Purpose: a `--require` preload (settings/base.json `env.NODE_OPTIONS`) that makes every node process Claude starts refuse a
//   recursive delete of a protected place (the home folder, a temp root, a project...; the rules are in delete-targets.cjs).
// Exports: none; it patches `fs` (rmSync, rmdirSync, rm, rmdir) and `fs.promises` (rm, rmdir).
// Invariants: loading never throws or prints (a throw here stops every node start); loading twice wraps once; only a recursive
//   delete of a protected place is refused, everything else reaches the original function untouched; a symlink target passes.
//   CommonJS because --require takes CommonJS on every Node 22 release.
'use strict';

const fs = require('node:fs');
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
function makeRefusalFor(protectedReason) {
  return (target, options) => {
    if (options?.recursive !== true) return null;
    try {
      const path = toPathString(target);
      if (path === null) return null;
      if (fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
      const reason = protectedReason(path);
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

function installGuard() {
  if (fs[GUARD_MARK]) return;
  const refusalFor = makeRefusalFor(require('./delete-targets.cjs').protectedReason);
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
