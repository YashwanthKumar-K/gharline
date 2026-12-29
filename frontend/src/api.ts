import type {
  AddDocumentFollowUpInput,
  ApplyDebriefInput,
  ApplyDebriefResponse,
  AutoDebriefDraft,
  BadgeInfo,
  CallCard,
  CallCardOpener,
  CallLog,
  CallLogCreateInput,
  CallLogCreateResponse,
  CallLogDeleteResponse,
  CallRecording,
  CallRecordingDetail,
  CallRecordingStatus,
  CreateProfileInput,
  CreateReminderInput,
  DailyNudgeResponse,
  Debrief,
  DebriefCreateResponse,
  DocKind,
  DocumentExtractedFields,
  DocumentReadAloudResponse,
  DocumentRecord,
  DocumentStatus,
  FamilyProfile,
  FetchDailyNudgeInput,
  FetchProfileCommentInput,
  HealthResponse,
  ItemKind,
  ItemStatus,
  LanguageInfo,
  MemorySnippet,
  OpenItem,
  ProfileCommentResponse,
  ProgressCounts,
  ProgressResponse,
  ProposedNewOpenItem,
  ReadAloudResponse,
  ReminderChannelPref,
  ReminderRecord,
  ReminderRecurrence,
  SpeakerOption,
  SpeakersResponse,
  Story,
  StoryCreateInput,
  StoryCreateResponse,
  StoryDeleteResponse,
  StoryUpdateInput,
  StreakInfo,
  TelemetryPillarBreakdown,
  TelemetrySummary,
  TranscriptSegment,
  UpdateProfileInput,
  UpdateReminderInput,
  VoiceNote,
  VoiceNoteCreateResponse,
} from "./types";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as {
      detail?: string | Array<{ msg?: string }>;
      error?: string;
      message?: string;
    };
    if (typeof body.detail === "string" && body.detail.trim()) {
      return body.detail;
    }
    if (Array.isArray(body.detail) && body.detail[0]?.msg) {
      return body.detail[0].msg;
    }
    if (body.error) return body.error;
    if (body.message) return body.message;
  } catch {
    // Non-JSON error body
  }
  if (response.status === 502 || response.status === 503 || response.status === 504) {
    return "The backend server is not reachable. Start FastAPI on port 8000 and retry.";
  }
  return `Request failed (${response.status}). Check your connection and retry.`;
}

const DEMO_PASSCODE_STORAGE_KEY = "gharline-demo-passcode";

