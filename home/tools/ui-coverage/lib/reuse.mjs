// Purpose: prove that a control really uses the component the matrix names. A control with `component: "<path>"` must say
// where its surface places it (`mountedAt: "<file>:<line>"`, the line that instantiates or places the control), and the final gate
// records a verdict on that line (does it place the component?); a `{new: reason}` control must name its mount site too (there is
// no component to judge; its reason is judged as a reason row, see verdicts.mjs). Two controls may not share one mount line.
// Exports: reuseProblems(matrix, options), parseMount(value).
// Invariants: pure apart from the injected `readText(path) -> string|null` (null = no such file); without `readText` the
//   file and line tests are skipped (the missing-field, duplicate and verdict tests still run). Paths resolve from the matrix file's
//   directory, or from `matrix.root` (itself relative to that directory). The verdict row of a path component is
//   `reuse: <surface id> <control id>`. `control.componentMarker` of an older matrix is allowed and not read.
//   Problem codes: unproven-reuse (path component), unproven-mount ({new} component), duplicate-mount, and no-verdict or verdict-no.
import { isAbsolute, resolve } from 'node:path';
import { controlsOf, hasReason, isText, problem } from './shape.mjs';
import { verdictProblem } from './verdicts.mjs';

const MOUNT_FORMAT = /^(.+):(\d+)$/;

/** Splits "<file>:<line>" into `{file, line}`; null when the value does not have that form or the line is below 1. */
export function parseMount(value) {
  const match = typeof value === 'string' ? MOUNT_FORMAT.exec(value.trim()) : null;
  return match && Number(match[2]) >= 1 ? { file: match[1].trim(), line: Number(match[2]) } : null;
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

// The problem of a mount line that is not in the file, or null when it is (or when there is no way to read files).
function siteProblem(fail, { file, line }, { base, readText }) {
  if (!readText) return null;
  const text = readText(isAbsolute(file) ? file : resolve(base, file));
  if (text === null) return fail(`mountedAt file does not exist: ${file}`, `mountedAt file does not exist: ${file}`);
  const lineCount = text.split('\n').length;
  return line > lineCount ? fail(`mountedAt line ${line} does not exist: ${file} has ${lineCount} lines`, `mountedAt line past the end of ${file}`) : null;
}

function mountProblem(matrix, surface, control, files) {
  const where = `${surface.id} ${control.id}`;
  const isReuse = isText(control.component);
  const code = isReuse ? 'unproven-reuse' : 'unproven-mount';
  const fail = (message, cause) => problem(code, `${where}: ${message}`, { cause });
  const parsed = parseMount(control.mountedAt);
  if (parsed === null) {
    return fail(`mountedAt ${isText(control.mountedAt) ? `"${control.mountedAt}" is not` : 'is missing; it must be'} "<file>:<line>", the place this surface ${isReuse ? `uses ${control.component}` : 'mounts the control'}${isReuse ? ' (importing or instantiating it)' : ''}`, `${isReuse ? 'component path' : 'new control'} without a valid mountedAt`);
  }
  const site = siteProblem(fail, parsed, files);
  if (site !== null || !isReuse) return site;
  return verdictProblem(matrix, `reuse: ${where}`, { question: `does ${parsed.file}:${parsed.line} place ${control.component}?`, no: 'the control does not use the component' });
}

// One problem per control that claims a mount line another control already claimed (paths compared after resolving).
function duplicateMounts(entries, base) {
  const owner = new Map();
  return entries.flatMap(({ surface, control }) => {
    const parsed = parseMount(control.mountedAt);
    if (parsed === null) return [];
    const key = `${resolve(base, parsed.file)}:${parsed.line}`;
    const where = `${surface.id} ${control.id}`;
    if (!owner.has(key)) {
      owner.set(key, where);
      return [];
    }
    return [problem('duplicate-mount', `${where}: mountedAt ${parsed.file}:${parsed.line} is also the mount line of ${owner.get(key)}: each control has its own line (the one that instantiates or places it)`, { cause: `controls share a mountedAt line: ${parsed.file}:${parsed.line}` })];
  });
}

/**
 * Reuse and mount-site problems of every control.
 * @param {object} matrix a structurally sound matrix
 * @param {{baseDir?: string, readText?: (path: string) => string|null}} [options] baseDir is the matrix file's directory
 * @returns {{code:string,message:string,cause?:string}[]} one problem per control that does not prove its mount site or has no "yes" reuse verdict, then one per repeated mount line
 */
export function reuseProblems(matrix, { baseDir = '.', readText } = {}) {
  const base = isText(matrix.root) ? resolve(baseDir, matrix.root.trim()) : baseDir;
  const entries = matrix.surfaces
    .flatMap((surface) => controlsOf(surface).map((control) => ({ surface, control })))
    .filter(({ control }) => isText(control.component) || (isObject(control.component) && hasReason(control.component.new)));
  const mounts = entries.map(({ surface, control }) => mountProblem(matrix, surface, control, { base, readText })).filter(Boolean);
  return [...mounts, ...duplicateMounts(entries, base)];
}
