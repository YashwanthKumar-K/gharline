import { useEffect, useId, useMemo, useState } from "react";
import {
  Award,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  Pencil,
  Phone,
  PhoneCall,
  RefreshCw,
  Repeat,
  RotateCcw,
  Share2,
  Trash2,
  Users,
} from "lucide-react";
import { ApiError, detectIndicLang, getLocalDateIso } from "../api";
import { Banner } from "./Banner";
import type { BadgeInfo, DailyNudgeResponse, Story } from "../types";
import {
  buildCallCadenceDays,
  copyText,
  formatLocalDateLabel,
  shareOrCopy,
} from "../utils/uiHelpers";

interface EmptyStateProps {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  icon?: React.ReactNode;
}

function SmallKolamEmblem() {
  return (
    <svg
      width="56"
      height="56"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="empty-state-kolam"
    >
      <circle cx="32" cy="32" r="26" stroke="currentColor" strokeWidth="2" />
      <path
        d="M32 10C38 18 38 26 32 32C26 26 26 18 32 10Z"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        d="M32 54C38 46 38 38 32 32C26 38 26 46 32 54Z"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        d="M10 32C18 26 26 26 32 32C26 38 18 38 10 32Z"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        d="M54 32C46 26 38 26 32 32C38 38 46 38 54 32Z"
        stroke="currentColor"
        strokeWidth="2"
      />
      <circle cx="32" cy="32" r="3.5" fill="var(--color-marigold)" />
      <circle cx="32" cy="18" r="2" fill="currentColor" />
      <circle cx="32" cy="46" r="2" fill="currentColor" />
      <circle cx="18" cy="32" r="2" fill="currentColor" />
      <circle cx="46" cy="32" r="2" fill="currentColor" />
    </svg>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
  icon,
}: EmptyStateProps) {
  return (
    <div className="empty-state-box">
      <div className="empty-state-icon">{icon ?? <SmallKolamEmblem />}</div>
      <div className="empty-state-copy">
        <p className="type-title-small m0">{title}</p>
        <p className="type-body-medium m0 muted prose-measure">{description}</p>
      </div>
      {actionLabel && onAction ? (
        <button
          type="button"
          className="pb-btn pb-btn-cobalt pb-btn-shadow"
          onClick={onAction}
        >
          <span>{actionLabel}</span>
        </button>
      ) : null}
    </div>
  );
}

interface ShareCopyButtonsProps {
  title: string;
  text: string;
  compact?: boolean;
}

export function ShareCopyButtons({
  title,
  text,
  compact = false,
}: ShareCopyButtonsProps) {
  const [feedback, setFeedback] = useState<"shared" | "copied" | "failed" | null>(
    null
  );

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2200);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const handleShare = async () => {
    const result = await shareOrCopy(title, text);
    setFeedback(result);
  };

  const handleCopy = async () => {
    const ok = await copyText(text);
    setFeedback(ok ? "copied" : "failed");
  };

  return (
    <div className={`share-copy-row${compact ? " share-copy-row-compact" : ""}`}>
      <button
        type="button"
        className="pb-btn pb-btn-white pb-btn-shadow share-copy-btn"
        onClick={handleShare}
        aria-label={`Share ${title}`}
      >
        <Share2 size={18} strokeWidth={2} aria-hidden="true" />
        <span>{feedback === "shared" ? "Shared" : "Share"}</span>
      </button>
      <button
        type="button"
        className="pb-btn pb-btn-white pb-btn-shadow share-copy-btn"
        onClick={handleCopy}
        aria-label={`Copy ${title}`}
      >
        {feedback === "copied" ? (
          <Check size={18} strokeWidth={2.25} aria-hidden="true" />
        ) : (
          <Copy size={18} strokeWidth={2} aria-hidden="true" />
        )}
        <span>{feedback === "copied" ? "Copied" : "Copy"}</span>
      </button>
      {feedback === "failed" ? (
        <span className="type-body-small share-copy-error" role="status">
          Could not copy
        </span>
      ) : null}
    </div>
  );
}

interface PwaInstallCardProps {
  visible: boolean;
  canPrompt: boolean;
  onInstall: () => void;
  onDismiss: () => void;
}