export function getStoredDemoPasscode(): string {
  try {
    return sessionStorage.getItem(DEMO_PASSCODE_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setStoredDemoPasscode(value: string): void {
  try {
    const trimmed = value.trim();
    if (trimmed) {
      sessionStorage.setItem(DEMO_PASSCODE_STORAGE_KEY, trimmed);
    } else {
      sessionStorage.removeItem(DEMO_PASSCODE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restrictions
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  const passcode = getStoredDemoPasscode();
  if (passcode && !headers.has("X-Demo-Passcode")) {
    headers.set("X-Demo-Passcode", passcode);
  }
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers });
  } catch {
    throw new ApiError(
      "Could not connect to the backend. Start FastAPI on port 8000 and retry.",
      0
    );
  }
  if (!response.ok) {
    throw new ApiError(await parseErrorMessage(response), response.status);
  }
  return (await response.json()) as T;
}

function parseJsonArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeSpeakerOption(raw: string | SpeakerOption | Record<string, unknown>): SpeakerOption {
  if (typeof raw === "string") {
    const parts = raw.split("_");
    const name = parts[0] ? parts[0].charAt(0).toUpperCase() + parts[0].slice(1) : raw;
    const style = parts.length >= 3 ? parts.slice(2).join(" ") : parts.slice(1).join(" ");
    return {
      id: raw,
      label: style ? `${name} (${style})` : name,
      style: style || undefined,
      is_fallback: false,
    };
  }
  const rec = raw as Record<string, unknown>;
  const id = String(rec.id ?? "");
  return {
    id,
    label: String(rec.label ?? id),
    style: typeof rec.style === "string" ? rec.style : undefined,
    language_code: typeof rec.language_code === "string" ? rec.language_code : undefined,
    is_fallback: Boolean(rec.is_fallback),
  };
}

function normalizeMemorySnippet(raw: Record<string, unknown>): MemorySnippet {
  return {
    id: String(raw.id ?? ""),
    text: String(raw.text ?? ""),
    created_at: String(raw.created_at ?? ""),
    source_ref: typeof raw.source_ref === "string" ? raw.source_ref : undefined,
  };
}

function normalizeProfile(raw: Record<string, unknown>): FamilyProfile {
  const memoryRaw = parseJsonArray<Record<string, unknown>>(
    raw.memory_snippets ?? raw.memory_snippets_json
  );
  const memory_snippets = memoryRaw.map(normalizeMemorySnippet);
  return {
    id: String(raw.id ?? ""),
    display_name: String(raw.display_name ?? ""),
    relationship: String(raw.relationship ?? ""),
    language_code: String(raw.language_code ?? "te-IN"),
    language_name: typeof raw.language_name === "string" ? raw.language_name : undefined,
    native_name: typeof raw.native_name === "string" ? raw.native_name : undefined,
    tone_pref: String(raw.tone_pref ?? "warm_respectful"),
    preferred_speaker: String(raw.preferred_speaker ?? ""),
    phone_number: typeof raw.phone_number === "string" ? raw.phone_number : "",
    call_goal_days:
      typeof raw.call_goal_days === "number" && Number.isFinite(raw.call_goal_days)
        ? Math.max(1, Math.min(30, Math.round(raw.call_goal_days)))
        : 2,
    memory_snippets,
    memory_count:
      typeof raw.memory_count === "number" ? raw.memory_count : memory_snippets.length,
    last_call_at: typeof raw.last_call_at === "string" ? raw.last_call_at : null,
    open_item_count:
      typeof raw.open_item_count === "number" ? raw.open_item_count : undefined,
    is_sample:
      typeof raw.is_sample === "boolean" || typeof raw.is_sample === "number"
        ? raw.is_sample
        : undefined,
    created_at: typeof raw.created_at === "string" ? raw.created_at : undefined,
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : undefined,
  };
}

function normalizeLanguage(raw: Record<string, unknown>): LanguageInfo {
  const speakersRaw = parseJsonArray<string | SpeakerOption | Record<string, unknown>>(
    raw.speakers
  );
  return {
    code: String(raw.code ?? ""),
    name: String(raw.name ?? ""),
    native_name: String(raw.native_name ?? raw.name ?? ""),
    mix_label: String(raw.mix_label ?? ""),
    tone_note: typeof raw.tone_note === "string" ? raw.tone_note : undefined,
    default_speaker: String(raw.default_speaker ?? ""),
    has_native_speakers:
      typeof raw.has_native_speakers === "boolean" ? raw.has_native_speakers : true,
    speakers: speakersRaw.map(normalizeSpeakerOption),
  };
}

function normalizeOpenItem(raw: Record<string, unknown>): OpenItem {
  const titleLocal =
    typeof raw.title_local === "string"
      ? raw.title_local
      : typeof raw.title_te === "string"
        ? raw.title_te
        : null;
  const titleTe = typeof raw.title_te === "string" ? raw.title_te : titleLocal;
  return {
    id: String(raw.id ?? ""),
    profile_id: String(raw.profile_id ?? ""),
    language_code:
      typeof raw.language_code === "string" ? raw.language_code : null,
    title_en: String(raw.title_en ?? ""),
    title_local: titleLocal,
    title_te: titleTe,
    item_kind: (raw.item_kind as ItemKind) ?? "follow_up",
    status: (raw.status as ItemStatus) ?? "open",
    source_type: String(raw.source_type ?? "manual"),
    source_id: typeof raw.source_id === "string" ? raw.source_id : null,
    resolved_by_debrief:
      typeof raw.resolved_by_debrief === "string" ? raw.resolved_by_debrief : null,
    due_hint: typeof raw.due_hint === "string" ? raw.due_hint : null,
    created_at: String(raw.created_at ?? ""),
    resolved_at: typeof raw.resolved_at === "string" ? raw.resolved_at : null,
  };
}

function normalizeVoiceNote(raw: Record<string, unknown>): VoiceNote {
  return {
    id: String(raw.id ?? ""),
    profile_id: String(raw.profile_id ?? ""),
    input_kind: raw.input_kind === "audio" ? "audio" : "text",
    duration_sec: typeof raw.duration_sec === "number" ? raw.duration_sec : null,
    transcript_raw: String(raw.transcript_raw ?? ""),
    stt_model: typeof raw.stt_model === "string" ? raw.stt_model : null,
    stt_mode: typeof raw.stt_mode === "string" ? raw.stt_mode : null,
    language_detected:
      typeof raw.language_detected === "string" ? raw.language_detected : null,
    moments: parseJsonArray<string>(raw.moments ?? raw.moments_json),
    created_at: String(raw.created_at ?? ""),
  };
}

function normalizeOpener(raw: Record<string, unknown>): CallCardOpener {
  const localText = String(raw.local ?? raw.te ?? "");
  const teText = String(raw.te ?? raw.local ?? "");
  return {
    en: String(raw.en ?? ""),
    local: localText,
    te: teText,
    open_item_id:
      typeof raw.open_item_id === "string" ? raw.open_item_id : null,
  };
}

function normalizeCallCard(raw: Record<string, unknown>): CallCard {
  const openersRaw = parseJsonArray<Record<string, unknown>>(
    raw.openers ?? raw.openers_json
  );
  const scriptLocal = String(raw.script_local ?? raw.script_te ?? "");
  const scriptTe = String(raw.script_te ?? raw.script_local ?? "");
  return {
    id: String(raw.id ?? ""),
    profile_id: String(raw.profile_id ?? ""),
    language_code:
      typeof raw.language_code === "string" ? raw.language_code : null,
    title: String(raw.title ?? "Call card"),
    openers: openersRaw.map(normalizeOpener),
    script_en: String(raw.script_en ?? ""),
    script_local: scriptLocal,
    script_te: scriptTe,
    translation_model:
      typeof raw.translation_model === "string" ? raw.translation_model : null,
    tts_model: typeof raw.tts_model === "string" ? raw.tts_model : null,
    tts_speaker: typeof raw.tts_speaker === "string" ? raw.tts_speaker : null,
    audio_url: typeof raw.audio_url === "string" ? raw.audio_url : null,
    tts_audio_mime:
      typeof raw.tts_audio_mime === "string" ? raw.tts_audio_mime : null,
    tts_char_count:
      typeof raw.tts_char_count === "number" ? raw.tts_char_count : null,
    included_item_ids: parseJsonArray<string>(
      raw.included_item_ids ?? raw.included_item_ids_json
    ),
    created_at: String(raw.created_at ?? ""),
  };
}

function normalizeDebrief(raw: Record<string, unknown>): Debrief {
  const summaryLocal =
    typeof raw.summary_local === "string"
      ? raw.summary_local
      : typeof raw.summary_te === "string"
        ? raw.summary_te
        : null;
  const summaryTe =
    typeof raw.summary_te === "string" ? raw.summary_te : summaryLocal;
  return {
    id: String(raw.id ?? ""),
    profile_id: String(raw.profile_id ?? ""),
    language_code:
      typeof raw.language_code === "string" ? raw.language_code : null,
    summary_en: String(raw.summary_en ?? ""),
    summary_local: summaryLocal,
    summary_te: summaryTe,
    resolved_item_ids: parseJsonArray<string>(
      raw.resolved_item_ids ?? raw.resolved_item_ids_json
    ),
    created_item_ids: parseJsonArray<string>(
      raw.created_item_ids ?? raw.created_item_ids_json
    ),
    raw_input: String(raw.raw_input ?? ""),
    input_kind: raw.input_kind === "audio" ? "audio" : "text",
    created_at: String(raw.created_at ?? ""),
  };
}

function normalizeTelemetrySummary(raw: Record<string, unknown>): TelemetrySummary {
  const byPillarRaw = raw.by_pillar;
  const by_pillar: TelemetryPillarBreakdown[] = Array.isArray(byPillarRaw)
    ? byPillarRaw.map((entry) => {
        const rec = entry as Record<string, unknown>;
        return {
          product_pillar: String(rec.product_pillar ?? rec.pillar ?? "other"),
          calls: Number(rec.calls ?? rec.count ?? 0),
          cache_hits: Number(rec.cache_hits ?? 0),
          estimated_inr: Number(rec.estimated_inr ?? rec.total_inr ?? 0),
          model_ids: Array.isArray(rec.model_ids)
            ? rec.model_ids.map(String)
            : undefined,
        };
      })
    : byPillarRaw && typeof byPillarRaw === "object"
      ? Object.entries(byPillarRaw as Record<string, unknown>).map(([pillar, val]) => {
          const rec = (val ?? {}) as Record<string, unknown>;
          return {
            product_pillar: pillar,
            calls: Number(rec.calls ?? rec.count ?? 0),
            cache_hits: Number(rec.cache_hits ?? 0),
            estimated_inr: Number(rec.estimated_inr ?? rec.total_inr ?? 0),
            model_ids: Array.isArray(rec.model_ids)
              ? rec.model_ids.map(String)
              : undefined,
          };
        })
      : [];

  return {
    total_inr: Number(raw.total_inr ?? 0),
    budget_inr: Number(raw.budget_inr ?? 1000),
    remaining_inr: Number(raw.remaining_inr ?? 1000),
    by_pillar,
    recent_events: Array.isArray(raw.recent_events)
      ? (raw.recent_events as TelemetrySummary["recent_events"])
      : [],
  };
}

export function formatSpeakerLabel(speaker: string | SpeakerOption): {
  id: string;
  label: string;
  isFallback: boolean;
} {
  const normalized = normalizeSpeakerOption(speaker);
  return {
    id: normalized.id,
    label: normalized.is_fallback
      ? `${normalized.label} (fallback voice)`
      : normalized.label,
    isFallback: Boolean(normalized.is_fallback),
  };
}

export function toHtmlLang(languageCode: string | null | undefined): string {
  if (!languageCode) return "en";
  if (languageCode === "od-IN") return "or";
  return languageCode.split("-")[0] || "en";
}

export function detectIndicLang(
  text: string,
  fallbackLang?: string
): string | undefined {
  if (/[\u0C00-\u0C7F]/.test(text)) return "te";
  if (/[\u0900-\u097F]/.test(text)) {
    return fallbackLang === "mr" ? "mr" : "hi";
  }
  if (/[\u0B80-\u0BFF]/.test(text)) return "ta";
  if (/[\u0C80-\u0CFF]/.test(text)) return "kn";
  if (/[\u0D00-\u0D7F]/.test(text)) return "ml";
  if (/[\u0980-\u09FF]/.test(text)) return "bn";
  if (/[\u0A80-\u0AFF]/.test(text)) return "gu";
  if (/[\u0A00-\u0A7F]/.test(text)) return "pa";
  if (/[\u0B00-\u0B7F]/.test(text)) return "or";
  return undefined;
}

export async function getHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/api/health");
}

export async function getTelemetrySummary(): Promise<TelemetrySummary> {
  const raw = await requestJson<Record<string, unknown>>("/api/telemetry/summary");
  return normalizeTelemetrySummary(raw);
}

export async function fetchLanguages(): Promise<LanguageInfo[]> {
  const data = await requestJson<unknown>("/api/languages");
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as { languages?: unknown[] }).languages)
      ? (data as { languages: unknown[] }).languages
      : [];
  return items.map((item) => normalizeLanguage(item as Record<string, unknown>));
}

