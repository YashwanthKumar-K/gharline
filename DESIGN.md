# DESIGN.md — GharLine Design System

> **Visual Direction:** *Indian Phone Booth & Hand-Painted Shop Signs (Refined Single-Header Edition)* — STD/PCO cobalt header and call card, marigold person banner and active tab, rani-pink record button ONLY, vermilion urgent stamps, green saved/done confirmations, and crisp flat surfaces inside `2px` borders. Built on Google Material Design 3 structure + Apple HIG usability/accessibility (`44×44px`+ hit targets, `200%` text scaling, contrast floors, visible focus rings, reduced motion, VoiceOver/ARIA labeling).
> **Typography:** `Anek` variable font family (Latin + 9 Indic scripts covering all 11 GharLine Indian languages) with condensed heavy painted-sign names (`56px` desktop / `40px` mobile, `wdth 75`, `wght 800`), `16px` body/inputs, and **`14px` absolute floor** (nothing smaller). `JetBrains Mono` strictly for ₹ spend, timers, and model IDs.
> **Theme Polarity:** **Light Mode is the default** (`data-theme="light"`, flat loud Indian Phone Booth style). A 1-click **Light / Dark theme toggle** persisted in `localStorage` switches to the **Pure OLED Black + Frosted Glass Dark Mode** exception below (pre-paint `<head>` script prevents reload flash).

---

## 1. Visual Direction & Hard Rules

Loud, honest, flat painted colour blocks inspired by Indian STD/PCO booths and hand-painted street shop boards — tightened into a calm, spacious single-header Call desk where the typing box and the top of Open items sit immediately above the fold at `1920×900`.

**Non-negotiable visual constraints (Light Mode default; see Dark Mode OLED Glass exception in Section 2):**
- **Light Mode: flat solid colour only** — zero gradients, zero glassmorphism, zero frosted blur overlays. *(Exception: Dark Mode intentionally uses pure OLED black `#000000` with subtle frosted glass surfaces, documented in Section 2.)*
- **No sidebar, no second title bar** — a single `72px` Cobalt header drives all navigation.
- **Rani Pink (`#C4116A`) is reserved for the record button ONLY** (never scattered across badges, borders, or secondary CTAs).
- **`2px` solid borders** (`#1A1433` in Light; `#3A3266` card borders in Dark, with higher-contrast Chalk/tint boundaries on interactive controls — see Section 4).
- **Hard offset shadows on buttons ONLY** (`3px 3px 0` / `4px 4px 0`; never on cards, banners, inputs, header, or Call card). **Zero soft grey drop shadows.**
- **`6px` square corners** on cards, banners, header tabs, inputs, and standard buttons (`4px` optional only for small inline status tags). **Circular (`9999px`) ONLY on the `88px` Record button and member avatars.**
- **Zero emoji as icons** — crisp monochrome vector icons (`lucide-react` or inline SVG).
- **Two deliberate craft animations only:** (1) real microphone-reactive waveform while recording, and (2) stroke-only **muggu / kolam** line drawing (see Section 9). **No other decorative animation.**

---

## 2. Colour System

### Light Theme (Default)

Page `#FFFFFF`, surfaces `#FFFFFF`, text & borders `#1A1433`. Every pair verified with Python WCAG 2.1 luminance formula.

