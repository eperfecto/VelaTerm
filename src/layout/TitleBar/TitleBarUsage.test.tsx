//! Coverage for the title-bar usage indicator: hidden without Claude data or when switched off, both
//! windows rendered, severity coloring, and the stale marker after a failed refresh.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClaudeUsage, UsageEntry, UsageSnapshot } from "../../ipc/commands";

const { storeState } = vi.hoisted(() => ({
  storeState: {
    showUsageInTitleBar: true,
    usage: null as UsageSnapshot | null,
    setUsage: vi.fn(),
  },
}));

vi.mock("../../i18n", () => ({
  useT: () => (key: string, ...args: unknown[]) => (args.length ? `${key}(${args.join(",")})` : key),
  dateLocale: () => "en-US",
}));
vi.mock("../../ipc/commands", () => ({ usageRefresh: vi.fn() }));
vi.mock("../../store/termStore", () => ({
  useTermStore: Object.assign((sel: (s: unknown) => unknown) => sel(storeState), {
    getState: () => storeState,
  }),
}));

import { TitleBarUsage } from "./TitleBarUsage";

function empty<T>(): UsageEntry<T> {
  return { data: null, error: null, fetchedAt: null, errorAt: null };
}

function snapshot(claude: Partial<UsageEntry<ClaudeUsage>>): UsageSnapshot {
  return {
    claude: { ...empty<ClaudeUsage>(), ...claude },
    codex: empty(),
    grok: empty(),
    auto: true,
    intervalSec: 300,
  };
}

function usage(fiveHour: number, sevenDay: number): ClaudeUsage {
  return {
    fiveHour: { utilization: fiveHour, resetsAt: null },
    sevenDay: { utilization: sevenDay, resetsAt: null },
    sevenDayOpus: null,
    modelWeekly: [],
  };
}

afterEach(() => {
  cleanup();
  storeState.showUsageInTitleBar = true;
  storeState.usage = null;
});

describe("TitleBarUsage", () => {
  it("renders nothing without a snapshot or without Claude data", () => {
    const { container, rerender } = render(<TitleBarUsage />);
    expect(container.innerHTML).toBe("");
    storeState.usage = snapshot({ error: "unauthorized" });
    rerender(<TitleBarUsage />);
    expect(container.innerHTML).toBe("");
  });

  it("renders nothing when the setting is off", () => {
    storeState.showUsageInTitleBar = false;
    storeState.usage = snapshot({ data: usage(42, 18), fetchedAt: 1 });
    const { container } = render(<TitleBarUsage />);
    expect(container.innerHTML).toBe("");
  });

  it("shows both windows with remaining quota in the tooltip", () => {
    storeState.usage = snapshot({ data: usage(42, 18), fetchedAt: 1 });
    render(<TitleBarUsage />);
    const button = screen.getByRole("button");
    expect(button.textContent).toBe("5h42%·7d18%");
    expect(button.className).not.toContain("stale");
    expect(button.title).toContain("titlebar.usageFiveHour: titlebar.usageLeft(42,58)");
    expect(button.title).toContain("titlebar.usageWeekly: titlebar.usageLeft(18,82)");
  });

  it("marks windows at 90% or more as critical and a full window as reached", () => {
    storeState.usage = snapshot({ data: usage(100, 50), fetchedAt: 1 });
    render(<TitleBarUsage />);
    expect(screen.getByText("100%").className).toContain("tb-usage-crit");
    expect(screen.getByText("50%").className).toContain("tb-usage-ok");
    expect(screen.getByRole("button").title).toContain("titlebar.usageFiveHour: titlebar.usageLimitReached");
  });

  it("dims the reading when the last refresh failed", () => {
    storeState.usage = snapshot({ data: usage(10, 75), error: "timeout", fetchedAt: 1 });
    render(<TitleBarUsage />);
    expect(screen.getByRole("button").className).toContain("stale");
    expect(screen.getByText("75%").className).toContain("tb-usage-warn");
  });
});
