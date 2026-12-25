# DESIGN.md — GharLine Design System

> **Visual Direction:** *Indian Phone Booth & Hand-Painted Shop Signs* — STD/PCO cobalt booths, marigold highway boards, rani-pink callout enamel, vermilion urgent stamps, and crisp white paper inside `2px` ink borders. Built on Google Material Design 3 structure + Apple HIG usability/accessibility (`44×44px` hit targets, `200%` text scaling, contrast floors, visible focus rings, reduced motion, VoiceOver/ARIA labeling).
> **Typography:** `Anek` variable font family (Latin + 9 Indic scripts covering all 11 GharLine Indian languages) with condensed heavy painted-sign display names (`wdth 75`, `wght 800`) and `>=16px` body text, plus `JetBrains Mono` strictly for ₹ spend, timecodes, elapsed recording timers, and model IDs.
> **Theme Polarity:** Follows system preference by default, with a 1-click **Light / Dark theme toggle** persisted in `localStorage` (pre-paint `<head>` script prevents reload flash).

---

## 1. Visual Direction & Hard Rules

Loud, honest, flat painted colour blocks inspired by Indian STD/PCO booths and hand-painted street shop boards. High contrast, zero visual mush, instant legibility at arm's length.

**Non-negotiable visual constraints:**
- **Flat solid colour only** — zero gradients, zero glassmorphism, zero frosted blur overlays.
- **`2px` solid structural borders** (`#1A1433` Ink in Light; `#F0ECFF` Chalk in Dark).
- **Hard offset shadows on buttons ONLY** (`3px 3px 0` border colour; never on cards, banners, inputs, or nav shells). **Zero soft grey drop shadows.**
- **Square corners (`4px–8px`)** — `4px` on badges/tags/rules, `8px` on cards/banners/inputs/standard buttons. **Circular (`9999px`) ONLY on the Record button and member avatars** (no pill-everything!).
- **Zero emoji as icons** — use crisp monochrome vector icons (`lucide-react` or inline SVG).
- **One signature animation only:** real microphone-reactive waveform while recording. **No other decorative animation.**

---

## 2. Colour System — Large Solid Colour Blocks

### Light Theme (Default)

All core brand pairs verified with Python WCAG 2.1 luminance formula.

| Token | Hex | Paired FG / BG | Ratio (Grade) | Role |
|---|---|---|---|---|
| `--color-cobalt` / `--color-shell` | `#1F3FD1` | `#FFFFFF` on `#1F3FD1` | `7.81:1` (AAA) | Desktop sidebar, tablet rail, mobile top/bottom bar & sticky Call Card |
| `--color-shell-active` | `#122994` | `#FFFFFF` on `#122994` | `11.86:1` (AAA) | Active nav block inside Cobalt shell |
| `--color-shell-hover` | `#1934B3` | `#FFFFFF` on `#1934B3` | `9.62:1` (AAA) | Hover state on Cobalt shell items |
| `--color-on-shell-muted` | `#E0E6FF` | `#E0E6FF` on `#1F3FD1` | `6.29:1` (AA) | Inactive nav labels & secondary Call Card text |
| `--color-call-rule` | `#B8C4FF` | `#B8C4FF` on `#1F3FD1` | `4.60:1` (AA) | Horizontal divider rules inside Cobalt Call Card (no nested boxes) |
| `--color-marigold` | `#FFB000` | `#1A1433` on `#FFB000` | `9.62:1` (AAA) | Default person name banner (Member 0) & default accent board |
| `--color-rani` / `--color-record` | `#C4116A` | `#FFFFFF` on `#C4116A` | `5.78:1` (AA) | Record CTA button (largest control on Call desk) |
| `--color-rani-hover` | `#A30E58` | `#FFFFFF` on `#A30E58` | `7.61:1` (AAA) | Record button hover |
| `--color-rani-pressed` | `#8A0B4A` | `#FFFFFF` on `#8A0B4A` | `9.43:1` (AAA) | Record button active/pressed |
| `--color-vermilion` / `--color-urgent` | `#C92A10` | `#FFFFFF` on `#C92A10` | `5.49:1` (AA) | Urgent / Open items stamps, error states, destructive CTA |
| `--color-vermilion-hover` | `#A8220C` | `#FFFFFF` on `#A8220C` | `7.24:1` (AAA) | Urgent / error button hover |
| `--color-green` / `--color-saved` | `#0B7A55` | `#FFFFFF` on `#0B7A55` | `5.34:1` (AA) | Saved / Done badges, confirmation states |
| `--color-green-hover` | `#085F42` | `#FFFFFF` on `#085F42` | `7.70:1` (AAA) | Saved / confirm button hover |
| `--color-ink` / `--color-on-surface` | `#1A1433` | `#1A1433` on `#FFFFFF` | `17.62:1` (AAA) | Primary text, `2px` borders, hard button offset shadows |
| `--color-on-surface-muted` | `#4A4266` | `#4A4266` on `#FFFFFF` | `9.28:1` (AAA) | Secondary copy, timestamps, Spend readout |
| `--color-placeholder` | `#635B7D` | `#635B7D` on `#FFFFFF` | `6.32:1` (AA) | Input/textarea placeholders (distinctly softer than Ink) |
| `--color-surface` | `#FFFFFF` | Page canvas | `17.62:1` w/ Ink | Main page background & active cards |
| `--color-surface-subtle` | `#F3F2F8` | `#1A1433` / `#4A4266` | `15.83:1` / `8.34:1` (AAA) | Quiet wells (Debrief station, skeleton base, AudioBar backing) |
| `--color-focus-ring` | `#1F3FD1` | On `#FFFFFF` (`#FFB000` on Cobalt) | `7.81:1` / `4.26:1` (UI ≥3:1) | `3px` solid `:focus-visible` outline (`offset: 2px`) |

