import { useEffect, useState } from "react";
import type { TFunction } from "i18next";

/** Current time, refreshed every `intervalMs` so relative labels stay fresh. */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** Relative time ("5 minutes ago"), falling back to a locale date after a week. */
export function relativeTime(t: TFunction, timestampMs: number, now = Date.now(), locale?: string) {
  const diffMin = Math.max(0, Math.round((now - timestampMs) / 60_000));
  if (diffMin < 1) return t("time.justNow");
  if (diffMin < 60) return t("time.minutes", { count: diffMin });
  const hours = Math.round(diffMin / 60);
  if (hours < 24) return t("time.hours", { count: hours });
  const days = Math.round(hours / 24);
  if (days < 7) return t("time.days", { count: days });
  return new Date(timestampMs).toLocaleDateString(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}
