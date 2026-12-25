import { useEffect, useId, useRef, useState } from "react";
import { Activity, RefreshCw, X } from "lucide-react";
import type { TelemetrySummary } from "../types";

interface TelemetryPillProps {
  summary: TelemetrySummary | null;
  loading: boolean;
  onRefresh: () => void;
}

const PILLAR_LABELS: Record<string, string> = {
  stt_rest: "Speech-to-text",
  stt_batch: "Batch STT",
  tts: "Text-to-speech",
  translate: "Translation",
  llm: "Reasoning LLM",
  doc_ai: "Document AI",
};

function formatInr(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "n/a";
  }
  if (value > 0 && value < 0.01) {
    return `₹${value.toFixed(4)}`;
  }
  return `₹${value.toFixed(2)}`;
}

export function TelemetryPill({ summary, loading, onRefresh }: TelemetryPillProps) {
  const [open, setOpen] = useState(false);
  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [open]);

  const totalInr = summary?.total_inr ?? 0;
  const budgetInr = summary?.budget_inr ?? 1000;
  const remainingInr = summary?.remaining_inr ?? Math.max(budgetInr - totalInr, 0);

  return (
    <div ref={containerRef} style={{ position: "relative" }}>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={popoverId}
        aria-haspopup="dialog"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) onRefresh();
        }}
        className="m3-btn telemetry-trigger"
      >
        <Activity
          size={16}
          strokeWidth={1.75}
          aria-hidden="true"
          className="accent-ink"
        />
        <span className="type-label-small">Spend</span>
        <span className="mono-data type-label-small">
          {formatInr(totalInr)}
        </span>
      </button>

      {open ? (
        <div
          id={popoverId}
          role="dialog"
          aria-label="API usage and cost summary"
          className="popover-surface telemetry-popover"
        >
          <div className="row-between" style={{ marginBottom: "var(--space-3)" }}>
            <h2 className="type-title-small m0">Sarvam API usage</h2>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-1)" }}>
              <button
                type="button"
                className="m3-icon-btn"
                aria-label="Refresh usage summary"
                onClick={onRefresh}
                disabled={loading}
              >
                <RefreshCw
                  size={16}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className={loading ? "spinner" : undefined}
                />
              </button>
              <button
                type="button"
                className="m3-icon-btn"
                aria-label="Close usage summary"
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                <X size={20} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="telemetry-summary-grid">
            <div>
              <p className="type-body-small m0 muted">Estimated spend</p>
              <p className="mono-data type-title-medium m0" style={{ marginTop: "var(--space-1)" }}>
                {formatInr(totalInr)}
              </p>
            </div>
            <div>
              <p className="type-body-small m0 muted">
                Remaining of <span className="mono-data">₹{budgetInr.toFixed(0)}</span>
              </p>
              <p className="mono-data type-title-medium m0" style={{ marginTop: "var(--space-1)" }}>
                {formatInr(remainingInr)}
              </p>
            </div>
          </div>

          <div style={{ marginBottom: "var(--space-4)" }}>
            <h3 className="type-label-medium m0 muted" style={{ marginBottom: "var(--space-2)" }}>
              By pillar
            </h3>
            {summary && summary.by_pillar.length > 0 ? (
              <ul className="hairline-list">
                {summary.by_pillar.map((row) => (
                  <li
                    key={row.product_pillar}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "var(--space-3)",
                      padding: "var(--space-2) var(--space-0)",
                      borderBottom: "1px solid var(--color-outline-variant)",
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <p className="type-body-medium m0">
                        {PILLAR_LABELS[row.product_pillar] ?? row.product_pillar}
                      </p>
                      <p className="type-body-small m0 muted">
                        <span className="tabular-nums">{row.calls}</span>{" "}
                        {row.calls === 1 ? "call" : "calls"}
                        {row.cache_hits > 0 ? `, ${row.cache_hits} cached` : ""}
                      </p>
                    </div>
                    <span className="mono-data type-body-medium">
                      {formatInr(row.estimated_inr)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="type-body-small m0 muted">No API calls logged yet.</p>
            )}
          </div>

          <div>
            <h3 className="type-label-medium m0 muted" style={{ marginBottom: "var(--space-2)" }}>
              Recent events
            </h3>
            {summary && summary.recent_events.length > 0 ? (
              <ul className="hairline-list">
                {summary.recent_events.slice(0, 6).map((evt) => {
                  const isCached = Boolean(evt.cache_hit);
                  return (
                    <li
                      key={evt.id}
                      style={{
                        padding: "var(--space-2) var(--space-0)",
                        borderBottom: "1px solid var(--color-outline-variant)",
                        display: "flex",
                        alignItems: "flex-start",
                        justifyContent: "space-between",
                        gap: "var(--space-2)",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <p className="type-body-small m0" style={{ fontWeight: 500 }}>
                          {evt.operation}
                          {isCached ? " (cached)" : ""}
                        </p>
                        <p
                          className="mono-data type-body-small m0 muted"
                          style={{ overflowWrap: "anywhere" }}
                        >
                          {evt.model_id}
                          {evt.latency_ms !== null ? ` ${evt.latency_ms}ms` : ""}
                        </p>
                      </div>
                      <span className="mono-data type-body-small" style={{ flexShrink: 0 }}>
                        {isCached ? "₹0.00" : formatInr(evt.estimated_inr)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="type-body-small m0 muted">
                Events appear here after your first note, card, or read-aloud run.
              </p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
