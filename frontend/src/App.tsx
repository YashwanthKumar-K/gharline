import { useCallback, useEffect, useMemo, useState } from "react";
import { Moon, PhoneCall, Plus, Sun, Users } from "lucide-react";
import {
  ApiError,
  fetchLanguages,
  fetchSpeakers,
  getHealth,
  getProfiles,
  getTelemetrySummary,
} from "./api";
import { Banner } from "./components/Banner";
import { TelemetryPill } from "./components/TelemetryPill";
import type {
  FamilyProfile,
  LanguageInfo,
  SpeakerOption,
  TelemetrySummary,
} from "./types";
import { HomeView } from "./views/HomeView";
import { ProfilesView } from "./views/ProfilesView";

type PrimaryView = "desk" | "family";
type ThemePref = "auto" | "light" | "dark";

function resolveTheme(pref: ThemePref): "light" | "dark" {
  if (pref === "light" || pref === "dark") return pref;
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  return "light";
}

function BootSkeleton() {
  return (
    <div className="stack-6" aria-busy="true" aria-label="Loading workspace">
      <div className="row-wrap" style={{ paddingBottom: "var(--space-4)", borderBottom: "1px solid var(--color-outline-variant)" }}>
        <div className="skeleton-block" style={{ width: "8rem", height: "var(--size-touch-min)", borderRadius: "var(--radius-full)" }} />
        <div className="skeleton-block" style={{ width: "8rem", height: "var(--size-touch-min)", borderRadius: "var(--radius-full)" }} />
      </div>
      <div className="home-band">
        <div className="stack-6">
          <div className="stack-2">
            <div className="skeleton-line skeleton-line-lg" style={{ width: "12rem" }} />
            <div className="skeleton-line" style={{ width: "20rem", maxWidth: "100%" }} />
          </div>
          <div className="skeleton-block" style={{ height: "14rem" }} />
          <div className="skeleton-block" style={{ height: "10rem" }} />
        </div>
        <div className="skeleton-block" style={{ height: "24rem" }} />
      </div>
    </div>
  );
}

