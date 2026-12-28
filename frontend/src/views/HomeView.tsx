import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bookmark,
  Camera,
  CheckCircle2,
  Circle,
  Clock,
  FileText,
  Keyboard,
  Loader2,
  Mic,
  PhoneCall,
  Plus,
  RefreshCw,
  Volume2,
  X,
} from "lucide-react";
import {
  ApiError,
  createAudioDebrief,
  createAudioVoiceNote,
  createOpenItem,
  createTextDebrief,
  createTextVoiceNote,
  detectIndicLang,
  formatSpeakerLabel,
  generateCallCard,
  getCallCards,
  getDebriefs,
  getOpenItems,
  getVoiceNotes,
  loadSampleVoiceNote,
  readCallCardAloud,
  toHtmlLang,
  updateCallCardScript,
  updateOpenItem,
} from "../api";
import { AudioBar } from "../components/AudioBar";
import { Banner } from "../components/Banner";
import {
  getMemberSwatchIndex,
  MonogramAvatar,
  SegmentedControl,
} from "../components/Controls";
import { KolamMotif } from "../components/KolamMotif";
import {
  EmptyState,
  MonthlySummaryCard,
  WeeklyKolamHeatmap,
} from "../components/UiExtras";
import { VoiceRecorder } from "../components/VoiceRecorder";
import {
  computeCallStreak,
  computeWeeklyHeatmap,
  notifyFirstGenerationSuccess,
} from "../utils/uiHelpers";
import type {
  CallCard,
  Debrief,
  FamilyProfile,
  ItemKind,
  ItemStatus,
  LanguageInfo,
  OpenItem,
  SpeakerOption,
  VoiceNote,
} from "../types";

interface HomeViewProps {
  profile: FamilyProfile;
  profiles: FamilyProfile[];
  languages: LanguageInfo[];
  speakers: SpeakerOption[];
  speakersLoading: boolean;
  ttsModelLabel: string;
  sharedNoteText?: string | null;
  onConsumedSharedNote?: () => void;
  onSelectProfile: (profileId: string) => void;
  onOpenFamily: () => void;
  onOpenReminders?: () => void;
  onSnapBill?: (file: File) => void;
  onDataChanged: () => void;
  onLastCallUpdated: (profileId: string, iso: string) => void;
}

const ITEM_KIND_LABELS: Record<ItemKind, string> = {
  follow_up: "Follow-up",
  share_update: "Share update",
  question: "Question",
  doc_check: "Doc check",
};

const ITEM_STATUS_LABELS: Record<ItemStatus, string> = {
  open: "Open",
  resolved: "Resolved",
  deferred: "Deferred",
};

const ITEM_FILTER_OPTIONS: Array<{ value: "open" | "resolved" | "all"; label: string }> = [
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
];

const WEEKLY_CALL_TARGET = 4;
const AVATAR_RING_RADIUS = 26;
const AVATAR_RING_CIRCUMFERENCE = 2 * Math.PI * AVATAR_RING_RADIUS;
const SWIPE_LOCK_PX = 8;
const SWIPE_THRESHOLD_PX = 80;
const SWIPE_MAX_PX = 128;

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "No date";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function getDaysSince(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = new Date(iso).getTime();
  if (!Number.isFinite(parsed)) return null;
  const diff = Date.now() - parsed;
  if (diff <= 0) return 0;
  return Math.floor(diff / 86_400_000);
}

function getRingFreshness(daysAgo: number | null): {
  tone: "fresh" | "warm" | "due";
  fraction: number;
} {
  if (daysAgo !== null && daysAgo <= 2) {
    return {
      tone: "fresh",
      fraction: daysAgo === 0 ? 1 : daysAgo === 1 ? 0.85 : 0.72,
    };
  }
  if (daysAgo !== null && daysAgo <= 4) {
    return {
      tone: "warm",
      fraction: daysAgo === 3 ? 0.52 : 0.36,
    };
  }
  return {
    tone: "due",
    fraction:
      daysAgo === null
        ? 0.1
        : Math.max(0.12, 0.24 - Math.min(daysAgo - 5, 6) * 0.02),
  };
}

function formatLanguageHint(
  languageCode: string,
  langName: string,
  mixLabel: string
): string {
  if (languageCode === "en-IN") {
    return "Indian English";
  }
  if (mixLabel && mixLabel.toLowerCase() !== langName.toLowerCase()) {
    return `${langName}, ${mixLabel}, or English`;
  }
  return `${langName} or English`;
}

function ensureQuestionMark(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || /[?.!\u0964]$/.test(trimmed)) return trimmed;
  return `${trimmed}?`;
}

function formatCallQuestion(
  item: OpenItem,
  preferLocal: boolean
): {
  primary: string;
  secondary: string | null;
  primaryIsLocal: boolean;
} {
  const enRaw = item.title_en.trim();
  const localRaw = (item.title_local || item.title_te || "").trim();
  const hasDistinctLocal = Boolean(localRaw) && localRaw !== enRaw;
  const enDisplay =
    item.item_kind === "question" || item.item_kind === "follow_up"
      ? ensureQuestionMark(enRaw)
      : enRaw;

  if (hasDistinctLocal && preferLocal) {
    return {
      primary: localRaw,
      secondary: enDisplay,
      primaryIsLocal: true,
    };
  }

  return {
    primary: enDisplay,
    secondary: hasDistinctLocal ? localRaw : null,
    primaryIsLocal: false,
  };
}

function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="stack-4" aria-busy="true" aria-label="Loading items">
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="hairline-row"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-2)",
          }}
        >
          <div
            className="skeleton-line"
            style={{ width: idx % 2 === 0 ? "72%" : "58%" }}
          />
          <div className="skeleton-line skeleton-line-sm" style={{ width: "36%" }} />
        </div>
      ))}
    </div>
  );
}

interface SwipeableOpenItemProps {
  item: OpenItem;
  isIndic: boolean;
  htmlLang: string;
  isPending: boolean;
  doneLabel: string;
  snoozeLabel: string;
  onUpdateStatus: (item: OpenItem, status: ItemStatus) => void;
}

function SwipeableOpenItem({
  item,
  isIndic,
  htmlLang,
  isPending,
  doneLabel,
  snoozeLabel,
  onUpdateStatus,
}: SwipeableOpenItemProps) {
  const isResolved = item.status === "resolved";
  const isDeferred = item.status === "deferred";
  const canSwipeRight = !isPending && !isResolved;
  const canSwipeLeft = !isPending && !isDeferred;
  const nextToggleStatus: ItemStatus = isResolved ? "open" : "resolved";
  const localText = (item.title_local || item.title_te || "").trim();
  const showLocal = Boolean(localText) && localText !== item.title_en.trim();

  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);

  const gestureRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    locked: boolean;
    cancelled: boolean;
  } | null>(null);

  const resetSwipe = useCallback(() => {
    gestureRef.current = null;
    setDragging(false);
    setDragX(0);
  }, []);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (isPending || (!canSwipeRight && !canSwipeLeft)) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        'button, a, input, select, textarea, [role="button"]'
      )
    ) {
      return;
    }

    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      locked: false,
      cancelled: false,
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g || g.pointerId !== event.pointerId || g.cancelled) return;

    const dx = event.clientX - g.startX;
    const dy = event.clientY - g.startY;

    if (!g.locked) {
      if (Math.abs(dy) > SWIPE_LOCK_PX && Math.abs(dy) >= Math.abs(dx)) {
        g.cancelled = true;
        return;
      }
      if (Math.abs(dx) > SWIPE_LOCK_PX && Math.abs(dx) > Math.abs(dy) * 1.2) {
        if ((dx > 0 && !canSwipeRight) || (dx < 0 && !canSwipeLeft)) {
          g.cancelled = true;
          return;
        }
        g.locked = true;
        setDragging(true);
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Ignore capture failures on unsupported pointers.
        }
      } else {
        return;
      }
    }

    const minX = canSwipeLeft ? -SWIPE_MAX_PX : 0;
    const maxX = canSwipeRight ? SWIPE_MAX_PX : 0;
    const clamped = Math.max(minX, Math.min(maxX, dx));
    setDragX(clamped);
  };

  const finishGesture = (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const g = gestureRef.current;
    if (!g || g.pointerId !== event.pointerId) return;

    const finalDx = event.clientX - g.startX;
    const wasLocked = g.locked && !g.cancelled;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore release errors.
      }
    }
    resetSwipe();

    if (cancelled || !wasLocked) return;
    if (canSwipeRight && finalDx >= SWIPE_THRESHOLD_PX) {
      onUpdateStatus(item, "resolved");
    } else if (canSwipeLeft && finalDx <= -SWIPE_THRESHOLD_PX) {
      onUpdateStatus(item, "deferred");
    }
  };

  const showDoneBg = dragX > 4;
  const showSnoozeBg = dragX < -4;

  return (
    <li className="swipe-item-wrap">
      {showDoneBg ? (
        <div className="swipe-item-bg-done" aria-hidden="true">
          <CheckCircle2 size={20} strokeWidth={2.25} />
          <span>{doneLabel}</span>
        </div>
      ) : null}
      {showSnoozeBg ? (
        <div className="swipe-item-bg-snooze" aria-hidden="true">
          <span>{snoozeLabel}</span>
          <Clock size={20} strokeWidth={2.25} />
        </div>
      ) : null}

      <div
        className="swipe-item-card"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishGesture(e, false)}
        onPointerCancel={(e) => finishGesture(e, true)}
        style={{
          display: "flex",
          alignItems: "flex-start",
          gap: "var(--space-4)",
          transform: dragX === 0 ? undefined : `translateX(${dragX}px)`,
          transition: dragging ? "none" : "transform 160ms ease-out",
        }}
      >
        <button
          type="button"
          className={`pb-item-toggle pb-item-toggle-${item.status}`}
          data-state={item.status}
          disabled={isPending}
          aria-label={
            isResolved
              ? `Reopen "${item.title_en}"`
              : `${doneLabel}: "${item.title_en}"`
          }
          onClick={() => onUpdateStatus(item, nextToggleStatus)}
        >
          {isPending ? (
            <Loader2 size={20} strokeWidth={2} className="spinner" aria-hidden="true" />
          ) : isResolved ? (
            <CheckCircle2 size={20} strokeWidth={2} aria-hidden="true" />
          ) : isDeferred ? (
            <Clock size={20} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Circle size={20} strokeWidth={2.5} aria-hidden="true" />
          )}
        </button>

        <div style={{ flex: "1 1 auto", minWidth: 0 }}>
          <p
            className="type-body-large m0"
            style={{
              fontWeight: 600,
              textDecoration: isResolved ? "line-through" : "none",
            }}
          >
            {item.title_en}
          </p>
          {showLocal ? (
            <p
              lang={detectIndicLang(localText, isIndic ? htmlLang : "en")}
              className="type-body-large m0 muted"
              style={{ marginTop: "var(--space-2)" }}
            >
              {localText}
            </p>
          ) : null}
          <div
            className="row-wrap"
            style={{
              marginTop: "var(--space-2)",
              gap: "var(--space-2)",
              alignItems: "center",
            }}
          >
            <span
              className={`pb-status-stamp pb-status-${item.status}`}
              style={{ fontSize: "0.875rem" }}
            >
              {ITEM_STATUS_LABELS[item.status]}
            </span>
            <span className="muted" style={{ fontSize: "0.875rem" }}>
              {ITEM_KIND_LABELS[item.item_kind] ?? item.item_kind}
            </span>
            {item.due_hint ? (
              <span className="muted" style={{ fontSize: "0.875rem" }}>
                {item.due_hint}
              </span>
            ) : null}
          </div>
        </div>

        <button
          type="button"
          className="pb-btn pb-btn-white pb-btn-shadow"
          disabled={isPending}
          style={{ flexShrink: 0 }}
          onClick={() =>
            onUpdateStatus(
              item,
              isDeferred || isResolved ? "open" : "deferred"
            )
          }
        >
          {isDeferred || isResolved ? "Reopen" : snoozeLabel}
        </button>
      </div>
    </li>
  );
}

