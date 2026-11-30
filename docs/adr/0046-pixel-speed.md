# 0046: pixel work is faster at the same accuracy, at every layer

- Status: accepted. Date: 2026-11-30. Owner direction of 2026-11-30 (plan pixel-speed).
- Relates to: [0041](0041-the-ladder.md) (the layers; pixel work now picks its layer by the same rules) and
  [0045](0045-proofs-graded-by-wrong-builds.md) (how each piece's proof was graded).

## Context

- Pixel jobs were slow: gate runs of 75 to 78 min and rounds of 33 to 40 min on the largest recorded jobs (75 states, 18
  widths).
- A gate run did twice the work: `--self-test` re-rendered every state while comparing only the compare captures. Rounds
  re-rendered the whole matrix. Every page load slept 1.5 s. Each other language got the full state x width matrix.
- A one-frame bench job (T0) took 113 min: a 117 s check run and a 196 s build per round, so the build was 72% of the loop.
- The owner's bar: faster with no lost accuracy, every route as accurate as the best one, and pixel work possible at layers
  1 and 2.
- The owner's later words that day: "you must check the figma frame size every time yourself and pixel perfect at that
  size". Then the browsers named (Chrome, Edge, Firefox and Safari) and "keep everything in our own setup not the projects".
  Then tests only in Chrome and "a good set of multiple browser informations and considerations" for builders. Then the
  "Smarter rule now" answer for random reads.

## Options

- A. The simplest thing: more parallel jobs only.
- B. Exact tool speed-ups, input-addressed reuse in build rounds, the full gate kept, locale rules with cheap checks and
  breakpoint-edge widths. Chosen.
- C. Skip work by a DOM or git-graph hash everywhere, the gate included (TurboSnap-like).
- Drivers and score (good, ok or bad):
  - Accuracy of the counted PASS: A good, B good, C bad (inputs outside the DOM or graph are missed: canvas, images, fonts,
    data).
  - Round time: A ok (CPU-bound near 12 jobs), B good, C good.
  - Gate time: A ok, B ok (half from the self-test fix), C good.
  - Any stack: A good, B good, C bad (needs a bundler graph).
- A loses on round time and C loses on accuracy, the owner's first rule.

## Decision

Option B. Plan pixel-speed's Decisions 1-19 are the full source; this is what landed on main by f0267d64.

- 1. Pixel compare runs only for each Figma frame at its own size, read from Figma every job, never a typed size. A state may
  list several frames, each compared at its own size, and a mobile frame is compared at its own size when given. Every other
  width gets no pixel compare: only the standard responsive checks (overflow, clipping, text size, touch targets, focus), a UX
  look and the standard UI checks (owner).
- 2. Frame sizes are re-read each job. `ui-check figma-frames` (one Figma nodes call) records its read time and each cached
  baseline's size. `ui-coverage check` fails until the matrix widths and baselines match a read under 24 hours old.
  `check --frames-cached` drops only the age rule, and the report names the cached read date. `check` never calls Figma (owner;
  24 hours is the default).
- 3. The Figma token is read-only and saved in the macOS keychain. The tools read it themselves when `FIGMA_TOKEN` is unset.
  Every job reads frames live, and the cache is only a fallback named with its pull date. `figma-refresh` asks the cheap
  file-version call first and skips the download on the same version (owner).
- 4. Browsers: tests run in Chrome only. Chrome, Edge, Firefox and Safari get the `browser-build` skill's rules (14, in
  `home/standards/browsers.md` with their sources) and a dated support table with two datasets per row (web-features and
  caniuse-lite, read 2026-11-30, with the first version per browser and the Baseline status). Both are kept in our setup,
  never in a project, and set no version floor. There are no Firefox or WebKit runs and no feature-check tool: they were
  planned, then dropped on the owner's answer, and a probe also showed doiuse misses modern CSS. dev-ui and dev-pixel preload
  `browser-build` (owner).
- 5. Build rounds reuse the states whose inputs did not change (`ui-check run --reuse <earlier run>`). The key covers the
  state, the tool, the renderer and Playwright version, the render host (OS build, font files, fontconfig, time zone and
  language), the comparator, the rule, the viewing conditions, the settle mode and the Figma baseline. A state renders again
  when its page made a non-GET or outside request, a failed request, a live websocket, a service worker, a web worker, a set
  cookie or a clock read. The final gate (pixel-qa) never reuses and never takes the ready-marker settle: it renders every
  state and width (default, from "every route as accurate as the best one").
