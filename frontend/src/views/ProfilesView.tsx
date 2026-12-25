import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bookmark,
  Check,
  Loader2,
  PhoneCall,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import {
  ApiError,
  addMemory,
  createProfile,
  deleteMemory,
  deleteProfile,
  fetchSpeakers,
  formatSpeakerLabel,
  toHtmlLang,
  detectIndicLang,
  updateProfile,
} from "../api";
import { Banner } from "../components/Banner";
import type {
  FamilyProfile,
  LanguageInfo,
  SpeakerOption,
  TonePref,
} from "../types";

interface ProfilesViewProps {
  profiles: FamilyProfile[];
  activeProfileId: string | null;
  languages: LanguageInfo[];
  openAddOnMount?: boolean;
  onConsumedOpenAdd?: () => void;
  onSelectProfile: (profileId: string) => void;
  onOpenCallDesk: (profileId: string) => void;
  onProfilesChanged: (selectProfileId?: string | null) => Promise<void>;
}

const TONE_OPTIONS: Array<{ value: TonePref; label: string; hint: string }> = [
  {
    value: "warm_respectful",
    label: "Warm & respectful",
    hint: "Polite honorifics for parents and elders.",
  },
  {
    value: "casual",
    label: "Casual",
    hint: "Relaxed everyday phrasing for siblings or peers.",
  },
  {
    value: "concise",
    label: "Concise",
    hint: "Short, direct openers when calling between classes.",
  },
];

