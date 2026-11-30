//! Account-usage formatting shared by the Info tab and the title-bar indicator.

import { dateLocale } from "../i18n";
import type { ClaudeModelWindow, ClaudeUsage } from "../ipc/commands";

export type UsageSeverity = "ok" | "warn" | "crit";

/** Severity of a used percentage: critical at 90%, warning at 70%, otherwise normal. */
export function usageSeverity(pct: number): UsageSeverity {
  if (pct >= 90) return "crit";
  if (pct >= 70) return "warn";
  return "ok";
}

/** Text color for a used percentage, following `usageSeverity`. */
export function usageColor(pct: number): string {
  const severity = usageSeverity(pct);
  if (severity === "crit") return "var(--red)";
  if (severity === "warn") return "var(--orange, #d8954a)";
  return "var(--text-primary)";
}

/** Normalize Claude ISO strings and Codex Unix seconds to Date, returning null for invalid values. */
export function toResetDate(at: string | number | null | undefined): Date | null {
  if (at == null || at === "") return null;
  const d = typeof at === "number" ? new Date(at * 1000) : new Date(at);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Format quota reset time as local 24-hour HH:mm, adding M/D when it falls on another day. */
export function fmtAbsTime(d: Date): string {
  const hm = d.toLocaleTimeString(dateLocale(), {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return hm;
  const md = d.toLocaleDateString(dateLocale(), { month: "numeric", day: "numeric" });
  return `${md} ${hm}`;
}

/**
 * "Fable 5" / "Claude Opus 4.8" -> "fable" / "opus": the family name only, matching the existing
 * "7d · opus" row label. The API sends display names with or without the "Claude " prefix, so drop it
 * before taking the first word, or every model would come out labelled "claude".
 */
export function modelShortName(display: string): string {
  const name = display.trim().replace(/^claude\s+/i, "");
  return name.split(/\s+/)[0]?.toLowerCase() || display.trim().toLowerCase();
}

/** Per-model weekly quotas, minus an Opus entry that `sevenDayOpus` already reports. */
export function extraModelWindows(u: ClaudeUsage): ClaudeModelWindow[] {
  return (u.modelWeekly ?? []).filter((w) => !(u.sevenDayOpus && modelShortName(w.model) === "opus"));
}