- 6. Random reads (`Math.random`, `crypto.getRandomValues`, `crypto.randomUUID`) stop reuse until `--random-proof` (on
  `ui-check run`) has rendered the state twice with identical captures at every width and its compare (sha256, counts,
  findings, page errors). Clock or date reads always render (owner, "Smarter rule now"; a separate switch is the default).
- 7. Exact speed-ups for every run, the gate too: the self-test re-captures only the compare captures, and page work is
  scheduled by width across the run. `--compare-jobs` defaults to 1, and the build loop passes 4. Every run prints a `time:`
  line of where its time went. Build rounds may wait for the page's ready marker (`--settle ready`) instead of 1.5 s
  (default).
- 8. The build loop: between full rounds dev-pixel re-checks the frame with `ui-check compare` (seconds) and builds from the
  values `ui-check frame` prints from the cached frame. A full `run --reuse` closes each round (default, from T0).
- 9. Assets are never pixels cut from the Figma baseline, a screenshot or a crop. Icons come from the design system's set or
  Figma's SVG export, and images are 2x. The `low-res-image` finding (Lighthouse's 2x rule) fails a raster image with too few
  pixels (default).
- 10. Languages: builds follow the written `i18n-build` rules. Other languages get cheap cells (text-bearing states at the
  narrowest and frame widths) through `ui-coverage init --locale-checks rules`, and an RTL render is checked as the mirror of
  the base render (`rtl-mirror`). The tool default stays full, so a missing flag is slower, never weaker (owner; opt-in
  default).
- 11. Widths: `ui-check breakpoints` reads the widths where the layout can change. Matrices take both edges of each layout
  regime plus 320, the top width, every frame width and any device widths the brief names (default).
- 12. Layers: pixel work picks its layer by the ladder's rules like any other job. The pixel chain (dev-pixel's loop,
  pixel-qa's gate, `ui-proof check`) is the same at every layer. A layer-1 pixel change starts from a matrix copied with
  `ui-coverage init --from`, and its proof is `ui-proof check --tip <sha>` (default).

## Consequences

- Good: rounds re-render only what changed (dev server).
- Good: the gate takes about half the time, from the self-test fix.
- Good: locale work drops by a half to nine tenths.
- Bad: reuse gives nothing on a production-build server.
- Bad: a ready marker set too early can cost one extra round (the gate keeps the full settle).
- Bad: a change of a state's frame list changes every key once, so the next round renders all.
- Bad: the clock probe does not see `performance.now`, reads inside a worker or `document.lastModified` (a worker already
  forces a render).
- Bad: a random pick among a few images can match twice by chance and pass `--random-proof`.
- Bad: `figma-diff` and `first-paint` keep the fixed 1.5 s wait.
- Bad: Firefox, Safari and Edge get rules and the table only, so a fault only they show is found by people, not by checks.
- Bad: the table ages. It is dated, and research refreshes it when the owner asks or a builder finds a row wrong.
- Bad: old 1x images now fail until a 2x file or an SVG replaces them.
- Bad: edge widths can miss a fault that sits only inside a layout regime.
- 0041 and 0045 stand.

## Confirmation

The trial rows T2 to T5 of the plan's Trial section are not run yet. T0's numbers above are the "before"; T5 (one layer-1
pixel tweak end to end) is the first after-measure. The reversal signals:

- A counted PASS later found wrong on an input the reuse key lacks: drop reuse.
- An interior-width fault that both edge widths passed: add one interior width per layout regime.
- A Firefox-, Safari- or Edge-only fault the owner finds: add a rule or a table row, or the owner decides on a run in that
  engine.
- Reopen this record if any fails.

## Sources

- `claude-setup-reports/plan-pixel-speed.md` (kept outside the repo, as is the file below): Decisions 1-19, and the sections
  "Browser and image facts", "Browser support table", "Language rules" and "Trial".
- `claude-setup-reports/pixel-speed-t0-timing.md`: T0's times.
- In the repo: `home/standards/browsers.md`, `home/skills/browser-build/SKILL.md`, `home/tools/ui-check/README.md` and
  `home/tools/ui-coverage/README.md`.