### Dark Theme Parity (`data-theme="dark"` or `auto` + OS dark)

Keeps the exact loud painted-sign character on **Deep Ink (`#120E24`)** — never muddy pastels or desaturated washes. Solid semantic fills (`#1F3FD1`, `#FFB000`, `#C4116A`, `#C92A10`, `#0B7A55`) stay vivid as blocks; structural borders & hard button shadows flip from Ink to **Chalk (`#F0ECFF`)** because black/dark ink vanishes on `#120E24` (`1.11:1`).

| Token | Hex | Paired FG / BG | Ratio (Grade) | Role |
|---|---|---|---|---|
| `--color-surface` | `#120E24` | `#F7F5FF` on `#120E24` | `17.47:1` (AAA) | Deep ink page canvas |
| `--color-surface-low` | `#1A1433` | `#F7F5FF` on `#1A1433` | `16.33:1` (AAA) | Primary cards, inputs, Debrief station |
| `--color-surface-mid` | `#241C47` | `#F7F5FF` on `#241C47` | `14.61:1` (AAA) | Raised interactive strips, segmented tracks |
| `--color-surface-high` | `#2C2354` | `#F7F5FF` on `#2C2354` | `13.19:1` (AAA) | Hover neutral surface |
| `--color-ink` (text) | `#F7F5FF` | On `#120E24` / `#1A1433` | `17.47:1` / `16.33:1` (AAA) | Primary text |
| `--color-on-surface-muted` | `#CCC6E5` | On `#120E24` / `#1A1433` | `11.47:1` / `10.72:1` (AAA) | Secondary copy, Spend readout |
| `--color-placeholder` | `#A199C2` | On `#1A1433` | `6.59:1` (AA) | Input/textarea placeholders |
| `--color-border` / shadow | `#F0ECFF` | On `#120E24` / `#1A1433` | `16.29:1` / `15.23:1` (AAA) | `2px` structural borders & hard button offset shadows |
| `--color-shell` | `#1B36B8` | `#FFFFFF` on `#1B36B8` | `9.27:1` (AAA) | Cobalt navigation shell (muted `#E0E6FF`: `7.47:1` AAA) |
| `--color-shell-active` | `#102482` | `#FFFFFF` on `#102482` | `13.15:1` (AAA) | Active nav block |
| `--color-shell-hover` | `#142B9E` | `#FFFFFF` on `#142B9E` | `11.24:1` (AAA) | Shell hover |
| `--color-call-card` | `#1F3FD1` | `#FFFFFF` on `#1F3FD1` | `7.81:1` (AAA) | Sticky Call Card (border `#F0ECFF`: `6.75:1` AA) |
| `--color-marigold` | `#FFB000` | `#120E24` on `#FFB000` | `10.29:1` (AAA) | Default person banner (Member 0) |
| `--color-rani` (fill) | `#C4116A` | `#FFFFFF` on `#C4116A` | `5.78:1` (AA) | Record CTA button |
| `--color-vermilion` (fill) | `#C92A10` | `#FFFFFF` on `#C92A10` | `5.49:1` (AA) | Urgent / Open badge & error buttons |
| `--color-green` (fill) | `#0B7A55` | `#FFFFFF` on `#0B7A55` | `5.34:1` (AA) | Saved / Done badge & confirm buttons |
| `--color-link-text` | `#94A8FF` | On `#120E24` / `#1A1433` | `8.35:1` / `7.81:1` (AAA) | Inline Cobalt text/links on dark grounds |
| `--color-rani-text` | `#FF75B6` | On `#120E24` / `#1A1433` | `7.60:1` / `7.11:1` (AAA) | Inline Rani text/icons on dark grounds |
| `--color-urgent-text` | `#FF826B` | On `#120E24` / `#1A1433` | `7.77:1` / `7.26:1` (AAA) | Inline urgent/error text on dark grounds |
| `--color-saved-text` | `#3CE0A5` | On `#120E24` / `#1A1433` | `11.13:1` / `10.40:1` (AAA) | Inline saved/done text on dark grounds |
| `--color-focus-ring` | `#FFB000` | On `#120E24` / `#1A1433` / `#1B36B8` | `10.29:1` / `9.62:1` / `5.06:1` (AA–AAA) | `3px` solid `:focus-visible` outline (`offset: 2px`) |

