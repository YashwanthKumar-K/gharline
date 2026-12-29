# GharLine

GharLine is a multilingual family coordination workspace built on Sarvam APIs to help families prepare for phone calls, capture what was decided, keep per-relative memory, explain bills and notices, and stay consistent with honest call reminders.

**Live demo:** [https://gharline.onrender.com/](https://gharline.onrender.com/) *(shared sandbox on public models with rate limits and a spend cap. Use sample data only and never upload real private bills or calls).*

## Preview

*All screenshots and recordings below use 100% synthetic sample data (`Amma`, `Nanna`, `DEMO POWER CORP (SAMPLE)`, and zero real phone numbers or API keys).*

![GharLine walkthrough: logging a call to extend the N-day goal streak, unlocking badges on Profile, and switching to pure OLED black glass Dark Mode](docs/assets/gharline-walkthrough.gif)

| Call desk (Light) | Call desk (Dark OLED glass) |
| --- | --- |
| ![GharLine Call desk in Light Mode showing the Amma banner, N-day goal streak, Log call button, and daily nudge with Telugu opener](docs/assets/call-desk-light.png) | ![GharLine Call desk in Dark OLED glass Mode with the same synthetic Amma workspace](docs/assets/call-desk-dark.png) |

| Caller Profile & Badges (Light) | Caller Profile & Badges (Dark) |
| --- | --- |
| ![GharLine Profile view in Light Mode showing household stats, cached daily note, 5 of 7 earned badges, and family calling goals](docs/assets/profile-view.png) | ![GharLine Profile view in Dark OLED glass Mode showing household stats, badges, and family calling goals](docs/assets/profile-dark.png) |

| Family stories (separate keepsake) | Bill & notice explainer (synthetic sample) |
| --- | --- |
| ![GharLine Family stories section showing saved keepsake Q&A cards separate from call memories](docs/assets/stories-section.png) | ![GharLine Bills explainer showing synthetic DEMO POWER CORP electricity bill extracted fields, Telugu and English plain explanation, and read-aloud box](docs/assets/bills-explainer.png) |

### Family stories & badge unlock flow

![Adding a third family story live and unlocking the Story Keeper badge on Profile](docs/assets/stories-and-nudge.gif)

### Mobile (390×844, Light & Dark)

![GharLine mobile Call desk side-by-side in Light Mode and Dark OLED glass Mode with bottom navigation and thumb-zone mic dock](docs/assets/mobile-light-dark.png)

## Current Status: All 5 Layers Live

1. **Layer 1 (Live):** Voice/text note -> open items -> call card read aloud (`bulbul:v4-flash` with disk caching) -> post-call debrief
2. **Layer 2 (Live):** Multi-person family profiles, memory snippets, optional phone number (`tel:` call link), and 11 major Indian languages
3. **Layer 3 (Live):** Consented call recording -> speaker-separated transcript (`saaras:v4` Batch diarization) -> reviewable auto-debrief
4. **Layer 4 (Live):** Bill/notice explainer (`sarvam-vision-v1` Document AI) with SHA-256 caching, plain-language explanation, read-aloud audio, and follow-up creation
5. **Layer 5 (Live):** Installable web app (PWA) with Web Share Target (`POST /share-target`), honest RFC 5545 `.ics` calendar export, and optional open-tab notifications
6. **Habits & Profile (Live):** Per-profile N-day call goal & streak, free manual **Log call** + **Undo**, separate **Family stories** keepsake CRUD, 7 deterministic code-awarded **Badges**, once-a-day cached **AI nudge**, and a household **Profile** view (`/profile`) with its own cached daily note (schema `v8`)

## Sarvam Products Used

| Layer(s) | Product Pillar | Model / API | Notes |
| --- | --- | --- | --- |
| 1, 2 | Short Speech-to-Text | `saaras:v4` (`codemix`) | Short voice notes and spoken debriefs |
| 3 | Batch Diarized STT | `saaras:v4` (`with_diarization=True`) | Speaker-separated transcripts for consented call recordings |
| 1, 2, 3, 4 | LLM | `sarvam-105b` (`completions_v2`) | Structured JSON extraction, call cards, auto-debriefs, bill summaries, daily nudges, and caller profile notes |
| 1, 2, 4 | Translation | `mayura:v1` (`modern-colloquial`) | Natural everyday phrasing in target Indian languages |
| 1, 2, 4 | Text-to-Speech | `bulbul:v4-flash` (default) | Disk-cached MP3 read-aloud; optional local gitignored adapter for Sarvam's latest TTS model |
| 4 | Document AI | `sarvam-vision-v1` (`client.doc_ai.parse`) | `output_format="md"`, `auto_orient=True`, SHA-256 deduplicated |

## Supported Languages (11 Major Sarvam Languages)

| Code | Language | Native Name | Code-Mix Label | Curated TTS Voices |
| --- | --- | --- | --- | --- |
| `te-IN` | Telugu | తెలుగు | Tenglish | Native (`4` verified personas) |
| `hi-IN` | Hindi | हिन्दी | Hinglish | Native (`6` curated personas) |
| `ta-IN` | Tamil | தமிழ் | Tanglish | Native (`3` curated personas) |
| `kn-IN` | Kannada | ಕನ್ನಡ | Kanglish | Native (`4` curated personas) |
| `ml-IN` | Malayalam | മലയാളം | Manglish | Cross-lingual fallback (no native `_ml_` persona in SDK `0.1.52`) |
| `bn-IN` | Bengali | বাংলা | Banglish | Native (`3` curated personas) |
| `mr-IN` | Marathi | मराठी | Marathi + English | Native (`6` curated personas) |
| `gu-IN` | Gujarati | ગુજરાતી | Gujlish | Native (`3` curated personas) |
| `pa-IN` | Punjabi | ਪੰਜਾਬੀ | Punglish | Native (`4` curated personas) |
| `od-IN` | Odia | ଓଡ଼ିଆ | Odia + English | Cross-lingual fallback (no native `_od_` persona in SDK `0.1.52`) |
| `en-IN` | English (India) | English | Indian English | Native (`6` curated personas) |

Note: Sarvam uses `od-IN` for Odia (not `or-IN`).

## Hard Exclusions

- **NO voice postcard**
- **NO AI calling agent**
- No voice cloning
- No dubbing
- No hidden background Web Push server or VAPID service

## Text-to-Speech Provider

Uses `bulbul:v4-flash` by default; supports Sarvam's latest TTS model via an optional local, gitignored adapter (`backend/sarvam/tts_beta_local.py`) implementing `TTSProvider`. Setting `TTS_PROVIDER=beta` without that local adapter raises a clear `RuntimeError` so cloners never hit silent failures. When `DEMO_MODE=true`, the server always forces `TTS_PROVIDER=public`.

## Privacy, Consent & Safety

- **Consented call recordings (Layer 3):** Upload (including the sample 2-speaker call and shared audio files) requires explicit `consent_confirmed=true` (enforced by both API validation and a SQLite `CHECK (consent_confirmed = 1)` constraint). Uploaded audio is deleted after transcription by default (`delete_audio_after=true`).
- **Bill & notice reading aid (Layer 4):** Every document response carries a pinned disclaimer reminding users to verify amounts, due dates, account numbers, and medicine dosages against the original issuer or doctor. Raw OCR output (which can include `<table>` markup) is rendered strictly as escaped plain text, never injected as HTML.
- **No secrets in git or frontend code:** `SARVAM_API_KEY` stays strictly in server environment variables (`.env` locally or host secrets in production) and is never committed or exposed to browsers.
- **Local storage:** All SQLite data (`data/gharline.db`), cached audio (`data/audio/`), temporary recordings (`data/calls/`), and document uploads (`data/uploads/`) stay on disk and are gitignored. No account login or cloud database is included.

## Honest Reminders, Mobile Polish & PWA Matrix

GharLine does **not** run a background push notification server. Reminders are delivered through two honest channels:

- **Calendar export (`.ics`, recommended):** Standards-compliant RFC 5545 events (`DTSTART`/`DTEND` in UTC, optional `RRULE:FREQ=WEEKLY`, `VALARM` 10 minutes before) that import into Google Calendar, Apple Calendar, or Outlook for reliable offline OS alarms even when the browser is closed.
- **In-app Notification (optional):** Uses the browser Notification API strictly on user opt-in and checks **only while the GharLine tab/app is open**.

Mobile & Call Desk UX additions:
- **Family avatar freshness rings:** Compact row of circular avatars with SVG rings colored by time since the last call (green `<= 2d`, marigold `3–4d`, vermilion `>= 5d` or never).
- **Before you call `[Name]` card:** Highlights up to 3 open items as quick call-ready questions, paired with one-tap `Call [Name]` (`tel:`) when a phone number is saved (schema `v6`) and `Read card aloud`.
- **Mic-first capture + Bill snap:** Prominent **Hold to talk** button (`>=350ms` hold-and-release or tap toggle) with live mic-reactive waveform, collapsible **Type instead** drawer, and a **Snap bill** camera shortcut that routes straight into Bills.
- **Swipeable open items:** Swipe right to mark done or left to snooze (`deferred`), with accessible button equivalents for keyboard and mouse.
- **Per-profile N-day goal & streak:** Each relative has a configurable `call_goal_days` target (default `2`, range `1–30`). Calling within `N` days keeps the streak alive (early calls count, streak increments at most once per `N`-day period), with local-timezone day deduplication across debriefs and free manual **Log call** entries (with **Undo**). Replaces weekly target counts with a 28-day call cadence grid.
- **Daily AI nudge (once per profile per day):** Auto-fetches on Call desk open via `GET` cache check then `POST /api/profiles/{id}/nudge` (cached in `daily_nudges` across reloads, explicit **Refresh** button). Sends an instruction-only `system` prompt and strictly scoped JSON data in the `user` message (`<= 25` words + one opening question in the relative's language). On error (or rate limit/cap), falls back to a plain fixed reminder without retrying in a loop; `POST` is guarded in `DEMO_MODE`.
- **Family stories (keepsake CRUD):** Separate `stories` table (`question`, `answer`, `story_date`, `ON DELETE CASCADE` on profile delete) kept completely separate from `memory_snippets`.
- **Caller Profile view (`/profile`):** Household-wide view reachable from the top-right **Profile** button showing total calls, active/best streak, resolved items, saved stories, clickable family N-day goals, all **7 code-awarded badges** (`First Ring`, `Regular`, `Never Far`, `Promise Kept`, `Story Keeper`, `Full House`, `Comeback` — earned badges persist if a streak later breaks, while undoing a mistaken log recalculates them), and a separate once-a-day cached `sarvam-105b` daily note (`profile_comments`, `<= 25` words, plain factual summary fallback on error).
- **Light mode default + pure-black glass dark mode:** Light mode (`Indian Phone Booth` flat palette) is the default; toggling Dark switches to pure OLED `#000000` with frosted-glass surfaces (`backdrop-filter: blur(20px) saturate(150%)`).
- **Android PWA Web Share Target:** `manifest.webmanifest` registers `POST /share-target`; the service worker (`frontend/public/sw.js`, cache `gharline-shell-v2`) stages shared audio into `Calls` (consent box still required), images/PDFs into `Bills`, and text/URLs into `Call desk` without auto-uploading.

## Pre-Launch Checks & Security

- **Security headers (`backend/main.py`):** Sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: microphone=(self), camera=(self), geolocation=()`, and `Strict-Transport-Security` when served over HTTPS (`X-Forwarded-Proto: https`).
- **Legal & routing pages:** Built-in `/privacy` (zero tracking/ad cookies; local SQLite and Sarvam processing disclosures), `/terms`, and a branded `404` page with a **Back to Call desk** action, plus `frontend/public/robots.txt` and `frontend/public/sitemap.xml`.

| Platform | Install | `.ics` Alarms (Closed App) | In-App Notice (Open Tab) |
| --- | --- | --- | --- |
| Chrome / Edge Desktop | Browser install prompt | Supported (via OS/calendar app) | Supported while tab is open |
| Android Chrome | Browser install prompt | Supported (Google Calendar / OS) | Supported while app/tab is open |
| iOS Safari | Share -> Add to Home Screen | Supported (Apple Calendar) | Limited; use `.ics` for reliable alarms |

The service worker (`frontend/public/sw.js`) caches only the static app shell (`gharline-shell-v2`) and never caches `/api/*` responses.

## Synthetic Sample Data

`sample_data/` contains **100% synthetic, fabricated files** with zero real PII, wired directly to one-click **Try sample** buttons in the UI:

- `sample_data/bills/sample_electricity_bill.png`: Fake utility `DEMO POWER CORP (SAMPLE)`, consumer ID `DEMO-000-4821`, `312 kWh`, `₹1,428.50`, due `05 Jan 2027`, late fee `₹50` (`scripts/generate_sample_bills.py`).
- `sample_data/bills/sample_clinic_prescription.png`: Fake clinic `Sample Community Clinic`, `Sample Patient A`, `Tab. Metformin 500mg (1-0-1 after food)`, `Tab. Amlodipine 5mg (1-0-0 morning)`, follow-up `12 Jan 2027`.
- `sample_data/audio/sample_voice_note_tenglish.mp3`: Synthetic `te-IN` voice note (~10s) for Call desk STT + open-item extraction (`scripts/generate_sample_audio.py`).
- `sample_data/audio/sample_voice_note_hinglish.mp3`: Synthetic `hi-IN` voice note (~9s) for Call desk STT + open-item extraction.
- `sample_data/audio/sample_call_2speaker_en.mp3`: Synthetic 2-speaker `en-IN` call (~28s) for consented Batch STT diarization + auto-debrief.

## Estimated PAYG Cost Rates (INR, excl. GST)

GharLine logs telemetry locally in SQLite against a `₹1,000` credit budget (`backend/telemetry.py`):

| Pillar | Model | Estimated Rate | Cache Behavior |
| --- | --- | --- | --- |
| Short REST STT | `saaras:v4` | `₹0.49` / min | Not cached |
| Batch Diarized STT | `saaras:v4` | `₹0.59` / min | Not cached |
| LLM Input | `sarvam-105b` | `₹10.00` / 1M tokens | Cached input `₹0.25` / 1M tokens |
| LLM Output | `sarvam-105b` | `₹25.00` / 1M tokens | Not cached |
| Translate | `mayura:v1` | `₹2.00` / 1K chars | Not cached |
| Text-to-Speech | `bulbul:v4-flash` | `₹2.00` / 1K chars | `₹0.00` on disk cache hit |
| Document AI | `sarvam-vision-v1` | `₹0.50` / page | `₹0.00` on SHA-256 cache hit |

Local calls to an optional gitignored adapter for Sarvam's latest TTS model are recorded as unpriced (`estimated_inr = null`) rather than guessed.

## Configuration

Copy `.env.example` to `.env` and fill in `SARVAM_API_KEY`:

```bash
cp .env.example .env
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `SARVAM_API_KEY` | *(required)* | Sarvam API subscription key (never commit) |
| `TTS_PROVIDER` | `public` | `public` (`bulbul:v4-flash`) or `beta` (local gitignored adapter) |
| `GHARLINE_DB_PATH` | `data/gharline.db` | Local SQLite database path |
| `GHARLINE_DELETE_AUDIO_DEFAULT` | `true` | Delete uploaded call audio after processing by default |
| `ENABLE_EVAL_LAB` | `false` | Gate optional local evaluation tooling |
| `DEMO_MODE` | `false` | Enable hosted public-demo guardrails and force `TTS_PROVIDER=public` |
| `DEMO_MAX_SPEND_INR` | `150` | Global SQLite telemetry cap (`429`) when `DEMO_MODE=true` |
| `DEMO_RATE_LIMIT_PER_HOUR` | `20` | Per-IP sliding-window limit (`429`) on billable AI `POST` routes |
| `DEMO_MAX_CALL_SECONDS` | `90` | Max call recording length (seconds) when `DEMO_MODE=true` |
| `DEMO_PASSCODE` | *(empty)* | Optional shared `X-Demo-Passcode` header required when `DEMO_MODE=true` |
| `GHARLINE_ALLOWED_ORIGINS` | *(empty)* | Comma-separated extra CORS origins for split deployments |

## Setup & Running Locally

Requires **Python 3.11+**, **Node.js 20+**, and **`ffmpeg` / `ffprobe`** on `PATH` (used to normalize browser recordings and convert uploaded call audio to 16 kHz mono WAV).

```bash
# Backend
python -m pip install -e .
uvicorn backend.main:app --reload --port 8000

# Frontend
cd frontend
npm install
npm run dev
```

Without `SARVAM_API_KEY`, the UI still boots cleanly with an `"API key not configured"` banner so you can inspect the workspace before adding your key.

## Hosting a Live Demo (Keeping Your Key Hidden)

Never commit or bundle `SARVAM_API_KEY` inside the repo or frontend JS. Anyone who clones the repo or opens DevTools can read it. To let judges or testers try GharLine using your credits safely, deploy the included multi-stage `Dockerfile` (single origin: FastAPI serves both `frontend/dist` and `/api/*` with `ffmpeg` installed) to any container host (Render, Railway, Fly.io, or Google Cloud Run):

```bash
docker build -t gharline .
docker run -p 8000:8000 \
  -e SARVAM_API_KEY="your-key" \
  -e DEMO_MODE=true \
  -e DEMO_MAX_SPEND_INR=150 \
  -e DEMO_RATE_LIMIT_PER_HOUR=20 \
  -e DEMO_MAX_CALL_SECONDS=90 \
  gharline
```

Set `SARVAM_API_KEY` strictly in your host's secret environment variables, optionally set `DEMO_PASSCODE` to restrict live calls to invited testers, and rotate your key if it was ever shared in chat or logs. On ephemeral free tiers, restarts reset SQLite cleanly (synthetic sample data remains ready to test).

## Tests, Build & Safety Checks

```bash
# Backend tests (migrations v1-v8, Layers 1-5, streak/stories/badges, daily nudge, profile comment, security)
python -m pytest -v

# Frontend typecheck & production build
cd frontend
npx tsc --noEmit
npm run build

# Pre-commit leak scanner
python scripts/leak_scan.py

# Optional live smoke checks
python scripts/tts_smoke_check.py --provider public --out data/smoke_tts_public.mp3
python scripts/stt_smoke_check.py --file data/smoke_tts_public.mp3 --mode codemix
```

If you keep an optional local `private_eval/leak_blocklist.txt` (gitignored, one literal substring per line), `scripts/leak_scan.py` checks against it automatically without printing matched text.

## Repository Layout

- `backend/config.py`: loads `.env` first and exposes validated settings (incl. `DEMO_*` flags)
- `backend/demo_guard.py`: opt-in hosted demo middleware (passcode, INR spend cap, per-IP rate limit)
- `backend/db.py`: SQLite WAL helper and idempotent migrations (`v1`–`v8`)
- `backend/progress.py`: deterministic N-day goal streak, local-day deduplication, and 7-badge engine
- `backend/languages.py`: 11-language metadata and curated speaker registry
- `backend/media.py`: `ffmpeg`/`ffprobe` validation and 16 kHz WAV conversion
- `backend/telemetry.py`: PAYG INR cost estimation and event logging
- `backend/services/ics_export.py`: pure-stdlib RFC 5545 `.ics` generator and timezone helpers
- `backend/routes/`: REST routes (`health`, `profiles`, `core_loop`, `recordings`, `documents`, `reminders`)
- `backend/sarvam/`: Sarvam SDK wrappers (`client`, `stt`, `llm`, `translate`, `doc_ai`, `tts_provider`, `tts_public`, `tts_beta.example`)
- `frontend/`: React + TypeScript + Vite installable web app
- `sample_data/bills/`: fabricated, watermarked sample PNGs for Document AI testing
- `sample_data/audio/`: fabricated `bulbul:v4-flash` voice notes and 2-speaker call clip
- `docs/assets/`: synthetic README screenshots and walkthrough GIFs (zero real PII)
- `scripts/`: sample bill/audio generators, smoke checks, and `leak_scan.py`
- `tests/`: deterministic test suites for migrations (`v1`–`v8`), Layers 1–5, phone contact, streak/stories/badges, daily nudge, profile comment, sample audio, demo guardrails, and security/launch checks
- `Dockerfile` / `.dockerignore`: single-origin production image (Node build -> Python 3.11 + `ffmpeg`)
