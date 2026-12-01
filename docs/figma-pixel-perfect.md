# Figma to code, pixel-exact and responsive

Goal: exact at each Figma frame size, valid by invariants at every width in between, with few MCP calls and no
screenshots in the model's context. Skill: `figma-pixel-perfect`. Rules and tolerances: `home/standards/figma.md`.
Tool: `home/tools/ui-check/` (README beside it). Agent for the build and the section compare loop: `dev-pixel` (one screen section per
part); one independent final whole-screen verdict per finished screen, on the rebased tree: `pixel-qa` (read-only, only its PASS
counts; the boss starts it once the screen's last section is built, outside the layers; it does not hold a land).

When this path runs: the check plan (`node ~/.claude/tools/ui-proof/ui-proof.mjs plan`, rules in `home/standards/ui-checks.md`) is
pixel when the request has a design word or Figma link, or a look change reaches a screen with a Figma frame. Pixel work goes
in small parts, one per screen section (a header, a list, a form), each with its own Figma frame. Every step below still runs, with
no switch and no waiver: the section ones by `dev-pixel` while it builds, the full ones by `pixel-qa` at the end; nothing in the
plan makes this path lighter. Changes with no design take the
plan's other depths (none, same, render, visual), described in that file.

Commands assume bash (Git Bash on Windows, which Claude Code's Bash tool uses). In PowerShell use `$env:FIGMA_TOKEN='...'`,
`node "$HOME\.claude\tools\ui-check\cli.mjs"` and `$HOME\.cache\figma\...` for `--cache`.

    UI="node ~/.claude/tools/ui-check/cli.mjs"

## 1. Pull the baseline (once per frame)
    export FIGMA_TOKEN=...            # not needed on macOS with the figma-token keychain item (docs/setup.md); never echo it
    $UI figma-pull --file <fileKey> --node 12:34 --scale 1

Cache: `~/.cache/figma/<fileKey>/12-34/` (colon becomes dash)
- `baseline.png`: Figma export at the scale, exact bounds (`use_absolute_bounds=true`).
- `spec.json`: root plus a flat node list; `x y w h` relative to the root; text style (fontSize, fontWeight,
  lineHeightPx, letterSpacing px, colour); box style (background, radius, padding, `gap`, `figmaItemSpacing`,
  `derivedGaps`, layoutMode). `gap` is derived from sibling coordinates, not trusted from Figma.
- `meta.json`: `{ fileKey, nodeId, scale, width, height, fetchedAt, version }` (`version` is the Figma file version, written by `figma-pull` from Figma's API, `--bulk` too; a `--from-export` copy and a hand-written copy have none, so a refresh of them always downloads).

Re-running skips the fetch; add `--refresh` after the design changes.
`figma-refresh` first asks the file version (one cheap call). It skips the download only for one frame or component cached in
its own folder at the same scale, when every cached `meta.json` has that version; otherwise it downloads into a temp folder. It
reports which baselines differ and writes nothing: re-pull a changed one with `figma-pull --refresh`.

No token: MCP fallback. Call `get_metadata` (geometry), `get_variable_defs` (tokens) and `get_screenshot` (save as
`baseline.png`), then write `spec.json` and `meta.json` in the same shape (see `home/tools/ui-check/test/fixtures/frame.json`
for the Figma node shape `spec.json` is flattened from, and `flattenSpec` in `lib/spec.mjs`).

## 2. Implement
`get_design_context` once per node only when structure is unclear. Map values to Code Connect components and MUI
theme tokens. Add stable selectors (`data-testid`) to the elements you want checked.
Never use pixels cut from the Figma baseline, a screenshot or a crop as an asset (image, icon, mask or background): icons come
from the design system's icon set by the Figma component's name, else Figma's SVG export of the node; images from the product's
own source or Figma's export at 2x (`$UI figma-pull --file <fileKey> --node <id> --scale 2`).

## 3. map.json
Keys are node ids from `spec.json`; values are CSS selectors (the root may be mapped too). Only mapped nodes are
checked, and only props present in the spec.

    { "12:34": "[data-testid=card]",
      "12:35": "[data-testid=card-title]",
      "12:40": "[data-testid=card-action]" }

## 4. Compare
    $UI compare --url http://localhost:4200/page --root "[data-testid=card]" \
        --cache ~/.cache/figma/<fileKey>/12-34 --map map.json --project .

The viewport is set to the frame size and the device scale factor to the scale. Each frame is compared at its own size, read from Figma at every job start (`figma-frames`,
then `ui-coverage expand`; `ui-coverage check` is `pixel-qa`'s gate; the skill's step 0), never typed; a mobile frame is a second frame of the same state.
Every other width gets no pixel compare, only the responsive checks in section 6 and a UX look. The page is frozen (fonts ready,
images loaded, animations off, caret hidden, reduced motion). Two gates, both must pass:
- Element gate: box vs root +-1px, font-size, weight, line-height, letter-spacing, colour, background, radius,
  padding, gap (tolerances in `standards/figma.md`).
- Pixel gate: odiff, threshold 0.1, anti-aliasing ignored, fails above `--max-diff` (% of pixels, default 0.5).
  A size mismatch is reported first, then both images are padded and diffed anyway.

Output in `<cache>/runs/<timestamp>/` (or `--out`): `report.md` (<= 40 lines: verdict, diff %, diff region,
failing `element | prop | is | should | delta`), `report.json`, `actual.png`, `diff.png`.
Exit 0 pass, 1 fail, 2 setup error.

## 5. Fix loop and full run
`dev-pixel`, for its section: after each fix, run `compare` (section 4) on each frame of the section (seconds) and read its element
rows, until it passes. Fix only the failing rows, every root cause once: causes in different elements or states may share a fix; a
shared cause (font, theme, a design-system component) comes first (fonts first, then layout, then tokens). There is no round
limit: the loop runs until every check of the section passes. A fix that changes nothing means a wrong diagnosis, so change
approach rather than repeat it. The loop stops early only when something outside the code blocks it (a missing font or asset,
an unclear design); the agent then asks. Never raise `--max-diff` to pass. The false-positive list is in `standards/figma.md`.

`pixel-qa`, for the whole screen: a reference run on the base tip, then one full run through `ui-proof record`:
`$UI run --matrix <M> --base-url <U> --no-worse <reference run> --self-test` over every state, width and locale. A re-run that is
not the gate adds `--prev <last round> --reuse <last round> --settle ready --compare-jobs 4` (the first has no `--reuse`; reuse
skips the states whose inputs did not change). `pixel-qa` fixes nothing: a failing state goes in its report to the boss, and a fix
is a new part.

## 6. Responsive
`dev-pixel` runs it for its section at every matrix width; `pixel-qa` runs `responsive` on each state URL for the whole screen,
and the matrix widths run inside its full `run`.

    $UI responsive --url http://localhost:4200/page --widths 320,360,390,768,1024,1280,1440,1920,<frame widths>
    $UI columns --url http://localhost:4200/page --table "[data-testid=orders-table]"

Per width: no horizontal scroll, nothing outside the viewport, no clipped text (`scrollWidth > clientWidth`
without ellipsis), tap targets >= 24x24 (WCAG 2.5.8; inline links exempt), text >= 12px under 768. Screenshots
`w<width>.png` stay on disk. `columns` checks body cells against header cells (left <= 1px, width <= 2px).
For a matrix, take the widths from `$UI breakpoints --url <url>` (its `widths:` line: both edges of each layout regime, 320 and 1920).

## Delegating
Give the `dev-pixel` agent one screen section: the build and the compare loop (it runs until the section's frames pass and checks
the section at every width). Once the screen's last section is built, the boss, not `dev-pixel`, gives the `pixel-qa` agent the
URL, root, cache dir, map and project for the final gate. The gate renders every state with the full settle and never reuses a round: `ui-proof record`
refuses `--reuse` and `--settle ready`. `pixel-qa` never fixes; it returns <= 20 lines and the report path. Its failure goes to the boss in that report; a fix is a new
layer-1 part.