---

## 3. Per-Member Painted-Sign Colour Swatches

Assigned deterministically by member slot (`index % 6`) for the full-width Call desk person name banner, member avatar fill, and Family directory stripe. All 6 slots keep dark ink foregrounds so they stand out cleanly from the Cobalt shell/Call Card (`#1F3FD1`), Rani Record CTA (`#C4116A`), Vermilion urgent flags (`#C92A10`), and Green saved badges (`#0B7A55`).

| Slot | Swatch Name | Background | Light FG (`#1A1433`) | Light Ratio | Dark FG (`#120E24`) | Dark Ratio |
|---|---|---|---|---|---|---|
| `0` | **Marigold** (default) | `#FFB000` | `#1A1433` | `9.62:1` (AAA) | `#120E24` | `10.29:1` (AAA) |
| `1` | **Peacock Teal** | `#00C2B8` | `#1A1433` | `7.89:1` (AAA) | `#120E24` | `8.45:1` (AAA) |
| `2` | **Parrot Green** | `#7ED93A` | `#1A1433` | `9.96:1` (AAA) | `#120E24` | `10.66:1` (AAA) |
| `3` | **Lotus Pink** | `#FF80B8` | `#1A1433` | `7.58:1` (AAA) | `#120E24` | `8.11:1` (AAA) |
| `4` | **Chalk Sky** | `#5CB8FF` | `#1A1433` | `8.19:1` (AAA) | `#120E24` | `8.76:1` (AAA) |
| `5` | **Mango Orange** | `#FF8533` | `#1A1433` | `7.26:1` (AAA) | `#120E24` | `7.77:1` (AAA) |

*Optional overflow alternates (if >6 fixed distinct dark-ground signs are ever needed):* Deep Peacock `#007377` + `#FFFFFF` (`5.65:1` AA) and Jamun Plum `#6A21A8` + `#FFFFFF` (`8.77:1` AAA).

---

## 4. WCAG 2.1 Contrast Verification & Forbidden Pairs

