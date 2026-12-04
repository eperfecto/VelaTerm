//! Open pull requests of a repository's GitHub remote, with their review state, for the inspector's
//! pull request tab.
//!
//! The list comes from the GitHub CLI (`gh pr list`), so it reuses the user's existing `gh auth`
//! session instead of storing another token. The command runs headless with prompts disabled and a
//! hard timeout; a missing CLI, a repository without a GitHub remote, or any other failure is
//! reported as a status the panel can explain rather than as a raw error.

use std::io::Read;
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// Upper bound for one `gh pr list` call; it is a single API request.
const GH_TIMEOUT: Duration = Duration::from_secs(30);
/// Pull requests fetched per refresh. The panel lists open work, not the whole history.
const LIMIT: &str = "50";
const FIELDS: &str =
    "number,title,url,author,headRefName,baseRefName,isDraft,reviewDecision,updatedAt,latestReviews,reviewRequests";

/// One submitted review: the reviewer and their latest verdict (`APPROVED`, `CHANGES_REQUESTED`,
/// `COMMENTED`, `DISMISSED` or `PENDING`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestReview {
    pub author: String,
    pub state: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestSummary {
    pub number: u64,
    pub title: String,
    pub url: String,
    pub author: String,
    pub head_ref: String,
    pub base_ref: String,
    pub is_draft: bool,
    /// `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`, or empty when the repository requires no review.
    pub review_decision: String,
    pub updated_at: String,
    pub reviews: Vec<PullRequestReview>,
    /// Users or teams asked for a review who have not answered yet.
    pub requested_reviewers: Vec<String>,
}

/// Outcome of listing pull requests. `status` is `ok`, `not_repo`, `no_gh`, `not_github`, or `error`;
/// `message` carries the CLI's explanation for `error` (for example, not logged in).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestList {
    pub status: &'static str,
    pub message: String,
    pub pulls: Vec<PullRequestSummary>,
}

