# ui-coverage

Checks that every surface, state, locale and width of a UI task's coverage matrix is passed or excused with a reason.

Checks the coverage matrix of a UI task: every surface x state x locale x width must be `pass`, or `na` / `deferred`
with a reason (with `localeChecks: "rules"` the later locales demand fewer cells, see `matrix.json`). Done = `check` exits 0. Node 22, no dependencies. Skill: `skills/ui-coverage/SKILL.md`.

Run: `node ~/.claude/tools/ui-coverage/ui-coverage.mjs <command>`

| Command | What it does |
| ------- | ------------ |
| `init <matrix> --locales en:ltr,fa:rtl --widths 320,768,1280 --surfaces login,signup [--frames frames.json] [--rule strict] [--breakpoints 600,900,1200,1536|none] [--schemes light,dark] [--locale-checks rules|full] [--locale-widths 320,1440]` | Widths: the `--widths` (optional with `--frames`), every frame width, and each breakpoint -1 and +0; `--frames` needs `--breakpoints`, with no default: pass the theme's breakpoints (`ui-check breakpoints --url <U>` prints them) or `--breakpoints none`, else exit 2 `--frames needs --breakpoints: pass the theme's breakpoints (ui-check breakpoints --url <U> prints them) or --breakpoints none`. `--breakpoints none` means a layout with one regime: the matrix gets no `breakpoints` key. Only the exact word `none` works; `none,600` is exit 2. `--rule strict` (the owner said exact, pixel perfect or پیکسل) writes `rule: strict`. With `--frames` (a file from `ui-check figma-frames`; exit 2 if unreadable) adds the `figma` section and every frame with `cells: []`; without it prints `no Figma source: frame inventory off`. Writes a valid skeleton: the surfaces (kind `screen`, `controls: []`, source `TODO`), `TODO` placeholders in `searched` and `deliverable`, and a `todo` cell per surface x locale x width. `check` rejects it with `todo` problems only. Refuses to overwrite an existing file (exit 2). `--locale-checks rules` writes `localeChecks`, `localeWidths` and `localeWidthsReason` (`owner 2026-11-30: other languages are checked by rules and cheap checks, not a full run per language`); `--locale-widths` (only with `rules`, else exit 2 `--locale-widths needs --locale-checks rules`; each width must be a matrix width) sets `localeWidths`, default the narrowest width and every frame width (no frames: the narrowest and the widest). `init` keeps a given `--locale-widths` list as it is; a later `expand` adds each frame width of the frames file to it. Another `--locale-checks` value is exit 2. No flag or `full`: none of the three keys is written (every cell is demanded). |
| `init <new matrix> --from <old matrix>` | Starts the matrix of a new task from an earlier one. Copies `locales`, `widths`, `stateWidths`, `stateWidthsReason`, `rule`, `breakpoints`, `schemes`, `localeChecks`, `localeWidths`, `localeWidthsReason`, `surfaces` (with their controls), `figma` and `frames` (with their cell mapping). `figma.framesFile` and `root` are rebased from the old matrix's folder to the new one's; when the old matrix has no `root` and the folders differ, `root` points back at the old folder, so `mountedAt` paths name the same files. `searched` and `deliverable` get the `TODO` placeholders a plain `init` writes. `cells`, `accepted`, `settled` and `verdicts` are not copied (the final gate judges the new job again); a `todo` cell is added for every demanded cell, as `expand` does. When the new matrix's folder has no `states.json` and the old one has, copies it there with each string `steps` path and each `figma.map` path rebased, and prints `<new states.json>: copied from <old states.json>, steps and figma.map paths rebased`; an existing `states.json` is never overwritten. Prints `<new>: copied from <old>: <n> surfaces; re-run the searches (searched) and re-accept differences; frame sizes come from Figma: re-read <framesFile> (<source> --out <framesFile>), then run ui-coverage expand; check fails until then` (the frame part only when the matrix has a `figma` section; `<source>` is the frames file's own `source` command, or the literal `<source>` when it cannot be read): a frame's size is read from Figma on every job, so the frames file is re-read, `expand` takes the new sizes, and `check` fails (`frame-source-stale`, `frame-size`, `frame-baseline`) until then. Exit 2: with any of `--locales`, `--widths`, `--surfaces`, `--frames`, `--rule`, `--breakpoints`, `--schemes`, `--locale-checks`, `--locale-widths` (`--from` copies them; edit the new matrix to change a copied value); `--from` a missing file (`--from <p>: no such matrix file`); `--from` the new matrix's own path; an old matrix with a broken structure (`--from <p> is not a sound matrix: ...`); an old `states.json` that is not a states file (nothing is written); a new matrix that already exists. |
| `expand <matrix> [--out F]` | Adds a `todo` cell for every surface x state x locale that is missing (`rest` also per width; with `localeChecks: "rules"` only the cells that matrix demands). Also appends the frames of `figma.framesFile` that the matrix lacks (as `cells: []`; exit 1 with `[frame-source]` when the file cannot be read). A listed frame whose width differs from the frames file's takes that width, printing `frame <node>: width <old> -> <new>`. Each frame width of the frames file is added to `widths` (ascending, unique), and, with `localeChecks: "rules"`, to `localeWidths` too, so a new or resized frame gets the later-locale cells at its own width; `stateWidths` is never changed. It never removes a frame or a width, and existing cells stay: the new width's cells are added as `todo`, so a resized frame's cells have no compare record at the new width (`no-compare`) until a run. Idempotent; writes the matrix in place. Exit 1 (file untouched) when the matrix structure is broken. |
| `scaffold <matrix> [--out states.json]` | Writes a `ui-check batch --states` skeleton: one entry `{surface, state, locale, widths, url:"", steps:[]}` per surface x state x locale that still has a cell that is not `pass`, `na` or `deferred` (its open widths grouped in `widths`), and `defaults: {}` for you to fill. When the matrix maps a frame to the entry (same surface, state, locale, at one of its open widths) the entry gets every such frame: `figma: {file, node}` for one, a list `[{file, node}, ...]` in the matrix's frame order for several. The names come from the matrix, so batch records match the cells by construction. An existing `--out` keeps all its entries and `defaults` (matched on surface + state + locale) and only gets the missing entries. With `localeChecks: "rules"` a new entry of a locale after the first gets `audit: "locale"` (`ui-check` then skips that state's focus walks); entries already in the file are kept as they are. Default `--out`: `states.json` in the current directory. Exit 1 (nothing written) for a broken matrix, 2 for a bad flag or an unreadable states file. Flow: expand, scaffold, fill `url` and `steps`, `ui-check batch`, check. |
| `states` | Prints the default states per control class (the single list, `lib/states.mjs`). |
| `conditions [--project DIR] [--zoom 100 --pixel-ratio 2 --theme light\|dark --data TEXT [--rtl fa,ar] [--schemes light,dark]]` | Records the owner's own viewing conditions once per project (zoom, pixel ratio, theme, data) and what the project has (its rtl locales, its colour schemes) in `~/.claude/state/ui-coverage/conditions/<project>-<hash>.json` (`UI_COVERAGE_STATE_DIR` overrides the folder; the project is the git top-level of `--project`, default the current folder). Without value flags it prints them. `check` demands the project's rtl locales and dark scheme from the matrix (below); `ui-check run` stores the conditions in every record and its ledger. |
| `check <matrix> [--results F]... [--verbose] [--frames-cached]` | Validates, merges result records, prints the summary, exits 0 (complete) or 1 (problems, naming each uncovered or failing cell). Never writes. Exit 2: bad flag, unreadable or invalid JSON. `--verbose` lists every problem instead of the groups. `--frames-cached` counts a saved frames file as read: the age rule is off, the size and baseline rules still apply (see Frame sizes below); use it only when Figma cannot be read, and name the copy and its read time in the report. |

## matrix.json
```
{ locales:[{tag,dir:"ltr|rtl"}],      // the first locale is the base locale
  widths:[n], stateWidths?:[n], stateWidthsReason?,   // stateWidths: subset of widths, narrows control states only
  localeChecks?:"full|rules", localeWidths?:[n], localeWidthsReason?,   // opt-in; absent = full; rules: see State ids below
  root?:"<dir relative to the matrix file>",     // where mountedAt paths resolve from (default: the matrix file's directory)
  searched:{backend:[str], siblings:[str], reference:[str]}, deliverable:{reviewUrl, mockExcluded},
  surfaces:[{ id, kind:"screen|email|server-page|pdf|notification|other", source,
    controls:[{ id, class, component:"<path>"|{new:"<reason>"}, mountedAt:"<file>:<line>", states:[str], reference:"<path>|none: <reason>",
                dropped?:{ "<state>":"<reason>" } }] | "none: <reason>" }],
  cells:[{ surface, state:"<control>:<state>"|"rest", locale, width, status:"pass|fail|na|deferred|todo", evidence, reason }],
  verdicts?:{ by:"pixel-qa|tess", rows:{ "<row key>":"yes|no" } } }   // written only by the final gate: see Verdicts