Every requested Light brand pair **passes ≥4.5:1**:
- Cobalt `#1F3FD1` + White `#FFFFFF` = **`7.81:1` (AAA)**
- Marigold `#FFB000` + Ink `#1A1433` = **`9.62:1` (AAA)**
- Rani Pink `#C4116A` + White `#FFFFFF` = **`5.78:1` (AA)**
- Vermilion `#C92A10` + White `#FFFFFF` = **`5.49:1` (AA)**
- Green `#0B7A55` + White `#FFFFFF` = **`5.34:1` (AA)**
- Ink `#1A1433` + White `#FFFFFF` = **`17.62:1` (AAA)**

**Pairs under `4.5:1` — FORBIDDEN for body/UI text:**

| Forbidden Pair | Ratio | Why / Safe Replacement |
|---|---|---|
| White `#FFFFFF` on Marigold `#FFB000` | `1.83:1` (FAIL) | Always use Ink `#1A1433` (`#120E24` in dark). |
| Ink `#1A1433` on Rani Pink `#C4116A` | `3.05:1` (AA-lg only) | Always use White `#FFFFFF` (`5.78:1`). |
| Ink `#1A1433` on Vermilion `#C92A10` | `3.21:1` (AA-lg only) | Always use White `#FFFFFF` (`5.49:1`). |
| Ink `#1A1433` on Green `#0B7A55` | `3.30:1` (AA-lg only) | Always use White `#FFFFFF` (`5.34:1`). |
| Ink `#1A1433` on Cobalt `#1F3FD1` | `2.26:1` (FAIL) | Always use White `#FFFFFF` (`7.81:1`). |
| Marigold `#FFB000` text on Cobalt `#1F3FD1` | `4.26:1` (AA-lg only) | Allowed for `3px` focus rings & ≥24px/19px-bold large display/icons only; for small text use White (`7.81:1`), or place Marigold on `#122994` (`6.47:1` AA). |
| Raw `#1F3FD1` / `#C4116A` / `#C92A10` / `#0B7A55` text on `#120E24` | `2.41` / `3.26` / `3.43` / `3.53:1` | Use chalk text tokens (`#94A8FF`, `#FF75B6`, `#FF826B`, `#3CE0A5`) when text sits directly on Dark backgrounds. |
| `#000000` borders/shadows on `#120E24` | `1.11:1` (FAIL) | Flip structural borders & hard shadows to Chalk `#F0ECFF` (`16.29:1`). |
| `#4B4173` subtle border on `#1A1433` | `1.93:1` (FAIL) | Decorative rule only — never use for required input/control boundaries. |

*Non-text note:* Inline tinted light surfaces (`#F3F2F8`) pass AA/AAA with Green `#0B7A55` (`4.80:1`), Vermilion `#C92A10` (`4.94:1`), Rani `#C4116A` (`5.19:1`), and Cobalt `#1F3FD1` (`7.01:1`).

---

## 5. Typography — Anek Variable Family Across All 11 Languages

All UI and display copy uses the **`Anek`** variable font family (`wdth 75..125`, `wght 400..800`), giving painted-sign condensed heavy headings alongside crisp open body text across Latin and every supported Indian script.

**Verified Google Fonts family names (HTTP 200 confirmed with `wdth,wght@75..125,400..800`):**
- `en-IN` → `Anek Latin`
- `te-IN` → `Anek Telugu`
- `hi-IN`, `mr-IN` → `Anek Devanagari`
- `ta-IN` → `Anek Tamil`
- `kn-IN` → `Anek Kannada`
- `ml-IN` → `Anek Malayalam`
- `bn-IN` → `Anek Bangla` *(do NOT use `Anek Bengali` — HTTP 400)*
- `gu-IN` → `Anek Gujarati`
- `pa-IN` → `Anek Gurmukhi`
- `od-IN` → `Anek Odia` *(do NOT use `Anek Oriya` — HTTP 400)*
- Monospace fallback (`--font-mono`): `'JetBrains Mono', ui-monospace, 'Cascadia Mono', monospace` — strictly for `₹` spend readout, audio timecodes, elapsed recording timers, and model IDs.

