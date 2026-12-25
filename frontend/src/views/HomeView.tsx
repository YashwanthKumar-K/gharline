import { useEffect, useId, useMemo, useRef, useState } from "react";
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
  Plus,
  RefreshCw,
  Users,
  Volume2,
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
  readCallCardAloud,
  toHtmlLang,
  updateCallCardScript,
  updateOpenItem,
} from "../api";
import { AudioBar } from "../components/AudioBar";
import { Banner } from "../components/Banner";
import { VoiceRecorder } from "../components/VoiceRecorder";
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
  onSelectProfile: (profileId: string) => void;
  onOpenFamily: () => void;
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

export function HomeView({
  profile,
  profiles,
  languages,
  speakers,
  speakersLoading,
  ttsModelLabel,
  onSelectProfile,
  onOpenFamily,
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
      text: "Extracting life moments and open items from your note...",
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

  const handleAudioNoteReady = async (blob: Blob, filename: string) => {
    setNoteBusy(true);
    setNoteNotice({
      tone: "info",
      text: "Transcribing audio and extracting open items...",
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
      text: `Drafting ${langName} openers and spoken script from your open items...`,
    });
    try {
      const created = await generateCallCard(profile.id);
      applyActiveCallCard(created);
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
      text: `Preparing ${langName} audio...`,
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

  const memoryCount = profile.memory_count ?? profile.memory_snippets.length;
  const isFallbackSpeaker = Boolean(selectedSpeakerInfo?.isFallback);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>
      {/* Compact active-profile switcher strip */}
      <nav
        aria-label="Switch active family member"
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--space-2)",
          paddingBottom: "var(--space-4)",
          borderBottom: "1px solid var(--color-outline-variant)",
        }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "var(--space-2)",
          }}
        >
          {profiles.map((person) => {
            const active = person.id === profile.id;
            const meta = langMap.get(person.language_code);
            const tag = meta?.native_name ?? person.native_name ?? meta?.name ?? person.language_code;
            const personHtmlLang = toHtmlLang(person.language_code);

            return (
              <button
                key={person.id}
                type="button"
                className="chip-hit"
                aria-pressed={active}
                onClick={() => onSelectProfile(person.id)}
              >
                <span className="chip-visual" style={{ gap: "var(--space-2)" }}>
                  {active ? (
                    <Check size={16} strokeWidth={1.75} aria-hidden="true" />
                  ) : null}
                  <span>{person.display_name}</span>
                  <span
                    lang={personHtmlLang !== "en" ? personHtmlLang : undefined}
                    style={{
                      opacity: active ? 0.9 : 0.8,
                      fontWeight: 400,
                    }}
                  >
                    {tag}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className="m3-btn m3-btn-text"
          onClick={onOpenFamily}
        >
          <Users size={16} strokeWidth={1.75} aria-hidden="true" />
          <span>Manage family</span>
        </button>
      </nav>

      <div className="home-grid">
        {/* Primary column: open editorial lead + voice capture + hairline lists */}
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-8)", minWidth: 0 }}>
          {/* Open editorial lead (no box card) */}
          <section aria-labelledby="home-heading">
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "baseline",
                gap: "var(--space-3)",
                marginBottom: "var(--space-2)",
              }}
            >
              <h1
                id="home-heading"
                className="type-headline-large"
                style={{ margin: "var(--space-0)" }}
              >
                {profile.display_name}
              </h1>
              {isIndic && nativeName ? (
                <span
                  lang={htmlLang}
                  className="type-title-large"
                  style={{ color: "var(--color-primary)" }}
                >
                  {nativeName}
                </span>
              ) : null}
            </div>
            <p
              className="type-body-large prose-measure"
              style={{
                margin: "var(--space-0)",
                color: "var(--color-on-surface-variant)",
              }}
            >
              {profile.relationship ? `${profile.relationship}, ` : ""}
              {langName} call desk.{" "}
              {profile.last_call_at
                ? `Last call logged ${formatDateTime(profile.last_call_at)}.`
                : "No call logged yet."}
            </p>
            {memoryCount > 0 ? (
              <p
                className="type-body-small"
                style={{
                  margin: "var(--space-0)",
                  marginTop: "var(--space-2)",
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: "var(--space-2)",
                  color: "var(--color-on-surface-variant)",
                }}
              >
                <Bookmark
                  size={16}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  style={{ color: "var(--color-primary)" }}
                />
                <span className="tabular-nums">
                  {memoryCount} memory {memoryCount === 1 ? "note" : "notes"} active for this call card.
                </span>
              </p>
            ) : null}
          </section>

          {loadError ? (
            <Banner tone="error" title="Could not load workspace">
              {loadError}
            </Banner>
          ) : null}

          {/* Voice or text note capture */}
          <section
            id="section-notes"
            aria-labelledby="capture-heading"
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-4)",
              paddingTop: "var(--space-6)",
              borderTop: "1px solid var(--color-outline-variant)",
            }}
          >
            <div>
              <h2
                id="capture-heading"
                className="type-title-large"
                style={{ margin: "var(--space-0)", marginBottom: "var(--space-1)" }}
              >
                Capture a quick note
              </h2>
              <p
                className="type-body-medium prose-measure"
                style={{
                  margin: "var(--space-0)",
                  color: "var(--color-on-surface-variant)",
                }}
              >
                Record a mid-week ramble or type a line in {languageHint} to extract moments and open items.
              </p>
            </div>

            <VoiceRecorder
              idleLabel="Record voice note"
              uploadLabel="Upload clip"
              languageHint={languageHint}
              busy={noteBusy}
              busyLabel="Transcribing note..."
              maxSeconds={30}
              onAudioReady={handleAudioNoteReady}
            />

            <form
              onSubmit={handleSaveTextNote}
              style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                <label
                  htmlFor={noteInputId}
                  className="type-label-medium"
                  style={{ color: "var(--color-on-surface-variant)" }}
                >
                  Or type a note
                </label>
                <textarea
                  id={noteInputId}
                  className="m3-input m3-textarea"
                  lang={detectIndicLang(noteText, htmlLang)}
                  placeholder="Example: Doctor appointment shifted to Monday morning, ask about BP tablets."
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  disabled={noteBusy}
                  rows={3}
                />
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-3)" }}>
                <button
                  type="submit"
                  className="m3-btn m3-btn-tonal"
                  disabled={noteBusy || !noteText.trim()}
                  aria-busy={noteBusy}
                >
                  {noteBusy ? (
                    <>
                      <Loader2 size={20} strokeWidth={1.75} className="spinner" aria-hidden="true" />
                      <span>Saving note...</span>
                    </>
                  ) : (
                    <span>Save note</span>
                  )}
                </button>
              </div>
            </form>

            <div aria-live="polite">
              {noteNotice ? (
                <Banner tone={noteNotice.tone} onDismiss={() => setNoteNotice(null)}>
                  {noteNotice.text}
                </Banner>
              ) : null}
            </div>
          </section>

          {/* Hairline-divided Open Items */}
          <section
            id="section-items"
            aria-labelledby="items-heading"
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-4)",
              paddingTop: "var(--space-6)",
              borderTop: "1px solid var(--color-outline-variant)",
            }}
          >
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "var(--space-3)",
              }}
            >
              <h2
                id="items-heading"
                className="type-title-large"
                style={{ margin: "var(--space-0)" }}
              >
                Open items{" "}
                <span
                  className="type-body-medium tabular-nums"
                  style={{ color: "var(--color-on-surface-variant)", fontWeight: 400 }}
                >
                  ({openCount} open)
                </span>
              </h2>

              <button
                type="button"
                className="m3-btn m3-btn-outlined"
                onClick={() => setShowAddItem((prev) => !prev)}
              >
                <Plus size={20} strokeWidth={1.75} aria-hidden="true" />
                <span>{showAddItem ? "Close form" : "Add item"}</span>
              </button>
            </div>

            {/* Filter chips */}
            <div
              role="group"
              aria-label="Filter open items"
              style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}
            >
              {(["open", "resolved", "all"] as const).map((status) => {
                const active = itemFilter === status;
                const label =
                  status === "open"
                    ? "Open"
                    : status === "resolved"
                      ? "Resolved"
                      : "All items";
                return (
                  <button
                    key={status}
                    type="button"
                    className="chip-hit"
                    aria-pressed={active}
                    onClick={() => setItemFilter(status)}
                  >
                    <span className="chip-visual">
                      {active ? (
                        <Check size={16} strokeWidth={1.75} aria-hidden="true" />
                      ) : null}
                      {label}
                    </span>
                  </button>
                );
              })}
            </div>

            {showAddItem ? (
              <form
                onSubmit={handleAddOpenItem}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "var(--space-3)",
                  padding: "var(--space-4)",
                  borderRadius: "var(--radius-sm)",
                  backgroundColor: "var(--color-surface-container-low)",
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                  <label htmlFor={itemTitleEnId} className="type-label-medium">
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

                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                  <label htmlFor={itemTitleLocalId} className="type-label-medium">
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

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(12rem, 1fr))",
                    gap: "var(--space-3)",
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                    <label htmlFor={itemKindId} className="type-label-medium">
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

                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                    <label htmlFor={itemDueId} className="type-label-medium">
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

                <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
                  <button
                    type="submit"
                    className="m3-btn m3-btn-primary"
                    disabled={addingItem}
                    aria-busy={addingItem}
                  >
                    {addingItem ? "Adding..." : "Add open item"}
                  </button>
                  <button
                    type="button"
                    className="m3-btn m3-btn-text"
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
              <p
                className="type-body-medium"
                style={{ margin: "var(--space-0)", color: "var(--color-on-surface-variant)" }}
              >
                Loading open items...
              </p>
            ) : filteredItems.length === 0 ? (
              <p
                className="type-body-medium prose-measure"
                style={{ margin: "var(--space-0)", color: "var(--color-on-surface-variant)" }}
              >
                {itemFilter === "open"
                  ? "No open items right now. Record a note or add one manually."
                  : itemFilter === "resolved"
                    ? "No resolved items yet. Save a post-call debrief to close items."
                    : "No items saved yet."}
              </p>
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
                        gap: "var(--space-3)",
                      }}
                    >
                      <button
                        type="button"
                        className="m3-icon-btn"
                        disabled={isPending}
                        aria-label={
                          isResolved
                            ? `Reopen "${item.title_en}"`
                            : `Mark "${item.title_en}" as resolved`
                        }
                        onClick={() => handleUpdateItemStatus(item, nextStatus)}
                        style={{
                          marginLeft: "calc(var(--space-2) * -1)",
                          color: isResolved
                            ? "var(--color-success)"
                            : isDeferred
                              ? "var(--color-warning)"
                              : "var(--color-outline)",
                        }}
                      >
                        {isPending ? (
                          <Loader2 size={20} strokeWidth={1.75} className="spinner" aria-hidden="true" />
                        ) : isResolved ? (
                          <CheckCircle2 size={20} strokeWidth={1.75} aria-hidden="true" />
                        ) : isDeferred ? (
                          <Clock size={20} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <Circle size={20} strokeWidth={1.75} aria-hidden="true" />
                        )}
                      </button>

                      <div style={{ flex: "1 1 auto", minWidth: 0 }}>
                        <p
                          className="type-body-large"
                          style={{
                            margin: "var(--space-0)",
                            color: isResolved
                              ? "var(--color-on-surface-variant)"
                              : "var(--color-on-surface)",
                          }}
                        >
                          {item.title_en}
                        </p>
                        {showLocal ? (
                          <p
                            lang={isIndic ? htmlLang : undefined}
                            className="type-body-medium"
                            style={{
                              margin: "var(--space-0)",
                              marginTop: "var(--space-1)",
                              color: "var(--color-on-surface-variant)",
                            }}
                          >
                            {item.title_local}
                          </p>
                        ) : null}
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            alignItems: "center",
                            gap: "var(--space-3)",
                            marginTop: "var(--space-2)",
                            color: "var(--color-on-surface-variant)",
                          }}
                        >
                          <span
                            className="type-label-small"
                            style={{
                              padding: "var(--space-1) var(--space-2)",
                              borderRadius: "var(--radius-xs)",
                              backgroundColor: isResolved
                                ? "var(--color-success-container)"
                                : isDeferred
                                  ? "var(--color-warning-container)"
                                  : "var(--color-surface-container)",
                              color: isResolved
                                ? "var(--color-on-success-container)"
                                : isDeferred
                                  ? "var(--color-on-warning-container)"
                                  : "var(--color-on-surface)",
                            }}
                          >
                            {ITEM_STATUS_LABELS[item.status]}
                          </span>
                          <span className="type-body-small">
                            {ITEM_KIND_LABELS[item.item_kind] ?? item.item_kind}
                          </span>
                          {item.due_hint ? (
                            <span className="type-body-small">{item.due_hint}</span>
                          ) : null}
                        </div>
                      </div>

                      <button
                        type="button"
                        className="m3-btn m3-btn-text"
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
          </section>

          {/* Recent Moments hairline feed */}
          <section
            aria-labelledby="moments-heading"
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-4)",
              paddingTop: "var(--space-6)",
              borderTop: "1px solid var(--color-outline-variant)",
            }}
          >
            <h2
              id="moments-heading"
              className="type-title-large"
              style={{ margin: "var(--space-0)" }}
            >
              Recent moments
            </h2>

            {voiceNotes.length === 0 ? (
              <p
                className="type-body-medium prose-measure"
                style={{ margin: "var(--space-0)", color: "var(--color-on-surface-variant)" }}
              >
                Notes you record or type appear here newest first.
              </p>
            ) : (
              <ul className="hairline-list">
                {voiceNotes.map((note) => {
                  const detectedLang = detectIndicLang(note.transcript_raw, htmlLang);
                  return (
                    <li
                      key={note.id}
                      className="hairline-row"
                      style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}
                    >
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          alignItems: "center",
                          gap: "var(--space-2)",
                          color: "var(--color-on-surface-variant)",
                        }}
                      >
                        {note.input_kind === "audio" ? (
                          <Mic size={16} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <FileText size={16} strokeWidth={1.75} aria-hidden="true" />
                        )}
                        <span className="type-body-small">
                          {note.input_kind === "audio" ? "Voice note" : "Text note"}
                        </span>
                        <span className="type-body-small">
                          {formatDateTime(note.created_at)}
                        </span>
                        {note.stt_model ? (
                          <span className="mono-data type-body-small">
                            {note.stt_model}
                          </span>
                        ) : null}
                      </div>

                      <p
                        className="type-body-large prose-measure"
                        lang={detectedLang}
                        style={{ margin: "var(--space-0)" }}
                      >
                        {note.transcript_raw}
                      </p>

                      {note.moments.length > 0 ? (
                        <ul
                          style={{
                            margin: "var(--space-0)",
                            paddingLeft: "var(--space-5)",
                            display: "flex",
                            flexDirection: "column",
                            gap: "var(--space-1)",
                            color: "var(--color-on-surface-variant)",
                          }}
                        >
                          {note.moments.map((moment, idx) => (
                            <li
                              key={`${note.id}-m-${idx}`}
                              className="type-body-medium"
                              lang={detectIndicLang(moment, htmlLang)}
                            >
                              {moment}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        {/* Persistent tonal right rail: Call Card + AudioBar + Post-call Debrief */}
        <aside
          id="section-call-card"
          className="call-card-rail"
          aria-labelledby="call-card-heading"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-5)",
            minWidth: 0,
          }}
        >
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "var(--space-3)",
            }}
          >
            <h2
              id="call-card-heading"
              className="type-title-large"
              style={{ margin: "var(--space-0)" }}
            >
              {langName} call card
            </h2>
            <button
              type="button"
              className={callCard ? "m3-btn m3-btn-tonal" : "m3-btn m3-btn-primary"}
              onClick={handleGenerateCallCard}
              disabled={generatingCard}
              aria-busy={generatingCard}
            >
              {generatingCard ? (
                <>
                  <Loader2 size={20} strokeWidth={1.75} className="spinner" aria-hidden="true" />
                  <span>Generating...</span>
                </>
              ) : (
                <>
                  <RefreshCw size={20} strokeWidth={1.75} aria-hidden="true" />
                  <span>{callCard ? "Regenerate card" : "Generate call card"}</span>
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

          {!callCard ? (
            <p
              className="type-body-medium"
              style={{ margin: "var(--space-0)", color: "var(--color-on-surface-variant)" }}
            >
              Generate a calm {langName} call card from {profile.display_name}&apos;s open items and recent moments, then read it aloud before calling.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
              {callCard.openers.length > 0 ? (
                <div>
                  <h3
                    className="type-title-small"
                    style={{ margin: "var(--space-0)", marginBottom: "var(--space-2)" }}
                  >
                    Openers
                  </h3>
                  <ol className="hairline-list">
                    {callCard.openers.slice(0, 3).map((opener, idx) => {
                      const showEnSubtitle =
                        Boolean(opener.en) &&
                        opener.en.trim() !== opener.local.trim();
                      return (
                        <li
                          key={`opener-${idx}`}
                          className="hairline-row"
                          style={{
                            display: "flex",
                            alignItems: "flex-start",
                            gap: "var(--space-3)",
                          }}
                        >
                          <span
                            className="type-label-large tabular-nums"
                            style={{
                              color: "var(--color-primary)",
                              minWidth: "var(--space-5)",
                            }}
                          >
                            {idx + 1}.
                          </span>
                          <div
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              gap: "var(--space-1)",
                              minWidth: 0,
                            }}
                          >
                            <p
                              lang={isIndic ? htmlLang : undefined}
                              className="type-body-large"
                              style={{ margin: "var(--space-0)" }}
                            >
                              {opener.local}
                            </p>
                            {showEnSubtitle ? (
                              <p
                                className="type-body-medium"
                                style={{
                                  margin: "var(--space-0)",
                                  color: "var(--color-on-surface-variant)",
                                }}
                              >
                                {opener.en}
                              </p>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              ) : null}

              {/* Inline-editable spoken script */}
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                <label htmlFor={scriptLocalId} className="type-title-small">
                  Spoken script ({langName})
                </label>
                <textarea
                  id={scriptLocalId}
                  lang={isIndic ? htmlLang : undefined}
                  className="m3-input m3-textarea"
                  rows={5}
                  value={scriptDraft}
                  onChange={(e) => setScriptDraft(e.target.value)}
                  disabled={savingScript}
                />
                {scriptDirty ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                    <p
                      className="type-body-small"
                      style={{
                        margin: "var(--space-0)",
                        color: "var(--color-on-surface-variant)",
                      }}
                    >
                      Saving edits clears previous audio so playback matches your updated script.
                    </p>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
                      <button
                        type="button"
                        className="m3-btn m3-btn-primary"
                        onClick={handleSaveScript}
                        disabled={savingScript}
                        aria-busy={savingScript}
                      >
                        {savingScript ? "Saving..." : "Save script"}
                      </button>
                      <button
                        type="button"
                        className="m3-btn m3-btn-text"
                        onClick={() => setScriptDraft(callCard.script_local)}
                        disabled={savingScript}
                      >
                        Discard edits
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Speaker select + Read card aloud */}
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                  <label htmlFor={speakerSelectId} className="type-label-medium">
                    {langName} voice
                    {speakersLoading ? " (loading...)" : ""}
                  </label>
                  <select
                    id={speakerSelectId}
                    className="m3-input"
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
                    <p
                      className="type-body-small"
                      style={{
                        margin: "var(--space-0)",
                        display: "flex",
                        alignItems: "flex-start",
                        gap: "var(--space-2)",
                        color: "var(--color-warning)",
                      }}
                    >
                      <AlertTriangle
                        size={16}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        style={{ flexShrink: 0 }}
                      />
                      <span>
                        Using a fallback voice persona because native {langName} voices are not listed in this catalog yet.
                      </span>
                    </p>
                  ) : null}
                </div>

                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "var(--space-2)",
                  }}
                >
                  <button
                    type="button"
                    className="m3-btn m3-btn-primary"
                    onClick={handleReadAloud}
                    disabled={readingAloud || savingScript || speakersLoading}
                    aria-busy={readingAloud}
                  >
                    {readingAloud ? (
                      <>
                        <Loader2 size={20} strokeWidth={1.75} className="spinner" aria-hidden="true" />
                        <span>Preparing audio...</span>
                      </>
                    ) : (
                      <>
                        <Volume2 size={20} strokeWidth={1.75} aria-hidden="true" />
                        <span>Read card aloud</span>
                      </>
                    )}
                  </button>

                  <span
                    className="mono-data type-body-small"
                    style={{ color: "var(--color-on-surface-variant)" }}
                  >
                    {ttsModelLabel}
                  </span>
                </div>
              </div>

              {audioUrl ? (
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
              ) : null}
            </div>
          )}

          {/* Post-call debrief */}
          <section
            id="section-debrief"
            aria-labelledby="debrief-heading"
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-4)",
              paddingTop: "var(--space-6)",
              borderTop: "1px solid var(--color-outline-variant)",
            }}
          >
            <div>
              <h2
                id="debrief-heading"
                className="type-title-large"
                style={{ margin: "var(--space-0)", marginBottom: "var(--space-1)" }}
              >
                Post-call debrief
              </h2>
              <p
                className="type-body-medium"
                style={{ margin: "var(--space-0)", color: "var(--color-on-surface-variant)" }}
              >
                Share what came up on the call to close resolved items and save next follow-ups.
              </p>
            </div>

            <VoiceRecorder
              idleLabel="Record debrief"
              uploadLabel="Upload debrief"
              languageHint={languageHint}
              busy={debriefBusy}
              busyLabel="Saving debrief..."
              maxSeconds={30}
              onAudioReady={handleAudioDebriefReady}
            />

            <form
              onSubmit={handleSaveTextDebrief}
              style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                <label
                  htmlFor={debriefInputId}
                  className="type-label-medium"
                  style={{ color: "var(--color-on-surface-variant)" }}
                >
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
                />
              </div>

              <button
                type="submit"
                className="m3-btn m3-btn-tonal"
                disabled={debriefBusy || !debriefText.trim()}
                aria-busy={debriefBusy}
                style={{ alignSelf: "flex-start" }}
              >
                {debriefBusy ? "Saving debrief..." : "Save debrief"}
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

            {debriefs.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                <h3 className="type-title-small" style={{ margin: "var(--space-0)" }}>
                  Recent debriefs
                </h3>
                <ul className="hairline-list">
                  {debriefs.slice(0, 5).map((entry) => {
                    const showLocalSummary =
                      Boolean(entry.summary_local) &&
                      entry.summary_local?.trim() !== entry.summary_en.trim();
                    return (
                      <li
                        key={entry.id}
                        className="hairline-row"
                        style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}
                      >
                        <p
                          className="type-body-small"
                          style={{
                            margin: "var(--space-0)",
                            color: "var(--color-on-surface-variant)",
                          }}
                        >
                          {formatDateTime(entry.created_at)}
                        </p>
                        <p className="type-body-medium" style={{ margin: "var(--space-0)" }}>
                          {entry.summary_en}
                        </p>
                        {showLocalSummary ? (
                          <p
                            lang={isIndic ? htmlLang : undefined}
                            className="type-body-medium"
                            style={{
                              margin: "var(--space-0)",
                              color: "var(--color-on-surface-variant)",
                            }}
                          >
                            {entry.summary_local}
                          </p>
                        ) : null}
                        <p
                          className="type-body-small tabular-nums"
                          style={{
                            margin: "var(--space-0)",
                            color: "var(--color-on-surface-variant)",
                          }}
                        >
                          Resolved {entry.resolved_item_ids.length}, added{" "}
                          {entry.created_item_ids.length}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </section>
        </aside>
      </div>
    </div>
  );
}