```
- State ids: `rest` and `<controlId>:<state>`. EVERY state is demanded at every width of `widths` for every locale (except under `localeChecks: "rules"`, below), so each
  cell has a positive-integer `width`. `stateWidths` narrows control states only (`rest` keeps every width) and needs
  `stateWidthsReason`; the reason is printed in the summary.
- `localeChecks: "rules"`: the base locale (the first in `locales`) demands every cell as above. Each later locale demands
  only `rest` at `localeWidths`, and of each control only its text states (`open`, `option-hover`, `selected`, `error`,
  `filled`, `success`, `loading`, `empty`, `shown`; every state of class `other`) at `localeWidths` within `stateWidths`
  when `stateWidths` is set (none shared: the first `stateWidths` width). Paint states (hover, focus, active, disabled,
  checked...) are checked in the base locale only; the later locales are built to the written language rules (`i18n-build`
  skill). `localeWidths` is a non-empty subset of `widths` and needs `localeWidthsReason` (printed in the
  summary). Setting `localeChecks` on a matrix that already has cells turns the later locales' paint-state cells into
  `unknown-cell` problems: delete them (`expand` never removes cells).
- `class` is required: a known class or `other` (then `states` must be listed). Run `ui-coverage.mjs states` for the
  classes and their default states; a default state must be in `states` or in `dropped` with a reason. A misspelled class is a
  schema error naming the control.
- Reuse needs a mount line and the final gate's verdict: every control with a `component` path needs `mountedAt`
  (`<file>:<line>`: the line that instantiates or places this control). `check` reads that file and fails with
  `unproven-reuse` when `mountedAt` is missing or not `<file>:<line>`, or the file or the line does not exist. A valid mount
  gets the verdict row `reuse: <surface id> <control id>`: does that line place the component? `check` does not look for the
  component's name near the line; a `componentMarker` left in an older matrix is allowed and not read. A `{new}` control needs
  `mountedAt` too (`unproven-mount`) and gets no `reuse:` row: its reason is a `reason:` row. Two controls may not share one
  `file:line` (`duplicate-mount`). Paths resolve from the matrix file's directory, or from `root`.
- Reference is proven: `reference: "none: <reason>"` is accepted only when `searched.reference` lists at least one search
  command with its hit count; otherwise `unproven-reference`.
- Reasons (`na`, `deferred`, `{new:}`, `none:`, `dropped`, `stateWidthsReason`, `localeWidthsReason`, `frames[].notBuilt`) and
  `deliverable.mockExcluded` need non-blank text (after the `none:` prefix), and each distinct reason text gets a `reason:`
  verdict row: whether it is a real reason is the final gate's verdict. Widths are positive integers; anything else is a schema error (a bad record width is `bad-result`).
  `widths` and `stateWidths` list each width once: a repeat is a `shape` problem `duplicate width in <key>`, because it would demand one cell twice and `ui-check` exits 2 on a repeated width.
- Evidence of a `pass` cell is a http(s) or file URL, or an existing file (a relative path resolves from the matrix file's
  directory). `deliverable.reviewUrl` is a URL or an existing path.
- A `na` cell in a non-base locale is allowed only when the same surface, state and width is `na` in the base locale;
  otherwise it must be `pass` or `deferred` with a reason.

## Figma frames (optional)
Without these keys nothing changes. With them, every frame of the design must be accounted for:
```
  figma:{file:"<Figma file key>", framesFile:"<path relative to the matrix>"},   // file written by `ui-check figma-frames`; present = inventory rules on
  frames:[{node:"12:40", name, width, cells:[{surface,state,locale}]} | {node, name, width, notBuilt:"<reason>"}]