export async function fetchSpeakers(languageCode?: string): Promise<SpeakersResponse> {
  const url = languageCode
    ? `/api/speakers?language_code=${encodeURIComponent(languageCode)}`
    : "/api/speakers";
  const raw = await requestJson<Record<string, unknown>>(url);
  const list = parseJsonArray<string | SpeakerOption | Record<string, unknown>>(
    raw.speakers
  );
  return {
    speakers: list.map(normalizeSpeakerOption),
    tts_provider: String(raw.tts_provider ?? "public"),
    model_label: String(raw.model_label ?? "bulbul:v4-flash"),
    language_code:
      typeof raw.language_code === "string" ? raw.language_code : languageCode,
    has_native_speakers:
      typeof raw.has_native_speakers === "boolean"
        ? raw.has_native_speakers
        : undefined,
  };
}

export async function getProfiles(): Promise<FamilyProfile[]> {
  const data = await requestJson<unknown>("/api/profiles");
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as { profiles?: unknown[] }).profiles)
      ? (data as { profiles: unknown[] }).profiles
      : [];
  return items.map((item) => normalizeProfile(item as Record<string, unknown>));
}

export async function createProfile(
  input: CreateProfileInput
): Promise<FamilyProfile> {
  const raw = await requestJson<Record<string, unknown>>("/api/profiles", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const profileObj = (raw.profile ?? raw) as Record<string, unknown>;
  return normalizeProfile(profileObj);
}

export async function updateProfile(
  profileId: string,
  input: UpdateProfileInput
): Promise<FamilyProfile> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/profiles/${encodeURIComponent(profileId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }
  );
  const profileObj = (raw.profile ?? raw) as Record<string, unknown>;
  return normalizeProfile(profileObj);
}

export async function deleteProfile(profileId: string): Promise<void> {
  await requestJson<unknown>(`/api/profiles/${encodeURIComponent(profileId)}`, {
    method: "DELETE",
  });
}

export async function addMemory(
  profileId: string,
  text: string
): Promise<{ memory: MemorySnippet | null; profile: FamilyProfile | null }> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/profiles/${encodeURIComponent(profileId)}/memories`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    }
  );
  const memoryObj =
    raw.memory && typeof raw.memory === "object"
      ? normalizeMemorySnippet(raw.memory as Record<string, unknown>)
      : typeof raw.text === "string"
        ? normalizeMemorySnippet(raw)
        : null;
  const profileObj =
    raw.profile && typeof raw.profile === "object"
      ? normalizeProfile(raw.profile as Record<string, unknown>)
      : null;
  return { memory: memoryObj, profile: profileObj };
}

export async function deleteMemory(
  profileId: string,
  memoryId: string
): Promise<void> {
  await requestJson<unknown>(
    `/api/profiles/${encodeURIComponent(profileId)}/memories/${encodeURIComponent(memoryId)}`,
    { method: "DELETE" }
  );
}

export async function getVoiceNotes(profileId: string): Promise<VoiceNote[]> {
  const data = await requestJson<unknown>(
    `/api/voice-notes?profile_id=${encodeURIComponent(profileId)}`
  );
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as { voice_notes?: unknown[] }).voice_notes)
      ? (data as { voice_notes: unknown[] }).voice_notes
      : [];
  return items.map((item) => normalizeVoiceNote(item as Record<string, unknown>));
}

export async function createTextVoiceNote(
  profileId: string,
  text: string
): Promise<VoiceNoteCreateResponse> {
  const raw = await requestJson<Record<string, unknown>>("/api/voice-notes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile_id: profileId, text }),
  });
  const noteObj = (raw.voice_note ?? raw) as Record<string, unknown>;
  const openItems = Array.isArray(raw.open_items)
    ? raw.open_items.map((item) => normalizeOpenItem(item as Record<string, unknown>))
    : [];
  return {
    voice_note: normalizeVoiceNote(noteObj),
    open_items: openItems,
    skipped_duplicates:
      typeof raw.skipped_duplicates === "number" ? raw.skipped_duplicates : 0,
  };
}

export async function createAudioVoiceNote(
  profileId: string,
  audioBlob: Blob,
  filename: string,
  mode = "codemix",
  languageCode?: string
): Promise<VoiceNoteCreateResponse> {
  const form = new FormData();
  form.append("audio", audioBlob, filename);
  form.append("profile_id", profileId);
  form.append("mode", mode);
  if (languageCode) form.append("language_code", languageCode);
  const raw = await requestJson<Record<string, unknown>>("/api/voice-notes", {
    method: "POST",
    body: form,
  });
  const noteObj = (raw.voice_note ?? raw) as Record<string, unknown>;
  const openItems = Array.isArray(raw.open_items)
    ? raw.open_items.map((item) => normalizeOpenItem(item as Record<string, unknown>))
    : [];
  return {
    voice_note: normalizeVoiceNote(noteObj),
    open_items: openItems,
    skipped_duplicates:
      typeof raw.skipped_duplicates === "number" ? raw.skipped_duplicates : 0,
  };
}

export async function getOpenItems(
  profileId: string,
  status?: ItemStatus
): Promise<OpenItem[]> {
  const params = new URLSearchParams({ profile_id: profileId });
  if (status) params.set("status", status);
  const data = await requestJson<unknown>(
    `/api/open-items?${params.toString()}`
  );
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as { open_items?: unknown[] }).open_items)
      ? (data as { open_items: unknown[] }).open_items
      : [];
  return items.map((item) => normalizeOpenItem(item as Record<string, unknown>));
}

export async function createOpenItem(payload: {
  profile_id: string;
  title_en: string;
  title_te?: string | null;
  item_kind: ItemKind;
  due_hint?: string | null;
}): Promise<OpenItem> {
  const raw = await requestJson<Record<string, unknown>>("/api/open-items", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return normalizeOpenItem(raw);
}

export async function updateOpenItem(
  itemId: string,
  payload: {
    status?: ItemStatus;
    title_en?: string;
    title_te?: string | null;
    due_hint?: string | null;
  }
): Promise<OpenItem> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/open-items/${encodeURIComponent(itemId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  return normalizeOpenItem(raw);
}

export async function getCallCards(profileId: string): Promise<CallCard[]> {
  const data = await requestJson<unknown>(
    `/api/call-cards?profile_id=${encodeURIComponent(profileId)}`
  );
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as { call_cards?: unknown[] }).call_cards)
      ? (data as { call_cards: unknown[] }).call_cards
      : [];
  return items.map((item) => normalizeCallCard(item as Record<string, unknown>));
}

export async function generateCallCard(profileId: string): Promise<CallCard> {
  const raw = await requestJson<Record<string, unknown>>("/api/call-cards", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile_id: profileId }),
  });
  const cardObj = (raw.call_card ?? raw) as Record<string, unknown>;
  return normalizeCallCard(cardObj);
}

export async function updateCallCardScript(
  cardId: string,
  scriptLocal: string
): Promise<CallCard> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/call-cards/${encodeURIComponent(cardId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ script_te: scriptLocal }),
    }
  );
  const cardObj = (raw.call_card ?? raw) as Record<string, unknown>;
  return normalizeCallCard(cardObj);
}

export async function readCallCardAloud(
  cardId: string,
  options?: { speaker?: string; pace?: number }
): Promise<ReadAloudResponse> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/call-cards/${encodeURIComponent(cardId)}/read-aloud`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options ?? {}),
    }
  );
  const cardObj = (raw.card ?? raw.call_card ?? raw) as Record<string, unknown>;
  const normalizedCard = normalizeCallCard(cardObj);
  return {
    call_card: normalizedCard,
    audio_url: String(
      raw.audio_url ??
        normalizedCard.audio_url ??
        `/api/call-cards/${encodeURIComponent(cardId)}/audio`
    ),
    cache_hit: Boolean(raw.cache_hit),
    model_label: String(raw.model_label ?? normalizedCard.tts_model ?? "bulbul:v4-flash"),
    speaker: normalizedCard.tts_speaker ?? undefined,
    estimated_inr:
      typeof raw.estimated_inr === "number" ? raw.estimated_inr : null,
    latency_ms: typeof raw.latency_ms === "number" ? raw.latency_ms : null,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map(String) : [],
  };
}

