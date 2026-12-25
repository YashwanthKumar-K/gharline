import { useCallback, useEffect, useState } from "react";
import { Home, ListTodo, MessageSquareText, Mic, PhoneCall } from "lucide-react";
import {
  ApiError,
  getHealth,
  getProfiles,
  getSpeakers,
  getTelemetrySummary,
} from "./api";
import { Banner } from "./components/Banner";
import { TelemetryPill } from "./components/TelemetryPill";
import type { FamilyProfile, SpeakerOption, TelemetrySummary } from "./types";
import { HomeView } from "./views/HomeView";

const DEFAULT_FALLBACK_SPEAKERS = [
  "kavitha_te_conversation",
  "kavitha_te_narration",
  "pooja_te_conversation",
  "tarun_te_narration",
];

const PLANNED_LAYERS = [
  "Family profiles (Layer 2)",
  "Consented calls (Layer 3)",
  "Bill explainer (Layer 4)",
  "Reminders PWA (Layer 5)",
];

export function App() {
  const [scrolled, setScrolled] = useState(false);
  const [activeAnchor, setActiveAnchor] = useState<string>("section-notes");
  const [profiles, setProfiles] = useState<FamilyProfile[]>([]);
  const [speakers, setSpeakers] = useState<(string | SpeakerOption)[]>(
    DEFAULT_FALLBACK_SPEAKERS
  );
  const [ttsModelLabel, setTtsModelLabel] = useState("bulbul:v4-flash");
  const [telemetry, setTelemetry] = useState<TelemetrySummary | null>(null);
  const [telemetryLoading, setTelemetryLoading] = useState(false);
  const [bootLoading, setBootLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [apiKeyMissing, setApiKeyMissing] = useState(false);

  const refreshTelemetry = useCallback(async () => {
    setTelemetryLoading(true);
    try {
      const summary = await getTelemetrySummary();
      setTelemetry(summary);
    } catch {
      // Non-fatal while offline
    } finally {
      setTelemetryLoading(false);
    }
  }, []);

  const loadBootstrap = useCallback(async () => {
    setBootLoading(true);
    setBootError(null);
    try {
      const [health, profileList, speakerData, summary] = await Promise.all([
        getHealth(),
        getProfiles(),
        getSpeakers().catch(() => ({
          speakers: DEFAULT_FALLBACK_SPEAKERS,
          tts_provider: "public",
          model_label: "bulbul:v4-flash",
        })),
        getTelemetrySummary().catch(() => null),
      ]);
      setApiKeyMissing(health.api_key_configured === false);
      setProfiles(profileList);
      setSpeakers(
        speakerData.speakers.length > 0
          ? speakerData.speakers
          : DEFAULT_FALLBACK_SPEAKERS
      );
      setTtsModelLabel(speakerData.model_label || "bulbul:v4-flash");
      setTelemetry(summary);
    } catch (err) {
      setBootError(
        err instanceof ApiError
          ? err.message
          : "Could not reach the GharLine backend on port 8000."
      );
    } finally {
      setBootLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const activeProfile = profiles[0] ?? null;

  const handleLastCallUpdated = useCallback((iso: string) => {
    setProfiles((prev) =>
      prev.map((row, idx) => (idx === 0 ? { ...row, last_call_at: iso } : row))
    );
  }, []);

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {/* Tablet 80px rail / Desktop 240px sidebar */}
      <nav className="app-nav-desktop" aria-label="Primary">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--space-2)",
            padding: "var(--space-0) var(--space-2)",
          }}
        >
          <span
            aria-hidden="true"
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: "var(--size-control-sm)",
              height: "var(--size-control-sm)",
              borderRadius: "var(--radius-sm)",
              backgroundColor: "var(--color-primary)",
              color: "var(--color-on-primary)",
              flexShrink: 0,
            }}
          >
            <PhoneCall size={20} strokeWidth={1.75} />
          </span>
          <span className="sidebar-brand-text type-title-medium">GharLine</span>
        </div>

        <a
          href="#main-content"
          aria-current="page"
          aria-label="Home"
          className="sidebar-nav-item sidebar-nav-item-active"
          style={{
            backgroundColor: "var(--color-primary-container)",
            color: "var(--color-on-primary-container)",
            textDecoration: "none",
          }}
        >
          <Home size={24} strokeWidth={1.75} aria-hidden="true" />
          <span className="sidebar-nav-label type-label-large">Home</span>
        </a>

        <div
          className="sidebar-roadmap"
          style={{
            marginTop: "auto",
            paddingTop: "var(--space-4)",
            borderTop: "1px solid var(--color-outline-variant)",
          }}
        >
          <p
            className="type-label-medium"
            style={{
              margin: "var(--space-0)",
              marginBottom: "var(--space-2)",
              color: "var(--color-on-surface-variant)",
            }}
          >
            Layer 1 active
          </p>
          <p
            className="type-body-small"
            style={{
              margin: "var(--space-0)",
              marginBottom: "var(--space-3)",
              color: "var(--color-on-surface-variant)",
            }}
          >
            Upcoming layers (not built yet):
          </p>
          <ul
            style={{
              listStyle: "none",
              margin: "var(--space-0)",
              padding: "var(--space-0)",
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-2)",
              color: "var(--color-on-surface-variant)",
            }}
          >
            {PLANNED_LAYERS.map((label) => (
              <li key={label} className="type-body-small">
                {label}
              </li>
            ))}
          </ul>
        </div>
      </nav>

      {/* Main workspace column */}
      <div className="app-main-col">
        <header
          className={`app-topbar${scrolled ? " app-topbar-scrolled" : ""}`}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", minWidth: 0 }}>
            <span className="topbar-brand-mobile type-title-medium">
              <PhoneCall
                size={20}
                strokeWidth={1.75}
                aria-hidden="true"
                style={{ color: "var(--color-primary)" }}
              />
              <span>GharLine</span>
            </span>
            <span className="topbar-page-desktop type-title-medium">Home</span>
            {activeProfile ? (
              <span
                className="type-body-medium"
                style={{
                  color: "var(--color-on-surface-variant)",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {activeProfile.display_name}
              </span>
            ) : null}
          </div>

          <TelemetryPill
            summary={telemetry}
            loading={telemetryLoading}
            onRefresh={refreshTelemetry}
          />
        </header>

        <main id="main-content" className="app-content">
          {apiKeyMissing ? (
            <div style={{ marginBottom: "var(--space-6)" }}>
              <Banner tone="warning" title="API key not configured">
                Set SARVAM_API_KEY in the backend environment to enable transcription, call card generation, and Telugu read-aloud.
              </Banner>
            </div>
          ) : null}

          {bootLoading ? (
            <p
              className="type-body-large"
              style={{ margin: "var(--space-0)", color: "var(--color-on-surface-variant)" }}
            >
              Loading GharLine...
            </p>
          ) : bootError ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)", maxWidth: "48ch" }}>
              <Banner tone="error" title="Backend unavailable">
                {bootError}
              </Banner>
              <button
                type="button"
                className="m3-btn m3-btn-primary"
                onClick={loadBootstrap}
                style={{ alignSelf: "flex-start" }}
              >
                Retry connection
              </button>
            </div>
          ) : !activeProfile ? (
            <Banner tone="warning" title="No family profile found">
              Start the backend once to seed the default Amma profile, then reload this page.
            </Banner>
          ) : (
            <HomeView
              profile={activeProfile}
              speakers={speakers}
              ttsModelLabel={ttsModelLabel}
              onDataChanged={refreshTelemetry}
              onLastCallUpdated={handleLastCallUpdated}
            />
          )}
        </main>
      </div>

      {/* Compact mobile bottom navigation (real in-page Layer 1 anchors) */}
      <nav className="app-bottom-nav" aria-label="Workspace sections">
        <a
          href="#section-notes"
          className="bottom-nav-link"
          aria-current={activeAnchor === "section-notes" ? "location" : undefined}
          onClick={() => setActiveAnchor("section-notes")}
        >
          <Mic size={24} strokeWidth={1.75} aria-hidden="true" />
          <span className="type-label-small">Notes</span>
        </a>
        <a
          href="#section-items"
          className="bottom-nav-link"
          aria-current={activeAnchor === "section-items" ? "location" : undefined}
          onClick={() => setActiveAnchor("section-items")}
        >
          <ListTodo size={24} strokeWidth={1.75} aria-hidden="true" />
          <span className="type-label-small">Items</span>
        </a>
        <a
          href="#section-call-card"
          className="bottom-nav-link"
          aria-current={activeAnchor === "section-call-card" ? "location" : undefined}
          onClick={() => setActiveAnchor("section-call-card")}
        >
          <PhoneCall size={24} strokeWidth={1.75} aria-hidden="true" />
          <span className="type-label-small">Card</span>
        </a>
        <a
          href="#section-debrief"
          className="bottom-nav-link"
          aria-current={activeAnchor === "section-debrief" ? "location" : undefined}
          onClick={() => setActiveAnchor("section-debrief")}
        >
          <MessageSquareText size={24} strokeWidth={1.75} aria-hidden="true" />
          <span className="type-label-small">Debrief</span>
        </a>
      </nav>
    </div>
  );
}
export default App;