export function PwaInstallCard({
  visible,
  canPrompt,
  onInstall,
  onDismiss,
}: PwaInstallCardProps) {
  if (!visible) return null;

  return (
    <aside
      className="pwa-install-card"
      role="region"
      aria-label="Install GharLine app"
    >
      <div className="pwa-install-copy">
        <p className="type-title-small m0">Keep GharLine on your home screen</p>
        <p className="type-body-small m0 muted">
          {canPrompt
            ? "Install for one-tap access before Sunday calls."
            : "Use your browser menu and choose Add to Home Screen."}
        </p>
      </div>
      <div className="pwa-install-actions">
        {canPrompt ? (
          <button
            type="button"
            className="pb-btn pb-btn-cobalt pb-btn-shadow"
            onClick={onInstall}
          >
            <Download size={18} strokeWidth={2} aria-hidden="true" />
            <span>Install app</span>
          </button>
        ) : null}
        <button
          type="button"
          className="pb-btn pb-btn-white pb-btn-shadow"
          onClick={onDismiss}
        >
          <span>Not now</span>
        </button>
      </div>
    </aside>
  );
}

interface CallCadenceViewProps {
  callDates: string[];
  todayIso: string;
  goalDays: number;
  nextDueDate: string | null;
  isOverdue: boolean;
  uniqueCallDays: number;
  totalCalls: number;
  profileName: string;
}

export function CallCadenceView({
  callDates,
  todayIso,
  goalDays,
  nextDueDate,
  isOverdue,
  uniqueCallDays,
  totalCalls,
  profileName,
}: CallCadenceViewProps) {
  const days = useMemo(
    () => buildCallCadenceDays(callDates, todayIso, 28),
    [callDates, todayIso]
  );
  const calledInWindow = useMemo(
    () => days.filter((day) => day.called).length,
    [days]
  );

  const dueLabel = nextDueDate
    ? isOverdue
      ? `Overdue since ${formatLocalDateLabel(nextDueDate)}`
      : nextDueDate === todayIso
        ? "Next call due today"
        : `Next due ${formatLocalDateLabel(nextDueDate)}`
    : "Log a call to start your streak";

  return (
    <section
      className="weekly-heatmap"
      aria-label={`Call cadence for ${profileName}`}
    >
      <div className="row-between" style={{ gap: "var(--space-2)" }}>
        <div>
          <h3 className="type-title-small m0">
            Last {days.length} days with {profileName}
          </h3>
          <p className="type-body-small m0 muted tabular-nums">
            Goal: every {goalDays} {goalDays === 1 ? "day" : "days"} ·{" "}
            {calledInWindow} {calledInWindow === 1 ? "day" : "days"} called in
            window · {dueLabel}
          </p>
        </div>
        <span className="type-body-small muted heatmap-legend">
          <span className="cadence-dot" aria-hidden="true" /> Quiet
          <span
            className="cadence-dot cadence-dot-called"
            aria-hidden="true"
          />{" "}
          Called
        </span>
      </div>

      <div className="cadence-grid" role="list">
        {days.map((day) => (
          <div
            key={day.dateIso}
            role="listitem"
            className={`cadence-cell${day.called ? " cadence-cell-called" : ""}${
              day.isToday ? " cadence-cell-today" : ""
            }`}
            title={`${day.label}: ${day.called ? "call logged" : "no call logged"}`}
            aria-label={`${day.label}${day.isToday ? " (today)" : ""}: ${
              day.called ? "call logged" : "no call"
            }`}
          >
            <span
              className={`cadence-dot${day.called ? " cadence-dot-called" : ""}`}
              aria-hidden="true"
            />
            <span className="cadence-label">
              {day.isToday ? "Today" : day.label}
            </span>
          </div>
        ))}
      </div>

      <p className="type-body-small m0 muted tabular-nums">
        {uniqueCallDays} unique call {uniqueCallDays === 1 ? "day" : "days"} ·{" "}
        {totalCalls} total {totalCalls === 1 ? "call" : "calls"} recorded
      </p>
    </section>
  );
}

