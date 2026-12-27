export interface HeatmapWeek {
  weekStartIso: string;
  label: string;
  count: number;
  hasDebrief: boolean;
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

function getLocalDayStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function getMondayStart(date: Date): Date {
  const local = getLocalDayStart(date);
  const diffToMonday = (local.getDay() + 6) % 7;
  local.setDate(local.getDate() - diffToMonday);
  return local;
}

function toIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function computeCallStreak(
  dates: Array<string | null | undefined>
): { weeks: number; isMilestone: boolean } {
  const weekSet = new Set<string>();
  for (const raw of dates) {
    if (!raw) continue;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) continue;
    weekSet.add(toIsoDate(getMondayStart(d)));
  }

  if (weekSet.size === 0) {
    return { weeks: 0, isMilestone: false };
  }

  const cursor = getMondayStart(new Date());
  // Allow streak to stay alive if last week had a call and this week hasn't yet.
  if (!weekSet.has(toIsoDate(cursor))) {
    cursor.setDate(cursor.getDate() - 7);
    if (!weekSet.has(toIsoDate(cursor))) {
      return { weeks: 0, isMilestone: false };
    }
  }

  let weeks = 0;
  while (weekSet.has(toIsoDate(cursor))) {
    weeks += 1;
    cursor.setDate(cursor.getDate() - 7);
  }

  return {
    weeks,
    isMilestone: weeks === 4 || weeks === 8 || weeks === 12,
  };
}

export function computeWeeklyHeatmap(
  dates: Array<string | null | undefined>,
  totalWeeks = 12
): HeatmapWeek[] {
  const countByWeek = new Map<string, number>();
  for (const raw of dates) {
    if (!raw) continue;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) continue;
    const key = toIsoDate(getMondayStart(d));
    countByWeek.set(key, (countByWeek.get(key) ?? 0) + 1);
  }

  const currentMonday = getMondayStart(new Date());
  const weeks: HeatmapWeek[] = [];
  const safeTotal = Math.max(1, Math.min(52, Math.floor(totalWeeks)));
  const fmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" });

  for (let i = safeTotal - 1; i >= 0; i -= 1) {
    const start = new Date(currentMonday.getTime());
    start.setDate(currentMonday.getDate() - i * 7);
    const key = toIsoDate(start);
    const count = countByWeek.get(key) ?? 0;
    weeks.push({
      weekStartIso: key,
      label: fmt.format(start),
      count,
      hasDebrief: count > 0,
    });
  }

  return weeks;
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