| Token | Hex | Paired FG / BG | Ratio (Grade) | Role |
|---|---|---|---|---|
| `--color-cobalt` | `#1F3FD1` | `#FFFFFF` on `#1F3FD1` | `7.81:1` (AAA) | Single `72px` header & sticky Call card |
| `--color-cobalt-hover` | `#1934B3` | `#FFFFFF` on `#1934B3` | `9.62:1` (AAA) | Hover state on Cobalt header items |
| `--color-cobalt-deep` | `#122994` | `#FFFFFF` on `#122994` | `11.86:1` (AAA) | Recessed AudioBar backing inside Cobalt Call card |
| `--color-on-cobalt-muted` | `#E0E6FF` | `#E0E6FF` on `#1F3FD1` | `6.29:1` (AA) | Inactive header labels & secondary Call card copy |
| `--color-call-rule` | `#B8C4FF` | `#B8C4FF` on `#1F3FD1` | `4.60:1` (AA) | Horizontal divider rules inside Cobalt Call card (no nested boxes) |
| `--color-marigold` | `#FFB000` | `#1A1433` on `#FFB000` | `9.62:1` (AAA) | Default person banner (Member 0), active nav tab, Call card CTA |
| `--color-rani` / `--color-record` | `#C4116A` | `#FFFFFF` on `#C4116A` | `5.78:1` (AA) | **`88px` circular Record button ONLY** |
| `--color-rani-hover` | `#A30E58` | `#FFFFFF` on `#A30E58` | `7.61:1` (AAA) | Record button hover |
| `--color-rani-pressed` | `#8A0B4A` | `#FFFFFF` on `#8A0B4A` | `9.43:1` (AAA) | Record button active/pressed |
| `--color-vermilion` / `--color-urgent` | `#C92A10` | `#FFFFFF` on `#C92A10` | `5.49:1` (AA) | Urgent / Open items header & error banners |
| `--color-vermilion-hover` | `#A8220C` | `#FFFFFF` on `#A8220C` | `7.24:1` (AAA) | Urgent / destructive button hover |
| `--color-green` / `--color-saved` | `#0B7A55` | `#FFFFFF` on `#0B7A55` | `5.34:1` (AA) | Saved / Done header, badges & primary save buttons |
| `--color-green-hover` | `#085F42` | `#FFFFFF` on `#085F42` | `7.70:1` (AAA) | Saved / confirm button hover |
| `--color-ink` | `#1A1433` | `#1A1433` on `#FFFFFF` | `17.62:1` (AAA) | Primary text, `2px` borders, hard button offset shadows |
| `--color-on-surface-muted` | `#4A4266` | `#4A4266` on `#FFFFFF` | `9.28:1` (AAA) | Secondary copy, timestamps, `14px` helper text |
| `--color-placeholder` | `#635B7D` | `#635B7D` on `#FFFFFF` | `6.32:1` (AA) | Input/textarea placeholders |
| `--color-surface` | `#FFFFFF` | Page & card surface | `17.62:1` w/ Ink | Main page ground, Capture block, Open items, Debrief inputs |
| `--color-focus-ring` | `#1F3FD1` | On `#FFFFFF` (`#FFB000` on Cobalt) | `7.81:1` / `4.26:1` (UI ≥3:1) | `3px` solid `:focus-visible` outline (`offset: 2px`) |

### Dark Theme — Pure OLED Black + Frosted Glass Exception (`data-theme="dark"` or `auto` + OS dark)

> **Documented Exception to the Flat-Only Rule:** While **Light Mode (default)** remains strictly flat Indian Phone Booth blocks (`#FFFFFF` / `#1A1433`, zero blur, hard button offset shadows), **Dark Mode** intentionally transitions to **pure OLED black (`#000000`)** with **translucent frosted Glass UI surfaces** so pixels stay truly off on OLED panels while layering content calmly above the subtle corner kolam motif. Hard chalk offset shadows are replaced in Dark Mode by crisp hairline glass borders (`rgba(255, 255, 255, 0.16)`) and subtle `inset 0 1px 0 rgba(255, 255, 255, 0.12)` top highlights. All colour-role rules remain strictly intact: **Rani Pink (`#C4116A`) on the Record button ONLY**, **Marigold (`#FFB000` w/ `#000000` ink)** for active tab/banner/CTA, **Green (`#0B7A55`)** & **Vermilion (`#C92A10`)** high-contrast semantic states, and zero decorative gradients or emoji.

