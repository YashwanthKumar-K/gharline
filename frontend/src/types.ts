export type ItemKind = "follow_up" | "share_update" | "question" | "doc_check";
export type ItemStatus = "open" | "resolved" | "deferred";
export type TonePref = "warm_respectful" | "casual" | "concise";

export interface HealthResponse {
  status: string;
  db_schema_version?: number;
  ffmpeg_available?: boolean;
  ffprobe_available?: boolean;
  api_key_configured?: boolean;
  tts_provider?: string;
  tts_model_label?: string;
  demo_mode?: boolean;
  demo_passcode_required?: boolean;
  demo_max_spend_inr?: number;
  demo_spend_inr?: number;
  demo_rate_limit_per_hour?: number;
}

export interface SpeakerOption {
  id: string;
  label: string;
  style?: string;
  language_code?: string;
  is_fallback?: boolean;
}

export interface SpeakersResponse {
  speakers: SpeakerOption[];
  tts_provider: string;
  model_label: string;
  language_code?: string;
  has_native_speakers?: boolean;
}

export interface LanguageInfo {
  code: string;
  name: string;
  native_name: string;
  mix_label: string;
  tone_note?: string;
  default_speaker: string;
  has_native_speakers: boolean;
  speakers: SpeakerOption[];
}

export interface MemorySnippet {
  id: string;
  text: string;
  created_at: string;
  source_ref?: string;
}

export interface FamilyProfile {
  id: string;
  display_name: string;
  relationship: string;
  language_code: string;
  language_name?: string;
  native_name?: string;
  tone_pref: TonePref | string;
  preferred_speaker: string;
  phone_number?: string;
  call_goal_days?: number;
  memory_snippets: MemorySnippet[];
  memory_count: number;
  last_call_at: string | null;
  open_item_count?: number;
  is_sample?: boolean | number;
  created_at?: string;
  updated_at?: string;
}

export interface CreateProfileInput {
  display_name: string;
  relationship?: string;
  language_code: string;
  tone_pref: TonePref;
  preferred_speaker?: string;
  phone_number?: string;
  call_goal_days?: number;
}

export interface UpdateProfileInput {
  display_name?: string;
  relationship?: string;
  language_code?: string;
  tone_pref?: TonePref;
  preferred_speaker?: string;
  phone_number?: string;
  call_goal_days?: number;
}

export interface VoiceNote {
  id: string;
  profile_id: string;
  input_kind: "audio" | "text";
  duration_sec: number | null;
  transcript_raw: string;
  stt_model: string | null;
  stt_mode: string | null;
  language_detected: string | null;
  moments: string[];
  created_at: string;
}

export interface VoiceNoteCreateResponse {
  voice_note: VoiceNote;
  open_items: OpenItem[];
  skipped_duplicates?: number;
}

