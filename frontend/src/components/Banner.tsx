import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-react";

export type BannerTone = "info" | "success" | "warning" | "error";

interface BannerProps {
  tone: BannerTone;
  title?: string;
  children: React.ReactNode;
  onDismiss?: () => void;
  className?: string;
}

const TONE_META: Record<
  BannerTone,
  {
    className: string;
    icon: typeof Info;
    role: "alert" | "status";
  }
> = {
  info: {
    className: "pb-banner-info",
    icon: Info,
    role: "status",
  },
  success: {
    className: "pb-banner-success",
    icon: CheckCircle2,
    role: "status",
  },
  warning: {
    className: "pb-banner-warning",
    icon: AlertTriangle,
    role: "status",
  },
  error: {
    className: "pb-banner-error",
    icon: AlertCircle,
    role: "alert",
  },
};

export function Banner({ tone, title, children, onDismiss, className }: BannerProps) {
  const meta = TONE_META[tone];
  const Icon = meta.icon;

  return (
    <div
      role={meta.role}
      className={`pb-banner ${meta.className}${className ? ` ${className}` : ""}`}
    >
      <Icon
        size={20}
        strokeWidth={2}
        aria-hidden="true"
        className="pb-banner-icon"
      />
      <div className="pb-banner-body">
        {title ? (
          <p className="type-title-small m0 pb-banner-title">{title}</p>
        ) : null}
        <div className="type-body-medium m0">{children}</div>
      </div>
      {onDismiss ? (
        <button
          type="button"
          className="pb-banner-dismiss"
          aria-label="Dismiss message"
          onClick={onDismiss}
        >
          <X size={20} strokeWidth={2} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