impl PullRequestList {
    fn failed(status: &'static str, message: impl Into<String>) -> Self {
        Self { status, message: message.into(), pulls: Vec::new() }
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct GhLogin {
    login: Option<String>,
    /// Teams in `reviewRequests` carry a name instead of a login.
    name: Option<String>,
    slug: Option<String>,
}

impl GhLogin {
    fn display(self) -> String {
        self.login
            .filter(|s| !s.is_empty())
            .or(self.slug.filter(|s| !s.is_empty()))
            .or(self.name.filter(|s| !s.is_empty()))
            .unwrap_or_else(|| "?".into())
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct GhReview {
    author: Option<GhLogin>,
    state: String,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct GhPull {
    number: u64,
    title: String,
    url: String,
    author: Option<GhLogin>,
    head_ref_name: String,
    base_ref_name: String,
    is_draft: bool,
    review_decision: Option<String>,
    updated_at: String,
    latest_reviews: Vec<GhReview>,
    review_requests: Vec<GhLogin>,
}

/// Convert `gh pr list --json` output into the panel's summaries.
pub fn parse_pull_requests(json: &str) -> Result<Vec<PullRequestSummary>, String> {
    let raw: Vec<GhPull> = serde_json::from_str(json).map_err(|e| format!("Unexpected gh output: {e}"))?;
    Ok(raw
        .into_iter()
        .map(|p| PullRequestSummary {
            number: p.number,
            title: p.title,
            url: p.url,
            author: p.author.map(GhLogin::display).unwrap_or_default(),
            head_ref: p.head_ref_name,
            base_ref: p.base_ref_name,
            is_draft: p.is_draft,
            review_decision: p.review_decision.unwrap_or_default(),
            updated_at: p.updated_at,
            reviews: p
                .latest_reviews
                .into_iter()
                .map(|r| PullRequestReview {
                    author: r.author.map(GhLogin::display).unwrap_or_default(),
                    state: r.state,
                })
                .collect(),
            requested_reviewers: p.review_requests.into_iter().map(GhLogin::display).collect(),
        })
        .collect())
}

/// Classify a failed `gh` call: a repository whose remotes are not on a GitHub host is expected
/// and gets its own status; anything else surfaces the CLI's last meaningful line.
fn classify_failure(stderr: &str) -> PullRequestList {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("none of the git remotes") || lower.contains("no git remotes") || lower.contains("not a github") {
        return PullRequestList::failed("not_github", "");
    }
    let line = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).last().unwrap_or("gh pr list failed");
    PullRequestList::failed("error", line)
}

/// List the open pull requests of the repository at `cwd`, newest first as GitHub returns them.
pub fn list_open(cwd: &str) -> PullRequestList {
    if super::run_git(cwd, &["rev-parse", "--is-inside-work-tree"]).as_deref() != Some("true") {
        return PullRequestList::failed("not_repo", "");
    }
    let mut command = crate::host::command("gh");
    command
        .current_dir(cwd)
        .args(["pr", "list", "--state", "open", "--limit", LIMIT, "--json", FIELDS])
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return PullRequestList::failed("no_gh", ""),
        Err(e) => return PullRequestList::failed("error", format!("Failed to run gh: {e}")),
    };
    let (Some(mut stdout), Some(mut stderr)) = (child.stdout.take(), child.stderr.take()) else {
        return PullRequestList::failed("error", "Failed to capture gh output");
    };
    // Drain both pipes on their own threads so a large answer cannot block on a full pipe.
    let out_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let err_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf);
        buf
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() >= GH_TIMEOUT => {
                crate::host::kill_process_tree(&mut child);
                let _ = child.wait();
                return PullRequestList::failed("error", format!("gh timed out after {} seconds", GH_TIMEOUT.as_secs()));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => {
                crate::host::kill_process_tree(&mut child);
                return PullRequestList::failed("error", format!("Failed while waiting for gh: {e}"));
            }
        }
    };
    let out = String::from_utf8_lossy(&out_reader.join().unwrap_or_default()).into_owned();
    let err = String::from_utf8_lossy(&err_reader.join().unwrap_or_default()).into_owned();
    if !status.success() {
        return classify_failure(&err);
    }
    match parse_pull_requests(&out) {
        Ok(pulls) => PullRequestList { status: "ok", message: String::new(), pulls },
        Err(message) => PullRequestList::failed("error", message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_review_state_reviewers_and_requests() {
        let json = r#"[{
            "author":{"id":"U1","is_bot":false,"login":"alice","name":""},
            "baseRefName":"dev","headRefName":"feat/x","isDraft":false,
            "latestReviews":[{"author":{"login":"bob"},"state":"CHANGES_REQUESTED","body":"fix"}],
            "number":7,"reviewDecision":"CHANGES_REQUESTED",
            "reviewRequests":[{"__typename":"User","login":"carol"},{"__typename":"Team","name":"Core","slug":"core"}],
            "title":"Add x","updatedAt":"2026-12-01T10:00:00Z","url":"https://github.com/o/r/pull/7"
        }]"#;
        let pulls = parse_pull_requests(json).unwrap();
        assert_eq!(
            pulls,
            vec![PullRequestSummary {
                number: 7,
                title: "Add x".into(),
                url: "https://github.com/o/r/pull/7".into(),
                author: "alice".into(),
                head_ref: "feat/x".into(),
                base_ref: "dev".into(),
                is_draft: false,
                review_decision: "CHANGES_REQUESTED".into(),
                updated_at: "2026-12-01T10:00:00Z".into(),
                reviews: vec![PullRequestReview { author: "bob".into(), state: "CHANGES_REQUESTED".into() }],
                requested_reviewers: vec!["carol".into(), "core".into()],
            }]
        );
    }

    #[test]
    fn missing_review_fields_default_to_empty() {
        let json = r#"[{"number":1,"title":"t","url":"u","isDraft":true,"reviewDecision":null}]"#;
        let pull = &parse_pull_requests(json).unwrap()[0];
        assert!(pull.is_draft);
        assert_eq!(pull.review_decision, "");
        assert!(pull.reviews.is_empty() && pull.requested_reviewers.is_empty());
        assert_eq!(pull.author, "");
    }

    #[test]
    fn invalid_output_is_an_error() {
        assert!(parse_pull_requests("not json").is_err());
    }

    #[test]
    fn non_github_remote_has_its_own_status() {
        let r = classify_failure("none of the git remotes configured for this repository point to a known GitHub host.");
        assert_eq!(r.status, "not_github");
        let r = classify_failure("To get started with GitHub CLI, please run:  gh auth login\n");
        assert_eq!(r.status, "error");
        assert_eq!(r.message, "To get started with GitHub CLI, please run:  gh auth login");
    }
}
