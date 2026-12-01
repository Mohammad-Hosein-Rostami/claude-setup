---
name: figma-pixel-perfect
description: Use when a task has a Figma link, frame or node id, or says match the design / pixel perfect - the builder pulls the baseline, builds its section and compares it with ui-check until it passes; pixel-qa runs the final gate. The state matrix is ui-coverage.
---

When the check plan is pixel (design words in the request, or a look change on a surface with a Figma frame: `standards/ui-checks.md`), with no switch: the builder (`dev-pixel`) pulls the Figma baseline, builds its section and runs `ui-check compare` on its section's frame until it passes, plus its section's responsive checks. `pixel-qa`, started by the boss once the screen's last section is built, runs the full loop, the matrix widths and the final gate outside the layers.

Rules: U1, U2, F7. Conversion rules, tolerances and false positives: `standards/figma.md` (read it once per task).
Tools: `node ~/.claude/tools/ui-check/cli.mjs <cmd>`, `ui-coverage/ui-coverage.mjs`, `ui-proof/ui-proof.mjs` (READMEs beside them).
Never print `FIGMA_TOKEN`. Images: only crops of failing rows, at native scale (1:1 device pixels), each at most 2,576 px on the
long edge, never a full page at device pixel ratio 2; a crop explains a row, PASS and FAIL are the ui-check numbers.
Never use pixels cut from the Figma baseline, a screenshot or a crop as an asset (image, icon, mask or background): icons come
from the design system's icon set by the Figma component's name, else Figma's SVG export of the node; images from the product's
own source or Figma's export at 2x (`ui-check figma-pull --file <key> --node <id> --scale 2`).

