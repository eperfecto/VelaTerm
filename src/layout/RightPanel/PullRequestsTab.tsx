//! Pull requests tab: the open pull requests of the selected project's GitHub repository and where each
//! one stands in review. Data comes from the GitHub CLI through `git_pull_requests`, so it uses the
//! user's existing `gh auth` session. The list refreshes when the project changes, on demand, and every
//! few minutes while the window is visible; it is an API call, so it does not follow the Git tab's
//! fast polling.

import { useCallback, useEffect, useState } from "react";
import Icons from "../../components/Icons";
import { useT } from "../../i18n";
import {
  gitPullRequests,
  type PullRequestList,
  type PullRequestReview,
  type PullRequestSummary,
} from "../../ipc/commands";
import { env, platform } from "../../platform";
import { useTermStore } from "../../store/termStore";

/** Background refresh interval. Review state changes on a scale of minutes, not seconds. */
const REFRESH_MS = 3 * 60 * 1000;

type ReviewTone = "approved" | "changes" | "pending" | "draft" | "none";

/** Overall review standing of one pull request, from GitHub's decision and the submitted reviews. */
export function reviewTone(pr: PullRequestSummary): ReviewTone {
  if (pr.isDraft) return "draft";
  if (pr.reviewDecision === "APPROVED") return "approved";
  if (pr.reviewDecision === "CHANGES_REQUESTED") return "changes";
  if (pr.reviewDecision === "REVIEW_REQUIRED") return "pending";
  // Repositories without required reviews report no decision; fall back to the reviews themselves.
  if (pr.reviews.some((r) => r.state === "CHANGES_REQUESTED")) return "changes";
  if (pr.reviews.some((r) => r.state === "APPROVED")) return "approved";
  if (pr.requestedReviewers.length > 0) return "pending";
  return "none";
}

/** Compact age such as `5m`, `3h` or `2d`; empty for an unreadable timestamp. */
export function age(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const minutes = Math.max(0, Math.floor((now - then) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function openUrl(url: string) {
  if (env.isTauri || env.isElectron) useTermStore.getState().openBrowserTab(url);
  else void platform.opener.openExternal(url);
}

function ReviewerChip({ review }: { review: PullRequestReview }) {
  const t = useT();
  const tone = review.state === "APPROVED" ? "approved" : review.state === "CHANGES_REQUESTED" ? "changes" : "none";
  const label =
    review.state === "APPROVED" ? t("prs.reviewApproved")
      : review.state === "CHANGES_REQUESTED" ? t("prs.reviewChanges")
        : review.state === "COMMENTED" ? t("prs.reviewCommented")
          : review.state === "DISMISSED" ? t("prs.reviewDismissed")
            : t("prs.reviewPending");
  return (
    <span className={`pr-reviewer tone-${tone}`} title={`${review.author}: ${label}`}>
      {tone === "approved" ? <Icons.check size={10} /> : tone === "changes" ? <Icons.x size={10} /> : null}
      {review.author}
    </span>
  );
}

function PullRequestRow({ pr }: { pr: PullRequestSummary }) {
  const t = useT();
  const tone = reviewTone(pr);
  const status =
    tone === "draft" ? t("prs.statusDraft")
      : tone === "approved" ? t("prs.statusApproved")
        : tone === "changes" ? t("prs.statusChanges")
          : tone === "pending" ? t("prs.statusPending")
            : t("prs.statusNoReview");
  return (
    <li className="pr-item">
      <button type="button" className="pr-row" title={pr.url} onClick={() => openUrl(pr.url)}>
        <span className="pr-head">
          <span className="pr-num">#{pr.number}</span>
          <span className="pr-title">{pr.title}</span>
        </span>
        <span className="pr-meta">
          <span className={`pr-status tone-${tone}`}>{status}</span>
          <span className="pr-branch" title={`${pr.headRef} → ${pr.baseRef}`}>{pr.headRef} → {pr.baseRef}</span>
        </span>
        <span className="pr-meta">
          <span className="pr-author">{pr.author}</span>
          <span className="pr-age">{age(pr.updatedAt)}</span>
        </span>
        {(pr.reviews.length > 0 || pr.requestedReviewers.length > 0) && (
          <span className="pr-reviewers">
            {pr.reviews.map((r) => <ReviewerChip key={`r-${r.author}`} review={r} />)}
            {pr.requestedReviewers
              .filter((name) => !pr.reviews.some((r) => r.author === name))
              .map((name) => (
                <span key={`q-${name}`} className="pr-reviewer tone-pending" title={`${name}: ${t("prs.reviewRequested")}`}>
                  <Icons.clock size={10} />
                  {name}
                </span>
              ))}
          </span>
        )}
      </button>
    </li>
  );
}

export function PullRequestsTab({ path }: { path: string | null }) {
  const t = useT();
  const [result, setResult] = useState<PullRequestList | null>(null);
  const [loading, setLoading] = useState(false);
  const [token, setToken] = useState(0);
  const refresh = useCallback(() => setToken((n) => n + 1), []);

  useEffect(() => {
    setResult(null);
  }, [path]);

  useEffect(() => {
    if (!path) return;
    let alive = true;
    setLoading(true);
    gitPullRequests(path)
      .then((r) => { if (alive) setResult(r); })
      .catch((e: unknown) => {
        if (alive) setResult({ status: "error", message: e instanceof Error ? e.message : String(e), pulls: [] });
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [path, token]);

  useEffect(() => {
    if (!path) return;
    const timer = setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [path, refresh]);

  if (!path) return <div className="insp-section insp-empty">{t("panel.noSession")}</div>;

  let body: React.ReactNode;
  if (!result) body = <div className="insp-empty">{t("prs.loading")}</div>;
  else if (result.status === "not_repo") body = <div className="insp-empty">{t("changes.notRepo")}</div>;
  else if (result.status === "no_gh") body = <div className="insp-empty">{t("prs.noGh")}</div>;
  else if (result.status === "not_github") body = <div className="insp-empty">{t("prs.notGithub")}</div>;
  else if (result.status === "error") body = <div className="insp-empty git-err">{result.message || t("prs.error")}</div>;
  else if (result.pulls.length === 0) body = <div className="insp-empty">{t("prs.empty")}</div>;
  else body = <ul className="pr-list">{result.pulls.map((pr) => <PullRequestRow key={pr.number} pr={pr} />)}</ul>;

  return (
    <div className="insp-section pr-tab">
      <div className="pr-toolbar">
        <span className="pr-caption">
          {t("prs.title")}
          {result?.status === "ok" && <span className="pr-count">{result.pulls.length}</span>}
        </span>
        <button
          type="button"
          className="pr-refresh"
          onClick={refresh}
          disabled={loading}
          title={t("prs.refresh")}
          aria-label={t("prs.refresh")}
        >
          <Icons.restart size={12} />
        </button>
      </div>
      {body}
    </div>
  );
}
