import type {
  CallCard,
  CallCardOpener,
  CreateProfileInput,
  Debrief,
  DebriefCreateResponse,
  FamilyProfile,
  HealthResponse,
  ItemKind,
  ItemStatus,
  LanguageInfo,
  MemorySnippet,
  OpenItem,
  ReadAloudResponse,
  SpeakerOption,
  SpeakersResponse,
  TelemetryPillarBreakdown,
  TelemetrySummary,
  UpdateProfileInput,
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

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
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
