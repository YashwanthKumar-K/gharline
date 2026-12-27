import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bell,
  BellOff,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Smartphone,
  Trash2,
  WifiOff,
} from "lucide-react";
import {
  ApiError,
  createReminder,
  deleteReminder,
  detectIndicLang,
  getReminderIcsUrl,
  listReminders,
  markReminderNotified,
  toHtmlLang,
  updateReminder,
} from "../api";
import { Banner } from "../components/Banner";
import { EmptyState } from "../components/UiExtras";
import {
  getMemberSwatchIndex,
  MonogramAvatar,
  SegmentedControl,
} from "../components/Controls";
import type {
  FamilyProfile,
  LanguageInfo,
  ReminderChannelPref,
  ReminderRecord,
  ReminderRecurrence,
} from "../types";

interface RemindersViewProps {
  activeProfile: FamilyProfile | null;
  profiles: FamilyProfile[];
  languages: LanguageInfo[];
  isOnline: boolean;
  onSelectProfile: (profileId: string) => void;
  onOpenFamily: () => void;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

type NotificationState = "unsupported" | "default" | "granted" | "denied";
type FilterMode = "all" | "active";

const IST_TIMEZONE = "Asia/Kolkata";
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const NOTIFY_CHECK_INTERVAL_MS = 30000;
const WEEKLY_DUE_WINDOW_MS = 10 * 60 * 1000;
const WEEKLY_COOLDOWN_MS = 60 * 60 * 1000;

const PLATFORM_CAPABILITIES = [
  {
    platform: "Chrome / Edge desktop",
    install: "Install prompt",
    offlineAlarm: "Via .ics import",
    inAppNotice: "Open tab only",
  },
  {
    platform: "Android Chrome",
    install: "Install prompt",
    offlineAlarm: "Via .ics import",
    inAppNotice: "Open tab only",
  },
  {
    platform: "iOS Safari",
    install: "Share, Add to Home Screen",
    offlineAlarm: "Via .ics import",
    inAppNotice: "Limited while Home Screen app is open",
  },
] as const;

function readNotificationState(): NotificationState {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  const perm = Notification.permission;
  if (perm === "granted" || perm === "denied" || perm === "default") {
    return perm;
  }
  return "default";
}

function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false;
  const mqMatch =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  const iosStandalone = Boolean(
    (window.navigator as Navigator & { standalone?: boolean }).standalone
  );
  return mqMatch || iosStandalone;
}

function computeNextSunday1900Ist(): { dateStr: string; timeStr: string } {
  const nowIstMs = Date.now() + IST_OFFSET_MS;
  const istNow = new Date(nowIstMs);
  const day = istNow.getUTCDay(); // 0 = Sunday
  let daysAhead = (7 - day) % 7;
  const istHour = istNow.getUTCHours();
  if (daysAhead === 0 && istHour >= 19) {
    daysAhead = 7;
  }
  const target = new Date(
    Date.UTC(
      istNow.getUTCFullYear(),
      istNow.getUTCMonth(),
      istNow.getUTCDate() + daysAhead,
      19,
      0,
      0
    )
  );
  const year = target.getUTCFullYear();
  const month = String(target.getUTCMonth() + 1).padStart(2, "0");
  const date = String(target.getUTCDate()).padStart(2, "0");
  return { dateStr: `${year}-${month}-${date}`, timeStr: "19:00" };
}

