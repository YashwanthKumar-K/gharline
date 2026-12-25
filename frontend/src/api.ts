import type {
  CallCard,
  CallCardOpener,
  Debrief,
  DebriefCreateResponse,
  FamilyProfile,
  HealthResponse,
  ItemKind,
  ItemStatus,
  OpenItem,
  ReadAloudResponse,
  SpeakerOption,
  SpeakersResponse,
  TelemetryPillarBreakdown,
  TelemetrySummary,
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

function normalizeCallCard(raw: Record<string, unknown>): CallCard {
  return {
    id: String(raw.id ?? ""),
    profile_id: String(raw.profile_id ?? ""),
    title: String(raw.title ?? "Telugu call card"),
    openers: parseJsonArray<CallCardOpener>(raw.openers ?? raw.openers_json),
    script_en: String(raw.script_en ?? ""),
    script_te: String(raw.script_te ?? ""),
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
  return {
    id: String(raw.id ?? ""),
    profile_id: String(raw.profile_id ?? ""),
    summary_en: String(raw.summary_en ?? ""),
    summary_te: typeof raw.summary_te === "string" ? raw.summary_te : null,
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
} {
  if (typeof speaker !== "string") {
    return {
      id: speaker.id,
      label: speaker.label || speaker.id,
    };
  }
  const parts = speaker.split("_").filter((p) => p !== "te");
  if (parts.length >= 2) {
    const name = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
    const style = parts.slice(1).join(" ");
    return { id: speaker, label: `${name} (${style})` };
  }
  return { id: speaker, label: speaker };
}

export function containsTelugu(text: string): boolean {
  return /[\u0C00-\u0C7F]/.test(text);
}

export async function getHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/api/health");
}

export async function getTelemetrySummary(): Promise<TelemetrySummary> {
  const raw = await requestJson<Record<string, unknown>>("/api/telemetry/summary");
  return normalizeTelemetrySummary(raw);
}

export async function getProfiles(): Promise<FamilyProfile[]> {
  const data = await requestJson<FamilyProfile[] | { profiles?: FamilyProfile[] }>(
    "/api/profiles"
  );
  if (Array.isArray(data)) return data;
  return Array.isArray(data.profiles) ? data.profiles : [];
}

export async function getSpeakers(): Promise<SpeakersResponse> {
  return requestJson<SpeakersResponse>("/api/speakers");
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
    ? (raw.open_items as OpenItem[])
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
  mode = "codemix"
): Promise<VoiceNoteCreateResponse> {
  const form = new FormData();
  form.append("audio", audioBlob, filename);
  form.append("profile_id", profileId);
  form.append("mode", mode);
  const raw = await requestJson<Record<string, unknown>>("/api/voice-notes", {
    method: "POST",
    body: form,
  });
  const noteObj = (raw.voice_note ?? raw) as Record<string, unknown>;
  const openItems = Array.isArray(raw.open_items)
    ? (raw.open_items as OpenItem[])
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
  const data = await requestJson<OpenItem[] | { open_items?: OpenItem[] }>(
    `/api/open-items?${params.toString()}`
  );
  if (Array.isArray(data)) return data;
  return Array.isArray(data.open_items) ? data.open_items : [];
}

export async function createOpenItem(payload: {
  profile_id: string;
  title_en: string;
  title_te?: string | null;
  item_kind: ItemKind;
  due_hint?: string | null;
}): Promise<OpenItem> {
  return requestJson<OpenItem>("/api/open-items", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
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
  return requestJson<OpenItem>(`/api/open-items/${encodeURIComponent(itemId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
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
  scriptTe: string
): Promise<CallCard> {
  const raw = await requestJson<Record<string, unknown>>(
    `/api/call-cards/${encodeURIComponent(cardId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ script_te: scriptTe }),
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
      ? (raw.created_items as OpenItem[])
      : [],
  };
}

export async function createAudioDebrief(
  profileId: string,
  audioBlob: Blob,
  filename: string
): Promise<DebriefCreateResponse> {
  const form = new FormData();
  form.append("audio", audioBlob, filename);
  form.append("profile_id", profileId);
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
      ? (raw.created_items as OpenItem[])
      : [],
  };
}