export async function getDebriefs(profileId: string): Promise<Debrief[]> {
  const data = await requestJson<unknown>(
    `/api/debriefs?profile_id=${encodeURIComponent(profileId)}`
  );
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as { debriefs?: unknown[] }).debriefs)
      ? (data as { debriefs: unknown[] }).debriefs
      : [];
  return items.map((item) => normalizeDebrief(item as Record<string, unknown>));
}

export async function createTextDebrief(
  profileId: string,
  text: string
): Promise<DebriefCreateResponse> {
  const raw = await requestJson<Record<string, unknown>>("/api/debriefs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile_id: profileId, text }),
  });
  const debriefObj = (raw.debrief ?? raw) as Record<string, unknown>;
  return {
    debrief: normalizeDebrief(debriefObj),
    resolved_item_ids: Array.isArray(raw.resolved_item_ids)
      ? raw.resolved_item_ids.map(String)
      : [],
    created_items: Array.isArray(raw.created_items)
      ? raw.created_items.map((item) => normalizeOpenItem(item as Record<string, unknown>))
      : [],
  };
}

export async function createAudioDebrief(
  profileId: string,
  audioBlob: Blob,
  filename: string,
  languageCode?: string
): Promise<DebriefCreateResponse> {
  const form = new FormData();
  form.append("audio", audioBlob, filename);
  form.append("profile_id", profileId);
  if (languageCode) form.append("language_code", languageCode);
  const raw = await requestJson<Record<string, unknown>>("/api/debriefs", {
    method: "POST",
    body: form,
  });
  const debriefObj = (raw.debrief ?? raw) as Record<string, unknown>;
  return {
    debrief: normalizeDebrief(debriefObj),
    resolved_item_ids: Array.isArray(raw.resolved_item_ids)
      ? raw.resolved_item_ids.map(String)
      : [],
    created_items: Array.isArray(raw.created_items)
      ? raw.created_items.map((item) => normalizeOpenItem(item as Record<string, unknown>))
      : [],
  };
}

/* ============================================================
   Layer 3 — Consented Call Recordings & Draft Auto-Debrief
   ============================================================ */
function parseJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Ignore malformed JSON string
    }
  }
  return {};
}

function normalizeSpeakerLabels(value: unknown): Record<string, string> {
  const obj = parseJsonObject(value);
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === "string" && val.trim()) {
      result[String(key)] = val.trim();
    }
  }
  return result;
}

const VALID_JOB_STATUSES = new Set<CallRecordingStatus>([
  "uploaded",
  "submitted",
  "processing",
  "completed",
  "partially_completed",
  "failed",
]);

function normalizeJobStatus(value: unknown): CallRecordingStatus {
  const str = String(value ?? "uploaded").toLowerCase() as CallRecordingStatus;
  if (str === ("partiallycompleted" as CallRecordingStatus)) {
    return "partially_completed";
  }
  return VALID_JOB_STATUSES.has(str) ? str : "uploaded";
}

function normalizeTranscriptSegment(raw: Record<string, unknown>): TranscriptSegment {
  return {
    id: String(raw.id ?? ""),
    call_recording_id: String(raw.call_recording_id ?? ""),
    segment_index: Number(raw.segment_index ?? 0),
    speaker_raw_id: String(raw.speaker_raw_id ?? "0"),
    start_sec: typeof raw.start_sec === "number" ? raw.start_sec : null,
    end_sec: typeof raw.end_sec === "number" ? raw.end_sec : null,
    text: String(raw.text ?? ""),
    language_code:
      typeof raw.language_code === "string" ? raw.language_code : null,
  };
}

function normalizeProposedNewItem(raw: Record<string, unknown>): ProposedNewOpenItem {
  const titleLocal =
    typeof raw.title_local === "string"
      ? raw.title_local
      : typeof raw.title_te === "string"
        ? raw.title_te
        : null;
  const titleTe = typeof raw.title_te === "string" ? raw.title_te : titleLocal;
  const rawKind = String(raw.item_kind ?? "follow_up");
  const item_kind: ItemKind =
    rawKind === "share_update" ||
    rawKind === "question" ||
    rawKind === "doc_check" ||
    rawKind === "follow_up"
      ? rawKind
      : "follow_up";
  return {
    title_en: String(raw.title_en ?? ""),
    title_local: titleLocal,
    title_te: titleTe,
    item_kind,
    due_hint: typeof raw.due_hint === "string" ? raw.due_hint : null,
  };
}

function normalizeAutoDebriefDraft(raw: Record<string, unknown>): AutoDebriefDraft {
  const summaryLocal =
    typeof raw.summary_local === "string"
      ? raw.summary_local
      : typeof raw.summary_te === "string"
        ? raw.summary_te
        : null;
  const summaryTe =
    typeof raw.summary_te === "string" ? raw.summary_te : summaryLocal;
  const newItemsRaw = parseJsonArray<Record<string, unknown>>(
    raw.new_items ?? raw.new_items_json
  );
  const newMemoriesRaw = parseJsonArray<unknown>(
    raw.new_memories ?? raw.new_memories_json
  );
  return {
    id: String(raw.id ?? ""),
    profile_id: String(raw.profile_id ?? ""),
    call_recording_id:
      typeof raw.call_recording_id === "string" ? raw.call_recording_id : null,
    source: String(raw.source ?? "auto_diarized"),
    status: String(raw.status ?? "draft"),
    raw_notes: String(raw.raw_notes ?? raw.raw_input ?? ""),
    summary_en: String(raw.summary_en ?? ""),
    summary_local: summaryLocal,
    summary_te: summaryTe,
    resolved_item_ids: parseJsonArray<string>(
      raw.resolved_item_ids ?? raw.resolved_item_ids_json
    ).map(String),
    new_items: newItemsRaw.map(normalizeProposedNewItem),
    new_memories: newMemoriesRaw.map((entry) => String(entry)).filter(Boolean),
    created_at: String(raw.created_at ?? ""),
    applied_at: typeof raw.applied_at === "string" ? raw.applied_at : null,
  };
}