**Painted-sign font stack:**
- `--font-display`: `'Anek Latin', 'Anek Telugu', 'Anek Devanagari', 'Anek Tamil', 'Anek Kannada', 'Anek Malayalam', 'Anek Bangla', 'Anek Gujarati', 'Anek Gurmukhi', 'Anek Odia', system-ui, sans-serif`
- **Person banner / display names:** `font-variation-settings: 'wdth' 75, 'wght' 800;` (`font-stretch: 75%; font-weight: 800;`), tight tracking (`-0.01em` Latin only; `0` for Indic scripts!).
- **Body & UI copy:** `font-variation-settings: 'wdth' 100, 'wght' 400;` (headings/buttons `600–700`, `wdth 90–100`).

**Type scale (`rem`, `4px`-snapped line-heights, `>=16px` body text):**

| Role | Size / Line-Height | Weight / Width | Notes |
|---|---|---|---|
| `display-banner` | `44px / 48px` (`2.75rem`) | `800` / `wdth 75` | Full-width Call desk person name banner (`clamp(2rem, 5vw, 2.75rem)`) |
| `brand-wordmark` | `28px / 32px` (`1.75rem`) | `800` / `wdth 75` | GharLine mark in Cobalt shell |
| `headline-medium` | `28px / 32px` (`1.75rem`) | `800` / `wdth 80` | Major section & Call Card heading |
| `title-large` | `22px / 28px` (`1.375rem`) | `700` / `wdth 90` | Band headers, Debrief header, modal titles |
| `title-medium` | `18px / 24px` (`1.125rem`) | `700` / `wdth 100` | Item headings, card subheads |
| `body-large` | `16px / 24px` (`1rem`) | `400` / `wdth 100` | **Default body text (`>=16px` floor)**, `max-width: 68ch`, spoken script textarea |
| `body-medium` | `16px / 24px` (`1rem`) | `400` / `wdth 100` | Open item rows, recent moments, input text |
| `label-large` | `15px / 20px` (`0.9375rem`) | `700` / `wdth 95` | Buttons, nav items, tabs |
| `label-medium` | `13px / 20px` (`0.8125rem`) | `700` / `wdth 100` | Language tags, status stamps (sentence/title case — no ALL-CAPS tracked eyebrows) |
| `mono-readout` | `13px / 16px` (`0.8125rem`) | `500` (`tabular-nums`) | Quiet `₹` Spend readout, timers, model IDs |

### Indic Non-Clipping Rules
1. Add **`+4px` to `+8px` extra line-height** (`line-height: 1.55–1.65`) on all `[lang]:not([lang^="en"])` elements including banner names, buttons, labels, badges, inputs, and textareas so Telugu/Malayalam/Kannada/Devanagari ascenders and subscript ottulu/matras never collide.
2. **Never set `overflow: hidden` or fixed height** on text containers displaying Indic names, Call Card scripts, or open-item rows.
3. Keep **`letter-spacing: 0`** on all non-Latin scripts (tracking breaks Indic conjunct shaping).
4. Add `padding-block: var(--space-3)` minimum inside person banners and buttons to give top vowel signs and bottom strokes vertical breathing room.

---

## 6. Spacing Scale (`4px` Base Unit)

Use **only** the `4px` base scale (`--space-0` through `--space-24`). Never mix `2px`, `6px`, `10px`, `14px`, etc.

| Token | Value | Token | Value |
|---|---|---|---|
| `--space-0` | `0px` | `--space-6` | `24px` |
| `--space-1` | `4px` | `--space-8` | `32px` |
| `--space-2` | `8px` | `--space-10` | `40px` |
| `--space-3` | `12px` | `--space-12` | `48px` |
| `--space-4` | `16px` | `--space-16` | `64px` |
| `--space-5` | `20px` | `--space-24` | `96px` |

**Control & shell sizes:** Touch target minimum **`44×44px`**, standard button/input `44px`, compact icon button `44×44px` hit box, **Record CTA `88×88px` desktop (`72×72px` mobile)**, topbar `64px`, mobile bottom nav `64px` + safe area, tablet rail `80px`, desktop sidebar `232px` (`240px` max).

---

## 7. Borders, Radii & Hard Offset Shadows