interface MonthlySummaryCardProps {
  profileName: string;
  languageCode: string;
  monthLabel: string;
  callsCount: number;
  resolvedCount: number;
  nextCallLabel: string;
  streakCurrent: number;
  streakBest: number;
  goalDays: number;
}

export function MonthlySummaryCard({
  profileName,
  languageCode,
  monthLabel,
  callsCount,
  resolvedCount,
  nextCallLabel,
  streakCurrent,
  streakBest,
  goalDays,
}: MonthlySummaryCardProps) {
  const goalUnit = goalDays === 1 ? "day" : "days";
  const shareText = [
    `GharLine monthly check-in: ${monthLabel} (${profileName})`,
    `Language: ${languageCode}`,
    `Calls logged: ${callsCount}`,
    `Open items resolved: ${resolvedCount}`,
    `Goal streak: ${streakCurrent} (best ${streakBest}, every ${goalDays} ${goalUnit})`,
    `Next call: ${nextCallLabel}`,
  ].join("\n");

  return (
    <section
      className="monthly-summary-card"
      aria-label={`Monthly summary for ${profileName}`}
    >
      <div className="row-between">
        <div>
          <h3 className="type-title-large m0">
            This month with {profileName}
          </h3>
          <p className="type-body-small m0 muted">{monthLabel}</p>
        </div>
        <ShareCopyButtons
          title={`${monthLabel} summary with ${profileName}`}
          text={shareText}
          compact
        />
      </div>
      <div className="monthly-summary-stats">
        <div className="monthly-stat">
          <span className="monthly-stat-value mono-data">{callsCount}</span>
          <span className="type-body-small muted">
            {callsCount === 1 ? "Call logged" : "Calls logged"}
          </span>
        </div>
        <div className="monthly-stat">
          <span className="monthly-stat-value mono-data">{resolvedCount}</span>
          <span className="type-body-small muted">
            {resolvedCount === 1 ? "Item resolved" : "Items resolved"}
          </span>
        </div>
        <div className="monthly-stat">
          <span className="monthly-stat-value mono-data">{streakCurrent}</span>
          <span className="type-body-small muted">Goal streak</span>
          <span className="type-body-small muted tabular-nums">
            Best: {streakBest} · Every {goalDays} {goalUnit}
          </span>
        </div>
        <div className="monthly-stat monthly-stat-next">
          <span className="type-title-small m0">{nextCallLabel}</span>
          <span className="type-body-small muted">Next call</span>
        </div>
      </div>
    </section>
  );
}

function renderBadgeIcon(badge: BadgeInfo) {
  const id = badge.id.toLowerCase();
  const name = badge.name.toLowerCase();
  if (id.includes("first_ring") || name.includes("first ring")) {
    return <Phone size={20} strokeWidth={2} aria-hidden="true" />;
  }
  if (id.includes("regular") || name.includes("regular")) {
    return <Repeat size={20} strokeWidth={2} aria-hidden="true" />;
  }
  if (id.includes("never_far") || name.includes("never far")) {
    return <PhoneCall size={20} strokeWidth={2} aria-hidden="true" />;
  }
  if (id.includes("promise") || name.includes("promise kept")) {
    return <CheckCircle2 size={20} strokeWidth={2} aria-hidden="true" />;
  }
  if (id.includes("story") || name.includes("story keeper")) {
    return <BookOpen size={20} strokeWidth={2} aria-hidden="true" />;
  }
  if (id.includes("full_house") || name.includes("full house")) {
    return <Users size={20} strokeWidth={2} aria-hidden="true" />;
  }
  if (id.includes("comeback") || name.includes("comeback")) {
    return <RotateCcw size={20} strokeWidth={2} aria-hidden="true" />;
  }
  return <Award size={20} strokeWidth={2} aria-hidden="true" />;
}

interface BadgesSectionProps {
  badges: BadgeInfo[];
  profileName: string;
}

