// What E11 compares before and after a run, so nothing of the run reached the owner's real setup. Exports: WATCHED_TOOLS,
// realRepoOf(realHome, fallback), leakSnapshot({realRepo}), resolveTools(env, tools).
// Why (plan section 9): the real checkout's `git status --porcelain` must be the same after the run; the note and sound tools
// must resolve to the run's shims on the children's PATH (so the real ones cannot have run).
// Invariants: reads only (git status); a git status that failed starts with GIT_FAILED, so E11 counts it as a FAIL even when
// both snapshots failed the same way.
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { GIT_FAILED } from './common.mjs';
import { runQuick } from './spawn.mjs';

/** The tools that would show a note or play a sound on the owner's desktop. */
export const WATCHED_TOOLS = Object.freeze(['osascript', 'notify-send', 'afplay']);

/** @returns {string} the checkout the real `~/.claude/agents` links into, else the fallback (the checkout under test) */
export function realRepoOf(realHome, fallback) {
  try {
    return dirname(dirname(realpathSync(join(realHome, '.claude', 'agents'))));
  } catch {
    return fallback;
  }
}

/**
 * @param {{realRepo: string}} where
 * @returns {{gitStatus: string}} the state E11 compares
 */
export function leakSnapshot({ realRepo }) {
  const status = runQuick('git', ['-C', realRepo, 'status', '--porcelain']);
  return {
    gitStatus: status.code === 0 ? status.stdout : `${GIT_FAILED}: git status: exit ${status.code ?? 'none'} ${status.stderr.trim().slice(0, 120)})`,
  };
}

/**
 * @param {object} env a child's environment (its PATH)
 * @param {readonly string[]} tools
 * @returns {Record<string, string>} where each tool resolves on that PATH ('' when it does not)
 */
export function resolveTools(env, tools = WATCHED_TOOLS) {
  return Object.fromEntries(tools.map((tool) => [tool, runQuick('/bin/sh', ['-c', `command -v ${tool} || true`], { env }).stdout.trim()]));
}