- **Border width:** `2px solid var(--color-border)` (`#1A1433` light / `#F0ECFF` dark) on banners, cards, Call Card, inputs, buttons, and structural dividers. Inside the Cobalt Call Card, use crisp `1px` or `2px` horizontal rules (`--color-call-rule`).
- **Radii:**
  - `--radius-none`: `0px` (shell edges, table/list rows, Call Card internal rules)
  - `--radius-xs`: `4px` (status stamps, language tags, waveform bars)
  - `--radius-sm`: `8px` (person banner, Call Card, Capture block, inputs, standard buttons, modals, segmented controls)
  - `--radius-full`: `9999px` (**ONLY** on the circular Record button and circular member avatars)
- **Shadows (hard offset, buttons ONLY):**
  - `--shadow-btn`: `3px 3px 0 var(--color-border)`
  - `--shadow-btn-hover`: `4px 4px 0 var(--color-border)` (subtle lift on `@media (hover: hover) and (pointer: fine)` only)
  - `--shadow-btn-active`: `1px 1px 0 var(--color-border)` paired with `transform: translate(2px, 2px)` (feels like a mechanical PCO booth push-button)
  - `--shadow-card`: `none` (cards, banners, inputs, and Call Card sit **flat** inside their `2px` Ink/Chalk frame — zero soft grey shadows, zero drop blur!)

---

## 8. Layout & Navigation Shell

### App Shell (M3 Window Size Classes)
- **Desktop (`≥1200px`):** Solid Cobalt `#1F3FD1` left sidebar (`240px`) with GharLine wordmark, `Call desk`, `Family`, 1-click **Light / Dark toggle**, and quiet bottom Spend readout / language status (`11 Indian languages`).
- **Tablet (`600–1199px`):** Solid Cobalt `#1F3FD1` compact rail (`80px`) with icons + accessible labels, top Spend readout tucked quietly at top-right of main canvas.
- **Mobile (`<600px`):** Solid Cobalt top bar (`64px`, wordmark + theme toggle + quiet Spend readout) + fixed Cobalt bottom navigation bar (`64px` + `env(safe-area-inset-bottom)`). Zero horizontal overflow down to `320px`.

### Call Desk (`HomeView`) — Phase 1 (Active Redesign)
1. **Member Switcher Strip:** Horizontal scrollable row of compact square-ish tabs / circular monogram avatars coloured by member swatch (`0–5`), `2px` Ink/Chalk border on active tab, zero pill-everything bloat.
2. **Full-Width Person Name Banner:** Edge-to-edge (within main column padding) flat solid block using the active member's swatch colour (default Member 0: Marigold `#FFB000` with Ink `#1A1433` text), `2px` border, `8px` radius, **zero shadow**. Holds:
   - Circular member avatar (`9999px`, `2px` border)
   - Condensed heavy painted-sign `<h1>` name (`wdth 75`, `wght 800`)
   - Script/language & relationship tag (`4px` radius, sentence case)
   - Quiet `₹` **Spend readout** tucked in the top-right corner (`JetBrains Mono`, tabular nums, low visual weight — never a loud pill badge).
