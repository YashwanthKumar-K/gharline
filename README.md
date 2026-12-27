# GharLine

GharLine is a multilingual family coordination workspace built on Sarvam APIs to help families prepare for phone calls, capture what was decided, keep per-relative memory, explain bills and notices, and stay consistent with honest call reminders.

## Current Status — All 5 Layers Live

1. **Layer 1 (Live):** Voice/text note -> open items -> call card read aloud (`bulbul:v4-flash` with disk caching) -> post-call debrief
2. **Layer 2 (Live):** Multi-person family profiles, memory snippets, and 11 major Indian languages
3. **Layer 3 (Live):** Consented call recording -> speaker-separated transcript (`saaras:v4` Batch diarization) -> reviewable auto-debrief
4. **Layer 4 (Live):** Bill/notice explainer (`sarvam-vision-v1` Document AI) with SHA-256 caching, plain-language explanation, read-aloud audio, and follow-up creation
5. **Layer 5 (Live):** Installable web app (PWA) with honest RFC 5545 `.ics` calendar export and optional open-tab notifications

## Sarvam Products Used

| Layer(s) | Product Pillar | Model / API | Notes |
| --- | --- | --- | --- |
| 1, 2 | Short Speech-to-Text | `saaras:v4` (`codemix`) | Short voice notes and spoken debriefs |
| 3 | Batch Diarized STT | `saaras:v4` (`with_diarization=True`) | Speaker-separated transcripts for consented call recordings |
| 1, 2, 3, 4 | LLM | `sarvam-105b` (`completions_v2`) | Structured JSON extraction, call cards, auto-debriefs, and bill summaries |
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

Uses `bulbul:v4-flash` by default; supports Sarvam's latest TTS model via an optional local, gitignored adapter implementing `TTSProvider`.

## Privacy, Consent & Safety

- **Consented call recordings (Layer 3):** Upload requires explicit `consent_confirmed=true` (enforced by both API validation and a SQLite `CHECK (consent_confirmed = 1)` constraint). Uploaded audio is deleted after transcription by default (`delete_audio_after=true`).
- **Bill & notice reading aid (Layer 4):** Every document response carries a pinned disclaimer reminding users to verify amounts, due dates, account numbers, and medicine dosages against the original issuer or doctor. Raw OCR output (which can include `<table>` markup) is rendered strictly as escaped plain text, never injected as HTML.
- **Local storage:** All SQLite data (`data/gharline.db`), cached audio (`data/audio/`), temporary recordings (`data/calls/`), and document uploads (`data/uploads/`) stay on disk and are gitignored. No account login or cloud database is included.

## Honest Reminders & PWA Platform Matrix

GharLine does **not** run a background push notification server. Reminders are delivered through two honest channels:

- **Calendar export (`.ics`, recommended):** Standards-compliant RFC 5545 events (`DTSTART`/`DTEND` in UTC, optional `RRULE:FREQ=WEEKLY`, `VALARM` 10 minutes before) that import into Google Calendar, Apple Calendar, or Outlook for reliable offline OS alarms even when the browser is closed.
- **In-app Notification (optional):** Uses the browser Notification API strictly on user opt-in and checks **only while the GharLine tab/app is open**.

| Platform | Install | `.ics` Alarms (Closed App) | In-App Notice (Open Tab) |
| --- | --- | --- | --- |
| Chrome / Edge Desktop | Browser install prompt | Supported (via OS/calendar app) | Supported while tab is open |
| Android Chrome | Browser install prompt | Supported (Google Calendar / OS) | Supported while app/tab is open |
| iOS Safari | Share -> Add to Home Screen | Supported (Apple Calendar) | Limited; use `.ics` for reliable alarms |

The service worker (`frontend/public/sw.js`) caches only the static app shell (`gharline-shell-v1`) and never caches `/api/*` responses.

## Synthetic Sample Data

`sample_data/bills/` contains **100% synthetic, fabricated sample documents** generated locally with `scripts/generate_sample_bills.py` (Pillow). Every image bears a visible `SAMPLE DATA — FABRICATED` watermark and contains zero real PII:

- `sample_data/bills/sample_electricity_bill.png` — Fake utility `DEMO POWER CORP (SAMPLE)`, consumer ID `DEMO-000-4821`, `312 kWh`, `₹1,428.50`, due `05 Jan 2027`, late fee `₹50`.
- `sample_data/bills/sample_clinic_prescription.png` — Fake clinic `Sample Community Clinic`, `Sample Patient A`, `Tab. Metformin 500mg — 1-0-1 after food`, `Tab. Amlodipine 5mg — 1-0-0 morning`, follow-up `12 Jan 2027`.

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

## Setup & Running Locally

Requires Python 3.11+ and Node.js 20+.

```bash
# Backend
python -m pip install -e .
uvicorn backend.main:app --reload --port 8000

# Frontend
cd frontend
npm install
npm run dev
```

## Tests, Build & Safety Checks

```bash
# Backend tests (Layers 1–5)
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

- `backend/config.py` — loads `.env` first and exposes validated settings
- `backend/db.py` — SQLite WAL helper and idempotent migrations (`v1`–`v5`)
- `backend/languages.py` — 11-language metadata and curated speaker registry
- `backend/media.py` — `ffmpeg`/`ffprobe` validation and 16 kHz WAV conversion
- `backend/telemetry.py` — PAYG INR cost estimation and event logging
- `backend/services/ics_export.py` — pure-stdlib RFC 5545 `.ics` generator and timezone helpers
- `backend/routes/` — REST routes (`health`, `profiles`, `core_loop`, `recordings`, `documents`, `reminders`)
- `backend/sarvam/` — Sarvam SDK wrappers (`client`, `stt`, `llm`, `translate`, `doc_ai`, `tts_provider`, `tts_public`, `tts_beta.example`)
- `frontend/` — React + TypeScript + Vite installable web app
- `sample_data/bills/` — fabricated, watermarked sample PNGs for Document AI testing
- `scripts/` — sample bill generator, smoke checks, and `leak_scan.py`
- `tests/` — deterministic test suites for migrations and Layers 1–5
