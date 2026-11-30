Data read 2026-11-30 (web-features 3.48.0, caniuse-lite 1.0.30001829); refresh by research when the owner asks or a builder finds a row wrong.

These are the rules of the `browser-build` skill with their sources, all read 2026-11-30. Tests run in Chrome only; Edge, Firefox and Safari (macOS and iOS) are built from these rules and the table below.

1. We test in Chrome only (owner, 2026-11-30): Firefox, Safari (macOS and iOS) and Edge get no test run, so build for them from these rules and the support table in `~/.claude/standards/browsers.md`, kept in our setup, never in a project: never read or add a project's browserslist, polyfills or browser data. Source: the owner's words, 2026-11-30: "for the newest browsers we only test in chrome not in other browsers we only need a good set of multiple browser informations and considerations" and "keep everything in our own setup not the projects".
2. Full-height layouts use `dvh` or `svh` (Chrome 108, Firefox 101, Safari 15.4); never a bare `100vh` on mobile. Source: https://web.dev/blog/viewport-units ; the support table row `dvh, svh, lvh` (web-features and caniuse agree).
3. Classic scrollbars take layout width (Windows, Firefox, macOS with a mouse): reserve them with `scrollbar-gutter: stable` (Chrome 94, Firefox 97, Safari 18.2; older Safari ignores it, so the layout must hold without it) and never size a row to exactly `100vw`. Source: https://webkit.org/blog/16301/webkit-features-in-safari-18-2/ (Safari 18.2 adds `scrollbar-gutter`) ; https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/97 ; the support table row `scrollbar-gutter`. Classic scrollbars take space: https://developer.chrome.com/docs/css-ui/scrollbar-styling ; viewport units ignore scrollbars: https://www.w3.org/TR/css-values-4/ ; Windows and macOS with a mouse use classic scrollbars: https://smashingmagazine.com/2023/12/new-css-viewport-units-not-solve-classic-scrollbar-problem/ (one source; Firefox as its own case is unconfirmed). Reported (one source, a blog): from Chrome 145, `100vw` leaves out the scrollbar when the root has `overflow-y: scroll` or `scrollbar-gutter: stable` (https://www.bram.us/2026/01/15/100vw-horizontal-overflow-no-more/); other browsers do not, so the rule holds.
4. Before using a CSS, HTML or JavaScript feature, read its row in the support table: `widely` works in all four browsers; `newly` or `limited` is used only behind `@supports` (CSS) or a feature check (JavaScript), with a fallback that keeps the layout and the task working. Source: https://web.dev/baseline (Baseline: `newly` = in all core browsers; `widely` = 30 months after that).
5. Prefixes still needed: `-webkit-backdrop-filter` beside `backdrop-filter` (Safari before 18), `-webkit-user-select` (Safari), `-webkit-line-clamp` with `display: -webkit-box` (no browser has unprefixed `line-clamp`), `-webkit-text-size-adjust` (iOS). Source: https://webkit.org/blog/15865/webkit-features-in-safari-18-0/ (no `backdrop-filter` prefix from Safari 18.0) ; the support table rows `backdrop-filter (unprefixed)`, `user-select (unprefixed)`, `line-clamp (unprefixed)` and `text-size-adjust (unprefixed)` ; https://developer.apple.com/documentation/safari-release-notes/safari-27_3-release-notes (Safari 27.3, a beta on 2026-11-30, adds unprefixed `user-select`: keep the prefix) ; https://developer.mozilla.org/en-US/docs/Web/CSS/line-clamp ; https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariWebContent/AdjustingtheTextSize/AdjustingtheTextSize.html ; https://raw.githubusercontent.com/mdn/browser-compat-data/main/css/properties/text-size-adjust.json (MDN's data: iOS Safari only with `-webkit-`, desktop Safari none; no Safari up to the 27.3 beta adds the unprefixed property)
6. With `viewport-fit=cover`, pad the edges with `env(safe-area-inset-*)`. Source: https://webkit.org/blog/7929/designing-websites-for-iphone-x/ ; https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/viewport
7. Form controls look different per engine (date pickers, number spinners): style only what every browser allows, and read a date input's value as `yyyy-mm-dd`. Source: https://developer.mozilla.org/en-US/docs/Learn_web_development/Extensions/Forms/Advanced_form_styling (date pickers and number spinners: one source) ; https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/input/date ; https://html.spec.whatwg.org/multipage/common-microsyntaxes.html#dates
8. Safari does not focus a button on click: never tie focus styles or logic to click focus; use `:focus-visible`. Source: https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button ; https://bugs.webkit.org/show_bug.cgi?id=22261 (WONTFIX, "behaving as intended") ; https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Selectors/:focus-visible
9. Touch targets at least 24 x 24 CSS px (WCAG 2.2 2.5.8; U6). Source: https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html ; U6 (`~/.claude/rules/ui.md`).
10. Media autoplays only `muted` (with `playsinline`); sound only after a user gesture; handle the `play()` promise's `NotAllowedError`. Source: https://developer.chrome.com/blog/autoplay ; https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay ; https://webkit.org/blog/7734/auto-play-policy-changes-for-macos/ ; `playsinline` on iPhone: https://webkit.org/blog/6784/new-video-policies-for-ios/
11. Never depend on third-party cookies or third-party storage: Safari blocks them and Firefox partitions them. Source: https://webkit.org/tracking-prevention/ ("ITP by default blocks all third-party cookies") and, independent of WebKit, https://github.com/privacycg/CHIPS (Privacy CG explainer: Safari "chose to block them altogether") ; https://blog.mozilla.org/en/mozilla/firefox-rolls-out-total-cookie-protection-by-default-to-all-users-worldwide/ ; https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/State_Partitioning ; Chrome kept third-party cookies (https://privacysandbox.google.com/blog/privacy-sandbox-next-steps, 22 Apr 2025: "will not be rolling out a new standalone prompt for third-party cookies" ; https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/Third-party_cookies, modified 2026-06-15: "Google Chrome doesn't block third-party cookies by default, only in Incognito mode"), so the rule holds either way.
12. Raster images carry at least 2 image pixels per CSS pixel (a 2x file or `srcset`) or are SVG; never pixels cut from a design image or a screenshot. Source: https://github.com/GoogleChrome/lighthouse/blob/main/core/audits/image-size-responsive.js (Lighthouse `image-size-responsive`, device pixel ratio capped at 2) ; https://developer.mozilla.org/en-US/docs/Web/HTML/Guides/Responsive_images ; https://web.dev/learn/images/descriptive
13. Edge runs Chrome's engine (Chromium) at the same version: what works in that Chrome works in Edge, except the changes Microsoft lists as site-impacting. Source: https://learn.microsoft.com/en-us/microsoft-edge/web-platform/site-impacting-changes ; https://learn.microsoft.com/en-us/deployedge/microsoft-edge-relnotes-security (Edge takes Chromium's updates; the major version matches, build numbers differ).
14. Checks run in Chrome only, so when a build uses a `newly` or `limited` feature, its report names the feature and its fallback. Source: the owner's words, 2026-11-30 (as rule 1).

