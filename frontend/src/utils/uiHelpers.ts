export interface CadenceDay {
  dateIso: string;
  label: string;
  called: boolean;
  isToday: boolean;
}

export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to textarea copy fallback.
  }

  try {
    if (typeof document === "undefined") return false;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export async function shareOrCopy(
  title: string,
  text: string
): Promise<"shared" | "copied" | "failed"> {
  if (!text) return "failed";
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({ title, text });
      return "shared";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return "failed";
      }
      // Fall back to clipboard copy on non-abort share failures.
    }
  }
  const copied = await copyText(text);
  return copied ? "copied" : "failed";
}

function toIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseIsoDateLocal(isoDate: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const parsed = new Date(year, month, day);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function formatLocalDateLabel(isoDate: string | null | undefined): string {
  if (!isoDate) return "";
  const parsed = parseIsoDateLocal(isoDate);
  if (!parsed) return isoDate;
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
  }).format(parsed);
}

export function buildCallCadenceDays(
  callDates: string[],
  todayIso: string,
  totalDays = 28
): CadenceDay[] {
  const calledSet = new Set(
    callDates.map((entry) => entry.trim()).filter(Boolean)
  );
  const endDate = parseIsoDateLocal(todayIso) ?? new Date();
  const anchor = new Date(
    endDate.getFullYear(),
    endDate.getMonth(),
    endDate.getDate()
  );
  const anchorIso = toIsoDate(anchor);
  const safeTotal = Math.max(7, Math.min(60, Math.floor(totalDays)));
  const fmt = new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
  });

  const days: CadenceDay[] = [];
  for (let i = safeTotal - 1; i >= 0; i -= 1) {
    const cursor = new Date(anchor.getTime());
    cursor.setDate(anchor.getDate() - i);
    const dateIso = toIsoDate(cursor);
    days.push({
      dateIso,
      label: fmt.format(cursor),
      called: calledSet.has(dateIso),
      isToday: dateIso === anchorIso,
    });
  }
  return days;
}

export function notifyFirstGenerationSuccess(): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("gharline-first-gen-done", "1");
    }
  } catch {
    // Ignore storage errors.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("gharline:first-gen"));
  }
}