```
Node ids are compared in the API form: `12-40` (URL form) and `12:40` are one frame. A frame's cell has the frame's `width`, so the matrix `widths` must contain it. `frames` is the only place a cell gets a Figma node. A matrix frame may also name a component-set variant from the framesFile's `variants` (a control state such as hover or disabled): `expand` never adds one, so you map it by hand; it gets `frame-size` and `frame-baseline` like a frame and is never `frame-missing`. Problems: `frame-source` (framesFile unreadable, not a frames file, listing no frame, or naming a different Figma file than `figma.file`), `frame-source-stale` (the framesFile has no `fetchedAt`, an unreadable one, or one more than 24 hours old: `figma.framesFile <path> was read from Figma <YYYY-MM-DD HH:MM>Z | never: re-read it (<source> --out <path>), then run ui-coverage expand; if Figma cannot be read, run check with --frames-cached and name the copy in the report`), `frame-size` (`frame <node> "<name>" is <W> px wide in Figma (read <date>) but <w> in the matrix: run ui-coverage expand`, or, for a frame with cells, `frame <node> width <W> is not in widths: run ui-coverage expand`; for a mapped variant the fix in both is `set its matrix width to <W> and add <W> to widths by hand (expand reads no variants)` instead of `run ui-coverage expand`; and for a frame Figma gave no usable width or height (missing, not a finite number, or not above 0): `frame <node> "<name>" has no usable size in Figma (width <W|none>, height <H|none>; read <date>): re-read the frames file (<source> --out <path>); if it stays unknown, give the node a size in Figma`), `frame-baseline` (for a frame or variant with cells whose framesFile entry has a `cache` key: `frame <node> has no cached baseline: run ui-check figma-pull --file <file> --node <node>`, or `frame <node> baseline cannot be used (<cacheProblem>): run ui-check figma-pull --file <file> --node <node> --refresh, then re-read the frames file` when `figma-frames` found the cached files unreadable or not agreeing on a size (`figma-pull` skips a complete folder without `--refresh`), or `frame <node> baseline is <w>x<h> (pulled <date>) but Figma is <W>x<H>: run ui-check figma-pull --file <file> --node <node> --refresh, then re-read the frames file`; a frame with no usable Figma size gets `frame-size` instead of the size message; a framesFile from an older `figma-frames` has no `cache` key and gets no `frame-baseline`, only `frame-source-stale`), `frame-missing` (a frame in the framesFile that `frames` lacks: run `expand`, then map it or mark it `notBuilt`), `frame-unmapped` (no cells and no `notBuilt` reason), `frame-cell` (the frame maps to a cell the matrix does not demand; the message says what to change), `no-compare` (a mapped cell has no `ui-check batch` record with `part: "compare"`: a pass from another probe does not count), `figma-section-missing` (compare records in the results but no `figma` section). A frame listed twice, or with both non-empty `cells` and `notBuilt`, is a `shape` problem. The three frame-size codes run only when the framesFile itself is sound (no `frame-source` problem).

Frame sizes: at the start of every job, re-read the framesFile from Figma with `ui-check figma-frames` (one nodes call per `--node`; its `source` line is the exact command), then run `ui-coverage expand`, then re-pull each baseline a `stale baseline` line names. `expand` updates only the widths of `frames`: a variant you mapped whose Figma width changed gets its new width in the matrix and in `widths` by hand, as its `frame-size` message says. The owner's rule (2026-11-30): "you must check the figma frame size every time yourself and pixel perfect at that size". `check` fails until the matrix and the cached baselines have the sizes of that read. A framesFile read more than 24 hours ago is `frame-source-stale` (exactly 24 hours still counts as fresh). Only when Figma cannot be read, run `check --frames-cached`: a saved framesFile counts, the age rule is off, the size and baseline rules still apply, and the report names the copy and its read time. `check` stays offline: it reads the framesFile and never calls Figma.

### Accepting a difference from Figma
A failing compare is closed only by an `accepted` entry with a written reason and the final gate's "yes" verdict, never by the session's own ledger. No owner
approval is needed during the work (owner decision, 2026-11-24): the owner checks every accepted difference and its reason when
the work is done, so the agent's final report lists each one (the `accepted differences` section below).
```
  accepted:[{ node:"12:40", surface, state, locale,
              findings:[{check:"element", element:"a.extra-link"} | {check:"pixel", maxPercent:0.8}],
              reason:"<why the difference is accepted>" }]