## Support table

Data: web-features 3.48.0 (published 2026-11-26; built from MDN browser-compat-data) gives the first version per browser and the
Baseline status; caniuse-lite 1.0.30001829 (published 2026-11-28; the caniuse.com dataset, kept apart from MDN's) is the second
source. `Baseline`: `widely <date>` = in Chrome, Edge, Firefox and Safari for 30 months since that date (web.dev/baseline);
`newly <date>` = in the current release of all four since that date; `limited` = missing in at least one. `-` = no version.
`caniuse`: its first full version in Chrome/Edge/Firefox/Safari/iOS (`a` = partial only, `x` = prefixed only, `-` = none), or
`no entry`. Where the two sources differ, a builder takes the later version.

| feature | Chrome | Edge | Firefox | Safari | iOS | Baseline | caniuse |
|---|---|---|---|---|---|---|---|
| container size queries | 105 | 105 | 110 | 16 | 16 | widely 2025-08-14 | 106/106/110/16.0/16.0 |
| container style queries | 111 | 111 | 151 | 18 | 18 | newly 2026-05-19 | a111/a111/151/a18.0/a18.0 |
| container scroll-state queries | 144 | 144 | - | - | - | limited | no entry |
| :has() | 105 | 105 | 121 | 15.4 | 15.4 | widely 2026-06-19 | 105/105/121/15.4/15.4 |
| nesting | 120 | 120 | 117 | 17.2 | 17.2 | widely 2026-06-11 | 120/120/117/17.2/17.2 |
| subgrid | 117 | 117 | 71 | 16 | 16 | widely 2026-03-15 | 117/117/71/16.0/16.0 |
| @layer | 99 | 99 | 97 | 15.4 | 15.4 | widely 2024-09-14 | 99/99/97/15.4/15.4 |
| @scope | 143 | 143 | 146 | 26.4 | 26.4 | newly 2026-03-24 | 118/118/146/17.4/17.4 |
| @starting-style | 117 | 117 | 129 | 17.5 | 17.5 | newly 2024-08-06 | no entry |
| transition-behavior | 117 | 117 | 129 | 17.4 | 17.4 | newly 2024-08-06 | no entry |
| interpolate-size | 129 | 129 | - | - | - | limited | no entry |
| calc-size() | 129 | 129 | - | - | - | limited | no entry |
| anchor positioning | 157 | 157 | - | 27 | 27 | limited | a125/a125/a147/27/27.0 |
| scroll-driven animations | 115 | 115 | 159 | 26 | 26 | newly 2026-10-27 | no entry |
| view transitions (same document) | 111 | 111 | 144 | 18 | 18 | newly 2025-10-14 | 111/111/144/18.0/18.0 |
| cross-document view transitions | 126 | 126 | - | 18.2 | 18.2 | limited | 126/126/a144/18.2/18.2 |
| dvh, svh, lvh | 108 | 108 | 101 | 15.4 | 15.4 | widely 2025-06-05 | 108/108/101/15.4/15.4 |
| lh | 109 | 109 | 120 | 16.4 | 16.4 | widely 2026-05-21 | no entry |
| rlh | 111 | 111 | 120 | 16.4 | 16.4 | widely 2026-05-21 | no entry |
| container query units | 105 | 105 | 110 | 16 | 16 | widely 2025-08-14 | 105/105/110/16.0/16.0 |
| field-sizing | 123 | 123 | 152 | 26.2 | 26.2 | newly 2026-06-16 | no entry |
| scrollbar-gutter | 94 | 94 | 97 | 18.2 | 18.2 | newly 2024-12-11 | no entry |
| scrollbar-width | 121 | 121 | 64 | 18.2 | 18.2 | newly 2024-12-11 | 121/121/64/26.2/26.2 |
| scrollbar-color | 121 | 121 | 64 | 26.2 | 26.2 | newly 2025-12-12 | 121/121/64/26.2/26.2 |
| overflow: clip | 90 | 90 | 81 | 16 | 16 | widely 2025-03-12 | no entry |
| overscroll-behavior | 144 | 144 | 150 | - | - | limited | 65/79/59/16.0/16.0 |
| backdrop-filter (unprefixed) | 76 | 79 | 103 | 18 | 18 | newly 2024-09-16 | 76/79/103/18.0/18.0 |
| mask-image (unprefixed) | 120 | 120 | 53 | 15.4 | 15.4 | widely 2026-06-07 | 120/120/53/15.4/15.4 |
| line-clamp (unprefixed) | - | - | - | - | - | limited | x14/x17/x68/x5/x5.0-5.1 |
| user-select (unprefixed) | 54 | 79 | 69 | - | - | limited | 54/79/69/27.3/x3.2 |
| text-wrap: balance | 114 | 114 | 121 | 17.5 | 17.5 | widely 2026-11-13 | 130/130/121/17.5/17.5 |
| text-wrap: pretty | 117 | 117 | - | 26 | 26 | limited | no entry |
| text-box (text-box-trim) | 133 | 133 | - | 18.2 | 18.2 | limited | 133/132/154/18.2/18.2 |
| hanging-punctuation | - | - | - | 26.5 | 26.5 | limited | -/-/-/17.4/17.4 |
| font-size-adjust | 127 | 127 | 118 | 17 | 17 | newly 2024-07-25 | 127/127/118/17.0/17.0 |
| initial-letter | 110 | 110 | - | - | - | limited | a110/a110/-/a9/a9.0-9.2 |
| light-dark() | 123 | 123 | 120 | 17.5 | 17.5 | widely 2026-11-13 | no entry |
| color-mix() | 111 | 111 | 113 | 16.2 | 16.2 | widely 2025-11-09 | no entry |
| relative color syntax | 125 | 125 | 128 | 18 | 18 | newly 2024-09-16 | 131/131/133/18.0/18.0 |
| oklab(), oklch() | 111 | 111 | 113 | 15.4 | 15.4 | widely 2025-11-09 | no entry |
| color() (display-p3) | 111 | 111 | 113 | 15 | 15 | widely 2025-11-09 | 111/111/113/15/15.0-15.1 |
| @property | 85 | 85 | 128 | 16.4 | 16.4 | newly 2024-07-09 | no entry |
| round(), mod(), rem() | 125 | 125 | 118 | 17.2 | 17.2 | widely 2026-11-17 | no entry |
| sin(), cos() and the other trig functions | 111 | 111 | 108 | 15.4 | 15.4 | widely 2025-09-13 | no entry |
| image-set() | 113 | 113 | 89 | 17 | 17 | widely 2026-03-18 | 113/113/89/17.0/17.0 |
| accent-color | 93 | 93 | 92 | 26.2 | 26.2 | limited | no entry |
| appearance | 84 | 84 | 80 | 15.4 | 15.4 | widely 2024-09-14 | 84/84/80/15.4/15.4 |
| customizable select (appearance: base-select) | 135 | 135 | - | 27 | 27 | limited | 135/135/-/27/27.0 |
| ::details-content | 131 | 131 | 143 | 18.4 | 18.4 | newly 2025-09-16 | no entry |
| content-visibility | 108 | 108 | 130 | 26 | 26 | newly 2025-09-15 | 85/85/125/18.0/18.0 |
| zoom | 1 | 12 | 126 | 3.1 | 3 | widely 2026-11-14 | 4/12/126/4/4.0-4.1 |
| reading-flow | 137 | 137 | - | - | - | limited | no entry |
| if() | 137 | 137 | - | - | - | limited | 137/137/-/27.3/- |
| sibling-index(), sibling-count() | 138 | 138 | 154 | 26.2 | 26.2 | newly 2026-08-18 | no entry |
| corner-shape | 139 | 139 | - | - | - | limited | no entry |
| shape() | 135 | 135 | 148 | 18.4 | 18.4 | newly 2026-02-24 | no entry |
| :user-valid, :user-invalid | 119 | 119 | 88 | 16.5 | 16.5 | widely 2026-05-02 | no entry |
| :focus-visible | 86 | 86 | 85 | 15.4 | 15.4 | widely 2024-09-14 | 86/86/85/15.4/15.4 |
| env(safe-area-inset-*) | 69 | 79 | 65 | 11.1 | 11.3 | widely 2022-07-15 | 69/79/65/11.1/11.3-11.4 |
| text-size-adjust (unprefixed) | 54 | 79 | - | - | - | limited | 54/79/-/-/x5.0-5.1 |
| aspect-ratio | 88 | 88 | 89 | 15 | 15 | widely 2024-03-20 | no entry |
| flex gap | 84 | 84 | 63 | 14.1 | 14.5 | widely 2023-10-26 | 84/84/63/14.1/14.5-14.8 |
| <dialog> | 37 | 79 | 98 | 15.4 | 15.4 | widely 2024-09-14 | 37/79/98/15.4/15.4 |
| dialog closedby | 134 | 134 | 141 | - | - | limited | no entry |
| popover | 116 | 116 | 125 | 17 | 18.3 | newly 2025-01-27 | no entry |
| popover="hint" | 151 | 151 | 153 | - | - | limited | no entry |
| invoker commands (command, commandfor) | 135 | 135 | 144 | 26.2 | 26.2 | newly 2025-12-12 | no entry |
| interest invokers | 149 | 149 | - | - | - | limited | no entry |
| inert | 102 | 102 | 112 | 15.5 | 15.5 | widely 2025-10-11 | no entry |
| hidden="until-found" | 102 | 102 | 148 | - | - | limited | no entry |
| <details name> (exclusive accordion) | 120 | 120 | 130 | 17.2 | 17.2 | newly 2024-09-03 | no entry |
| <search> | 118 | 118 | 118 | 17 | 17 | widely 2026-04-13 | no entry |
| input type=date | 20 | 12 | 93 | 14.1 | 5 | widely 2024-04-05 | 25/13/a57/a14.1/18.2 |
| input type=color | 20 | 14 | 29 | 12.1 | 12.2 | limited | 20/14/29/12.1/12.2-12.5 |
| showPicker() | 99 | 99 | 101 | 17.4 | - | limited | no entry |
| enterkeyhint | 77 | 79 | 94 | 13.1 | 13.4 | widely 2024-05-02 | no entry |
| inputmode | 66 | 79 | 95 | 12.1 | 12.2 | widely 2024-06-07 | 66/79/95/12.1/12.2-12.5 |
| loading="lazy" | 77 | 79 | 121 | 16.4 | 16.4 | widely 2026-06-19 | 77/79/121/16.4/16.4 |
| fetchpriority | 103 | 103 | 132 | 17.2 | 17.2 | newly 2024-10-29 | no entry |
| sizes="auto" | 126 | 126 | 150 | - | - | limited | no entry |
| <input switch> | - | - | - | 17.4 | 17.4 | limited | no entry |
| declarative shadow DOM | 111 | 111 | 123 | 16.4 | 16.4 | widely 2026-08-20 | 111/111/123/16.4/16.4 |
| import maps | 89 | 89 | 108 | 16.4 | 16.4 | widely 2025-09-27 | 89/89/108/16.4/16.4 |
| top-level await | 89 | 89 | 89 | 27 | 27 | newly 2026-09-14 | no entry |
| module workers | 80 | 80 | 114 | 15 | 15 | widely 2025-12-06 | no entry |
| structuredClone() | 98 | 98 | 94 | 15.4 | 15.4 | widely 2024-09-14 | no entry |
| Array at() | 92 | 92 | 90 | 15.4 | 15.4 | widely 2024-09-14 | no entry |
| findLast() | 97 | 97 | 104 | 15.4 | 15.4 | widely 2025-02-23 | no entry |
| array by copy (toSorted and others) | 110 | 110 | 115 | 16 | 16 | widely 2026-01-04 | no entry |
| Object.groupBy(), Map.groupBy() | 117 | 117 | 119 | 17.4 | 17.4 | widely 2026-09-05 | no entry |
| Promise.withResolvers() | 119 | 119 | 121 | 17.4 | 17.4 | widely 2026-09-05 | no entry |
| Set methods (union and others) | 122 | 122 | 127 | 17 | 17 | newly 2024-06-11 | no entry |
| iterator helpers | 122 | 122 | 131 | 18.4 | 18.4 | newly 2025-03-31 | no entry |
| Array.fromAsync() | 121 | 121 | 115 | 16.4 | 16.4 | widely 2026-07-25 | no entry |
| Temporal | 144 | 144 | 139 | - | - | limited | 144/144/139/27.3/- |
| Intl.Segmenter | 87 | 87 | 125 | 14.1 | 14.5 | widely 2026-10-16 | no entry |
| Intl.DurationFormat | 129 | 129 | 136 | 16.4 | 16.4 | newly 2025-03-04 | no entry |
| URL.canParse() | 120 | 120 | 115 | 17 | 17 | widely 2026-06-07 | no entry |
| URL.parse() | 126 | 126 | 126 | 18 | 18 | newly 2024-09-16 | no entry |
| RegExp v flag | 112 | 112 | 116 | 17 | 17 | widely 2026-03-18 | no entry |
| async clipboard | 76 | 79 | 127 | 13.1 | 13.4 | newly 2024-06-11 | 66/79/125/13.1/14.0-14.4 |
| Web Share | 128 | 93 | - | 12.1 | 12.2 | limited | 128/95/-/12.1/12.2-12.5 |
| Navigation API | 102 | 102 | 147 | 26.2 | 26.2 | newly 2026-01-13 | no entry |
| requestIdleCallback() | 47 | 79 | 55 | - | - | limited | 47/79/55/-/- |
| scrollend event | 114 | 114 | 109 | 26.2 | 26.2 | newly 2025-12-12 | no entry |
| document.startViewTransition() | 111 | 111 | 144 | 18 | 18 | newly 2025-10-14 | 111/111/144/18.0/18.0 |
| Custom Highlight API | 105 | 105 | 149 | 17.2 | 17.2 | newly 2026-03-24 | no entry |
| Screen Wake Lock | 84 | 84 | 126 | 16.4 | 18.4 | newly 2025-03-31 | 84/84/126/16.4/16.4 |
| scheduler.yield() | 129 | 129 | 142 | - | - | limited | no entry |
| Web Bluetooth | 70 | 79 | - | - | - | limited | 56/79/-/-/- |
| WebUSB | 61 | 79 | - | - | - | limited | 61/79/-/-/- |
| Web Serial | 89 | 89 | 151 | - | - | limited | 89/89/151/-/- |
| Notifications | 20 | 14 | 22 | 7 | - | limited | 22/14/22/6/a16.4 |
| Push API | 50 | 17 | 44 | 16 | 16.4 | widely 2025-09-27 | 50/17/44/18.0/a16.4 |
| CompressionStream | 80 | 80 | 113 | 16.4 | 16.4 | widely 2025-11-09 | no entry |
| ResizeObserver | 64 | 79 | 69 | 13.1 | 13.4 | widely 2023-01-28 | 64/79/69/13.1/13.4-13.7 |
| IntersectionObserver | 58 | 16 | 55 | 12.1 | 12.2 | widely 2021-09-25 | 58/16/55/12.1/12.2-12.5 |
| BroadcastChannel | 54 | 79 | 38 | 15.4 | 15.4 | widely 2024-09-14 | 54/79/38/15.4/15.4 |
| Vibration | 32 | 79 | - | - | - | limited | 30/79/-/-/- (Firefox had it once) |

Data notes: web-features counts `@scope` with its nesting key and `overscroll-behavior` with its newer keys, so both read later
than caniuse; caniuse has one entry for `scrollbar-width` and `scrollbar-color`; web-features has no Chrome Android version for
`accent-color` (a data gap); `top-level await` at Safari 27 is web-features alone; container query units sit in the
container-queries feature; caniuse has no Chrome Android or Firefox Android history.

caniuse's `no entry` was checked with caniuse's own search (https://caniuse.com/process/query.php?search=<term>, read
2026-11-30): for scroll-driven animations (`scroll-timeline`, `scroll-driven animations`), `field-sizing`, `scrollbar-gutter`
and `popover` it returns no caniuse entry of its own, only `wf-` ids (built from web-features) and `mdn-` ids (built from
MDN's data), plus the unrelated `css-overflow-overlay` for `scrollbar-gutter`; caniuse-lite has no file for them
(https://cdn.jsdelivr.net/npm/caniuse-lite@1.0.30001829/data/features/).

MDN's data (browser-compat-data) and caniuse also list beta, nightly and planned versions, so a version counts as shipped
only at or below the browser's stable release. Stable on 2026-11-30: Chrome 158
(https://chromiumdash.appspot.com/fetch_milestone_schedule?mstone=158 ;
https://raw.githubusercontent.com/mdn/browser-compat-data/main/browsers/chrome.json, 159 beta), Edge 158
(https://learn.microsoft.com/en-us/deployedge/microsoft-edge-relnote-stable-channel ;
https://raw.githubusercontent.com/mdn/browser-compat-data/main/browsers/edge.json, 159 beta), Firefox 161
(https://product-details.mozilla.org/1.0/firefox_history_major_releases.json ;
https://raw.githubusercontent.com/mdn/browser-compat-data/main/browsers/firefox.json, 162 beta) and Safari 27.2
(https://support.apple.com/en-us/100100; one source), with Safari 27.3 a beta
(https://developer.apple.com/documentation/safari-release-notes/safari-27_3-release-notes.md ; https://webkit.org/blog/).
Every version in the table's browser columns has shipped: the newest are Chrome 157, Firefox 159 and Safari 27 (shipped
2026-09-14: https://support.apple.com/en-us/100100 ;
https://developer.apple.com/documentation/safari-release-notes/safari-27-release-notes.md). caniuse's Safari `27.3` for
`user-select`, `if()` and `Temporal` is that beta, so their Safari column stays `-`.

Both dataset versions are npm's `latest` on 2026-11-30 (https://registry.npmjs.org/web-features ;
https://registry.npmjs.org/caniuse-lite ; https://data.jsdelivr.com/v1/packages/npm/web-features and
https://data.jsdelivr.com/v1/packages/npm/caniuse-lite).

## Second source for the rows caniuse lacks

For the 61 rows whose caniuse cell is `no entry`, the second source is each vendor's own release notes or status page (Chrome: chromestatus.com, developer.chrome.com, v8.dev; Firefox: Mozilla's release notes; Safari: webkit.org and Apple's Safari release notes), read 2026-11-30. Edge follows Chrome and iOS follows Safari unless a line says otherwise. Where a line says `differs`, a builder takes the later version, and `-` or `not shipped` counts as later than any version; `inferred` marks a version the vendor's notes imply but do not name.

- container scroll-state queries: Chrome 133 (https://developer.chrome.com/blog/css-scroll-state-queries); Firefox not shipped (https://bugzilla.mozilla.org/show_bug.cgi?id=1931980, NEW and unassigned; not in Firefox 157-161 notes, https://developer.mozilla.org/en-US/Firefox/Releases/161); Safari not shipped (not in https://developer.apple.com/documentation/safari-release-notes/safari-27-release-notes.md, 27.0, 2026-09-14); differs: Chrome 133 vs 144 in the dataset
- @starting-style: Chrome 117 (https://developer.chrome.com/blog/chrome-117-beta); Firefox 129 (https://developer.mozilla.org/en-US/Firefox/Releases/129); Safari 17.5 (https://webkit.org/blog/15383/webkit-features-in-safari-17-5/); agrees
- transition-behavior: Chrome 117 (https://developer.chrome.com/blog/chrome-117-beta); Firefox 129 (https://developer.mozilla.org/en-US/Firefox/Releases/129); Safari 17.4 (https://webkit.org/blog/15063/); agrees
- interpolate-size: Chrome 129 (https://developer.chrome.com/blog/new-in-chrome-129); Firefox not shipped (https://bugzilla.mozilla.org/show_bug.cgi?id=1945962, NEW; not in 157-161 notes); Safari not shipped (not in 27.0 notes, https://developer.apple.com/documentation/safari-release-notes/safari-27-release-notes.md); agrees
- calc-size(): Chrome 129 (https://developer.chrome.com/blog/new-in-chrome-129); Firefox not shipped (same bug 1945962 says calc-size bug 1896734 is still open, https://bugzilla.mozilla.org/show_bug.cgi?id=1945962); Safari not shipped (not in 27.0 notes, https://developer.apple.com/documentation/safari-release-notes/safari-27-release-notes.md); agrees
- scroll-driven animations: Chrome 115 (https://developer.chrome.com/blog/new-in-chrome-115); Firefox 159 (https://developer.mozilla.org/en-US/Firefox/Releases/159, released 2026-10-27); Safari 26.0 (https://developer.apple.com/documentation/safari-release-notes/safari-26-release-notes.md); agrees
- lh: Chrome 109 (https://developer.chrome.com/en/blog/chrome-109-beta); Firefox 120 (https://developer.mozilla.org/en-US/Firefox/Releases/120); Safari 16.4 (https://webkit.org/blog/13966/webkit-features-in-safari-16-4/); agrees
- rlh: Chrome 111 (https://developer.chrome.com/en/blog/chrome-111-beta); Firefox 120 (https://developer.mozilla.org/en-US/Firefox/Releases/120); Safari 16.4 (https://webkit.org/blog/13966/webkit-features-in-safari-16-4/); agrees
- field-sizing: Chrome 123 (https://developer.chrome.com/blog/chrome-123-beta); Firefox 152 (https://developer.mozilla.org/en-US/Firefox/Releases/152, released 2026-06-16); Safari 26.2 (https://developer.apple.com/documentation/safari-release-notes/safari-26_2-release-notes.md); agrees
- scrollbar-gutter: Chrome 94 (https://developer.chrome.com/blog/new-in-chrome-94); Firefox 97 (https://developer.mozilla.org/en-US/Firefox/Releases/97); Safari 18.2 (https://webkit.org/blog/16301/webkit-features-in-safari-18-2/); agrees
- overflow: clip: Chrome 90 (https://developer.chrome.com/blog/new-in-chrome-90); Firefox 81 (https://developer.mozilla.org/en-US/Firefox/Releases/81); Safari no vendor source found naming a stable version (STP 141, 2022-03-03: https://webkit.org/blog/12434/release-notes-for-safari-technology-preview-141/); agrees on Chrome and Firefox, Safari 16 unconfirmed
- text-wrap: pretty: Chrome 117 (https://developer.chrome.com/blog/chrome-117-beta); Firefox not shipped (https://bugzilla.mozilla.org/show_bug.cgi?id=1960910, NEW and unassigned; not in 157-161 notes); Safari 26.0 (https://developer.apple.com/documentation/safari-release-notes/safari-26-release-notes.md, listed as `text-wrap-style: pretty`); agrees
- light-dark(): Chrome 123 (https://developer.chrome.com/blog/chrome-123-beta); Firefox 120 (https://developer.mozilla.org/en-US/Firefox/Releases/120); Safari 17.5 (https://webkit.org/blog/15383/webkit-features-in-safari-17-5/); agrees
- color-mix(): Chrome 111 (https://developer.chrome.com/en/blog/chrome-111-beta); Firefox 113 (https://developer.mozilla.org/en-US/Firefox/Releases/113); Safari 16.2 (https://developer.apple.com/documentation/safari-release-notes/safari-16_2-release-notes.md); agrees
- oklab(), oklch(): Chrome 111 (https://developer.chrome.com/en/blog/chrome-111-beta); Firefox 113 (https://developer.mozilla.org/en-US/Firefox/Releases/113); Safari 15.4 (https://developer.apple.com/videos/play/wwdc2023/10121/, Apple session: "shipped ... in Safari 15.0 and 15.4"); agrees
- @property: Chrome 85 (https://developer.chrome.com/blog/new-in-chrome-85); Firefox 128 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/128); Safari 16.4 (https://webkit.org/blog/13966/webkit-features-in-safari-16-4/); agrees
- round(), mod(), rem(): Chrome 125 (https://developer.chrome.com/release-notes/125); Firefox 118 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/118); Safari 15.4 (https://webkit.org/blog/13706/interop-2023/ ; https://webkit.org/blog/14787/webkit-features-in-safari-17-2/ says "first shipped in Safari 15.4", 17.2 added mixed percentage and length arguments); differs: Safari 15.4 here, 17.2 in the table
- sin(), cos() and the other trig functions: Chrome 111 (https://developer.chrome.com/blog/chrome-111-beta); Firefox 108 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/108); Safari 15.4 (https://webkit.org/blog/12445/new-webkit-features-in-safari-15-4/); agrees
- accent-color: Chrome 93 (https://chromestatus.com/api/v0/features/4752739957473280); Firefox 92 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/92); Safari 15.4 (https://webkit.org/blog/12445/new-webkit-features-in-safari-15-4/); differs: Safari 15.4 here, 26.2 in the table (26.2 changed form-control legibility, https://developer.apple.com/documentation/safari-release-notes/safari-26_2-release-notes.md)
- ::details-content: Chrome 131 (https://developer.chrome.com/release-notes/131); Firefox 143 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/143); Safari 18.4 (https://developer.apple.com/documentation/safari-release-notes/safari-18_4-release-notes.md); agrees
- reading-flow: Chrome 137 (https://developer.chrome.com/release-notes/137); Firefox not shipped (absent from the Firefox 160 notes, https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/160); Safari not shipped (absent from the Safari 27.3 beta notes, https://developer.apple.com/documentation/safari-release-notes/safari-27_3-release-notes.md); agrees
- sibling-index(), sibling-count(): Chrome 138 (https://developer.chrome.com/release-notes/138); Firefox 154 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/154); Safari 26.2 (https://developer.apple.com/documentation/safari-release-notes/safari-26_2-release-notes.md); agrees
- corner-shape: Chrome 139 (https://developer.chrome.com/release-notes/139); Firefox not shipped (a Nightly-only prototype from 158, https://groups.google.com/a/mozilla.org/g/dev-platform/c/IQX3aJ5tujE); Safari not shipped (only in the 27.3 beta, https://developer.apple.com/documentation/safari-release-notes/safari-27_3-release-notes.md); agrees
- shape(): Chrome 135 (https://developer.chrome.com/release-notes/135); Firefox 148 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/148); Safari 18.4 (https://developer.apple.com/documentation/safari-release-notes/safari-18_4-release-notes.md); agrees
- :user-valid, :user-invalid: Chrome 119 (https://chromestatus.com/api/v0/features?q=user-valid); Firefox 88 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/88); Safari 16.5 (https://webkit.org/blog/14154/webkit-features-in-safari-16-5/); agrees
- aspect-ratio: Chrome 88 (https://chromestatus.com/api/v0/features?q=aspect-ratio); Firefox 89 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/89); Safari 15 (https://webkit.org/blog/11989/new-webkit-features-in-safari-15/, read through a search excerpt only); agrees
- dialog closedby: Chrome 134 (https://developer.chrome.com/release-notes/134); Firefox 141 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/141); Safari not shipped (only in the 27.3 beta, https://developer.apple.com/documentation/safari-release-notes/safari-27_3-release-notes.md); agrees
- popover: Chrome 114 (https://developer.chrome.com/blog/chrome-114-beta); Firefox 125 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/125); Safari 17.0 and iOS 17.0 (https://webkit.org/blog/14445/webkit-features-in-safari-17-0/); differs: Chrome 114 here, 116 in the table; iOS 17.0 here, 18.3 in the table; both hold: the table's Chrome 116 is `togglePopover()` returning a boolean and its iOS 18.3 is the fix for tap-outside light dismiss (iOS 17 partial), per MDN's data (https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/HTMLElement.json) and https://web.dev/blog/popover-baseline (7 Feb 2025: "popover enters Baseline as of January 27, 2025", after the Safari 18.3 fix)
- popover="hint": Chrome 133 (https://developer.chrome.com/release-notes/133); Firefox 149 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/149); Safari not shipped (only in the 27.3 beta, https://developer.apple.com/documentation/safari-release-notes/safari-27_3-release-notes.md); differs: Chrome 133 here, 151 in the table; Firefox 149 here, 153 in the table (153 changed its behaviour)
- invoker commands (command, commandfor): Chrome 135 (https://developer.chrome.com/release-notes/135); Firefox 144 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/144); Safari 26.2 (https://developer.apple.com/documentation/safari-release-notes/safari-26_2-release-notes.md); agrees
- interest invokers: Chrome 142 (https://developer.chrome.com/release-notes/142); Firefox not shipped (https://github.com/mozilla/standards-positions/issues/1181; absent from https://www.firefox.com/en-US/firefox/160.0/releasenotes/); Safari not shipped (https://github.com/WebKit/standards-positions/issues/464; absent from https://developer.apple.com/documentation/safari-release-notes/safari-27-release-notes.md); differs: Chrome 142 here, 149 in the table
- inert: Chrome 102 (https://developer.chrome.com/blog/new-in-chrome-102); Firefox 112 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/112); Safari 15.5 (https://developer.apple.com/documentation/safari-release-notes/safari-15_5-release-notes.md); agrees
- hidden="until-found": Chrome 102 (https://developer.chrome.com/blog/new-in-chrome-102); Firefox 139 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/139 ; https://bugzilla.mozilla.org/show_bug.cgi?id=1761043); Safari 26.2 (https://developer.apple.com/documentation/safari-release-notes/safari-26_2-release-notes.md ; https://webkit.org/blog/17640/webkit-features-for-safari-26-2/); differs: Firefox 139 here, 148 in the table; Safari 26.2 here, `-` in the table
- <details name> (exclusive accordion): Chrome 120 (https://developer.chrome.com/blog/new-in-chrome-120); Firefox 130 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/130); Safari 17.2 (https://developer.apple.com/documentation/safari-release-notes/safari-17_2-release-notes.md); agrees
- <search>: Chrome 118 (https://chromestatus.com/api/v0/features?q=search, entry 5126108151808000); Firefox 118 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/118); Safari 17 (https://developer.apple.com/documentation/safari-release-notes/safari-17-release-notes.md); agrees
- showPicker(): Chrome 99 (https://developer.chrome.com/blog/new-in-chrome-99); Firefox 101 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/101); Safari 16 (https://developer.apple.com/documentation/safari-release-notes/safari-16-release-notes.md; 17.4 added it for date inputs on macOS, https://developer.apple.com/documentation/safari-release-notes/safari-17_4-release-notes.md); iOS not shipped (https://bugs.webkit.org/show_bug.cgi?id=261703); differs: Safari 16 here, 17.4 in the table
- enterkeyhint: Chrome 77 (https://chromestatus.com/api/v0/features/5654529808793600); Firefox 94 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/94); Safari 13.1 and iOS 13.4 (https://webkit.org/blog/10247/new-webkit-features-in-safari-13-1/); agrees
- fetchpriority: Chrome 101 (https://chromestatus.com/api/v0/features/5273474901737472 ; https://developer.chrome.com/blog/new-in-chrome-101); Firefox 132 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/132); Safari 17.2 (https://developer.apple.com/documentation/safari-release-notes/safari-17_2-release-notes.md); differs: Chrome 101 here, 103 in the table
- sizes="auto": Chrome 126 (https://chromestatus.com/api/v0/features?q=sizes, entry 5191555708616704); Firefox 150 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/150); Safari 27 (https://developer.apple.com/documentation/safari-release-notes/safari-27-release-notes.md); differs: Safari 27 here, `-` in the table
- <input switch>: Chrome not shipped (https://chromestatus.com/api/v0/features/5178587742339072, status Proposed); Firefox no vendor source found; Safari 17.4 (https://webkit.org/blog/15054/an-html-switch-control/ ; https://developer.apple.com/documentation/safari-release-notes/safari-17_4-release-notes.md); agrees (Firefox `-` unconfirmed)
- top-level await: Chrome 89 (https://v8.dev/features/top-level-await); Firefox 89 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/89); Safari 15 (https://developer.apple.com/documentation/safari-release-notes/safari-15-release-notes.md); differs: Safari 15 here, 27 in the table; both hold: first shipped in 15, made fully spec-compliant in 27 (https://webkit.org/blog/18227/fixing-top-level-await-in-safari/)
- module workers: Chrome 80 (https://developer.chrome.com/blog/new-in-chrome-80); Firefox 114 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/114); Safari 15 (https://developer.apple.com/documentation/safari-release-notes/safari-15-release-notes.md); agrees
- structuredClone(): Chrome 98 (https://chromestatus.com/api/v0/features?q=structuredClone, entry 5630001077551104); Firefox 94 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/94); Safari 15.4 (https://developer.apple.com/documentation/safari-release-notes/safari-15_4-release-notes.md); agrees
- Array at(): Chrome 92 (https://v8.dev/features/at-method); Firefox 90 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/90); Safari 15.4 (https://developer.apple.com/documentation/safari-release-notes/safari-15_4-release-notes.md); agrees
- findLast(): Chrome 97 (https://v8.dev/blog/v8-release-97); Firefox 104 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/104); Safari 15.4 (https://developer.apple.com/documentation/safari-release-notes/safari-15_4-release-notes.md); agrees
- array by copy (toSorted and others): Chrome 110 (https://chromestatus.com/api/v0/features?q=array+by+copy); Firefox 115 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/115); Safari 16, inferred (https://webkit.org/blog/12745/release-notes-for-safari-technology-preview-146/; the Safari 16.0 notes do not list it); agrees
- Object.groupBy(), Map.groupBy(): Chrome 117 (https://chromestatus.com/api/v0/features?q=groupBy); Firefox 119 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/119); Safari 17.4 (https://webkit.org/blog/15063/webkit-features-in-safari-17-4/); agrees
- Promise.withResolvers(): Chrome 119 (https://chromestatus.com/api/v0/features?q=withResolvers); Firefox 121 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/121); Safari 17.4 (https://webkit.org/blog/15063/webkit-features-in-safari-17-4/); agrees
- Set methods (union and others): Chrome 122 (https://chromestatus.com/api/v0/features?q=union+intersection); Firefox 127 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/127); Safari 17.0 (https://webkit.org/blog/14445/webkit-features-in-safari-17-0/); agrees
- iterator helpers: Chrome 122 (https://chromestatus.com/api/v0/features?q=iterator+helpers); Firefox 131 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/131); Safari 18.4 (https://webkit.org/blog/16574/webkit-features-in-safari-18-4/); agrees
- Array.fromAsync(): Chrome 121 (https://chromestatus.com/api/v0/features?q=fromAsync); Firefox 115 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/115); Safari 16.4 (https://developer.apple.com/documentation/safari-release-notes/safari-16_4-release-notes.md); agrees
- Intl.Segmenter: Chrome 87 (https://chromestatus.com/api/v0/features?q=segmenter); Firefox 125 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/125); Safari 14.1 and iOS 14.5 (https://developer.apple.com/documentation/safari-release-notes/safari-14_1-release-notes.md); agrees
- Intl.DurationFormat: Chrome 129 (https://chromestatus.com/api/v0/features?q=DurationFormat); Firefox 136 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/136); Safari 16.4 (https://developer.apple.com/documentation/safari-release-notes/safari-16_4-release-notes.md); agrees
- URL.canParse(): Chrome 120 (https://chromestatus.com/api/v0/features?q=URL.canParse); Firefox 115 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/115); Safari 17.0 (https://webkit.org/blog/14445/webkit-features-in-safari-17-0/); agrees
- URL.parse(): Chrome 126 (https://groups.google.com/a/chromium.org/g/blink-dev/c/G070zUd0e4c); Firefox 126 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/126); Safari 18.0 (https://webkit.org/blog/15443/webkit-features-in-safari-18-0/); agrees
- RegExp v flag: Chrome 112 (https://v8.dev/features/regexp-v-flag); Firefox 116 (https://spidermonkey.dev/blog/2023/08/07/newsletter-firefox-116-117.html); Safari 17.0 (https://webkit.org/blog/14445/webkit-features-in-safari-17-0/); agrees
- Navigation API: Chrome 102 (https://chromestatus.com/api/v0/features?q=App+History+API); Firefox 147 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/147); Safari 26.2 (https://webkit.org/blog/17640/webkit-features-for-safari-26-2/); agrees
- scrollend event: Chrome 114 (https://chromestatus.com/api/v0/features?q=scrollend); Firefox 109 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/109); Safari 26.2 (https://webkit.org/blog/17640/webkit-features-for-safari-26-2/); agrees
- Custom Highlight API: Chrome 105 (https://chromestatus.com/api/v0/features/5436441440026624); Firefox 140 (https://www.firefox.com/en-US/firefox/140.0/releasenotes ; https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/140); Safari 17.2 (https://webkit.org/blog/14787/webkit-features-in-safari-17-2/); differs: Firefox 140 here, 149 in the table
- scheduler.yield(): Chrome 129 (https://chromestatus.com/api/v0/features?q=scheduler.yield); Firefox 142, inferred (https://developer.mozilla.org/en-US/Firefox/Releases/142 names the Scheduler interface, not `yield()`); Safari not shipped (https://github.com/WebKit/standards-positions/issues/361, no position); agrees
- CompressionStream: Chrome 80 (https://chromestatus.com/api/v0/features?q=CompressionStream); Firefox 113 (https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/113); Safari 16.4 (https://developer.apple.com/documentation/safari-release-notes/safari-16_4-release-notes.md); agrees

Reported only (no browser-vendor source): iOS Safari zooms into inputs under 16 px, so it is not a rule.
