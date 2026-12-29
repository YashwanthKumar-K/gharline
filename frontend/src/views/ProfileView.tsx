import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, RefreshCw } from "lucide-react";
import {
  ApiError,
  detectIndicLang,
  fetchProfileComment,
  getBrowserTimeZone,
  getCachedProfileComment,
  getLocalDateIso,
  getProgress,
} from "../api";
import { Banner } from "../components/Banner";
import { getMemberSwatchIndex, MonogramAvatar } from "../components/Controls";
import { BadgesSection } from "../components/UiExtras";
import type {
  FamilyProfile,
  ProfileCommentResponse,
  ProgressCounts,
  ProgressResponse,
} from "../types";

interface ProfileViewProps {
  profiles: FamilyProfile[];
  activeProfileId: string | null;
  onSelectProfile: (profileId: string) => void;
  onOpenDesk: () => void;
  onDataChanged: () => void;
}

function buildPlainCommentSummary(
  counts: ProgressCounts | null | undefined,
  earnedCount: number
): string {
  const totalCalls = counts?.total_calls_household ?? 0;
  const storiesSaved = counts?.stories_household ?? 0;
  if (totalCalls === 0) {
    return "Log your first call to start your family calling streak and badges.";
  }
  const callWord = totalCalls === 1 ? "call" : "calls";
  const storyWord = storiesSaved === 1 ? "story" : "stories";
  return `${totalCalls} ${callWord} logged, ${earnedCount} of 7 badges earned, and ${storiesSaved} ${storyWord} saved.`;
}

