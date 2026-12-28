import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CalendarPlus,
  CheckCircle2,
  Clock,
  FilePlus2,
  FileText,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  Volume2,
  Zap,
} from "lucide-react";
import {
  addDocumentFollowUp,
  ApiError,
  DEFAULT_DOCUMENT_DISCLAIMER,
  deleteDocument,
  detectIndicLang,
  fetchSpeakers,
  formatSpeakerLabel,
  getDocument,
  listDocuments,
  loadSampleDocument,
  readDocumentAloud,
  toHtmlLang,
  uploadDocument,
} from "../api";
import { AudioBar } from "../components/AudioBar";
import { Banner } from "../components/Banner";
import { EmptyState } from "../components/UiExtras";
import { notifyFirstGenerationSuccess } from "../utils/uiHelpers";
import {
  getMemberSwatchIndex,
  MonogramAvatar,
  SegmentedControl,
} from "../components/Controls";
import type {
  DocKind,
  DocumentRecord,
  DocumentStatus,
  FamilyProfile,
  LanguageInfo,
  SpeakerOption,
} from "../types";

interface DocsViewProps {
  activeProfile: FamilyProfile | null;
  profiles: FamilyProfile[];
  languages: LanguageInfo[];
  sharedDocFile?: File | null;
  onConsumedSharedDoc?: () => void;
  onSelectProfile: (profileId: string) => void;
  onOpenFamily: () => void;
  onDataChanged: () => void;
}

type MobilePane = "summary" | "ocr";

const POLL_INTERVAL_MS = 4000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set([
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".tif",
  ".tiff",
  ".docx",
]);

const DOC_KIND_OPTIONS: Array<{ value: DocKind; label: string }> = [
  { value: "electricity", label: "Electricity" },
  { value: "water", label: "Water" },
  { value: "bank", label: "Bank notice" },
  { value: "hospital", label: "Hospital" },
  { value: "prescription", label: "Prescription" },
  { value: "other", label: "Other" },
];

const DOC_KIND_LABELS: Record<DocKind, string> = {
  electricity: "Electricity",
  water: "Water",
  bank: "Bank notice",
  hospital: "Hospital",
  prescription: "Prescription",
  other: "Other",
};

const STATUS_META: Record<
  DocumentStatus,
  {
    label: string;
    className: string;
    icon: typeof Clock;
    spin?: boolean;
  }
> = {
  uploaded: {
    label: "Uploaded",
    className: "docs-status-neutral",
    icon: Clock,
  },
  processing: {
    label: "Processing",
    className: "docs-status-marigold",
    icon: Loader2,
    spin: true,
  },
  completed: {
    label: "Completed",
    className: "docs-status-green",
    icon: CheckCircle2,
  },
  partially_completed: {
    label: "Partially completed",
    className: "docs-status-marigold",
    icon: AlertTriangle,
  },
  failed: {
    label: "Failed",
    className: "docs-status-vermilion",
    icon: AlertCircle,
  },
  rejected: {
    label: "Rejected",
    className: "docs-status-vermilion",
    icon: AlertCircle,
  },
};

function isPollingStatus(status: DocumentStatus): boolean {
  return status === "uploaded" || status === "processing";
}

function getFileExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return "";
  return filename.slice(dot).toLowerCase();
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function StatusBadge({ status }: { status: DocumentStatus }) {
  const meta = STATUS_META[status] ?? STATUS_META.uploaded;
  const Icon = meta.icon;
  return (
    <span className={`docs-status-badge ${meta.className}`}>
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

interface AudioState {
  url: string;
  modelLabel: string | null;
  speaker: string | null;
  cacheHit: boolean | null;
  estimatedInr: number | null;
  latencyMs: number | null;
  warnings: string[];
  autoPlaySignal: number;
}

function formatInrAmount(raw: string | null | undefined): string {
  const cleaned = (raw || "").trim();
  if (!cleaned) return "Not specified";
  if (cleaned.includes("₹") || /\b(?:rs\.?|inr)\b/i.test(cleaned)) {
    return cleaned;
  }
  if (/^\d[\d,]*(?:\.\d+)?$/.test(cleaned)) {
    return `₹${cleaned}`;
  }
  return cleaned;
}

type OcrBlock =
  | { kind: "text"; text: string }
  | { kind: "table"; rows: string[][] };

function parseOcrBlocks(raw: string): OcrBlock[] {
  const tableRegex = /<table[\s\S]*?<\/table>/gi;
  const blocks: OcrBlock[] = [];
  let cursor = 0;

  for (const match of raw.matchAll(tableRegex)) {
    const start = match.index ?? 0;
    const before = raw.slice(cursor, start).trim();
    if (before) {
      blocks.push({ kind: "text", text: before });
    }
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(match[0], "text/html");
      const rows: string[][] = [];
      for (const tr of Array.from(doc.querySelectorAll("tr"))) {
        const cells = Array.from(tr.querySelectorAll("th, td")).map((cell) =>
          (cell.textContent || "").replace(/\s+/g, " ").trim()
        );
        if (cells.some(Boolean)) rows.push(cells);
      }
      if (rows.length > 0) {
        blocks.push({ kind: "table", rows });
      } else {
        blocks.push({ kind: "text", text: match[0] });
      }
    } catch {
      blocks.push({ kind: "text", text: match[0] });
    }
    cursor = start + match[0].length;
  }

  const tail = raw.slice(cursor).trim();
  if (tail) {
    blocks.push({ kind: "text", text: tail });
  }
  return blocks;
}

function SafeOcrViewer({ raw }: { raw: string }) {
  const blocks = useMemo(() => parseOcrBlocks(raw), [raw]);
  const hasTable = blocks.some((b) => b.kind === "table");
  return (
    <div className="stack-4">
      {blocks.map((block, idx) =>
        block.kind === "table" ? (
          <div key={idx} style={{ overflowX: "auto" }}>
            <table className="docs-fields-table">
              <tbody>
                {block.rows.map((cells, rIdx) => (
                  <tr key={rIdx}>
                    {cells.map((cell, cIdx) =>
                      rIdx === 0 ? (
                        <th key={cIdx} scope="col">
                          {cell}
                        </th>
                      ) : (
                        <td key={cIdx} className="docs-wrap-anywhere">
                          {cell}
                        </td>
                      )
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p
            key={idx}
            className="type-body-medium m0 docs-wrap-anywhere"
            style={{ whiteSpace: "pre-wrap" }}
          >
            {block.text}
          </p>
        )
      )}
      {hasTable ? (
        <details>
          <summary className="type-label-medium muted" style={{ cursor: "pointer" }}>
            View raw OCR text
          </summary>
          <pre
            className="docs-ocr-pre mono-data"
            style={{ marginTop: "var(--space-2)" }}
          >
            {raw}
          </pre>
        </details>
      ) : null}
    </div>
  );
}

export function DocsView({
  activeProfile,
  profiles,
  languages,
  sharedDocFile,
  onConsumedSharedDoc,
  onSelectProfile,
  onOpenFamily,
  onDataChanged,
}: DocsViewProps) {
  const docKindSelectId = useId();
  const fileInputId = useId();
  const speakerSelectId = useId();
  const deleteModalTitleId = useId();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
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
    activeLang?.name || activeProfile?.language_name || "English";

  // Upload & sample state
  const [docKind, setDocKind] = useState<DocKind>("electricity");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  // Accept shared image/PDF from OS Web Share Target without auto-uploading
  useEffect(() => {
    if (!sharedDocFile) return;
    const ext = getFileExtension(sharedDocFile.name);
    if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
      setUploadNotice({
        tone: "error",
        text: `Shared file "${sharedDocFile.name}" is not a supported format (PDF, PNG, JPG, TIFF, DOCX).`,
      });
    } else if (sharedDocFile.size > MAX_FILE_BYTES) {
      setUploadNotice({
        tone: "error",
        text: `Shared file "${sharedDocFile.name}" exceeds the 20 MB limit.`,
      });
    } else {
      setSelectedFile(sharedDocFile);
      setUploadNotice({
        tone: "info",
        text: `Shared document ready: ${sharedDocFile.name}. Pick document type and press Explain document.`,
      });
    }
    onConsumedSharedDoc?.();
  }, [onConsumedSharedDoc, sharedDocFile]);
  const [loadingSample, setLoadingSample] = useState<
    "electricity" | "prescription" | null
  >(null);
  const [uploadNotice, setUploadNotice] = useState<{
    tone: "error" | "success" | "info" | "warning";
    text: string;
  } | null>(null);

  // Documents list & selected document state
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDoc, setSelectedDoc] = useState<DocumentRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [mobilePane, setMobilePane] = useState<MobilePane>("summary");

  // Read aloud state
  const [docSpeakers, setDocSpeakers] = useState<SpeakerOption[]>([]);
  const [docSpeakersLoading, setDocSpeakersLoading] = useState(false);
  const [selectedSpeaker, setSelectedSpeaker] = useState<string>("");
  const [readingAloud, setReadingAloud] = useState(false);
  const [audioNotice, setAudioNotice] = useState<{
    tone: "error" | "success" | "warning";
    text: string;
  } | null>(null);
  const [audioState, setAudioState] = useState<AudioState | null>(null);

  // Add follow-up state
  const [addingFollowUp, setAddingFollowUp] = useState(false);
  const [followUpNotice, setFollowUpNotice] = useState<{
    tone: "error" | "success";
    text: string;
  } | null>(null);

  // Delete confirmation modal state
  const [pendingDelete, setPendingDelete] = useState<DocumentRecord | null>(
    null
  );
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  deletingRef.current = deletingId !== null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, []);

  // Load saved documents list
  const loadDocumentsList = useCallback(
    async (profileId?: string | null, preferredSelectId?: string | null) => {
      setListLoading(true);
      setListError(null);
      try {
        const list = await listDocuments(profileId ?? undefined);
        if (!mountedRef.current) return;
        setDocuments(list);
        setSelectedId((prev) => {
          if (
            preferredSelectId &&
            list.some((item) => item.id === preferredSelectId)
          ) {
            return preferredSelectId;
          }
          if (prev && list.some((item) => item.id === prev)) {
            return prev;
          }
          return list[0]?.id ?? null;
        });
      } catch (err) {
        if (!mountedRef.current) return;
        setListError(
          err instanceof ApiError
            ? err.message
            : "Could not load saved documents. Retry in a moment."
        );
      } finally {
        if (mountedRef.current) setListLoading(false);
      }
    },
    []
  );

  // Reload list when switching active profile
  const prevProfileIdRef = useRef<string | null>(activeProfile?.id ?? null);
  useEffect(() => {
    const nextId = activeProfile?.id ?? null;
    if (prevProfileIdRef.current !== nextId) {
      prevProfileIdRef.current = nextId;
      setUploadNotice(null);
      setFollowUpNotice(null);
      setAudioNotice(null);
      setAudioState(null);
      setSelectedId(null);
      setSelectedDoc(null);
    }
    loadDocumentsList(nextId);
  }, [activeProfile?.id, loadDocumentsList]);

  // Fetch selected document detail
  const fetchDetail = useCallback(
    async (docId: string, quiet = false) => {
      if (!quiet) {
        setDetailLoading(true);
        setDetailError(null);
      }
      try {
        const detail = await getDocument(docId);
        if (!mountedRef.current) return;
        setSelectedDoc((prev) => ({
          ...detail,
          cache_hit: detail.cache_hit || (prev?.id === detail.id && prev.cache_hit),
        }));
        setDocuments((prev) =>
          prev.map((row) =>
            row.id === detail.id
              ? {
                  ...row,
                  job_status: detail.job_status,
                  page_count: detail.page_count,
                  raw_ocr_text: detail.raw_ocr_text,
                  explanation_en: detail.explanation_en,
                  explanation_local: detail.explanation_local,
                  explanation_te: detail.explanation_te,
                  extracted_fields: detail.extracted_fields,
                  doc_ai_model: detail.doc_ai_model,
                  translation_model: detail.translation_model,
                  tts_model: detail.tts_model,
                  tts_speaker: detail.tts_speaker,
                  audio_url: detail.audio_url,
                  disclaimer_text: detail.disclaimer_text,
                  cache_hit: row.cache_hit || detail.cache_hit,
                  error_message: detail.error_message,
                  explanation_error: detail.explanation_error,
                  poll_error: detail.poll_error,
                  completed_at: detail.completed_at,
                }
              : row
          )
        );
        const announceKey = `${detail.id}:${detail.job_status}`;
        if (lastAnnouncedStatusRef.current !== announceKey) {
          lastAnnouncedStatusRef.current = announceKey;
          const label = STATUS_META[detail.job_status]?.label ?? detail.job_status;
          setLiveAnnouncement(`Document ${detail.original_filename}: ${label}.`);
          if (
            detail.job_status === "completed" ||
            detail.job_status === "partially_completed"
          ) {
            notifyFirstGenerationSuccess();
            onDataChanged();
          }
        }
      } catch (err) {
        if (!mountedRef.current) return;
        if (!quiet) {
          setDetailError(
            err instanceof ApiError
              ? err.message
              : "Could not load document details."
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
      setSelectedDoc(null);
      setDetailError(null);
      setAudioState(null);
      return;
    }
    setAudioNotice(null);
    setFollowUpNotice(null);
    setMobilePane("summary");
    fetchDetail(selectedId, false);
  }, [selectedId, fetchDetail]);

  // Sync audio bar when selecting a document that already has cached audio
  useEffect(() => {
    if (!selectedDoc) {
      setAudioState(null);
      return;
    }
    setAudioState((prev) => {
      if (prev && selectedDoc.audio_url && prev.url === selectedDoc.audio_url) {
        return prev;
      }
      if (!selectedDoc.audio_url) return null;
      return {
        url: selectedDoc.audio_url,
        modelLabel: selectedDoc.tts_model,
        speaker: selectedDoc.tts_speaker,
        cacheHit: null,
        estimatedInr: null,
        latencyMs: null,
        warnings: [],
        autoPlaySignal: 0,
      };
    });
  }, [selectedDoc?.id, selectedDoc?.audio_url, selectedDoc?.tts_model, selectedDoc?.tts_speaker]);

  // Poll every 4s (>=3s limit) via setTimeout while selected document is uploaded/processing
  useEffect(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (!selectedDoc || !isPollingStatus(selectedDoc.job_status)) {
      return;
    }
    const targetId = selectedDoc.id;
    pollTimerRef.current = window.setTimeout(() => {
      fetchDetail(targetId, true);
    }, POLL_INTERVAL_MS);

    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [selectedDoc, fetchDetail]);

  // Target language for the selected document
  const docLanguageCode =
    selectedDoc?.language_code || activeProfile?.language_code || "en-IN";
  const docLangInfo = langMap.get(docLanguageCode);
  const docLangName = docLangInfo?.name || docLanguageCode;
  const docHtmlLang = toHtmlLang(docLanguageCode);

  // Fetch TTS voices filtered to the selected document's language
  useEffect(() => {
    if (!selectedDoc) {
      setDocSpeakers([]);
      setSelectedSpeaker("");
      return;
    }
    let cancelled = false;
    setDocSpeakersLoading(true);
    fetchSpeakers(docLanguageCode)
      .then((res) => {
        if (cancelled) return;
        setDocSpeakers(res.speakers);
        setSelectedSpeaker((prev) => {
          if (selectedDoc.tts_speaker && res.speakers.some((s) => s.id === selectedDoc.tts_speaker)) {
            return selectedDoc.tts_speaker;
          }
          if (prev && res.speakers.some((s) => s.id === prev)) return prev;
          if (
            activeProfile?.preferred_speaker &&
            res.speakers.some((s) => s.id === activeProfile.preferred_speaker)
          ) {
            return activeProfile.preferred_speaker;
          }
          return res.speakers[0]?.id ?? "";
        });
      })
      .catch(() => {
        if (cancelled) return;
        const fallback = langMap.get(docLanguageCode)?.speakers ?? [];
        setDocSpeakers(fallback);
        setSelectedSpeaker(
          selectedDoc.tts_speaker ||
            fallback[0]?.id ||
            activeProfile?.preferred_speaker ||
            ""
        );
      })
      .finally(() => {
        if (!cancelled) setDocSpeakersLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    selectedDoc?.id,
    selectedDoc?.tts_speaker,
    docLanguageCode,
    activeProfile?.preferred_speaker,
    langMap,
  ]);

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

  // Handlers
  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setUploadNotice(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const ext = getFileExtension(file.name);
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      event.target.value = "";
      setSelectedFile(null);
      setUploadNotice({
        tone: "error",
        text: "Unsupported file type. Upload a PDF, PNG, JPG, TIFF, or DOCX file.",
      });
      return;
    }
    if (file.size === 0) {
      event.target.value = "";
      setSelectedFile(null);
      setUploadNotice({
        tone: "error",
        text: "The selected file is empty. Choose a readable document.",
      });
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      event.target.value = "";
      setSelectedFile(null);
      setUploadNotice({
        tone: "error",
        text: "File is larger than 20 MB. Choose a smaller scan or PDF.",
      });
      return;
    }
    setSelectedFile(file);
  };

  const handleUploadSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedFile || uploading || loadingSample) return;
    setUploading(true);
    setUploadNotice(null);
    try {
      const form = new FormData();
      form.append("file", selectedFile, selectedFile.name);
      form.append("doc_kind", docKind);
      if (activeProfile?.id) {
        form.append("profile_id", activeProfile.id);
      }
      if (activeProfile?.language_code) {
        form.append("language", activeProfile.language_code);
      }
      const created = await uploadDocument(form);
      if (!mountedRef.current) return;
      setDocuments((prev) => [
        created,
        ...prev.filter((row) => row.id !== created.id),
      ]);
      setSelectedId(created.id);
      setSelectedDoc(created);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setUploadNotice({
        tone: "success",
        text: created.cache_hit
          ? "Matched a saved document and reused the cached explanation (₹0.00)."
          : isPollingStatus(created.job_status)
            ? "Document submitted for parsing. Polling status every 4s."
            : "Document explanation ready.",
      });
      setLiveAnnouncement(
        created.cache_hit
          ? "Reused cached document explanation."
          : "Document submitted."
      );
      if (
        created.job_status === "completed" ||
        created.job_status === "partially_completed"
      ) {
        notifyFirstGenerationSuccess();
      }
      onDataChanged();
    } catch (err) {
      if (!mountedRef.current) return;
      setUploadNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not upload document. Retry.",
      });
    } finally {
      if (mountedRef.current) setUploading(false);
    }
  };

  const handleLoadSample = async (
    sampleKey: "electricity" | "prescription"
  ) => {
    if (uploading || loadingSample) return;
    setLoadingSample(sampleKey);
    setUploadNotice(null);
    try {
      const created = await loadSampleDocument(
        sampleKey,
        activeProfile?.id ?? null
      );
      if (!mountedRef.current) return;
      setDocuments((prev) => [
        created,
        ...prev.filter((row) => row.id !== created.id),
      ]);
      setSelectedId(created.id);
      setSelectedDoc(created);
      setUploadNotice({
        tone: "success",
        text: created.cache_hit
          ? "Loaded synthetic sample from cache (₹0.00)."
          : isPollingStatus(created.job_status)
            ? "Synthetic sample submitted for parsing. Polling status every 4s."
            : "Synthetic sample ready.",
      });
      setLiveAnnouncement(`Loaded sample ${sampleKey} document.`);
      if (
        created.job_status === "completed" ||
        created.job_status === "partially_completed"
      ) {
        notifyFirstGenerationSuccess();
      }
      onDataChanged();
    } catch (err) {
      if (!mountedRef.current) return;
      setUploadNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not load sample document. Retry.",
      });
    } finally {
      if (mountedRef.current) setLoadingSample(null);
    }
  };

  const handleReadAloud = async () => {
    if (!selectedDoc || readingAloud) return;
    setReadingAloud(true);
    setAudioNotice(null);
    try {
      const res = await readDocumentAloud(
        selectedDoc.id,
        selectedSpeaker || undefined
      );
      if (!mountedRef.current) return;
      setSelectedDoc((prev) =>
        prev && prev.id === res.document.id
          ? {
              ...prev,
              ...res.document,
              cache_hit: prev.cache_hit,
            }
          : prev
      );
      setAudioState((prev) => ({
        url: res.audio_url,
        modelLabel: res.model_label,
        speaker: res.speaker ?? selectedSpeaker ?? null,
        cacheHit: res.cache_hit,
        estimatedInr: res.estimated_inr,
        latencyMs: res.latency_ms,
        warnings: res.warnings,
        autoPlaySignal: (prev?.autoPlaySignal ?? 0) + 1,
      }));
      if (res.warnings.length > 0) {
        setAudioNotice({
          tone: "warning",
          text: res.warnings.join(" "),
        });
      }
      setLiveAnnouncement(
        res.cache_hit
          ? "Playing cached explanation audio."
          : "Explanation audio ready."
      );
      onDataChanged();
    } catch (err) {
      if (!mountedRef.current) return;
      setAudioNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not generate read-aloud audio.",
      });
    } finally {
      if (mountedRef.current) setReadingAloud(false);
    }
  };

  const targetFollowUpProfile = useMemo(() => {
    if (activeProfile) return activeProfile;
    if (selectedDoc?.profile_id) {
      return profiles.find((p) => p.id === selectedDoc.profile_id) ?? null;
    }
    return profiles[0] ?? null;
  }, [activeProfile, profiles, selectedDoc?.profile_id]);

  const handleAddFollowUp = async () => {
    if (!selectedDoc || addingFollowUp) return;
    setAddingFollowUp(true);
    setFollowUpNotice(null);
    const fields = selectedDoc.extracted_fields;
    const baseLabel =
      fields.summary_title ||
      fields.issuer ||
      `${DOC_KIND_LABELS[selectedDoc.doc_kind]}: ${selectedDoc.original_filename}`;
    const formattedAmount = formatInrAmount(fields.amount_inr);
    const titleEn = fields.amount_inr
      ? `Verify ${baseLabel} (${formattedAmount})`
      : `Verify ${baseLabel}`;
    try {
      await addDocumentFollowUp(selectedDoc.id, {
        profile_id: targetFollowUpProfile?.id ?? null,
        title_en: titleEn.slice(0, 140),
        title_local: null,
        due_hint: fields.due_date || null,
      });
      if (!mountedRef.current) return;
      setFollowUpNotice({
        tone: "success",
        text: targetFollowUpProfile
          ? `Added a doc check to ${targetFollowUpProfile.display_name}'s call card.`
          : "Added a doc check to open items.",
      });
      setLiveAnnouncement("Follow-up added to call card.");
      onDataChanged();
    } catch (err) {
      if (!mountedRef.current) return;
      setFollowUpNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not add follow-up item.",
      });
    } finally {
      if (mountedRef.current) setAddingFollowUp(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deletingId) return;
    const targetId = pendingDelete.id;
    setDeletingId(targetId);
    setDeleteError(null);
    try {
      await deleteDocument(targetId);
      if (!mountedRef.current) return;
      const remaining = documents.filter((row) => row.id !== targetId);
      setDocuments(remaining);
      if (selectedId === targetId) {
        const nextId = remaining[0]?.id ?? null;
        setSelectedId(nextId);
        if (!nextId) setSelectedDoc(null);
      }
      setPendingDelete(null);
      setLiveAnnouncement("Document deleted.");
      onDataChanged();
    } catch (err) {
      if (!mountedRef.current) return;
      setDeleteError(
        err instanceof ApiError ? err.message : "Could not delete document."
      );
    } finally {
      if (mountedRef.current) setDeletingId(null);
    }
  };

  const selectedSpeakerLabel = useMemo(() => {
    const id = audioState?.speaker || selectedSpeaker;
    if (!id) return undefined;
    const match = docSpeakers.find((s) => s.id === id);
    return match ? formatSpeakerLabel(match).label : formatSpeakerLabel(id).label;
  }, [audioState?.speaker, docSpeakers, selectedSpeaker]);

  const busyUploading = uploading || loadingSample !== null;
  const activeDisclaimer =
    selectedDoc?.disclaimer_text || DEFAULT_DOCUMENT_DISCLAIMER;

  const isSelectedComplete =
    selectedDoc !== null &&
    (selectedDoc.job_status === "completed" ||
      selectedDoc.job_status === "partially_completed");

  const explanationLocalText =
    selectedDoc?.explanation_local || selectedDoc?.explanation_te || null;

  return (
    <div className="stack-6 docs-view">
      <div className="sr-only" role="status" aria-live="polite">
        {liveAnnouncement}
      </div>

      {/* Heading + Pinned Verification Warning Banner + Profile Switcher */}
      <section className="docs-top-bar" aria-label="Document explainer context">
        <div className="docs-title-block">
          <h1 className="type-headline-large m0">Bills &amp; notices</h1>
          <p className="type-body-medium m0 muted prose-measure">
            Upload a utility bill, bank letter, hospital bill, or prescription for a plain-language explanation alongside the raw OCR text.
          </p>
        </div>

        <Banner
          tone="warning"
          title="Verification required"
          className="docs-disclaimer-banner"
        >
          {DEFAULT_DOCUMENT_DISCLAIMER}
        </Banner>

        {profiles.length > 0 ? (
          <div
            className="docs-profile-strip mobile-chip-strip"
            aria-label="Target language member"
          >
            {profiles.length > 1 ? (
              profiles.map((member, index) => {
                const selected = member.id === activeProfile?.id;
                const memberLang = langMap.get(member.language_code);
                const memberLangName =
                  memberLang?.name || member.language_name || member.language_code;
                return (
                  <button
                    key={member.id}
                    type="button"
                    aria-pressed={selected}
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
            ) : activeProfile ? (
              <div
                className={`docs-single-profile member-swatch-${getMemberSwatchIndex(activeProfileIndex)}`}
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
            ) : null}
          </div>
        ) : (
          <div className="row-wrap">
            <span className="type-body-small muted">
              No family profile selected, so explanations default to English.
            </span>
            <button
              type="button"
              className="pb-btn pb-btn-white"
              onClick={onOpenFamily}
            >
              <Plus size={18} strokeWidth={2.25} aria-hidden="true" />
              <span>Add family member</span>
            </button>
          </div>
        )}
      </section>

      {/* Upload & Synthetic Sample Well */}
      <section className="docs-card" aria-labelledby="docs-upload-heading">
        <div className="docs-card-header docs-card-header-surface">
          <div className="docs-header-title-row">
            <FileText size={22} strokeWidth={2.25} aria-hidden="true" />
            <h2 id="docs-upload-heading" className="type-headline-small m0">
              Upload a document
            </h2>
          </div>
          <span className="docs-status-badge docs-status-neutral">
            Explains in {activeLangName}
          </span>
        </div>

        <form className="docs-card-body stack-4" onSubmit={handleUploadSubmit}>
          <div className="form-two-col">
            <div className="stack-2">
              <label htmlFor={docKindSelectId} className="type-label-medium">
                Document type
              </label>
              <select
                id={docKindSelectId}
                className="m3-input"
                value={docKind}
                disabled={busyUploading}
                onChange={(e) => setDocKind(e.target.value as DocKind)}
              >
                {DOC_KIND_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="stack-2">
              <label htmlFor={fileInputId} className="type-label-medium">
                Document file
              </label>
              <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.tif,.tiff,.docx"
                className="m3-input docs-file-input"
                disabled={busyUploading}
                onChange={handleFileChange}
              />
            </div>
          </div>

          <p className="type-body-small m0 muted docs-wrap-anywhere min-w-0">
            Accepted formats: PDF, PNG, JPG, TIFF, DOCX (max 20 MB).
            {selectedFile
              ? ` Selected: ${selectedFile.name} (${formatBytes(selectedFile.size)}).`
              : " Do not upload real Aadhaar or private account numbers in demos."}
          </p>

          <div className="docs-action-row">
            <button
              type="submit"
              className="pb-btn pb-btn-green"
              disabled={!selectedFile || busyUploading}
              aria-busy={uploading}
            >
              {uploading ? (
                <>
                  <Loader2
                    size={18}
                    strokeWidth={2.25}
                    className="spinner"
                    aria-hidden="true"
                  />
                  <span>Submitting...</span>
                </>
              ) : (
                <>
                  <Upload size={18} strokeWidth={2.25} aria-hidden="true" />
                  <span>Explain document</span>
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
                Try synthetic fabricated bills without uploading a file:
              </span>
            </div>

            <div className="docs-action-row">
              <button
                type="button"
                className="pb-btn pb-btn-white"
                disabled={busyUploading}
                aria-busy={loadingSample === "electricity"}
                onClick={() => handleLoadSample("electricity")}
              >
                {loadingSample === "electricity" ? (
                  <Loader2
                    size={18}
                    strokeWidth={2.25}
                    className="spinner"
                    aria-hidden="true"
                  />
                ) : (
                  <Zap size={18} strokeWidth={2.25} aria-hidden="true" />
                )}
                <span>Try sample electricity bill</span>
              </button>

              <button
                type="button"
                className="pb-btn pb-btn-white"
                disabled={busyUploading}
                aria-busy={loadingSample === "prescription"}
                onClick={() => handleLoadSample("prescription")}
              >
                {loadingSample === "prescription" ? (
                  <Loader2
                    size={18}
                    strokeWidth={2.25}
                    className="spinner"
                    aria-hidden="true"
                  />
                ) : (
                  <FilePlus2 size={18} strokeWidth={2.25} aria-hidden="true" />
                )}
                <span>Try sample prescription</span>
              </button>
            </div>
          </div>

          {uploadNotice ? (
            <Banner
              tone={uploadNotice.tone}
              onDismiss={() => setUploadNotice(null)}
            >
              <span className="docs-wrap-anywhere">{uploadNotice.text}</span>
            </Banner>
          ) : null}
        </form>
      </section>

      {/* Past Documents List */}
      <section className="docs-card" aria-labelledby="docs-list-heading">
        <div className="docs-card-header docs-card-header-surface">
          <div className="docs-header-title-row">
            <h2 id="docs-list-heading" className="type-headline-small m0">
              Saved documents
            </h2>
            <span className="mono-data docs-status-badge docs-status-neutral">
              {documents.length}
            </span>
          </div>
          <button
            type="button"
            className="pb-btn pb-btn-white"
            disabled={listLoading}
            onClick={() => loadDocumentsList(activeProfile?.id ?? null, selectedId)}
          >
            <RefreshCw
              size={18}
              strokeWidth={2.25}
              className={listLoading ? "spinner" : undefined}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
        </div>

        <div className="docs-card-body stack-4">
          {listError ? (
            <Banner tone="error" title="Could not load documents">
              <span className="docs-wrap-anywhere">{listError}</span>
            </Banner>
          ) : null}

          {listLoading && documents.length === 0 ? (
            <div className="stack-2" aria-busy="true">
              <div className="skeleton-line" />
              <div className="skeleton-line" />
            </div>
          ) : documents.length === 0 ? (
            <EmptyState
              title="No documents explained yet"
              description={`Upload a bill or try a synthetic sample${activeProfile ? ` for ${activeProfile.display_name}` : ""} to see the side-by-side explainer.`}
              actionLabel={loadingSample ? "Loading sample…" : "Try sample bill"}
              onAction={() => handleLoadSample("electricity")}
            />
          ) : (
            <ul className="docs-history-list">
              {documents.map((doc) => {
                const isSelected = doc.id === selectedId;
                return (
                  <li
                    key={doc.id}
                    className={`docs-history-row min-w-0${isSelected ? " docs-history-row-selected" : ""}`}
                  >
                    <button
                      type="button"
                      className="docs-history-select min-w-0"
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => setSelectedId(doc.id)}
                    >
                      <span className="type-title-small docs-filename docs-wrap-anywhere min-w-0">
                        {doc.original_filename}
                      </span>
                      <span className="docs-history-meta">
                        <StatusBadge status={doc.job_status} />
                        <span className="docs-status-badge docs-status-neutral">
                          {DOC_KIND_LABELS[doc.doc_kind]}
                        </span>
                        {doc.is_sample ? (
                          <span className="docs-status-badge docs-status-marigold">
                            <AlertTriangle
                              size={14}
                              strokeWidth={2.25}
                              aria-hidden="true"
                            />
                            <span>Sample data</span>
                          </span>
                        ) : null}
                        {doc.cache_hit ? (
                          <span className="mono-data docs-status-badge docs-status-green">
                            Cached ₹0.00
                          </span>
                        ) : null}
                        <span className="mono-data type-body-small muted">
                          {formatDateTime(doc.created_at)}
                        </span>
                      </span>
                    </button>

                    <button
                      ref={(el) => {
                        deleteTriggerMapRef.current.set(doc.id, el);
                      }}
                      type="button"
                      className="pb-btn pb-btn-white docs-delete-btn"
                      aria-label={`Delete ${doc.original_filename}`}
                      onClick={() => {
                        setDeleteError(null);
                        setPendingDelete(doc);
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

      {/* Asymmetric Side-by-Side Explainer */}
      {detailError ? (
        <Banner tone="error" title="Could not open document">
          <span className="docs-wrap-anywhere">{detailError}</span>
        </Banner>
      ) : null}

      {detailLoading && !selectedDoc ? (
        <div className="skeleton-block skeleton-card" aria-busy="true" />
      ) : selectedDoc ? (
        <section
          className="stack-4 min-w-0"
          aria-label={`Explainer for ${selectedDoc.original_filename}`}
        >
          {/* Mobile (<840px) segmented pane switcher */}
          <div className="docs-mobile-toggle">
            <SegmentedControl<MobilePane>
              label="Document view"
              fullWidth
              value={mobilePane}
              onChange={setMobilePane}
              options={[
                { value: "summary", label: "Plain summary" },
                { value: "ocr", label: "Raw OCR" },
              ]}
            />
          </div>

          <div className="docs-explainer-grid">
            {/* Left Pane — Raw OCR Source (escaped plain text only, never raw HTML injection) */}
            <article
              className={`docs-card docs-pane-ocr${mobilePane === "ocr" ? "" : " docs-pane-hidden-mobile"}`}
              aria-labelledby="docs-ocr-heading"
            >
              <div className="docs-card-header docs-card-header-surface">
                <div className="docs-header-title-row">
                  <FileText size={20} strokeWidth={2.25} aria-hidden="true" />
                  <h2 id="docs-ocr-heading" className="type-headline-small m0">
                    Raw OCR source
                  </h2>
                </div>
                {selectedDoc.is_sample ? (
                  <span className="docs-status-badge docs-status-marigold">
                    <AlertTriangle
                      size={14}
                      strokeWidth={2.25}
                      aria-hidden="true"
                    />
                    <span>Sample data</span>
                  </span>
                ) : null}
              </div>

              <div className="docs-card-body stack-4">
                <div className="docs-provenance-row">
                  <StatusBadge status={selectedDoc.job_status} />
                  {selectedDoc.page_count > 0 ? (
                    <span className="mono-data type-body-small muted">
                      {selectedDoc.page_count}{" "}
                      {selectedDoc.page_count === 1 ? "page" : "pages"}
                    </span>
                  ) : null}
                  <span className="mono-data docs-model-tag">
                    {selectedDoc.doc_ai_model || "sarvam-vision-v1"}
                  </span>
                  {selectedDoc.cache_hit ? (
                    <span className="mono-data docs-status-badge docs-status-green">
                      Cached ₹0.00
                    </span>
                  ) : null}
                </div>

                {selectedDoc.poll_error ? (
                  <Banner tone="warning" title="Status check delayed">
                    <span className="docs-wrap-anywhere">
                      {selectedDoc.poll_error}
                    </span>
                  </Banner>
                ) : null}

                {selectedDoc.explanation_error ? (
                  <Banner tone="error" title="Plain explanation failed">
                    <span className="docs-wrap-anywhere">
                      {selectedDoc.explanation_error} Raw OCR text is still preserved on the left.
                    </span>
                  </Banner>
                ) : null}

                {isPollingStatus(selectedDoc.job_status) ? (
                  <div className="docs-pending-box min-w-0">
                    <Loader2
                      size={20}
                      strokeWidth={2.25}
                      className="spinner"
                      aria-hidden="true"
                    />
                    <span className="type-body-medium docs-wrap-anywhere min-w-0">
                      Reading text from {selectedDoc.original_filename}. Checking status every 4 seconds...
                    </span>
                  </div>
                ) : selectedDoc.job_status === "failed" ||
                  selectedDoc.job_status === "rejected" ? (
                  <Banner tone="error" title="Document parsing failed">
                    <span className="docs-wrap-anywhere">
                      {selectedDoc.error_message ||
                        "Document AI could not parse this file. Try a clearer image or PDF."}
                    </span>
                  </Banner>
                ) : selectedDoc.raw_ocr_text ? (
                  <SafeOcrViewer raw={selectedDoc.raw_ocr_text} />
                ) : (
                  <p className="type-body-medium m0 muted">
                    No raw OCR text was returned for this document.
                  </p>
                )}
              </div>
            </article>

            {/* Right Pane — Plain-Language Explanation */}
            <article
              className={`docs-card docs-pane-summary${mobilePane === "summary" ? "" : " docs-pane-hidden-mobile"}`}
              aria-labelledby="docs-summary-heading"
            >
              <div className="docs-card-header docs-card-header-cobalt">
                <div className="docs-summary-title-col min-w-0">
                  <h2
                    id="docs-summary-heading"
                    className="type-headline-small m0 docs-wrap-anywhere min-w-0"
                  >
                    {selectedDoc.extracted_fields.summary_title ||
                      selectedDoc.extracted_fields.issuer ||
                      selectedDoc.original_filename}
                  </h2>
                  {selectedDoc.extracted_fields.issuer &&
                  selectedDoc.extracted_fields.summary_title ? (
                    <span className="docs-cobalt-subtitle docs-wrap-anywhere min-w-0">
                      {selectedDoc.extracted_fields.issuer}
                    </span>
                  ) : null}
                </div>

                <div className="docs-cobalt-tags">
                  <span className="docs-cobalt-tag">{docLangName}</span>
                  {selectedDoc.is_sample ? (
                    <span className="docs-status-badge docs-status-marigold">
                      <AlertTriangle
                        size={14}
                        strokeWidth={2.25}
                        aria-hidden="true"
                      />
                      <span>Sample data</span>
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="docs-card-body stack-6">
                {selectedDoc.explanation_error ? (
                  <Banner tone="error" title="Plain explanation failed">
                    <span className="docs-wrap-anywhere">
                      {selectedDoc.explanation_error} Raw OCR text is still preserved on the left.
                    </span>
                  </Banner>
                ) : null}

                {isPollingStatus(selectedDoc.job_status) ? (
                  <div className="docs-pending-box min-w-0">
                    <Loader2
                      size={20}
                      strokeWidth={2.25}
                      className="spinner"
                      aria-hidden="true"
                    />
                    <span className="type-body-medium docs-wrap-anywhere min-w-0">
                      Preparing a plain {docLangName} explanation once parsing finishes...
                    </span>
                  </div>
                ) : selectedDoc.job_status === "failed" ||
                  selectedDoc.job_status === "rejected" ? (
                  <Banner tone="error" title="Explanation unavailable">
                    <span className="docs-wrap-anywhere">
                      {selectedDoc.error_message ||
                        "Parsing did not succeed. Delete this row and upload a clearer scan or PDF."}
                    </span>
                  </Banner>
                ) : (
                  <>
                    {/* Key Fields Table (tabular mono figures, never truncated) */}
                    <div className="stack-2">
                      <h3 className="type-title-medium m0">Key details</h3>
                      <table className="docs-fields-table">
                        <tbody>
                          {selectedDoc.extracted_fields.issuer ? (
                            <tr>
                              <th scope="row">Issuer</th>
                              <td className="docs-wrap-anywhere">
                                {selectedDoc.extracted_fields.issuer}
                              </td>
                            </tr>
                          ) : null}
                          <tr>
                            <th scope="row">Amount</th>
                            <td className="mono-data">
                              {formatInrAmount(selectedDoc.extracted_fields.amount_inr)}
                            </td>
                          </tr>
                          <tr>
                            <th scope="row">Due date</th>
                            <td className="mono-data">
                              {selectedDoc.extracted_fields.due_date ||
                                "Not specified"}
                            </td>
                          </tr>
                          <tr>
                            <th scope="row">Reference</th>
                            <td className="mono-data docs-wrap-anywhere">
                              {selectedDoc.extracted_fields.account_ref ||
                                "Not specified"}
                            </td>
                          </tr>
                          <tr>
                            <th scope="row">Actions</th>
                            <td className="docs-wrap-anywhere">
                              {selectedDoc.extracted_fields.actions.length >
                              0 ? (
                                <ul className="docs-cell-list">
                                  {selectedDoc.extracted_fields.actions.map(
                                    (action, idx) => (
                                      <li key={`${action}-${idx}`}>{action}</li>
                                    )
                                  )}
                                </ul>
                              ) : (
                                <span className="muted">None listed</span>
                              )}
                            </td>
                          </tr>
                          <tr>
                            <th scope="row">Red flags</th>
                            <td>
                              {selectedDoc.extracted_fields.red_flags.length >
                              0 ? (
                                <ul className="docs-cell-list docs-redflag-list">
                                  {selectedDoc.extracted_fields.red_flags.map(
                                    (flag, idx) => (
                                      <li
                                        key={`${flag}-${idx}`}
                                        className="docs-redflag-item"
                                      >
                                        <AlertTriangle
                                          size={18}
                                          strokeWidth={2.25}
                                          aria-hidden="true"
                                          className="docs-redflag-icon"
                                        />
                                        <span className="docs-wrap-anywhere min-w-0">
                                          {flag}
                                        </span>
                                      </li>
                                    )
                                  )}
                                </ul>
                              ) : (
                                <span className="muted">None flagged</span>
                              )}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    {/* Plain Explanation (local language + English below) */}
                    <div className="stack-4 docs-section-rule-top">
                      <h3 className="type-title-medium m0">
                        Plain explanation
                      </h3>

                      {explanationLocalText ? (
                        <p
                          lang={
                            detectIndicLang(
                              explanationLocalText,
                              docHtmlLang
                            ) ?? docHtmlLang
                          }
                          className="docs-explanation-local prose-measure m0"
                        >
                          {explanationLocalText}
                        </p>
                      ) : null}

                      {selectedDoc.explanation_en ? (
                        <div className="stack-2 docs-en-block">
                          <span className="type-label-medium muted">
                            English
                          </span>
                          <p className="type-body-large m0 prose-measure">
                            {selectedDoc.explanation_en}
                          </p>
                        </div>
                      ) : null}

                      {!explanationLocalText && !selectedDoc.explanation_en ? (
                        <p className="type-body-medium m0 muted">
                          No plain explanation text was saved for this document.
                        </p>
                      ) : null}
                    </div>

                    {/* Read Explanation Aloud (Cobalt well matching AudioBar contrast) */}
                    {isSelectedComplete && explanationLocalText ? (
                      <div className="docs-audio-well stack-4">
                        <div className="stack-2">
                          <h3 className="type-title-medium m0 docs-on-cobalt">
                            Read explanation aloud
                          </h3>
                          <p className="type-body-small m0 docs-on-cobalt-muted">
                            Spoken in {docLangName} using cached playback after the first run.
                          </p>
                        </div>

                        <div className="docs-audio-controls">
                          <div className="docs-speaker-col">
                            <label
                              htmlFor={speakerSelectId}
                              className="type-label-medium docs-on-cobalt"
                            >
                              Voice ({docLangName})
                            </label>
                            <select
                              id={speakerSelectId}
                              className="m3-input pb-call-input"
                              disabled={
                                docSpeakersLoading ||
                                readingAloud ||
                                docSpeakers.length === 0
                              }
                              value={selectedSpeaker}
                              onChange={(e) =>
                                setSelectedSpeaker(e.target.value)
                              }
                            >
                              {docSpeakers.length === 0 ? (
                                <option value="">Default voice</option>
                              ) : (
                                docSpeakers.map((sp) => {
                                  const fmt = formatSpeakerLabel(sp);
                                  return (
                                    <option key={fmt.id} value={fmt.id}>
                                      {fmt.label}
                                    </option>
                                  );
                                })
                              )}
                            </select>
                          </div>

                          <button
                            type="button"
                            className="pb-btn pb-btn-marigold"
                            disabled={readingAloud}
                            aria-busy={readingAloud}
                            onClick={handleReadAloud}
                          >
                            {readingAloud ? (
                              <>
                                <Loader2
                                  size={18}
                                  strokeWidth={2.25}
                                  className="spinner"
                                  aria-hidden="true"
                                />
                                <span>Preparing audio...</span>
                              </>
                            ) : (
                              <>
                                <Volume2
                                  size={18}
                                  strokeWidth={2.25}
                                  aria-hidden="true"
                                />
                                <span>Read explanation aloud</span>
                              </>
                            )}
                          </button>
                        </div>

                        {audioNotice ? (
                          <Banner
                            tone={audioNotice.tone}
                            onDismiss={() => setAudioNotice(null)}
                          >
                            <span className="docs-wrap-anywhere">
                              {audioNotice.text}
                            </span>
                          </Banner>
                        ) : null}

                        {audioState ? (
                          <AudioBar
                            src={audioState.url}
                            modelLabel={audioState.modelLabel}
                            speakerLabel={selectedSpeakerLabel ?? null}
                            languageName={docLangName}
                            cacheHit={audioState.cacheHit}
                            estimatedInr={audioState.estimatedInr}
                            latencyMs={audioState.latencyMs}
                            autoPlaySignal={audioState.autoPlaySignal}
                          />
                        ) : null}
                      </div>
                    ) : null}

                    {/* Add Follow-up Action */}
                    {isSelectedComplete ? (
                      <div className="stack-4 docs-section-rule-top">
                        <div className="docs-action-row">
                          <button
                            type="button"
                            className="pb-btn pb-btn-green"
                            disabled={addingFollowUp}
                            aria-busy={addingFollowUp}
                            onClick={handleAddFollowUp}
                          >
                            {addingFollowUp ? (
                              <>
                                <Loader2
                                  size={18}
                                  strokeWidth={2.25}
                                  className="spinner"
                                  aria-hidden="true"
                                />
                                <span>Adding...</span>
                              </>
                            ) : (
                              <>
                                <CalendarPlus
                                  size={18}
                                  strokeWidth={2.25}
                                  aria-hidden="true"
                                />
                                <span>
                                  {targetFollowUpProfile
                                    ? `Add follow-up to ${targetFollowUpProfile.display_name}'s call card`
                                    : "Add follow-up to call card"}
                                </span>
                              </>
                            )}
                          </button>
                        </div>

                        {followUpNotice ? (
                          <Banner
                            tone={followUpNotice.tone}
                            onDismiss={() => setFollowUpNotice(null)}
                          >
                            <span className="docs-wrap-anywhere">
                              {followUpNotice.text}
                            </span>
                          </Banner>
                        ) : null}
                      </div>
                    ) : null}

                    <p className="type-body-small m0 muted docs-inline-disclaimer prose-measure">
                      {activeDisclaimer}
                    </p>
                  </>
                )}
              </div>
            </article>
          </div>
        </section>
      ) : null}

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
              Delete document?
            </h2>
            <p className="type-body-medium m0 muted prose-measure docs-wrap-anywhere">
              This removes {pendingDelete.original_filename}, its extracted OCR text, explanation, uploaded file, and any cached read-aloud audio.
            </p>
            {deleteError ? (
              <Banner tone="error">
                <span className="docs-wrap-anywhere">{deleteError}</span>
              </Banner>
            ) : null}
            <div className="docs-action-row">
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
                    <span>Delete document</span>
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
