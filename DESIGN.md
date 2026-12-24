# Thabo Design Specification

Version 1.0 — 24 December 2026. Retained for all future designs (Flow, Shiftly, Spaces, dashboards) until Thabo changes it.

## Sources and precedence

Studied 24 Dec 2026, from the six systems in the post Thabo shared:

1. **Apple Human Interface Guidelines** — primary reference for usability, accessibility, hierarchy and platform feel. https://developer.apple.com/design/human-interface-guidelines/
2. **Google Material Design 3** — responsive breakpoints and adaptive layout. https://m3.material.io/foundations/layout
3. **Microsoft Fluent 2** — 4px base spacing ramp, proximity, grid. https://fluent2.microsoft.design/layout
4. **IBM Carbon** — spacing tokens, 2x grid discipline, productive type. https://carbondesignsystem.com/building-blocks/foundations/spacing/overview/
5. **Atlassian Design System** — 8px base, space tokens, grid margins/gutters. https://atlassian.design/foundations/spacing/
6. **Ant Design** — 24-column dashboard grid, 8px unit, tabular numbers, restrained type scale. https://ant.design/docs/spec/layout/

**Precedence when they conflict:** Apple HIG first (usability/accessibility/platform), then this spec's single token set. The other five inform tokens and layout only — never import a second spacing scale, type ramp, or breakpoint set alongside this one.

## Comparison that produced this spec

| Topic | Apple HIG | Material 3 | Fluent 2 | Carbon | Atlassian | Ant | **Decision here** |
|---|---|---|---|---|---|---|---|
| Spacing base | Layout margins, no strict ramp | 4dp grid habits, 16/24 margins | 4px base; 2,4,6,8,10,12,16,20,24,28,32,36,40,48,52,56 | 2,4,8,12,16,24,32,40,48,64,80,96,128,160 | 8px base; 0,2,4,6,8,12,16,20,24,32,40,48,64,80 | 8px unit, multiples of 8 | **One scale (below): 4px base, 8px layout steps, 2/6/10 only inside components** |
| Grid | Safe areas, layout guides | Panes per breakpoint | 12-column common | 16-col (4/8/16 by breakpoint), 32 gutter | 12-col; 2/6 cols small, 12 desktop; gutter 12→16, margin 16→32 | 24-col, gutter 16+8n | **12-col mental model; phone = 1 pane; gutter 16; margin 16 compact, 24 medium+** |
| Breakpoints | Size classes / safe area | Compact <600, Medium 600–839, Expanded 840–1199, Large 1200–1599, XL 1600+ | 320/480/640/1024/1366/1920 | 320/672/1056/1312/1584 | 320/480/768/1024/1440/1768 | 576/768/992/1200/1600 | **Material set: 600 / 840 / 1200 / 1600** (phone-first apps cap content instead of stretching) |
| Body type | 17pt default, 11pt minimum, Dynamic Type | Body 16/24, label 14/20 | Web body 14/20; iOS body 17/22 | Productive body 14/18–20 | Body 14/20, large 16/24, small 12/16 | Base 14/22, 3–5 sizes, tabular nums | **Apple text styles; 14 allowed only as dense component body; 11 minimum readable size** |
| Touch target | 44×44pt default | 48dp | 44 iOS/web, 48 Android | Component heights 24–64 | — | — | **44×44px minimum for controls** |
| Contrast | 4.5:1 up to 17pt, 3:1 large/bold | 4.5 small, 3 large | — | — | — | WCAG | **4.5:1 small text, 3:1 large text/icons** |

## 1. Spacing — the single scale

```
--space-0:0;  --space-1:2px;  --space-2:4px;  --space-3:6px;  --space-4:8px;
--space-5:10px; --space-6:12px; --space-8:16px; --space-10:20px; --space-12:24px;
--space-16:32px; --space-20:40px; --space-24:48px; --space-32:64px; --space-40:80px;
```

Rules:
- Every `margin`, `padding` and `gap` value comes from this scale. No 3, 5, 7, 9, 11, 13, 14, 15, 18px spacing.
- 2/6/10px are **inside-component only** (icon-to-label, chip padding, badge padding). Layout spacing (page margins, card padding, section gaps) uses 8/12/16/20/24/32/40/48/64/80.
- Proximity = grouping (Fluent/Carbon/Atlassian agree): related items 4–8 apart, groups 16–24 apart, sections 24–32 apart. More space = more importance.
- Page margin: **16px** compact (<600), **24px** at ≥600. Card padding 16 (12 only in dense rows). Gutter between columns/cards: 16 (12 in dense calendar grids).
- Clearances for fixed chrome (bottom menu + safe area) may exceed 80 as a multiple of 8, e.g. 104. Borders (1px), icon sizes and component heights are sizes, not spacing, and are exempt — but heights of controls follow §5.

## 2. Typography

System font stack only (`-apple-system, "SF Pro Text", …`), no webfont. Hierarchy from size + weight + colour, in that order; one primary thing per screen.

| Token | Size/line | Weight | Use |
|---|---|---|---|
| large-title | 34/41 | 700 | Page hero title (rare) |
| title-1 | 28/34 | 700 | Screen title, amount entry |
| metric | 32/36 | 800 | Summary-card headline figure |
| display-small | 24/30 | 700 | Sheet title |
| title-2 | 22/28 | 700 | Section heading |
| title-3 | 20/25 | 600 | Card heading |
| headline | 17/22 | 600 | Row title, emphasised body |
| body | 17/22 | 400 | Reading text (Apple default) |
| callout | 16/21 | 400 | Default UI text, inputs (16 stops iOS focus zoom) |
| subhead | 15/20 | 400–600 | Secondary rows, buttons |
| dense-body | 14/20 | 400–600 | Dense components only (chips, table-like rows) |
| footnote | 13/18 | 400–600 | Metadata, captions under rows |
| caption-1 | 12/16 | 400–600 | Labels, legend, timestamps |
| caption-2 | 11/13 | 600–800 | Overlines (letter-spaced, uppercase), smallest readable text |

