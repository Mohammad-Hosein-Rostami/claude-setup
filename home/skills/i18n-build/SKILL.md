---
name: i18n-build
description: Use when building or changing UI that ships in more than one language or direction (RTL included) - direction, logical CSS, text growth, fonts per script, numbers and dates, what mirrors; any stack.
---

This skill applies only when the product ships more than one language or direction; a product with one language and one direction skips it.

Rules: U13 (`~/.claude/rules/ui.md`). Which locales, the LTR-only values and what stays unmirrored per surface: `ui-coverage` step 4. Sources and the rule-only items: `~/.claude/standards/i18n.md`.

1. Set `dir` on `<html>` in the markup; use `dir=auto` or `<bdi>` for a run of unknown direction. Check: `ui-check` `--expect-dir` (computed `direction`).
2. Isolate numbers and neutral characters that sit beside text of the opposite direction. Check: hint `ltr-run-in-rtl?`.
3. Use logical properties (`margin-inline`, `inset-inline`, `text-align: start`), and `:dir()` over `[dir=]`. Check: `rtl-physical-align`, `rtl-mirror`.
4. Mirror the layout order, back and next, direction icons, sliders and progress; never mirror logos, check marks, clocks, media playback, charts with numeric axes or phone numbers. Check: `rtl-mirror` with its `neverMirrored` list.
5. A paragraph of 3+ lines aligns by its own language; a short block aligns by the interface direction. Check: rule only.
6. Leave room for text growth: 200-300% up to 10 characters, 130% over 70; no fixed widths on text; never abbreviate to fit. Check: `clipped-text`, `hscroll` and `offscreen` at the narrowest width.
7. Leave vertical room: Arabic and Thai ascenders and descenders exceed Latin ones. Check: `clipped-text` (height).
8. Text survives line height 1.5, paragraph spacing 2x the font size, letter spacing 0.12em and word spacing 0.16em (WCAG 2.2 1.4.12). Check: rule, with the overflow findings.
9. Never set `letter-spacing` on Arabic-script text. Check: by hand, computed `letter-spacing` on `:lang(ar|fa|ur)` text (no tool check yet).
10. Set `font-synthesis: none` for scripts without a bold or italic face. Check: rule only.
11. Set Arabic or Hebrew about +2 pt larger beside all-caps Latin. Check: rule only.
12. Format numbers, dates, plurals and lists with `Intl`; whether fa shows Persian digits is the owner's call per product. Check: rule only.
13. Write one ICU message per sentence, with plural and select; never concatenate pieces; Arabic has six plural categories. Check: rule only.
14. Typed phone, email, URL and code values stay LTR; placeholders follow the page. Check: `bidi-field`, `bidi-placeholder`.

Checked by: `ui-check responsive` findings and hints (`clipped-text`, `hscroll`, `offscreen`, `bidi-field`, `bidi-placeholder`, `raw-i18n-key`, `untranslated?`, `rtl-physical-align`, `ltr-run-in-rtl?`), the `rtl-mirror` finding, and the matrix locale cells (`ui-coverage init --locale-checks rules`).
