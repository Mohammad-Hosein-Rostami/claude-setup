---
name: browser-build
description: Use when building or changing UI - what differs between Chrome, Edge, Firefox and Safari: newer CSS, HTML and JavaScript and their fallbacks, prefixes, scrollbars, viewport units, form controls, media and storage policies; any stack.
---

Tests and checks run in Chrome only; these rules cover what differs in Edge, Firefox and Safari (macOS and iOS). Sources and the dated support table: `~/.claude/standards/browsers.md`.

1. We test in Chrome only (owner, 2026-11-30): Firefox, Safari (macOS and iOS) and Edge get no test run, so build for them from these rules and the support table in `~/.claude/standards/browsers.md`, kept in our setup, never in a project: never read or add a project's browserslist, polyfills or browser data.
2. Full-height layouts use `dvh` or `svh` (Chrome 108, Firefox 101, Safari 15.4); never a bare `100vh` on mobile.
3. Classic scrollbars take layout width (Windows, Firefox, macOS with a mouse): reserve them with `scrollbar-gutter: stable` (Chrome 94, Firefox 97, Safari 18.2; older Safari ignores it, so the layout must hold without it) and never size a row to exactly `100vw`.
4. Before using a CSS, HTML or JavaScript feature, read its row in the support table: `widely` works in all four browsers; `newly` or `limited` is used only behind `@supports` (CSS) or a feature check (JavaScript), with a fallback that keeps the layout and the task working.
5. Prefixes still needed: `-webkit-backdrop-filter` beside `backdrop-filter` (Safari before 18), `-webkit-user-select` (Safari), `-webkit-line-clamp` with `display: -webkit-box` (no browser has unprefixed `line-clamp`), `-webkit-text-size-adjust` (iOS).
6. With `viewport-fit=cover`, pad the edges with `env(safe-area-inset-*)`.
7. Form controls look different per engine (date pickers, number spinners): style only what every browser allows, and read a date input's value as `yyyy-mm-dd`.
8. Safari does not focus a button on click: never tie focus styles or logic to click focus; use `:focus-visible`.
9. Touch targets at least 24 x 24 CSS px (WCAG 2.2 2.5.8; U6).
10. Media autoplays only `muted` (with `playsinline`); sound only after a user gesture; handle the `play()` promise's `NotAllowedError`.
11. Never depend on third-party cookies or third-party storage: Safari blocks them and Firefox partitions them.
12. Raster images carry at least 2 image pixels per CSS pixel (a 2x file or `srcset`) or are SVG; never pixels cut from a design image or a screenshot.
13. Edge runs Chrome's engine (Chromium) at the same version: what works in that Chrome works in Edge, except the changes Microsoft lists as site-impacting.
14. Checks run in Chrome only, so when a build uses a `newly` or `limited` feature, its report names the feature and its fallback.