| Token | Value | Paired FG / BG | Ratio (Grade) | Role |
|---|---|---|---|---|
| `--color-surface` | `#000000` | `#FFFFFF` on `#000000` | `21.00:1` (AAA) | Pure OLED black page ground (`theme-color: #000000`) |
| `--color-surface-elevated` | `rgba(255, 255, 255, 0.06)` | `#FFFFFF` on glass (`#0F0F0F` over `#000000`) | `19.17:1` (AAA) | Frosted glass cards & inputs (`blur(20px) saturate(150%)`) |
| `--color-surface-subtle` | `rgba(255, 255, 255, 0.09)` | `#FFFFFF` on glass (`#171717` over `#000000`) | `17.93:1` (AAA) | Secondary glass surfaces, hovered rows, active wells |
| `--color-on-surface-muted` | `#D1D1D6` | On `#000000` / glass `0.06` / glass `0.09` | `13.80:1` / `12.60:1` / `11.78:1` (AAA) | Helper copy, timestamps, quiet labels |
| `--color-placeholder` | `#A1A1AA` | On glass `0.06` / glass `0.09` | `7.48:1` / `7.00:1` (AAA) | Input/textarea placeholders |
| `--color-border` (glass) | `rgba(255, 255, 255, 0.16)` | Hairline glass edge + `inset 0 1px 0 rgba(255,255,255,0.12)` | Decorative* | Card, header, bottom-nav & divider rims |
| `--color-border-strong` (controls) | `rgba(255, 255, 255, 0.38)` | On `#000000` / glass `0.06` / glass `0.09` | `3.39:1` / `3.54:1` / `3.57:1` (UI AA) | Required `>=3:1` interactive input & button borders |
| `--color-btn-disabled-*` | `#1C1C1E` / `#A3A3AD` / `#666666` | Text on `#1C1C1E` / border on `#000000` | `6.81:1` (AA) / `3.66:1` (UI AA) | Flat high-contrast disabled button state |
| `--color-shell` (sticky header/nav) | `rgba(12, 24, 79, 0.78)` | `#FFFFFF` over `#000000` / over `#FFB000` | `17.88:1` / `11.17:1` (AAA) | Matches `rgba(31,63,209,0.38)` over `#000000`; preserves `>=11:1` contrast even when Marigold scrolls beneath |
| `--color-call-card` | `rgba(31, 63, 209, 0.32)` | `#FFFFFF` over `#000000` | `17.59:1` (AAA) | Translucent cobalt glass Call card & Docs audio well (`#E0E6FF` muted `14.18:1`) |
| `--color-audio-bg` | `rgba(0, 0, 0, 0.42)` | `#FFFFFF` over Call card | `19.27:1` (AAA) | Recessed AudioBar glass inside Call card |
| `--color-marigold` | `#FFB000` | `#000000` on `#FFB000` | `11.46:1` (AAA) | Default person banner, active nav tab, Before-you-call header & Call CTA |
| `--color-rani` (fill) | `#C4116A` | `#FFFFFF` on `#C4116A` | `5.78:1` (AA) | `88px` Record button / mobile Record dock ONLY |
| `--color-vermilion` (fill) | `#C92A10` | `#FFFFFF` on `#C92A10` | `5.49:1` (AA) | Urgent / Open header & error banners |
| `--color-green` (fill) | `#0B7A55` | `#FFFFFF` on `#0B7A55` | `5.34:1` (AA) | Saved / Done header & save buttons |
| `--color-link-text` | `#8EA6FF` | On `#000000` / glass `0.09` | `9.05:1` / `7.72:1` (AAA) | Inline Cobalt links & accents on OLED black |
| `--color-urgent-text` | `#FF826B` | On glass `0.09` | `7.39:1` (AAA) | Inline urgent/error text & due avatar ring (`8.66:1` on `#000000`) |
| `--color-saved-text` | `#3CE0A5` | On glass `0.09` | `10.58:1` (AAA) | Inline saved/done text & fresh avatar ring (`12.40:1` on `#000000`) |
| `--color-ring-warm` | `#FFB000` | On `#000000` (`#A86F00` in Light = `4.25:1`) | `11.46:1` (AAA) | 3–4 day warm avatar ring stroke |
| `--color-focus-ring` | `#FFB000` | On `#000000` / glass `0.09` / cobalt `0.34` | `11.46:1` / `9.79:1` / `9.45:1` (UI AA+) | `3px` solid `:focus-visible` outline (`offset: 2px`) |

