import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AudioLines, Bell, FileText, Moon, PhoneCall, Plus, Sun, User, Users } from "lucide-react";
import {
  ApiError,
  fetchLanguages,
  fetchSpeakers,
  getHealth,
  getProfiles,
  getStoredDemoPasscode,
  getTelemetrySummary,
  setStoredDemoPasscode,
} from "./api";
import { Banner } from "./components/Banner";
import { KolamMotif } from "./components/KolamMotif";
import {
  GITHUB_REPO_URL,
  NotFoundView,
  PrivacyPolicyView,
  TermsView,
} from "./components/LegalViews";
import { TelemetryPill } from "./components/TelemetryPill";
import { PwaInstallCard } from "./components/UiExtras";
import type {
  FamilyProfile,
  LanguageInfo,
  SpeakerOption,
  TelemetrySummary,
} from "./types";
import { CallsView } from "./views/CallsView";
import { DocsView } from "./views/DocsView";
import { HomeView } from "./views/HomeView";
import { ProfileView } from "./views/ProfileView";
import { ProfilesView } from "./views/ProfilesView";
import { RemindersView } from "./views/RemindersView";

type PrimaryView = "desk" | "family" | "calls" | "bills" | "reminders" | "profile";
type ThemePref = "light" | "dark";
type AppRoute =
  | { kind: "app"; view: PrimaryView }
  | { kind: "privacy" }
  | { kind: "terms" }
  | { kind: "not-found" };

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const FIRST_GEN_STORAGE_KEY = "gharline-first-gen-done";
const PWA_DISMISSED_STORAGE_KEY = "gharline-pwa-dismissed";

const VIEW_PATHS: Record<PrimaryView, string> = {
  desk: "/",
  family: "/family",
  calls: "/calls",
  bills: "/bills",
  reminders: "/reminders",
  profile: "/profile",
};

function normalizePathname(raw: string): string {
  const trimmed = raw.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

function parseRoute(pathname: string): AppRoute {
  const norm = normalizePathname(pathname);
  if (norm === "/" || norm === "/desk") return { kind: "app", view: "desk" };
  if (norm === "/family") return { kind: "app", view: "family" };
  if (norm === "/calls") return { kind: "app", view: "calls" };
  if (norm === "/bills") return { kind: "app", view: "bills" };
  if (norm === "/reminders") return { kind: "app", view: "reminders" };
  if (norm === "/profile") return { kind: "app", view: "profile" };
  if (norm === "/privacy") return { kind: "privacy" };
  if (norm === "/terms") return { kind: "terms" };
  return { kind: "not-found" };
}

function getInitialRoute(): AppRoute {
  if (typeof window === "undefined") return { kind: "app", view: "desk" };
  return parseRoute(window.location.pathname);
}

function readStorageFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function readIsStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const displayStandalone =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  const iosStandalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return displayStandalone || iosStandalone;
}

function BootSkeleton() {
  return (
    <div className="stack-6" aria-busy="true" aria-label="Loading workspace">
      <div className="skeleton-block skeleton-banner" />
      <div className="pb-desk-grid">
        <div className="stack-6">
          <div className="skeleton-block skeleton-capture" />
          <div className="skeleton-block skeleton-items" />
        </div>
        <div className="skeleton-block skeleton-card" />
      </div>
    </div>
  );
}