export interface OpenItem {
  id: string;
  profile_id: string;
  language_code?: string | null;
  title_en: string;
  title_local: string | null;
  title_te: string | null;
  item_kind: ItemKind;
  status: ItemStatus;
  source_type: string;
  source_id: string | null;
  resolved_by_debrief: string | null;
  due_hint: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface CallCardOpener {
  en: string;
  local: string;
  te: string;
  open_item_id?: string | null;
}

export interface CallCard {
  id: string;
  profile_id: string;
  language_code?: string | null;
  title: string;
  openers: CallCardOpener[];
  script_en: string;
  script_local: string;
  script_te: string;
  translation_model: string | null;
  tts_model: string | null;
  tts_speaker: string | null;
  audio_url: string | null;
  tts_audio_mime: string | null;
  tts_char_count: number | null;
  included_item_ids: string[];
  created_at: string;
}

export interface ReadAloudResponse {
  call_card: CallCard;
  audio_url: string;
  cache_hit: boolean;
  model_label: string;
  speaker?: string;
  estimated_inr: number | null;
  latency_ms: number | null;
  warnings: string[];
}

export interface Debrief {
  id: string;
  profile_id: string;
  language_code?: string | null;
  summary_en: string;
  summary_local: string | null;
  summary_te: string | null;
  resolved_item_ids: string[];
  created_item_ids: string[];
  raw_input: string;
  input_kind: "audio" | "text";
  created_at: string;
}

export interface DebriefCreateResponse {
  debrief: Debrief;
  resolved_item_ids: string[];
  created_items: OpenItem[];
}

export interface TelemetryPillarBreakdown {
  product_pillar: string;
  calls: number;
  cache_hits: number;
  estimated_inr: number;
  model_ids?: string[];
}

export interface TelemetryEvent {
  id: string;
  layer: number;
  product_pillar: string;
  model_id: string;
  operation: string;
  units?: Record<string, unknown>;
  estimated_inr: number | null;
  latency_ms: number | null;
  cache_hit: boolean | number;
  status: "ok" | "error";
  error_code?: string | null;
  created_at: string;
}

export interface TelemetrySummary {
  total_inr: number;
  budget_inr: number;
  remaining_inr: number;
  by_pillar: TelemetryPillarBreakdown[];
  recent_events: TelemetryEvent[];
}

/* ============================================================
   Layer 3 — Consented Call Recordings, Diarization & Draft Auto-Debrief
   ============================================================ */
export type CallRecordingStatus =
  | "uploaded"
  | "submitted"
  | "processing"
  | "completed"
  | "partially_completed"
  | "failed";

export interface TranscriptSegment {
  id: string;
  call_recording_id: string;
  segment_index: number;
  speaker_raw_id: string;
  start_sec: number | null;
  end_sec: number | null;
  text: string;
  language_code: string | null;
}

export interface ProposedNewOpenItem {
  title_en: string;
  title_local: string | null;
  title_te: string | null;
  item_kind: ItemKind;
  due_hint: string | null;
}

export interface AutoDebriefDraft {
  id: string;
  profile_id: string;
  call_recording_id: string | null;
  source: "manual_text" | "manual_voice" | "auto_diarized" | string;
  status: "draft" | "applied" | "discarded" | string;
  raw_notes: string;
  summary_en: string;
  summary_local: string | null;
  summary_te: string | null;
  resolved_item_ids: string[];
  new_items: ProposedNewOpenItem[];
  new_memories: string[];
  created_at: string;
  applied_at: string | null;
}

export interface CallRecording {
  id: string;
  profile_id: string;
  consent_confirmed: boolean;
  consent_confirmed_at: string;
  consent_note: string;
  delete_audio_after: boolean;
  audio_deleted: boolean;
  audio_deleted_at: string | null;
  duration_sec: number | null;
  num_speakers_hint: number | null;
  provider_job_id: string | null;
  job_status: CallRecordingStatus;
  error_message: string | null;
  debrief_error: string | null;
  stt_model: string | null;
  speaker_labels: Record<string, string>;
  segment_count: number;
  speaker_count: number;
  debrief_id: string | null;
  debrief_status: string | null;
  is_sample: boolean;
  created_at: string;
  completed_at: string | null;
}

export interface CallRecordingDetail extends CallRecording {
  segments: TranscriptSegment[];
  debrief: AutoDebriefDraft | null;
  poll_error: string | null;
}

export interface ApplyDebriefInput {
  summary_en?: string;
  summary_local?: string | null;
  resolved_item_ids?: string[];
  new_items?: ProposedNewOpenItem[];
  new_memories?: string[];
}

export interface ApplyDebriefResponse {
  debrief: AutoDebriefDraft;
  already_applied: boolean;
  resolved_item_ids: string[];
  created_items: OpenItem[];
  added_memories: MemorySnippet[];
  last_call_at: string | null;
}

/* ============================================================
   Layer 4 — Bill / Notice Explainer (Document AI + Plain Summary)
   ============================================================ */
export type DocKind =
  | "electricity"
  | "water"
  | "bank"
  | "hospital"
  | "prescription"
  | "other";

export type DocumentStatus =
  | "uploaded"
  | "processing"
  | "completed"
  | "partially_completed"
  | "failed"
  | "rejected";

export interface DocumentExtractedFields {
  issuer: string | null;
  amount_inr: string | null;
  due_date: string | null;
  account_ref: string | null;
  actions: string[];
  red_flags: string[];
  summary_title: string | null;
}

export interface DocumentRecord {
  id: string;
  profile_id: string | null;
  language_code: string | null;
  doc_kind: DocKind;
  original_filename: string;
  file_sha256: string;
  provider_job_id: string | null;
  job_status: DocumentStatus;
  page_count: number;
  raw_ocr_text: string | null;
  explanation_en: string | null;
  explanation_local: string | null;
  explanation_te: string | null;
  extracted_fields: DocumentExtractedFields;
  doc_ai_model: string | null;
  translation_model: string | null;
  tts_model: string | null;
  tts_speaker: string | null;
  audio_url: string | null;
  disclaimer_text: string;
  cache_hit: boolean;
  is_sample: boolean;
  error_message: string | null;
  explanation_error: string | null;
  poll_error: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface DocumentReadAloudResponse {
  document: DocumentRecord;
  audio_url: string;
  cache_hit: boolean;
  model_label: string;
  speaker?: string;
  estimated_inr: number | null;
  latency_ms: number | null;
  warnings: string[];
}

export interface AddDocumentFollowUpInput {
  profile_id?: string | null;
  title_en?: string;
  title_local?: string | null;
  due_hint?: string | null;
}

/* ============================================================
   Layer 5 — Installable Web App & Honest Call Reminders
   ============================================================ */
export type ReminderRecurrence = "once" | "weekly";
export type ReminderChannelPref = "ics_calendar" | "in_app_notice";

export interface ReminderRecord {
  id: string;
  profile_id: string;
  display_name: string | null;
  language_code: string | null;
  title: string;
  scheduled_at_iso: string;
  next_occurrence_iso: string | null;
  timezone: string;
  recurrence: ReminderRecurrence;
  channel_pref: ReminderChannelPref;
  notes: string;
  is_active: boolean;
  last_notified_at: string | null;
  created_at: string;
}

export interface CreateReminderInput {
  profile_id: string;
  title: string;
  scheduled_at_iso: string;
  timezone?: string;
  recurrence: ReminderRecurrence;
  channel_pref: ReminderChannelPref;
  notes?: string;
}

export interface UpdateReminderInput {
  title?: string;
  scheduled_at_iso?: string;
  timezone?: string;
  recurrence?: ReminderRecurrence;
  channel_pref?: ReminderChannelPref;
  notes?: string;
  is_active?: boolean;
  last_notified_at?: string | null;
}

/* ============================================================
   Phase 1 — Manual Call Logs, Goal Streak, Badges & Stories
   ============================================================ */
export interface CallLog {
  id: string;
  profile_id: string;
  called_at: string;
  local_date: string;
  timezone: string;
  note: string;
  created_at: string;
}

export interface CallLogCreateInput {
  profile_id: string;
  called_at?: string;
  local_date?: string;
  tz?: string;
  note?: string;
}

export interface StreakInfo {
  goal_days: number;
  current: number;
  best: number;
  days_since_call: number | null;
  last_call_date: string | null;
  next_due_date: string | null;
  is_overdue: boolean;
  calls_in_current_window: number;
  goal_met_current_period: boolean;
  unique_call_days: number;
  total_calls: number;
  call_dates: string[];
}

export interface BadgeInfo {
  id: string;
  name: string;
  rule: string;
  earned: boolean;
  earned_at: string | null;
  current: number;
  target: number;
}

export interface ProgressCounts {
  total_calls_household: number;
  resolved_items_household: number;
  stories_household: number;
  profiles_count: number;
  best_streak_household: number;
  active_streak_household?: number;
}

export interface ProgressResponse {
  profile_id: string;
  timezone: string;
  today: string;
  streak: StreakInfo;
  badges: BadgeInfo[];
  counts: ProgressCounts;
}

export interface CallLogCreateResponse {
  call_log: CallLog;
  progress: ProgressResponse;
}

export interface CallLogDeleteResponse {
  deleted: boolean;
  id: string;
  last_call_at: string | null;
  progress: ProgressResponse;
}

export interface Story {
  id: string;
  profile_id: string;
  question: string;
  answer: string;
  story_date: string;
  created_at: string;
  updated_at?: string;
}

export interface StoryCreateInput {
  profile_id: string;
  question: string;
  answer: string;
  story_date?: string;
  tz?: string;
}

export interface StoryCreateResponse {
  story: Story;
  progress: ProgressResponse;
}

export interface StoryUpdateInput {
  question?: string;
  answer?: string;
  story_date?: string;
}

export interface StoryDeleteResponse {
  deleted: boolean;
  id: string;
  progress: ProgressResponse;
}

/* ============================================================
   Phase 2 — AI Daily Nudge
   ============================================================ */
export interface DailyNudgeResponse {
  profile_id: string;
  nudge_date: string;
  nudge: string;
  opener: string;
  cache_hit: boolean;
  fallback: boolean;
  model_id: string | null;
  created_at: string | null;
  error: string | null;
}

export interface FetchDailyNudgeInput {
  refresh?: boolean;
  local_date?: string;
  tz?: string;
}

/* ============================================================
   Phase 3 — Caller Profile Daily Comment
   ============================================================ */
export interface ProfileCommentResponse {
  comment_date: string;
  comment: string;
  cache_hit: boolean;
  fallback: boolean;
  model_id: string | null;
  created_at: string | null;
  error: string | null;
}

export interface FetchProfileCommentInput {
  refresh?: boolean;
  local_date?: string;
  tz?: string;
}
