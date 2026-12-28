import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  AudioLines,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Loader2,
  Mic,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import {
  ApiError,
  applyRecordingDebrief,
  createCallRecording,
  deleteCallRecording,
  detectIndicLang,
  discardRecordingDebrief,
  getCallRecording,
  getOpenItems,
  listCallRecordings,
  loadSampleCallRecording,
  renameRecordingSpeakers,
  retryRecordingDebrief,
  toHtmlLang,
} from "../api";
import { Banner } from "../components/Banner";
import { getMemberSwatchIndex, MonogramAvatar } from "../components/Controls";
import { EmptyState } from "../components/UiExtras";
import type {
  CallRecording,
  CallRecordingDetail,
  CallRecordingStatus,
  FamilyProfile,
  ItemKind,
  LanguageInfo,
  OpenItem,
} from "../types";

interface CallsViewProps {
  activeProfile: FamilyProfile | null;
  profiles: FamilyProfile[];
  languages: LanguageInfo[];
  sharedAudioFile?: File | null;
  onConsumedSharedAudio?: () => void;
  onSelectProfile: (profileId: string) => void;
  onOpenFamily: () => void;
  onDataChanged: () => void;
}

const POLL_INTERVAL_MS = 4000;

const ITEM_KIND_LABELS: Record<ItemKind, string> = {
  follow_up: "Follow-up",
  share_update: "Share update",
  question: "Question",
  doc_check: "Doc check",
};

const STATUS_META: Record<
  CallRecordingStatus,
  {
    label: string;
    className: string;
    icon: typeof Clock;
    spin?: boolean;
  }
> = {
  uploaded: {
    label: "Uploaded",
    className: "calls-status-neutral",
    icon: Clock,
  },
  submitted: {
    label: "Submitted",
    className: "calls-status-cobalt",
    icon: Loader2,
    spin: true,
  },
  processing: {
    label: "Processing",
    className: "calls-status-marigold",
    icon: Loader2,
    spin: true,
  },
  completed: {
    label: "Completed",
    className: "calls-status-green",
    icon: CheckCircle2,
  },
  partially_completed: {
    label: "Partially completed",
    className: "calls-status-marigold",
    icon: AlertTriangle,
  },
  failed: {
    label: "Failed",
    className: "calls-status-vermilion",
    icon: AlertCircle,
  },
};

function isPollingStatus(status: CallRecordingStatus): boolean {
  return status === "submitted" || status === "processing";
}

function pickSupportedMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
    "audio/ogg",
  ];
  return candidates.find((mime) => MediaRecorder.isTypeSupported(mime));
}

function extensionForMime(mime: string): string {
  if (mime.includes("mp4")) return "m4a";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("wav")) return "wav";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  return "webm";
}

function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) {
    return "--:--";
  }
  const total = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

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

function defaultSpeakerLabel(rawId: string): string {
  const num = Number(rawId);
  if (Number.isInteger(num) && num >= 0) {
    return `Speaker ${num + 1}`;
  }
  return `Speaker ${rawId}`;
}

function speakerSwatchIndex(rawId: string, orderedIds: string[]): number {
  const idx = orderedIds.indexOf(rawId);
  if (idx >= 0) return getMemberSwatchIndex(idx);
  const parsed = Number(rawId);
  if (Number.isInteger(parsed) && parsed >= 0) {
    return getMemberSwatchIndex(parsed);
  }
  return 0;
}

function StatusBadge({ status }: { status: CallRecordingStatus }) {
  const meta = STATUS_META[status] ?? STATUS_META.uploaded;
  const Icon = meta.icon;
  return (
    <span className={`calls-status-badge ${meta.className}`}>
      <Icon
        size={16}
        strokeWidth={2.25}
        aria-hidden="true"
        className={meta.spin ? "spinner" : undefined}
      />
      <span>{meta.label}</span>
    </span>
  );
}