function normalizeCallRecording(raw: Record<string, unknown>): CallRecording {
  const audioDeletedAt =
    typeof raw.audio_deleted_at === "string" ? raw.audio_deleted_at : null;
  return {
    id: String(raw.id ?? ""),
    profile_id: String(raw.profile_id ?? ""),
    consent_confirmed: Boolean(raw.consent_confirmed),
    consent_confirmed_at: String(raw.consent_confirmed_at ?? ""),
    consent_note: String(raw.consent_note ?? ""),
    delete_audio_after:
      raw.delete_audio_after === undefined
        ? true
        : Boolean(raw.delete_audio_after),
    audio_deleted: Boolean(raw.audio_deleted ?? audioDeletedAt),
    audio_deleted_at: audioDeletedAt,
    duration_sec:
      typeof raw.duration_sec === "number" ? raw.duration_sec : null,
    num_speakers_hint:
      typeof raw.num_speakers_hint === "number" ? raw.num_speakers_hint : null,
    provider_job_id:
      typeof raw.provider_job_id === "string" ? raw.provider_job_id : null,
    job_status: normalizeJobStatus(raw.job_status),
    error_message:
      typeof raw.error_message === "string" ? raw.error_message : null,
    debrief_error:
      typeof raw.debrief_error === "string" ? raw.debrief_error : null,
    stt_model: typeof raw.stt_model === "string" ? raw.stt_model : null,
    speaker_labels: normalizeSpeakerLabels(
      raw.speaker_labels ?? raw.speaker_labels_json
    ),
    segment_count: Number(raw.segment_count ?? 0),
    speaker_count: Number(raw.speaker_count ?? 0),
    debrief_id: typeof raw.debrief_id === "string" ? raw.debrief_id : null,
    debrief_status:
      typeof raw.debrief_status === "string" ? raw.debrief_status : null,
    is_sample: Boolean(raw.is_sample),
    created_at: String(raw.created_at ?? ""),
    completed_at:
      typeof raw.completed_at === "string" ? raw.completed_at : null,
  };
}

function normalizeCallRecordingDetail(
  raw: Record<string, unknown>
): CallRecordingDetail {
  const recObj = (raw.call_recording ?? raw.recording ?? raw) as Record<
    string,
    unknown
  >;
  const base = normalizeCallRecording(recObj);
  const segsRaw = parseJsonArray<Record<string, unknown>>(
    raw.segments ?? recObj.segments
  );
  const segments = segsRaw
    .map(normalizeTranscriptSegment)
    .sort((a, b) => a.segment_index - b.segment_index);
  const debriefRaw = raw.debrief ?? recObj.debrief;
  const debrief =
    debriefRaw && typeof debriefRaw === "object"
      ? normalizeAutoDebriefDraft(debriefRaw as Record<string, unknown>)
      : null;
  const debriefError =
    typeof raw.debrief_error === "string"
      ? raw.debrief_error
      : base.debrief_error;
  const pollError =
    typeof raw.poll_error === "string" ? raw.poll_error : null;
  const detectedSpeakers =
    segments.length > 0
      ? new Set(segments.map((s) => s.speaker_raw_id)).size
      : base.speaker_count;
  return {
    ...base,
    segment_count: segments.length || base.segment_count,
    speaker_count: detectedSpeakers,
    debrief_id: debrief?.id ?? base.debrief_id,
    debrief_status: debrief?.status ?? base.debrief_status,
    debrief_error: debriefError,
    poll_error: pollError,
    segments,
    debrief,
  };
}

export async function listCallRecordings(
  profileId?: string
): Promise<CallRecording[]> {
  const url = profileId
    ? `/api/call-recordings?profile_id=${encodeURIComponent(profileId)}`
    : "/api/call-recordings";
  const data = await requestJson<unknown>(url);
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as { call_recordings?: unknown[] }).call_recordings)
      ? (data as { call_recordings: unknown[] }).call_recordings
      : Array.isArray((data as { recordings?: unknown[] }).recordings)
        ? (data as { recordings: unknown[] }).recordings
        : [];
  return items.map((item) =>
    normalizeCallRecording(item as Record<string, unknown>)
  );
}

export async function getCallRecording(
  id: string
): Promise<CallRecordingDetail> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/call-recordings/${encodeURIComponent(id)}`
  );
  return normalizeCallRecordingDetail(raw);
}

export async function createCallRecording(
  formData: FormData
): Promise<CallRecordingDetail> {
  const raw = await requestJson<Record<string, unknown>>(
    "/api/call-recordings",
    {
      method: "POST",
      body: formData,
    }
  );
  return normalizeCallRecordingDetail(raw);
}

export async function renameRecordingSpeakers(
  id: string,
  labels: Record<string, string>
): Promise<CallRecording> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/call-recordings/${encodeURIComponent(id)}/speakers`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ labels }),
    }
  );
  const recObj = (raw.call_recording ?? raw.recording ?? raw) as Record<
    string,
    unknown
  >;
  return normalizeCallRecording({
    ...recObj,
    speaker_labels: raw.speaker_labels ?? recObj.speaker_labels ?? labels,
  });
}

export async function applyRecordingDebrief(
  id: string,
  payload: ApplyDebriefInput
): Promise<ApplyDebriefResponse> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/call-recordings/${encodeURIComponent(id)}/debrief/apply`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  const debriefObj = (raw.debrief ?? {}) as Record<string, unknown>;
  const createdRaw = Array.isArray(raw.created_items) ? raw.created_items : [];
  const memoriesRaw = Array.isArray(raw.added_memories) ? raw.added_memories : [];
  return {
    debrief: normalizeAutoDebriefDraft(debriefObj),
    already_applied: Boolean(raw.already_applied),
    resolved_item_ids: Array.isArray(raw.resolved_item_ids)
      ? raw.resolved_item_ids.map(String)
      : [],
    created_items: createdRaw.map((item) =>
      normalizeOpenItem(item as Record<string, unknown>)
    ),
    added_memories: memoriesRaw.map((entry) =>
      typeof entry === "string"
        ? { id: "", text: entry, created_at: "" }
        : normalizeMemorySnippet((entry ?? {}) as Record<string, unknown>)
    ),
    last_call_at:
      typeof raw.last_call_at === "string" ? raw.last_call_at : null,
  };
}

export async function discardRecordingDebrief(id: string): Promise<void> {
  await requestJson<unknown>(
    `/api/call-recordings/${encodeURIComponent(id)}/debrief/discard`,
    { method: "POST" }
  );
}

export async function retryRecordingDebrief(
  id: string
): Promise<AutoDebriefDraft | null> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/call-recordings/${encodeURIComponent(id)}/debrief/retry`,
    { method: "POST" }
  );
  const debriefObj = raw.debrief ?? raw;
  if (debriefObj && typeof debriefObj === "object") {
    return normalizeAutoDebriefDraft(debriefObj as Record<string, unknown>);
  }
  return null;
}

export async function deleteCallRecording(id: string): Promise<void> {
  await requestJson<unknown>(
    `/api/call-recordings/${encodeURIComponent(id)}`,
    { method: "DELETE" }
  );
}

/* ============================================================
   Layer 4 — Bill / Notice Explainer (Document AI + Plain Summary)
   ============================================================ */
export const DEFAULT_DOCUMENT_DISCLAIMER =
  "AI reading aid only — verify amounts, due dates, account details, and medicine dosages directly against the original document, bank, utility, or doctor.";

const VALID_DOC_KINDS = new Set<DocKind>([
  "electricity",
  "water",
  "bank",
  "hospital",
  "prescription",
  "other",
]);

const VALID_DOCUMENT_STATUSES = new Set<DocumentStatus>([
  "uploaded",
  "processing",
  "completed",
  "partially_completed",
  "failed",
  "rejected",
]);

function normalizeDocKind(value: unknown): DocKind {
  const str = String(value ?? "other").toLowerCase() as DocKind;
  return VALID_DOC_KINDS.has(str) ? str : "other";
}

