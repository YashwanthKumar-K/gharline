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
        className="m3-btn"
        style={{
          minHeight: "var(--size-touch-min)",
          padding: "var(--space-0) var(--space-3)",
          borderRadius: "var(--radius-full)",
          backgroundColor: "var(--color-surface-container-low)",
          border: "1px solid var(--color-outline-variant)",
          color: "var(--color-on-surface)",
          gap: "var(--space-2)",
        }}
      >
        <Activity
          size={16}
          strokeWidth={1.75}
          aria-hidden="true"
          style={{ color: "var(--color-primary)" }}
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
          className="popover-surface"
          style={{
            position: "absolute",
            right: "var(--space-0)",
            top: "calc(100% + var(--space-2))",
            width: "min(var(--size-popover), calc(100vw - var(--space-8)))",
            maxHeight: "min(75dvh, 32rem)",
            overflowY: "auto",
            padding: "var(--space-4)",
            zIndex: 50,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "var(--space-2)",
              marginBottom: "var(--space-3)",
            }}
          >
            <h2 className="type-title-small" style={{ margin: "var(--space-0)" }}>
              Sarvam API usage
            </h2>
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

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(7.5rem, 1fr))",
              gap: "var(--space-3)",
              padding: "var(--space-3)",
              borderRadius: "var(--radius-sm)",
              backgroundColor: "var(--color-surface-container-low)",
              marginBottom: "var(--space-4)",
            }}
          >
            <div>
              <p
                className="type-body-small"
                style={{
                  margin: "var(--space-0)",
                  color: "var(--color-on-surface-variant)",
                }}
              >
                Estimated spend
              </p>
              <p
                className="mono-data type-title-medium"
                style={{ margin: "var(--space-0)", marginTop: "var(--space-1)" }}
              >
                {formatInr(totalInr)}
              </p>
            </div>
            <div>
              <p
                className="type-body-small"
                style={{
                  margin: "var(--space-0)",
                  color: "var(--color-on-surface-variant)",
                }}
              >
                Remaining of{" "}
                <span className="mono-data">₹{budgetInr.toFixed(0)}</span>
              </p>
              <p
                className="mono-data type-title-medium"
                style={{ margin: "var(--space-0)", marginTop: "var(--space-1)" }}
              >
                {formatInr(remainingInr)}
              </p>
            </div>
          </div>

          <div style={{ marginBottom: "var(--space-4)" }}>
            <h3
              className="type-label-medium"
              style={{
                margin: "var(--space-0)",
                marginBottom: "var(--space-2)",
                color: "var(--color-on-surface-variant)",
              }}
            >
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
                      <p className="type-body-medium" style={{ margin: "var(--space-0)" }}>
                        {PILLAR_LABELS[row.product_pillar] ?? row.product_pillar}
                      </p>
                      <p
                        className="type-body-small"
                        style={{
                          margin: "var(--space-0)",
                          color: "var(--color-on-surface-variant)",
                        }}
                      >
                        <span className="tabular-nums">{row.calls}</span>{" "}
                        {row.calls === 1 ? "call" : "calls"}
                        {row.cache_hits > 0
                          ? `, ${row.cache_hits} cached`
                          : ""}
                      </p>
                    </div>
                    <span className="mono-data type-body-medium">
                      {formatInr(row.estimated_inr)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p
                className="type-body-small"
                style={{
                  margin: "var(--space-0)",
                  color: "var(--color-on-surface-variant)",
                }}
              >
                No API calls logged yet.
              </p>
            )}
          </div>

          <div>
            <h3
              className="type-label-medium"
              style={{
                margin: "var(--space-0)",
                marginBottom: "var(--space-2)",
                color: "var(--color-on-surface-variant)",
              }}
            >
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
                        <p
                          className="type-body-small"
                          style={{ margin: "var(--space-0)", fontWeight: 500 }}
                        >
                          {evt.operation}
                          {isCached ? " (cached)" : ""}
                        </p>
                        <p
                          className="mono-data type-body-small"
                          style={{
                            margin: "var(--space-0)",
                            color: "var(--color-on-surface-variant)",
                            overflowWrap: "anywhere",
                          }}
                        >
                          {evt.model_id}
                          {evt.latency_ms !== null
                            ? ` ${evt.latency_ms}ms`
                            : ""}
                        </p>
                      </div>
                      <span
                        className="mono-data type-body-small"
                        style={{ flexShrink: 0 }}
                      >
                        {isCached ? "₹0.00" : formatInr(evt.estimated_inr)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p
                className="type-body-small"
                style={{
                  margin: "var(--space-0)",
                  color: "var(--color-on-surface-variant)",
                }}
              >
                Events appear here after your first note, card, or read-aloud run.
              </p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
