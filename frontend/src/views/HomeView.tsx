import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bookmark,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  FileText,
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

function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="stack-4" aria-busy="true" aria-label="Loading items">
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="hairline-row"
          style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}
        >
          <div className="skeleton-line" style={{ width: idx % 2 === 0 ? "72%" : "58%" }} />
          <div className="skeleton-line skeleton-line-sm" style={{ width: "36%" }} />
        </div>
      ))}
    </div>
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
  onDataChanged,
  onLastCallUpdated,
}: HomeViewProps) {
  const noteInputId = useId();
  const itemTitleEnId = useId();
  const itemTitleLocalId = useId();
  const itemKindId = useId();
  const itemDueId = useId();
  const scriptLocalId = useId();
  const speakerSelectId = useId();
  const debriefInputId = useId();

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

  // Voice/Text note composer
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

  // Keep selectedSpeaker valid when speakers list refreshes for active profile's language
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

  // Clear stale cross-profile data immediately before loading the new profile's data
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

  const filteredItems = useMemo(() => {
    if (itemFilter === "all") return openItems;
    return openItems.filter((item) => item.status === itemFilter);
  }, [itemFilter, openItems]);

  const openCount = useMemo(
    () => openItems.filter((item) => item.status === "open").length,
    [openItems]
  );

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

    const firstWithHint = openItems.find(
      (item) => item.status === "open" && item.due_hint?.trim()
    );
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
  }, [debriefs, openCount, openItems, profile.last_call_at]);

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
      setNoteNotice({
        tone: "success",
        text:
          added > 0
            ? `Note saved. Added ${added} ${added === 1 ? "open item" : "open items"}.`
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
      setNoteNotice({
        tone: "success",
        text:
          added > 0
            ? `Sample note transcribed. Added ${added} ${added === 1 ? "open item" : "open items"}.`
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
      setNoteNotice({
        tone: "success",
        text:
          added > 0
            ? `Voice note transcribed. Added ${added} ${added === 1 ? "open item" : "open items"}.`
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
      setOpenItems((prev) => prev.map((row) => (row.id === updated.id ? updated : row)));
      onDataChanged();
    } catch (err) {
      setItemError(
        err instanceof ApiError ? err.message : "Could not update item status. Retry."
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
              ? "Loaded saved audio from cache (₹0.00)."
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

  // Track member switches for banner kolam redraw & reset recording state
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

  // Pre-fill note draft if shared from OS Web Share Target
  useEffect(() => {
    if (!sharedNoteText || loadingData) return;
    setNoteText((prev) => (prev.trim() ? `${prev.trim()}\n${sharedNoteText}` : sharedNoteText));
    setNoteNotice({
      tone: "info",
      text: "Shared note loaded. Press Save note to extract open items.",
    });
    onConsumedSharedNote?.();
  }, [loadingData, onConsumedSharedNote, sharedNoteText]);

  const memoryCount = profile.memory_count ?? profile.memory_snippets.length;
  const openCountForNudge = openItems.filter((item) => item.status === "open").length;
  const daysSinceLastCall = useMemo(() => {
    if (!profile.last_call_at) return null;
    const ms = Date.now() - new Date(profile.last_call_at).getTime();
    if (!Number.isFinite(ms)) return null;
    return Math.floor(ms / 86_400_000);
  }, [profile.last_call_at]);
  const showOverdueNudge =
    !loadingData &&
    openCountForNudge > 0 &&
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
  const showMobileRecordFab = !loadingData && !noteBusy && !heroRecordInView;

  return (
    <div className="stack-6">
      {/* Full-width Painted-Sign Person Banner (member switcher on right ONLY if >1 member) */}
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
            flex: "0 1 auto",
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
              <span>{langName} call desk</span>
              <span>
                {profile.last_call_at
                  ? `Last call ${formatDateTime(profile.last_call_at)}`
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
          </div>
        </div>

        <div className="pb-kolam-banner-slot" aria-hidden="true">
          <KolamMotif
            variant="banner"
            mode={bannerKolamMode}
            drawKey={bannerDrawKey}
            micLevelRef={micLevelRef}
            className="pb-kolam-banner-svg"
          />
        </div>

        {profiles.length > 1 ? (
          <nav
            aria-label="Switch active family member"
            className="pb-member-switcher mobile-chip-strip"
            style={{
              alignItems: "center",
            }}
          >
            {profiles.map((person, index) => {
              const active = person.id === profile.id;
              const swatchIdx = getMemberSwatchIndex(index);
              const meta = langMap.get(person.language_code);
              const tag =
                meta?.native_name ?? person.native_name ?? meta?.name ?? person.language_code;
              const personHtmlLang = toHtmlLang(person.language_code);

              return (
                <button
                  key={person.id}
                  type="button"
                  className={`pb-profile-tab member-swatch-${swatchIdx}`}
                  aria-pressed={active}
                  data-active={active ? "true" : undefined}
                  onClick={() => onSelectProfile(person.id)}
                >
                  <MonogramAvatar
                    name={person.display_name}
                    seed={person.id}
                    size="sm"
                    colorIndex={swatchIdx}
                  />
                  <span>{person.display_name}</span>
                  <span
                    lang={personHtmlLang !== "en" ? personHtmlLang : undefined}
                    className="pb-profile-tab-lang"
                  >
                    {tag}
                  </span>
                  {active ? (
                    <Check size={16} strokeWidth={2.5} aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </nav>
        ) : null}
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
            style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-2)" }}
          >
            <Clock size={18} strokeWidth={2} aria-hidden="true" />
            <span>
              {daysSinceLastCall === null
                ? `No calls logged with ${profile.display_name} yet (${openCountForNudge} open ${openCountForNudge === 1 ? "item" : "items"} waiting).`
                : `${daysSinceLastCall} days since your last call with ${profile.display_name} (${openCountForNudge} open ${openCountForNudge === 1 ? "item" : "items"} waiting).`}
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

      {/* BAND 1: 60% / 40% Split (Capture + Open Items + Recent Moments | Sticky Cobalt Call Card) */}
      <div className="pb-desk-grid">
        {/* Left column (60%) */}
        <div className="stack-6" style={{ minWidth: 0 }}>
          {/* Capture Note Block */}
          <section id="section-notes" aria-labelledby="capture-heading" className="pb-capture-block stack-4">
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
              <h2
                id="capture-heading"
                className="m0"
                style={{ fontSize: "1.5rem", fontWeight: 700, lineHeight: 1.25 }}
              >
                Capture a note
              </h2>
              <p className="m0 muted prose-measure" style={{ fontSize: "0.875rem", lineHeight: 1.45 }}>
                Record a clip or type a line in {languageHint} to pull out open items.
              </p>
            </div>

            <div ref={heroRecordWrapRef}>
              <VoiceRecorder
                variant="hero"
                idleLabel="Record voice note"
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

            <form
              onSubmit={handleSaveTextNote}
              style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}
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
                      <Loader2 size={20} strokeWidth={2} className="spinner" aria-hidden="true" />
                      <span>Saving note…</span>
                    </>
                  ) : (
                    <span>Save note</span>
                  )}
                </button>
              </div>
            </form>

            <div className="docs-sample-strip">
              <div className="row-wrap">
                <span className="docs-status-badge docs-status-marigold">
                  <AlertTriangle size={16} strokeWidth={2.25} aria-hidden="true" />
                  <span>Sample data</span>
                </span>
                <span className="type-body-small muted">
                  Try synthetic voice notes without a microphone:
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
                    <Loader2 size={18} strokeWidth={2.25} className="spinner" aria-hidden="true" />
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
                    <Loader2 size={18} strokeWidth={2.25} className="spinner" aria-hidden="true" />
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

          {/* Open Items Block with Vermilion Header Bar */}
          <section id="section-items" aria-labelledby="items-heading" className="pb-open-block">
            <div className="pb-open-header">
              <div className="row-wrap" style={{ alignItems: "center", gap: "var(--space-4)" }}>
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
              <div>
                <SegmentedControl
                  label="Filter open items"
                  options={ITEM_FILTER_OPTIONS}
                  value={itemFilter}
                  onChange={setItemFilter}
                />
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
                  {filteredItems.map((item) => {
                    const isResolved = item.status === "resolved";
                    const isDeferred = item.status === "deferred";
                    const isPending = itemPendingId === item.id;
                    const nextStatus: ItemStatus = isResolved ? "open" : "resolved";
                    const showLocal =
                      Boolean(item.title_local) &&
                      item.title_local?.trim() !== item.title_en.trim();

                    return (
                      <li
                        key={item.id}
                        className="hairline-row"
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          gap: "var(--space-4)",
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
                              : `Mark "${item.title_en}" as resolved`
                          }
                          onClick={() => handleUpdateItemStatus(item, nextStatus)}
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
                              lang={isIndic ? htmlLang : undefined}
                              className="type-body-large m0 muted"
                              style={{ marginTop: "var(--space-2)" }}
                            >
                              {item.title_local}
                            </p>
                          ) : null}
                          <div
                            className="row-wrap"
                            style={{ marginTop: "var(--space-2)", gap: "var(--space-2)", alignItems: "center" }}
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
                          onClick={() =>
                            handleUpdateItemStatus(
                              item,
                              isDeferred ? "open" : isResolved ? "open" : "deferred"
                            )
                          }
                        >
                          {isDeferred || isResolved ? "Reopen" : "Defer"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>

          {/* Recent Moments Block */}
          <section aria-labelledby="moments-heading" className="pb-moments-block stack-4">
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

                      <div className="stack-2" style={{ minWidth: 0, flex: "1 1 auto" }}>
                        <div className="row-wrap" style={{ gap: "var(--space-2)", alignItems: "center" }}>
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

        {/* Right sticky column (40%): Solid Cobalt Call Card */}
        <aside
          id="section-call-card"
          className="pb-call-card pb-sticky-card stack-6"
          aria-labelledby="call-card-heading"
        >
          <div className="row-between" style={{ flexWrap: "wrap", gap: "var(--space-4)" }}>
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
                  <Loader2 size={20} strokeWidth={2} className="spinner" aria-hidden="true" />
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
              <div className="skeleton-block pb-call-skeleton" style={{ height: "4rem" }} />
              <div className="skeleton-block pb-call-skeleton" style={{ height: "4rem" }} />
              <div className="skeleton-block pb-call-skeleton" style={{ height: "7rem" }} />
            </div>
          ) : !callCard ? (
            <p className="type-body-large m0">
              Generate a {langName} call card from {profile.display_name}&apos;s open items and recent moments, then read it aloud before calling.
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
                        <div key={`opener-${idx}`} className="pb-call-rule pb-call-opener">
                          <p
                            lang={isIndic ? htmlLang : undefined}
                            className="pb-call-opener-local m0"
                          >
                            {opener.local}
                          </p>
                          {showEnSubtitle ? (
                            <p className="pb-call-opener-en m0">
                              {opener.en}
                            </p>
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
                    <p className="m0" style={{ fontSize: "0.875rem", lineHeight: 1.45 }}>
                      Saving edits clears previous audio so playback matches your updated script.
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
                    disabled={readingAloud || speakersLoading || speakerChoices.length === 0}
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
                        Using a fallback voice persona because native {langName} voices are not listed in this catalog yet.
                      </span>
                    </div>
                  ) : null}
                </div>

                <div className="row-between" style={{ flexWrap: "wrap", gap: "var(--space-4)" }}>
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
                          <Loader2 size={20} strokeWidth={2} className="spinner" aria-hidden="true" />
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
                        <PhoneCall size={18} strokeWidth={2.25} aria-hidden="true" />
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

      {/* BAND 2: Full-width Post-Call Debrief Block with Green Header Strip */}
      <section id="section-debrief" aria-labelledby="debrief-heading" className="pb-debrief-block">
        <div className="pb-debrief-header">
          <h2
            id="debrief-heading"
            className="m0"
            style={{ fontSize: "1.5rem", fontWeight: 700, lineHeight: 1.25 }}
          >
            Post-call debrief
          </h2>
          <p className="m0" style={{ fontSize: "0.875rem", lineHeight: 1.45 }}>
            After you call, record or type what came up to resolve items and queue next follow-ups.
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
                  <Banner tone={debriefNotice.tone} onDismiss={() => setDebriefNotice(null)}>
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
                        <p className="tabular-nums m0 muted" style={{ fontSize: "0.875rem" }}>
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

      {showMobileRecordFab ? (
        <button
          type="button"
          className="mobile-record-fab"
          aria-label="Jump to record voice note"
          onClick={handleJumpToRecord}
        >
          <Mic size={24} strokeWidth={2.25} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
