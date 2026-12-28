# Sample Data Notice

All files in `sample_data/bills/` and `sample_data/audio/` are **100% synthetic, fabricated sample data** generated locally for testing and demonstration of GharLine.

- Zero real people, real patient records, real utility accounts, real bank notices, real phone numbers, or real personally identifiable information (PII) are included.
- Every image carries a visible `SAMPLE DATA — FABRICATED` watermark banner.
- Every audio clip is synthesized via `bulbul:v4-flash` (`scripts/generate_sample_audio.py`).
- Do not replace these files with real bills, prescriptions, calls, or personal documents.

Files:
- `bills/sample_electricity_bill.png` — Synthetic utility bill (`DEMO POWER CORP (SAMPLE)`, `DEMO-000-4821`, `312 kWh`, `₹1,428.50`, Due Date `05 Jan 2027`, late fee `₹50`).
- `bills/sample_clinic_prescription.png` — Synthetic clinic prescription (`Sample Community Clinic`, `Sample Patient A`, `Tab. Metformin 500mg — 1-0-1 after food`, `Tab. Amlodipine 5mg — 1-0-0 morning`, follow-up `12 Jan 2027`).
- `audio/sample_voice_note_tenglish.mp3` — Synthetic `te-IN` voice note (~10s) for Call desk STT + extraction.
- `audio/sample_voice_note_hinglish.mp3` — Synthetic `hi-IN` voice note (~9s) for Call desk STT + extraction.
- `audio/sample_call_2speaker_en.mp3` — Synthetic 2-speaker `en-IN` call (~28s) for consented Batch STT diarization + auto-debrief.
