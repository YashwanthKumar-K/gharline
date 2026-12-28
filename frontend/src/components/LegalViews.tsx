import {
  AlertTriangle,
  ArrowLeft,
  Cookie,
  ExternalLink,
  HardDrive,
  PhoneCall,
  Scale,
  Server,
  ShieldCheck,
} from "lucide-react";

export const GITHUB_REPO_URL = "https://github.com/YashwanthKumar-K/gharline";

interface LegalPageProps {
  onBack: () => void;
}

interface NotFoundViewProps {
  onGoHome: () => void;
}

export function PrivacyPolicyView({ onBack }: LegalPageProps) {
  return (
    <article className="legal-page stack-6" aria-labelledby="privacy-heading">
      <div className="stack-4">
        <button
          type="button"
          className="pb-btn pb-btn-white pb-btn-shadow app-align-start"
          onClick={onBack}
        >
          <ArrowLeft size={18} strokeWidth={2.25} aria-hidden="true" />
          <span>Back</span>
        </button>

        <div className="stack-2">
          <h1 id="privacy-heading" className="type-headline-large m0">
            Privacy Policy
          </h1>
          <p className="type-body-large m0 muted prose-measure">
            Plain-language summary of how GharLine stores, processes, and protects
            your family notes, calls, and documents.
          </p>
        </div>
      </div>

      <section className="stack-2">
        <h2 className="type-title-medium m0 row-wrap">
          <HardDrive size={20} strokeWidth={2} aria-hidden="true" />
          <span>Local SQLite &amp; disk storage</span>
        </h2>
        <p className="type-body-medium m0 prose-measure">
          GharLine has no account login and no cloud database. Family profiles,
          voice-note transcripts, open items, call cards, debriefs, reminders,
          and document records are stored on the server&apos;s local disk under{" "}
          <code className="mono-data">data/</code> (SQLite database{" "}
          <code className="mono-data">data/gharline.db</code>, cached read-aloud
          MP3s in <code className="mono-data">data/audio/</code>, temporary call
          uploads in <code className="mono-data">data/calls/</code>, and
          document uploads in <code className="mono-data">data/uploads/</code>).
          The <code className="mono-data">data/</code> folder is gitignored.
        </p>
      </section>

      <section className="stack-2">
        <h2 className="type-title-medium m0 row-wrap">
          <Server size={20} strokeWidth={2} aria-hidden="true" />
          <span>Sarvam API processing</span>
        </h2>
        <p className="type-body-medium m0 prose-measure">
          AI features send only the text, audio, or document needed for that
          request from the backend to Sarvam APIs using the server-side{" "}
          <code className="mono-data">SARVAM_API_KEY</code> environment variable
          (never sent to or stored in the browser):
        </p>
        <ul className="type-body-medium stack-2 prose-measure m0">
          <li>
            Speech-to-Text (<code className="mono-data">saaras:v4</code>) for
            short voice notes, debriefs, and diarized call recordings.
          </li>
          <li>
            LLM (<code className="mono-data">sarvam-105b</code>) for open-item
            extraction, call cards, auto-debrief drafts, and bill summaries.
          </li>
          <li>
            Translation (<code className="mono-data">mayura:v1</code>) for
            everyday phrasing across 11 Indian languages.
          </li>
          <li>
            Text-to-Speech (<code className="mono-data">bulbul:v4-flash</code> by
            default, disk-cached as MP3s; optional local adapter when enabled
            outside demo mode).
          </li>
          <li>
            Document AI (<code className="mono-data">sarvam-vision-v1</code>) for
            bill, notice, and prescription OCR.
          </li>
        </ul>
      </section>

      <section id="cookies" className="stack-2">
        <h2 className="type-title-medium m0 row-wrap">
          <Cookie size={20} strokeWidth={2} aria-hidden="true" />
          <span>No tracking or advertising cookies</span>
        </h2>
        <p className="type-body-medium m0 prose-measure">
          GharLine does not set tracking, analytics, or advertising cookies.
          Browser storage is used strictly for app preferences and function:
        </p>
        <ul className="type-body-medium stack-2 prose-measure m0">
          <li>
            <code className="mono-data">localStorage</code>: theme preference (
            <code className="mono-data">gharline-theme</code>) and install
            banner state (
            <code className="mono-data">gharline-first-gen-done</code>,{" "}
            <code className="mono-data">gharline-pwa-dismissed</code>).
          </li>
          <li>
            <code className="mono-data">sessionStorage</code>: optional demo
            passcode (<code className="mono-data">gharline-demo-passcode</code>)
            when a hosted demo requires one.
          </li>
          <li>
            Active family profile selection stays in app state only.
          </li>
          <li>
            Service worker (<code className="mono-data">gharline-shell-v2</code>)
            caches only the static app shell and never caches{" "}
            <code className="mono-data">/api/*</code> responses. Shared OS files
            staged in <code className="mono-data">gharline-share-inbox</code> are
            deleted as soon as the app reads them.
          </li>
        </ul>
      </section>

      <section className="stack-2">
        <h2 className="type-title-medium m0 row-wrap">
          <ShieldCheck size={20} strokeWidth={2} aria-hidden="true" />
          <span>Call-recording consent &amp; default audio deletion</span>
        </h2>
        <p className="type-body-medium m0 prose-measure">
          Uploading a call recording in Layer 3 (including the built-in sample
          call and files arriving via Android Share Sheet) requires explicit
          two-party consent confirmation (
          <code className="mono-data">consent_confirmed=true</code>), enforced
          by both API validation and a SQLite{" "}
          <code className="mono-data">CHECK (consent_confirmed = 1)</code>{" "}
          constraint. Raw uploaded audio files are deleted from disk after
          transcription finishes by default (
          <code className="mono-data">delete_audio_after=true</code>).
        </p>
      </section>

      <section className="stack-2">
        <h2 className="type-title-medium m0 row-wrap">
          <AlertTriangle size={20} strokeWidth={2} aria-hidden="true" />
          <span>Bill &amp; document reading-aid disclaimer</span>
        </h2>
        <p className="type-body-medium m0 prose-measure">
          Layer 4 summaries, translations, and read-aloud audio are AI reading
          aids only. Always verify bill amounts, due dates, account numbers, and
          medicine dosages against the original issuer or a qualified doctor.
          Raw OCR output is rendered strictly as escaped plain text, never
          injected as raw HTML.
        </p>
      </section>

      <section className="stack-2">
        <h2 className="type-title-medium m0">
          Hosted shared sandbox (<code className="mono-data">DEMO_MODE</code>)
        </h2>
        <p className="type-body-medium m0 prose-measure">
          When hosted with <code className="mono-data">DEMO_MODE=true</code>,
          GharLine runs as a shared public sandbox on public models (
          <code className="mono-data">TTS_PROVIDER=public</code>) with
          server-side rate limits and an optional spend cap. Do not upload real
          private bills, medical records, or personal call recordings to a
          shared demo, so please use sample data only.
        </p>
      </section>

      <section className="stack-2">
        <p className="type-body-small m0 muted prose-measure">
          Inspect the full implementation in the{" "}
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="accent-ink"
          >
            GharLine GitHub repository{" "}
            <ExternalLink
              size={14}
              strokeWidth={2}
              aria-hidden="true"
              style={{ display: "inline", verticalAlign: "text-bottom" }}
            />
          </a>
          .
        </p>
      </section>
    </article>
  );
}

export function TermsView({ onBack }: LegalPageProps) {
  return (
    <article className="legal-page stack-6" aria-labelledby="terms-heading">
      <div className="stack-4">
        <button
          type="button"
          className="pb-btn pb-btn-white pb-btn-shadow app-align-start"
          onClick={onBack}
        >
          <ArrowLeft size={18} strokeWidth={2.25} aria-hidden="true" />
          <span>Back</span>
        </button>

        <div className="stack-2">
          <h1 id="terms-heading" className="type-headline-large m0">
            Terms
          </h1>
          <p className="type-body-large m0 muted prose-measure">
            Honest usage terms for the GharLine hackathon demo.
          </p>
        </div>
      </div>

      <section className="stack-2">
        <h2 className="type-title-medium m0 row-wrap">
          <Scale size={20} strokeWidth={2} aria-hidden="true" />
          <span>Provided as-is</span>
        </h2>
        <p className="type-body-medium m0 prose-measure">
          GharLine is a hackathon project provided as-is, without warranties of
          uptime, accuracy, completeness, or fitness for any particular purpose.
          Data in a hosted demo may be cleared or restarted at any time.
        </p>
      </section>

      <section className="stack-2">
        <h2 className="type-title-medium m0 row-wrap">
          <AlertTriangle size={20} strokeWidth={2} aria-hidden="true" />
          <span>Reading aid only. Always verify critical details.</span>
        </h2>
        <p className="type-body-medium m0 prose-measure">
          Call cards, transcripts, auto-debriefs, bill explanations, and
          translated summaries are AI-assisted reading aids, not financial,
          legal, or medical advice. Always verify bill amounts, due dates,
          account numbers, notices, and medicine dosages directly against the
          original issuer, bank, hospital, or doctor.
        </p>
      </section>

      <section className="stack-2">
        <h2 className="type-title-medium m0 row-wrap">
          <ShieldCheck size={20} strokeWidth={2} aria-hidden="true" />
          <span>Consent for call recordings</span>
        </h2>
        <p className="type-body-medium m0 prose-measure">
          You are solely responsible for informing every participant on a call
          and obtaining explicit consent before recording or uploading audio, in
          compliance with all applicable laws. Never upload recordings obtained
          without consent.
        </p>
      </section>

      <section className="stack-2">
        <h2 className="type-title-medium m0">Hosted demo limits &amp; sample data</h2>
        <p className="type-body-medium m0 prose-measure">
          When running in hosted demo mode (
          <code className="mono-data">DEMO_MODE=true</code>), the backend
          enforces per-hour rate limits, optional demo passcodes, and optional
          spend caps. Use sample data only, and never upload real private bills,
          prescriptions, or personal call recordings to a shared sandbox.
        </p>
      </section>

      <section className="stack-2">
        <h2 className="type-title-medium m0">Honest reminders</h2>
        <p className="type-body-medium m0 prose-measure">
          GharLine does not run a background Web Push server. Downloadable{" "}
          <code className="mono-data">.ics</code> calendar exports provide OS
          alarms even when the app is closed. Optional browser notifications run
          only while the GharLine tab or app stays open.
        </p>
      </section>

      <section className="stack-2">
        <p className="type-body-small m0 muted prose-measure">
          Source code:{" "}
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="accent-ink"
          >
            github.com/YashwanthKumar-K/gharline{" "}
            <ExternalLink
              size={14}
              strokeWidth={2}
              aria-hidden="true"
              style={{ display: "inline", verticalAlign: "text-bottom" }}
            />
          </a>
        </p>
      </section>
    </article>
  );
}

export function NotFoundView({ onGoHome }: NotFoundViewProps) {
  return (
    <section
      className="not-found-page stack-6"
      aria-labelledby="not-found-heading"
    >
      <span aria-hidden="true" className="shell-brand-badge">
        <PhoneCall size={24} strokeWidth={2.25} />
      </span>

      <div className="stack-2">
        <p className="mono-data type-display-large m0">404</p>
        <h1 id="not-found-heading" className="type-headline-medium m0">
          Page not found
        </h1>
        <p className="type-body-large m0 muted prose-measure">
          This link may have moved or does not exist in GharLine.
        </p>
      </div>

      <button
        type="button"
        className="pb-btn pb-btn-cobalt pb-btn-shadow app-align-start"
        onClick={onGoHome}
      >
        <PhoneCall size={18} strokeWidth={2.25} aria-hidden="true" />
        <span>Back to Call desk</span>
      </button>
    </section>
  );
}