export function HomeView({
  profile,
  profiles,
  languages,
  speakers,
  speakersLoading,
  ttsModelLabel,
  sharedNoteText,
  onConsumedSharedNote,
  onSelectProfile,
  onOpenFamily: _onOpenFamily,
  onOpenReminders,
  onSnapBill,
  onDataChanged,
  onLastCallUpdated,
}: HomeViewProps) {
  const noteFormId = useId();
  const noteInputId = useId();
  const itemTitleEnId = useId();
  const itemTitleLocalId = useId();
  const itemKindId = useId();
  const itemDueId = useId();
  const scriptLocalId = useId();
  const speakerSelectId = useId();
  const debriefInputId = useId();
  const billSnapInputRef = useRef<HTMLInputElement>(null);

  const langMap = useMemo(() => {
    const map = new Map<string, LanguageInfo>();
    for (const lang of languages) {
      map.set(lang.code, lang);
    }
    return map;
  }, [languages]);

  const activeLang = langMap.get(profile.language_code);
  const langName = activeLang?.name || profile.language_name || "Local language";
  const nativeName = activeLang?.native_name || profile.native_name || "";
  const mixLabel = activeLang?.mix_label || "";
  const htmlLang = toHtmlLang(profile.language_code);
  const isIndic = htmlLang !== "en";
  const languageHint = formatLanguageHint(profile.language_code, langName, mixLabel);

  const [voiceNotes, setVoiceNotes] = useState<VoiceNote[]>([]);
  const [openItems, setOpenItems] = useState<OpenItem[]>([]);
  const [callCard, setCallCard] = useState<CallCard | null>(null);
  const [debriefs, setDebriefs] = useState<Debrief[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Mic-first note capture state (typing collapsed by default)
  const [showTypeNote, setShowTypeNote] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [loadingSampleNote, setLoadingSampleNote] = useState<
    "tenglish" | "hinglish" | null
  >(null);
  const [noteNotice, setNoteNotice] = useState<{
    tone: "success" | "error" | "info";
    text: string;
  } | null>(null);

  // Open items filter & manual add
  const [itemFilter, setItemFilter] = useState<"open" | "resolved" | "all">("open");
  const [showAddItem, setShowAddItem] = useState(false);
  const [newTitleEn, setNewTitleEn] = useState("");
  const [newTitleLocal, setNewTitleLocal] = useState("");
  const [newKind, setNewKind] = useState<ItemKind>("follow_up");
  const [newDueHint, setNewDueHint] = useState("");
  const [addingItem, setAddingItem] = useState(false);
  const [itemError, setItemError] = useState<string | null>(null);
  const [itemPendingId, setItemPendingId] = useState<string | null>(null);

  // Call card state
  const [generatingCard, setGeneratingCard] = useState(false);
  const [scriptDraft, setScriptDraft] = useState("");
  const [savingScript, setSavingScript] = useState(false);
  const [selectedSpeaker, setSelectedSpeaker] = useState(
    profile.preferred_speaker || activeLang?.default_speaker || ""
  );
  const [readingAloud, setReadingAloud] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioMeta, setAudioMeta] = useState<{
    modelLabel: string | null;
    speakerLabel: string | null;
    cacheHit: boolean | null;
    estimatedInr: number | null;
    latencyMs: number | null;
    playSignal: number;
  }>({
    modelLabel: null,
    speakerLabel: null,
    cacheHit: null,
    estimatedInr: null,
    latencyMs: null,
    playSignal: 0,
  });
  const [cardNotice, setCardNotice] = useState<{
    tone: "success" | "error" | "info" | "warning";
    text: string;
  } | null>(null);

  // Debrief state
  const [debriefText, setDebriefText] = useState("");
  const [debriefBusy, setDebriefBusy] = useState(false);
  const [debriefNotice, setDebriefNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  const speakerChoices = useMemo(
    () => speakers.map(formatSpeakerLabel),
    [speakers]
  );

  const speakerLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const choice of speakerChoices) {
      map.set(choice.id, choice.label);
    }
    return map;
  }, [speakerChoices]);

  const selectedSpeakerInfo = useMemo(
    () => speakerChoices.find((choice) => choice.id === selectedSpeaker) ?? null,
    [selectedSpeaker, speakerChoices]
  );

  useEffect(() => {
    if (speakerChoices.length === 0) return;
    setSelectedSpeaker((prev) => {
      if (prev && speakerChoices.some((s) => s.id === prev)) return prev;
      if (
        profile.preferred_speaker &&
        speakerChoices.some((s) => s.id === profile.preferred_speaker)
      ) {
        return profile.preferred_speaker;
      }
      if (
        activeLang?.default_speaker &&
        speakerChoices.some((s) => s.id === activeLang.default_speaker)
      ) {
        return activeLang.default_speaker;
      }
      return speakerChoices[0].id;
    });
  }, [activeLang?.default_speaker, profile.preferred_speaker, speakerChoices]);

  const applyActiveCallCard = (card: CallCard | null) => {
    setCallCard(card);
    setScriptDraft(card?.script_local ?? "");
    if (card?.tts_speaker && speakerChoices.some((s) => s.id === card.tts_speaker)) {
      setSelectedSpeaker(card.tts_speaker);
    }
    if (card?.audio_url) {
      setAudioUrl(card.audio_url);
      setAudioMeta((prev) => ({
        modelLabel: card.tts_model ?? prev.modelLabel ?? ttsModelLabel,
        speakerLabel:
          speakerLabelById.get(card.tts_speaker ?? "") ??
          card.tts_speaker ??
          prev.speakerLabel,
        cacheHit: null,
        estimatedInr: null,
        latencyMs: null,
        playSignal: prev.playSignal,
      }));
    } else {
      setAudioUrl(null);
    }
  };

  const preferredSpeakerRef = useRef(profile.preferred_speaker);
  preferredSpeakerRef.current = profile.preferred_speaker;
  const ttsModelLabelRef = useRef(ttsModelLabel);
  ttsModelLabelRef.current = ttsModelLabel;

  useEffect(() => {
    let cancelled = false;

    setVoiceNotes([]);
    setOpenItems([]);
    setCallCard(null);
    setDebriefs([]);
    setScriptDraft("");
    setAudioUrl(null);
    setAudioMeta({
      modelLabel: null,
      speakerLabel: null,
      cacheHit: null,
      estimatedInr: null,
      latencyMs: null,
      playSignal: 0,
    });
    setShowTypeNote(false);
    setNoteText("");
    setNoteNotice(null);
    setCardNotice(null);
    setDebriefText("");
    setDebriefNotice(null);
    setItemError(null);
    setShowAddItem(false);
    setNewTitleEn("");
    setNewTitleLocal("");
    setNewDueHint("");
    setSelectedSpeaker(preferredSpeakerRef.current || "");
    setLoadingData(true);
    setLoadError(null);

    Promise.all([
      getVoiceNotes(profile.id),
      getOpenItems(profile.id),
      getCallCards(profile.id),
      getDebriefs(profile.id),
    ])
      .then(([notes, items, cards, debriefList]) => {
        if (cancelled) return;
        setVoiceNotes(notes);
        setOpenItems(items);
        setDebriefs(debriefList);
        const latest = cards[0] ?? null;
        setCallCard(latest);
        setScriptDraft(latest?.script_local ?? "");
        if (latest?.tts_speaker) {
          setSelectedSpeaker(latest.tts_speaker);
        }
        if (latest?.audio_url) {
          setAudioUrl(latest.audio_url);
          setAudioMeta({
            modelLabel: latest.tts_model ?? ttsModelLabelRef.current,
            speakerLabel: latest.tts_speaker
              ? formatSpeakerLabel(latest.tts_speaker).label
              : null,
            cacheHit: null,
            estimatedInr: null,
            latencyMs: null,
            playSignal: 0,
          });
        } else {
          setAudioUrl(null);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(
          err instanceof ApiError
            ? err.message
            : "Could not load workspace data. Check that the backend is running."
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingData(false);
      });

    return () => {
      cancelled = true;
    };
  }, [profile.id]);

  const openOnlyItems = useMemo(
    () => openItems.filter((item) => item.status === "open"),
    [openItems]
  );

  const filteredItems = useMemo(() => {
    if (itemFilter === "all") return openItems;
    return openItems.filter((item) => item.status === itemFilter);
  }, [itemFilter, openItems]);

  const openCount = openOnlyItems.length;

  const callDates = useMemo<Array<string | null | undefined>>(() => {
    const dates: Array<string | null | undefined> = debriefs.map(
      (entry) => entry.created_at
    );
    if (profile.last_call_at) {
      const lastMs = new Date(profile.last_call_at).getTime();
      const matchesDebrief =
        !Number.isNaN(lastMs) &&
        debriefs.some((entry) => {
          const ms = new Date(entry.created_at).getTime();
          return !Number.isNaN(ms) && Math.abs(ms - lastMs) <= 5000;
        });
      if (!matchesDebrief) {
        dates.unshift(profile.last_call_at);
      }
    }
    return dates;
  }, [profile.last_call_at, debriefs]);

  const latestCallAt = useMemo(() => {
    let newestIso: string | null = profile.last_call_at ?? null;
    let newestMs = newestIso ? new Date(newestIso).getTime() : Number.NaN;
    for (const iso of callDates) {
      if (!iso) continue;
      const ms = new Date(iso).getTime();
      if (!Number.isFinite(ms)) continue;
      if (!Number.isFinite(newestMs) || ms > newestMs) {
        newestMs = ms;
        newestIso = iso;
      }
    }
    return newestIso;
  }, [callDates, profile.last_call_at]);

  const callsThisWeek = useMemo(() => {
    const nowMs = Date.now();
    const weekStartMs = nowMs - 7 * 86_400_000;
    let count = 0;
    for (const raw of callDates) {
      if (!raw) continue;
      const ms = new Date(raw).getTime();
      if (Number.isFinite(ms) && ms >= weekStartMs && ms <= nowMs + 60_000) {
        count += 1;
      }
    }
    return count;
  }, [callDates]);

  const kolamProgressLevel = Math.min(1, callsThisWeek / WEEKLY_CALL_TARGET);

  const callStreak = useMemo(() => computeCallStreak(callDates), [callDates]);
  const heatmapWeeks = useMemo(
    () => computeWeeklyHeatmap(callDates, 12),
    [callDates]
  );

  const monthlySummary = useMemo(() => {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const monthLabel = now.toLocaleString(undefined, {
      month: "long",
      year: "numeric",
    });

    const isSameMonth = (iso: string | null | undefined): boolean => {
      if (!iso) return false;
      const d = new Date(iso);
      return (
        !Number.isNaN(d.getTime()) &&
        d.getFullYear() === year &&
        d.getMonth() === month
      );
    };

    const monthDebriefs = debriefs.filter((entry) => isSameMonth(entry.created_at));
    let callsCount = monthDebriefs.length;

    if (profile.last_call_at && isSameMonth(profile.last_call_at)) {
      const lastMs = new Date(profile.last_call_at).getTime();
      const matchesDebrief = monthDebriefs.some((entry) => {
        const ms = new Date(entry.created_at).getTime();
        return !Number.isNaN(ms) && Math.abs(ms - lastMs) <= 5000;
      });
      if (!matchesDebrief) {
        callsCount += 1;
      }
    }

    const resolvedCount = openItems.filter(
      (item) => item.status === "resolved" && isSameMonth(item.resolved_at)
    ).length;

    const firstWithHint = openOnlyItems.find((item) => item.due_hint?.trim());
    const nextCallLabel =
      firstWithHint?.due_hint?.trim() ||
      (openCount > 0
        ? `${openCount} open ${openCount === 1 ? "item" : "items"}`
        : "No call scheduled");

    return {
      monthLabel,
      callsCount,
      resolvedCount,
      nextCallLabel,
    };
  }, [debriefs, openCount, openItems, openOnlyItems, profile.last_call_at]);

  const scriptDirty = callCard !== null && scriptDraft !== callCard.script_local;

  const refreshItemsAndNotes = async () => {
    const [notes, items] = await Promise.all([
      getVoiceNotes(profile.id),
      getOpenItems(profile.id),
    ]);
    setVoiceNotes(notes);
    setOpenItems(items);
    onDataChanged();
  };

  const handleSaveTextNote = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = noteText.trim();
    if (!trimmed) {
      setNoteNotice({
        tone: "error",
        text: "Write a short note or record audio before saving.",
      });
      return;
    }
    setNoteBusy(true);
    setNoteNotice({
      tone: "info",
      text: "Extracting life moments and open items from your note…",
    });
    try {
      const result = await createTextVoiceNote(profile.id, trimmed);
      setNoteText("");
      await refreshItemsAndNotes();
      const added = result.open_items.length;
      const skipped = result.skipped_duplicates ?? 0;
      const skipSuffix =
        skipped > 0
          ? ` Skipped ${skipped} duplicate ${skipped === 1 ? "item" : "items"} already open.`
          : "";
      setNoteNotice({
        tone: "success",
        text:
          added > 0
            ? `Note saved. Added ${added} ${added === 1 ? "open item" : "open items"}.${skipSuffix}`
            : skipped > 0
              ? `Note saved.${skipSuffix}`
              : "Note saved. No new open items found.",
      });
    } catch (err) {
      setNoteNotice({
        tone: "error",
        text: err instanceof ApiError ? err.message : "Could not save note. Retry.",
      });
    } finally {
      setNoteBusy(false);
    }
  };

  const handleLoadSampleNote = async (sampleKey: "tenglish" | "hinglish") => {
    if (noteBusy || loadingSampleNote) return;
    setLoadingSampleNote(sampleKey);
    setNoteBusy(true);
    setNoteNotice({
      tone: "info",
      text: `Transcribing synthetic ${sampleKey === "tenglish" ? "Tenglish" : "Hinglish"} sample note…`,
    });
    try {
      const result = await loadSampleVoiceNote(sampleKey, profile.id);
      await refreshItemsAndNotes();
      const added = result.open_items.length;
      const skipped = result.skipped_duplicates ?? 0;
      const skipSuffix =
        skipped > 0
          ? ` Skipped ${skipped} duplicate ${skipped === 1 ? "item" : "items"} already open.`
          : "";
      setNoteNotice({
        tone: "success",
        text:
          added > 0
            ? `Sample note transcribed. Added ${added} ${added === 1 ? "open item" : "open items"}.${skipSuffix}`
            : skipped > 0
              ? `Sample note transcribed.${skipSuffix}`
              : "Sample note transcribed and saved to recent moments.",
      });
    } catch (err) {
      setNoteNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not load sample voice note. Retry.",
      });
    } finally {
      setLoadingSampleNote(null);
      setNoteBusy(false);
    }
  };

  const handleAudioNoteReady = async (blob: Blob, filename: string) => {
    setNoteBusy(true);
    setNoteNotice({
      tone: "info",
      text: "Transcribing audio and extracting open items…",
    });
    try {
      const result = await createAudioVoiceNote(
        profile.id,
        blob,
        filename,
        "codemix",
        profile.language_code
      );
      await refreshItemsAndNotes();
      const added = result.open_items.length;
      const skipped = result.skipped_duplicates ?? 0;
      const skipSuffix =
        skipped > 0
          ? ` Skipped ${skipped} duplicate ${skipped === 1 ? "item" : "items"} already open.`
          : "";
      setNoteNotice({
        tone: "success",
        text:
          added > 0
            ? `Voice note transcribed. Added ${added} ${added === 1 ? "open item" : "open items"}.${skipSuffix}`
            : skipped > 0
              ? `Voice note transcribed.${skipSuffix}`
              : "Voice note transcribed and saved to recent moments.",
      });
    } catch (err) {
      setNoteNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not transcribe voice note. Retry or type the note.",
      });
    } finally {
      setNoteBusy(false);
    }
  };

  const handleBillSnapChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size === 0) {
      setNoteNotice({
        tone: "error",
        text: "Selected photo is empty. Retake or pick a clear bill image.",
      });
      return;
    }
    if (onSnapBill) {
      setNoteNotice({
        tone: "info",
        text: "Opening Bills to scan this photo.",
      });
      onSnapBill(file);
    } else {
      setNoteNotice({
        tone: "info",
        text: "Open the Bills tab to scan a bill photo.",
      });
    }
  };

  const handleAddOpenItem = async (event: React.FormEvent) => {
    event.preventDefault();
    const titleEn = newTitleEn.trim();
    if (!titleEn) {
      setItemError("Enter a short English summary for the open item.");
      return;
    }
    setItemError(null);
    setAddingItem(true);
    try {
      const created = await createOpenItem({
        profile_id: profile.id,
        title_en: titleEn,
        title_te: newTitleLocal.trim() || null,
        item_kind: newKind,
        due_hint: newDueHint.trim() || null,
      });
      setOpenItems((prev) => [created, ...prev]);
      setNewTitleEn("");
      setNewTitleLocal("");
      setNewDueHint("");
      setShowAddItem(false);
      onDataChanged();
    } catch (err) {
      setItemError(
        err instanceof ApiError ? err.message : "Could not add open item. Retry."
      );
    } finally {
      setAddingItem(false);
    }
  };

  const handleUpdateItemStatus = async (item: OpenItem, status: ItemStatus) => {
    setItemPendingId(item.id);
    setItemError(null);
    try {
      const updated = await updateOpenItem(item.id, { status });
      setOpenItems((prev) =>
        prev.map((row) => (row.id === updated.id ? updated : row))
      );
      onDataChanged();
    } catch (err) {
      setItemError(
        err instanceof ApiError
          ? err.message
          : "Could not update item status. Retry."
      );
    } finally {
      setItemPendingId(null);
    }
  };

  const handleGenerateCallCard = async () => {
    setGeneratingCard(true);
    setCardNotice({
      tone: "info",
      text: `Drafting ${langName} openers and spoken script from your open items…`,
    });
    try {
      const created = await generateCallCard(profile.id);
      applyActiveCallCard(created);
      notifyFirstGenerationSuccess();
      setCardNotice({
        tone: "success",
        text: `${langName} call card ready. Edit the script or press Read card aloud.`,
      });
      onDataChanged();
    } catch (err) {
      setCardNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not generate call card. Retry.",
      });
    } finally {
      setGeneratingCard(false);
    }
  };

  const handleSaveScript = async () => {
    if (!callCard) return;
    const trimmed = scriptDraft.trim();
    if (!trimmed) {
      setCardNotice({
        tone: "error",
        text: `${langName} script cannot be empty.`,
      });
      return;
    }
    setSavingScript(true);
    setCardNotice(null);
    try {
      const updated = await updateCallCardScript(callCard.id, trimmed);
      applyActiveCallCard(updated);
      setCardNotice({
        tone: "success",
        text: "Script saved. Press Read card aloud to generate matching audio.",
      });
    } catch (err) {
      setCardNotice({
        tone: "error",
        text:
          err instanceof ApiError ? err.message : "Could not save script. Retry.",
      });
    } finally {
      setSavingScript(false);
    }
  };

  const handleReadAloud = async () => {
    if (!callCard) return;
    if (scriptDirty) {
      setCardNotice({
        tone: "warning",
        text: "Save your script edits before reading the card aloud.",
      });
      return;
    }
    setReadingAloud(true);
    setCardNotice({
      tone: "info",
      text: `Preparing ${langName} audio…`,
    });
    try {
      const res = await readCallCardAloud(callCard.id, {
        speaker: selectedSpeaker || undefined,
        pace: 1.0,
      });
      setCallCard(res.call_card);
      const urlWithVersion = `${res.audio_url}${res.audio_url.includes("?") ? "&" : "?"}v=${Date.now()}`;
      setAudioUrl(urlWithVersion);
      setAudioMeta((prev) => ({
        modelLabel: res.model_label || ttsModelLabel,
        speakerLabel:
          speakerLabelById.get(res.speaker ?? selectedSpeaker) ??
          res.speaker ??
          selectedSpeaker,
        cacheHit: res.cache_hit,
        estimatedInr: res.estimated_inr,
        latencyMs: res.latency_ms,
        playSignal: prev.playSignal + 1,
      }));
      setCardNotice({
        tone: res.warnings.length > 0 ? "warning" : "success",
        text:
          res.warnings.length > 0
            ? `Audio ready with notice: ${res.warnings.join(" ")}`
            : res.cache_hit
              ? "Loaded saved audio from cache (\u20B90.00)."
              : "Call card audio ready.",
      });
      onDataChanged();
    } catch (err) {
      setCardNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not synthesize audio. Retry.",
      });
    } finally {
      setReadingAloud(false);
    }
  };

  const applyDebriefResult = async (result: {
    resolved_item_ids: string[];
    created_items: OpenItem[];
    debrief: Debrief;
  }) => {
    const [items, list] = await Promise.all([
      getOpenItems(profile.id),
      getDebriefs(profile.id),
    ]);
    setOpenItems(items);
    setDebriefs(list);
    onLastCallUpdated(profile.id, result.debrief.created_at);
    onDataChanged();
    const resolvedCount = result.resolved_item_ids.length;
    const createdCount = result.created_items.length;
    setDebriefNotice({
      tone: "success",
      text: `Debrief saved. Resolved ${resolvedCount} ${resolvedCount === 1 ? "item" : "items"} and added ${createdCount} ${createdCount === 1 ? "follow-up" : "follow-ups"}.`,
    });
  };

  const handleSaveTextDebrief = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = debriefText.trim();
    if (!trimmed) {
      setDebriefNotice({
        tone: "error",
        text: "Write a short debrief or record audio before saving.",
      });
      return;
    }
    setDebriefBusy(true);
    setDebriefNotice(null);
    try {
      const result = await createTextDebrief(profile.id, trimmed);
      setDebriefText("");
      await applyDebriefResult(result);
    } catch (err) {
      setDebriefNotice({
        tone: "error",
        text:
          err instanceof ApiError ? err.message : "Could not save debrief. Retry.",
      });
    } finally {
      setDebriefBusy(false);
    }
  };

  const handleAudioDebriefReady = async (blob: Blob, filename: string) => {
    setDebriefBusy(true);
    setDebriefNotice(null);
    try {
      const result = await createAudioDebrief(
        profile.id,
        blob,
        filename,
        profile.language_code
      );
      await applyDebriefResult(result);
    } catch (err) {
      setDebriefNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not transcribe debrief audio. Retry or type it below.",
      });
    } finally {
      setDebriefBusy(false);
    }
  };

  const [isRecordingNote, setIsRecordingNote] = useState(false);
  const [bannerBaseMode, setBannerBaseMode] = useState<
    "load" | "switch" | "static"
  >("load");
  const [bannerSwitchSeq, setBannerSwitchSeq] = useState(0);
  const prevProfileIdRef = useRef(profile.id);
  const micLevelRef = useRef<number>(0);
  const heroRecordWrapRef = useRef<HTMLDivElement | null>(null);
  const [heroRecordInView, setHeroRecordInView] = useState(true);

  useEffect(() => {
    const el = heroRecordWrapRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setHeroRecordInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setHeroRecordInView(entry.isIntersecting);
        }
      },
      { threshold: 0.1 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [profile.id]);

  const handleJumpToRecord = useCallback(() => {
    const wrap = heroRecordWrapRef.current;
    const recordBtn = wrap?.querySelector<HTMLButtonElement>(
      '.pb-record-hero, button[aria-label^="Stop recording"]'
    );
    const target = recordBtn ?? wrap;
    if (!target) return;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({
      behavior: reduced ? "auto" : "smooth",
      block: "center",
    });
    recordBtn?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (prevProfileIdRef.current !== profile.id) {
      prevProfileIdRef.current = profile.id;
      micLevelRef.current = 0;
      setIsRecordingNote(false);
      setBannerSwitchSeq((prev) => prev + 1);
      setBannerBaseMode("switch");
    }
  }, [profile.id]);

  const handleRecordingChange = useCallback((recording: boolean) => {
    setIsRecordingNote(recording);
    if (recording) {
      setBannerBaseMode("static");
    } else {
      micLevelRef.current = 0;
    }
  }, []);

  const handleMicLevel = useCallback((level: number) => {
    micLevelRef.current = level;
  }, []);

  // Pre-fill note draft and open typing area when shared from OS Web Share Target
  useEffect(() => {
    if (!sharedNoteText || loadingData) return;
    setShowTypeNote(true);
    setNoteText((prev) =>
      prev.trim() ? `${prev.trim()}\n${sharedNoteText}` : sharedNoteText
    );
    setNoteNotice({
      tone: "info",
      text: "Shared note loaded. Press Save note to extract open items.",
    });
    onConsumedSharedNote?.();
  }, [loadingData, onConsumedSharedNote, sharedNoteText]);

  const memoryCount = profile.memory_count ?? profile.memory_snippets.length;
  const daysSinceLastCall = useMemo(() => getDaysSince(latestCallAt), [latestCallAt]);
  const showOverdueNudge =
    !loadingData &&
    openCount > 0 &&
    (daysSinceLastCall === null || daysSinceLastCall >= 5);
  const telHref = profile.phone_number
    ? `tel:${profile.phone_number.replace(/[^\d+]/g, "")}`
    : "";
  const isFallbackSpeaker = Boolean(selectedSpeakerInfo?.isFallback);
  const activeProfileIndex = Math.max(
    0,
    profiles.findIndex((person) => person.id === profile.id)
  );
  const activeSwatchIdx = getMemberSwatchIndex(activeProfileIndex);
  const bannerKolamMode = isRecordingNote ? "recording" : bannerBaseMode;
  const bannerDrawKey = `${profile.id}-${bannerSwitchSeq}`;
  const showMobileRecordDock = !loadingData && !noteBusy && !heroRecordInView;
  const topCallQuestions = openOnlyItems.slice(0, 3);
  const preferLocalQuestions = isIndic;

  return (
    <div className="stack-6">
      {/* 1. Family Avatar Ring Row */}
      {profiles.length > 0 ? (
        <nav
          aria-label="Switch family member"
          className="avatar-ring-strip"
        >
          {profiles.map((person, index) => {
            const active = person.id === profile.id;
            const swatchIdx = getMemberSwatchIndex(index);
            const effectiveLastCall =
              person.id === profile.id ? latestCallAt : person.last_call_at;
            const daysAgo = getDaysSince(effectiveLastCall);
            const { tone, fraction } = getRingFreshness(daysAgo);
            const dashOffset = AVATAR_RING_CIRCUMFERENCE * (1 - fraction);
            const statusText =
              tone === "fresh"
                ? "Called recently"
                : tone === "warm"
                  ? "Due soon"
                  : "Time to call";
            const daysSub =
              daysAgo === null
                ? "New"
                : daysAgo === 0
                  ? "Today"
                  : `${daysAgo}d ago`;
            const daysAria =
              daysAgo === null
                ? "No calls logged yet"
                : daysAgo === 0
                  ? "Today"
                  : `${daysAgo} ${daysAgo === 1 ? "day ago" : "days ago"}`;
            const nameLang = detectIndicLang(person.display_name, "en");

            return (
              <button
                key={person.id}
                type="button"
                className="avatar-ring-btn"
                aria-pressed={active}
                aria-label={`${person.display_name}${person.relationship ? ` (${person.relationship})` : ""} — ${statusText}, ${daysAria}`}
                onClick={() => onSelectProfile(person.id)}
              >
                <span className={`avatar-ring-wrap avatar-ring-${tone}`}>
                  <svg
                    viewBox="0 0 60 60"
                    className={`avatar-ring-svg avatar-ring-${tone}`}
                    aria-hidden="true"
                    focusable="false"
                  >
                    <circle
                      cx={30}
                      cy={30}
                      r={AVATAR_RING_RADIUS}
                      fill="none"
                      strokeWidth={4}
                      strokeOpacity={0.22}
                    />
                    <circle
                      cx={30}
                      cy={30}
                      r={AVATAR_RING_RADIUS}
                      fill="none"
                      strokeWidth={4}
                      strokeLinecap="round"
                      strokeDasharray={AVATAR_RING_CIRCUMFERENCE}
                      strokeDashoffset={dashOffset}
                    />
                  </svg>
                  <MonogramAvatar
                    name={person.display_name}
                    seed={person.id}
                    size="md"
                    colorIndex={swatchIdx}
                  />
                </span>
                <span
                  lang={nameLang !== "en" ? nameLang : undefined}
                  className="avatar-ring-label"
                >
                  {person.display_name}
                </span>
                <span className="avatar-ring-sub">{daysSub}</span>
              </button>
            );
          })}
        </nav>
      ) : null}

      {/* Clean Painted-Sign Person Banner with Kolam Progress */}
      <section
        aria-labelledby="home-heading"
        className={`pb-person-banner member-swatch-${activeSwatchIdx}`}
      >
        <div
          className="pb-person-banner-left"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "var(--space-4)",
            minWidth: 0,
            flex: "1 1 auto",
          }}
        >
          <MonogramAvatar
            name={profile.display_name}
            seed={profile.id}
            size="lg"
            colorIndex={activeSwatchIdx}
          />

          <div style={{ minWidth: 0, flex: "1 1 12rem" }}>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "baseline",
                columnGap: "var(--space-4)",
                rowGap: "var(--space-2)",
                minWidth: 0,
              }}
            >
              <h1 id="home-heading" className="pb-person-sign m0">
                {profile.display_name}
              </h1>
              {isIndic && nativeName ? (
                <span lang={htmlLang} className="pb-person-native">
                  {nativeName}
                </span>
              ) : null}
            </div>

            <div className="pb-person-meta">
              {profile.relationship ? <span>{profile.relationship}</span> : null}
              <span>{langName}</span>
              <span>
                {latestCallAt
                  ? `Last call ${formatDateTime(latestCallAt)}`
                  : "No call logged yet"}
              </span>
              {memoryCount > 0 ? (
                <span
                  className="tabular-nums"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "var(--space-2)",
                  }}
                >
                  <Bookmark size={16} strokeWidth={2} aria-hidden="true" />
                  <span>
                    {memoryCount} {memoryCount === 1 ? "memory" : "memories"}
                  </span>
                </span>
              ) : null}
            </div>

            <p className="kolam-progress-caption m0">
              {callsThisWeek}/{WEEKLY_CALL_TARGET} calls this week
            </p>
          </div>
        </div>

        <div className="pb-kolam-banner-slot" aria-hidden="true">
          <KolamMotif
            variant="banner"
            mode={bannerKolamMode}
            drawKey={bannerDrawKey}
            micLevelRef={micLevelRef}
            progressLevel={kolamProgressLevel}
            className="pb-kolam-banner-svg"
          />
        </div>
      </section>

      {showOverdueNudge ? (
        <div
          className="row-between"
          role="note"
          style={{
            flexWrap: "wrap",
            gap: "var(--space-2)",
            padding: "var(--space-2) var(--space-4)",
            backgroundColor: "var(--color-surface-elevated)",
            border: "var(--border-width) solid var(--color-border)",
            borderRadius: "var(--radius-sm)",
          }}
        >
          <span
            className="type-body-medium"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "var(--space-2)",
            }}
          >
            <Clock size={18} strokeWidth={2} aria-hidden="true" />
            <span>
              {daysSinceLastCall === null
                ? `No calls logged with ${profile.display_name} yet (${openCount} open ${openCount === 1 ? "item" : "items"} waiting).`
                : `${daysSinceLastCall} days since your last call with ${profile.display_name} (${openCount} open ${openCount === 1 ? "item" : "items"} waiting).`}
            </span>
          </span>
          {onOpenReminders ? (
            <button
              type="button"
              className="pb-btn pb-btn-white"
              onClick={onOpenReminders}
            >
              <span>Set reminder</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {loadError ? (
        <Banner tone="error" title="Could not load workspace">
          {loadError}
        </Banner>
      ) : null}

      {/* BAND 1: 60% / 40% Split (Mic-first Capture + Swipeable Open Items | Before You Call + Sticky Cobalt Call Card) */}
      <div className="pb-desk-grid">
        {/* Left column (60%) */}
        <div className="stack-6" style={{ minWidth: 0 }}>
          {/* 3. Mic-first Capture Block + 4. Bill Snap */}
          <section
            id="section-notes"
            aria-labelledby="capture-heading"
            className="pb-capture-block stack-4"
          >
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
              <h2
                id="capture-heading"
                className="m0"
                style={{ fontSize: "1.5rem", fontWeight: 700, lineHeight: 1.25 }}
              >
                Capture a note
              </h2>
              <p
                className="m0 muted prose-measure"
                style={{ fontSize: "0.875rem", lineHeight: 1.45 }}
              >
                Record a clip or type a line in {languageHint} to pull out open items.
              </p>
            </div>

            <div ref={heroRecordWrapRef}>
              <VoiceRecorder
                variant="hero"
                holdToTalk={true}
                idleLabel="Hold to talk"
                uploadLabel="Upload clip"
                languageHint={languageHint}
                busy={noteBusy}
                busyLabel="Transcribing note…"
                maxSeconds={30}
                onAudioReady={handleAudioNoteReady}
                onRecordingChange={handleRecordingChange}
                onMicLevel={handleMicLevel}
              />
            </div>

            <div className="desk-quick-actions">
              <button
                type="button"
                className="type-instead-toggle"
                aria-expanded={showTypeNote}
                aria-controls={noteFormId}
                onClick={() => setShowTypeNote((prev) => !prev)}
              >
                <Keyboard size={18} strokeWidth={2} aria-hidden="true" />
                <span>{showTypeNote ? "Hide typing" : "Type instead"}</span>
              </button>

              <input
                ref={billSnapInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleBillSnapChange}
                aria-label="Snap bill"
                style={{ display: "none" }}
              />
              <button
                type="button"
                className="bill-snap-btn"
                disabled={noteBusy}
                aria-label="Snap bill"
                onClick={() => billSnapInputRef.current?.click()}
              >
                <Camera size={18} strokeWidth={2} aria-hidden="true" />
                <span>Snap bill</span>
              </button>
            </div>

            {showTypeNote ? (
              <form
                id={noteFormId}
                onSubmit={handleSaveTextNote}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "var(--space-2)",
                }}
              >
                <label
                  htmlFor={noteInputId}
                  style={{ fontSize: "0.875rem", fontWeight: 700, lineHeight: 1.35 }}
                >
                  Or type a note
                </label>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "flex-end",
                    gap: "var(--space-4)",
                  }}
                >
                  <textarea
                    id={noteInputId}
                    className="m3-input m3-textarea"
                    lang={detectIndicLang(noteText, htmlLang)}
                    placeholder="Example: Doctor appointment shifted to Monday morning, ask about BP tablets."
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    disabled={noteBusy}
                    rows={3}
                    style={{
                      resize: "none",
                      fontSize: "1rem",
                      flex: "1 1 16rem",
                    }}
                  />
                  <button
                    type="submit"
                    className="pb-btn pb-btn-green pb-btn-shadow"
                    disabled={noteBusy || !noteText.trim()}
                    aria-busy={noteBusy}
                    style={{ flexShrink: 0 }}
                  >
                    {noteBusy ? (
                      <>
                        <Loader2
                          size={20}
                          strokeWidth={2}
                          className="spinner"
                          aria-hidden="true"
                        />
                        <span>Saving note…</span>
                      </>
                    ) : (
                      <span>Save note</span>
                    )}
                  </button>
                </div>
              </form>
            ) : null}

            <div className="docs-sample-strip">
              <div className="row-wrap">
                <span className="docs-status-badge docs-status-marigold">
                  <AlertTriangle size={16} strokeWidth={2.25} aria-hidden="true" />
                  <span>Sample data</span>
                </span>
              </div>
              <div className="docs-action-row">
                <button
                  type="button"
                  className="pb-btn pb-btn-white"
                  disabled={noteBusy || loadingSampleNote !== null}
                  aria-busy={loadingSampleNote === "tenglish"}
                  onClick={() => handleLoadSampleNote("tenglish")}
                >
                  {loadingSampleNote === "tenglish" ? (
                    <Loader2
                      size={18}
                      strokeWidth={2.25}
                      className="spinner"
                      aria-hidden="true"
                    />
                  ) : (
                    <Volume2 size={18} strokeWidth={2.25} aria-hidden="true" />
                  )}
                  <span>Try Tenglish note</span>
                </button>
                <button
                  type="button"
                  className="pb-btn pb-btn-white"
                  disabled={noteBusy || loadingSampleNote !== null}
                  aria-busy={loadingSampleNote === "hinglish"}
                  onClick={() => handleLoadSampleNote("hinglish")}
                >
                  {loadingSampleNote === "hinglish" ? (
                    <Loader2
                      size={18}
                      strokeWidth={2.25}
                      className="spinner"
                      aria-hidden="true"
                    />
                  ) : (
                    <Volume2 size={18} strokeWidth={2.25} aria-hidden="true" />
                  )}
                  <span>Try Hinglish note</span>
                </button>
              </div>
            </div>

            <div aria-live="polite">
              {noteNotice ? (
                <Banner tone={noteNotice.tone} onDismiss={() => setNoteNotice(null)}>
                  {noteNotice.text}
                </Banner>
              ) : null}
            </div>
          </section>

          {/* 5. Swipeable Open Items Block with Vermilion Header Bar */}
          <section
            id="section-items"
            aria-labelledby="items-heading"
            className="pb-open-block"
          >
            <div className="pb-open-header">
              <div
                className="row-wrap"
                style={{ alignItems: "center", gap: "var(--space-4)" }}
              >
                <h2
                  id="items-heading"
                  className="m0"
                  style={{ fontSize: "1.5rem", fontWeight: 700, lineHeight: 1.25 }}
                >
                  Open items
                </h2>
                <span className="pb-open-count tabular-nums">
                  {openCount} open
                </span>
              </div>

              <button
                type="button"
                className="pb-btn pb-btn-white pb-btn-shadow"
                onClick={() => setShowAddItem((prev) => !prev)}
                aria-expanded={showAddItem}
              >
                {showAddItem ? (
                  <X size={20} strokeWidth={2} aria-hidden="true" />
                ) : (
                  <Plus size={20} strokeWidth={2} aria-hidden="true" />
                )}
                <span>{showAddItem ? "Close form" : "Add item"}</span>
              </button>
            </div>

            <div className="pb-block-body stack-4">
              <div
                className="row-between"
                style={{ alignItems: "center", gap: "var(--space-2)" }}
              >
                <SegmentedControl
                  label="Filter open items"
                  options={ITEM_FILTER_OPTIONS}
                  value={itemFilter}
                  onChange={setItemFilter}
                />
                {!loadingData && filteredItems.length > 0 ? (
                  <span className="muted" style={{ fontSize: "0.875rem" }}>
                    Swipe right to finish, left to snooze
                  </span>
                ) : null}
              </div>

              {showAddItem ? (
                <form onSubmit={handleAddOpenItem} className="add-item-tray stack-4">
                  <div className="stack-2">
                    <label htmlFor={itemTitleEnId} className="type-label-large">
                      Summary (English)
                    </label>
                    <input
                      id={itemTitleEnId}
                      type="text"
                      className="m3-input"
                      value={newTitleEn}
                      onChange={(e) => setNewTitleEn(e.target.value)}
                      placeholder="Ask whether the clinic rescheduled the visit"
                      required
                    />
                  </div>

                  <div className="stack-2">
                    <label htmlFor={itemTitleLocalId} className="type-label-large">
                      {isIndic ? `${langName} phrasing (optional)` : "Spoken phrasing (optional)"}
                    </label>
                    <input
                      id={itemTitleLocalId}
                      type="text"
                      lang={isIndic ? htmlLang : undefined}
                      className="m3-input"
                      value={newTitleLocal}
                      onChange={(e) => setNewTitleLocal(e.target.value)}
                      placeholder={`Optional phrasing in ${langName}`}
                    />
                  </div>

                  <div className="form-two-col">
                    <div className="stack-2">
                      <label htmlFor={itemKindId} className="type-label-large">
                        Kind
                      </label>
                      <select
                        id={itemKindId}
                        className="m3-input"
                        value={newKind}
                        onChange={(e) => setNewKind(e.target.value as ItemKind)}
                      >
                        <option value="follow_up">Follow-up</option>
                        <option value="share_update">Share update</option>
                        <option value="question">Question</option>
                        <option value="doc_check">Doc check</option>
                      </select>
                    </div>

                    <div className="stack-2">
                      <label htmlFor={itemDueId} className="type-label-large">
                        When (optional)
                      </label>
                      <input
                        id={itemDueId}
                        type="text"
                        className="m3-input"
                        value={newDueHint}
                        onChange={(e) => setNewDueHint(e.target.value)}
                        placeholder="This Sunday"
                      />
                    </div>
                  </div>

                  <div className="row-wrap" style={{ gap: "var(--space-4)" }}>
                    <button
                      type="submit"
                      className="pb-btn pb-btn-green pb-btn-shadow"
                      disabled={addingItem}
                      aria-busy={addingItem}
                    >
                      {addingItem ? "Adding…" : "Add open item"}
                    </button>
                    <button
                      type="button"
                      className="pb-btn pb-btn-white pb-btn-shadow"
                      onClick={() => setShowAddItem(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : null}

              {itemError ? (
                <Banner tone="error" onDismiss={() => setItemError(null)}>
                  {itemError}
                </Banner>
              ) : null}

              {loadingData ? (
                <ListSkeleton rows={3} />
              ) : filteredItems.length === 0 ? (
                <EmptyState
                  title={
                    itemFilter === "open"
                      ? "No open items right now"
                      : itemFilter === "resolved"
                        ? "No resolved items yet"
                        : "No items saved yet"
                  }
                  description={
                    itemFilter === "open"
                      ? "Record a note or add an item manually to prepare for your next call."
                      : itemFilter === "resolved"
                        ? "Save a post-call debrief to close items."
                        : "Notes you save will extract topics here."
                  }
                  actionLabel={
                    itemFilter === "resolved" ? "View open items" : "Add item"
                  }
                  onAction={() => {
                    if (itemFilter === "resolved") {
                      setItemFilter("open");
                    } else {
                      setShowAddItem(true);
                    }
                  }}
                />
              ) : (
                <ul className="hairline-list">
                  {filteredItems.map((item) => (
                    <SwipeableOpenItem
                      key={item.id}
                      item={item}
                      isIndic={isIndic}
                      htmlLang={htmlLang}
                      isPending={itemPendingId === item.id}
                      doneLabel="Mark done"
                      snoozeLabel="Snooze"
                      onUpdateStatus={handleUpdateItemStatus}
                    />
                  ))}
                </ul>
              )}
            </div>
          </section>

          {/* Recent Moments Block */}
          <section
            aria-labelledby="moments-heading"
            className="pb-moments-block stack-4"
          >
            <h2
              id="moments-heading"
              className="m0 pb-section-rule"
              style={{ fontSize: "1.5rem", fontWeight: 700, lineHeight: 1.25 }}
            >
              Recent moments
            </h2>

            {loadingData ? (
              <ListSkeleton rows={2} />
            ) : voiceNotes.length === 0 ? (
              <p className="type-body-large prose-measure m0 muted">
                Notes you record or type appear here newest first.
              </p>
            ) : (
              <ul className="hairline-list">
                {voiceNotes.map((note) => {
                  const detectedLang = detectIndicLang(note.transcript_raw, htmlLang);
                  const rawNorm = note.transcript_raw.trim().toLowerCase();
                  const uniqueMoments = note.moments.filter(
                    (m) => m.trim().toLowerCase() !== rawNorm
                  );
                  return (
                    <li
                      key={note.id}
                      className="hairline-row"
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: "var(--space-4)",
                      }}
                    >
                      <span className="pb-moment-icon" aria-hidden="true">
                        {note.input_kind === "audio" ? (
                          <Mic size={18} strokeWidth={2} />
                        ) : (
                          <FileText size={18} strokeWidth={2} />
                        )}
                      </span>

                      <div
                        className="stack-2"
                        style={{ minWidth: 0, flex: "1 1 auto" }}
                      >
                        <div
                          className="row-wrap"
                          style={{ gap: "var(--space-2)", alignItems: "center" }}
                        >
                          <span className="type-label-large">
                            {note.input_kind === "audio" ? "Voice note" : "Text note"}
                          </span>
                          <span className="muted" style={{ fontSize: "0.875rem" }}>
                            {formatDateTime(note.created_at)}
                          </span>
                          {note.stt_model ? (
                            <span
                              className="mono-data status-badge"
                              style={{ fontSize: "0.875rem" }}
                            >
                              {note.stt_model}
                            </span>
                          ) : null}
                        </div>

                        <p
                          className="type-body-large prose-measure m0"
                          lang={detectedLang}
                        >
                          {note.transcript_raw}
                        </p>

                        {uniqueMoments.length > 0 ? (
                          <div className="row-wrap" style={{ gap: "var(--space-2)" }}>
                            {uniqueMoments.map((moment, idx) => (
                              <span
                                key={`${note.id}-m-${idx}`}
                                className="moment-tag"
                                lang={detectIndicLang(moment, htmlLang)}
                                style={{ fontSize: "0.875rem" }}
                              >
                                {moment}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        {/* Right column (40%): 2. "Before you call [Name]" + Sticky Cobalt Call Card */}
        <div className="stack-6" style={{ minWidth: 0 }}>
          <section
            aria-labelledby="before-call-heading"
            className="before-call-card"
          >
            <div className="before-call-header">
              <div style={{ minWidth: 0 }}>
                <h2
                  id="before-call-heading"
                  className="m0"
                  style={{ fontSize: "1.25rem", fontWeight: 800, lineHeight: 1.25 }}
                >
                  Before you call {profile.display_name}
                </h2>
                <p
                  className="m0"
                  style={{ fontSize: "0.875rem", fontWeight: 600, lineHeight: 1.35 }}
                >
                  Ask on this call
                </p>
              </div>
              <span className="pb-status-stamp pb-status-open tabular-nums">
                {topCallQuestions.length}/{Math.max(topCallQuestions.length, 3)}
              </span>
            </div>

            {loadingData ? (
              <div style={{ padding: "var(--space-4)" }}>
                <ListSkeleton rows={2} />
              </div>
            ) : topCallQuestions.length === 0 ? (
              <div style={{ padding: "var(--space-4)" }}>
                <p className="type-body-medium m0 muted">All caught up. No open items waiting.</p>
              </div>
            ) : (
              <ul className="before-call-list">
                {topCallQuestions.map((item) => {
                  const formatted = formatCallQuestion(item, preferLocalQuestions);
                  const primaryLang = formatted.primaryIsLocal
                    ? detectIndicLang(formatted.primary, htmlLang)
                    : undefined;
                  const secondaryLang =
                    formatted.secondary && !formatted.primaryIsLocal
                      ? detectIndicLang(formatted.secondary, htmlLang)
                      : undefined;

                  return (
                    <li
                      key={item.id}
                      className="before-call-q"
                      lang={primaryLang && primaryLang !== "en" ? primaryLang : undefined}
                    >
                      <p className="m0" style={{ fontWeight: 700 }}>
                        {formatted.primary}
                      </p>
                      {formatted.secondary ? (
                        <p
                          lang={
                            secondaryLang && secondaryLang !== "en"
                              ? secondaryLang
                              : undefined
                          }
                          className="m0 muted"
                          style={{
                            fontSize: "0.875rem",
                            lineHeight: 1.45,
                            marginTop: "var(--space-1)",
                          }}
                        >
                          {formatted.secondary}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}

            <div
              className="desk-quick-actions"
              style={{ padding: "var(--space-0) var(--space-4) var(--space-4)" }}
            >
              {telHref ? (
                <a
                  href={telHref}
                  className="pb-btn pb-btn-green pb-btn-shadow"
                  aria-label={`Call ${profile.display_name} using your device dialer`}
                >
                  <PhoneCall size={18} strokeWidth={2.25} aria-hidden="true" />
                  <span>Call {profile.display_name}</span>
                </a>
              ) : null}

              <button
                type="button"
                className="pb-btn pb-btn-cobalt pb-btn-shadow"
                onClick={() => {
                  if (callCard) {
                    document
                      .getElementById("section-call-card")
                      ?.scrollIntoView({ behavior: "smooth", block: "start" });
                  } else {
                    handleGenerateCallCard();
                  }
                }}
                disabled={
                  loadingData ||
                  generatingCard ||
                  savingScript
                }
                aria-busy={generatingCard}
              >
                {generatingCard ? (
                  <>
                    <Loader2
                      size={18}
                      strokeWidth={2}
                      className="spinner"
                      aria-hidden="true"
                    />
                    <span>Generating…</span>
                  </>
                ) : (
                  <>
                    <PhoneCall size={18} strokeWidth={2} aria-hidden="true" />
                    <span>{callCard ? "View call card" : "Generate card"}</span>
                  </>
                )}
              </button>
            </div>
          </section>

          <aside
            id="section-call-card"
            className="pb-call-card pb-sticky-card stack-6"
            aria-labelledby="call-card-heading"
          >
            <div
              className="row-between"
              style={{ flexWrap: "wrap", gap: "var(--space-4)" }}
            >
              <h2
                id="call-card-heading"
                className="m0"
                style={{ fontSize: "1.5rem", fontWeight: 700, lineHeight: 1.25 }}
              >
                {langName} call card
              </h2>
              <button
                type="button"
                className="pb-btn pb-btn-marigold pb-btn-shadow"
                onClick={handleGenerateCallCard}
                disabled={generatingCard || loadingData}
                aria-busy={generatingCard}
              >
                {generatingCard ? (
                  <>
                    <Loader2
                      size={20}
                      strokeWidth={2}
                      className="spinner"
                      aria-hidden="true"
                    />
                    <span>Generating…</span>
                  </>
                ) : (
                  <>
                    <RefreshCw size={20} strokeWidth={2} aria-hidden="true" />
                    <span>{callCard ? "Regenerate" : "Generate card"}</span>
                  </>
                )}
              </button>
            </div>

            <div aria-live="polite">
              {cardNotice ? (
                <Banner tone={cardNotice.tone} onDismiss={() => setCardNotice(null)}>
                  {cardNotice.text}
                </Banner>
              ) : null}
            </div>

            {loadingData ? (
              <div className="stack-4" aria-busy="true" aria-label="Loading call card">
                <div
                  className="skeleton-block pb-call-skeleton"
                  style={{ height: "4rem" }}
                />
                <div
                  className="skeleton-block pb-call-skeleton"
                  style={{ height: "4rem" }}
                />
                <div
                  className="skeleton-block pb-call-skeleton"
                  style={{ height: "7rem" }}
                />
              </div>
            ) : !callCard ? (
              <p className="type-body-large m0">
                Generate a {langName} call card from {profile.display_name}&apos;s open
                items and recent moments, then read it aloud before calling.
              </p>
            ) : (
              <div className="stack-6">
                {callCard.openers.length > 0 ? (
                  <div className="stack-2">
                    <h3
                      className="type-title-medium m0 pb-call-rule"
                      style={{ paddingBottom: "var(--space-2)" }}
                    >
                      Conversation openers
                    </h3>
                    <div>
                      {callCard.openers.slice(0, 3).map((opener, idx) => {
                        const showEnSubtitle =
                          Boolean(opener.en) &&
                          opener.en.trim() !== opener.local.trim();
                        return (
                          <div
                            key={`opener-${idx}`}
                            className="pb-call-rule pb-call-opener"
                          >
                            <p
                              lang={isIndic ? htmlLang : undefined}
                              className="pb-call-opener-local m0"
                            >
                              {opener.local}
                            </p>
                            {showEnSubtitle ? (
                              <p className="pb-call-opener-en m0">{opener.en}</p>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {/* Inline-editable spoken script */}
                <div className="stack-2">
                  <label htmlFor={scriptLocalId} className="type-title-medium">
                    Spoken script ({langName})
                  </label>
                  <textarea
                    id={scriptLocalId}
                    lang={isIndic ? htmlLang : undefined}
                    className="m3-input m3-textarea pb-call-input"
                    rows={7}
                    value={scriptDraft}
                    onChange={(e) => setScriptDraft(e.target.value)}
                    disabled={savingScript}
                    style={{ fontSize: "1rem" }}
                  />
                  {scriptDirty ? (
                    <div className="stack-4">
                      <p
                        className="m0"
                        style={{ fontSize: "0.875rem", lineHeight: 1.45 }}
                      >
                        Saving edits clears previous audio so playback matches your
                        updated script.
                      </p>
                      <div className="row-wrap" style={{ gap: "var(--space-4)" }}>
                        <button
                          type="button"
                          className="pb-btn pb-btn-marigold pb-btn-shadow"
                          onClick={handleSaveScript}
                          disabled={savingScript}
                          aria-busy={savingScript}
                        >
                          {savingScript ? "Saving…" : "Save script"}
                        </button>
                        <button
                          type="button"
                          className="pb-btn pb-btn-white pb-btn-shadow"
                          onClick={() => setScriptDraft(callCard.script_local)}
                          disabled={savingScript}
                        >
                          Discard edits
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Voice selector + Read card aloud */}
                <div className="stack-4 pb-call-rule-top">
                  <div className="stack-2">
                    <label htmlFor={speakerSelectId} className="type-label-large">
                      {langName} voice
                      {speakersLoading ? " (loading…)" : ""}
                    </label>
                    <select
                      id={speakerSelectId}
                      className="m3-input pb-call-input"
                      value={selectedSpeaker}
                      onChange={(e) => setSelectedSpeaker(e.target.value)}
                      disabled={
                        readingAloud ||
                        speakersLoading ||
                        speakerChoices.length === 0
                      }
                    >
                      {speakerChoices.map((choice) => (
                        <option key={choice.id} value={choice.id}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                    {isFallbackSpeaker ? (
                      <div className="pb-call-warning" role="note">
                        <AlertTriangle
                          size={18}
                          strokeWidth={2}
                          aria-hidden="true"
                          style={{ flexShrink: 0 }}
                        />
                        <span>
                          Using a fallback voice persona because native {langName}{" "}
                          voices are not listed in this catalog yet.
                        </span>
                      </div>
                    ) : null}
                  </div>

                  <div
                    className="row-between"
                    style={{ flexWrap: "wrap", gap: "var(--space-4)" }}
                  >
                    <div className="row-wrap" style={{ gap: "var(--space-2)" }}>
                      <button
                        type="button"
                        className="pb-btn pb-btn-marigold pb-btn-shadow"
                        onClick={handleReadAloud}
                        disabled={readingAloud || savingScript || speakersLoading}
                        aria-busy={readingAloud}
                      >
                        {readingAloud ? (
                          <>
                            <Loader2
                              size={20}
                              strokeWidth={2}
                              className="spinner"
                              aria-hidden="true"
                            />
                            <span>Preparing audio…</span>
                          </>
                        ) : (
                          <>
                            <Volume2 size={20} strokeWidth={2} aria-hidden="true" />
                            <span>Read card aloud</span>
                          </>
                        )}
                      </button>

                      {telHref ? (
                        <a
                          href={telHref}
                          className="pb-btn pb-btn-white pb-btn-shadow"
                          aria-label={`Dial ${profile.display_name} using your device dialer`}
                        >
                          <PhoneCall
                            size={18}
                            strokeWidth={2.25}
                            aria-hidden="true"
                          />
                          <span>Call {profile.display_name}</span>
                        </a>
                      ) : null}
                    </div>

                    {!audioUrl ? (
                      <span
                        className="mono-data pb-call-model-tag"
                        style={{ fontSize: "0.875rem" }}
                      >
                        {ttsModelLabel}
                      </span>
                    ) : null}
                  </div>
                </div>

                {audioUrl ? (
                  <div className="pb-call-rule-top">
                    <AudioBar
                      src={audioUrl}
                      modelLabel={audioMeta.modelLabel}
                      speakerLabel={audioMeta.speakerLabel}
                      languageName={langName}
                      cacheHit={audioMeta.cacheHit}
                      estimatedInr={audioMeta.estimatedInr}
                      latencyMs={audioMeta.latencyMs}
                      autoPlaySignal={audioMeta.playSignal}
                    />
                  </div>
                ) : null}
              </div>
            )}
          </aside>
        </div>
      </div>

      {/* BAND 2: Full-width Post-Call Debrief Block with Green Header Strip */}
      <section
        id="section-debrief"
        aria-labelledby="debrief-heading"
        className="pb-debrief-block"
      >
        <div className="pb-debrief-header">
          <h2
            id="debrief-heading"
            className="m0"
            style={{ fontSize: "1.5rem", fontWeight: 700, lineHeight: 1.25 }}
          >
            Post-call debrief
          </h2>
          <p className="m0" style={{ fontSize: "0.875rem", lineHeight: 1.45 }}>
            After you call, record or type what came up to resolve items and queue next
            follow-ups.
          </p>
        </div>

        <div className="pb-block-body stack-6">
          <div className="pb-debrief-grid">
            <div className="stack-4" style={{ minWidth: 0 }}>
              <VoiceRecorder
                variant="compact"
                idleLabel="Record debrief"
                uploadLabel="Upload debrief"
                languageHint={languageHint}
                busy={debriefBusy}
                busyLabel="Saving debrief…"
                maxSeconds={30}
                onAudioReady={handleAudioDebriefReady}
              />

              <form onSubmit={handleSaveTextDebrief} className="stack-4">
                <div className="stack-2">
                  <label htmlFor={debriefInputId} className="type-label-large">
                    Or type a debrief
                  </label>
                  <textarea
                    id={debriefInputId}
                    className="m3-input m3-textarea"
                    lang={detectIndicLang(debriefText, htmlLang)}
                    rows={3}
                    placeholder="Example: Finished discussing the medicine refill. Next week ask about the train ticket."
                    value={debriefText}
                    onChange={(e) => setDebriefText(e.target.value)}
                    disabled={debriefBusy}
                    style={{ resize: "none", fontSize: "1rem" }}
                  />
                </div>

                <button
                  type="submit"
                  className="pb-btn pb-btn-green pb-btn-shadow"
                  disabled={debriefBusy || !debriefText.trim()}
                  aria-busy={debriefBusy}
                  style={{ alignSelf: "flex-start" }}
                >
                  {debriefBusy ? "Saving debrief…" : "Save debrief"}
                </button>
              </form>

              <div aria-live="polite">
                {debriefNotice ? (
                  <Banner
                    tone={debriefNotice.tone}
                    onDismiss={() => setDebriefNotice(null)}
                  >
                    {debriefNotice.text}
                  </Banner>
                ) : null}
              </div>
            </div>

            <div className="stack-4" style={{ minWidth: 0 }}>
              <h3 className="type-title-medium m0 pb-section-rule">
                Recent debriefs
              </h3>

              {loadingData ? (
                <ListSkeleton rows={1} />
              ) : debriefs.length === 0 ? (
                <p className="type-body-large m0 muted">
                  Saved debriefs will appear here newest first.
                </p>
              ) : (
                <ul className="hairline-list">
                  {debriefs.slice(0, 5).map((entry) => {
                    const showLocalSummary =
                      Boolean(entry.summary_local) &&
                      entry.summary_local?.trim() !== entry.summary_en.trim();
                    return (
                      <li key={entry.id} className="hairline-row stack-2">
                        <p className="m0 muted" style={{ fontSize: "0.875rem" }}>
                          {formatDateTime(entry.created_at)}
                        </p>
                        <p className="type-body-large m0" style={{ fontWeight: 600 }}>
                          {entry.summary_en}
                        </p>
                        {showLocalSummary ? (
                          <p
                            lang={isIndic ? htmlLang : undefined}
                            className="type-body-large m0 muted"
                          >
                            {entry.summary_local}
                          </p>
                        ) : null}
                        <p
                          className="tabular-nums m0 muted"
                          style={{ fontSize: "0.875rem" }}
                        >
                          Resolved {entry.resolved_item_ids.length}, added{" "}
                          {entry.created_item_ids.length}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Monthly Summary & 12-Week Kolam Heatmap */}
      {!loadingData ? (
        <div className="pb-debrief-grid">
          <MonthlySummaryCard
            profileName={profile.display_name}
            languageCode={profile.language_code}
            monthLabel={monthlySummary.monthLabel}
            callsCount={monthlySummary.callsCount}
            resolvedCount={monthlySummary.resolvedCount}
            nextCallLabel={monthlySummary.nextCallLabel}
            streakWeeks={callStreak.weeks}
          />
          <WeeklyKolamHeatmap
            weeks={heatmapWeeks}
            profileName={profile.display_name}
          />
        </div>
      ) : null}

      {/* Mobile Sticky Thumb-Zone Mic Dock (<640px) */}
      {showMobileRecordDock ? (
        <div
          className="mobile-record-dock"
          role="region"
          aria-label="Hold to talk"
        >
          <button
            type="button"
            className="pb-record-hero"
            aria-label="Hold to talk"
            onClick={handleJumpToRecord}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Mic size={28} strokeWidth={2.25} aria-hidden="true" />
          </button>
          <span className="type-label-large">Hold to talk</span>
        </div>
      ) : null}
    </div>
  );
}