```
A cell is accepted when every failing record of it has `part: "compare"` (a hand-set fail or a responsive fail is never accepted) and every finding is covered by one entry for the same frame node and cell: an `element` finding by the same `element`, a `pixel` finding by a `percent` not above `maxPercent` (a pixel finding without a number, such as a size mismatch, is never covered; an `error` finding cannot be accepted). An entry naming a frame or cell that `frames` do not map is an `accepted-node` problem.
Every entry needs `reason:"<why the difference is accepted>"`; a covering entry without one is the `accepted-reason` problem `accepted difference on <cell> (frame <node>) has no reason (...); add the reason or match Figma`, and the cell keeps failing. It also needs a "yes" at its `accepted:` verdict row (see Verdicts); without a verdict the cell keeps failing with `no-verdict`, and with a "no" with `verdict-no`. An `owner` field left in an older matrix is not read.
An accepted cell drops its `fail` problem; the counts line gains `accepted <n>` (and `fail` leaves it out), the report lists `accepted differences (<n>):` with each cell and its reason (paste it into the final report), and the `frames:` line counts the frame under `accepted`.
Line 3 of the report, always: `frames: <p>/<total> compared and passing, <a> accepted, <n> not built` (`total` = matrix frames plus framesFile frames; `p` = frames with cells whose every cell passes with a passing compare record), or `frames: inventory off (...)` without a `figma` section. Paste it into the owner report.
Line 4 of the report, with a `figma` section: `frame sizes: read from Figma <YYYY-MM-DD HH:MM>Z (<framesFile>)`, or `frame sizes: never read from Figma (<framesFile>)` when the file has no read time; with `--frames-cached`: `frame sizes: saved copy read <YYYY-MM-DD HH:MM>Z (Figma not read; name it in the report)` or `frame sizes: saved copy read at an unknown time (Figma not read; name it in the report)`. Paste it into the owner report with the `frames:` line.

## Verdicts (the final gate)
What a script cannot judge, the final gate answers with "yes" or "no": pixel-qa, or tess for non-pixel UI. `check` fails every
row that has no "yes". Pixel limits (`maxPercent`) are unchanged. The answers are the optional matrix key
`verdicts: { by: "pixel-qa" | "tess", rows: { "<row key>": "yes" | "no" } }`. A `by` other than those two, or a value other than
"yes" or "no", is a `shape` problem. Only the final gate writes `verdicts`: a builder never adds or edits it.

| Row key | The gate answers | One row for |
| ------- | ---------------- | ----------- |
| `reason: <text>` | Is this a real reason? | each distinct reason text, covering every place it is written: `na` / `deferred` cells, `component.new`, `dropped` states, `controls: "none: ..."`, `reference: "none: ..."`, `deliverable.mockExcluded`, `stateWidthsReason`, `localeWidthsReason`, `frames[].notBuilt`. A `TODO` placeholder is not a row. |
| `accepted: <node> <surface> <state> <locale>` | Is this difference accepted? | each `accepted` entry that covers a failing compare cell |
| `reuse: <surface id> <control id>` | Does the `mountedAt` line place the component? | each control with a `component` path and a valid `mountedAt` |

A matrix with no reasons, accepted entries or path components needs no verdicts. The problems (exit 1):
- `no-verdict`: `<key>: no verdict yet: <question>; the final gate (pixel-qa, or tess) records "yes" or "no" at verdicts.rows`
- `verdict-no`: `<key>: the final gate's verdict is no: <meaning>`. A "no" stays a failure until the builder fixes the cause: a new
  reason, matching Figma, or using the component.