export function ProfileView({
  profiles,
  activeProfileId,
  onSelectProfile,
  onOpenDesk,
  onDataChanged,
}: ProfileViewProps) {
  const targetProfileId = activeProfileId ?? profiles[0]?.id ?? null;
  const onDataChangedRef = useRef(onDataChanged);
  onDataChangedRef.current = onDataChanged;
  const commentAttemptedRef = useRef<Set<string>>(new Set());

  const [progress, setProgress] = useState<ProgressResponse | null>(null);
  const [progressLoading, setProgressLoading] = useState(Boolean(targetProfileId));
  const [progressError, setProgressError] = useState<string | null>(null);

  const [commentRes, setCommentRes] = useState<ProfileCommentResponse | null>(null);
  const [commentLoading, setCommentLoading] = useState(true);
  const [commentRefreshing, setCommentRefreshing] = useState(false);

  const earnedCount = useMemo(
    () => (progress?.badges ?? []).filter((badge) => badge.earned).length,
    [progress?.badges]
  );

  const makeFallbackComment = useCallback(
    (
      localDate: string,
      errorMsg: string | null,
      countsSnapshot: ProgressCounts | null | undefined,
      earnedSnapshot: number
    ): ProfileCommentResponse => ({
      comment_date: localDate,
      comment: buildPlainCommentSummary(countsSnapshot, earnedSnapshot),
      cache_hit: false,
      fallback: true,
      model_id: null,
      created_at: null,
      error: errorMsg,
    }),
    []
  );

  const progressCountsRef = useRef<ProgressCounts | null | undefined>(null);
  progressCountsRef.current = progress?.counts;
  const earnedCountRef = useRef(0);
  earnedCountRef.current = earnedCount;

  useEffect(() => {
    if (!targetProfileId) {
      setProgress(null);
      setProgressLoading(false);
      setProgressError(null);
      return;
    }

    let cancelled = false;
    setProgressLoading(true);
    setProgressError(null);

    getProgress(targetProfileId, getBrowserTimeZone())
      .then((res) => {
        if (!cancelled) setProgress(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setProgressError(
            err instanceof ApiError
              ? err.message
              : "Could not load household calling stats. Retry later."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setProgressLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [targetProfileId]);

  useEffect(() => {
    let cancelled = false;
    const localDate = getLocalDateIso();
    const tz = getBrowserTimeZone();

    setCommentLoading(true);
    setCommentRefreshing(false);

    getCachedProfileComment(localDate, tz)
      .then((cached) => {
        if (cancelled) return null;
        if (cached) {
          setCommentRes(cached);
          setCommentLoading(false);
          return null;
        }
        if (commentAttemptedRef.current.has(localDate)) {
          setCommentRes(
            makeFallbackComment(
              localDate,
              null,
              progressCountsRef.current,
              earnedCountRef.current
            )
          );
          setCommentLoading(false);
          return null;
        }
        commentAttemptedRef.current.add(localDate);
        return fetchProfileComment({
          refresh: false,
          local_date: localDate,
          tz,
        });
      })
      .then((fetched) => {
        if (cancelled || !fetched) return;
        const safeText =
          fetched.comment.trim() ||
          buildPlainCommentSummary(
            progressCountsRef.current,
            earnedCountRef.current
          );
        setCommentRes({
          ...fetched,
          comment: safeText,
        });
        if (!fetched.cache_hit && !fetched.fallback) {
          onDataChangedRef.current();
        }
      })
      .catch((err) => {
        if (cancelled) return;
        commentAttemptedRef.current.add(localDate);
        setCommentRes(
          makeFallbackComment(
            localDate,
            err instanceof ApiError ? err.message : "Could not load daily note.",
            progressCountsRef.current,
            earnedCountRef.current
          )
        );
      })
      .finally(() => {
        if (!cancelled) setCommentLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [makeFallbackComment]);

  const handleRefreshComment = async () => {
    if (commentRefreshing || commentLoading) return;
    const localDate = getLocalDateIso();
    const tz = getBrowserTimeZone();
    commentAttemptedRef.current.add(localDate);
    setCommentRefreshing(true);
    try {
      const res = await fetchProfileComment({
        refresh: true,
        local_date: localDate,
        tz,
      });
      const safeText =
        res.comment.trim() ||
        buildPlainCommentSummary(progress?.counts, earnedCount);
      setCommentRes({
        ...res,
        comment: safeText,
      });
      if (!res.cache_hit && !res.fallback) {
        onDataChangedRef.current();
      }
    } catch (err) {
      setCommentRes(
        makeFallbackComment(
          localDate,
          err instanceof ApiError ? err.message : "Could not refresh daily note.",
          progress?.counts,
          earnedCount
        )
      );
    } finally {
      setCommentRefreshing(false);
    }
  };

  const counts = progress?.counts;
  const totalCalls = counts?.total_calls_household ?? 0;
  const activeStreak = counts?.active_streak_household ?? 0;
  const bestStreak = counts?.best_streak_household ?? 0;
  const resolvedItems = counts?.resolved_items_household ?? 0;
  const storiesSaved = counts?.stories_household ?? 0;

  const commentBusy = commentLoading || commentRefreshing;
  const noteLabel = commentLoading
    ? "Checking today's note"
    : commentRefreshing
      ? "Refreshing note"
      : commentRes?.fallback
        ? "Plain summary"
        : commentRes?.cache_hit
          ? "Cached for today"
          : "Today's note";

  const displayedComment =
    commentRes?.comment?.trim() ||
    buildPlainCommentSummary(progress?.counts, earnedCount);

  return (
    <div className="stack-6">
      {/* Header */}
      <section
        aria-labelledby="profile-view-heading"
        className="profile-view-header"
      >
        <div className="stack-2" style={{ minWidth: 0 }}>
          <h1 id="profile-view-heading" className="type-headline-large m0">
            Your profile
          </h1>
          <p className="type-body-large m0 muted prose-measure">
            Household calling summary, badges, and daily note.
          </p>
        </div>

        <span
          className={`${
            earnedCount >= 1
              ? "pb-status-stamp pb-status-resolved"
              : "badge-locked-label"
          } tabular-nums`}
        >
          {earnedCount} / {progress?.badges.length || 7} earned
        </span>
      </section>

      {progressError ? (
        <Banner tone="error" title="Could not load stats">
          {progressError}
        </Banner>
      ) : null}

      {/* Separate Once-a-Day LLM Comment Block */}
      <section
        className="profile-comment-card"
        aria-label="Daily profile note"
      >
        <div className="profile-comment-body">
          <span className="daily-nudge-label">{noteLabel}</span>
          <div aria-live="polite">
            {commentLoading && !commentRes ? (
              <p className="type-body-medium m0 muted">
                Preparing a short factual note from your calling summary.
              </p>
            ) : (
              <p className="daily-nudge-text m0">{displayedComment}</p>
            )}
          </div>
        </div>

        <button
          type="button"
          className="pb-btn pb-btn-white pb-btn-shadow"
          disabled={commentBusy}
          aria-busy={commentBusy}
          aria-label="Refresh today's profile note"
          onClick={handleRefreshComment}
        >
          <RefreshCw
            size={18}
            strokeWidth={2}
            className={commentBusy ? "spinner" : undefined}
            aria-hidden="true"
          />
          <span>{commentRefreshing ? "Refreshing…" : "Refresh"}</span>
        </button>
      </section>

      {/* Household Stats Row (Hairline-Divided) */}
      <section
        aria-label="Household calling stats"
        className="profile-stats-strip"
      >
        <div className="profile-stat-cell">
          <span className="monthly-stat-value mono-data">
            {progressLoading ? "—" : totalCalls}
          </span>
          <span className="type-body-small muted">Calls logged</span>
        </div>

        <div className="profile-stat-cell">
          <span className="monthly-stat-value mono-data">
            {progressLoading ? "—" : activeStreak}
          </span>
          <span className="type-body-small muted">Active streak</span>
          <span className="type-body-small muted tabular-nums">
            Best: {progressLoading ? "—" : bestStreak}
          </span>
        </div>

        <div className="profile-stat-cell">
          <span className="monthly-stat-value mono-data">
            {progressLoading ? "—" : resolvedItems}
          </span>
          <span className="type-body-small muted">Items resolved</span>
        </div>

        <div className="profile-stat-cell">
          <span className="monthly-stat-value mono-data">
            {progressLoading ? "—" : storiesSaved}
          </span>
          <span className="type-body-small muted">Stories saved</span>
        </div>
      </section>

      {/* All 7 Badges */}
      <BadgesSection
        badges={progress?.badges ?? []}
        profileName="your family"
      />

      {/* Family Goals List */}
      <section
        aria-labelledby="profile-goals-heading"
        className="profile-goals-section"
      >
        <div className="badges-header">
          <div>
            <h2 id="profile-goals-heading" className="type-title-large m0">
              Family goals
            </h2>
            <p className="type-body-small m0 muted">
              Select a relative to open their Call desk.
            </p>
          </div>
          <span className="badge-locked-label tabular-nums">
            {profiles.length} {profiles.length === 1 ? "member" : "members"}
          </span>
        </div>

        {profiles.length === 0 ? (
          <p className="type-body-medium m0 muted">
            Add a family member in Family to set a calling goal.
          </p>
        ) : (
          <ul className="hairline-list">
            {profiles.map((person, index) => {
              const goalDays = person.call_goal_days ?? 2;
              const goalUnit = goalDays === 1 ? "day" : "days";
              const nameLang = detectIndicLang(person.display_name, "en");
              const swatchIdx = getMemberSwatchIndex(index);

              return (
                <li key={person.id} className="profile-goal-item">
                  <button
                    type="button"
                    className="profile-goal-row-btn"
                    onClick={() => {
                      onSelectProfile(person.id);
                      onOpenDesk();
                    }}
                  >
                    <MonogramAvatar
                      name={person.display_name}
                      seed={person.id}
                      size="sm"
                      colorIndex={swatchIdx}
                    />
                    <div className="profile-goal-copy">
                      <span
                        lang={nameLang && nameLang !== "en" ? nameLang : undefined}
                        className="type-title-small"
                      >
                        {person.display_name}
                      </span>
                      {person.relationship ? (
                        <span className="type-body-small muted">
                          {person.relationship}
                        </span>
                      ) : null}
                    </div>
                    <span className="badge-locked-label tabular-nums">
                      Every {goalDays} {goalUnit}
                    </span>
                    <ChevronRight
                      size={18}
                      strokeWidth={2}
                      className="muted"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
