import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-react";

export type BannerTone = "info" | "success" | "warning" | "error";

interface BannerProps {
  tone: BannerTone;
  title?: string;
  children: React.ReactNode;
  onDismiss?: () => void;
  className?: string;
}

const TONE_STYLES: Record<
  BannerTone,
  {
    bg: string;
    fg: string;
    icon: typeof Info;
    role: "alert" | "status";
  }
> = {
  info: {
    bg: "var(--color-surface-container)",
    fg: "var(--color-on-surface)",
    icon: Info,
    role: "status",
  },
  success: {
    bg: "var(--color-success-container)",
    fg: "var(--color-on-success-container)",
    icon: CheckCircle2,
    role: "status",
  },
  warning: {
    bg: "var(--color-warning-container)",
    fg: "var(--color-on-warning-container)",
    icon: AlertTriangle,
    role: "status",
  },
  error: {
    bg: "var(--color-error-container)",
    fg: "var(--color-on-error-container)",
    icon: AlertCircle,
    role: "alert",
  },
};

export function Banner({ tone, title, children, onDismiss, className }: BannerProps) {
  const style = TONE_STYLES[tone];
  const Icon = style.icon;

  return (
    <div
      role={style.role}
      className={className ? `banner-enter ${className}` : "banner-enter"}
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: "var(--space-3)",
        padding: "var(--space-3) var(--space-4)",
        borderRadius: "var(--radius-sm)",
        backgroundColor: style.bg,
        color: style.fg,
      }}
    >
      <Icon
        size={20}
        strokeWidth={1.75}
        aria-hidden="true"
        style={{ flexShrink: 0, marginTop: "var(--space-0)" }}
      />
      <div style={{ flex: "1 1 auto", minWidth: 0 }}>
        {title ? (
          <p
            className="type-title-small"
            style={{ margin: "var(--space-0)", marginBottom: "var(--space-1)" }}
          >
            {title}
          </p>
        ) : null}
        <div className="type-body-medium" style={{ margin: "var(--space-0)" }}>
          {children}
        </div>
      </div>
      {onDismiss ? (
        <button
          type="button"
          className="m3-icon-btn"
          aria-label="Dismiss message"
          onClick={onDismiss}
          style={{
            color: style.fg,
            margin: "calc(var(--space-2) * -1)",
          }}
        >
          <X size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
