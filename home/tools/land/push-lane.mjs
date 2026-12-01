// Purpose: the CLI the lane-push hook (home/hooks/lane-push.mjs) starts detached after a git history command in a claimed lane: `node push-lane.mjs <folder>`.
// Exports: none (a CLI).
// Invariants: prints nothing and always exits 0; the work and its log are push.mjs pushLane's.
import { pushLane } from './push.mjs';

const folder = process.argv[2];
if (folder !== undefined && folder !== '') pushLane(folder);
process.exitCode = 0;