*\*Dark glass border note:* `rgba(255, 255, 255, 0.16)` (`1.56:1` on glass `0.06`) is reserved strictly for structural card edges and dividers paired with the inner top highlight and translucent surface shift; all interactive inputs, focus rings, and buttons use `rgba(255, 255, 255, 0.38)` (`3.39:1`–`3.57:1`) or `#666666+` (`3.66:1` on `#000000`) to meet WCAG 1.4.11 (`>=3:1`). For `.swipe-item-card`, an opaque-tinted dark backing (`rgba(15, 15, 17, 0.96)`) prevents the green/marigold swipe actions underneath from bleeding through at rest.

---

## 3. Per-Member Painted-Sign Colour Swatches

Assigned deterministically by member slot (`index % 6`) for the person banner, avatar fill, and member switcher buttons (switcher hidden when only 1 member exists).

| Slot | Swatch Name | Background | Light FG (`#1A1433`) | Light Ratio | Dark FG (`#120E24`) | Dark Ratio |
|---|---|---|---|---|---|---|
| `0` | **Marigold** (default) | `#FFB000` | `#1A1433` | `9.62:1` (AAA) | `#120E24` | `10.29:1` (AAA) |
| `1` | **Peacock Teal** | `#00C2B8` | `#1A1433` | `7.89:1` (AAA) | `#120E24` | `8.45:1` (AAA) |
| `2` | **Parrot Green** | `#7ED93A` | `#1A1433` | `9.96:1` (AAA) | `#120E24` | `10.66:1` (AAA) |
| `3` | **Lotus Pink** | `#FF80B8` | `#1A1433` | `7.58:1` (AAA) | `#120E24` | `8.11:1` (AAA) |
| `4` | **Chalk Sky** | `#5CB8FF` | `#1A1433` | `8.19:1` (AAA) | `#120E24` | `8.76:1` (AAA) |
| `5` | **Mango Orange** | `#FF8533` | `#1A1433` | `7.26:1` (AAA) | `#120E24` | `7.77:1` (AAA) |

---

## 4. WCAG 2.1 Contrast Verification & Forbidden Pairs

**Core Light pairs — all pass ≥4.5:1:**
Cobalt + White `7.81:1` (AAA) · Marigold + Ink `9.62:1` (AAA) · Rani Pink + White `5.78:1` (AA) · Vermilion + White `5.49:1` (AA) · Green + White `5.34:1` (AA) · Ink + White `17.62:1` (AAA).

**Forbidden pairs (under `4.5:1` for text or `3:1` for UI control boundaries):**

| Forbidden Pair | Ratio | Safe Replacement |
|---|---|---|
| White `#FFFFFF` on Marigold `#FFB000` | `1.83:1` (FAIL) | Always Ink `#1A1433` (or `#120E24` in dark). |
| Ink `#1A1433` on Cobalt `#1F3FD1` | `2.26:1` (FAIL) | Always White `#FFFFFF` (`7.81:1`). |
| Ink `#1A1433` on Rani / Vermilion / Green | `3.05` / `3.21` / `3.30:1` | Always White `#FFFFFF` (`5.34`–`5.78:1`). |
| Marigold `#FFB000` small text on Cobalt `#1F3FD1` | `4.26:1` (AA-lg/UI) | Focus rings / large icons only; small text must be White (`7.81:1`) or on `#122994` (`6.47:1`). |
| `#3A3266` alone as input border or button shadow on `#120E24`/`#1C1636` | `1.64` / `1.50:1` | Use `#6B5FA8` (`3.14:1`) or Chalk `#F0ECFF` (`14.91:1`) for interactive control edges & button shadows. |
| Raw `#1F3FD1` / `#C4116A` / `#C92A10` / `#0B7A55` text on `#120E24` | `2.41`–`3.53:1` | Use `#94A8FF` / `#FF75B6` / `#FF826B` / `#3CE0A5` (`6.96`–`10.18:1`). |

