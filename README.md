# GharLine

GharLine is a multilingual family coordination workspace built on Sarvam APIs to help families prepare for phone calls, capture what was decided, keep per-relative memory, and follow through on open items.

## Current Status

- **Layer 1 (Live):** Voice/text note -> open items -> call card read aloud (`bulbul:v4-flash` with disk caching) -> post-call debrief
- **Layer 2 (Live):** Multi-person family profiles, memory snippets, and 11 major Indian languages

Layers 3–5 remain on the roadmap.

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

## Five-Layer Roadmap

1. **Layer 1:** Voice note -> open items -> call card read aloud -> debrief *(Live)*
2. **Layer 2:** Family profiles, memory & 11 major Indian languages *(Live)*
3. **Layer 3:** Consented call recording -> speaker-separated transcript -> auto debrief *(Planned)*
4. **Layer 4:** Bill/notice explainer *(Planned)*
5. **Layer 5:** Installable PWA with honest `.ics` / Notification reminders *(Planned)*

## Hard Exclusions

- **NO voice postcard**
- **NO AI calling agent**
- No voice cloning
- No dubbing

## Text-to-Speech Provider

Uses `bulbul:v4-flash` by default; supports Sarvam's latest TTS model via an optional local, gitignored adapter implementing `TTSProvider`.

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
| `GHARLINE_DELETE_AUDIO_DEFAULT` | `true` | Delete uploaded audio after processing by default |
| `ENABLE_EVAL_LAB` | `false` | Gate optional local evaluation tooling |

## Setup

Requires Python 3.11 or newer.

```bash
python -m pip install -e .
```

## Smoke Checks & Safety

```bash
# Public TTS check (bulbul:v4-flash)
python scripts/tts_smoke_check.py --provider public --out data/smoke_tts_public.mp3

# STT check (saaras:v4, codemix)
python scripts/stt_smoke_check.py --file data/smoke_tts_public.mp3 --mode codemix

# Scan tracked and non-ignored files for accidental leaks
python scripts/leak_scan.py
```

If you keep an optional local `private_eval/leak_blocklist.txt` (gitignored, one literal substring per line), `scripts/leak_scan.py` checks against it automatically without printing matched text.

## Repository Layout

- `backend/config.py` — loads `.env` first and exposes validated settings
- `backend/sarvam/client.py` — constructs `SarvamAI` explicitly with the loaded API key
- `backend/sarvam/tts_provider.py` — `TTSProvider` interface and provider loader
- `backend/sarvam/tts_public.py` — default `bulbul:v4-flash` implementation
- `backend/sarvam/tts_beta.example.py` — stub for an optional gitignored local adapter
- `scripts/stt_smoke_check.py` — minimal `saaras:v4` STT verification CLI
- `scripts/tts_smoke_check.py` — minimal TTS verification CLI
- `scripts/leak_scan.py` — pre-commit leak scanner