export function App() {
  const [scrolled, setScrolled] = useState(false);
  const [activeView, setActiveView] = useState<PrimaryView>("desk");
  const [openAddProfileOnMount, setOpenAddProfileOnMount] = useState(false);
  const [themePref, setThemePref] = useState<ThemePref>(() => {
    try {
      const saved = localStorage.getItem("gharline-theme");
      if (saved === "light" || saved === "dark" || saved === "auto") return saved;
    } catch {
      // Ignore storage restrictions
    }
    return "auto";
  });
  const [effectiveTheme, setEffectiveTheme] = useState<"light" | "dark">(() =>
    resolveTheme(themePref)
  );

  const [languages, setLanguages] = useState<LanguageInfo[]>([]);
  const [profiles, setProfiles] = useState<FamilyProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);

  const [speakers, setSpeakers] = useState<SpeakerOption[]>([]);
  const [speakersLoading, setSpeakersLoading] = useState(false);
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

  const refreshProfiles = useCallback(
    async (selectProfileId?: string | null) => {
      const profileList = await getProfiles();
      setProfiles(profileList);
      setActiveProfileId((prev) => {
        if (selectProfileId === null) {
          return profileList[0]?.id ?? null;
        }
        if (selectProfileId && profileList.some((p) => p.id === selectProfileId)) {
          return selectProfileId;
        }
        if (prev && profileList.some((p) => p.id === prev)) {
          return prev;
        }
        return profileList[0]?.id ?? null;
      });
    },
    []
  );

  const loadBootstrap = useCallback(async () => {
    setBootLoading(true);
    setBootError(null);
    try {
      const [health, profileList, languageList, summary] = await Promise.all([
        getHealth(),
        getProfiles(),
        fetchLanguages().catch(() => [] as LanguageInfo[]),
        getTelemetrySummary().catch(() => null),
      ]);
      setApiKeyMissing(health.api_key_configured === false);
      setProfiles(profileList);
      setActiveProfileId((prev) => {
        if (prev && profileList.some((p) => p.id === prev)) return prev;
        return profileList[0]?.id ?? null;
      });
      setLanguages(languageList);
      if (health.tts_model_label) {
        setTtsModelLabel(health.tts_model_label);
      }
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

  const activeProfile = useMemo(() => {
    if (profiles.length === 0) return null;
    if (!activeProfileId) return profiles[0];
    return profiles.find((p) => p.id === activeProfileId) ?? profiles[0];
  }, [activeProfileId, profiles]);

  // Reload speakers dynamically whenever activeProfile.language_code changes
  useEffect(() => {
    const langCode = activeProfile?.language_code;
    if (!langCode) {
      setSpeakers([]);
      return;
    }

    let cancelled = false;
    setSpeakersLoading(true);
    fetchSpeakers(langCode)
      .then((res) => {
        if (cancelled) return;
        setSpeakers(res.speakers);
        if (res.model_label) {
          setTtsModelLabel(res.model_label);
        }
      })
      .catch(() => {
        if (cancelled) return;
        const fallback =
          languages.find((l) => l.code === langCode)?.speakers ?? [];
        setSpeakers(fallback);
      })
      .finally(() => {
        if (!cancelled) setSpeakersLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeProfile?.language_code, languages]);

  const handleLastCallUpdated = useCallback((profileId: string, iso: string) => {
    setProfiles((prev) =>
      prev.map((row) =>
        row.id === profileId ? { ...row, last_call_at: iso } : row
      )
    );
  }, []);

  const handleDeskDataChanged = useCallback(() => {
    refreshTelemetry();
    refreshProfiles().catch(() => {
      // Non-fatal while offline
    });
  }, [refreshProfiles, refreshTelemetry]);

  const handleOpenAddFirstMember = useCallback(() => {
    setOpenAddProfileOnMount(true);
    setActiveView("family");
  }, []);

  const pageTitle = activeView === "desk" ? "Call desk" : "Family";

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", themePref);
    try {
      localStorage.setItem("gharline-theme", themePref);
    } catch {
      // Ignore storage restrictions
    }
    setEffectiveTheme(resolveTheme(themePref));
    if (themePref !== "auto" || typeof window === "undefined" || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setEffectiveTheme(mq.matches ? "dark" : "light");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [themePref]);

  const toggleTheme = useCallback(() => {
    const next: ThemePref = resolveTheme(themePref) === "dark" ? "light" : "dark";
    setThemePref(next);
  }, [themePref]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [activeView]);

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {/* Committed deep-pine tablet 80px rail / desktop 240px sidebar */}
      <nav className="app-nav-desktop" aria-label="Primary">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--space-3)",
            padding: "var(--space-0) var(--space-1)",
          }}
        >
          <span aria-hidden="true" className="shell-brand-badge">
            <PhoneCall size={20} strokeWidth={1.75} />
          </span>
          <span className="sidebar-brand-text brand-wordmark">GharLine</span>
        </div>

        <div className="sidebar-nav-list">
          <button
            type="button"
            aria-current={activeView === "desk" ? "page" : undefined}
            aria-label="Call desk"
            onClick={() => setActiveView("desk")}
            className={`sidebar-nav-item${activeView === "desk" ? " sidebar-nav-item-active" : ""}`}
          >
            <PhoneCall size={24} strokeWidth={1.75} aria-hidden="true" />
            <span className="sidebar-nav-label type-label-large">Call desk</span>
          </button>

          <button
            type="button"
            aria-current={activeView === "family" ? "page" : undefined}
            aria-label="Family"
            onClick={() => setActiveView("family")}
            className={`sidebar-nav-item${activeView === "family" ? " sidebar-nav-item-active" : ""}`}
          >
            <Users size={24} strokeWidth={1.75} aria-hidden="true" />
            <span className="sidebar-nav-label type-label-large">Family</span>
          </button>
        </div>

        <div className="shell-footer stack-3">
          <button
            type="button"
            className="shell-theme-btn"
            onClick={toggleTheme}
            aria-label={`Switch to ${effectiveTheme === "dark" ? "light" : "dark"} theme`}
          >
            {effectiveTheme === "dark" ? (
              <Sun size={16} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Moon size={16} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span className="sidebar-nav-label type-label-medium">
              {effectiveTheme === "dark" ? "Light theme" : "Dark theme"}
            </span>
          </button>
          <p className="shell-lang-meta type-body-small m0 tabular-nums">
            {languages.length > 0
              ? `${languages.length} Indian languages ready`
              : "Multilingual call desk"}
          </p>
        </div>
      </nav>

      {/* Main workspace column */}
      <div className="app-main-col">
        <header
          className={`app-topbar${scrolled ? " app-topbar-scrolled" : ""}`}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", minWidth: 0 }}>
            <span className="topbar-brand-mobile type-title-medium">
              <PhoneCall
                size={20}
                strokeWidth={1.75}
                aria-hidden="true"
                className="accent-ink"
              />
              <span className="brand-wordmark">GharLine</span>
            </span>
            <span className="topbar-page-desktop type-title-medium">
              {pageTitle}
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
            <button
              type="button"
              className="m3-icon-btn topbar-theme-btn"
              onClick={toggleTheme}
              aria-label={`Switch to ${effectiveTheme === "dark" ? "light" : "dark"} theme`}
            >
              {effectiveTheme === "dark" ? (
                <Sun size={20} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Moon size={20} strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>
            <TelemetryPill
              summary={telemetry}
              loading={telemetryLoading}
              onRefresh={refreshTelemetry}
            />
          </div>
        </header>

        <main id="main-content" className="app-content">
          {apiKeyMissing ? (
            <div style={{ marginBottom: "var(--space-6)" }}>
              <Banner tone="warning" title="API key not configured">
                Set SARVAM_API_KEY in the backend environment to enable transcription, call card generation, and native-language read-aloud.
              </Banner>
            </div>
          ) : null}

          {bootLoading ? (
            <BootSkeleton />
          ) : bootError ? (
            <div className="stack-4" style={{ maxWidth: "48ch" }}>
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
          ) : (
            <div key={activeView} className="view-enter">
              {activeView === "family" ? (
                <ProfilesView
                  profiles={profiles}
                  activeProfileId={activeProfile?.id ?? null}
                  languages={languages}
                  openAddOnMount={openAddProfileOnMount}
                  onConsumedOpenAdd={() => setOpenAddProfileOnMount(false)}
                  onSelectProfile={(id) => setActiveProfileId(id)}
                  onOpenCallDesk={(id) => {
                    setActiveProfileId(id);
                    setActiveView("desk");
                  }}
                  onProfilesChanged={refreshProfiles}
                />
              ) : !activeProfile ? (
                <section className="stack-4" style={{ alignItems: "flex-start", maxWidth: "48ch" }}>
                  <h1 className="type-headline-large m0">Call desk</h1>
                  <Banner tone="info" title="No family profiles yet">
                    Add your first family member with their preferred Indian language to start capturing notes and generating call cards.
                  </Banner>
                  <button
                    type="button"
                    className="m3-btn m3-btn-primary"
                    onClick={handleOpenAddFirstMember}
                  >
                    <Plus size={20} strokeWidth={1.75} aria-hidden="true" />
                    <span>Add family member</span>
                  </button>
                </section>
              ) : (
                <HomeView
                  profile={activeProfile}
                  profiles={profiles}
                  languages={languages}
                  speakers={speakers}
                  speakersLoading={speakersLoading}
                  ttsModelLabel={ttsModelLabel}
                  onSelectProfile={(id) => setActiveProfileId(id)}
                  onOpenFamily={() => setActiveView("family")}
                  onDataChanged={handleDeskDataChanged}
                  onLastCallUpdated={handleLastCallUpdated}
                />
              )}
            </div>
          )}
        </main>
      </div>

      {/* Compact mobile bottom navigation */}
      <nav className="app-bottom-nav" aria-label="Primary sections">
        <button
          type="button"
          className="bottom-nav-link"
          aria-current={activeView === "desk" ? "page" : undefined}
          onClick={() => setActiveView("desk")}
        >
          <PhoneCall size={24} strokeWidth={1.75} aria-hidden="true" />
          <span className="type-label-small">Call desk</span>
        </button>
        <button
          type="button"
          className="bottom-nav-link"
          aria-current={activeView === "family" ? "page" : undefined}
          onClick={() => setActiveView("family")}
        >
          <Users size={24} strokeWidth={1.75} aria-hidden="true" />
          <span className="type-label-small">Family</span>
        </button>
      </nav>
    </div>
  );
}

export default App;
