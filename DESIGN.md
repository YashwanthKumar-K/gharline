# DESIGN.md — GharLine Design System

> **Visual Direction:** *Heirloom Jamun & Porcelain* — editorial Indian stationery warmth paired with modern tactile craft (Google Material Design 3 structure + Apple HIG usability/accessibility bar, sharpened with rules from `pbakaus/impeccable`, `LeoStehlik/no-slop-ui`, and `emilkowalski/skills`).
> **Typography:** `Instrument Serif` (editorial display & titles) + `Plus Jakarta Sans` (crisp UI & body) + `JetBrains Mono` (data/timecodes/model IDs) + script-matched `Noto Sans <Indic>` across all 11 Indian languages.
> **Theme Polarity:** Follows system preference by default, with a 1-click **Light / Dark theme toggle** persisted in `localStorage`.

---

## 1. Visual Direction & Mood

Crisp porcelain paper (`#FAF9F7`), espresso-charcoal ink (`#1A1517`), a committed **Deep Jamun Wine navigation shell (`#2A121A`)**, crisp white `#FFFFFF` artifacts for active composing and the Call Card, and **one** rich accent: **Jamun Burgundy (`#731E3A`)**.

Dark mode renders warm **Obsidian Plum (`#110E0F`)**, **Wine-Obsidian shell (`#190C11`)**, chalk ink (`#F4EEF0`), and luminous **Soft Rose-Ivory (`#E89CB0`)** — zero clinical green/mint cast, zero purple/blue gradients, zero warm-cream + terracotta cliché.

---

## 2. Color Palette (49/49 WCAG 2.1 Pairs Verified)

### Light Theme (Default)

| Token | Hex | Verified Contrast | Role |
|---|---|---|---|
| `--color-shell` | `#2A121A` | Shell base | Desktop sidebar, tablet rail & mobile bottom nav |
| `--color-on-shell` | `#F8F3F5` | `15.94:1` on `shell` (AAA) | Shell brand & active nav labels |
| `--color-on-shell-muted` | `#CBBEC3` | `9.74:1` on `shell` (AAA) | Inactive nav items & quiet shell metadata |
| `--color-shell-active` | `#431D2A` | `13.21:1` w/ `on-shell` (AAA) | Active nav pill fill |
| `--color-shell-accent` | `#F0B4C5` | `10.03:1` on `shell` (AAA) | Active nav icon & brand mark highlight |
| `--color-surface` | `#FAF9F7` | Page canvas | Crisp porcelain workspace ground |
| `--color-surface-container-lowest` | `#FFFFFF` | `17.15:1` w/ `on-surface` (AAA) | Paper Call Card, Capture composer, inputs, modals |
| `--color-surface-container-low` | `#F3F0EE` | `6.89:1` w/ `variant` (AA) | Debrief station, AudioBar, Roster detail well |
| `--color-surface-container` | `#ECE7E5` | `6.37:1` w/ `variant` (AA) | Segmented control track, neutral tags, skeleton base |
| `--color-surface-container-high` | `#E4DDDA` | Subtle surface step | Pressed neutral backing |
| `--color-surface-container-highest` | `#DAD1CD` | Track / disabled fill | Scrubber track |
| `--color-on-surface` | `#1A1517` | `17.15:1` on `surface` (AAA) | Primary text & headings |
| `--color-on-surface-variant` | `#5B4F53` | `7.42:1` on `surface`, `7.81:1` on `lowest` (AAA) | Secondary copy, timestamps, labels |
| `--color-outline` | `#786A6F` | `4.88:1` on `surface`, `5.13:1` on `lowest` (AA) | Input borders, outlined buttons |
| `--color-outline-variant` | `#DDD4D0` | Decorative hairline only | Row dividers, subtle paper card edges |
| `--color-primary` | `#731E3A` | `10.10:1` on `surface`, `9.37:1` on `low` (AAA) | Single brand accent: CTAs, links, scrubber fill |
| `--color-on-primary` | `#FFFFFF` | `10.63:1` on `primary` (AAA) | Text/icons on primary fill |
| `--color-primary-container` | `#F2DDE4` | Selected state wash | Active filter/profile pills, tonal buttons |
| `--color-on-primary-container` | `#4A1023` | `11.69:1` on `primary-container` (AAA) | Text/icons on `primary-container` |
| `--color-focus-ring` | `#731E3A` | `10.10:1` on `surface` (AAA) | `2px` solid `:focus-visible` ring (`offset: 2px`) |