function normalizeDocumentStatus(value: unknown): DocumentStatus {
  const str = String(value ?? "uploaded").toLowerCase() as DocumentStatus;
  if (str === ("partiallycompleted" as DocumentStatus)) {
    return "partially_completed";
  }
  return VALID_DOCUMENT_STATUSES.has(str) ? str : "uploaded";
}

function toOptionalString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function normalizeDocumentExtractedFields(
  value: unknown
): DocumentExtractedFields {
  const obj = parseJsonObject(value);
  const actionsRaw = parseJsonArray<unknown>(obj.actions);
  const redFlagsRaw = parseJsonArray<unknown>(obj.red_flags);
  return {
    issuer: toOptionalString(obj.issuer),
    amount_inr: toOptionalString(obj.amount_inr),
    due_date: toOptionalString(obj.due_date),
    account_ref: toOptionalString(obj.account_ref),
    actions: actionsRaw.map((entry) => String(entry).trim()).filter(Boolean),
    red_flags: redFlagsRaw.map((entry) => String(entry).trim()).filter(Boolean),
    summary_title: toOptionalString(obj.summary_title),
  };
}

function normalizeDocumentRecord(raw: Record<string, unknown>): DocumentRecord {
  const docObj = (raw.document ?? raw) as Record<string, unknown>;
  const explanationLocal =
    typeof docObj.explanation_local === "string"
      ? docObj.explanation_local
      : typeof docObj.explanation_te === "string"
        ? docObj.explanation_te
        : null;
  const explanationTe =
    typeof docObj.explanation_te === "string"
      ? docObj.explanation_te
      : explanationLocal;
  const disclaimerRaw = toOptionalString(docObj.disclaimer_text ?? raw.disclaimer_text);
  const cacheHitRaw =
    raw.cache_hit !== undefined ? raw.cache_hit : docObj.cache_hit;
  return {
    id: String(docObj.id ?? ""),
    profile_id: toOptionalString(docObj.profile_id),
    language_code: toOptionalString(docObj.language_code),
    doc_kind: normalizeDocKind(docObj.doc_kind),
    original_filename: String(docObj.original_filename ?? "document"),
    file_sha256: String(docObj.file_sha256 ?? ""),
    provider_job_id: toOptionalString(docObj.provider_job_id),
    job_status: normalizeDocumentStatus(docObj.job_status),
    page_count:
      docObj.page_count === null || docObj.page_count === undefined
        ? 0
        : Number(docObj.page_count) || 0,
    raw_ocr_text:
      typeof docObj.raw_ocr_text === "string" ? docObj.raw_ocr_text : null,
    explanation_en:
      typeof docObj.explanation_en === "string" ? docObj.explanation_en : null,
    explanation_local: explanationLocal,
    explanation_te: explanationTe,
    extracted_fields: normalizeDocumentExtractedFields(
      docObj.extracted_fields ?? docObj.extracted_fields_json
    ),
    doc_ai_model: toOptionalString(docObj.doc_ai_model),
    translation_model: toOptionalString(docObj.translation_model),
    tts_model: toOptionalString(docObj.tts_model),
    tts_speaker: toOptionalString(docObj.tts_speaker),
    audio_url: toOptionalString(docObj.audio_url ?? raw.audio_url),
    disclaimer_text: disclaimerRaw ?? DEFAULT_DOCUMENT_DISCLAIMER,
    cache_hit: Boolean(cacheHitRaw),
    is_sample: Boolean(docObj.is_sample),
    error_message: toOptionalString(docObj.error_message),
    explanation_error: toOptionalString(
      raw.explanation_error ?? docObj.explanation_error
    ),
    poll_error: toOptionalString(raw.poll_error ?? docObj.poll_error),
    created_at: String(docObj.created_at ?? ""),
    completed_at: toOptionalString(docObj.completed_at),
  };
}

export async function listDocuments(
  profileId?: string
): Promise<DocumentRecord[]> {
  const url = profileId
    ? `/api/documents?profile_id=${encodeURIComponent(profileId)}`
    : "/api/documents";
  const data = await requestJson<unknown>(url);
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as { documents?: unknown[] }).documents)
      ? (data as { documents: unknown[] }).documents
      : [];
  return items.map((item) =>
    normalizeDocumentRecord(item as Record<string, unknown>)
  );
}

export async function getDocument(id: string): Promise<DocumentRecord> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/documents/${encodeURIComponent(id)}`
  );
  return normalizeDocumentRecord(raw);
}

export async function uploadDocument(
  formData: FormData
): Promise<DocumentRecord> {
  const raw = await requestJson<Record<string, unknown>>("/api/documents", {
    method: "POST",
    body: formData,
  });
  return normalizeDocumentRecord(raw);
}

export async function loadSampleDocument(
  sampleKey: "electricity" | "prescription",
  profileId?: string | null
): Promise<DocumentRecord> {
  const payload: Record<string, unknown> = { sample_key: sampleKey };
  if (profileId) payload.profile_id = profileId;
  const raw = await requestJson<Record<string, unknown>>(
    "/api/documents/load-sample",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  return normalizeDocumentRecord(raw);
}

export async function readDocumentAloud(
  id: string,
  speaker?: string,
  pace?: number
): Promise<DocumentReadAloudResponse> {
  const payload: Record<string, unknown> = {};
  if (speaker) payload.speaker = speaker;
  if (typeof pace === "number" && Number.isFinite(pace)) payload.pace = pace;
  const raw = await requestJson<Record<string, unknown>>(
    `/api/documents/${encodeURIComponent(id)}/read-aloud`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  const normalizedDoc = normalizeDocumentRecord(raw);
  return {
    document: normalizedDoc,
    audio_url: String(
      raw.audio_url ??
        normalizedDoc.audio_url ??
        `/api/documents/${encodeURIComponent(id)}/audio`
    ),
    cache_hit: Boolean(raw.cache_hit),
    model_label: String(
      raw.model_label ?? normalizedDoc.tts_model ?? "bulbul:v4-flash"
    ),
    speaker: normalizedDoc.tts_speaker ?? speaker,
    estimated_inr:
      typeof raw.estimated_inr === "number" ? raw.estimated_inr : null,
    latency_ms: typeof raw.latency_ms === "number" ? raw.latency_ms : null,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map(String) : [],
  };
}

export async function addDocumentFollowUp(
  id: string,
  payload: AddDocumentFollowUpInput
): Promise<OpenItem> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/documents/${encodeURIComponent(id)}/add-follow-up`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  const itemObj = (raw.open_item ?? raw.item ?? raw) as Record<string, unknown>;
  return normalizeOpenItem(itemObj);
}