---

## 5. Typography — Anek Variable Family (11 Languages)

All UI and display copy uses the **`Anek`** variable font family (`wdth 75..125`, `wght 400..800`).

**Verified Google Fonts family names (HTTP 200 confirmed):**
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
- Monospace (`--font-mono`): `'JetBrains Mono', ui-monospace, monospace` (`wght 400..600`, no `wdth` axis) — strictly for quiet `₹` spend, timers, and model IDs.

**Desktop Type Scale (`14px` absolute floor — NOTHING smaller!):**

| Role | Size / Line-Height | Weight / Width | Usage |
|---|---|---|---|
| `person-name` | **`56px`** desktop / **`40px`** mobile (`line-height: 1.08–1.25` Indic) | `800` / `wdth 75` | Heavy condensed painted-sign person name inside banner |
| `person-script-name` | **`32px`** desktop / **`24px`** mobile (`line-height: 1.35`) | `700` / `wdth 85` | Native Indic script name beside English name |
| `heading` | **`24px`** (`1.5rem`, `line-height: 1.25`) | `700–800` / `wdth 85–95` | Page & card headings (`Capture`, `Open items`, `Call card`, `Debrief`) |
| `call-card-local` | **`22px`** (`1.375rem`, **`line-height: 1.6`**) | `600` / `wdth 100` | Telugu / active Indic opener & key spoken lines inside Call card |
| `call-card-en` | **`15px`** (`0.9375rem`, `line-height: 1.5`) | `400` / `wdth 100` | English translation directly beneath each Call card opener |
| `body` / `input` | **`16px`** (`1rem`, `line-height: 1.5`) | `400–600` / `wdth 100` | Body prose, textareas, inputs, buttons, Open item rows (`max-width: 68ch`) |
| `helper` / `floor` | **`14px`** (`0.875rem`, `line-height: 1.45`) | `500–600` / `wdth 100` | **Hard minimum size** for timestamps, labels, quiet Spend readout, tags |

### Indic Non-Clipping Rules
1. Route matching `Anek <Script>` first via `:lang(...)` selectors before `'Anek Latin'`.
2. Add generous vertical line-height (`1.6` on Call card Indic text, `1.25–1.45` on banners/labels/inputs) and `letter-spacing: 0` on all `[lang]:not([lang^="en"])` elements.
3. Never set `overflow: hidden` or fixed tight heights on text containers displaying Indic scripts.

---

## 6. Spacing Scale (`8px` Rhythm on `4px` Base)

Workspace spacing moves strictly in **`8px` steps** (multiples of the `4px` base unit in `AGENTS.md` — no `2px`, `6px`, `10px`, `14px` spacing):
- `8px` (`--space-2`): tight inline icon/label gaps, stacked helper gaps
- `16px` (`--space-4`): form field gaps, compact mobile padding, button row gaps
- **`24px` (`--space-6`): standard padding inside cards AND gap between cards/columns**
- `32px` (`--space-8`): major section separation
- `48px` (`--space-12`): control height (`48px` tall buttons & inputs)
- `72px` (`--space-16` + `8px`): single Cobalt header height
- `88px`: circular Record button diameter (`88×88px`)

**Container width:** Max content width **`1400px` centered** (`margin-inline: auto; padding-inline: 24px` desktop, `16px` mobile).

---

## 7. Borders, Radii & Hard Offset Shadows

- **Borders:** `2px solid` on header bottom edge, person banner, cards, inputs, buttons, and Open item row dividers. Inside the Cobalt Call card, use horizontal rules (`1px solid var(--color-call-rule)`) — **zero nested boxes**.
- **Radii:**
  - `6px` (`--radius-card` / `--radius-btn`): cards, person banner, inputs, header tabs, buttons, modals, segmented toggles.
  - `4px`: compact inline status stamps only.
  - `9999px`: **ONLY** on the `88px` circular Record button and circular member avatars.