export function BadgesSection({ badges, profileName }: BadgesSectionProps) {
  const earnedCount = useMemo(
    () => badges.filter((badge) => badge.earned).length,
    [badges]
  );

  return (
    <section
      id="section-badges"
      aria-labelledby="badges-heading"
      className="badges-section"
    >
      <div className="badges-header">
        <div>
          <h2 id="badges-heading" className="type-title-large m0">
            Badges
          </h2>
          <p className="type-body-small m0 muted">
            Earned stamps stay earned even if a goal streak resets for{" "}
            {profileName}.
          </p>
        </div>
        <span
          className={`${
            earnedCount >= 1
              ? "pb-status-stamp pb-status-resolved"
              : "badge-locked-label"
          } tabular-nums`}
        >
          {earnedCount} / {badges.length || 7} earned
        </span>
      </div>

      {badges.length === 0 ? (
        <p className="type-body-medium m0 muted">
          Badge progress will appear once calls or stories are loaded.
        </p>
      ) : (
        <ul className="hairline-list badges-list">
          {badges.map((badge) => {
            const safeTarget = Math.max(1, badge.target);
            const clampedCurrent = Math.max(0, Math.min(safeTarget, badge.current));
            const pct = badge.earned
              ? 100
              : Math.round((clampedCurrent / safeTarget) * 100);
            const earnedDate = badge.earned_at
              ? formatLocalDateLabel(badge.earned_at.slice(0, 10))
              : "";

            return (
              <li
                key={badge.id}
                className={`badge-row${badge.earned ? " badge-row-earned" : ""}`}
              >
                <span
                  className={`badge-icon-wrap${
                    badge.earned ? " badge-icon-earned" : ""
                  }`}
                >
                  {renderBadgeIcon(badge)}
                </span>

                <div className="badge-copy">
                  <div className="row-wrap" style={{ gap: "var(--space-2)" }}>
                    <span className="type-title-small">{badge.name}</span>
                    {badge.earned ? (
                      <span className="badge-earned-stamp">
                        Earned{earnedDate ? ` · ${earnedDate}` : ""}
                      </span>
                    ) : (
                      <span className="badge-locked-label tabular-nums">
                        {badge.current} / {badge.target}
                      </span>
                    )}
                  </div>
                  <p className="type-body-small m0 muted prose-measure">
                    {badge.rule}
                  </p>
                </div>

                <div className="badge-progress-wrap" aria-hidden="true">
                  <div className="badge-progress-track">
                    <div
                      className={`badge-progress-fill${
                        badge.earned ? " badge-progress-fill-earned" : ""
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

interface StoriesSectionProps {
  profileName: string;
  htmlLang: string;
  stories: Story[];
  loading: boolean;
  onCreateStory: (payload: {
    question: string;
    answer: string;
    story_date: string;
  }) => Promise<void>;
  onUpdateStory: (
    storyId: string,
    payload: { question: string; answer: string; story_date: string }
  ) => Promise<void>;
  onDeleteStory: (storyId: string) => Promise<void>;
}

export function StoriesSection({
  profileName,
  htmlLang,
  stories,
  loading,
  onCreateStory,
  onUpdateStory,
  onDeleteStory,
}: StoriesSectionProps) {
  const questionId = useId();
  const answerId = useId();
  const dateId = useId();
  const editQuestionId = useId();
  const editAnswerId = useId();
  const editDateId = useId();

  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [storyDate, setStoryDate] = useState(() => getLocalDateIso());
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editQuestion, setEditQuestion] = useState("");
  const [editAnswer, setEditAnswer] = useState("");
  const [editDate, setEditDate] = useState("");
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const sortedStories = useMemo(() => {
    return [...stories].sort((a, b) => {
      const dateCmp = (b.story_date || "").localeCompare(a.story_date || "");
      if (dateCmp !== 0) return dateCmp;
      return (b.created_at || "").localeCompare(a.created_at || "");
    });
  }, [stories]);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    const q = question.trim();
    const a = answer.trim();
    if (!q || !a) {
      setNotice({
        tone: "error",
        text: "Enter both a question prompt and the story answer.",
      });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      await onCreateStory({
        question: q,
        answer: a,
        story_date: storyDate || getLocalDateIso(),
      });
      setQuestion("");
      setAnswer("");
      setStoryDate(getLocalDateIso());
      setNotice({
        tone: "success",
        text: "Family story saved.",
      });
    } catch (err) {
      setNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not save story. Retry.",
      });
    } finally {
      setSaving(false);
    }
  };

  const beginEdit = (story: Story) => {
    setEditingId(story.id);
    setEditQuestion(story.question);
    setEditAnswer(story.answer);
    setEditDate(story.story_date || getLocalDateIso());
    setConfirmDeleteId(null);
    setNotice(null);
  };

  const handleSaveEdit = async (event: React.FormEvent, storyId: string) => {
    event.preventDefault();
    const q = editQuestion.trim();
    const a = editAnswer.trim();
    if (!q || !a) {
      setNotice({
        tone: "error",
        text: "Question and answer cannot be empty.",
      });
      return;
    }
    setUpdatingId(storyId);
    setNotice(null);
    try {
      await onUpdateStory(storyId, {
        question: q,
        answer: a,
        story_date: editDate || getLocalDateIso(),
      });
      setEditingId(null);
      setNotice({
        tone: "success",
        text: "Family story updated.",
      });
    } catch (err) {
      setNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not update story. Retry.",
      });
    } finally {
      setUpdatingId(null);
    }
  };

  const handleDelete = async (storyId: string) => {
    setDeletingId(storyId);
    setNotice(null);
    try {
      await onDeleteStory(storyId);
      setConfirmDeleteId(null);
      if (editingId === storyId) {
        setEditingId(null);
      }
      setNotice({
        tone: "success",
        text: "Family story deleted.",
      });
    } catch (err) {
      setNotice({
        tone: "error",
        text:
          err instanceof ApiError
            ? err.message
            : "Could not delete story. Retry.",
      });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section
      id="section-stories"
      aria-labelledby="stories-heading"
      className="stories-section"
    >
      <div className="stories-header">
        <div>
          <h2 id="stories-heading" className="type-title-large m0">
            Family stories
          </h2>
          <p className="type-body-small m0">
            Keepsake stories from {profileName}. Kept completely separate from
            call memories.
          </p>
        </div>
        <span className="pb-open-count tabular-nums">
          {sortedStories.length}{" "}
          {sortedStories.length === 1 ? "story" : "stories"}
        </span>
      </div>

      <div className="pb-block-body stack-6">
        <form onSubmit={handleSave} className="stories-form stack-4">
          <div className="form-two-col">
            <div className="stack-2">
              <label htmlFor={questionId} className="type-label-large">
                Question
              </label>
              <input
                id={questionId}
                type="text"
                lang={detectIndicLang(question, htmlLang)}
                className="m3-input"
                placeholder="What was your favorite festival food growing up?"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                disabled={saving}
                required
              />
            </div>

            <div className="stack-2">
              <label htmlFor={dateId} className="type-label-large">
                Date
              </label>
              <input
                id={dateId}
                type="date"
                className="m3-input mono-data"
                value={storyDate}
                onChange={(e) => setStoryDate(e.target.value)}
                disabled={saving}
                required
              />
            </div>
          </div>

          <div className="stack-2">
            <label htmlFor={answerId} className="type-label-large">
              Answer
            </label>
            <textarea
              id={answerId}
              className="m3-input m3-textarea"
              lang={detectIndicLang(answer, htmlLang)}
              rows={3}
              placeholder="Write down the story in their own words or English."
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              disabled={saving}
              style={{ resize: "vertical" }}
              required
            />
          </div>

          <div className="row-wrap" style={{ gap: "var(--space-4)" }}>
            <button
              type="submit"
              className="pb-btn pb-btn-green pb-btn-shadow"
              disabled={saving || !question.trim() || !answer.trim()}
              aria-busy={saving}
            >
              {saving ? (
                <>
                  <Loader2
                    size={18}
                    strokeWidth={2}
                    className="spinner"
                    aria-hidden="true"
                  />
                  <span>Saving story…</span>
                </>
              ) : (
                <>
                  <BookOpen size={18} strokeWidth={2} aria-hidden="true" />
                  <span>Save story</span>
                </>
              )}
            </button>
          </div>
        </form>

        <div aria-live="polite">
          {notice ? (
            <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>
              {notice.text}
            </Banner>
          ) : null}
        </div>

        <div className="stack-4">
          <h3 className="type-title-medium m0 pb-section-rule">
            Saved stories
          </h3>

          {loading ? (
            <p className="type-body-medium m0 muted">Loading stories…</p>
          ) : sortedStories.length === 0 ? (
            <p className="type-body-medium m0 muted prose-measure">
              No stories saved for {profileName} yet. Record one keepsake answer
              to unlock the Story Keeper badge.
            </p>
          ) : (
            <ul className="hairline-list stories-list">
              {sortedStories.map((story) => {
                const isEditing = editingId === story.id;
                const isConfirmingDelete = confirmDeleteId === story.id;
                const isUpdating = updatingId === story.id;
                const isDeleting = deletingId === story.id;
                const qLang = detectIndicLang(story.question, htmlLang);
                const aLang = detectIndicLang(story.answer, htmlLang);

                if (isEditing) {
                  return (
                    <li key={story.id} className="story-row">
                      <form
                        onSubmit={(e) => handleSaveEdit(e, story.id)}
                        className="story-edit-form stack-4"
                      >
                        <div className="form-two-col">
                          <div className="stack-2">
                            <label
                              htmlFor={editQuestionId}
                              className="type-label-medium"
                            >
                              Question
                            </label>
                            <input
                              id={editQuestionId}
                              type="text"
                              lang={detectIndicLang(editQuestion, htmlLang)}
                              className="m3-input"
                              value={editQuestion}
                              onChange={(e) => setEditQuestion(e.target.value)}
                              disabled={isUpdating}
                              required
                            />
                          </div>
                          <div className="stack-2">
                            <label
                              htmlFor={editDateId}
                              className="type-label-medium"
                            >
                              Date
                            </label>
                            <input
                              id={editDateId}
                              type="date"
                              className="m3-input mono-data"
                              value={editDate}
                              onChange={(e) => setEditDate(e.target.value)}
                              disabled={isUpdating}
                              required
                            />
                          </div>
                        </div>

                        <div className="stack-2">
                          <label
                            htmlFor={editAnswerId}
                            className="type-label-medium"
                          >
                            Answer
                          </label>
                          <textarea
                            id={editAnswerId}
                            className="m3-input m3-textarea"
                            lang={detectIndicLang(editAnswer, htmlLang)}
                            rows={3}
                            value={editAnswer}
                            onChange={(e) => setEditAnswer(e.target.value)}
                            disabled={isUpdating}
                            required
                          />
                        </div>

                        <div
                          className="row-wrap"
                          style={{ gap: "var(--space-2)" }}
                        >
                          <button
                            type="submit"
                            className="pb-btn pb-btn-green pb-btn-shadow"
                            disabled={
                              isUpdating ||
                              !editQuestion.trim() ||
                              !editAnswer.trim()
                            }
                            aria-busy={isUpdating}
                          >
                            {isUpdating ? "Saving…" : "Save changes"}
                          </button>
                          <button
                            type="button"
                            className="pb-btn pb-btn-white pb-btn-shadow"
                            disabled={isUpdating}
                            onClick={() => setEditingId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    </li>
                  );
                }

                return (
                  <li key={story.id} className="story-row stack-2">
                    <div
                      className="row-between"
                      style={{ alignItems: "flex-start", gap: "var(--space-4)" }}
                    >
                      <div className="stack-2" style={{ minWidth: 0, flex: "1 1 16rem" }}>
                        <p className="type-body-small m0 muted mono-data">
                          {story.story_date
                            ? `${story.story_date} · ${formatLocalDateLabel(story.story_date)}`
                            : "No date"}
                        </p>
                        <p
                          className="type-title-small m0"
                          lang={qLang && qLang !== "en" ? qLang : undefined}
                        >
                          {story.question}
                        </p>
                        <p
                          className="type-body-large prose-measure m0"
                          lang={aLang && aLang !== "en" ? aLang : undefined}
                        >
                          {story.answer}
                        </p>
                      </div>

                      <div
                        className="row-wrap"
                        style={{ gap: "var(--space-2)", flexShrink: 0 }}
                      >
                        {isConfirmingDelete ? (
                          <>
                            <button
                              type="button"
                              className="pb-btn pb-btn-vermilion pb-btn-shadow"
                              disabled={isDeleting}
                              aria-busy={isDeleting}
                              onClick={() => handleDelete(story.id)}
                            >
                              {isDeleting ? "Deleting…" : "Confirm delete"}
                            </button>
                            <button
                              type="button"
                              className="pb-btn pb-btn-white pb-btn-shadow"
                              disabled={isDeleting}
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="pb-btn pb-btn-white pb-btn-shadow"
                              onClick={() => beginEdit(story)}
                              aria-label={`Edit story: ${story.question}`}
                            >
                              <Pencil
                                size={18}
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              className="pb-btn pb-btn-white pb-btn-shadow"
                              onClick={() => setConfirmDeleteId(story.id)}
                              aria-label={`Delete story: ${story.question}`}
                            >
                              <Trash2
                                size={18}
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                              <span>Delete</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

interface DailyNudgeStripProps {
  profileName: string;
  htmlLang: string;
  isIndic: boolean;
  nudge: DailyNudgeResponse | null;
  loading: boolean;
  refreshing: boolean;
  daysSinceCall: number | null;
  openCount: number;
  isOverdue: boolean;
  onRefresh: () => void;
  onOpenReminders?: () => void;
}

export function DailyNudgeStrip({
  profileName,
  htmlLang,
  isIndic,
  nudge,
  loading,
  refreshing,
  daysSinceCall,
  openCount,
  isOverdue,
  onRefresh,
  onOpenReminders,
}: DailyNudgeStripProps) {
  const busy = loading || refreshing;
  const fallbackText = `Check in with ${profileName} when you have a few minutes today.`;
  const displayNudge = nudge?.nudge?.trim() || fallbackText;
  const displayOpener = nudge?.fallback ? "" : (nudge?.opener ?? "").trim();
  const openerLang = displayOpener
    ? detectIndicLang(displayOpener, isIndic ? htmlLang : "en")
    : undefined;
  const sourceLabel = loading
    ? "Checking today's nudge"
    : refreshing
      ? "Refreshing nudge"
      : nudge?.fallback
        ? "Plain reminder"
        : nudge?.cache_hit
          ? "Cached for today"
          : "Today's nudge";

  const overdueMeta =
    isOverdue && openCount > 0
      ? daysSinceCall === null
        ? `No calls yet · ${openCount} open`
        : `${daysSinceCall}d since last call · ${openCount} open`
      : null;

  return (
    <section
      className="daily-nudge-strip"
      aria-label={`Today's call nudge for ${profileName}`}
    >
      <div className="daily-nudge-body">
        <div className="row-wrap" style={{ gap: "var(--space-2)" }}>
          <span className="daily-nudge-label">{sourceLabel}</span>
          {overdueMeta ? (
            <span className="daily-nudge-overdue tabular-nums">
              {overdueMeta}
            </span>
          ) : null}
        </div>

        <div aria-live="polite" className="stack-1">
          {loading && !nudge ? (
            <p className="type-body-medium m0 muted">
              Preparing a short check-in line for {profileName}.
            </p>
          ) : (
            <p className="daily-nudge-text m0">{displayNudge}</p>
          )}
          {displayOpener ? (
            <p
              lang={openerLang && openerLang !== "en" ? openerLang : isIndic ? htmlLang : undefined}
              className="daily-nudge-opener m0"
            >
              {displayOpener}
            </p>
          ) : null}
        </div>
      </div>

      <div className="daily-nudge-actions">
        {isOverdue && openCount > 0 && onOpenReminders ? (
          <button
            type="button"
            className="pb-btn pb-btn-white pb-btn-shadow"
            onClick={onOpenReminders}
          >
            <span>Set reminder</span>
          </button>
        ) : null}
        <button
          type="button"
          className="pb-btn pb-btn-white pb-btn-shadow"
          disabled={busy}
          aria-busy={busy}
          aria-label="Refresh today's nudge"
          onClick={onRefresh}
        >
          <RefreshCw
            size={18}
            strokeWidth={2}
            className={busy ? "spinner" : undefined}
            aria-hidden="true"
          />
          <span>{refreshing ? "Refreshing…" : "Refresh"}</span>
        </button>
      </div>
    </section>
  );
}