export async function deleteDocument(id: string): Promise<void> {
  await requestJson<unknown>(`/api/documents/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/* ============================================================
   Layer 5 — Honest Call Reminders & RFC 5545 .ics Export
   ============================================================ */
function normalizeReminderRecurrence(value: unknown): ReminderRecurrence {
  return String(value ?? "weekly").toLowerCase() === "once" ? "once" : "weekly";
}

function normalizeReminderChannelPref(value: unknown): ReminderChannelPref {
  return String(value ?? "ics_calendar").toLowerCase() === "in_app_notice"
    ? "in_app_notice"
    : "ics_calendar";
}

function normalizeReminder(raw: Record<string, unknown>): ReminderRecord {
  const rec = (raw.reminder ?? raw) as Record<string, unknown>;
  return {
    id: String(rec.id ?? ""),
    profile_id: String(rec.profile_id ?? ""),
    display_name: toOptionalString(rec.display_name ?? rec.profile_name),
    language_code: toOptionalString(rec.language_code),
    title: String(rec.title ?? ""),
    scheduled_at_iso: String(rec.scheduled_at_iso ?? ""),
    next_occurrence_iso: toOptionalString(rec.next_occurrence_iso),
    timezone: String(rec.timezone ?? "Asia/Kolkata"),
    recurrence: normalizeReminderRecurrence(rec.recurrence),
    channel_pref: normalizeReminderChannelPref(rec.channel_pref),
    notes: typeof rec.notes === "string" ? rec.notes : "",
    is_active: rec.is_active === undefined ? true : Boolean(rec.is_active),
    last_notified_at: toOptionalString(rec.last_notified_at),
    created_at: String(rec.created_at ?? ""),
  };
}

export async function listReminders(
  profileId?: string
): Promise<ReminderRecord[]> {
  const url = profileId
    ? `/api/reminders?profile_id=${encodeURIComponent(profileId)}`
    : "/api/reminders";
  const data = await requestJson<unknown>(url);
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as { reminders?: unknown[] }).reminders)
      ? (data as { reminders: unknown[] }).reminders
      : [];
  return items.map((item) =>
    normalizeReminder(item as Record<string, unknown>)
  );
}

export async function createReminder(
  payload: CreateReminderInput
): Promise<ReminderRecord> {
  const raw = await requestJson<Record<string, unknown>>("/api/reminders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return normalizeReminder(raw);
}

export async function updateReminder(
  id: string,
  payload: UpdateReminderInput
): Promise<ReminderRecord> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/reminders/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  return normalizeReminder(raw);
}

export async function deleteReminder(id: string): Promise<void> {
  await requestJson<unknown>(`/api/reminders/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function getReminderIcsUrl(id: string): string {
  return `/api/reminders/${encodeURIComponent(id)}/calendar.ics`;
}

export async function markReminderNotified(
  id: string
): Promise<ReminderRecord> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/reminders/${encodeURIComponent(id)}/mark-notified`,
    { method: "POST" }
  );
  return normalizeReminder(raw);
}

export async function loadSampleVoiceNote(
  sampleKey: "tenglish" | "hinglish",
  profileId?: string | null
): Promise<VoiceNoteCreateResponse> {
  const payload: Record<string, unknown> = { sample_key: sampleKey };
  if (profileId) payload.profile_id = profileId;
  const raw = await requestJson<Record<string, unknown>>(
    "/api/voice-notes/load-sample",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  const noteObj = (raw.voice_note ?? raw.note ?? raw) as Record<string, unknown>;
  const openItemsRaw = parseJsonArray<Record<string, unknown>>(raw.open_items);
  return {
    voice_note: normalizeVoiceNote(noteObj),
    open_items: openItemsRaw.map(normalizeOpenItem),
    skipped_duplicates:
      typeof raw.skipped_duplicates === "number" ? raw.skipped_duplicates : 0,
  };
}

export async function loadSampleCallRecording(
  sampleKey: "two_speaker_en",
  options: {
    profileId?: string | null;
    consentConfirmed: boolean;
    deleteAudioAfter?: boolean;
    consentNote?: string;
  }
): Promise<CallRecordingDetail> {
  const payload: Record<string, unknown> = {
    sample_key: sampleKey,
    consent_confirmed: options.consentConfirmed,
  };
  if (options.profileId) payload.profile_id = options.profileId;
  if (typeof options.deleteAudioAfter === "boolean") {
    payload.delete_audio_after = options.deleteAudioAfter;
  }
  if (options.consentNote) payload.consent_note = options.consentNote;
  const raw = await requestJson<Record<string, unknown>>(
    "/api/call-recordings/load-sample",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  return normalizeCallRecordingDetail(raw);
}

/* ============================================================
   Phase 1 — Manual Call Logs, Progress/Streaks/Badges & Stories
   ============================================================ */
export function getBrowserTimeZone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return resolved && resolved.trim() ? resolved : "Asia/Kolkata";
  } catch {
    return "Asia/Kolkata";
  }
}

export function getLocalDateIso(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function normalizeCallLog(raw: Record<string, unknown>): CallLog {
  const rec = (raw.call_log ?? raw) as Record<string, unknown>;
  return {
    id: String(rec.id ?? ""),
    profile_id: String(rec.profile_id ?? ""),
    called_at: String(rec.called_at ?? rec.created_at ?? ""),
    local_date: String(rec.local_date ?? ""),
    timezone: String(rec.timezone ?? rec.tz ?? getBrowserTimeZone()),
    note: typeof rec.note === "string" ? rec.note : "",
    created_at: String(rec.created_at ?? rec.called_at ?? ""),
  };
}

function normalizeStreakInfo(raw: Record<string, unknown>): StreakInfo {
  const callDatesRaw = parseJsonArray<unknown>(raw.call_dates);
  return {
    goal_days: Math.max(1, Math.min(30, Number(raw.goal_days ?? 2) || 2)),
    current: Math.max(0, Number(raw.current ?? 0) || 0),
    best: Math.max(0, Number(raw.best ?? 0) || 0),
    days_since_call:
      typeof raw.days_since_call === "number" && Number.isFinite(raw.days_since_call)
        ? raw.days_since_call
        : null,
    last_call_date: toOptionalString(raw.last_call_date),
    next_due_date: toOptionalString(raw.next_due_date),
    is_overdue: Boolean(raw.is_overdue),
    calls_in_current_window: Math.max(0, Number(raw.calls_in_current_window ?? 0) || 0),
    goal_met_current_period: Boolean(raw.goal_met_current_period),
    unique_call_days: Math.max(0, Number(raw.unique_call_days ?? 0) || 0),
    total_calls: Math.max(0, Number(raw.total_calls ?? 0) || 0),
    call_dates: callDatesRaw.map((entry) => String(entry)).filter(Boolean),
  };
}

function normalizeBadgeInfo(raw: Record<string, unknown>): BadgeInfo {
  return {
    id: String(raw.id ?? ""),
    name: String(raw.name ?? ""),
    rule: String(raw.rule ?? ""),
    earned: Boolean(raw.earned),
    earned_at: toOptionalString(raw.earned_at),
    current: Math.max(0, Number(raw.current ?? 0) || 0),
    target: Math.max(1, Number(raw.target ?? 1) || 1),
  };
}

function normalizeProgressCounts(raw: Record<string, unknown>): ProgressCounts {
  return {
    total_calls_household: Math.max(0, Number(raw.total_calls_household ?? 0) || 0),
    resolved_items_household: Math.max(0, Number(raw.resolved_items_household ?? 0) || 0),
    stories_household: Math.max(0, Number(raw.stories_household ?? 0) || 0),
    profiles_count: Math.max(0, Number(raw.profiles_count ?? 0) || 0),
    best_streak_household: Math.max(0, Number(raw.best_streak_household ?? 0) || 0),
    active_streak_household:
      raw.active_streak_household === undefined
        ? 0
        : Math.max(0, Number(raw.active_streak_household) || 0),
  };
}

function normalizeProgressResponse(raw: Record<string, unknown>): ProgressResponse {
  const rec = (raw.progress ?? raw) as Record<string, unknown>;
  const streakObj =
    rec.streak && typeof rec.streak === "object"
      ? (rec.streak as Record<string, unknown>)
      : {};
  const countsObj =
    rec.counts && typeof rec.counts === "object"
      ? (rec.counts as Record<string, unknown>)
      : {};
  const badgesRaw = parseJsonArray<Record<string, unknown>>(rec.badges);
  return {
    profile_id: String(rec.profile_id ?? ""),
    timezone: String(rec.timezone ?? getBrowserTimeZone()),
    today: String(rec.today ?? getLocalDateIso()),
    streak: normalizeStreakInfo(streakObj),
    badges: badgesRaw.map(normalizeBadgeInfo),
    counts: normalizeProgressCounts(countsObj),
  };
}

function normalizeStory(raw: Record<string, unknown>): Story {
  const rec = (raw.story ?? raw) as Record<string, unknown>;
  return {
    id: String(rec.id ?? ""),
    profile_id: String(rec.profile_id ?? ""),
    question: String(rec.question ?? ""),
    answer: String(rec.answer ?? ""),
    story_date: String(rec.story_date ?? ""),
    created_at: String(rec.created_at ?? ""),
    updated_at: typeof rec.updated_at === "string" ? rec.updated_at : undefined,
  };
}

export async function getProgress(
  profileId: string,
  tz: string = getBrowserTimeZone()
): Promise<ProgressResponse> {
  const params = new URLSearchParams({ profile_id: profileId, tz });
  const raw = await requestJson<Record<string, unknown>>(
    `/api/progress?${params.toString()}`
  );
  return normalizeProgressResponse(raw);
}

export async function getCallLogs(profileId: string): Promise<CallLog[]> {
  const data = await requestJson<unknown>(
    `/api/call-logs?profile_id=${encodeURIComponent(profileId)}`
  );
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as { call_logs?: unknown[] }).call_logs)
      ? (data as { call_logs: unknown[] }).call_logs
      : [];
  return items.map((item) => normalizeCallLog(item as Record<string, unknown>));
}

export async function createCallLog(
  input: CallLogCreateInput
): Promise<CallLogCreateResponse> {
  const payload: CallLogCreateInput = {
    ...input,
    local_date: input.local_date ?? getLocalDateIso(),
    tz: input.tz ?? getBrowserTimeZone(),
  };
  const raw = await requestJson<Record<string, unknown>>("/api/call-logs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return {
    call_log: normalizeCallLog((raw.call_log ?? {}) as Record<string, unknown>),
    progress: normalizeProgressResponse(
      (raw.progress ?? {}) as Record<string, unknown>
    ),
  };
}

export async function deleteCallLog(
  callLogId: string,
  tz: string = getBrowserTimeZone()
): Promise<CallLogDeleteResponse> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/call-logs/${encodeURIComponent(callLogId)}?tz=${encodeURIComponent(tz)}`,
    { method: "DELETE" }
  );
  return {
    deleted: Boolean(raw.deleted ?? true),
    id: String(raw.id ?? callLogId),
    last_call_at: toOptionalString(raw.last_call_at),
    progress: normalizeProgressResponse(
      (raw.progress ?? {}) as Record<string, unknown>
    ),
  };
}