export function App() {
  const [route, setRoute] = useState<AppRoute>(getInitialRoute);
  const activeView: PrimaryView = route.kind === "app" ? route.view : "desk";
  const lastPrimaryViewRef = useRef<PrimaryView>(
    route.kind === "app" ? route.view : "desk"
  );
  const [openAddProfileOnMount, setOpenAddProfileOnMount] = useState(false);
  const [themePref, setThemePref] = useState<ThemePref>(() => {
    try {
      const saved = localStorage.getItem("gharline-theme");
      if (saved === "dark") return "dark";
    } catch {
      // Ignore storage restrictions
    }
    return "light";
  });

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
  const [demoMode, setDemoMode] = useState(false);
  const [demoPasscodeRequired, setDemoPasscodeRequired] = useState(false);
  const [demoMaxSpendInr, setDemoMaxSpendInr] = useState<number | null>(null);
  const [demoPasscodeInput, setDemoPasscodeInput] = useState(() =>
    getStoredDemoPasscode()
  );
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [deferredInstallPrompt, setDeferredInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [firstGenDone, setFirstGenDone] = useState<boolean>(() =>
    readStorageFlag(FIRST_GEN_STORAGE_KEY)
  );
  const [pwaDismissed, setPwaDismissed] = useState<boolean>(() =>
    readStorageFlag(PWA_DISMISSED_STORAGE_KEY)
  );
  const [isStandalone, setIsStandalone] = useState<boolean>(() =>
    readIsStandalone()
  );
  const [sharedCallAudioFile, setSharedCallAudioFile] = useState<File | null>(null);
  const [sharedDocFile, setSharedDocFile] = useState<File | null>(null);
  const [sharedNoteText, setSharedNoteText] = useState<string | null>(null);

  const navigateToPath = useCallback(
    (pathname: string, options?: { hash?: string; replace?: boolean }) => {
      const targetPath = normalizePathname(pathname);
      const hash = options?.hash ?? "";
      const nextRoute = parseRoute(targetPath);
      if (nextRoute.kind === "app") {
        lastPrimaryViewRef.current = nextRoute.view;
      }
      if (typeof window !== "undefined") {
        const currentUrl = `${normalizePathname(window.location.pathname)}${window.location.hash}`;
        const nextUrl = `${targetPath}${hash}`;
        if (currentUrl !== nextUrl || window.location.search) {
          if (options?.replace) {
            window.history.replaceState({}, "", nextUrl);
          } else {
            window.history.pushState({}, "", nextUrl);
          }
        }
      }
      setRoute(nextRoute);
      if (hash && typeof document !== "undefined") {
        const targetId = hash.replace(/^#/, "");
        window.requestAnimationFrame(() => {
          document.getElementById(targetId)?.scrollIntoView({ behavior: "auto" });
        });
      }
    },
    []
  );

  const navigateToView = useCallback(
    (view: PrimaryView, options?: { replace?: boolean }) => {
      navigateToPath(VIEW_PATHS[view], options);
    },
    [navigateToPath]
  );

  useEffect(() => {
    const onPopState = () => {
      const next = parseRoute(window.location.pathname);
      if (next.kind === "app") {
        lastPrimaryViewRef.current = next.view;
      }
      setRoute(next);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Consume Android/OS Web Share Target payload staged by sw.js (never auto-uploads audio!)
  useEffect(() => {
    if (typeof window === "undefined" || typeof caches === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("shared") !== "1") return;

    let cancelled = false;
    (async () => {
      let targetView: PrimaryView | null = null;
      try {
        const cache = await caches.open("gharline-share-inbox");
        const metaResp = await cache.match("/__shared__/meta");
        const fileResp = await cache.match("/__shared__/file");
        const meta = metaResp
          ? ((await metaResp.json()) as {
              title?: string;
              text?: string;
              url?: string;
              file?: { name?: string; type?: string } | null;
            })
          : null;

        let sharedFile: File | null = null;
        if (fileResp) {
          const blob = await fileResp.blob();
          const encodedName = fileResp.headers.get("X-GharLine-Filename");
          const fileName =
            meta?.file?.name ||
            (encodedName ? decodeURIComponent(encodedName) : "shared-file");
          const mimeType =
            meta?.file?.type || blob.type || "application/octet-stream";
          sharedFile = new File([blob], fileName, { type: mimeType });
        }

        await cache.delete("/__shared__/meta");
        await cache.delete("/__shared__/file");
        if (cancelled) return;

        if (sharedFile) {
          const lower = sharedFile.name.toLowerCase();
          const isAudio =
            sharedFile.type.startsWith("audio/") ||
            /\.(mp3|m4a|wav|ogg|opus|webm|mp4|aac|flac)$/.test(lower);
          const isDoc =
            sharedFile.type.startsWith("image/") ||
            sharedFile.type === "application/pdf" ||
            /\.(png|jpg|jpeg|tif|tiff|pdf|docx)$/.test(lower);
          if (isAudio) {
            setSharedCallAudioFile(sharedFile);
            targetView = "calls";
          } else if (isDoc) {
            setSharedDocFile(sharedFile);
            targetView = "bills";
          }
        } else if (meta) {
          const combined = [meta.title, meta.text, meta.url]
            .filter(Boolean)
            .join(" - ")
            .trim();
          if (combined) {
            setSharedNoteText(combined);
            targetView = "desk";
          }
        }
      } catch {
        // Ignore cache read failures
      } finally {
        params.delete("shared");
        const query = params.toString();
        const nextPath = targetView
          ? VIEW_PATHS[targetView]
          : normalizePathname(window.location.pathname);
        const nextUrl = `${nextPath}${query ? `?${query}` : ""}${window.location.hash}`;
        window.history.replaceState({}, "", nextUrl);
        if (!cancelled && targetView) {
          lastPrimaryViewRef.current = targetView;
          setRoute({ kind: "app", view: targetView });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  useEffect(() => {
    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setDeferredInstallPrompt(null);
      setIsStandalone(true);
      setPwaDismissed(true);
      try {
        localStorage.setItem(PWA_DISMISSED_STORAGE_KEY, "1");
      } catch {
        // Ignore storage restrictions
      }
    };
    const onFirstGen = () => {
      setFirstGenDone(true);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);
    window.addEventListener("gharline:first-gen", onFirstGen);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
      window.removeEventListener("gharline:first-gen", onFirstGen);
    };
  }, []);

  const handlePwaInstall = useCallback(async () => {
    if (!deferredInstallPrompt) return;
    try {
      await deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setPwaDismissed(true);
        try {
          localStorage.setItem(PWA_DISMISSED_STORAGE_KEY, "1");
        } catch {
          // Ignore storage restrictions
        }
      }
    } catch {
      // Ignore dismissed/aborted prompt errors
    } finally {
      setDeferredInstallPrompt(null);
    }
  }, [deferredInstallPrompt]);

  const handleDismissPwa = useCallback(() => {
    setPwaDismissed(true);
    try {
      localStorage.setItem(PWA_DISMISSED_STORAGE_KEY, "1");
    } catch {
      // Ignore storage restrictions
    }
  }, []);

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
      setDemoMode(Boolean(health.demo_mode));
      setDemoPasscodeRequired(Boolean(health.demo_passcode_required));
      setDemoMaxSpendInr(
        typeof health.demo_max_spend_inr === "number"
          ? health.demo_max_spend_inr
          : null
      );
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
    navigateToView("family");
  }, [navigateToView]);

  const handleSnapBill = useCallback(
    (file: File) => {
      setSharedDocFile(file);
      navigateToView("bills");
    },
    [navigateToView]
  );

  const handleBackFromLegal = useCallback(() => {
    navigateToView(lastPrimaryViewRef.current);
  }, [navigateToView]);

  const handleGoHome = useCallback(() => {
    navigateToView("desk");
  }, [navigateToView]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", themePref);
    try {
      localStorage.setItem("gharline-theme", themePref);
    } catch {
      // Ignore storage restrictions
    }
  }, [themePref]);

  const toggleTheme = useCallback(() => {
    setThemePref((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  const routeKey = route.kind === "app" ? route.view : route.kind;

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.hash) return;
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [routeKey]);

  const handleLinkNav = useCallback(
    (pathname: string, hash?: string) =>
      (e: React.MouseEvent<HTMLAnchorElement>) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
          return;
        }
        e.preventDefault();
        navigateToPath(pathname, { hash });
      },
    [navigateToPath]
  );

  const themeToggleAria = `Switch to ${themePref === "dark" ? "light" : "dark"} theme`;

  return (
    <div className="app-shell">
      <div className="pb-kolam-bg-layer" aria-hidden="true">
        <KolamMotif variant="corner" mode="load" className="pb-kolam-bg-top" />
        <KolamMotif variant="corner" mode="load" className="pb-kolam-bg-bottom" />
      </div>

      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {/* Single 72px Cobalt Header — No Sidebar, No Second Title Bar */}
      <header className="app-header">
        <div className="app-header-inner">
          <div className="header-left">
            <a
              href="/"
              className="header-brand"
              aria-label="GharLine"
              onClick={handleLinkNav("/")}
              style={{
                textDecoration: "none",
                color: "inherit",
                justifyContent: "center",
                minHeight: "var(--size-control-md)",
                minWidth: "var(--size-control-md)",
              }}
            >
              <span aria-hidden="true" className="shell-brand-badge">
                <PhoneCall size={20} strokeWidth={2.25} />
              </span>
              <span className="brand-wordmark">GharLine</span>
            </a>

            <nav className="header-nav" aria-label="Primary">
              <button
                type="button"
                aria-current={route.kind === "app" && activeView === "desk" ? "page" : undefined}
                onClick={() => navigateToView("desk")}
                className={`header-nav-item${route.kind === "app" && activeView === "desk" ? " header-nav-item-active" : ""}`}
              >
                <PhoneCall size={18} strokeWidth={2.25} aria-hidden="true" />
                <span>Call desk</span>
              </button>

              <button
                type="button"
                aria-current={route.kind === "app" && activeView === "family" ? "page" : undefined}
                onClick={() => navigateToView("family")}
                className={`header-nav-item${route.kind === "app" && activeView === "family" ? " header-nav-item-active" : ""}`}
              >
                <Users size={18} strokeWidth={2.25} aria-hidden="true" />
                <span>Family</span>
              </button>

              <button
                type="button"
                aria-current={route.kind === "app" && activeView === "calls" ? "page" : undefined}
                onClick={() => navigateToView("calls")}
                className={`header-nav-item${route.kind === "app" && activeView === "calls" ? " header-nav-item-active" : ""}`}
              >
                <AudioLines size={18} strokeWidth={2.25} aria-hidden="true" />
                <span>Calls</span>
              </button>

              <button
                type="button"
                aria-current={route.kind === "app" && activeView === "bills" ? "page" : undefined}
                onClick={() => navigateToView("bills")}
                className={`header-nav-item${route.kind === "app" && activeView === "bills" ? " header-nav-item-active" : ""}`}
              >
                <FileText size={18} strokeWidth={2.25} aria-hidden="true" />
                <span>Bills</span>
              </button>

              <button
                type="button"
                aria-current={route.kind === "app" && activeView === "reminders" ? "page" : undefined}
                onClick={() => navigateToView("reminders")}
                className={`header-nav-item${route.kind === "app" && activeView === "reminders" ? " header-nav-item-active" : ""}`}
              >
                <Bell size={18} strokeWidth={2.25} aria-hidden="true" />
                <span>Reminders</span>
              </button>
            </nav>
          </div>

          <div className="header-right">
            <button
              type="button"
              className={`header-profile-btn${route.kind === "app" && activeView === "profile" ? " header-profile-btn-active" : ""}`}
              aria-current={route.kind === "app" && activeView === "profile" ? "page" : undefined}
              aria-label="Profile"
              onClick={() => navigateToView("profile")}
            >
              <User size={18} strokeWidth={2.25} aria-hidden="true" />
              <span className="header-profile-label">Profile</span>
            </button>

            <button
              type="button"
              className="header-theme-btn"
              onClick={toggleTheme}
              aria-label={themeToggleAria}
            >
              {themePref === "dark" ? (
                <Sun size={18} strokeWidth={2} aria-hidden="true" />
              ) : (
                <Moon size={18} strokeWidth={2} aria-hidden="true" />
              )}
              <span className="header-theme-label">
                {themePref === "dark" ? "Light" : "Dark"}
              </span>
            </button>

            <TelemetryPill
              summary={telemetry}
              loading={telemetryLoading}
              onRefresh={refreshTelemetry}
              placement="top-right"
            />
          </div>
        </div>
        <svg
          className="pb-header-kolam-border"
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            <pattern
              id="pb-header-kolam-tile"
              width="32"
              height="12"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M 0 6 C 4 1, 12 1, 16 6 C 20 11, 28 11, 32 6 M 0 6 C 4 11, 12 11, 16 6 C 20 1, 28 1, 32 6"
                fill="none"
                stroke="rgba(255, 255, 255, 0.5)"
                strokeWidth="1.25"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="8" cy="6" r="1.6" fill="#FFB000" />
              <circle cx="24" cy="6" r="1.6" fill="#FFB000" />
              <circle cx="0" cy="6" r="1.1" fill="rgba(255, 255, 255, 0.7)" />
              <circle cx="16" cy="6" r="1.1" fill="rgba(255, 255, 255, 0.7)" />
              <circle cx="32" cy="6" r="1.1" fill="rgba(255, 255, 255, 0.7)" />
            </pattern>
          </defs>
          <rect width="100%" height="12" fill="url(#pb-header-kolam-tile)" />
        </svg>
      </header>

      <main id="main-content" className="app-content">
        {route.kind === "privacy" ? (
          <PrivacyPolicyView onBack={handleBackFromLegal} />
        ) : route.kind === "terms" ? (
          <TermsView onBack={handleBackFromLegal} />
        ) : route.kind === "not-found" ? (
          <NotFoundView onGoHome={handleGoHome} />
        ) : (
          <>
            <p
              className="type-body-medium muted m0"
              style={{ marginBottom: "var(--space-4)" }}
            >
              GharLine helps you prepare for calls home and follow up after, in their language.
            </p>

            <PwaInstallCard
              visible={firstGenDone && !pwaDismissed && !isStandalone}
              canPrompt={Boolean(deferredInstallPrompt)}
              onInstall={handlePwaInstall}
              onDismiss={handleDismissPwa}
            />

            {!isOnline ? (
              <div className="app-banner-gap">
                <Banner tone="warning" title="You are offline">
                  Saved app shell is available, and API actions will pause until you reconnect.
                </Banner>
              </div>
            ) : null}

            {apiKeyMissing ? (
              <div className="app-banner-gap">
                <Banner tone="warning" title="API key not configured">
                  Set SARVAM_API_KEY in the backend environment to enable transcription, call card generation, and native-language read-aloud.
                </Banner>
              </div>
            ) : null}

            {demoMode ? (
              <div className="app-banner-gap">
                <Banner tone="info" title="Hosted live demo">
                  <div className="stack-2">
                    <span>
                      Shared sandbox running on public models with server-side rate limits
                      {demoMaxSpendInr !== null ? ` and a ₹${demoMaxSpendInr.toFixed(0)} spend cap` : ""}. Use sample data only. Please do not upload real private bills or calls.
                    </span>
                    {demoPasscodeRequired ? (
                      <div className="row-wrap" style={{ alignItems: "center", gap: "var(--space-2)" }}>
                        <input
                          type="password"
                          className="m3-input"
                          aria-label="Demo passcode"
                          placeholder="Enter demo passcode"
                          value={demoPasscodeInput}
                          onChange={(e) => {
                            setDemoPasscodeInput(e.target.value);
                            setStoredDemoPasscode(e.target.value);
                          }}
                          style={{ maxWidth: "16rem" }}
                        />
                      </div>
                    ) : null}
                  </div>
                </Banner>
              </div>
            ) : null}

            {bootLoading ? (
              <BootSkeleton />
            ) : bootError ? (
              <div className="stack-4 app-status-measure">
                <Banner tone="error" title="Backend unavailable">
                  {bootError}
                </Banner>
                <button
                  type="button"
                  className="pb-btn pb-btn-cobalt app-align-start"
                  onClick={loadBootstrap}
                >
                  Retry connection
                </button>
              </div>
            ) : (
              <div key={activeView}>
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
                      navigateToView("desk");
                    }}
                    onProfilesChanged={refreshProfiles}
                  />
                ) : activeView === "calls" ? (
                  <CallsView
                    activeProfile={activeProfile}
                    profiles={profiles}
                    languages={languages}
                    sharedAudioFile={sharedCallAudioFile}
                    onConsumedSharedAudio={() => setSharedCallAudioFile(null)}
                    onSelectProfile={(id) => setActiveProfileId(id)}
                    onOpenFamily={handleOpenAddFirstMember}
                    onDataChanged={handleDeskDataChanged}
                  />
                ) : activeView === "bills" ? (
                  <DocsView
                    activeProfile={activeProfile}
                    profiles={profiles}
                    languages={languages}
                    sharedDocFile={sharedDocFile}
                    onConsumedSharedDoc={() => setSharedDocFile(null)}
                    onSelectProfile={(id) => setActiveProfileId(id)}
                    onOpenFamily={handleOpenAddFirstMember}
                    onDataChanged={handleDeskDataChanged}
                  />
                ) : activeView === "profile" ? (
                  <ProfileView
                    profiles={profiles}
                    activeProfileId={activeProfile?.id ?? null}
                    onSelectProfile={(id) => setActiveProfileId(id)}
                    onOpenDesk={() => navigateToView("desk")}
                    onDataChanged={handleDeskDataChanged}
                  />
                ) : activeView === "reminders" ? (
                  <RemindersView
                    activeProfile={activeProfile}
                    profiles={profiles}
                    languages={languages}
                    isOnline={isOnline}
                    onSelectProfile={(id) => setActiveProfileId(id)}
                    onOpenFamily={handleOpenAddFirstMember}
                  />
                ) : !activeProfile ? (
                  <section className="stack-4 app-status-measure">
                    <h1 className="type-headline-large m0">Call desk</h1>
                    <Banner tone="info" title="No family profiles yet">
                      Add your first family member with their preferred Indian language to start capturing notes and generating call cards.
                    </Banner>
                    <button
                      type="button"
                      className="pb-btn pb-btn-cobalt app-align-start"
                      onClick={handleOpenAddFirstMember}
                    >
                      <Plus size={20} strokeWidth={2.25} aria-hidden="true" />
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
                    sharedNoteText={sharedNoteText}
                    onConsumedSharedNote={() => setSharedNoteText(null)}
                    onSelectProfile={(id) => setActiveProfileId(id)}
                    onOpenFamily={() => navigateToView("family")}
                    onOpenReminders={() => navigateToView("reminders")}
                    onSnapBill={handleSnapBill}
                    onDataChanged={handleDeskDataChanged}
                    onLastCallUpdated={handleLastCallUpdated}
                  />
                )}
              </div>
            )}
          </>
        )}

        <footer className="legal-footer" aria-label="Site information">
          <div className="legal-footer-links">
            <a
              href="/privacy"
              aria-current={route.kind === "privacy" ? "page" : undefined}
              onClick={handleLinkNav("/privacy")}
            >
              Privacy Policy
            </a>
            <a
              href="/terms"
              aria-current={route.kind === "terms" ? "page" : undefined}
              onClick={handleLinkNav("/terms")}
            >
              Terms
            </a>
            <a
              href="/privacy#cookies"
              onClick={handleLinkNav("/privacy", "#cookies")}
            >
              No tracking cookies
            </a>
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              Source code
            </a>
          </div>
        </footer>
      </main>

      {/* Mobile Bottom Navigation (<640px) */}
      <nav className="app-bottom-nav" aria-label="Primary sections">
        <button
          type="button"
          className="bottom-nav-link"
          aria-label="Call desk"
          aria-current={route.kind === "app" && activeView === "desk" ? "page" : undefined}
          onClick={() => navigateToView("desk")}
        >
          <PhoneCall size={20} strokeWidth={2.25} aria-hidden="true" />
          <span className="bottom-nav-label-full" aria-hidden="true">Call desk</span>
          <span className="bottom-nav-label-short" aria-hidden="true">Desk</span>
        </button>
        <button
          type="button"
          className="bottom-nav-link"
          aria-label="Family"
          aria-current={route.kind === "app" && activeView === "family" ? "page" : undefined}
          onClick={() => navigateToView("family")}
        >
          <Users size={20} strokeWidth={2.25} aria-hidden="true" />
          <span>Family</span>
        </button>
        <button
          type="button"
          className="bottom-nav-link"
          aria-label="Calls"
          aria-current={route.kind === "app" && activeView === "calls" ? "page" : undefined}
          onClick={() => navigateToView("calls")}
        >
          <AudioLines size={20} strokeWidth={2.25} aria-hidden="true" />
          <span>Calls</span>
        </button>
        <button
          type="button"
          className="bottom-nav-link"
          aria-label="Bills"
          aria-current={route.kind === "app" && activeView === "bills" ? "page" : undefined}
          onClick={() => navigateToView("bills")}
        >
          <FileText size={20} strokeWidth={2.25} aria-hidden="true" />
          <span>Bills</span>
        </button>
        <button
          type="button"
          className="bottom-nav-link"
          aria-label="Reminders"
          aria-current={route.kind === "app" && activeView === "reminders" ? "page" : undefined}
          onClick={() => navigateToView("reminders")}
        >
          <Bell size={20} strokeWidth={2.25} aria-hidden="true" />
          <span className="bottom-nav-label-full" aria-hidden="true">Reminders</span>
          <span className="bottom-nav-label-short" aria-hidden="true">Alerts</span>
        </button>
      </nav>
    </div>
  );
}

export default App;