- **Shadows (hard offset on buttons ONLY):**
  - Default button: `3px 3px 0 var(--color-border-shadow)` (`#1A1433` light / `#F0ECFF` dark)
  - Record hero button: `4px 4px 0 var(--color-border-shadow)`
  - Active/pressed button: `transform: translate(2px, 2px); box-shadow: 1px 1px 0 var(--color-border-shadow);`
  - Cards, person banner, Call card, header, inputs: **`box-shadow: none`**.

---

## 8. Layout — Single-Header Call Desk

### Navigation Shell (NO Sidebar, NO Second Title Bar)
- **Desktop & Tablet (`>=600px`):** **Single `72px` Cobalt `#1F3FD1` header** across the full width containing:
  1. Left: GharLine wordmark/logo
  2. Center-left: `Call desk` / `Family` nav tabs (**Marigold `#FFB000` fill + Ink `#1A1433` text on active tab**, `48px` tall, `6px` corners)
  3. Right: 1-click **Light / Dark theme toggle** + **quiet `Spend ₹...` readout** (`14px` mono, low visual weight, popover upward/downward cleanly inside viewport)
- **Mobile (`<600px`):** Compact Cobalt top bar (logo, theme toggle, quiet Spend readout) + fixed Cobalt bottom bar with `Call desk` and `Family` tabs (`>=48px` targets + `env(safe-area-inset-bottom)`). Zero overflow down to `320px`.

### Call Desk (`HomeView`) — Phase 1
1. **Single Person Banner (`~120px` min-height, full width inside `1400px` container):** Solid active member swatch colour (Member 0: Marigold `#FFB000` w/ `#1A1433` Ink text), `2px` border, `6px` corners, flat.
   - **Left:** Circular member avatar + **`56px` heavy condensed English name** + **`32px` native script name** + `14px` clean metadata (relationship, language desk, last call, memory count).
   - **Right:** Member switcher buttons — **hidden entirely when only 1 family member exists**.
2. **60% / 40% Split Below Banner** (`gap: 24px`, `minmax(0, 3fr) minmax(0, 2fr)` on desktop `>=900px`):
   - **Left (60%):**
     - **Capture card (`24px` padding):** Horizontal row with the **`88px` circular Rani Pink `#C4116A` mic-only Record button** (no cluttered text squeezed inside the circle!), its clear label (`Record voice note`) + `Upload clip` button (`48px` tall) right beside it, followed immediately by the `16px` typing box (`resize: none`) and `48px` tall Green `#0B7A55` `Save note` button.
     - **Open items card:** Solid Vermilion `#C92A10` header (`24px` bold white title + open count), `48px` filter toggle & `+ Add item`, flat hairline-ruled rows. **At `1920×900`, the Capture typing box AND the top of Open items sit visible without scrolling.**
     - **Recent moments** directly below (rule-separated list, deduplicated tags).
   - **Right (40%, sticky below `72px` header):**
     - **Cobalt `#1F3FD1` Call card (`24px` padding):** White text, `2px` border, `6px` corners. Openers display **`22px` semibold Indic (`line-height: 1.6`)** over **`15px` English**, lines separated by **horizontal rules (no nested boxes)**. Includes editable spoken script (`rows={7}`, `16px`, crisp white surface), voice selector (`48px`), `Read card aloud` (`48px` Marigold button), and compact AudioBar.
3. **Post-call Debrief** below Band 1: Solid Green `#0B7A55` header strip, compact record trigger (smaller than the `88px` hero), `16px` textarea, `48px` `Save debrief` button, rule-separated debrief history.

### Family Directory (`ProfilesView`) — Phase 2 (Waiting for User OK)
> **Status:** Do NOT redesign `ProfilesView.tsx` until explicitly approved by the user. Planned layout: hand-painted STD/PCO yellow-pages directory inside the single `72px` Cobalt header with swatch-striped rows and sticky detail sheet.

---

## 9. Signature Detail — Real Mic-Reactive Waveform