function formatReminderTime(iso: string | null | undefined, tz: string): string {
  if (!iso) return "Not scheduled";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const safeTz = tz || IST_TIMEZONE;
  try {
    const formatted = new Intl.DateTimeFormat("en-IN", {
      timeZone: safeTz,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(parsed);
    return safeTz === IST_TIMEZONE ? `${formatted} IST` : `${formatted} (${safeTz})`;
  } catch {
    return parsed.toLocaleString("en-IN");
  }
}

function isReminderDueNow(reminder: ReminderRecord, nowMs: number): {
  due: boolean;
  occurrenceKey: string | null;
} {
  if (!reminder.is_active || reminder.channel_pref !== "in_app_notice") {
    return { due: false, occurrenceKey: null };
  }
  const scheduledMs = Date.parse(reminder.scheduled_at_iso);
  if (Number.isNaN(scheduledMs)) return { due: false, occurrenceKey: null };
  const lastNotifiedMs = reminder.last_notified_at
    ? Date.parse(reminder.last_notified_at)
    : NaN;

  if (reminder.recurrence === "once") {
    if (scheduledMs <= nowMs && Number.isNaN(lastNotifiedMs)) {
      return { due: true, occurrenceKey: `${reminder.id}:once:${reminder.scheduled_at_iso}` };
    }
    return { due: false, occurrenceKey: null };
  }

  // Weekly recurrence: fire once within the 10-minute window after each weekly slot.
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  if (nowMs < scheduledMs) return { due: false, occurrenceKey: null };
  const elapsedWeeks = Math.floor((nowMs - scheduledMs) / weekMs);
  const slotMs = scheduledMs + elapsedWeeks * weekMs;
  const delta = nowMs - slotMs;
  if (delta >= 0 && delta <= WEEKLY_DUE_WINDOW_MS) {
    if (!Number.isNaN(lastNotifiedMs) && nowMs - lastNotifiedMs < WEEKLY_COOLDOWN_MS) {
      return { due: false, occurrenceKey: null };
    }
    return { due: true, occurrenceKey: `${reminder.id}:week:${elapsedWeeks}` };
  }
  return { due: false, occurrenceKey: null };
}

export function RemindersView({
  activeProfile,
  profiles,
  languages,
  isOnline,
  onSelectProfile,
  onOpenFamily,
}: RemindersViewProps) {
  const defaultSlot = useMemo(() => computeNextSunday1900Ist(), []);

  const profileSelectId = useId();
  const titleInputId = useId();
  const dateInputId = useId();
  const timeInputId = useId();
  const channelSelectId = useId();
  const notesInputId = useId();
  const deleteModalTitleId = useId();

  const mountedRef = useRef(true);
  const notifiedKeysRef = useRef<Set<string>>(new Set());
  const deleteTriggerMapRef = useRef<Map<string, HTMLButtonElement | null>>(
    new Map()
  );
  const deleteModalPanelRef = useRef<HTMLDivElement>(null);
  const deleteCancelBtnRef = useRef<HTMLButtonElement>(null);
  const lastDeleteTriggerIdRef = useRef<string | null>(null);
  const deletingRef = useRef(false);

  const [reminders, setReminders] = useState<ReminderRecord[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<FilterMode>("all");

  // Create form state
  const [formProfileId, setFormProfileId] = useState<string>(
    activeProfile?.id ?? profiles[0]?.id ?? ""
  );
  const [title, setTitle] = useState("");
  const [dateStr, setDateStr] = useState(defaultSlot.dateStr);
  const [timeStr, setTimeStr] = useState(defaultSlot.timeStr);
  const [recurrence, setRecurrence] = useState<ReminderRecurrence>("weekly");
  const [channelPref, setChannelPref] =
    useState<ReminderChannelPref>("ics_calendar");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [formNotice, setFormNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  // Row mutation state
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [rowNotice, setRowNotice] = useState<{
    tone: "success" | "error" | "info";
    text: string;
  } | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  // Delete confirmation modal
  const [pendingDelete, setPendingDelete] = useState<ReminderRecord | null>(
    null
  );
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  deletingRef.current = deletingId !== null;

  // Notification permission state (NEVER auto-prompt on load!)
  const [notifPermission, setNotifPermission] = useState<NotificationState>(
    () => readNotificationState()
  );
  const [notifMessage, setNotifMessage] = useState<string | null>(null);

  // Install prompt state
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(() =>
    isStandaloneMode()
  );
  const [installMessage, setInstallMessage] = useState<string | null>(null);

  const profileIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    profiles.forEach((p, idx) => map.set(p.id, idx));
    return map;
  }, [profiles]);

  const langNameMap = useMemo(() => {
    const map = new Map<string, string>();
    languages.forEach((l) => map.set(l.code, l.name));
    return map;
  }, [languages]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Keep form profile synced when profiles change or user switches active member
  useEffect(() => {
    if (profiles.length === 0) {
      setFormProfileId("");
      return;
    }
    setFormProfileId((prev) => {
      if (prev && profiles.some((p) => p.id === prev)) return prev;
      return activeProfile?.id ?? profiles[0].id;
    });
  }, [profiles, activeProfile?.id]);

  // Listen to beforeinstallprompt and appinstalled
  useEffect(() => {
    const handleBeforeInstall = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };
    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsInstalled(true);
      setInstallMessage("GharLine was added to this device.");
    };
    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  const loadReminders = useCallback(async () => {
    if (!isOnline) {
      setListLoading(false);
      return;
    }
    setListLoading(true);
    setListError(null);
    try {
      const list = await listReminders();
      if (!mountedRef.current) return;
      setReminders(list);
    } catch (err) {
      if (!mountedRef.current) return;
      setListError(
        err instanceof ApiError
          ? err.message
          : "Could not load saved reminders. Retry once connected."
      );
    } finally {
      if (mountedRef.current) setListLoading(false);
    }
  }, [isOnline]);

  useEffect(() => {
    loadReminders();
  }, [loadReminders]);

  // Focus trap, Escape handling, and focus restoration for delete confirmation modal
  useEffect(() => {
    if (!pendingDelete) return;
    lastDeleteTriggerIdRef.current = pendingDelete.id;
    const focusTimer = window.setTimeout(() => {
      deleteCancelBtnRef.current?.focus();
    }, 0);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!deletingRef.current) {
          setPendingDelete(null);
          setDeleteError(null);
        }
        return;
      }
      if (event.key === "Tab" && deleteModalPanelRef.current) {
        const focusable = Array.from(
          deleteModalPanelRef.current.querySelectorAll<HTMLElement>(
            'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", handleKeyDown);
      const triggerId = lastDeleteTriggerIdRef.current;
      if (triggerId) {
        deleteTriggerMapRef.current.get(triggerId)?.focus();
      }
    };
  }, [pendingDelete]);

  // Check active open-tab reminders every 30s strictly while tab is open and permission granted
  useEffect(() => {
    if (notifPermission !== "granted" || !isOnline) return;
    if (typeof window === "undefined" || !("Notification" in window)) return;

    const checkDueReminders = () => {
      const nowMs = Date.now();
      for (const reminder of reminders) {
        const { due, occurrenceKey } = isReminderDueNow(reminder, nowMs);
        if (!due || !occurrenceKey || notifiedKeysRef.current.has(occurrenceKey)) {
          continue;
        }
        notifiedKeysRef.current.add(occurrenceKey);
        try {
          const memberLabel = reminder.display_name || "family";
          new Notification(reminder.title, {
            body: `Time to call ${memberLabel} (open-tab reminder).`,
            icon: "/icons/icon-192.png",
            tag: `gharline-${reminder.id}`,
          });
        } catch {
          // Notification constructor can fail inside restricted contexts
        }
        markReminderNotified(reminder.id)
          .then((updated) => {
            if (!mountedRef.current) return;
            setReminders((prev) =>
              prev.map((row) => (row.id === updated.id ? updated : row))
            );
          })
          .catch(() => {
            // Non-fatal if mark-notified fails momentarily
          });
      }
    };

    checkDueReminders();
    const timer = window.setInterval(checkDueReminders, NOTIFY_CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [notifPermission, isOnline, reminders]);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    setInstallMessage(null);
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (!mountedRef.current) return;
      if (choice.outcome === "accepted") {
        setIsInstalled(true);
        setInstallMessage("GharLine install accepted.");
      } else {
        setInstallMessage("Install dismissed. You can install later from your browser menu.");
      }
      setDeferredPrompt(null);
    } catch {
      if (!mountedRef.current) return;
      setInstallMessage("Install prompt was cancelled by the browser.");
    }
  };

  const handleEnableNotifications = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setNotifPermission("unsupported");
      return;
    }
    setNotifMessage(null);
    try {
      const result = await Notification.requestPermission();
      if (!mountedRef.current) return;
      setNotifPermission(result as NotificationState);
      if (result === "granted") {
        setNotifMessage("Open-tab notifications enabled. They fire only while GharLine stays open.");
        setLiveAnnouncement("Open-tab notifications enabled.");
      } else if (result === "denied") {
        setNotifMessage("Notifications blocked in browser settings. Use Download .ics for reliable OS alarms.");
      } else {
        setNotifMessage("Permission dismissed. You can ask again anytime or use Download .ics.");
      }
    } catch {
      if (!mountedRef.current) return;
      setNotifMessage("Browser could not request notification permission. Use Download .ics instead.");
    }
  };

  const handleTestNotification = (reminder: ReminderRecord) => {
    if (notifPermission !== "granted" || !("Notification" in window)) return;
    try {
      const memberLabel = reminder.display_name || "family";
      new Notification(`Test: ${reminder.title}`, {
        body: `Open-tab test alert for calling ${memberLabel}. Close-browser alarms require Download .ics.`,
        icon: "/icons/icon-192.png",
        tag: `gharline-test-${reminder.id}`,
      });
      setRowNotice({
        tone: "info",
        text: "Sent a local open-tab test notification.",
      });
      setLiveAnnouncement("Sent test notification.");
    } catch {
      setRowNotice({
        tone: "error",
        text: "Your browser blocked the local notification preview.",
      });
    }
  };

  const handleCreateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!isOnline || saving) return;

    const cleanTitle = title.trim();
    if (!formProfileId) {
      setFormNotice({ tone: "error", text: "Select a family member first." });
      return;
    }
    if (!cleanTitle) {
      setFormNotice({ tone: "error", text: "Enter a reminder title." });
      return;
    }
    if (!dateStr || !timeStr) {
      setFormNotice({ tone: "error", text: "Pick both a date and a time (IST)." });
      return;
    }

    setSaving(true);
    setFormNotice(null);
    const scheduledIso = `${dateStr}T${timeStr}:00+05:30`;
    try {
      const created = await createReminder({
        profile_id: formProfileId,
        title: cleanTitle,
        scheduled_at_iso: scheduledIso,
        timezone: IST_TIMEZONE,
        recurrence,
        channel_pref: channelPref,
        notes: notes.trim(),
      });
      if (!mountedRef.current) return;
      setReminders((prev) => [created, ...prev]);
      setTitle("");
      setNotes("");
      setFormNotice({
        tone: "success",
        text:
          created.channel_pref === "ics_calendar"
            ? "Reminder saved. Download the .ics file to add an offline alarm to your calendar."
            : "Reminder saved for open-tab alerts while GharLine stays open.",
      });
      setLiveAnnouncement("Reminder saved.");
    } catch (err) {
      if (!mountedRef.current) return;
      setFormNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not save reminder. Check fields and retry.",
      });
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleToggleActive = async (reminder: ReminderRecord) => {
    if (!isOnline || togglingId) return;
    setTogglingId(reminder.id);
    setRowNotice(null);
    const nextActive = !reminder.is_active;
    try {
      const updated = await updateReminder(reminder.id, {
        is_active: nextActive,
      });
      if (!mountedRef.current) return;
      setReminders((prev) =>
        prev.map((row) => (row.id === updated.id ? updated : row))
      );
      setLiveAnnouncement(
        nextActive ? "Reminder resumed." : "Reminder paused."
      );
    } catch (err) {
      if (!mountedRef.current) return;
      setRowNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not update reminder status.",
      });
    } finally {
      if (mountedRef.current) setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deletingId || !isOnline) return;
    const targetId = pendingDelete.id;
    setDeletingId(targetId);
    setDeleteError(null);
    try {
      await deleteReminder(targetId);
      if (!mountedRef.current) return;
      setReminders((prev) => prev.filter((row) => row.id !== targetId));
      setPendingDelete(null);
      setLiveAnnouncement("Reminder deleted.");
    } catch (err) {
      if (!mountedRef.current) return;
      setDeleteError(
        err instanceof ApiError ? err.message : "Could not delete reminder."
      );
    } finally {
      if (mountedRef.current) setDeletingId(null);
    }
  };

  const visibleReminders = useMemo(() => {
    if (filterMode === "active" && activeProfile) {
      return reminders.filter((row) => row.profile_id === activeProfile.id);
    }
    return reminders;
  }, [activeProfile, filterMode, reminders]);

  const permissionMeta: Record<
    NotificationState,
    { label: string; badgeClass: string; icon: typeof Bell }
  > = {
    unsupported: {
      label: "Unsupported",
      badgeClass: "rem-tag-neutral",
      icon: BellOff,
    },
    default: {
      label: "Not asked",
      badgeClass: "rem-tag-neutral",
      icon: Bell,
    },
    granted: {
      label: "Enabled (open tab only)",
      badgeClass: "rem-tag-green",
      icon: CheckCircle2,
    },
    denied: {
      label: "Blocked in browser settings",
      badgeClass: "rem-tag-vermilion",
      icon: BellOff,
    },
  };
  const currentPermMeta = permissionMeta[notifPermission];
  const PermIcon = currentPermMeta.icon;

  return (
    <div className="stack-6 rem-view">
      <div className="sr-only" role="status" aria-live="polite">
        {liveAnnouncement}
      </div>

      {/* Heading + Honest Platform Notice + Platform Matrix */}
      <section className="stack-4" aria-labelledby="rem-page-heading">
        <div className="stack-2">
          <h1 id="rem-page-heading" className="type-headline-large m0">
            Reminders
          </h1>
          <p className="type-body-medium m0 muted prose-measure">
            Schedule weekly family calls honestly. Download a calendar file for reliable offline alarms, or opt into open-tab notices while GharLine is open.
          </p>
        </div>

        <div className="rem-notice-panel" role="region" aria-label="How reminders work on your device">
          <div className="rem-notice-header">
            <AlertTriangle size={20} strokeWidth={2.25} aria-hidden="true" />
            <h2 className="type-title-medium m0">How reminders work honestly</h2>
          </div>

          <div className="rem-notice-body stack-4">
            <ul className="rem-honest-list">
              <li>
                <strong>Recommended (Download .ics):</strong> imports into Google Calendar, Apple Calendar, or Outlook for reliable <strong>offline OS alarms</strong> even when the browser is closed.
              </li>
              <li>
                <strong>In-app Notification (optional):</strong> works <strong>only while this tab or app is open</strong>. GharLine has no hidden background push server.
              </li>
            </ul>

            <div className="rem-table-desktop">
              <div className="rem-table-wrap">
                <table className="rem-matrix-table">
                  <caption className="sr-only">
                    Reminder and install capabilities by platform
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Platform</th>
                      <th scope="col">Install</th>
                      <th scope="col">Offline alarm</th>
                      <th scope="col">In-app notice</th>
                    </tr>
                  </thead>
                  <tbody>
                    {PLATFORM_CAPABILITIES.map((row) => (
                      <tr key={row.platform}>
                        <th scope="row">{row.platform}</th>
                        <td>{row.install}</td>
                        <td>{row.offlineAlarm}</td>
                        <td>{row.inAppNotice}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rem-cards-mobile">
              {PLATFORM_CAPABILITIES.map((row) => (
                <article key={row.platform} className="rem-mobile-card">
                  <h3 className="rem-mobile-card-title">{row.platform}</h3>
                  <dl className="m0">
                    <div className="rem-mobile-card-row">
                      <dt className="rem-mobile-card-label">Install</dt>
                      <dd className="rem-mobile-card-value m0">{row.install}</dd>
                    </div>
                    <div className="rem-mobile-card-row">
                      <dt className="rem-mobile-card-label">Offline alarm</dt>
                      <dd className="rem-mobile-card-value m0">
                        {row.offlineAlarm}
                      </dd>
                    </div>
                    <div className="rem-mobile-card-row">
                      <dt className="rem-mobile-card-label">In-app notice</dt>
                      <dd className="rem-mobile-card-value m0">
                        {row.inAppNotice}
                      </dd>
                    </div>
                  </dl>
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Main Two-Column Asymmetric Layout on Desktop */}
      <div className="rem-layout-grid">
        {/* Left Column: Create Form + Install + Notification Controls */}
        <div className="stack-6">
          {/* Create Reminder Form */}
          <section className="rem-card" aria-labelledby="rem-create-heading">
            <div className="rem-card-header rem-card-header-surface">
              <div className="rem-header-title-row">
                <CalendarPlus size={22} strokeWidth={2.25} aria-hidden="true" />
                <h2 id="rem-create-heading" className="type-headline-small m0">
                  Schedule a call
                </h2>
              </div>
            </div>

            {profiles.length === 0 ? (
              <div className="rem-card-body stack-4">
                <Banner tone="info" title="Add a family member first">
                  Reminders belong to a family profile so calendar invites include their language and tone note.
                </Banner>
                <button
                  type="button"
                  className="pb-btn pb-btn-cobalt app-align-start"
                  onClick={onOpenFamily}
                >
                  <Plus size={18} strokeWidth={2.25} aria-hidden="true" />
                  <span>Add family member</span>
                </button>
              </div>
            ) : (
              <form className="rem-card-body stack-4" onSubmit={handleCreateSubmit}>
                <div className="stack-2">
                  <label htmlFor={profileSelectId} className="type-label-medium">
                    Family member
                  </label>
                  <select
                    id={profileSelectId}
                    className="m3-input"
                    value={formProfileId}
                    disabled={saving || !isOnline}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setFormProfileId(nextId);
                      onSelectProfile(nextId);
                    }}
                  >
                    {profiles.map((member) => {
                      const langName =
                        langNameMap.get(member.language_code) ||
                        member.language_name ||
                        member.language_code;
                      return (
                        <option key={member.id} value={member.id}>
                          {member.display_name} ({langName})
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div className="stack-2">
                  <label htmlFor={titleInputId} className="type-label-medium">
                    Reminder title
                  </label>
                  <input
                    id={titleInputId}
                    type="text"
                    className="m3-input"
                    maxLength={160}
                    placeholder="Call Amma — Sunday catch-up"
                    value={title}
                    disabled={saving || !isOnline}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </div>

                <div className="form-two-col">
                  <div className="stack-2">
                    <label htmlFor={dateInputId} className="type-label-medium">
                      Date (IST)
                    </label>
                    <input
                      id={dateInputId}
                      type="date"
                      className="m3-input"
                      value={dateStr}
                      disabled={saving || !isOnline}
                      onChange={(e) => setDateStr(e.target.value)}
                    />
                  </div>
                  <div className="stack-2">
                    <label htmlFor={timeInputId} className="type-label-medium">
                      Time (IST)
                    </label>
                    <input
                      id={timeInputId}
                      type="time"
                      className="m3-input"
                      value={timeStr}
                      disabled={saving || !isOnline}
                      onChange={(e) => setTimeStr(e.target.value)}
                    />
                  </div>
                </div>

                <div className="stack-2">
                  <span className="type-label-medium">Recurrence</span>
                  <SegmentedControl<ReminderRecurrence>
                    label="Reminder recurrence"
                    value={recurrence}
                    onChange={setRecurrence}
                    disabled={saving || !isOnline}
                    fullWidth
                    options={[
                      { value: "weekly", label: "Weekly" },
                      { value: "once", label: "Once" },
                    ]}
                  />
                </div>

                <div className="stack-2">
                  <label htmlFor={channelSelectId} className="type-label-medium">
                    Reminder method
                  </label>
                  <select
                    id={channelSelectId}
                    className="m3-input"
                    value={channelPref}
                    disabled={saving || !isOnline}
                    onChange={(e) =>
                      setChannelPref(e.target.value as ReminderChannelPref)
                    }
                  >
                    <option value="ics_calendar">
                      Calendar (.ics) — recommended
                    </option>
                    <option value="in_app_notice">
                      In-app notice (open tab only)
                    </option>
                  </select>
                </div>

                <div className="stack-2">
                  <label htmlFor={notesInputId} className="type-label-medium">
                    Notes (optional)
                  </label>
                  <textarea
                    id={notesInputId}
                    className="m3-input m3-textarea rem-notes-input"
                    rows={3}
                    maxLength={1000}
                    placeholder="Ask about BP checkup and share weekend photos"
                    value={notes}
                    disabled={saving || !isOnline}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </div>

                {formNotice ? (
                  <Banner
                    tone={formNotice.tone}
                    onDismiss={() => setFormNotice(null)}
                  >
                    {formNotice.text}
                  </Banner>
                ) : null}

                <div className="rem-action-row">
                  <button
                    type="submit"
                    className="pb-btn pb-btn-green"
                    disabled={saving || !isOnline}
                    aria-busy={saving}
                  >
                    {saving ? (
                      <>
                        <Loader2
                          size={18}
                          strokeWidth={2.25}
                          className="spinner"
                          aria-hidden="true"
                        />
                        <span>Saving...</span>
                      </>
                    ) : (
                      <>
                        <CalendarPlus
                          size={18}
                          strokeWidth={2.25}
                          aria-hidden="true"
                        />
                        <span>Save reminder</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* In-App Notification Controls */}
          <section className="rem-card" aria-labelledby="rem-notif-heading">
            <div className="rem-card-header rem-card-header-surface">
              <div className="rem-header-title-row">
                <Bell size={22} strokeWidth={2.25} aria-hidden="true" />
                <h2 id="rem-notif-heading" className="type-headline-small m0">
                  Open-tab notices
                </h2>
              </div>
              <span className={`rem-tag ${currentPermMeta.badgeClass}`}>
                <PermIcon size={16} strokeWidth={2.25} aria-hidden="true" />
                <span>{currentPermMeta.label}</span>
              </span>
            </div>

            <div className="rem-card-body stack-4">
              <p className="type-body-medium m0 muted prose-measure">
                Optional local browser alerts checked every 30 seconds strictly while GharLine stays open. Permission is requested only when you click the button below.
              </p>

              {notifPermission === "default" ? (
                <button
                  type="button"
                  className="pb-btn pb-btn-white app-align-start"
                  onClick={handleEnableNotifications}
                >
                  <Bell size={18} strokeWidth={2.25} aria-hidden="true" />
                  <span>Enable open-tab notifications</span>
                </button>
              ) : notifPermission === "granted" ? (
                <p className="type-body-small m0 rem-saved-inline">
                  Active reminders set to In-app notice are checked every 30 seconds while this tab stays open. Closing the browser stops them.
                </p>
              ) : notifPermission === "denied" ? (
                <p className="type-body-small m0 muted prose-measure">
                  Notifications are blocked in your browser site settings. Use Download .ics below for reliable offline calendar alarms.
                </p>
              ) : (
                <p className="type-body-small m0 muted prose-measure">
                  This browser does not support the Notification API. Download .ics files to set calendar alarms.
                </p>
              )}

              {notifMessage ? (
                <Banner
                  tone={notifPermission === "granted" ? "success" : "info"}
                  onDismiss={() => setNotifMessage(null)}
                >
                  {notifMessage}
                </Banner>
              ) : null}
            </div>
          </section>

          {/* Install GharLine Panel */}
          <section className="rem-card" aria-labelledby="rem-install-heading">
            <div className="rem-card-header rem-card-header-cobalt">
              <div className="rem-header-title-row">
                <Smartphone size={22} strokeWidth={2.25} aria-hidden="true" />
                <h2 id="rem-install-heading" className="type-headline-small m0">
                  Install GharLine
                </h2>
              </div>
            </div>

            <div className="rem-card-body stack-4">
              {isInstalled ? (
                <div className="row-wrap">
                  <span className="rem-tag rem-tag-green">
                    <CheckCircle2 size={16} strokeWidth={2.25} aria-hidden="true" />
                    <span>Installed on this device</span>
                  </span>
                  <p className="type-body-small m0 muted">
                    Running as a standalone app shell.
                  </p>
                </div>
              ) : deferredPrompt ? (
                <div className="stack-4">
                  <p className="type-body-medium m0 prose-measure">
                    Install GharLine on your home screen or desktop for faster launch and offline app-shell caching.
                  </p>
                  <button
                    type="button"
                    className="pb-btn pb-btn-marigold app-align-start"
                    onClick={handleInstallClick}
                  >
                    <Download size={18} strokeWidth={2.25} aria-hidden="true" />
                    <span>Install app</span>
                  </button>
                </div>
              ) : (
                <div className="stack-2">
                  <p className="type-body-medium m0 prose-measure">
                    You can install the GharLine app shell manually on supported browsers:
                  </p>
                  <ul className="rem-honest-list">
                    <li>
                      <strong>iOS Safari:</strong> tap Share, then Add to Home Screen.
                    </li>
                    <li>
                      <strong>Desktop Chrome or Edge:</strong> click the install icon in the address bar.
                    </li>
                    <li>
                      <strong>Android Chrome:</strong> open the menu and tap Install app.
                    </li>
                  </ul>
                </div>
              )}

              {installMessage ? (
                <p className="type-body-small m0 muted">{installMessage}</p>
              ) : null}
            </div>
          </section>
        </div>

        {/* Right Column: Saved Reminders List */}
        <section className="rem-card" aria-labelledby="rem-saved-heading">
          <div className="rem-card-header rem-card-header-surface">
            <div className="rem-header-title-row">
              <Clock size={22} strokeWidth={2.25} aria-hidden="true" />
              <h2 id="rem-saved-heading" className="type-headline-small m0">
                Saved reminders
              </h2>
              <span className="rem-tag rem-tag-neutral tabular-nums">
                {visibleReminders.length}
              </span>
            </div>

            <button
              type="button"
              className="pb-btn pb-btn-white"
              disabled={listLoading || !isOnline}
              onClick={loadReminders}
              aria-label="Refresh reminders"
            >
              <RefreshCw
                size={18}
                strokeWidth={2.25}
                aria-hidden="true"
                className={listLoading ? "spinner" : undefined}
              />
              <span>Refresh</span>
            </button>
          </div>

          <div className="rem-card-body stack-4">
            {profiles.length > 1 && activeProfile ? (
              <SegmentedControl<FilterMode>
                label="Filter saved reminders"
                value={filterMode}
                onChange={setFilterMode}
                options={[
                  { value: "all", label: "All family" },
                  { value: "active", label: activeProfile.display_name },
                ]}
              />
            ) : null}

            {rowNotice ? (
              <Banner
                tone={rowNotice.tone}
                onDismiss={() => setRowNotice(null)}
              >
                {rowNotice.text}
              </Banner>
            ) : null}

            {listError ? (
              <Banner tone="error" title="Could not load reminders">
                {listError}
              </Banner>
            ) : !isOnline && reminders.length === 0 ? (
              <div className="rem-empty-state">
                <WifiOff size={24} strokeWidth={2.25} aria-hidden="true" />
                <p className="type-body-medium m0 muted prose-measure">
                  You are offline. Reconnect to view or edit saved reminders.
                </p>
              </div>
            ) : listLoading && reminders.length === 0 ? (
              <div className="stack-4" aria-busy="true" aria-label="Loading reminders">
                <div className="skeleton-block rem-skeleton-row" />
                <div className="skeleton-block rem-skeleton-row" />
              </div>
            ) : visibleReminders.length === 0 ? (
              <EmptyState
                title="No call reminders yet"
                description="Schedule a Sunday call and export its .ics calendar file for an offline alarm."
                actionLabel="Add reminder"
                onAction={() => {
                  const el = document.getElementById(titleInputId);
                  if (el) {
                    el.scrollIntoView({ behavior: "smooth", block: "center" });
                    el.focus();
                  }
                }}
              />
            ) : (
              <ul className="rem-list">
                {visibleReminders.map((reminder) => {
                  const memberIndex =
                    profileIndexMap.get(reminder.profile_id) ?? 0;
                  const swatchClass = `member-swatch-${getMemberSwatchIndex(memberIndex)}`;
                  const memberName = reminder.display_name || "Family member";
                  const langHint = toHtmlLang(reminder.language_code);
                  const titleLang = detectIndicLang(reminder.title, langHint);
                  const notesLang = detectIndicLang(reminder.notes, langHint);
                  const nextTimeIso =
                    reminder.next_occurrence_iso || reminder.scheduled_at_iso;
                  const isBusyRow = togglingId === reminder.id;

                  return (
                    <li
                      key={reminder.id}
                      className={`rem-row${reminder.is_active ? "" : " rem-row-paused"}`}
                    >
                      <div className="rem-row-top">
                        <span className={`rem-profile-pill ${swatchClass}`}>
                          <MonogramAvatar
                            name={memberName}
                            colorIndex={memberIndex}
                            size="sm"
                          />
                          <span>{memberName}</span>
                        </span>

                        <div className="rem-tag-group">
                          <span className="rem-tag rem-tag-neutral">
                            {reminder.recurrence === "weekly" ? "Weekly" : "Once"}
                          </span>
                          <span
                            className={`rem-tag ${
                              reminder.channel_pref === "ics_calendar"
                                ? "rem-tag-cobalt"
                                : "rem-tag-neutral"
                            }`}
                          >
                            {reminder.channel_pref === "ics_calendar"
                              ? "Calendar (.ics)"
                              : "In-app notice"}
                          </span>
                          {!reminder.is_active ? (
                            <span className="rem-tag rem-tag-marigold">
                              Paused
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="stack-2">
                        <h3
                          className="type-title-medium m0 rem-row-title"
                          lang={titleLang}
                        >
                          {reminder.title}
                        </h3>
                        <p className="type-body-small m0 rem-next-time">
                          <Clock size={16} strokeWidth={2.25} aria-hidden="true" />
                          <span>
                            {reminder.is_active ? "Next: " : "Scheduled: "}
                            {formatReminderTime(nextTimeIso, reminder.timezone)}
                          </span>
                        </p>
                        {reminder.notes ? (
                          <p
                            className="type-body-medium m0 muted prose-measure rem-row-notes"
                            lang={notesLang}
                          >
                            {reminder.notes}
                          </p>
                        ) : null}
                        {reminder.last_notified_at ? (
                          <p className="type-body-small m0 muted">
                            Last notified:{" "}
                            {formatReminderTime(
                              reminder.last_notified_at,
                              reminder.timezone
                            )}
                          </p>
                        ) : null}
                      </div>

                      <div className="rem-action-row">
                        <a
                          href={getReminderIcsUrl(reminder.id)}
                          download
                          className="pb-btn pb-btn-marigold"
                        >
                          <Download size={18} strokeWidth={2.25} aria-hidden="true" />
                          <span>Download .ics</span>
                        </a>

                        <button
                          type="button"
                          className="pb-btn pb-btn-white"
                          disabled={isBusyRow || !isOnline}
                          aria-busy={isBusyRow}
                          onClick={() => handleToggleActive(reminder)}
                        >
                          {isBusyRow ? (
                            <Loader2
                              size={18}
                              strokeWidth={2.25}
                              className="spinner"
                              aria-hidden="true"
                            />
                          ) : reminder.is_active ? (
                            <Pause size={18} strokeWidth={2.25} aria-hidden="true" />
                          ) : (
                            <Play size={18} strokeWidth={2.25} aria-hidden="true" />
                          )}
                          <span>{reminder.is_active ? "Pause" : "Resume"}</span>
                        </button>

                        {notifPermission === "granted" ? (
                          <button
                            type="button"
                            className="pb-btn pb-btn-white"
                            onClick={() => handleTestNotification(reminder)}
                          >
                            <Bell size={18} strokeWidth={2.25} aria-hidden="true" />
                            <span>Notify test</span>
                          </button>
                        ) : null}

                        <button
                          ref={(el) => {
                            deleteTriggerMapRef.current.set(reminder.id, el);
                          }}
                          type="button"
                          className="pb-btn pb-btn-white rem-delete-btn"
                          disabled={!isOnline}
                          onClick={() => {
                            setDeleteError(null);
                            setPendingDelete(reminder);
                          }}
                        >
                          <Trash2 size={18} strokeWidth={2.25} aria-hidden="true" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </div>

      {/* Accessible Delete Confirmation Modal */}
      {pendingDelete ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingId) {
              setPendingDelete(null);
              setDeleteError(null);
            }
          }}
        >
          <div
            ref={deleteModalPanelRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={deleteModalTitleId}
            className="modal-panel"
          >
            <h2 id={deleteModalTitleId} className="type-headline-small m0">
              Delete reminder?
            </h2>
            <p className="type-body-medium m0 muted prose-measure">
              This removes “{pendingDelete.title}” from GharLine. If you already imported its .ics file into your phone or computer calendar, remove it there too.
            </p>
            {deleteError ? <Banner tone="error">{deleteError}</Banner> : null}
            <div className="rem-action-row">
              <button
                ref={deleteCancelBtnRef}
                type="button"
                className="pb-btn pb-btn-white"
                disabled={deletingId !== null}
                onClick={() => {
                  setPendingDelete(null);
                  setDeleteError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="pb-btn pb-btn-vermilion"
                disabled={deletingId !== null || !isOnline}
                aria-busy={deletingId !== null}
                onClick={handleConfirmDelete}
              >
                {deletingId !== null ? (
                  <>
                    <Loader2
                      size={18}
                      strokeWidth={2.25}
                      className="spinner"
                      aria-hidden="true"
                    />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 size={18} strokeWidth={2.25} aria-hidden="true" />
                    <span>Delete reminder</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
