// Shared helper that measures the fastest of N runs of a job. No test asserts speed (see tests/README.md), so only
// tests/timing.test.mjs uses it now.
// Exports: fastestMs(work, attempts) -> the shortest wall time, in ms, of `attempts` independent runs of `work`;
// fastestCpuMs(work, attempts) -> the same with this process's CPU time (user + system) instead of wall time.
// Why the fastest: the suite runs ~15 test files in parallel, so a single run can be slowed by the machine (a descheduled
// process, a GC pause) without the code under test being slower. The code can only be as fast as its best run.
// `work` must be pure and repeatable: every run does the same job from scratch.
// CPU time ignores time the process spends descheduled or waiting. It does not count child processes, so a job that waits
// on `git` is timed with fastestMs.
const DEFAULT_ATTEMPTS = 3;

const cpuNowMs = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

function fastestBy(now, work, attempts) {
  let fastest = Infinity;
  for (let run = 0; run < attempts; run += 1) {
    const started = now();
    work();
    fastest = Math.min(fastest, now() - started);
  }
  return fastest;
}

/**
 * @param {() => void} work the job being timed (synchronous)
 * @param {number} [attempts] how many times to run it
 * @returns {number} the shortest run, in wall-clock milliseconds
 */
export const fastestMs = (work, attempts = DEFAULT_ATTEMPTS) => fastestBy(() => performance.now(), work, attempts);

/** Like fastestMs, in CPU milliseconds of this process (user + system). */
export const fastestCpuMs = (work, attempts = DEFAULT_ATTEMPTS) => fastestBy(cpuNowMs, work, attempts);
