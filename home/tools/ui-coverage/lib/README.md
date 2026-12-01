# home/tools/ui-coverage/lib

The parts of `ui-coverage`. `../ui-coverage.mjs` is the command; `../README.md` has the commands and the matrix format.
A matrix says which surfaces x locales x widths x states must be checked. These modules build it, check it and report.

- `shape.mjs`: checks the layout of `matrix.json` by hand (no schema library); returns problems and never throws.
- `states.mjs`: the one list of default states for each kind of control (hover, open, error, ...).
- `cells.mjs`: the set of cells the matrix demands, expanding it into `todo` cells, and merging `ui-check` results into it.
- `frames.mjs`: the Figma frame inventory of `check` (frames file, unmapped and missing frames, compare records), the size checks against the frames file (`frame-source-stale`; `frame-size`: a matrix width that differs from Figma, a frame width missing from `widths`, or a frame with no usable size in Figma; `frame-baseline`: a cached baseline that is missing, unusable or of another size; each for frames and for the component-set variants the matrix maps), and the `frames:` and `frame sizes:` report lines.
- `accepted.mjs`: which failing compare cells an `accepted` entry covers when it has a reason and the final gate's "yes" verdict, and the entries `ui-check attribute` classes pixels with.
- `reuse.mjs`: checks the `mountedAt` line of each control (present, valid, in the file, not shared); the final gate judges whether the line places the component.
- `verdicts.mjs`: the final gate's verdict rows (`verdicts` in the matrix): the `reason:` rows, and the `no-verdict` and `verdict-no` problems every row without a "yes" gets.
- `check.mjs`: the `check` command's logic: validate, merge results, list every reason the matrix is not done.
- `group.mjs`: groups failing cells by kind and cause, so many failures print as a few groups.
- `report.mjs`: the text `check` prints.
- `init.mjs`: writes the skeleton of a new matrix with TODO placeholders.
- `scaffold.mjs`: builds the skeleton of a `ui-check batch --states` file from a matrix.

## Test

From the repo root:

    node --test tests/ui-coverage*.test.mjs

## Watch out for

- A fresh matrix from `init.mjs` fails `check` on purpose until every TODO is replaced.
- Widths are normalised in `cells.mjs`; use its `normalizeWidth` rather than comparing raw strings.
