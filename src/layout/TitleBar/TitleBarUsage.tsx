//! Compact Claude account usage for the title bar: five-hour and weekly percentages colored by severity,
//! with remaining quota and reset times on hover. It reads the store's shared snapshot and never polls.

import { useState } from "react";
import { useT } from "../../i18n";
import { usageRefresh, type UsageWindow } from "../../ipc/commands";
import { useTermStore } from "../../store/termStore";
import { extraModelWindows, fmtAbsTime, modelShortName, toResetDate, usageSeverity } from "../usageFormat";

function WindowPct({ label, w }: { label: string; w: UsageWindow }) {
  return (
    <span className="tb-usage-win">
      <span className="tb-usage-label">{label}</span>
      <span className={`tb-usage-pct tb-usage-${usageSeverity(w.utilization)}`}>
        {Math.round(w.utilization)}%
      </span>
    </span>
  );
}

export function TitleBarUsage() {
  const t = useT();
  const enabled = useTermStore((s) => s.showUsageInTitleBar);
  const entry = useTermStore((s) => s.usage?.claude ?? null);
  const [busy, setBusy] = useState(false);
  const u = entry?.data;
  if (!enabled || !u || (!u.fiveHour && !u.sevenDay)) return null;

  const line = (label: string, w: UsageWindow) => {
    const used = Math.round(w.utilization);
    const state = w.utilization >= 100
      ? t("titlebar.usageLimitReached")
      : t("titlebar.usageLeft", used, Math.max(0, 100 - used));
    const reset = toResetDate(w.resetsAt);
    return `${label}: ${state}${reset ? ` · ${t("titlebar.usageResets", fmtAbsTime(reset))}` : ""}`;
  };
  const stale = entry.error != null;
  const tip = [
    t("titlebar.usageLabel"),
    u.fiveHour && line(t("titlebar.usageFiveHour"), u.fiveHour),
    u.sevenDay && line(t("titlebar.usageWeekly"), u.sevenDay),
    u.sevenDayOpus && line(t("titlebar.usageWeeklyModel", "opus"), u.sevenDayOpus),
    ...extraModelWindows(u).map((w) => line(t("titlebar.usageWeeklyModel", modelShortName(w.model)), w)),
    stale && entry.fetchedAt != null && t("titlebar.usageStale", fmtAbsTime(new Date(entry.fetchedAt))),
    t("titlebar.usageClickRefresh"),
  ].filter(Boolean).join("\n");

  // Same forced refresh as the Info tab's button; a failure lands in the snapshot's `error`, so there is
  // nothing further to report here.
  const refresh = () => {
    if (busy) return;
    setBusy(true);
    void usageRefresh("claude", true)
      .then((snap) => useTermStore.getState().setUsage(snap))
      .catch(() => {})
      .finally(() => setBusy(false));
  };

  return (
    <button
      type="button"
      className={`tb-btn tb-usage${stale ? " stale" : ""}`}
      title={tip}
      aria-label={tip}
      aria-busy={busy}
      onClick={refresh}
    >
      {u.fiveHour && <WindowPct label="5h" w={u.fiveHour} />}
      {u.fiveHour && u.sevenDay && <span className="tb-usage-sep">·</span>}
      {u.sevenDay && <WindowPct label="7d" w={u.sevenDay} />}
    </button>
  );
}