The gate's loop:
1. Run `ui-coverage check <matrix> --results <run dir>/results.json`.
2. Judge every `no-verdict` row by reading its evidence: the reason and where it is used, the compare crops and numbers, the
   mount line in the file.
3. Record "yes" or "no" for each in `verdicts.rows`, with `by` set to the gate's own name (command below).
4. Run the check once more. Its exit 0 is the gate.

The gate has no edit tool; it records one row per run of this command:
```
node -e 'const fs=require("fs"),[f,k,v,by]=process.argv.slice(1),m=JSON.parse(fs.readFileSync(f,"utf8"));m.verdicts??={by,rows:{}};m.verdicts.by=by;m.verdicts.rows[k]=v;fs.writeFileSync(f,JSON.stringify(m,null,2)+"\n")' <matrix> '<row key>' yes|no pixel-qa|tess
```
Give one of `yes` or `no`, and one of `pixel-qa` or `tess`. A row key that holds a `'` is written `'\''` inside the quotes.

## Results
`--results F` (repeatable): a JSON array (or `{"results":[...]}`) of `{surface,state,locale,width,status:"pass|fail",evidence}`,
the format `ui-check batch` writes to results.json. A record fills exactly the cell with the same surface, state, locale
and width (no fallback: a width-less record fills nothing and is `unmatched-result`). Per cell, a `fail` from any source
(the matrix cell or any record) wins; a declared `na` / `deferred` that meets a fail record is a `fail` and the message
says so; a `pass` record turns `todo`, `na` and `deferred` into `pass` but never clears a `fail`. A stale fail in an old
results file therefore keeps failing: delete or re-run it. A `fail` record from `ui-check batch` carries `part` (`compare` or `responsive`) and its pixel finding a `percent`; a failing compare is judged by the accepted rules below. A record that matches no cell is an `unmatched-result` problem whose message says what to change: a width outside `widths` (`add the design frame width 1440 to widths`; a Figma compare record carries the frame width), an unknown state (`use rest or <control>:<state>; run ui-coverage states`), an unknown surface, or an unknown locale. With `localeChecks: "rules"` a record of a paint state in a later locale is `unmatched-result` (`state "<s>" is not demanded in locale "<l>": ... measure it in <base>`), and one at another width is `... is demanded only at width <list> (localeWidths): measure it there`. Locale tags match exactly, ignoring letter case only: record `FA` fills matrix `fa`, record `fa-IR` does not (add `fa-IR` to `locales`, or record `fa`); two matrix tags that differ only in case are a duplicate.

