import { useEffect, useState } from "react";
import { Check, Copy, Download, Share2 } from "lucide-react";
import { copyText, shareOrCopy, type HeatmapWeek } from "../utils/uiHelpers";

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

interface WeeklyKolamHeatmapProps {
  weeks: HeatmapWeek[];
  profileName: string;
}

export function WeeklyKolamHeatmap({
  weeks,
  profileName,
}: WeeklyKolamHeatmapProps) {
  const activeCount = weeks.filter((w) => w.hasDebrief).length;

  return (
    <section
      className="weekly-heatmap"
      aria-label={`Weekly call cadence for ${profileName}`}
    >
      <div className="row-between">
        <div>
          <h3 className="type-title-small m0">
            Last {weeks.length} weeks with {profileName}
          </h3>
          <p className="type-body-small m0 muted">
            {activeCount === 0
              ? "No logged calls or debriefs in this window yet."
              : `${activeCount} of ${weeks.length} weeks logged`}
          </p>
        </div>
        <span className="type-body-small muted heatmap-legend">
          <span className="heatmap-dot" aria-hidden="true" /> Quiet
          <span className="heatmap-dot heatmap-dot-active" aria-hidden="true" />{" "}
          Called
        </span>
      </div>
      <div className="heatmap-grid" role="list">
        {weeks.map((week) => (
          <div
            key={week.weekStartIso}
            role="listitem"
            className={`heatmap-cell${week.hasDebrief ? " heatmap-cell-active" : ""}`}
            title={`Week of ${week.label}: ${
              week.count === 0
                ? "no calls logged"
                : `${week.count} ${week.count === 1 ? "call/debrief" : "calls/debriefs"}`
            }`}
            aria-label={`Week of ${week.label}: ${
              week.count === 0 ? "none" : `${week.count} logged`
            }`}
          >
            <span
              className={`heatmap-dot${week.hasDebrief ? " heatmap-dot-active" : ""}${
                week.count >= 2 ? " heatmap-dot-multi" : ""
              }`}
              aria-hidden="true"
            />
            <span className="heatmap-label">{week.label}</span>
          </div>
        ))}
      </div>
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
  streakWeeks: number;
}

export function MonthlySummaryCard({
  profileName,
  languageCode,
  monthLabel,
  callsCount,
  resolvedCount,
  nextCallLabel,
  streakWeeks,
}: MonthlySummaryCardProps) {
  const shareText = [
    `GharLine monthly check-in — ${monthLabel} (${profileName})`,
    `Language: ${languageCode}`,
    `Calls logged: ${callsCount}`,
    `Open items resolved: ${resolvedCount}`,
    `Streak: ${streakWeeks} ${streakWeeks === 1 ? "week" : "weeks"}`,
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
          <span className="monthly-stat-value mono-data">{streakWeeks}</span>
          <span className="type-body-small muted">Week streak</span>
        </div>
        <div className="monthly-stat monthly-stat-next">
          <span className="type-title-small m0">{nextCallLabel}</span>
          <span className="type-body-small muted">Next call</span>
        </div>
      </div>
    </section>
  );
}
