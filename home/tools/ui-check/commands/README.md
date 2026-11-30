# ui-check/commands

- `batch.mjs` - `batch` - many states (locale, direction, colour scheme, opened controls) in one run; writes results.json and summary.md.
- `columns.mjs` - `columns` - check that body cells line up with their header cells in a table.
- `compare.mjs` - `compare` - element gate + pixel gate for one Figma frame vs the running page.
- `figma-frames.mjs` - `figma-frames` - list the frames under some Figma nodes into a frames file for `ui-coverage` (one REST call per node, depth 2); the file records when Figma was read and each frame's cached baseline size, and a `stale baseline` line is printed per frame whose cache is missing or another size.
- `figma-pull.mjs` - `figma-pull` - cache a Figma node's baseline PNG, flattened spec and meta (zero MCP tokens).
- `figma-pull.mjs` `--bulk` / `--from-export` - every frame and component-set variant under a page or section (one nodes call, one images call), or the same from a local export folder (no network): the nodes.json folder or Figma's own PNG export, matched by layer name (`lib/native-export.mjs`).
- `figma-refresh.mjs` - `figma-refresh` - re-fetch the frames under a node into a temp folder and print changed / unchanged / new / gone per frame; never writes the cache. It first asks Figma for the file version and skips the download when a single cached frame or component is at that version and scale.
- `responsive.mjs` - `responsive` - layout invariants at several widths; screenshots go to disk, never to the caller.
- `first-paint.mjs` - `first-paint` - per state, the frames from navigation to settled with scripts held, then fonts held: blank or one neutral loader, then the final screen; no layout shift after the first visible frame.
- `run.mjs` - `run` - one call per UI round: ui-coverage scaffold + batch + ui-coverage check; numbers, failing rows with crops, `--prev`, `--no-worse`, `--same` (is each responsive capture the same render as a base run's), `--reuse` (copies a state from an earlier round when its key and every re-sent GET answer are unchanged; a page that reads the clock or random values, runs a web worker or sets a cookie always renders; build rounds only, `ui-proof record` refuses it), `--self-test` (compare parts captured again), `--step`.
- `figma-diff.mjs` - `figma-diff` - per state with a `figma` part: built parts and texts not in Figma, Figma texts and drawings not built, wording differences; each row classed fix / keep / ask the owner.
- `attribute.mjs` - `attribute` - per compare record, each leftover colour-metric pixel to the topmost Figma node and a class (accepted, text anti-aliasing, flagged text, graphic, other); one row per class per state, crops baseline | actual | diff per cluster; a recount that differs from the record exits 2.
- `breakpoints.mjs` - `breakpoints` - read the `@media` conditions and `matchMedia` queries of one page; prints `breakpoints:`, `widths:` (ready for `--widths`), `unread:` with its items, and `container queries:`.