## check problems (exit 1)
`shape` (broken structure, also `duplicate width in <key>`: `widths` or `stateWidths` lists a width twice), `surface-controls`, `control-component`, `control-states`, `control-reference`,
`unproven-reuse`, `unproven-mount` (both: the mount line is missing, invalid or not in the file), `duplicate-mount`, `no-verdict` and `verdict-no` (a row without the final gate's "yes": Verdicts above), `unproven-reference`, `default-state`, `no-search` (`searched.backend` empty), `deliverable` (reviewUrl or mockExcluded empty),
`missing-cell`, `todo`, `fail`, `no-reason` (na/deferred), `no-evidence` (pass), `cell-status`, `unknown-cell`,
`duplicate-cell`, `bad-result`, `unmatched-result`, `evidence-missing`, `state-widths`, `locale-widths` (`localeChecks "rules"` without a `localeWidthsReason`; a bad `localeChecks` or `localeWidths` is `shape`), `todo` (also a `TODO` placeholder or an empty `controls: []`), `na-locale`, `no-rtl-pass` (an rtl locale exists but a surface has no rtl `pass`), the frame problems above (including `frame-source-stale`, `frame-size` and `frame-baseline`), and `accepted-reason` / `accepted-node`.

Output: the verdict first (`result: PASS`, or `result: FAIL, 268 cells, 8 causes`), the counts line, the `frames:` line and the `frame sizes:` line right after it (with a `figma` section), then `locale checks: rules at <widths>, text states only (<reason>)` right after the state-widths line whenever `localeChecks` is set (PASS included), every `na` /
`deferred` cell with its reason (paste both into the owner report), the hand-set fails (cells with status `fail` in the
matrix and no result record: faults found by eye), then the problems grouped by code and root cause (same check and same
reason text or same finding): a group of one prints as a line, a larger group prints its count and its first three cells.
`--verbose` lists every problem. A failing cell's cause is the findings of its result record, else its `reason`.

## Layout
`ui-coverage.mjs` (CLI: arguments, files, printing), `lib/shape.mjs` (schema rules), `lib/states.mjs` (default states),
`lib/frames.mjs` (Figma frame inventory), `lib/accepted.mjs` (compare differences accepted with a reason and a "yes" verdict), `lib/cells.mjs` (cell set, expand, merge, unmatched-record advice), `lib/scaffold.mjs` (states skeleton), `lib/init.mjs` (matrix skeleton, and the --from copy), `lib/reuse.mjs` (mount-site proof, the reuse verdict row), `lib/verdicts.mjs` (the final gate's verdict rows), `lib/group.mjs` (root-cause grouping), `lib/check.mjs` (the check), `lib/report.mjs` (text). Tests: `tests/ui-coverage*.test.mjs`.

## Run keys (r9-ui-matrix)
```
  rule?: "default" | "strict",          // the pass rule `ui-check run` uses (strict: 0 element rows, leftover pixels only accepted or text anti-aliasing)
  breakpoints?: [600, 900, 1200, 1536],  // theme breakpoints; widths must hold each -1 and +0; `init --frames` needs them (no default)
  schemes?: ["light", "dark"],           // colour schemes the matrix covers (default ["light"])
  settled?: [{ surface, state, locale?, what, owner }]   // the owner's "settled, do not report again" list (shown on the review page)
```
Problems: `frames-missing` (a matrix with a `figma` source and no `frames` inventory: every frame width must be compared),
`breakpoint-widths` (a breakpoint whose -1 or +0 width is not in
`widths`; widths between frames keep the invariant checks of `responsive`), `rtl-locale-missing` and `dark-scheme-missing` (the
project's recorded conditions list an rtl locale or the dark scheme the matrix lacks; without recorded conditions nothing is
demanded). Open point: cells are not keyed by colour scheme, so `schemes` is a declared list; the dark states run as their own
states-file entries with `colorScheme: "dark"`.
