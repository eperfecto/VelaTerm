import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PullRequestList, PullRequestSummary } from "../../ipc/commands";
import { age, PullRequestsTab, reviewTone } from "./PullRequestsTab";

const { gitPullRequests, openBrowserTab, openExternal } = vi.hoisted(() => ({
  gitPullRequests: vi.fn<(cwd: string) => Promise<PullRequestList>>(),
  openBrowserTab: vi.fn(),
  openExternal: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../ipc/commands", () => ({ gitPullRequests }));
vi.mock("../../store/termStore", () => ({ useTermStore: { getState: () => ({ openBrowserTab }) } }));
vi.mock("../../platform", () => ({ env: { isTauri: false, isElectron: false }, platform: { opener: { openExternal } } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const pr = (over: Partial<PullRequestSummary> = {}): PullRequestSummary => ({
  number: 12,
  title: "Add pull requests tab",
  url: "https://github.com/o/r/pull/12",
  author: "alice",
  headRef: "feat/prs",
  baseRef: "dev",
  isDraft: false,
  reviewDecision: "",
  updatedAt: "2026-12-01T10:00:00Z",
  reviews: [],
  requestedReviewers: [],
  ...over,
});

describe("reviewTone", () => {
  it("prefers draft, then GitHub's decision, then the submitted reviews", () => {
    expect(reviewTone(pr({ isDraft: true, reviewDecision: "APPROVED" }))).toBe("draft");
    expect(reviewTone(pr({ reviewDecision: "APPROVED" }))).toBe("approved");
    expect(reviewTone(pr({ reviewDecision: "CHANGES_REQUESTED" }))).toBe("changes");
    expect(reviewTone(pr({ reviewDecision: "REVIEW_REQUIRED" }))).toBe("pending");
    expect(reviewTone(pr({ reviews: [{ author: "b", state: "APPROVED" }, { author: "c", state: "CHANGES_REQUESTED" }] }))).toBe("changes");
    expect(reviewTone(pr({ reviews: [{ author: "b", state: "APPROVED" }] }))).toBe("approved");
    expect(reviewTone(pr({ requestedReviewers: ["b"] }))).toBe("pending");
    expect(reviewTone(pr())).toBe("none");
  });
});

describe("age", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  it("formats minutes, hours and days", () => {
    expect(age("2026-12-03T11:55:00Z", now)).toBe("5m");
    expect(age("2026-12-03T09:00:00Z", now)).toBe("3h");
    expect(age("2026-12-01T12:00:00Z", now)).toBe("2d");
    expect(age("nope", now)).toBe("");
  });
});

describe("PullRequestsTab", () => {
  it("lists open pull requests with review status and reviewers, and opens one on click", async () => {
    gitPullRequests.mockResolvedValue({
      status: "ok",
      message: "",
      pulls: [pr({
        reviewDecision: "CHANGES_REQUESTED",
        reviews: [{ author: "bob", state: "CHANGES_REQUESTED" }],
        requestedReviewers: ["carol", "bob"],
      })],
    });
    render(<PullRequestsTab path="/repo" />);
    expect(await screen.findByText("Add pull requests tab")).toBeTruthy();
    expect(gitPullRequests).toHaveBeenCalledWith("/repo");
    expect(screen.getByText("#12")).toBeTruthy();
    expect(screen.getByText("Changes requested")).toBeTruthy();
    expect(screen.getByText("feat/prs → dev")).toBeTruthy();
    expect(screen.getByTitle("bob: requested changes")).toBeTruthy();
    // A requested reviewer who already reviewed is shown once, with the review.
    expect(screen.getByTitle("carol: review requested")).toBeTruthy();
    expect(screen.queryByTitle("bob: review requested")).toBeNull();
    fireEvent.click(screen.getByTitle("https://github.com/o/r/pull/12"));
    expect(openExternal).toHaveBeenCalledWith("https://github.com/o/r/pull/12");
  });

  it("explains an empty list, a missing CLI, a non-GitHub remote and errors", async () => {
    gitPullRequests.mockResolvedValueOnce({ status: "ok", message: "", pulls: [] });
    const { rerender } = render(<PullRequestsTab path="/a" />);
    expect(await screen.findByText("No open pull requests")).toBeTruthy();

    gitPullRequests.mockResolvedValueOnce({ status: "no_gh", message: "", pulls: [] });
    rerender(<PullRequestsTab path="/b" />);
    expect(await screen.findByText(/GitHub CLI \(gh\) is not installed/)).toBeTruthy();

    gitPullRequests.mockResolvedValueOnce({ status: "not_github", message: "", pulls: [] });
    rerender(<PullRequestsTab path="/c" />);
    expect(await screen.findByText("This repository has no GitHub remote.")).toBeTruthy();

    gitPullRequests.mockResolvedValueOnce({ status: "error", message: "gh auth login required", pulls: [] });
    rerender(<PullRequestsTab path="/d" />);
    expect(await screen.findByText("gh auth login required")).toBeTruthy();
  });

  it("refetches on refresh", async () => {
    gitPullRequests.mockResolvedValue({ status: "ok", message: "", pulls: [] });
    render(<PullRequestsTab path="/repo" />);
    await screen.findByText("No open pull requests");
    fireEvent.click(screen.getByLabelText("Refresh"));
    await vi.waitFor(() => expect(gitPullRequests).toHaveBeenCalledTimes(2));
  });
});