The **sole** decorative/dynamic visual effect in GharLine:
- Driven strictly by live mic audio (`AudioContext` + `AnalyserNode` via `requestAnimationFrame`) inside `VoiceRecorder.tsx`.
- Shown **only while recording** (flat baseline/hidden when idle — never fake looping bars).
- Crisp flat rectangular bars (zero gradients, glow, blur, or `Math.random`).
- Cleanly disconnects nodes, cancels RAF, and closes `AudioContext` on stop/error/unmount.
- Respects `prefers-reduced-motion: reduce` (gentle ~4 Hz RMS level meter + mono elapsed timer).

### Muggu / Kolam Background Detail & Animation
One original **8-fold symmetrical (`D8`) layered inline SVG** motif (**zero downloaded images**), rendered behind content with `pointer-events: none` and `aria-hidden="true"`:
1. Center *pulli* dot grid
2. Looping *sikku* lines wrapping the dots
3. Ring of **8 lotus petals**
4. Outer edge of small curls and dots

- **Placement & colour:**
  - **Marigold person banner:** large (`~1.6×` banner height, clipped top & bottom by banner edge, clear of name and member switcher); **white lines at `55%`** (`rgba(255, 255, 255, 0.55)`) with small **marigold & pink dots**.
  - **Page corners (desktop/tablet `>=640px`):** same 8-fold motif in **single colour at `8%` opacity** — Ink `#1A1433` light (`rgba(26, 20, 51, 0.08)`), Lavender `#F4F1FF` dark (`rgba(244, 241, 255, 0.08)`); one large partly cut off at bottom-right and one smaller at top-left (no whole-screen tiling).
  - **Header bottom edge:** thin repeating inline-SVG kolam border (`12px` tall) along the bottom edge of the `72px` Cobalt header.
  - **Mobile (`<640px`):** show **only** the banner motif (hide page-corner motifs).
- **Line-only animation (replaces "No animation" for kolam only):**
  - **Page load (`~3s` total):** pulli dots appear **center-outward**, then each layer draws in turn (sikku lines → 8 lotus petals → outer curls & dots) with a **small bright leading point** tracking the active stroke tip (`getPointAtLength`), then holds still.
  - **Recording voice note:** while recording, the **8 lotus petals fill and fade with real mic volume** (via `AnalyserNode` RMS level ref — zero fake pulsing); fades back to `0` and holds still on stop.
  - **Switching family member:** single **`1.5s`** layered redraw on the banner motif.
  - **Constraints:** zero position, scale, or rotation animation; text and buttons never wait for the kolam; under `@media (prefers-reduced-motion: reduce)`, display the finished kolam statically (no leading dots, petal fills `0`).

---

## 10. Component States (M3 + HIG)

- **`default`:** Flat solid fill, `2px` border, hard offset shadow on buttons only.
- **`hover` (`@media (hover: hover) and (pointer: fine)`):** Distinct darker solid token + `4px 4px 0` button shadow; underline on links.
- **`focus-visible`:** `3px` solid outline (`offset: 2px`) — Cobalt `#1F3FD1` on light surfaces, Marigold `#FFB000` on Cobalt and across Dark theme.
- **`active`:** Mechanical button shift `translate(2px, 2px)` collapsing hard shadow to `1px 1px 0`.
- **`disabled`:** Solid flat muted button fill (no muddy opacity wash), `box-shadow: none`, `cursor: not-allowed`, contrast ≥4.5:1.
- **`loading`:** Flat dimension-stable skeleton blocks + functional `Loader2` spinner on async triggers only.
- **`error`:** Vermilion `#C92A10` solid block w/ White text (or `#FF826B` text on `#1C1636` dark surface), explicit recovery text + icon.

---

## 11. Responsive & Mobile Rules