Rules:
- **11px is the minimum readable size** (Apple). No 9/10/10.5/11.5/12.5/14.5px text. Sole exception: the Shiftly calendar I/P badge glyph (user-directed, 9px badge / 6px glyph) — it is a symbol, not reading text, and the same information is available in the day sheet.
- Icon glyphs (+, brand letter) are not type and may sit outside the scale.
- Weights: 400/600/700/800 only; never light/thin at small sizes.
- Numbers that align or change (money, dates, counts) use `font-variant-numeric: tabular-nums`.
- Support text scaling: relative line-heights, no fixed-height text containers that clip at 200% zoom; layouts reflow rather than truncate essential text.
- Line length 40–60 characters for reading text (Material); phone column cap handles this.

## 3. Colour and contrast

Dark-first, Apple system palette, as already established:
`--bg:#000; --surface:#1c1c1e; --surface-2:#2c2c2e; --surface-3:#3a3a3c;`
`--text:#f5f5f7; --muted:#aeaeb2; --faint:#9c9ca3;` (faint raised from #8e8e93: 4.27:1 on surface-2 failed 4.5:1; #9c9ca3 passes 4.5:1 on bg/surface/surface-2; do not set faint small text on surface-3)
`--accent:#5b8cff` (text/icons on dark, ≥4.5:1 on bg/surface), `--accent-2:#3b6fe0` (**filled buttons with white text** — white on #5b8cff is 3.16:1 and fails; on #3b6fe0 it is 4.63:1).
Semantic, one meaning everywhere: green `#30d158` paid/positive, red `#ff6b5e` warning/debt, amber `#ff9f0a` caution. Shiftly: orange `#f97316` day shift, blue `#3b82f6` night shift, faint gold wash both-working — never reuse these hues for unrelated meaning in the same app.
- Colour is never the only signal: pair with label, icon, badge shape or position.
- Frosted/translucent sheets must stay readable with blur disabled; raise opacity until background text is not legible through them.

## 4. Shape

Radius scale: **4 / 8 / 10 / 12 / 16 / 20 / 24 / 999 (pill)**. Squircle family: icon tiles 10–12, cards 16, sheets/panels 20–24, chips 10–12, small controls 8. No 5/6/9/11/13/14/15/17/19/22/28px radii. Concentric nesting: inner radius = outer radius − padding, snapped to the scale.

## 5. Components and interaction (Apple primary)

- **Touch targets ≥44×44px** for every control (buttons, chips, nav, close, segmented, inputs). Dense calendar cells are exempt only where the cell itself is the target and is ≥44 wide on target phones.
- One primary action per view; destructive actions confirmed and red; disabled state visibly dimmed and non-interactive.
- Every interactive element has pressed, focus-visible (2px accent outline, 2px offset) and disabled states. Keyboard focus order follows visual order.
- Sheets/menus are overlays: they never push page content, never collide with the bottom menu, and their actions sit in a sticky footer above the safe area.
- Respect `env(safe-area-inset-*)` on all fixed chrome; `prefers-reduced-motion` disables non-essential animation.
- Loading, empty and error states are designed, not blank; errors name the reason.
- Inputs: 16px text, ≥44px height, label always visible (placeholder is not a label).

## 6. Responsive layout

Breakpoints (Material): **compact <600, medium 600–839, expanded 840–1199, large 1200–1599, extra-large ≥1600**.
- Compact: single pane, single column, bottom navigation, 16px margins.
- Medium+: margins 24, content may split into two panes only where it aids the task (list + detail); otherwise keep the column.
- Flow and Shiftly are phone-first personal apps: content column caps at **600px** (`--content-max`) and centres; wider windows add margin, not longer lines. A future desktop dashboard uses the 12-column grid, 16 gutter, 1128px max content (Atlassian wide) — Ant's 24 columns only for genuinely dense data grids.
- Reflow, don't shrink: at larger sizes rearrange (stacked → side by side) and reveal more metadata; at smaller sizes hide metadata before shrinking type or targets.
- Test widths: 320, 390 (iPhone), 600, 840, 1200. No horizontal scroll at any width.

## 7. Consistency review checklist (run before every merge)

1. Spacing audit: no off-scale margin/padding/gap (automated test in each repo).
2. Type audit: only §2 sizes; nothing readable below 11px except the badge exception.
3. Radius audit: only §4 values.
4. Targets: every control ≥44px; screenshots at phone viewport checked for overlap/clipping/bottom-menu collision.
5. Contrast: small text ≥4.5:1 on its actual surface; white text only on accent-2 or darker.
6. Same component, same look on every page (cards, chips, rows, sheets, nav); one colour meaning per app.
7. States present: pressed/focus/disabled/loading/empty/error; reduced-motion and safe-area honoured.
8. Data safety unchanged: design passes never alter data, sync, seed/starter content or calculations; test entries removed and reported.

## Application log

- 24 Dec 2026: spec created; applied to Flow (iPlan) and Shiftly as pull requests (tokens, off-scale spacing/type/radius normalised, 44px targets, contrast fixes, reduced-motion, DESIGN.md + design test in each repo). Merge only on Thabo's explicit yes per PR.