function formatRelativeDate(iso: string | null | undefined): string {
  if (!iso) return "No calls yet";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "Date unavailable";
  const now = Date.now();
  const diffMs = now - parsed.getTime();
  const diffDays = Math.floor(diffMs / 86_400_000);
  if (diffDays <= 0) return "Called today";
  if (diffDays === 1) return "Called yesterday";
  if (diffDays < 30) return `Called ${diffDays}d ago`;
  return `Called ${parsed.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function normalizeTone(tone: string | undefined): TonePref {
  if (tone === "casual" || tone === "concise" || tone === "warm_respectful") {
    return tone;
  }
  return "warm_respectful";
}

export function ProfilesView({
  profiles,
  activeProfileId,
  languages,
  openAddOnMount = false,
  onConsumedOpenAdd,
  onSelectProfile,
  onOpenCallDesk,
  onProfilesChanged,
}: ProfilesViewProps) {
  const nameId = useId();
  const relationshipId = useId();
  const languageId = useId();
  const speakerId = useId();
  const memoryInputId = useId();
  const deleteTitleId = useId();

  const deleteTriggerRef = useRef<HTMLButtonElement>(null);
  const cancelDeleteBtnRef = useRef<HTMLButtonElement>(null);
  const modalPanelRef = useRef<HTMLDivElement>(null);

  const [isCreating, setIsCreating] = useState(false);

  // Form drafts
  const [draftName, setDraftName] = useState("");
  const [draftRelationship, setDraftRelationship] = useState("");
  const [draftLanguage, setDraftLanguage] = useState("te-IN");
  const [draftTone, setDraftTone] = useState<TonePref>("warm_respectful");
  const [draftSpeaker, setDraftSpeaker] = useState("");

  // Speakers for draftLanguage
  const [formSpeakers, setFormSpeakers] = useState<SpeakerOption[]>([]);
  const [formHasNativeSpeakers, setFormHasNativeSpeakers] = useState(true);
  const [loadingSpeakers, setLoadingSpeakers] = useState(false);

  // Save/create state
  const [saving, setSaving] = useState(false);
  const [formNotice, setFormNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  // Memory snippets state
  const [memoryDraft, setMemoryDraft] = useState("");
  const [addingMemory, setAddingMemory] = useState(false);
  const [deletingMemoryId, setDeletingMemoryId] = useState<string | null>(null);
  const [memoryNotice, setMemoryNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  // Delete confirmation modal
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deletingProfile, setDeletingProfile] = useState(false);
  const deletingRef = useRef(false);
  deletingRef.current = deletingProfile;
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const selectedProfile = useMemo(() => {
    if (isCreating) return null;
    if (!activeProfileId) return profiles[0] ?? null;
    return profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;
  }, [activeProfileId, isCreating, profiles]);

  const langMap = useMemo(() => {
    const map = new Map<string, LanguageInfo>();
    for (const lang of languages) {
      map.set(lang.code, lang);
    }
    return map;
  }, [languages]);

  const selectedLangInfo = langMap.get(draftLanguage);

  const speakerChoices = useMemo(
    () => formSpeakers.map(formatSpeakerLabel),
    [formSpeakers]
  );

  const selectedSpeakerInfo = useMemo(
    () => speakerChoices.find((choice) => choice.id === draftSpeaker) ?? null,
    [draftSpeaker, speakerChoices]
  );

  const openCreateMode = useCallback(() => {
    const defaultLang = languages[0]?.code ?? "te-IN";
    const defaultLangObj = languages.find((l) => l.code === defaultLang);
    setIsCreating(true);
    setDraftName("");
    setDraftRelationship("");
    setDraftLanguage(defaultLang);
    setDraftTone("warm_respectful");
    setDraftSpeaker(defaultLangObj?.default_speaker ?? "");
    setFormNotice(null);
    setMemoryNotice(null);
    setMemoryDraft("");
  }, [languages]);

  useEffect(() => {
    if (openAddOnMount) {
      openCreateMode();
      onConsumedOpenAdd?.();
    }
  }, [openAddOnMount, openCreateMode, onConsumedOpenAdd]);

  // Populate edit form when selected profile ID switches
  const syncedProfileIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (isCreating) {
      syncedProfileIdRef.current = null;
      return;
    }
    if (!selectedProfile) {
      syncedProfileIdRef.current = null;
      return;
    }
    if (syncedProfileIdRef.current === selectedProfile.id) {
      return;
    }
    syncedProfileIdRef.current = selectedProfile.id;
    setDraftName(selectedProfile.display_name);
    setDraftRelationship(selectedProfile.relationship || "");
    setDraftLanguage(selectedProfile.language_code);
    setDraftTone(normalizeTone(selectedProfile.tone_pref));
    setDraftSpeaker(selectedProfile.preferred_speaker || "");
    setFormNotice(null);
    setMemoryNotice(null);
    setMemoryDraft("");
  }, [isCreating, selectedProfile]);

  // Dynamically reload verified speakers whenever draftLanguage changes
  useEffect(() => {
    let cancelled = false;
    setLoadingSpeakers(true);

    fetchSpeakers(draftLanguage)
      .then((res) => {
        if (cancelled) return;
        const list = res.speakers;
        setFormSpeakers(list);
        const langMeta = langMap.get(draftLanguage);
        setFormHasNativeSpeakers(
          res.has_native_speakers ??
            langMeta?.has_native_speakers ??
            list.every((s) => !s.is_fallback)
        );
        setDraftSpeaker((prev) => {
          if (prev && list.some((s) => s.id === prev)) return prev;
          return langMeta?.default_speaker && list.some((s) => s.id === langMeta.default_speaker)
            ? langMeta.default_speaker
            : list[0]?.id ?? "";
        });
      })
      .catch(() => {
        if (cancelled) return;
        const fallbackList = langMap.get(draftLanguage)?.speakers ?? [];
        setFormSpeakers(fallbackList);
        setFormHasNativeSpeakers(
          langMap.get(draftLanguage)?.has_native_speakers ?? true
        );
        setDraftSpeaker((prev) => {
          if (prev && fallbackList.some((s) => s.id === prev)) return prev;
          return fallbackList[0]?.id ?? "";
        });
      })
      .finally(() => {
        if (!cancelled) setLoadingSpeakers(false);
      });

    return () => {
      cancelled = true;
    };
  }, [draftLanguage, langMap]);

  // Accessible confirmation modal focus management & Escape handling
  useEffect(() => {
    if (!confirmDeleteOpen) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const focusTimer = window.setTimeout(() => {
      cancelDeleteBtnRef.current?.focus();
    }, 0);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!deletingRef.current) {
          setConfirmDeleteOpen(false);
        }
        return;
      }
      if (event.key === "Tab" && modalPanelRef.current) {
        const focusable = Array.from(
          modalPanelRef.current.querySelectorAll<HTMLElement>(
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
      if (deleteTriggerRef.current && document.body.contains(deleteTriggerRef.current)) {
        deleteTriggerRef.current.focus();
      } else if (previouslyFocused && document.body.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
  }, [confirmDeleteOpen]);

  const formDirty = useMemo(() => {
    if (isCreating) return true;
    if (!selectedProfile) return false;
    return (
      draftName !== selectedProfile.display_name ||
      draftRelationship !== (selectedProfile.relationship || "") ||
      draftLanguage !== selectedProfile.language_code ||
      draftTone !== normalizeTone(selectedProfile.tone_pref) ||
      draftSpeaker !== (selectedProfile.preferred_speaker || "")
    );
  }, [
    draftLanguage,
    draftName,
    draftRelationship,
    draftSpeaker,
    draftTone,
    isCreating,
    selectedProfile,
  ]);

  const handleSaveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    const displayName = draftName.trim();
    if (!displayName) {
      setFormNotice({
        tone: "error",
        text: "Enter a display name for this family member.",
      });
      return;
    }

    setSaving(true);
    setFormNotice(null);
    try {
      if (isCreating) {
        const created = await createProfile({
          display_name: displayName,
          relationship: draftRelationship.trim(),
          language_code: draftLanguage,
          tone_pref: draftTone,
          preferred_speaker: draftSpeaker || undefined,
        });
        setIsCreating(false);
        syncedProfileIdRef.current = created.id;
        await onProfilesChanged(created.id);
        setDraftName(created.display_name);
        setDraftRelationship(created.relationship || "");
        setDraftLanguage(created.language_code);
        setDraftTone(normalizeTone(created.tone_pref));
        setDraftSpeaker(created.preferred_speaker || "");
        setFormNotice({
          tone: "success",
          text: `${created.display_name} added. Ready to capture notes and generate call cards.`,
        });
      } else if (selectedProfile) {
        const updated = await updateProfile(selectedProfile.id, {
          display_name: displayName,
          relationship: draftRelationship.trim(),
          language_code: draftLanguage,
          tone_pref: draftTone,
          preferred_speaker: draftSpeaker || undefined,
        });
        await onProfilesChanged(updated.id);
        setDraftName(updated.display_name);
        setDraftRelationship(updated.relationship || "");
        setDraftLanguage(updated.language_code);
        setDraftTone(normalizeTone(updated.tone_pref));
        setDraftSpeaker(updated.preferred_speaker || "");
        setFormNotice({
          tone: "success",
          text: "Profile changes saved.",
        });
      }
    } catch (err) {
      setFormNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not save profile changes. Retry.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleAddMemory = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedProfile) return;
    const text = memoryDraft.trim();
    if (!text) {
      setMemoryNotice({
        tone: "error",
        text: "Write a short memory note before adding it.",
      });
      return;
    }

    setAddingMemory(true);
    setMemoryNotice(null);
    try {
      await addMemory(selectedProfile.id, text);
      setMemoryDraft("");
      await onProfilesChanged(selectedProfile.id);
      setMemoryNotice({
        tone: "success",
        text: "Memory note saved for future call cards.",
      });
    } catch (err) {
      setMemoryNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not add memory note. Retry.",
      });
    } finally {
      setAddingMemory(false);
    }
  };

  const handleDeleteMemory = async (memoryId: string) => {
    if (!selectedProfile) return;
    setDeletingMemoryId(memoryId);
    setMemoryNotice(null);
    try {
      await deleteMemory(selectedProfile.id, memoryId);
      await onProfilesChanged(selectedProfile.id);
    } catch (err) {
      setMemoryNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not remove memory note. Retry.",
      });
    } finally {
      setDeletingMemoryId(null);
    }
  };

  const handleConfirmDeleteProfile = async () => {
    if (!selectedProfile) return;
    const deletedId = selectedProfile.id;
    setDeletingProfile(true);
    setDeleteError(null);
    try {
      await deleteProfile(deletedId);
      setConfirmDeleteOpen(false);
      syncedProfileIdRef.current = null;
      const nextRemaining = profiles.find((p) => p.id !== deletedId)?.id ?? null;
      await onProfilesChanged(nextRemaining);
    } catch (err) {
      setDeleteError(
        err instanceof ApiError
          ? err.message
          : "Could not delete profile. Retry."
      );
    } finally {
      setDeletingProfile(false);
    }
  };

  const showFallbackNote =
    !loadingSpeakers &&
    (!formHasNativeSpeakers || Boolean(selectedSpeakerInfo?.isFallback));

  const showEmptyAll = profiles.length === 0 && !isCreating;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-8)" }}>
      {/* Editorial Header */}
      <section
        aria-labelledby="family-heading"
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "flex-end",
          justifyContent: "space-between",
          gap: "var(--space-4)",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
          <h1
            id="family-heading"
            className="type-headline-large"
            style={{ margin: "var(--space-0)" }}
          >
            Family
          </h1>
          <p
            className="type-body-large prose-measure"
            style={{
              margin: "var(--space-0)",
              color: "var(--color-on-surface-variant)",
            }}
          >
            Keep each relative&apos;s language, speaking tone, voice persona, and memory notes separate.
          </p>
        </div>

        <button
          type="button"
          className="m3-btn m3-btn-primary"
          onClick={openCreateMode}
        >
          <Plus size={20} strokeWidth={1.75} aria-hidden="true" />
          <span>Add family member</span>
        </button>
      </section>

      {showEmptyAll ? (
        <section
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            gap: "var(--space-4)",
            paddingTop: "var(--space-8)",
            borderTop: "1px solid var(--color-outline-variant)",
            maxWidth: "48ch",
          }}
        >
          <span
            aria-hidden="true"
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: "var(--size-control-lg)",
              height: "var(--size-control-lg)",
              borderRadius: "var(--radius-full)",
              backgroundColor: "var(--color-surface-container-low)",
              color: "var(--color-primary)",
            }}
          >
            <Users size={24} strokeWidth={1.75} />
          </span>
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
            <h2 className="type-title-large" style={{ margin: "var(--space-0)" }}>
              Add your first family member
            </h2>
            <p
              className="type-body-medium"
              style={{
                margin: "var(--space-0)",
                color: "var(--color-on-surface-variant)",
              }}
            >
              Create a profile with a preferred Indian language and speaking style to start recording mid-week notes and generating call cards.
            </p>
          </div>
          <button
            type="button"
            className="m3-btn m3-btn-primary"
            onClick={openCreateMode}
          >
            <Plus size={20} strokeWidth={1.75} aria-hidden="true" />
            <span>Create first profile</span>
          </button>
        </section>
      ) : (
        <div className="profiles-grid">
          {/* Flat hairline-divided roster */}
          <section aria-label="Family roster" style={{ minWidth: 0 }}>
            <h2
              className="type-title-small"
              style={{
                margin: "var(--space-0)",
                marginBottom: "var(--space-3)",
                color: "var(--color-on-surface-variant)",
              }}
            >
              Saved profiles ({profiles.length})
            </h2>

            {profiles.length === 0 ? (
              <p
                className="type-body-medium"
                style={{
                  margin: "var(--space-0)",
                  paddingTop: "var(--space-4)",
                  borderTop: "1px solid var(--color-outline-variant)",
                  color: "var(--color-on-surface-variant)",
                }}
              >
                No saved profiles yet. Complete the form to add your first family member.
              </p>
            ) : (
              <ul className="hairline-list">
                {profiles.map((person) => {
                  const selected = !isCreating && selectedProfile?.id === person.id;
                  const meta = langMap.get(person.language_code);
                  const nativeLabel =
                    meta?.native_name ?? person.native_name ?? meta?.name ?? person.language_code;
                  const htmlLang = toHtmlLang(person.language_code);
                  const openCount = person.open_item_count ?? 0;
                  const memoryCount = person.memory_count ?? person.memory_snippets.length;

                  return (
                    <li
                      key={person.id}
                      style={{
                        borderBottom: "1px solid var(--color-outline-variant)",
                      }}
                    >
                      <button
                        type="button"
                        className="roster-row-btn"
                        aria-current={selected ? "true" : undefined}
                        onClick={() => {
                          setIsCreating(false);
                          onSelectProfile(person.id);
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "var(--space-2)",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              flexWrap: "wrap",
                              alignItems: "center",
                              gap: "var(--space-2)",
                              minWidth: 0,
                            }}
                          >
                            <span className="type-title-medium">
                              {person.display_name}
                            </span>
                            {person.relationship ? (
                              <span
                                className="type-body-small"
                                style={{
                                  color: selected
                                    ? "var(--color-on-primary-container)"
                                    : "var(--color-on-surface-variant)",
                                }}
                              >
                                {person.relationship}
                              </span>
                            ) : null}
                          </div>

                          <span
                            lang={htmlLang !== "en" ? htmlLang : undefined}
                            className="type-label-small"
                            style={{
                              padding: "var(--space-1) var(--space-2)",
                              borderRadius: "var(--radius-xs)",
                              backgroundColor: selected
                                ? "var(--color-surface-container-lowest)"
                                : "var(--color-surface-container)",
                              color: "var(--color-on-surface)",
                              flexShrink: 0,
                            }}
                          >
                            {nativeLabel}
                          </span>
                        </div>

                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            alignItems: "center",
                            gap: "var(--space-3)",
                            color: selected
                              ? "var(--color-on-primary-container)"
                              : "var(--color-on-surface-variant)",
                          }}
                        >
                          <span className="type-body-small tabular-nums">
                            {openCount} open {openCount === 1 ? "item" : "items"}
                          </span>
                          <span className="type-body-small tabular-nums">
                            {memoryCount} {memoryCount === 1 ? "memory" : "memories"}
                          </span>
                          <span className="type-body-small">
                            {formatRelativeDate(person.last_call_at)}
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Detail well */}
          <aside
            className="profile-detail-well"
            aria-labelledby="profile-detail-heading"
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-6)",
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
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "var(--space-2)" }}>
                <h2
                  id="profile-detail-heading"
                  className="type-title-large"
                  style={{ margin: "var(--space-0)" }}
                >
                  {isCreating
                    ? "New family member"
                    : selectedProfile?.display_name ?? "Profile"}
                </h2>
                {!isCreating && selectedProfile ? (
                  (() => {
                    const langMeta = langMap.get(selectedProfile.language_code);
                    const htmlLang = toHtmlLang(selectedProfile.language_code);
                    if (htmlLang === "en" || !langMeta?.native_name) return null;
                    return (
                      <span
                        lang={htmlLang}
                        className="type-body-large"
                        style={{ color: "var(--color-primary)" }}
                      >
                        {langMeta.native_name}
                      </span>
                    );
                  })()
                ) : null}
              </div>

              {!isCreating && selectedProfile ? (
                <button
                  type="button"
                  className="m3-btn m3-btn-tonal"
                  onClick={() => onOpenCallDesk(selectedProfile.id)}
                >
                  <PhoneCall size={20} strokeWidth={1.75} aria-hidden="true" />
                  <span>Open call desk</span>
                </button>
              ) : null}
            </div>

            <form
              onSubmit={handleSaveProfile}
              style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}
            >
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(12rem, 1fr))",
                  gap: "var(--space-4)",
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                  <label htmlFor={nameId} className="type-label-medium">
                    Display name
                  </label>
                  <input
                    id={nameId}
                    type="text"
                    className="m3-input"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder="Amma, Nanna, Paati"
                    required
                    disabled={saving}
                  />
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                  <label htmlFor={relationshipId} className="type-label-medium">
                    Relationship (optional)
                  </label>
                  <input
                    id={relationshipId}
                    type="text"
                    className="m3-input"
                    value={draftRelationship}
                    onChange={(e) => setDraftRelationship(e.target.value)}
                    placeholder="Mother, Father, Grandmother"
                    disabled={saving}
                  />
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                <label htmlFor={languageId} className="type-label-medium">
                  Preferred language
                </label>
                <select
                  id={languageId}
                  className="m3-input"
                  value={draftLanguage}
                  onChange={(e) => {
                    const nextCode = e.target.value;
                    setDraftLanguage(nextCode);
                    const nextLang = langMap.get(nextCode);
                    if (nextLang?.default_speaker) {
                      setDraftSpeaker(nextLang.default_speaker);
                    }
                  }}
                  disabled={saving}
                >
                  {languages.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.native_name} ({lang.name})
                    </option>
                  ))}
                </select>
                {selectedLangInfo?.tone_note ? (
                  <p
                    className="type-body-small"
                    style={{
                      margin: "var(--space-0)",
                      color: "var(--color-on-surface-variant)",
                    }}
                  >
                    {selectedLangInfo.tone_note}
                  </p>
                ) : null}
              </div>

              {/* Tone selector */}
              <fieldset
                style={{
                  border: "none",
                  margin: "var(--space-0)",
                  padding: "var(--space-0)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "var(--space-2)",
                }}
              >
                <legend
                  className="type-label-medium"
                  style={{ padding: "var(--space-0)", marginBottom: "var(--space-2)" }}
                >
                  Speaking tone
                </legend>
                <div
                  role="radiogroup"
                  aria-label="Speaking tone"
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "var(--space-2)",
                  }}
                >
                  {TONE_OPTIONS.map((option) => {
                    const selected = draftTone === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={saving}
                        className="chip-hit"
                        onClick={() => setDraftTone(option.value)}
                      >
                        <span
                          className="chip-visual"
                          style={{
                            backgroundColor: selected
                              ? "var(--color-primary-container)"
                              : "var(--color-surface-container-lowest)",
                            borderColor: selected ? "transparent" : "var(--color-outline)",
                            color: selected
                              ? "var(--color-on-primary-container)"
                              : "var(--color-on-surface)",
                            fontWeight: selected ? 600 : 500,
                          }}
                        >
                          {selected ? (
                            <Check size={16} strokeWidth={1.75} aria-hidden="true" />
                          ) : null}
                          {option.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p
                  className="type-body-small"
                  style={{
                    margin: "var(--space-0)",
                    color: "var(--color-on-surface-variant)",
                  }}
                >
                  {TONE_OPTIONS.find((opt) => opt.value === draftTone)?.hint}
                </p>
              </fieldset>

              {/* Dynamic speaker dropdown */}
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                <label htmlFor={speakerId} className="type-label-medium">
                  Read-aloud voice
                  {loadingSpeakers ? " (loading...)" : ""}
                </label>
                <select
                  id={speakerId}
                  className="m3-input"
                  value={draftSpeaker}
                  onChange={(e) => setDraftSpeaker(e.target.value)}
                  disabled={saving || loadingSpeakers || speakerChoices.length === 0}
                >
                  {speakerChoices.map((choice) => (
                    <option key={choice.id} value={choice.id}>
                      {choice.label}
                    </option>
                  ))}
                </select>
                {showFallbackNote ? (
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
                      style={{ flexShrink: 0, marginTop: "var(--space-0)" }}
                    />
                    <span>
                      Native {selectedLangInfo?.name ?? "language"} voices are not listed in the current speech catalog yet. Using a verified fallback voice persona.
                    </span>
                  </p>
                ) : null}
              </div>

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: "var(--space-3)",
                }}
              >
                <button
                  type="submit"
                  className="m3-btn m3-btn-primary"
                  disabled={saving || (!isCreating && !formDirty)}
                  aria-busy={saving}
                >
                  {saving ? (
                    <>
                      <Loader2 size={20} strokeWidth={1.75} className="spinner" aria-hidden="true" />
                      <span>{isCreating ? "Creating..." : "Saving..."}</span>
                    </>
                  ) : (
                    <span>{isCreating ? "Create profile" : "Save changes"}</span>
                  )}
                </button>

                {isCreating && profiles.length > 0 ? (
                  <button
                    type="button"
                    className="m3-btn m3-btn-text"
                    disabled={saving}
                    onClick={() => {
                      setIsCreating(false);
                      setFormNotice(null);
                    }}
                  >
                    Cancel
                  </button>
                ) : null}
              </div>

              <div aria-live="polite">
                {formNotice ? (
                  <Banner tone={formNotice.tone} onDismiss={() => setFormNotice(null)}>
                    {formNotice.text}
                  </Banner>
                ) : null}
              </div>
            </form>

            {/* Memory snippets (only when editing an existing profile) */}
            {!isCreating && selectedProfile ? (
              <>
                <section
                  aria-labelledby="memory-heading"
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "var(--space-4)",
                    paddingTop: "var(--space-6)",
                    borderTop: "1px solid var(--color-outline-variant)",
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
                    <h3
                      id="memory-heading"
                      className="type-title-medium"
                      style={{
                        margin: "var(--space-0)",
                        display: "flex",
                        alignItems: "center",
                        gap: "var(--space-2)",
                      }}
                    >
                      <Bookmark
                        size={16}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        style={{ color: "var(--color-primary)" }}
                      />
                      <span>Memory notes</span>
                      <span
                        className="type-body-small tabular-nums"
                        style={{
                          color: "var(--color-on-surface-variant)",
                          fontWeight: 400,
                        }}
                      >
                        ({selectedProfile.memory_snippets.length})
                      </span>
                    </h3>
                    <p
                      className="type-body-small"
                      style={{
                        margin: "var(--space-0)",
                        color: "var(--color-on-surface-variant)",
                      }}
                    >
                      Short facts remembered for {selectedProfile.display_name} and passed into call card generation.
                    </p>
                  </div>

                  <form
                    onSubmit={handleAddMemory}
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "flex-end",
                      gap: "var(--space-2)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "var(--space-2)",
                        flex: "1 1 14rem",
                        minWidth: 0,
                      }}
                    >
                      <label htmlFor={memoryInputId} className="type-label-medium">
                        Add a memory note
                      </label>
                      <input
                        id={memoryInputId}
                        type="text"
                        className="m3-input"
                        lang={detectIndicLang(
                          memoryDraft,
                          toHtmlLang(selectedProfile.language_code)
                        )}
                        placeholder="Doctor moved BP checkup to Monday"
                        value={memoryDraft}
                        onChange={(e) => setMemoryDraft(e.target.value)}
                        disabled={addingMemory}
                      />
                    </div>
                    <button
                      type="submit"
                      className="m3-btn m3-btn-tonal"
                      disabled={addingMemory || !memoryDraft.trim()}
                      aria-busy={addingMemory}
                    >
                      {addingMemory ? (
                        <Loader2 size={20} strokeWidth={1.75} className="spinner" aria-hidden="true" />
                      ) : (
                        <Plus size={20} strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span>Add note</span>
                    </button>
                  </form>

                  <div aria-live="polite">
                    {memoryNotice ? (
                      <Banner
                        tone={memoryNotice.tone}
                        onDismiss={() => setMemoryNotice(null)}
                      >
                        {memoryNotice.text}
                      </Banner>
                    ) : null}
                  </div>

                  {selectedProfile.memory_snippets.length === 0 ? (
                    <p
                      className="type-body-small"
                      style={{
                        margin: "var(--space-0)",
                        color: "var(--color-on-surface-variant)",
                      }}
                    >
                      No memory notes saved yet. Add a preference such as best call time or an upcoming appointment.
                    </p>
                  ) : (
                    <ul className="hairline-list">
                      {selectedProfile.memory_snippets.map((snippet) => {
                        const detected = detectIndicLang(
                          snippet.text,
                          toHtmlLang(selectedProfile.language_code)
                        );
                        const busy = deletingMemoryId === snippet.id;
                        return (
                          <li
                            key={snippet.id}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "var(--space-2)",
                              padding: "var(--space-3) var(--space-0)",
                              borderBottom: "1px solid var(--color-outline-variant)",
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <p
                                className="type-body-medium"
                                lang={detected}
                                style={{ margin: "var(--space-0)" }}
                              >
                                {snippet.text}
                              </p>
                              {snippet.created_at ? (
                                <p
                                  className="type-body-small"
                                  style={{
                                    margin: "var(--space-0)",
                                    marginTop: "var(--space-1)",
                                    color: "var(--color-on-surface-variant)",
                                  }}
                                >
                                  {formatShortDate(snippet.created_at)}
                                </p>
                              ) : null}
                            </div>

                            <button
                              type="button"
                              className="m3-icon-btn"
                              disabled={busy}
                              aria-label={`Delete memory note: ${snippet.text}`}
                              onClick={() => handleDeleteMemory(snippet.id)}
                              style={{ color: "var(--color-on-surface-variant)" }}
                            >
                              {busy ? (
                                <Loader2
                                  size={20}
                                  strokeWidth={1.75}
                                  className="spinner"
                                  aria-hidden="true"
                                />
                              ) : (
                                <Trash2 size={20} strokeWidth={1.75} aria-hidden="true" />
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                {/* Delete profile section */}
                <section
                  aria-label="Remove profile"
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "var(--space-3)",
                    paddingTop: "var(--space-6)",
                    borderTop: "1px solid var(--color-outline-variant)",
                  }}
                >
                  <p
                    className="type-body-small"
                    style={{
                      margin: "var(--space-0)",
                      color: "var(--color-on-surface-variant)",
                    }}
                  >
                    Deleting removes all notes, open items, call cards, and debriefs for {selectedProfile.display_name}.
                  </p>
                  <button
                    ref={deleteTriggerRef}
                    type="button"
                    className="m3-btn m3-btn-outlined"
                    onClick={() => {
                      setDeleteError(null);
                      setConfirmDeleteOpen(true);
                    }}
                    style={{
                      color: "var(--color-error)",
                      borderColor: "var(--color-error)",
                    }}
                  >
                    <Trash2 size={20} strokeWidth={1.75} aria-hidden="true" />
                    <span>Delete profile</span>
                  </button>
                </section>
              </>
            ) : null}
          </aside>
        </div>
      )}

      {/* Accessible Delete Confirmation Modal */}
      {confirmDeleteOpen && selectedProfile ? (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingProfile) {
              setConfirmDeleteOpen(false);
            }
          }}
        >
          <div
            ref={modalPanelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={deleteTitleId}
            className="modal-panel"
          >
            <h2
              id={deleteTitleId}
              className="type-title-large"
              style={{ margin: "var(--space-0)" }}
            >
              Delete {selectedProfile.display_name}?
            </h2>
            <p
              className="type-body-medium"
              style={{
                margin: "var(--space-0)",
                color: "var(--color-on-surface-variant)",
              }}
            >
              This permanently removes this profile along with its saved voice notes, open items, call cards, debriefs, and memory notes. This action cannot be undone.
            </p>

            {deleteError ? (
              <Banner tone="error">{deleteError}</Banner>
            ) : null}

            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "flex-end",
                gap: "var(--space-2)",
              }}
            >
              <button
                ref={cancelDeleteBtnRef}
                type="button"
                className="m3-btn m3-btn-text"
                disabled={deletingProfile}
                onClick={() => setConfirmDeleteOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="m3-btn m3-btn-error"
                disabled={deletingProfile}
                aria-busy={deletingProfile}
                onClick={handleConfirmDeleteProfile}
              >
                {deletingProfile ? (
                  <>
                    <Loader2 size={20} strokeWidth={1.75} className="spinner" aria-hidden="true" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <span>Delete profile</span>
                )}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
