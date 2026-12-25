import { useId } from "react";
import { Check } from "lucide-react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedControlProps<T extends string> {
  label: string;
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (next: T) => void;
  disabled?: boolean;
  fullWidth?: boolean;
}

export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled = false,
  fullWidth = false,
}: SegmentedControlProps<T>) {
  const groupId = useId();
  const activeIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value)
  );
  const count = Math.max(1, options.length);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled || options.length === 0) return;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      onChange(options[(activeIndex + 1) % options.length].value);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      onChange(
        options[(activeIndex - 1 + options.length) % options.length].value
      );
    }
  };

  return (
    <div
      id={groupId}
      role="radiogroup"
      aria-label={label}
      className={`segmented-control${fullWidth ? " segmented-control-full" : ""}`}
      onKeyDown={handleKeyDown}
    >
      <span
        aria-hidden="true"
        className="segmented-thumb"
        style={{
          width: `calc((100% - 2 * var(--space-1)) / ${count})`,
          transform: `translateX(calc(${activeIndex} * 100%))`,
        }}
      />
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            tabIndex={selected ? 0 : -1}
            className="segmented-option"
            onClick={() => onChange(opt.value)}
          >
            {selected ? (
              <Check size={16} strokeWidth={1.75} aria-hidden="true" />
            ) : null}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function getSwatchIndex(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 4;
}

function getInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  return Array.from(trimmed)[0]?.toUpperCase() ?? "?";
}

interface MonogramAvatarProps {
  name: string;
  seed?: string;
  size?: "sm" | "md";
}

export function MonogramAvatar({
  name,
  seed,
  size = "sm",
}: MonogramAvatarProps) {
  const swatch = getSwatchIndex(seed ?? name);
  return (
    <span
      aria-hidden="true"
      className={`monogram-avatar monogram-${size} monogram-swatch-${swatch}`}
    >
      {getInitial(name)}
    </span>
  );
}