### Dark Theme (`data-theme="dark"` or `auto` + OS dark)

| Token | Hex | Verified Contrast |
|---|---|---|
| `--color-shell` | `#190C11` | `on-shell #F4EEF0`: `16.64:1`, muted `#BFAEB4`: `9.01:1`, active `#351924`: `13.93:1`, accent `#F0B4C5`: `10.93:1` |
| `--color-surface` | `#110E0F` | `on-surface #F4EEF0`: `16.77:1`, `variant #BBAEB2`: `8.97:1` |
| Containers | `#0A0809` / `#181315` / `#201A1D` / `#292125` / `#332A2E` | `variant` ≥ `7.33:1` (AAA) on all layers |
| `--color-outline` / `variant` | `#8B7C82` (`4.85:1`) / `#342A2E` | Borders & hairlines |
| `--color-primary` / `on-primary` | `#E89CB0` (`8.97:1`) / `#240912` (`8.74:1`) | Accent & button label |
| `--color-primary-container` | `#471D2C` / `#F6D8E0` (`10.69:1`) | Active pills & tonal buttons |

### Semantic Status & Avatars
- **Success:** `#1F6344` / `#DDEEE6` (`#103A26`, `10.54:1`) | Dark `#8AD4B0` / `#153728` (`#CBEEDF`, `10.46:1`).
- **Warning:** `#8C5200` (`5.57:1` on `low`) / `#FBEAD1` (`#4A2B00`, `10.87:1`) | Dark `#EDC07A` / `#3F2A0B` (`#F7DFB3`, `10.44:1`).
- **Error:** `#A3262A` (`7.32:1` on `lowest`) / `#F9DFE0` (`#5A1113`, `10.93:1`) | Dark `#F4A0A0` / `#491A1B` (`#FAD7D7`, `10.90:1`).
- **Monogram Avatar Swatches:** Light `(#F2DDE4/#4A1023, #EAE3DF/#3D3330, #EFE5D3/#5C3D12, #DFE6EC/#2B3948)`; Dark `(#471D2C/#F6D8E0, #2F2624/#E3D9D6, #3B2E1A/#F0D9B5, #1D3140/#C9DCE9)` — all `7.89:1–11.69:1`.

---

## 3. Typography

- **`--font-display`:** `'Instrument Serif', Georgia, 'Times New Roman', serif` (`400` regular only — **never** italicize one word inside a headline). Used for `.brand-wordmark`, `display-*`, `headline-*`, and `title-large`.
- **`--font-sans`:** `'Plus Jakarta Sans'`, paired with script-matched `Noto Sans Telugu`, `Noto Sans Devanagari`, `Noto Sans Tamil`, `Noto Sans Kannada`, `Noto Sans Malayalam`, `Noto Sans Bengali`, `Noto Sans Gujarati`, `Noto Sans Gurmukhi`, `Noto Sans Oriya`, `system-ui, sans-serif`.
- **`--font-mono`:** `'JetBrains Mono', ui-monospace, 'Cascadia Mono', monospace` — strictly for `₹` spend, audio timecodes, elapsed recording timers, and model IDs.
- **Scale (`rem`, `4px`-snapped line-heights, `12px` floor):**
  - `brand-wordmark`: `26px / 28px` (`Instrument Serif`, `400`, `-0.01em`)
  - `headline-large`: `40px / 44px` (`Instrument Serif`, `400`, `-0.015em`)
  - `headline-medium`: `32px / 36px` (`Instrument Serif`, `400`, `-0.01em`)
  - `title-large`: `26px / 32px` (`Instrument Serif`, `400`, `-0.01em`)
  - `title-medium`: `16px / 24px` (`Plus Jakarta Sans`, `600`, `-0.005em`)
  - `title-small`: `14px / 20px` (`Plus Jakarta Sans`, `600`, `0`)
  - `body-large`: `16px / 24px` (`Plus Jakarta Sans`, `400`, `-0.005em`, `max-width: 68ch`)
  - `body-medium`: `14px / 20px` (`Plus Jakarta Sans`, `400`, `0`)
  - `body-small`: `12px / 16px` (`Plus Jakarta Sans`, `400`, `0.005em`)
  - `label-large`: `14px / 20px` (`Plus Jakarta Sans`, `500`, `0`)
  - `label-medium`: `12px / 16px` (`Plus Jakarta Sans`, `600`, `0.005em`)
  - `label-small`: `12px / 16px` (`Plus Jakarta Sans`, `500`, `0.01em`)