3. **60% / 40% Primary Split Below Banner** (`grid-template-columns: minmax(0, 3fr) minmax(0, 2fr)` at `≥1200px`, `gap: var(--space-6)`):
   - **Left Column (60%):**
     - **Capture Block** (`2px` border, `8px` radius, flat White / `#1A1433` surface): Text/note input + the **Record CTA** as the **single biggest control on the page** (circular Rani Pink `#C4116A`, White icon, `2px` border, hard offset button shadow, live elapsed `JetBrains Mono` timer + real mic-reactive waveform slot right beside it while recording).
     - **Open Items:** Section heading + Vermilion `#C92A10` open-count stamp (`4px` radius, White text), filter toggle (`Open` / `Done` — square `8px` border box, not pill), and hairline-divided list rows. Completed/saved confirmations flash Green `#0B7A55` w/ White text.
   - **Right Column (40%):**
     - **Sticky Cobalt Call Card** (`position: sticky; top: var(--space-6)`, solid Cobalt `#1F3FD1`, White text, `2px` border, `8px` radius, flat — zero shadow). Contains openers, editable spoken script (`rows={7}` minimum so Telugu/Indic lines don't clip), voice speaker selector, Read aloud CTA, and compact AudioBar. **Internal sections and lines are separated strictly by horizontal rules (`--color-call-rule`), NEVER nested sub-cards or boxes.**
4. **Band 2 Below Split:** Recent moments (hairline-divided chronological list with deduplicated tags) paired with the cleanly separated **Post-call debrief** block (`--color-surface-subtle` / `#1A1433` flat well, `2px` border).

### Family Directory (`ProfilesView`) — Phase 2 (Wait for User OK)
> **Status:** Documented as **Phase 2 spec only — do NOT modify `ProfilesView.tsx` until explicitly approved by the user.**
>
> Planned layout: Hand-painted STD/PCO yellow-pages **Family phone directory** — indexed list rows separated by `2px` Ink/Chalk rules, each row carrying its member swatch square (`0–5`), circular avatar, condensed heavy name, language + relationship label, and open-item count stamp (`Vermilion`). Selecting a member updates a sticky flat detail sheet (`8px` radius, `2px` border) with speaking tone selector, memory notes, colour swatch preview, and guarded delete confirmation modal.

---

## 9. Signature Detail — Real Mic-Reactive Waveform

The **sole** animated flourish in the entire interface:
- Driven by real microphone amplitude via the **Web Audio API** (`AudioContext` + `AnalyserNode` reading `getByteTimeDomainData` / `getByteFrequencyData` inside `requestAnimationFrame`).
- **Displayed strictly while recording** (hidden or replaced by a static flat baseline rule when idle — never fake CSS-looping bars!).
- Vertical solid flat bars (`4px` radius, Rani Pink `#C4116A` or White on Cobalt, zero glow, zero gradient) resizing directly from live audio samples.
- Cleanly stops `requestAnimationFrame` and disconnects/closes `AudioContext` on stop/unmount.
- Under `prefers-reduced-motion: reduce`, swap oscillating multi-bar animation for a single steady numeric timer + step-sampled horizontal level meter so users sensitive to motion still get real mic confirmation.

**No other decorative animation:** no pulsing rings, no shimmer bounces, no floating shapes, no parallax, no elaborate mount cascades. Button press shift (`translate(2px, 2px)`) and instant state swaps are crisp and mechanical.

---

## 10. Component States (M3 State-Layer Bar)

Every interactive control must implement:
- **`default`:** Flat solid fill, `2px` border, hard `3px 3px 0` offset shadow (buttons only).
- **`hover` (`@media (hover: hover) and (pointer: fine)`):** Distinct darker/tonal solid step (see Section 2 hover tokens) + `4px 4px 0` button shadow; links show solid underline.
- **`focus-visible`:** Unmistakable **`3px` solid outline** (`offset: 2px`) — Cobalt `#1F3FD1` on light surfaces, Marigold `#FFB000` on Cobalt shell/Call Card and across Dark theme. Never `outline: none` without a visible replacement.
- **`active` / pressed:** Buttons shift `translate(2px, 2px)` with shadow collapsing to `1px 1px 0`.
- **`disabled`:** Reduced opacity (`0.45` only when label still reads cleanly or muted surface fill + `cursor: not-allowed`, shadow removed, zero hover/press shift).
- **`loading`:** Dimension-stable flat skeleton blocks matching exact layout height (no empty-state flash, no swirling rainbow spinners).
- **`error`:** Vermilion `#C92A10` solid banner/border with White text (Light/Dark block) or `#FF826B` text on Dark ink ground, accompanied by explicit recovery text + icon (never colour alone!).

---

## 11. Responsive & Mobile Rules

- **Breakpoints:** Mobile `<600px`, Tablet `600–1199px`, Desktop `≥1200px`.
- **No horizontal overflow down to `320px`** — test `390×844` and `320×568` with long Indic names and URLs (`overflow-wrap: anywhere; min-width: 0;` on all grid/flex children).
- **Single-column stacking (`<1200px`):** Member switcher → full-width person banner → Capture block (Record CTA stays huge at `72×72px`+) → Cobalt Call Card → Open Items → Recent moments → Debrief.
- **Hit targets:** Every button, icon trigger, nav item, checkbox/toggle, and avatar selector is **`≥44×44px`**.
- **200% text scaling:** No clipped headings, wrapped buttons grow cleanly (`min-height`, never fixed `height`), flexible `grid`/`flex` gaps prevent overlap.

---

## 12. Accessibility & ARIA Contract

- **Screen readers / VoiceOver:** Landmarks (`nav`, `main`, `aside`), single `<h1>` (person banner name on Call desk), labelled Record button (`aria-label` reflects idle vs recording state + live timer region via `aria-live="polite"` without spamming per-second chatter), `aria-pressed` on filter/theme toggles, `aria-current="page"` on active nav item.
- **Live script language tagging:** Set `lang={profile.language}` accurately on person names, Open Items, spoken Call Card scripts, and Recent moments so `Anek <Script>` selection, Indic `+4px` line-height, and screen-reader pronunciation all fire automatically.
- **Colour independence:** Open/urgent items, saved/done items, errors, and recording state ALWAYS pair colour with text label and/or crisp vector icon.
- **Reduced motion:** Respect `@media (prefers-reduced-motion: reduce)` globally (instant transitions, waveform simplified to static level meter + timer).

---

## 13. Post-Build Audit & Anti-Slop Checklist

Run this check across **both Light and Dark modes** after building or editing UI:

- [ ] **No AI slop:** Zero gradients, zero glassmorphism, zero soft grey shadows, zero emoji icons, zero pill-everything buttons/badges, zero ALL-CAPS tracked-out eyebrow labels, zero purple/blue SaaS cliché, zero warm-cream + terracotta cliché.
- [ ] **Exact flat painted-sign palette:** Cobalt `#1F3FD1` shell + sticky Call Card, Marigold `#FFB000` default banner (Ink text), Rani Pink `#C4116A` Record CTA (White text), Vermilion `#C92A10` urgent/open (White text), Green `#0B7A55` saved/done (White text), Ink `#1A1433` borders/text on White `#FFFFFF`; Dark parity crisp on `#120E24` with `#F0ECFF` borders.
- [ ] **Zero forbidden contrast pairs:** White never sits on Marigold; Ink never sits on Cobalt/Rani/Vermilion/Green; Marigold small text never sits on `#1F3FD1`; raw saturated tokens never sit as small text on `#120E24`.
- [ ] **Per-member colour swatches (0–5):** All 6 member slots pass ≥7.2:1 with Ink (`#1A1433` / `#120E24`) and stay distinct from core semantic controls.
- [ ] **Anek variable fonts verified:** All 10 family names load HTTP 200 (`Anek Bangla` & `Anek Odia`, NOT Bengali/Oriya), condensed heavy (`wdth 75`, `wght 800`) on person banner names, body text `≥16px`, `JetBrains Mono` strictly for ₹ spend / timers / model IDs.
- [ ] **Indic non-clipping:** `+4px` to `+8px` extra line-height and `letter-spacing: 0` on `[lang]:not([lang^="en"])`; zero clipped Telugu/Devanagari/Malayalam glyphs in banners, buttons, or `rows={7}` Call Card script.
- [ ] **Flat geometry & hard shadows:** `2px` solid structural borders everywhere; `4–8px` square corners (`9999px` ONLY on Record button and avatars); hard offset shadows on **buttons ONLY**.
- [ ] **Call desk layout fidelity:** Full-width person name banner, 60%/40% split below (Capture + Open Items left, sticky Cobalt Call Card right), Record button is the biggest control, Call Card lines separated by horizontal rules (not nested boxes), quiet Spend readout tucked in corner.
- [ ] **Phase 2 respected:** `ProfilesView.tsx` untouched until explicit user approval.
- [ ] **Signature motion check:** Real mic-reactive waveform animates ONLY while recording (verified live or via mock stream check); zero other decorative animations; reduced-motion honoured.
- [ ] **States & HIG bar:** All states implemented (`default`, `hover`, `focus-visible`, `active`, `disabled`, `loading`, `error`); `44×44px` minimum hit targets; `200%` text scaling clean; single `4px` spacing scale throughout.
- [ ] **Verification gate:** `tsc --noEmit && vite build` clean, real browser screenshots inspected in Light & Dark at desktop (`1440×900`), tablet (`768×1024`), and mobile (`390×844` + `320px` overflow check).