export function CallsView({
  activeProfile,
  profiles,
  languages,
  sharedAudioFile,
  onConsumedSharedAudio,
  onSelectProfile,
  onOpenFamily,
  onDataChanged,
}: CallsViewProps) {
  const consentCheckId = useId();
  const consentNoteId = useId();
  const deleteAudioCheckId = useId();
  const speakersHintId = useId();
  const summaryEnId = useId();
  const summaryLocalId = useId();
  const deleteModalTitleId = useId();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const isPausedRef = useRef(false);
  const discardOnStopRef = useRef(false);
  const pollTimerRef = useRef<number | null>(null);
  const deleteTriggerMapRef = useRef<Map<string, HTMLButtonElement | null>>(
    new Map()
  );
  const deleteModalPanelRef = useRef<HTMLDivElement>(null);
  const deleteCancelBtnRef = useRef<HTMLButtonElement>(null);
  const lastDeleteTriggerIdRef = useRef<string | null>(null);
  const deletingRef = useRef(false);
  const lastAnnouncedStatusRef = useRef<string>("");

  const langMap = useMemo(() => {
    const map = new Map<string, LanguageInfo>();
    for (const lang of languages) {
      map.set(lang.code, lang);
    }
    return map;
  }, [languages]);

  const activeProfileIndex = useMemo(() => {
    if (!activeProfile) return 0;
    const idx = profiles.findIndex((p) => p.id === activeProfile.id);
    return idx >= 0 ? idx : 0;
  }, [activeProfile, profiles]);

  const activeLang = activeProfile
    ? langMap.get(activeProfile.language_code)
    : undefined;
  const activeLangName =
    activeLang?.name || activeProfile?.language_name || "Local language";
  const activeHtmlLang = toHtmlLang(activeProfile?.language_code);
  const isIndicProfile = activeHtmlLang !== "en";

  // Shared audio from OS Web Share Target (staged locally — NEVER uploads without consent!)
  const [stagedSharedAudio, setStagedSharedAudio] = useState<File | null>(null);
  useEffect(() => {
    if (!sharedAudioFile) return;
    setStagedSharedAudio(sharedAudioFile);
    setCaptureNotice({
      tone: "info",
      text: `Shared audio ready: ${sharedAudioFile.name}. Confirm verbal consent below before transcribing.`,
    });
    onConsumedSharedAudio?.();
  }, [onConsumedSharedAudio, sharedAudioFile]);

  // Step 1: Consent gate state
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [consentNote, setConsentNote] = useState("");
  const [deleteAudioAfter, setDeleteAudioAfter] = useState(true);
  const [numSpeakersHint, setNumSpeakersHint] = useState(2);

  // Step 2: Live browser recording state
  const [isRecording, setIsRecording] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [captureNotice, setCaptureNotice] = useState<{
    tone: "error" | "success" | "info" | "warning";
    text: string;
  } | null>(null);

  // Step 3: Recordings list + selected detail + open items lookup
  const [recordings, setRecordings] = useState<CallRecording[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] =
    useState<CallRecordingDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [openItemsById, setOpenItemsById] = useState<Map<string, OpenItem>>(
    new Map()
  );
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  // Step 4: Speaker label rename state
  const [labelDrafts, setLabelDrafts] = useState<Record<string, string>>({});
  const [savingLabels, setSavingLabels] = useState(false);
  const [labelNotice, setLabelNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);
  const syncedLabelRecIdRef = useRef<string | null>(null);

  // Step 5: Draft auto-debrief review state
  const [summaryEnDraft, setSummaryEnDraft] = useState("");
  const [summaryLocalDraft, setSummaryLocalDraft] = useState("");
  const [selectedResolvedIds, setSelectedResolvedIds] = useState<string[]>([]);
  const [selectedNewItemIndices, setSelectedNewItemIndices] = useState<number[]>(
    []
  );
  const [selectedMemoryIndices, setSelectedMemoryIndices] = useState<number[]>(
    []
  );
  const [applyingDebrief, setApplyingDebrief] = useState(false);
  const [discardingDebrief, setDiscardingDebrief] = useState(false);
  const [retryingDebrief, setRetryingDebrief] = useState(false);
  const [debriefNotice, setDebriefNotice] = useState<{
    tone: "success" | "error" | "info";
    text: string;
  } | null>(null);
  const [lastAppliedStats, setLastAppliedStats] = useState<{
    resolvedCount: number;
    createdCount: number;
    memoriesCount: number;
  } | null>(null);
  const syncedDebriefKeyRef = useRef<string>("");

  // Delete confirmation modal state
  const [pendingDelete, setPendingDelete] = useState<CallRecording | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  deletingRef.current = deletingId !== null;

  const clearElapsedTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const cleanupMedia = useCallback(() => {
    clearElapsedTimer();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    mediaRecorderRef.current = null;
    chunksRef.current = [];
    isPausedRef.current = false;
  }, [clearElapsedTimer]);

  // Cleanup recording & polling timers on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      discardOnStopRef.current = true;
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        try {
          recorder.stop();
        } catch {
          // Ignore teardown errors
        }
      }
      cleanupMedia();
    };
  }, [cleanupMedia]);

  // Reset consent checkbox when switching active profile for explicit per-call confirmation
  const prevProfileIdRef = useRef<string | null>(activeProfile?.id ?? null);
  useEffect(() => {
    const nextId = activeProfile?.id ?? null;
    if (prevProfileIdRef.current !== nextId) {
      prevProfileIdRef.current = nextId;
      setConsentConfirmed(false);
      setConsentNote("");
      setCaptureNotice(null);
      setLabelNotice(null);
      setDebriefNotice(null);
      setLastAppliedStats(null);
      setSelectedId(null);
      setSelectedDetail(null);
      syncedLabelRecIdRef.current = null;
      syncedDebriefKeyRef.current = "";
    }
  }, [activeProfile?.id]);

  // Load recordings + open items for active profile
  const loadProfileData = useCallback(
    async (profileId: string, preferredSelectId?: string | null) => {
      setListLoading(true);
      setListError(null);
      try {
        const [recList, items] = await Promise.all([
          listCallRecordings(profileId),
          getOpenItems(profileId).catch(() => [] as OpenItem[]),
        ]);
        if (!mountedRef.current) return;
        setRecordings(recList);
        const itemMap = new Map<string, OpenItem>();
        for (const item of items) {
          itemMap.set(item.id, item);
        }
        setOpenItemsById(itemMap);
        setSelectedId((prev) => {
          if (
            preferredSelectId &&
            recList.some((r) => r.id === preferredSelectId)
          ) {
            return preferredSelectId;
          }
          if (prev && recList.some((r) => r.id === prev)) {
            return prev;
          }
          return recList[0]?.id ?? null;
        });
      } catch (err) {
        if (!mountedRef.current) return;
        setListError(
          err instanceof ApiError
            ? err.message
            : "Could not load call recordings. Retry in a moment."
        );
      } finally {
        if (mountedRef.current) setListLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!activeProfile?.id) {
      setRecordings([]);
      setSelectedId(null);
      setSelectedDetail(null);
      setOpenItemsById(new Map());
      return;
    }
    loadProfileData(activeProfile.id);
  }, [activeProfile?.id, loadProfileData]);

  // Fetch selected recording detail
  const fetchDetail = useCallback(
    async (recordingId: string, quiet = false) => {
      if (!quiet) {
        setDetailLoading(true);
        setDetailError(null);
      }
      try {
        const detail = await getCallRecording(recordingId);
        if (!mountedRef.current) return;
        setSelectedDetail(detail);
        setRecordings((prev) =>
          prev.map((row) =>
            row.id === detail.id
              ? {
                  ...row,
                  job_status: detail.job_status,
                  duration_sec: detail.duration_sec,
                  audio_deleted: detail.audio_deleted,
                  audio_deleted_at: detail.audio_deleted_at,
                  speaker_labels: detail.speaker_labels,
                  segment_count: detail.segment_count,
                  speaker_count: detail.speaker_count,
                  debrief_id: detail.debrief_id,
                  debrief_status: detail.debrief_status,
                  debrief_error: detail.debrief_error,
                  error_message: detail.error_message,
                  completed_at: detail.completed_at,
                }
              : row
          )
        );
        const announceKey = `${detail.id}:${detail.job_status}:${detail.debrief?.status ?? ""}`;
        if (lastAnnouncedStatusRef.current !== announceKey) {
          lastAnnouncedStatusRef.current = announceKey;
          const label = STATUS_META[detail.job_status]?.label ?? detail.job_status;
          setLiveAnnouncement(
            detail.debrief?.status === "draft"
              ? `Recording ${label}. Draft debrief ready for review.`
              : `Recording status: ${label}.`
          );
          if (
            detail.job_status === "completed" ||
            detail.job_status === "partially_completed"
          ) {
            onDataChanged();
          }
        }
      } catch (err) {
        if (!mountedRef.current) return;
        if (!quiet) {
          setDetailError(
            err instanceof ApiError
              ? err.message
              : "Could not load recording details."
          );
        }
      } finally {
        if (mountedRef.current && !quiet) {
          setDetailLoading(false);
        }
      }
    },
    [onDataChanged]
  );

  useEffect(() => {
    if (!selectedId) {
      setSelectedDetail(null);
      setDetailError(null);
      return;
    }
    setLabelNotice(null);
    setDebriefNotice(null);
    setLastAppliedStats(null);
    fetchDetail(selectedId, false);
  }, [selectedId, fetchDetail]);

  // Poll every 4s (>=3s limit) via setTimeout cleanup while selected recording is submitted/processing
  useEffect(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (!selectedDetail || !isPollingStatus(selectedDetail.job_status)) {
      return;
    }
    const targetId = selectedDetail.id;
    pollTimerRef.current = window.setTimeout(() => {
      fetchDetail(targetId, true);
    }, POLL_INTERVAL_MS);

    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [selectedDetail, fetchDetail]);

  // Unique speaker IDs present in selected recording
  const speakerIds = useMemo(() => {
    if (!selectedDetail) return [];
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const seg of selectedDetail.segments) {
      const id = seg.speaker_raw_id || "0";
      if (!seen.has(id)) {
        seen.add(id);
        ordered.push(id);
      }
    }
    for (const key of Object.keys(selectedDetail.speaker_labels)) {
      if (!seen.has(key)) {
        seen.add(key);
        ordered.push(key);
      }
    }
    return ordered;
  }, [selectedDetail]);

  // Initialize speaker label editor drafts when recording changes or new speakers appear
  useEffect(() => {
    if (!selectedDetail) {
      syncedLabelRecIdRef.current = null;
      setLabelDrafts({});
      return;
    }
    const isNewRecording = syncedLabelRecIdRef.current !== selectedDetail.id;
    if (isNewRecording) {
      syncedLabelRecIdRef.current = selectedDetail.id;
      const next: Record<string, string> = {};
      for (const id of speakerIds) {
        next[id] = selectedDetail.speaker_labels[id] || defaultSpeakerLabel(id);
      }
      setLabelDrafts(next);
      return;
    }
    setLabelDrafts((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of speakerIds) {
        if (next[id] === undefined) {
          next[id] =
            selectedDetail.speaker_labels[id] || defaultSpeakerLabel(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [selectedDetail, speakerIds]);

  // Initialize draft debrief editor state only when debrief ID or status changes
  useEffect(() => {
    const debrief = selectedDetail?.debrief ?? null;
    if (!debrief) {
      syncedDebriefKeyRef.current = "";
      return;
    }
    const key = `${debrief.id}:${debrief.status}`;
    if (syncedDebriefKeyRef.current === key) return;
    syncedDebriefKeyRef.current = key;
    setSummaryEnDraft(debrief.summary_en);
    setSummaryLocalDraft(debrief.summary_local ?? debrief.summary_te ?? "");
    setSelectedResolvedIds([...debrief.resolved_item_ids]);
    setSelectedNewItemIndices(debrief.new_items.map((_, idx) => idx));
    setSelectedMemoryIndices(debrief.new_memories.map((_, idx) => idx));
  }, [selectedDetail?.debrief]);

  // Accessible delete confirmation modal focus trap & Escape handler
  useEffect(() => {
    if (!pendingDelete) return;
    const triggerId = pendingDelete.id;
    lastDeleteTriggerIdRef.current = triggerId;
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
      const triggerEl = lastDeleteTriggerIdRef.current
        ? deleteTriggerMapRef.current.get(lastDeleteTriggerIdRef.current)
        : null;
      if (triggerEl && document.body.contains(triggerEl)) {
        triggerEl.focus();
      }
    };
  }, [pendingDelete]);

  // Submit audio file/blob to POST /api/call-recordings
  const submitRecordingAudio = useCallback(
    async (audioBlob: Blob, filename: string, durationHintSec?: number) => {
      if (!activeProfile) return;
      if (!consentConfirmed) {
        setCaptureNotice({
          tone: "error",
          text: "Confirm verbal participant consent before submitting a recording.",
        });
        return;
      }
      setUploading(true);
      setCaptureNotice(null);
      try {
        const form = new FormData();
        form.append("audio", audioBlob, filename);
        form.append("profile_id", activeProfile.id);
        form.append("consent_confirmed", "true");
        form.append("consent_note", consentNote.trim());
        form.append("delete_audio_after", deleteAudioAfter ? "true" : "false");
        form.append("num_speakers_hint", String(numSpeakersHint));
        if (
          durationHintSec !== undefined &&
          Number.isFinite(durationHintSec) &&
          durationHintSec > 0
        ) {
          form.append("duration_sec", String(Math.round(durationHintSec)));
        }
        const created = await createCallRecording(form);
        if (!mountedRef.current) return;
        setRecordings((prev) => [
          created,
          ...prev.filter((row) => row.id !== created.id),
        ]);
        setSelectedId(created.id);
        setSelectedDetail(created);
        setCaptureNotice({
          tone: "success",
          text: "Recording uploaded for speaker-separated transcription. Polling status every 4s.",
        });
        setLiveAnnouncement("Recording uploaded. Transcription submitted.");
        onDataChanged();
      } catch (err) {
        if (!mountedRef.current) return;
        setCaptureNotice({
          tone: "error",
          text:
            err instanceof ApiError
              ? err.message
              : "Could not upload call recording. Retry.",
        });
        if (err instanceof ApiError && err.status === 502 && activeProfile) {
          listCallRecordings(activeProfile.id)
            .then((recList) => {
              if (mountedRef.current) setRecordings(recList);
            })
            .catch(() => {});
        }
      } finally {
        if (mountedRef.current) setUploading(false);
      }
    },
    [
      activeProfile,
      consentConfirmed,
      consentNote,
      deleteAudioAfter,
      numSpeakersHint,
      onDataChanged,
    ]
  );

  const handleLoadSampleCall = useCallback(async () => {
    if (!activeProfile || !consentConfirmed || isRecording || uploading) return;
    setUploading(true);
    setCaptureNotice({
      tone: "info",
      text: "Submitting synthetic 2-speaker sample call for diarization...",
    });
    try {
      const created = await loadSampleCallRecording("two_speaker_en", {
        profileId: activeProfile.id,
        consentConfirmed: true,
        deleteAudioAfter,
        consentNote: consentNote.trim() || "Synthetic sample call",
      });
      if (!mountedRef.current) return;
      setRecordings((prev) => [
        created,
        ...prev.filter((row) => row.id !== created.id),
      ]);
      setSelectedId(created.id);
      setSelectedDetail(created);
      setCaptureNotice({
        tone: "success",
        text: "Synthetic sample call submitted for speaker-separated transcription. Polling status every 4s.",
      });
      setLiveAnnouncement("Synthetic sample call submitted.");
      onDataChanged();
    } catch (err) {
      if (!mountedRef.current) return;
      setCaptureNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not load sample call recording. Retry.",
      });
    } finally {
      if (mountedRef.current) setUploading(false);
    }
  }, [activeProfile, consentConfirmed, consentNote, deleteAudioAfter, onDataChanged, isRecording, uploading]);

  // Step 2: Start local browser recording
  const handleStartRecording = async () => {
    if (!activeProfile || !consentConfirmed || isRecording || uploading) return;
    setCaptureNotice(null);

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setCaptureNotice({
        tone: "error",
        text: "Browser recording is unavailable here. Use Upload call audio instead.",
      });
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const mimeType = pickSupportedMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      discardOnStopRef.current = false;
      isPausedRef.current = false;

      let recordedSeconds = 0;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const shouldDiscard = discardOnStopRef.current;
        const finalMime = recorder.mimeType || mimeType || "audio/webm";
        const blob = new Blob(chunksRef.current, { type: finalMime });
        cleanupMedia();
        if (!mountedRef.current) return;
        setIsRecording(false);
        setIsPaused(false);
        if (shouldDiscard) return;
        if (blob.size === 0) {
          setCaptureNotice({
            tone: "error",
            text: "No audio was captured. Check your microphone and try again.",
          });
          return;
        }
        const ext = extensionForMime(finalMime);
        submitRecordingAudio(blob, `call-${Date.now()}.${ext}`, recordedSeconds);
      };

      recorder.onerror = () => {
        cleanupMedia();
        if (!mountedRef.current) return;
        setIsRecording(false);
        setIsPaused(false);
        setCaptureNotice({
          tone: "error",
          text: "Recording stopped unexpectedly. Retry or use Upload call audio.",
        });
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
      setIsPaused(false);
      setElapsedSec(0);
      setLiveAnnouncement(`Recording started for ${activeProfile.display_name}.`);

      timerRef.current = window.setInterval(() => {
        if (!isPausedRef.current) {
          recordedSeconds += 1;
          setElapsedSec(recordedSeconds);
        }
      }, 1000);
    } catch (err) {
      cleanupMedia();
      setIsRecording(false);
      setIsPaused(false);
      const name = err instanceof DOMException ? err.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        setCaptureNotice({
          tone: "error",
          text: "Microphone permission was denied. Allow microphone access in your browser settings, or use Upload call audio.",
        });
      } else if (name === "NotFoundError") {
        setCaptureNotice({
          tone: "error",
          text: "No microphone was detected on this device. Connect a microphone or use Upload call audio.",
        });
      } else {
        setCaptureNotice({
          tone: "error",
          text: "Could not start microphone recording. Try again or upload a call audio file.",
        });
      }
    }
  };

  const handleTogglePause = () => {
    const recorder = mediaRecorderRef.current;
    if (!recorder) return;
    if (recorder.state === "recording" && typeof recorder.pause === "function") {
      recorder.pause();
      isPausedRef.current = true;
      setIsPaused(true);
      setLiveAnnouncement("Recording paused.");
    } else if (
      recorder.state === "paused" &&
      typeof recorder.resume === "function"
    ) {
      recorder.resume();
      isPausedRef.current = false;
      setIsPaused(false);
      setLiveAnnouncement("Recording resumed.");
    }
  };

  const handleStopAndTranscribe = () => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === "inactive") return;
    clearElapsedTimer();
    setLiveAnnouncement("Stopping recording and uploading for transcription.");
    recorder.stop();
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size === 0) {
      setCaptureNotice({
        tone: "error",
        text: "Selected audio file is empty. Choose a valid audio recording.",
      });
      return;
    }
    submitRecordingAudio(file, file.name);
  };

  // Step 4: Save custom speaker labels
  const handleSaveLabels = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedDetail || savingLabels) return;
    const cleaned: Record<string, string> = {};
    for (const id of speakerIds) {
      const value = (labelDrafts[id] ?? "").trim();
      if (!value) {
        setLabelNotice({
          tone: "error",
          text: "Each speaker label must have at least 1 character.",
        });
        return;
      }
      cleaned[id] = value.slice(0, 40);
    }
    setSavingLabels(true);
    setLabelNotice(null);
    try {
      const updated = await renameRecordingSpeakers(selectedDetail.id, cleaned);
      if (!mountedRef.current) return;
      setSelectedDetail((prev) =>
        prev ? { ...prev, speaker_labels: updated.speaker_labels } : prev
      );
      setRecordings((prev) =>
        prev.map((row) =>
          row.id === updated.id
            ? { ...row, speaker_labels: updated.speaker_labels }
            : row
        )
      );
      setLabelNotice({ tone: "success", text: "Speaker labels saved." });
    } catch (err) {
      if (!mountedRef.current) return;
      setLabelNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not save speaker labels.",
      });
    } finally {
      if (mountedRef.current) setSavingLabels(false);
    }
  };

  // Step 5: Apply, discard, or retry draft debrief
  const handleApplyDebrief = async () => {
    if (!selectedDetail?.debrief || applyingDebrief) return;
    const debrief = selectedDetail.debrief;
    setApplyingDebrief(true);
    setDebriefNotice(null);
    try {
      const payload = {
        summary_en: summaryEnDraft.trim(),
        summary_local: summaryLocalDraft.trim() || null,
        resolved_item_ids: selectedResolvedIds,
        new_items: debrief.new_items.filter((_, idx) =>
          selectedNewItemIndices.includes(idx)
        ),
        new_memories: debrief.new_memories.filter((_, idx) =>
          selectedMemoryIndices.includes(idx)
        ),
      };
      const result = await applyRecordingDebrief(selectedDetail.id, payload);
      if (!mountedRef.current) return;
      syncedDebriefKeyRef.current = `${result.debrief.id}:${result.debrief.status}`;
      setSelectedDetail((prev) =>
        prev
          ? {
              ...prev,
              debrief: result.debrief,
              debrief_status: result.debrief.status,
            }
          : prev
      );
      setRecordings((prev) =>
        prev.map((row) =>
          row.id === selectedDetail.id
            ? { ...row, debrief_status: result.debrief.status }
            : row
        )
      );
      setLastAppliedStats({
        resolvedCount: result.resolved_item_ids.length,
        createdCount: result.created_items.length,
        memoriesCount: result.added_memories.length,
      });
      setDebriefNotice({
        tone: "success",
        text: result.already_applied
          ? "This debrief was already applied."
          : "Debrief applied to open items and family memory.",
      });
      if (activeProfile?.id) {
        getOpenItems(activeProfile.id)
          .then((items) => {
            if (!mountedRef.current) return;
            const map = new Map<string, OpenItem>();
            for (const item of items) map.set(item.id, item);
            setOpenItemsById(map);
          })
          .catch(() => {});
      }
      onDataChanged();
    } catch (err) {
      if (!mountedRef.current) return;
      setDebriefNotice({
        tone: "error",
        text:
          err instanceof ApiError ? err.message : "Could not apply debrief.",
      });
    } finally {
      if (mountedRef.current) setApplyingDebrief(false);
    }
  };

  const handleDiscardDebrief = async () => {
    if (!selectedDetail?.debrief || discardingDebrief) return;
    setDiscardingDebrief(true);
    setDebriefNotice(null);
    try {
      await discardRecordingDebrief(selectedDetail.id);
      if (!mountedRef.current) return;
      syncedDebriefKeyRef.current = "";
      setSelectedDetail((prev) =>
        prev ? { ...prev, debrief: null, debrief_status: "discarded" } : prev
      );
      setRecordings((prev) =>
        prev.map((row) =>
          row.id === selectedDetail.id
            ? { ...row, debrief_status: "discarded" }
            : row
        )
      );
      setDebriefNotice({
        tone: "info",
        text: "Draft debrief discarded. The transcript remains saved.",
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setDebriefNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not discard draft debrief.",
      });
    } finally {
      if (mountedRef.current) setDiscardingDebrief(false);
    }
  };

  const handleRetryDebrief = async () => {
    if (!selectedDetail || retryingDebrief) return;
    setRetryingDebrief(true);
    setDebriefNotice(null);
    try {
      const debrief = await retryRecordingDebrief(selectedDetail.id);
      if (!mountedRef.current) return;
      if (debrief) {
        setSelectedDetail((prev) =>
          prev
            ? {
                ...prev,
                debrief,
                debrief_status: debrief.status,
                debrief_error: null,
              }
            : prev
        );
        setRecordings((prev) =>
          prev.map((row) =>
            row.id === selectedDetail.id
              ? { ...row, debrief_status: debrief.status, debrief_error: null }
              : row
          )
        );
        setDebriefNotice({
          tone: "success",
          text: "Draft debrief generated. Review before applying.",
        });
      }
      onDataChanged();
    } catch (err) {
      if (!mountedRef.current) return;
      setDebriefNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not retry debrief generation.",
      });
    } finally {
      if (mountedRef.current) setRetryingDebrief(false);
    }
  };

  // Delete recording handler (via accessible confirmation modal)
  const handleConfirmDelete = async () => {
    if (!pendingDelete || deletingId) return;
    const targetId = pendingDelete.id;
    setDeletingId(targetId);
    setDeleteError(null);
    try {
      await deleteCallRecording(targetId);
      if (!mountedRef.current) return;
      const remaining = recordings.filter((row) => row.id !== targetId);
      setRecordings(remaining);
      if (selectedId === targetId) {
        const nextId = remaining[0]?.id ?? null;
        setSelectedId(nextId);
        if (!nextId) setSelectedDetail(null);
      }
      setPendingDelete(null);
      setLiveAnnouncement("Recording deleted.");
    } catch (err) {
      if (!mountedRef.current) return;
      setDeleteError(
        err instanceof ApiError ? err.message : "Could not delete recording."
      );
    } finally {
      if (mountedRef.current) setDeletingId(null);
    }
  };

  if (!activeProfile) {
    return (
      <section className="stack-4 app-status-measure">
        <h1 className="type-headline-large m0">Consented calls</h1>
        <Banner tone="info" title="No family profiles yet">
          Add a family member first so consented call recordings and draft debriefs stay organized per person.
        </Banner>
        <button
          type="button"
          className="pb-btn pb-btn-cobalt app-align-start"
          onClick={onOpenFamily}
        >
          <Plus size={20} strokeWidth={2.25} aria-hidden="true" />
          <span>Add family member</span>
        </button>
      </section>
    );
  }

  const gateLocked = !consentConfirmed || isRecording || uploading;
  const currentDebrief = selectedDetail?.debrief ?? null;
  const canShowDebriefSection =
    selectedDetail &&
    (selectedDetail.job_status === "completed" ||
      selectedDetail.job_status === "partially_completed" ||
      Boolean(currentDebrief) ||
      Boolean(selectedDetail.debrief_error));

  return (
    <div className="stack-6 calls-view">
      <div className="sr-only" role="status" aria-live="polite">
        {liveAnnouncement}
      </div>

      {/* Page heading + Profile Selector Strip */}
      <section className="calls-top-bar" aria-label="Calls profile context">
        <div className="calls-title-block">
          <h1 className="type-headline-large m0">Consented calls</h1>
          <p className="type-body-medium m0 muted prose-measure">
            Record or upload a consented call for speaker-separated transcription and a draft debrief you review before saving.
          </p>
        </div>

        <div
          className="calls-profile-strip mobile-chip-strip"
          aria-label="Active family member"
        >
          {profiles.length > 1 ? (
            profiles.map((member, index) => {
              const selected = member.id === activeProfile.id;
              const memberLang = langMap.get(member.language_code);
              const memberLangName =
                memberLang?.name || member.language_name || member.language_code;
              return (
                <button
                  key={member.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={isRecording}
                  onClick={() => onSelectProfile(member.id)}
                  className={`pb-profile-tab member-swatch-${getMemberSwatchIndex(index)}`}
                >
                  <MonogramAvatar
                    name={member.display_name}
                    colorIndex={index}
                    size="sm"
                  />
                  <span>{member.display_name}</span>
                  <span className="pb-profile-tab-lang">{memberLangName}</span>
                </button>
              );
            })
          ) : (
            <div
              className={`calls-single-profile member-swatch-${getMemberSwatchIndex(activeProfileIndex)}`}
            >
              <MonogramAvatar
                name={activeProfile.display_name}
                colorIndex={activeProfileIndex}
                size="sm"
              />
              <span className="type-label-large">
                {activeProfile.display_name}
              </span>
              <span className="type-body-small">{activeLangName}</span>
            </div>
          )}

          {activeProfile.is_sample || selectedDetail?.is_sample ? (
            <span className="calls-status-badge calls-status-marigold">
              <AlertTriangle size={16} strokeWidth={2.25} aria-hidden="true" />
              <span>Sample data</span>
            </span>
          ) : null}
        </div>
      </section>

      {/* Step 2 — Active Local Recording Banner (Vermilion, static dot, zero Rani Pink) */}
      {isRecording ? (
        <section
          className="calls-recording-banner"
          role="region"
          aria-label="Active recording controls"
        >
          <div className="calls-recording-status">
            <Circle
              size={14}
              fill="currentColor"
              strokeWidth={0}
              aria-hidden="true"
              className="calls-recording-dot"
            />
            <span className="type-title-small">
              {isPaused
                ? `Recording paused: ${activeProfile.display_name}`
                : `Recording active: ${activeProfile.display_name}`}
            </span>
            <span className="mono-data calls-recording-timer" aria-label={`Elapsed time ${formatDuration(elapsedSec)}`}>
              {formatDuration(elapsedSec)}
            </span>
          </div>

          <div className="calls-recording-actions">
            <button
              type="button"
              className="pb-btn pb-btn-white"
              onClick={handleTogglePause}
            >
              {isPaused ? (
                <>
                  <Play size={18} strokeWidth={2.25} aria-hidden="true" />
                  <span>Resume</span>
                </>
              ) : (
                <>
                  <Pause size={18} strokeWidth={2.25} aria-hidden="true" />
                  <span>Pause</span>
                </>
              )}
            </button>
            <button
              type="button"
              className="pb-btn pb-btn-marigold"
              onClick={handleStopAndTranscribe}
            >
              <Square
                size={16}
                strokeWidth={2.25}
                fill="currentColor"
                aria-hidden="true"
              />
              <span>Stop &amp; transcribe</span>
            </button>
          </div>
        </section>
      ) : null}

      {/* Step 1 — Explicit Two-Party Consent Gate */}
      <section className="calls-card" aria-labelledby="calls-consent-heading">
        <div className="calls-card-header calls-card-header-ink">
          <div className="calls-header-title-row">
            <ShieldCheck size={22} strokeWidth={2.25} aria-hidden="true" />
            <h2 id="calls-consent-heading" className="type-headline-small m0">
              Two-party consent check
            </h2>
          </div>
        </div>

        <div className="calls-card-body stack-4">
          <p className="type-body-medium m0 calls-honest-note prose-measure">
            Browser recording captures local microphone or speakerphone audio only. No silent or phone-line interception.
          </p>

          {stagedSharedAudio ? (
            <Banner
              tone="warning"
              title="Shared recording staged"
              onDismiss={() => setStagedSharedAudio(null)}
            >
              <div className="stack-2">
                <span className="mono-data">{stagedSharedAudio.name}</span>
                <span>
                  Check two-party verbal consent below, then tap Upload shared audio to transcribe it for {activeProfile.display_name}.
                </span>
                <div className="calls-action-row">
                  <button
                    type="button"
                    className="pb-btn pb-btn-green"
                    disabled={gateLocked}
                    aria-busy={uploading}
                    onClick={async () => {
                      const fileToSend = stagedSharedAudio;
                      setStagedSharedAudio(null);
                      await submitRecordingAudio(fileToSend, fileToSend.name);
                    }}
                  >
                    <Upload size={18} strokeWidth={2.25} aria-hidden="true" />
                    <span>Upload shared audio</span>
                  </button>
                  <button
                    type="button"
                    className="pb-btn pb-btn-white"
                    disabled={uploading}
                    onClick={() => setStagedSharedAudio(null)}
                  >
                    <span>Dismiss</span>
                  </button>
                </div>
              </div>
            </Banner>
          ) : null}

          <label
            htmlFor={consentCheckId}
            className="calls-check-row calls-checkbox-hit"
          >
            <input
              id={consentCheckId}
              type="checkbox"
              className="calls-checkbox"
              checked={consentConfirmed}
              disabled={isRecording || uploading}
              onChange={(e) => setConsentConfirmed(e.target.checked)}
            />
            <span className="type-body-medium calls-check-text">
              I confirm every participant on this call has verbally consented to being recorded for personal notes.
            </span>
          </label>

          <div className="form-two-col">
            <div className="stack-2">
              <label htmlFor={consentNoteId} className="type-label-medium">
                Consent note (optional)
              </label>
              <input
                id={consentNoteId}
                type="text"
                className="m3-input"
                maxLength={160}
                value={consentNote}
                disabled={isRecording || uploading}
                placeholder="Asked Amma at start of call"
                onChange={(e) => setConsentNote(e.target.value)}
              />
            </div>

            <div className="stack-2">
              <label htmlFor={speakersHintId} className="type-label-medium">
                Expected speakers
              </label>
              <select
                id={speakersHintId}
                className="m3-input"
                value={numSpeakersHint}
                disabled={isRecording || uploading}
                onChange={(e) => setNumSpeakersHint(Number(e.target.value))}
              >
                {[1, 2, 3, 4, 5, 6].map((count) => (
                  <option key={count} value={count}>
                    {count === 1 ? "1 speaker" : `${count} speakers`}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label
            htmlFor={deleteAudioCheckId}
            className="calls-check-row calls-checkbox-hit"
          >
            <input
              id={deleteAudioCheckId}
              type="checkbox"
              className="calls-checkbox"
              checked={deleteAudioAfter}
              disabled={isRecording || uploading}
              onChange={(e) => setDeleteAudioAfter(e.target.checked)}
            />
            <span className="type-body-medium calls-check-text">
              Delete raw audio file after transcript is saved
            </span>
          </label>

          <div className="calls-action-row">
            <button
              type="button"
              className="pb-btn pb-btn-cobalt"
              disabled={gateLocked}
              aria-busy={uploading}
              onClick={handleStartRecording}
            >
              <Mic size={18} strokeWidth={2.25} aria-hidden="true" />
              <span>Start recording</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              aria-label="Upload call audio"
              onChange={handleFileChange}
              style={{ display: "none" }}
            />
            <button
              type="button"
              className="pb-btn pb-btn-white"
              disabled={gateLocked}
              aria-busy={uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              {uploading ? (
                <>
                  <Loader2
                    size={18}
                    strokeWidth={2.25}
                    className="spinner"
                    aria-hidden="true"
                  />
                  <span>Uploading...</span>
                </>
              ) : (
                <>
                  <Upload size={18} strokeWidth={2.25} aria-hidden="true" />
                  <span>Upload call audio</span>
                </>
              )}
            </button>
          </div>

          <div className="docs-sample-strip">
            <div className="row-wrap">
              <span className="docs-status-badge docs-status-marigold">
                <AlertTriangle size={16} strokeWidth={2.25} aria-hidden="true" />
                <span>Sample data</span>
              </span>
              <span className="type-body-small muted">
                Try a synthetic 2-speaker call (~28s) after confirming consent above:
              </span>
            </div>
            <div className="docs-action-row">
              <button
                type="button"
                className="pb-btn pb-btn-white"
                disabled={gateLocked}
                aria-busy={uploading}
                onClick={handleLoadSampleCall}
              >
                <AudioLines size={18} strokeWidth={2.25} aria-hidden="true" />
                <span>Try sample 2-speaker call</span>
              </button>
            </div>
          </div>

          {!consentConfirmed ? (
            <p className="type-body-small m0 muted">
              Check the verbal consent box above to unlock recording and upload.
            </p>
          ) : null}

          {captureNotice ? (
            <Banner
              tone={captureNotice.tone}
              onDismiss={() => setCaptureNotice(null)}
            >
              {captureNotice.text}
            </Banner>
          ) : null}
        </div>
      </section>

      {/* Main Split: Past Recordings List + Transcript & Draft Debrief */}
      <div className="calls-workspace-grid">
        {/* Step 3 — Past Consented Recordings List */}
        <section
          className="calls-card"
          aria-labelledby="calls-history-heading"
        >
          <div className="calls-card-header calls-card-header-surface">
            <div className="calls-header-title-row">
              <AudioLines size={22} strokeWidth={2.25} aria-hidden="true" />
              <h2 id="calls-history-heading" className="type-headline-small m0">
                Past recordings
              </h2>
            </div>
            <button
              type="button"
              className="pb-btn pb-btn-white"
              disabled={listLoading}
              aria-label="Refresh recordings list"
              onClick={() => loadProfileData(activeProfile.id, selectedId)}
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

          <div className="calls-card-body">
            {listError ? (
              <Banner tone="error" onDismiss={() => setListError(null)}>
                {listError}
              </Banner>
            ) : null}

            {listLoading && recordings.length === 0 ? (
              <div className="stack-4" aria-busy="true" aria-label="Loading recordings">
                <div className="skeleton-line" />
                <div className="skeleton-line" />
                <div className="skeleton-line skeleton-line-sm" />
              </div>
            ) : recordings.length === 0 ? (
              <EmptyState
                title="No call recordings yet"
                description={`Complete the consent check above to record or upload a call for ${activeProfile.display_name}.`}
              />
            ) : (
              <ul className="hairline-list">
                {recordings.map((rec) => {
                  const selected = rec.id === selectedId;
                  const speakerCount =
                    rec.speaker_count ||
                    Object.keys(rec.speaker_labels).length ||
                    rec.num_speakers_hint ||
                    0;
                  return (
                    <li
                      key={rec.id}
                      className={`calls-recording-row${selected ? " calls-recording-row-selected" : ""}`}
                    >
                      <button
                        type="button"
                        className="calls-recording-select"
                        aria-current={selected ? "true" : undefined}
                        onClick={() => setSelectedId(rec.id)}
                      >
                        <div className="calls-recording-meta-top">
                          <StatusBadge status={rec.job_status} />
                          {rec.is_sample ? (
                            <span className="calls-status-badge calls-status-marigold">
                              Sample data
                            </span>
                          ) : null}
                          {rec.audio_deleted ? (
                            <span className="calls-status-badge calls-status-green">
                              <ShieldCheck
                                size={16}
                                strokeWidth={2.25}
                                aria-hidden="true"
                              />
                              <span>Audio deleted</span>
                            </span>
                          ) : null}
                        </div>

                        <div className="calls-recording-meta-bottom">
                          <span className="type-label-medium">
                            {formatDateTime(rec.created_at)}
                          </span>
                          <span className="mono-data type-body-small muted">
                            {formatDuration(rec.duration_sec)}
                          </span>
                          {speakerCount > 0 ? (
                            <span className="type-body-small muted">
                              {speakerCount}{" "}
                              {speakerCount === 1 ? "speaker" : "speakers"}
                            </span>
                          ) : null}
                          {rec.debrief_status === "applied" ? (
                            <span className="type-body-small calls-inline-saved">
                              Debrief applied
                            </span>
                          ) : rec.debrief_status === "draft" ? (
                            <span className="type-body-small calls-inline-accent">
                              Draft ready
                            </span>
                          ) : null}
                        </div>
                      </button>

                      <button
                        ref={(el) => {
                          deleteTriggerMapRef.current.set(rec.id, el);
                        }}
                        type="button"
                        className="pb-btn pb-btn-white calls-delete-btn"
                        aria-label={`Delete recording from ${formatDateTime(rec.created_at)}`}
                        onClick={() => {
                          setDeleteError(null);
                          setPendingDelete(rec);
                        }}
                      >
                        <Trash2 size={18} strokeWidth={2.25} aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        {/* Right / Detail Column: Step 4 Transcript + Step 5 Draft Auto-Debrief */}
        <div className="stack-6">
          {detailLoading && !selectedDetail ? (
            <div
              className="skeleton-block skeleton-card"
              aria-busy="true"
              aria-label="Loading transcript"
            />
          ) : detailError ? (
            <Banner tone="error" title="Could not load recording">
              {detailError}
            </Banner>
          ) : !selectedDetail ? (
            <section className="calls-card">
              <div className="calls-card-body stack-2">
                <h2 className="type-headline-small m0">
                  Transcript &amp; debrief
                </h2>
                <p className="type-body-medium m0 muted prose-measure">
                  Select a recording from the list or upload a consented call to inspect its speaker-separated transcript and draft debrief.
                </p>
              </div>
            </section>
          ) : (
            <>
              {/* Step 4 — Speaker-Separated Transcript + Inline Rename */}
              <section
                className="calls-card"
                aria-labelledby="calls-transcript-heading"
              >
                <div className="calls-card-header calls-card-header-cobalt">
                  <div className="stack-2">
                    <h2
                      id="calls-transcript-heading"
                      className="type-headline-small m0"
                    >
                      {activeProfile.display_name} transcript
                    </h2>
                    <div className="calls-cobalt-meta">
                      <span className="type-body-small">{activeLangName}</span>
                      <span className="mono-data type-body-small">
                        {formatDuration(selectedDetail.duration_sec)}
                      </span>
                      <span className="mono-data calls-cobalt-tag">
                        {selectedDetail.stt_model || "saaras:v4"} batch diarization
                      </span>
                      {selectedDetail.audio_deleted ? (
                        <span className="calls-cobalt-tag">
                          <ShieldCheck
                            size={16}
                            strokeWidth={2.25}
                            aria-hidden="true"
                          />
                          <span>Audio deleted</span>
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <StatusBadge status={selectedDetail.job_status} />
                </div>

                <div className="calls-card-body stack-6">
                  {/* Consent provenance stamp */}
                  <div className="calls-provenance-row">
                    <span className="type-body-small muted">
                      Consent confirmed {formatDateTime(selectedDetail.consent_confirmed_at)}
                      {selectedDetail.consent_note
                        ? ` - ${selectedDetail.consent_note}`
                        : ""}
                    </span>
                    {selectedDetail.is_sample ? (
                      <span className="calls-status-badge calls-status-marigold">
                        Sample data
                      </span>
                    ) : null}
                  </div>

                  {selectedDetail.error_message ? (
                    <Banner tone="error" title="Transcription error">
                      {selectedDetail.error_message}
                    </Banner>
                  ) : null}

                  {selectedDetail.poll_error ? (
                    <Banner tone="warning" title="Status check delayed">
                      {selectedDetail.poll_error}
                    </Banner>
                  ) : null}

                  {isPollingStatus(selectedDetail.job_status) ? (
                    <Banner tone="info" title="Transcribing and separating speakers">
                      Checking job status automatically every 4 seconds. You can stay on this page while batch diarization completes.
                    </Banner>
                  ) : null}

                  {/* Inline Speaker Label Editor */}
                  {speakerIds.length > 0 ? (
                    <form
                      className="calls-speaker-editor"
                      onSubmit={handleSaveLabels}
                      aria-label="Rename speakers"
                    >
                      <div className="calls-speaker-fields">
                        {speakerIds.map((rawId) => {
                          const swatch = speakerSwatchIndex(rawId, speakerIds);
                          const inputId = `speaker-label-${selectedDetail.id}-${rawId}`;
                          return (
                            <div key={rawId} className="stack-2">
                              <label
                                htmlFor={inputId}
                                className="type-label-medium calls-speaker-input-label"
                              >
                                <span
                                  aria-hidden="true"
                                  className={`calls-speaker-swatch member-swatch-${swatch}`}
                                />
                                <span>
                                  Speaker <span className="mono-data">{rawId}</span>
                                </span>
                              </label>
                              <input
                                id={inputId}
                                type="text"
                                className="m3-input"
                                maxLength={40}
                                value={labelDrafts[rawId] ?? ""}
                                placeholder={rawId === "0" ? "Me" : activeProfile.display_name}
                                onChange={(e) =>
                                  setLabelDrafts((prev) => ({
                                    ...prev,
                                    [rawId]: e.target.value,
                                  }))
                                }
                              />
                            </div>
                          );
                        })}
                      </div>

                      <div className="calls-action-row">
                        <button
                          type="submit"
                          className="pb-btn pb-btn-marigold"
                          disabled={savingLabels}
                          aria-busy={savingLabels}
                        >
                          {savingLabels ? (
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
                              <Check
                                size={18}
                                strokeWidth={2.25}
                                aria-hidden="true"
                              />
                              <span>Save labels</span>
                            </>
                          )}
                        </button>
                      </div>

                      {labelNotice ? (
                        <Banner
                          tone={labelNotice.tone}
                          onDismiss={() => setLabelNotice(null)}
                        >
                          {labelNotice.text}
                        </Banner>
                      ) : null}
                    </form>
                  ) : null}

                  {/* Speaker-separated conversation stream */}
                  {selectedDetail.segments.length > 0 ? (
                    <ol className="calls-transcript-list">
                      {selectedDetail.segments.map((seg) => {
                        const rawId = seg.speaker_raw_id || "0";
                        const displayName =
                          selectedDetail.speaker_labels[rawId] ||
                          labelDrafts[rawId] ||
                          defaultSpeakerLabel(rawId);
                        const swatch = speakerSwatchIndex(rawId, speakerIds);
                        const segLang =
                          detectIndicLang(seg.text, activeHtmlLang) ??
                          activeHtmlLang;
                        const timeRange =
                          seg.start_sec !== null && seg.end_sec !== null
                            ? `${formatDuration(seg.start_sec)} - ${formatDuration(seg.end_sec)}`
                            : seg.start_sec !== null
                              ? formatDuration(seg.start_sec)
                              : "";
                        return (
                          <li
                            key={seg.id || `${seg.segment_index}-${rawId}`}
                            className={`calls-segment-row member-swatch-${swatch}`}
                          >
                            <div className="calls-segment-head">
                              <span className="calls-segment-speaker">
                                {displayName}
                              </span>
                              {timeRange ? (
                                <span className="mono-data type-body-small muted">
                                  {timeRange}
                                </span>
                              ) : null}
                            </div>
                            <p
                              lang={segLang}
                              className="type-body-large m0 calls-segment-text prose-measure"
                            >
                              {seg.text}
                            </p>
                          </li>
                        );
                      })}
                    </ol>
                  ) : !isPollingStatus(selectedDetail.job_status) &&
                    selectedDetail.job_status !== "failed" ? (
                    <p className="type-body-medium m0 muted">
                      No speech segments were returned for this recording.
                    </p>
                  ) : null}
                </div>
              </section>

              {/* Step 5 — Draft Automatic Debrief (Human-in-the-Loop Review) */}
              {canShowDebriefSection ? (
                <section
                  className="calls-card"
                  aria-labelledby="calls-debrief-heading"
                >
                  <div className="calls-card-header calls-card-header-green">
                    <div className="calls-header-title-row">
                      <CheckCircle2
                        size={22}
                        strokeWidth={2.25}
                        aria-hidden="true"
                      />
                      <h2
                        id="calls-debrief-heading"
                        className="type-headline-small m0"
                      >
                        {currentDebrief?.status === "applied"
                          ? "Debrief applied"
                          : "Draft debrief: review before saving"}
                      </h2>
                    </div>
                    {currentDebrief?.status === "applied" ? (
                      <span className="calls-applied-stamp">Applied</span>
                    ) : null}
                  </div>

                  <div className="calls-card-body stack-4">
                    {debriefNotice ? (
                      <Banner
                        tone={debriefNotice.tone}
                        onDismiss={() => setDebriefNotice(null)}
                      >
                        {debriefNotice.text}
                      </Banner>
                    ) : null}

                    {selectedDetail.debrief_error && !currentDebrief ? (
                      <div className="stack-4">
                        <Banner tone="error" title="Draft debrief failed">
                          {selectedDetail.debrief_error} Your transcript is saved safely above.
                        </Banner>
                        <button
                          type="button"
                          className="pb-btn pb-btn-green app-align-start"
                          disabled={retryingDebrief}
                          aria-busy={retryingDebrief}
                          onClick={handleRetryDebrief}
                        >
                          {retryingDebrief ? (
                            <>
                              <Loader2
                                size={18}
                                strokeWidth={2.25}
                                className="spinner"
                                aria-hidden="true"
                              />
                              <span>Retrying...</span>
                            </>
                          ) : (
                            <>
                              <RefreshCw
                                size={18}
                                strokeWidth={2.25}
                                aria-hidden="true"
                              />
                              <span>Retry debrief</span>
                            </>
                          )}
                        </button>
                      </div>
                    ) : !currentDebrief ? (
                      <div className="stack-4">
                        <p className="type-body-medium m0 muted prose-measure">
                          No active draft debrief for this recording. You can generate a fresh draft from the saved transcript.
                        </p>
                        <button
                          type="button"
                          className="pb-btn pb-btn-green app-align-start"
                          disabled={retryingDebrief}
                          aria-busy={retryingDebrief}
                          onClick={handleRetryDebrief}
                        >
                          <RefreshCw
                            size={18}
                            strokeWidth={2.25}
                            aria-hidden="true"
                          />
                          <span>Retry debrief</span>
                        </button>
                      </div>
                    ) : currentDebrief.status === "applied" ? (
                      <div className="stack-4">
                        <div className="calls-applied-meta">
                          <span className="calls-status-badge calls-status-green">
                            <CheckCircle2
                              size={16}
                              strokeWidth={2.25}
                              aria-hidden="true"
                            />
                            <span>Applied</span>
                          </span>
                          {currentDebrief.applied_at ? (
                            <span className="type-body-small muted">
                              {formatDateTime(currentDebrief.applied_at)}
                            </span>
                          ) : null}
                        </div>

                        <div className="stack-2">
                          <h3 className="type-title-small m0">Summary</h3>
                          <p className="type-body-medium m0 prose-measure">
                            {currentDebrief.summary_en}
                          </p>
                          {currentDebrief.summary_local ? (
                            <p
                              lang={
                                detectIndicLang(
                                  currentDebrief.summary_local,
                                  activeHtmlLang
                                ) ?? activeHtmlLang
                              }
                              className="type-body-medium m0 muted prose-measure"
                            >
                              {currentDebrief.summary_local}
                            </p>
                          ) : null}
                        </div>

                        <div className="calls-applied-counts">
                          <span className="status-badge">
                            {lastAppliedStats
                              ? lastAppliedStats.resolvedCount
                              : currentDebrief.resolved_item_ids.length}{" "}
                            resolved
                          </span>
                          <span className="status-badge">
                            {lastAppliedStats
                              ? lastAppliedStats.createdCount
                              : currentDebrief.new_items.length}{" "}
                            new items
                          </span>
                          <span className="status-badge">
                            {lastAppliedStats
                              ? lastAppliedStats.memoriesCount
                              : currentDebrief.new_memories.length}{" "}
                            memories
                          </span>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="stack-2">
                          <label
                            htmlFor={summaryEnId}
                            className="type-label-medium"
                          >
                            English summary
                          </label>
                          <textarea
                            id={summaryEnId}
                            className="m3-input m3-textarea"
                            rows={3}
                            value={summaryEnDraft}
                            onChange={(e) => setSummaryEnDraft(e.target.value)}
                          />
                        </div>

                        {isIndicProfile || summaryLocalDraft ? (
                          <div className="stack-2">
                            <label
                              htmlFor={summaryLocalId}
                              className="type-label-medium"
                            >
                              {activeLangName} summary
                            </label>
                            <textarea
                              id={summaryLocalId}
                              lang={activeHtmlLang}
                              className="m3-input m3-textarea"
                              rows={3}
                              value={summaryLocalDraft}
                              onChange={(e) =>
                                setSummaryLocalDraft(e.target.value)
                              }
                            />
                          </div>
                        ) : null}

                        {/* Proposed Resolved Open Items */}
                        {currentDebrief.resolved_item_ids.length > 0 ? (
                          <div className="stack-2 calls-proposal-group">
                            <h3 className="type-title-small m0">
                              Resolved open items
                            </h3>
                            <ul className="hairline-list">
                              {currentDebrief.resolved_item_ids.map(
                                (itemId) => {
                                  const matched = openItemsById.get(itemId);
                                  const checked =
                                    selectedResolvedIds.includes(itemId);
                                  return (
                                    <li key={itemId} className="hairline-row">
                                      <label className="calls-check-row calls-checkbox-hit">
                                        <input
                                          type="checkbox"
                                          className="calls-checkbox"
                                          checked={checked}
                                          onChange={(e) => {
                                            setSelectedResolvedIds((prev) =>
                                              e.target.checked
                                                ? [...prev, itemId]
                                                : prev.filter(
                                                    (id) => id !== itemId
                                                  )
                                            );
                                          }}
                                        />
                                        <span className="calls-check-stack">
                                          <span className="type-body-medium">
                                            {matched
                                              ? matched.title_en
                                              : `Open item ${itemId.slice(0, 8)}`}
                                          </span>
                                          {matched?.title_local ? (
                                            <span
                                              lang={activeHtmlLang}
                                              className="type-body-small muted"
                                            >
                                              {matched.title_local}
                                            </span>
                                          ) : null}
                                        </span>
                                      </label>
                                    </li>
                                  );
                                }
                              )}
                            </ul>
                          </div>
                        ) : null}

                        {/* Proposed New Open Items */}
                        {currentDebrief.new_items.length > 0 ? (
                          <div className="stack-2 calls-proposal-group">
                            <h3 className="type-title-small m0">
                              New open items
                            </h3>
                            <ul className="hairline-list">
                              {currentDebrief.new_items.map((item, idx) => {
                                const checked =
                                  selectedNewItemIndices.includes(idx);
                                return (
                                  <li
                                    key={`${item.title_en}-${idx}`}
                                    className="hairline-row"
                                  >
                                    <label className="calls-check-row calls-checkbox-hit">
                                      <input
                                        type="checkbox"
                                        className="calls-checkbox"
                                        checked={checked}
                                        onChange={(e) => {
                                          setSelectedNewItemIndices((prev) =>
                                            e.target.checked
                                              ? [...prev, idx]
                                              : prev.filter((i) => i !== idx)
                                          );
                                        }}
                                      />
                                      <span className="calls-check-stack">
                                        <span className="type-body-medium">
                                          {item.title_en}
                                        </span>
                                        {item.title_local ? (
                                          <span
                                            lang={
                                              detectIndicLang(
                                                item.title_local,
                                                activeHtmlLang
                                              ) ?? activeHtmlLang
                                            }
                                            className="type-body-small muted"
                                          >
                                            {item.title_local}
                                          </span>
                                        ) : null}
                                        <span className="row-wrap">
                                          <span className="status-badge">
                                            {ITEM_KIND_LABELS[item.item_kind] ??
                                              item.item_kind}
                                          </span>
                                          {item.due_hint ? (
                                            <span className="type-body-small muted">
                                              {item.due_hint}
                                            </span>
                                          ) : null}
                                        </span>
                                      </span>
                                    </label>
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        ) : null}

                        {/* Proposed New Memory Snippets */}
                        {currentDebrief.new_memories.length > 0 ? (
                          <div className="stack-2 calls-proposal-group">
                            <h3 className="type-title-small m0">
                              New memory snippets
                            </h3>
                            <ul className="hairline-list">
                              {currentDebrief.new_memories.map((mem, idx) => {
                                const checked =
                                  selectedMemoryIndices.includes(idx);
                                return (
                                  <li
                                    key={`${mem}-${idx}`}
                                    className="hairline-row"
                                  >
                                    <label className="calls-check-row calls-checkbox-hit">
                                      <input
                                        type="checkbox"
                                        className="calls-checkbox"
                                        checked={checked}
                                        onChange={(e) => {
                                          setSelectedMemoryIndices((prev) =>
                                            e.target.checked
                                              ? [...prev, idx]
                                              : prev.filter((i) => i !== idx)
                                          );
                                        }}
                                      />
                                      <span
                                        lang={
                                          detectIndicLang(mem, activeHtmlLang) ??
                                          undefined
                                        }
                                        className="type-body-medium calls-check-text"
                                      >
                                        {mem}
                                      </span>
                                    </label>
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        ) : null}

                        <div className="calls-action-row">
                          <button
                            type="button"
                            className="pb-btn pb-btn-green"
                            disabled={applyingDebrief || discardingDebrief}
                            aria-busy={applyingDebrief}
                            onClick={handleApplyDebrief}
                          >
                            {applyingDebrief ? (
                              <>
                                <Loader2
                                  size={18}
                                  strokeWidth={2.25}
                                  className="spinner"
                                  aria-hidden="true"
                                />
                                <span>Applying...</span>
                              </>
                            ) : (
                              <>
                                <Check
                                  size={18}
                                  strokeWidth={2.25}
                                  aria-hidden="true"
                                />
                                <span>Apply debrief</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            className="pb-btn pb-btn-white calls-discard-btn"
                            disabled={applyingDebrief || discardingDebrief}
                            aria-busy={discardingDebrief}
                            onClick={handleDiscardDebrief}
                          >
                            <span>
                              {discardingDebrief
                                ? "Discarding..."
                                : "Discard draft"}
                            </span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </section>
              ) : null}
            </>
          )}
        </div>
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
              Delete call recording?
            </h2>
            <p className="type-body-medium m0 muted prose-measure">
              This removes the recording from {formatDateTime(pendingDelete.created_at)}, its speaker-separated transcript, any draft debrief, and any remaining audio file on disk. Already-applied debrief history is kept.
            </p>
            {deleteError ? <Banner tone="error">{deleteError}</Banner> : null}
            <div className="calls-action-row">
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
                disabled={deletingId !== null}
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
                    <span>Delete recording</span>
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
