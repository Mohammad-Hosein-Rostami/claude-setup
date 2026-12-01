---
name: ui-quality-pass
description: Use when any UI component, page, screen, step or dialog is about to be called done or fixed, small tweaks and subagent work included; a builder runs it on its own section, the final gate (`pixel-qa` for a Figma screen, tess for other UI) on the whole screen - the pass over tokens, semantics, keyboard, contrast, responsive, copy.
---

Runs with no switch before saying a UI piece is done, at the depth the check plan asks (`ui-proof plan`, `standards/ui-checks.md`):
render, visual and pixel: builders (`dev-ui`, `dev-pixel`) run items 1-8 on their own section while they build, and the whole-screen items (9, and 3 and 5 on the whole screen) are the final gate's; same (no visual change) runs it as a review and lists its findings as
`follow-up:` lines, since a fix would change the renders; none (only tests, docs pages or dev config) needs no pass.

Rules: F7-F9, U1-U12 (`rules/ui.md`; examples in `standards/ui-a11y.md`). Build-time detail lives in `accessibility-build`, `responsive-ui`, `async-ui-states`, `forms-validation`.

1. Tokens only: no raw hex or px; check light and dark (U1). Match the project's design system names.
2. Semantics: native elements first; ARIA only when none exists; every input labelled; icon buttons named (U4, U8, F9).
3. Keyboard: tab through your section with no mouse (the final gate tabs through the whole screen). Focus is visible, order is logical, no trap, Esc closes overlays (U5).
4. Contrast: text 4.5:1, large text and UI parts 3:1; state is not shown by colour alone (U3, U9).
5. Responsive: check your section at every width (see `responsive-ui`; the final gate runs `ui-check responsive` on the whole screen); targets 44px preferred on touch (U2, U6). Built from a Figma frame: run `figma-pixel-perfect` first.
6. Motion: honour `prefers-reduced-motion` (U9).
7. Async states: loading, empty with next step, error with retry, success (F7, F8, U11). Destructive actions confirm or undo (U10). Cold-load each entry URL per user state with a slow session response: loader, then the one right screen, no other screen in between (`async-ui-states` 7-8).
8. Copy: plain sentence case, no placeholder text (U12).
9. Final gate: run axe (or the project's a11y test) and use `ui-check responsive` for breakpoints (reports, not screenshots) if Playwright is available; otherwise state "not run".

Done-gate, builder: items 1-8 on your section each marked pass or a fix commit.

Done-gate, screen (the final gate): tab-through, axe result or "not run" stated, `ui-check responsive`, and `ui-coverage check` exits 0 (paste the summary) for multi-component or multi-locale work; dev-only mocks/showcases proven absent from the production build (build, grep the output, quote it); every item 1-8 marked pass or a fix commit.

Typical misses: raw hex/px, `div` with `onClick`, missing loading/empty/error states, `new Date(string)`, `100vh` on mobile, overflow at 320 px, console errors, a wrong screen shown for a moment before a redirect.