- **Indic clearance:** `+4px` line-height on all `[lang]:not([lang^="en"])` roles including `label-*`, `body-*`, `title-*`, and inputs/textareas.

---

## 4. Spacing, Radii, Elevation & Shadows

- **Single `4px` base unit (`--space-0` through `--space-24`).**
- **Control sizes:** Touch target minimum `44×44px`, compact visual control `36px`, default control `44px`, primary record CTA `52px`, topbar `64px`, bottom nav `64px` + safe area, tablet rail `80px`, desktop sidebar `240px`.
- **Radii:** `0px` (rows/bars), `4px` (`xs` badges/tags), `8px` (`sm` buttons/inputs/segmented controls), `12px` (`md` Call Card, composer, AudioBar, debrief well, popovers, modals), `9999px` (`full` icon buttons, avatars, record CTA, spend pill).
- **Shadows (warm espresso top-light):**
  - `--shadow-xs`: `0 1px 2px rgba(26, 21, 23, 0.05)`
  - `--shadow-btn-primary`: `0 1px 3px rgba(42, 18, 26, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.18)`
  - `--shadow-sm`: `0 2px 6px rgba(26, 21, 23, 0.06), 0 1px 2px rgba(26, 21, 23, 0.04)`
  - `--shadow-md`: `0 8px 20px rgba(26, 21, 23, 0.11), 0 2px 6px rgba(26, 21, 23, 0.05)`
  - `--shadow-lg`: `0 20px 44px rgba(26, 21, 23, 0.18), 0 4px 10px rgba(26, 21, 23, 0.08)`

---

## 5. Layout, Components & Motion

- **App shell:** Deep Jamun sidebar (`240px` desktop) / rail (`80px` tablet) / bottom bar (mobile) with `Call desk`, `Family`, a 1-click **Light / Dark theme toggle** (persisted via `localStorage`, system-auto default, pre-paint `<head>` script), and quiet live footer (`11 Indian languages ready`).
- **Call desk (`HomeView`):** Scrollable monogram profile strip → **Band 1** (Editorial `<h1>` + elevated Quick Capture composer + Open Items w/ sliding `SegmentedControl` | Sticky white Paper Call Card w/ unnumbered openers, `rows={7}` spoken script, speaker picker, Read aloud & AudioBar) → **Band 2** (Recent moments Timeline w/ deduplicated moment tags | Tonal Post-call debrief station).
- **Family (`ProfilesView`):** Monogram roster + sticky detail well w/ sliding `SegmentedControl` for speaking tone, memory notes, and animated delete confirmation modal.
- **Motion (`emilkowalski/skills`):** `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`, `--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)`, `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)`. Zero `ease-in`, zero `scale(0)`, zero `transition: all`; compositor-only `transform`/`opacity`; tactile `:active` `scale(0.97)`; hover gated behind `@media (hover: hover) and (pointer: fine)`; gentle opacity-only `prefers-reduced-motion`.

---

## 6. Anti-Slop Checklist

- [ ] No purple/blue gradients, no glassmorphism, no emoji icons, no uniform card grids, no ALL-CAPS eyebrow labels, no warm cream + terracotta cliché.
- [ ] Committed **Heirloom Jamun & Porcelain** identity verified in **both** Light and Dark modes (with working 1-click toggle and zero flash on reload).
- [ ] `Instrument Serif` used strictly on headings/wordmark; `Plus Jakarta Sans` on all UI; `JetBrains Mono` strictly on ₹/timecodes/model IDs; Indic scripts crisp with `+4px` clearance.
- [ ] Pre-call Call Card cleanly separated from Post-call Debrief; `rows={7}` spoken script fits without clipping; zero duplicate headers, tags, or model badges.
- [ ] Dimension-stable loading skeletons (no empty-state flashes), `44×44px` hit targets, visible `:focus-visible` rings, softer distinct placeholder contrast.
- [ ] Clean build (`tsc --noEmit && vite build`), zero horizontal overflow on desktop (`1440×900`) and mobile (`390×844`).