- **Desktop (`>=1200px`):** `1400px` centered container, single `72px` Cobalt header, `~120px` banner (`56px` name / `32px` script), 60%/40% split, sticky Call card; typing box + top of Open items visible at `1920×900`.
- **Tablet (`600–1199px`):** Single `72px` Cobalt header, `60%/40%` at `>=900px` / stacked below `900px`.
- **Mobile (`<600px`, tested down to `320px`):** Single column, Cobalt top bar + bottom bar tabs (`Call desk` / `Family`), **`40px` person name** / `24px` script name, `48px` buttons/inputs, zero horizontal overflow.
- **200% text scaling:** `min-height` (never fixed text heights) and wrapping flex/grid layouts prevent clipping.

---

## 12. Accessibility & ARIA Contract

- Single `<h1>` (person banner name on Call desk), semantic `<header>`, `<nav>`, `<main>`, `<section>`.
- `88px` mic-only Record button carries explicit `aria-label` (idle vs recording + elapsed time) + `aria-busy` while transcribing; non-spamming `aria-live="polite"` notices.
- `lang={profile.language}` and `detectIndicLang(...)` on Indic names, scripts, and moments for font selection, non-clipping line-height, and pronunciation.
- `aria-current="page"` on active header/bottom-bar tab; `aria-pressed` on theme/filter toggles.
- Colour never carries meaning alone (always paired with text/icon). Global `@media (prefers-reduced-motion: reduce)` respected.

---

## 13. Post-Build Audit & Anti-Slop Checklist

- [ ] **Single `72px` Cobalt header ONLY** — no sidebar, no second title bar; Marigold `#FFB000` active tab, theme toggle, quiet `Spend` readout at right.
- [ ] **Person banner (`~120px`)** — `56px` heavy condensed name (`40px` mobile), `32px` script name, member switcher hidden when only 1 member exists.
- [ ] **Rani Pink (`#C4116A`) strictly on the Record button ONLY** (`88px` mic-only circle, label & `Upload clip` beside it).
- [ ] **Above-the-fold check (`1920×900`):** Capture typing box AND top of Open items visible without scrolling.
- [ ] **60%/40% split & sticky Cobalt Call card:** Telugu `22px` semibold `line-height: 1.6`, English `15px`, horizontal rules (no nested boxes), `rows={7}` script box cleanly readable.
- [ ] **Sizes & spacing:** `24px` card headings, `16px` body/inputs, **`14px` absolute floor** (zero smaller text), `48px` buttons & inputs, `8px` spacing rhythm (`24px` inside & between cards), `1400px` centered max-width.
- [ ] **Exact Light & Dark tokens:** Light `#FFFFFF` / `#1A1433` (flat Indian Phone Booth default); Dark `#000000` pure OLED black + frosted Glass UI (`rgba(255,255,255,0.06)`–`0.09`, `blur(20px) saturate(150%)`, cobalt glass header `rgba(12,24,79,0.78)` & Call card `rgba(31,63,209,0.32)`, hairline `0.16` borders, inner top highlight `0.12`, interactive control edges `rgba(255,255,255,0.38)` / `#666666+` `>=3:1`, `#FFFFFF` / `#D1D1D6` text, `theme-color: #000000`).
- [ ] **Shapes & motion:** Light Mode uses `2px` borders, `6px` corners (`9999px` only Record button + avatars), hard offset shadows on buttons ONLY, zero gradients/soft shadows/glass/emoji. Dark Mode replaces hard button shadows with frosted glass + subtle inner top highlight. Both preserve real mic-reactive waveform + 8-fold layered muggu/kolam (`1.6×` banner white `55%` w/ marigold+pink dots, `8%`–`12%` single-colour corners, `12px` header border, `~3s` layered draw w/ leading point, live-mic lotus petal fills, `1.5s` switch redraw, mobile banner-only, reduced-motion static).
- [ ] **Anek variable fonts:** `Anek Bangla` and `Anek Odia` (never Bengali/Oriya), zero Indic clipping.
- [ ] **Phase 2 respected:** `ProfilesView.tsx` untouched until explicit user OK.
- [ ] **Verification gate:** `tsc --noEmit && vite build` clean, `leak_scan.py` clean, real browser screenshots verified in Light & Dark at `1920×900`, `1440×900`, and `390×844` (+ `320px` overflow check).