export async function getStories(profileId: string): Promise<Story[]> {
  const data = await requestJson<unknown>(
    `/api/stories?profile_id=${encodeURIComponent(profileId)}`
  );
  const items = Array.isArray(data)
    ? data
    : Array.isArray((data as { stories?: unknown[] }).stories)
      ? (data as { stories: unknown[] }).stories
      : [];
  return items.map((item) => normalizeStory(item as Record<string, unknown>));
}

export async function createStory(
  input: StoryCreateInput
): Promise<StoryCreateResponse> {
  const payload: StoryCreateInput = {
    ...input,
    story_date: input.story_date ?? getLocalDateIso(),
    tz: input.tz ?? getBrowserTimeZone(),
  };
  const raw = await requestJson<Record<string, unknown>>("/api/stories", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return {
    story: normalizeStory((raw.story ?? {}) as Record<string, unknown>),
    progress: normalizeProgressResponse(
      (raw.progress ?? {}) as Record<string, unknown>
    ),
  };
}

export async function updateStory(
  storyId: string,
  input: StoryUpdateInput
): Promise<Story> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/stories/${encodeURIComponent(storyId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }
  );
  return normalizeStory(raw);
}

export async function deleteStory(
  storyId: string,
  tz: string = getBrowserTimeZone()
): Promise<StoryDeleteResponse> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/stories/${encodeURIComponent(storyId)}?tz=${encodeURIComponent(tz)}`,
    { method: "DELETE" }
  );
  return {
    deleted: Boolean(raw.deleted ?? true),
    id: String(raw.id ?? storyId),
    progress: normalizeProgressResponse(
      (raw.progress ?? {}) as Record<string, unknown>
    ),
  };
}

/* ============================================================
   Phase 2 — AI Daily Nudge
   ============================================================ */
function normalizeDailyNudgeResponse(raw: Record<string, unknown>): DailyNudgeResponse {
  return {
    profile_id: String(raw.profile_id ?? ""),
    nudge_date: String(raw.nudge_date ?? getLocalDateIso()),
    nudge: String(raw.nudge ?? ""),
    opener: typeof raw.opener === "string" ? raw.opener : "",
    cache_hit: Boolean(raw.cache_hit),
    fallback: Boolean(raw.fallback),
    model_id: toOptionalString(raw.model_id),
    created_at: toOptionalString(raw.created_at),
    error: toOptionalString(raw.error),
  };
}

export async function getCachedDailyNudge(
  profileId: string,
  localDate: string = getLocalDateIso(),
  tz: string = getBrowserTimeZone()
): Promise<DailyNudgeResponse | null> {
  const params = new URLSearchParams({ local_date: localDate, tz });
  const raw = await requestJson<Record<string, unknown> | null>(
    `/api/profiles/${encodeURIComponent(profileId)}/nudge?${params.toString()}`
  );
  if (!raw || typeof raw !== "object") {
    return null;
  }
  return normalizeDailyNudgeResponse(raw);
}

export async function fetchDailyNudge(
  profileId: string,
  input?: FetchDailyNudgeInput
): Promise<DailyNudgeResponse> {
  const payload = {
    refresh: Boolean(input?.refresh),
    local_date: input?.local_date ?? getLocalDateIso(),
    tz: input?.tz ?? getBrowserTimeZone(),
  };
  const raw = await requestJson<Record<string, unknown>>(
    `/api/profiles/${encodeURIComponent(profileId)}/nudge`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  return normalizeDailyNudgeResponse(raw);
}

/* ============================================================
   Phase 3 — Caller Profile Daily Comment
   ============================================================ */
function normalizeProfileCommentResponse(
  raw: Record<string, unknown>
): ProfileCommentResponse {
  return {
    comment_date: String(raw.comment_date ?? getLocalDateIso()),
    comment: String(raw.comment ?? ""),
    cache_hit: Boolean(raw.cache_hit),
    fallback: Boolean(raw.fallback),
    model_id: toOptionalString(raw.model_id),
    created_at: toOptionalString(raw.created_at),
    error: toOptionalString(raw.error),
  };
}

export async function getCachedProfileComment(
  localDate: string = getLocalDateIso(),
  tz: string = getBrowserTimeZone()
): Promise<ProfileCommentResponse | null> {
  const params = new URLSearchParams({ local_date: localDate, tz });
  const raw = await requestJson<Record<string, unknown> | null>(
    `/api/profile/comment?${params.toString()}`
  );
  if (!raw || typeof raw !== "object") {
    return null;
  }
  return normalizeProfileCommentResponse(raw);
}

export async function fetchProfileComment(
  input?: FetchProfileCommentInput
): Promise<ProfileCommentResponse> {
  const payload = {
    refresh: Boolean(input?.refresh),
    local_date: input?.local_date ?? getLocalDateIso(),
    tz: input?.tz ?? getBrowserTimeZone(),
  };
  const raw = await requestJson<Record<string, unknown>>("/api/profile/comment", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return normalizeProfileCommentResponse(raw);
}