0. **Matrix** (builder; the first section part of a surface sets it up, each part expands its rows; `ui-coverage check` is pixel-qa's gate). Invoke `ui-coverage`. First run `ui-check breakpoints --url <U>`, then
   `ui-coverage init <matrix> --frames <framesFile> --widths <its widths: line>,<the owner's device widths, when the brief names any> --breakpoints <its breakpoints: line, or none> --locale-checks rules`
   (add `--rule strict` when the owner said exact, pixel perfect or پیکسل). A surface built before starts from its matrix
   (`init --from <old matrix>`): the copy keeps its old frame sizes until you re-read them as below, and `ui-coverage check`
   fails until then. Each frame is compared at its own size, read from Figma: at every job start the builder re-reads the sizes
   from Figma: run the frames file's own command (its `source` line) with `--out <framesFile>`, then `ui-coverage expand` for its
   section's rows; run `figma-refresh` for each frame of its section (`ui-check figma-pull --refresh` for a changed baseline);
   `ui-check frame --cache <dir>` prints each size; never type a width or height for a compare. pixel-qa runs
   `ui-coverage check` and fixes nothing: its frame-size, frame-baseline and frame-source-stale problems fail the gate first.
   When Figma cannot be read (no token, a network error, a 403 or 429), the builder compares against the cached frame and writes
   `frame size from the cache pulled <date>` in the report (the date `ui-check frame` prints); pixel-qa runs
   `ui-coverage check --frames-cached`. A mobile frame, when given, is a
   second frame of the same state (`figma` as a list) and is compared at its own size; every other width gets no pixel compare,
   only the responsive checks and a UX look. `ui-coverage conditions` records the owner's viewing
   conditions once per project. Every frame, hidden UI, controls, states, locales. Pixel work goes in small parts, one per screen section,
   each with its own Figma frame. A part owns a set of files and its states are what its section renders, not a count of
   screens.
1. **Pull once** (builder). With a token: `figma-pull --bulk --file KEY --node ID` (frames and component variants; cache
   `~/.cache/figma/KEY/ID/`, `:` becomes `-`); `figma-refresh` first asks the file version (one cheap call); it downloads only when the file changed (the skip holds only for
   one frame or component cached in its own folder at the same scale), into a temp folder: it reports which baselines differ and
   writes nothing, so re-pull a changed one with `figma-pull --refresh`. No token: a Figma export with
   `figma-pull --from-export DIR`, or MCP `get_metadata` + `get_variable_defs` + `get_screenshot` saved into the same layout
   (`baseline.png`, `spec.json` with x/y/w/h relative to the root, `meta.json` {scale,width,height}, with no `version`, so a refresh of it always downloads).
2. **State gallery** (builder: the first part sets it up, each part adds its states, pixel-qa's full run uses it; any job with more than a few states): every Figma state at its own URL with Figma's sample data, a frozen
   clock and a ready marker, behind a development flag that a product test proves does not ship (the gallery and its test live in
   the product). On MUI the capture build only uses the **MUI capture preset**: transitions off through the theme helper (with
   CssBaseline), ripple off, fonts awaited, clock frozen. `ui-check first-paint` runs without the preset: transitions are part of
   what it checks.
3. **Calibration** (builder, in the first part of a surface) before later parts start: compare one state, fix the harness's false positives in the map (`map.json`, skips),
   then `ui-check figma-diff` lists parts and texts missing from Figma or the build.
4. **Design-system-first step** (builder, in the first part; design-system project): list the components the frames use; compare each variant (one story or
   gallery state per variant) with its Figma variant from `figma-pull --bulk`; fix every difference in the theme or the shared
   component, never per screen. Then the screen baseline.
5. **Baseline** (pixel-qa): `ui-check run --matrix M --base-url U --out <ref>` on the base tip. Its table (per state: pixels, rows, known causes) is in pixel-qa's report and `<ref>`
   is the `--no-worse` reference of its full run. Shared root causes found there (fonts, rasteriser, a design-system component)
   go in its report to the boss as their own first part.
6. **Implement** (builder) with tokens (Code Connect and MUI theme tokens over hard-coded values); stable selectors (`data-testid`) on
   mapped elements; interactive states from the frame (see the standard). `get_design_context` once per node, only if unclear. Build from numbers: read `ui-check frame --cache <dir>` before the first build.
7. **Compare loop** (builder, its section) and **full run** (pixel-qa, the whole screen). Builder: after each fix, run
   `ui-check compare --url <state url> --cache <dir> --map <map> --root <root>` (add `--strict` when the matrix has `rule: strict`)
   on each frame of its section (seconds) and read its element rows, until it passes. Fix only the failing rows, every root
   cause once: causes in different elements or states may share a fix; a shared cause (font, theme, a design-system component;
   a wrong font moves everything) comes first. No round limit: repeat until every state of the section passes the rule in force (0
   element rows outside accepted ones, and the pixel rule: 0.5% default or strict). **Plateau** (`PLATEAU`: no gain in 2 fixes):
   change approach (`dev-debug` on that state; font files, hinting, subpixel layout, image sources; `ui-check attribute` for
   strict leftovers), keep working on other states, never lower the bar (`--max-diff`, the rule, the matrix), never mark it
   passed. Only a proven renderer-level cause is an open item with evidence; stop early only for a blocker outside the code
   (missing font or asset, unclear design), then ask. A Sonnet `dev-pixel` also hands a state still at PLATEAU after one change of
   approach to an Opus run (`agents/dev-pixel.md`). Text 1px high at some size/line-height pairs: shared `descent-override` and
   font smoothing, never per-element nudges (standard: "Text baseline and smoothing"). Exit 0 pass, 1 fail, 2 setup error (fix the
   setup, do not retry blindly).
   pixel-qa: one full run through `ui-proof record`: `ui-check run --matrix <M> --base-url <U> --no-worse <ref> --self-test`
   (add `--strict` when the matrix has `rule: strict`) over every state, width and locale; the recorder refuses `--reuse` and
   `--settle ready`, so the gate renders every state with the full settle. Never `--jobs 1` unless the self-test's
   `nondeterministic` finding names that state. A re-run that is not the gate adds `--prev <last round> --reuse <last round>
   --settle ready --compare-jobs 4` (the first has no `--reuse`): a `reuse:` line naming `reads random values with no self-test
   proof` adds `--random-proof` once (it implies `--self-test`), so those states may reuse from the next run; a state with no
   ready marker keeps the 1.5 s wait under `--settle ready`, so each gallery state has a `ready` selector. Every run prints
   identical / better / worse against `<ref>`, and the per-state table shows each change. pixel-qa fixes nothing: a failing row
   goes in its report.
8. **Responsive.** Builder, for its section at every matrix width: `responsive --url URL --widths <defaults>,<frame widths>` for a
   single page; fix findings per `responsive-ui`. Tables: `columns --url URL --table SEL`. pixel-qa, for the whole screen: the
   matrix widths run inside its full `run`, and `responsive` on each state URL.
9. **Accepted differences**: one row each with a reason (`ui-coverage` `lib/accepted.mjs` requires one) and a diagnostic proof
   (a diagnostic state), plus a "settled, do not report again" list for the owner. No owner approval during the work: the final
   report lists every accepted difference with its reason, and the owner checks them when the work is done.

pixel-qa is one independent final whole-screen verdict per finished screen: the boss starts it once the screen's last section is
built, outside the layers, on the rebased tree (same matrix, URL, widths); it does not hold a land. It writes the review page
(`ui-proof review-page`) and only its PASS counts (`ui-proof check` records it). A pixel-qa failure goes in its report to the boss, who
decides: a fix is a new layer-1 part.

## UI brief template (the lead fills every field)

- Spec path; skills to load (named: a project copy of `dev-pixel` shadows its preloads); worktree and port (dev URL); the section's Figma URL + node and the ui-check cache; reference app; states file;
  matrix (`MATRIX: <path>`).
- A per-node target table for the section (node, selector, "Now" px).
- Acceptance numbers: "N frames, X px, R rows" for the section's frames, from their `compare` PASS lines.
- Every state of the section, failure paths included (script fails, long list, forced colours, no script).
- The owner's words verbatim; owner decisions that bind the lane; the file scope; the hand-over note path.
- Shared-machine rules: other lanes' ports, kill only your own processes.
- Token check (design-system project): a raw colour, px size or font value in `sx`, `styled` or an inline style where a theme
  token exists is a failing row naming the token; an exception needs a reason.
- Report format: verdict, each frame's last `compare` result and `report.md` path, open items with evidence.
- The owner gets a live page: the review page of pixel-qa's final gate, in its report.

Done-gate, builder: the last `compare` PASS on each frame of its section and its section's responsive checks (or open items with
proven causes). The screen's final whole-screen verdict is pixel-qa's: the full run PASS on the rebased tree with its review page path,
commands and verdict lines quoted.
