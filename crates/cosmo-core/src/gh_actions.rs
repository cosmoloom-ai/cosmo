//! GitHub writes and the richer reads the PR page, issue dialog, Checks
//! panel and settings make, all through the `gh` CLI like [`crate::gh`]:
//! - pull request actions: merge with an allowed method, enable / disable
//!   auto-merge (or add to the merge queue), mark ready, close, reopen,
//! - the PR's files with their Viewed state, the per-file patch, replies to
//!   any review thread, conversation comments,
//! - issue actions: edit, comment, close, reopen, and the Activity timeline
//!   (comments interleaved with events),
//! - a check's job log (the Checks panel's inline log),
//! - GitHub stacks: which
//!   stack a PR is in, stacking a new PR above its base's PR, merging
//!   through a layer,
//! - the API budget (`gh api rate_limit`).
//!
//! Every call is blocking and time-limited: run it off the UI thread.
//! Parsing is split from calling so it is tested without the network.

use crate::gh::{GhError, Result};
use crate::process::{self, RunError};
use serde::Deserialize;
use std::path::Path;
use std::time::Duration;

const LIMIT: Duration = Duration::from_secs(30);
const ENV: &[(&str, &str)] = &[("GH_PROMPT_DISABLED", "1"), ("GH_NO_UPDATE_NOTIFIER", "1"), ("GH_PAGER", ""), ("PAGER", ""), ("NO_COLOR", "1"), ("GH_SPINNER_DISABLED", "1")];

fn gh(cwd: &Path, args: &[&str]) -> Result<String> {
    if !crate::gh::available() {
        return Err(GhError::Missing);
    }
    process::run_limited("gh", args, cwd, ENV, LIMIT).map_err(classify)
}

fn classify(e: RunError) -> GhError {
    match e {
        RunError::NotStarted(_) => GhError::Missing,
        RunError::TimedOut => GhError::TimedOut,
        RunError::NotTrusted(_) => GhError::NotTrusted,
        RunError::Failed { code, stderr } => {
            let s = stderr.to_ascii_lowercase();
            if code == Some(4) || s.contains("gh auth login") || s.contains("not logged in") {
                GhError::NotLoggedIn
            } else if s.contains("no git remotes") || s.contains("none of the git remotes") {
                GhError::NoRemote
            } else {
                GhError::Other(crate::session::clip(stderr.lines().find(|l| !l.trim().is_empty()).unwrap_or_default().trim(), 200))
            }
        }
    }
}

fn json(out: &str) -> Result<serde_json::Value> {
    let v: serde_json::Value = serde_json::from_str(out).map_err(|e| GhError::Other(format!("unexpected gh output: {e}")))?;
    if let Some(msg) = v.pointer("/errors/0/message").and_then(|m| m.as_str()) {
        return Err(GhError::Other(crate::session::clip(msg, 200)));
    }
    Ok(v)
}

/// A text argument through a temporary file (bodies can be long and hold
/// anything), removed afterwards.
fn with_body_file<T>(body: &str, f: impl FnOnce(&str) -> Result<T>) -> Result<T> {
    let file = std::env::temp_dir().join(format!("{}.md", crate::model::new_id("cosmo-gh-body")));
    std::fs::write(&file, body).map_err(|e| GhError::Other(e.to_string()))?;
    let res = f(&file.to_string_lossy());
    let _ = std::fs::remove_file(&file);
    res
}

fn s(v: &serde_json::Value, ptr: &str) -> String {
    v.pointer(ptr).and_then(|x| x.as_str()).unwrap_or_default().to_string()
}

fn b(v: &serde_json::Value, ptr: &str) -> bool {
    v.pointer(ptr).and_then(|x| x.as_bool()).unwrap_or(false)
}

fn n(v: &serde_json::Value, ptr: &str) -> u64 {
    v.pointer(ptr).and_then(|x| x.as_u64()).unwrap_or(0)
}

// ---- pull request actions -----------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    Squash,
    Merge,
    Rebase,
}

impl Method {
    pub fn flag(self) -> &'static str {
        match self {
            Method::Squash => "--squash",
            Method::Merge => "--merge",
            Method::Rebase => "--rebase",
        }
    }

    /// i18n key of "Squash and merge" / "Create merge commit" / "Rebase and merge".
    pub fn key(self) -> &'static str {
        match self {
            Method::Squash => "pr.squash",
            Method::Merge => "pr.merge_commit",
            Method::Rebase => "pr.rebase",
        }
    }

    fn of(gql: &str) -> Option<Method> {
        match gql {
            "SQUASH" => Some(Method::Squash),
            "MERGE" => Some(Method::Merge),
            "REBASE" => Some(Method::Rebase),
            _ => None,
        }
    }

    fn api(self) -> &'static str {
        match self {
            Method::Squash => "squash",
            Method::Merge => "merge",
            Method::Rebase => "rebase",
        }
    }
}

/// What the PR's merge control may offer.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MergeOptions {
    /// The PR's node id (for mutations).
    pub id: String,
    /// Methods the repository allows, its default first.
    pub methods: Vec<Method>,
    pub auto_merge_allowed: bool,
    /// Auto-merge is on for this PR.
    pub auto_merge: bool,
    /// The base branch uses a merge queue ("Merge when ready").
    pub merge_queue: bool,
    pub in_queue: bool,
    pub state: String,
    pub is_draft: bool,
    /// `MERGEABLE`, `CONFLICTING`, `UNKNOWN`.
    pub mergeable: String,
    /// `CLEAN`, `BLOCKED`, `BEHIND`, `DIRTY`, `UNSTABLE`, `HAS_HOOKS`, `DRAFT`…
    pub merge_state: String,
}

impl MergeOptions {
    pub fn open(&self) -> bool {
        self.state == "OPEN"
    }

    /// Manual merge: open, not a draft, not conflicting.
    pub fn can_merge(&self) -> bool {
        self.open() && !self.is_draft && self.mergeable != "CONFLICTING" && !self.methods.is_empty()
    }

    /// Auto-merge / merge queue control: hidden for draft, closed,
    /// conflicting or unstable PRs and repositories without auto-merge.
    pub fn can_auto_merge(&self) -> bool {
        self.open() && !self.is_draft && self.mergeable != "CONFLICTING" && !matches!(self.merge_state.as_str(), "DIRTY" | "UNSTABLE") && (self.auto_merge_allowed || self.merge_queue)
    }
}

const MERGE_QUERY: &str = "query($owner:String!,$name:String!,$number:Int!,$base:String!){repository(owner:$owner,name:$name){\
autoMergeAllowed mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod mergeQueue(branch:$base){id}\
pullRequest(number:$number){id state isDraft mergeable mergeStateStatus isInMergeQueue autoMergeRequest{mergeMethod}}}}";

pub fn merge_options(cwd: &Path, number: u64, base: &str) -> Result<MergeOptions> {
    let q = format!("query={MERGE_QUERY}");
    let num = format!("number={number}");
    let base = format!("base={base}");
    let out = gh(cwd, &["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-F", &num, "-f", &base, "-f", &q])?;
    parse_merge_options(&out)
}

pub fn parse_merge_options(out: &str) -> Result<MergeOptions> {
    let v = json(out)?;
    let r = v.pointer("/data/repository").cloned().unwrap_or_default();
    let mut methods = Vec::new();
    let default = Method::of(&s(&r, "/viewerDefaultMergeMethod"));
    for (flag, m) in [("/squashMergeAllowed", Method::Squash), ("/mergeCommitAllowed", Method::Merge), ("/rebaseMergeAllowed", Method::Rebase)] {
        if b(&r, flag) {
            methods.push(m);
        }
    }
    if let Some(d) = default
        && let Some(i) = methods.iter().position(|m| *m == d)
    {
        methods.swap(0, i);
    }
    Ok(MergeOptions {
        id: s(&r, "/pullRequest/id"),
        methods,
        auto_merge_allowed: b(&r, "/autoMergeAllowed"),
        auto_merge: r.pointer("/pullRequest/autoMergeRequest").is_some_and(|x| !x.is_null()),
        merge_queue: r.pointer("/mergeQueue").is_some_and(|x| !x.is_null()),
        in_queue: b(&r, "/pullRequest/isInMergeQueue"),
        state: s(&r, "/pullRequest/state"),
        is_draft: b(&r, "/pullRequest/isDraft"),
        mergeable: s(&r, "/pullRequest/mergeable"),
        merge_state: s(&r, "/pullRequest/mergeStateStatus"),
    })
}

/// Merge now with `method` (`gh pr merge N --squash`…). On a merge-queue
/// base gh adds the PR to the queue.
pub fn merge(cwd: &Path, number: u64, method: Method) -> Result<()> {
    gh(cwd, &["pr", "merge", &number.to_string(), method.flag()]).map(|_| ())
}

/// Enable auto-merge (or "Merge when ready": the merge queue).
pub fn enable_auto_merge(cwd: &Path, number: u64, method: Method) -> Result<()> {
    gh(cwd, &["pr", "merge", &number.to_string(), "--auto", method.flag()]).map(|_| ())
}

pub fn disable_auto_merge(cwd: &Path, number: u64) -> Result<()> {
    gh(cwd, &["pr", "merge", &number.to_string(), "--disable-auto"]).map(|_| ())
}

pub fn mark_ready(cwd: &Path, number: u64) -> Result<()> {
    gh(cwd, &["pr", "ready", &number.to_string()]).map(|_| ())
}

pub fn close_pr(cwd: &Path, number: u64) -> Result<()> {
    gh(cwd, &["pr", "close", &number.to_string()]).map(|_| ())
}

pub fn reopen_pr(cwd: &Path, number: u64) -> Result<()> {
    gh(cwd, &["pr", "reopen", &number.to_string()]).map(|_| ())
}

/// A conversation comment on the PR.
pub fn comment_pr(cwd: &Path, number: u64, body: &str) -> Result<()> {
    with_body_file(body, |f| gh(cwd, &["pr", "comment", &number.to_string(), "--body-file", f]).map(|_| ()))
}

/// Reply in a review thread (any thread, not only its root comment).
pub fn reply_to_thread(cwd: &Path, thread_id: &str, body: &str) -> Result<()> {
    let q = "query=mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}".to_string();
    let id = format!("id={thread_id}");
    let body = format!("body={body}");
    json(&gh(cwd, &["api", "graphql", "-f", &q, "-f", &id, "-f", &body])?).map(|_| ())
}

// ---- files with Viewed ------------------------------------------------------------

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PrFile {
    pub path: String,
    pub additions: u32,
    pub deletions: u32,
    /// `ADDED`, `MODIFIED`, `DELETED`, `RENAMED`…
    pub change: String,
    pub viewed: bool,
}

const FILES_QUERY: &str = "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){id files(first:100){nodes{path additions deletions changeType viewerViewedState}}}}}";

/// The PR's node id and its files with the viewer's Viewed state.
pub fn pr_files(cwd: &Path, number: u64) -> Result<(String, Vec<PrFile>)> {
    let q = format!("query={FILES_QUERY}");
    let num = format!("number={number}");
    parse_pr_files(&gh(cwd, &["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-F", &num, "-f", &q])?)
}

pub fn parse_pr_files(out: &str) -> Result<(String, Vec<PrFile>)> {
    let v = json(out)?;
    let pr = v.pointer("/data/repository/pullRequest").cloned().unwrap_or_default();
    let files = pr
        .pointer("/files/nodes")
        .and_then(|x| x.as_array())
        .map(|a| {
            a.iter()
                .map(|f| PrFile { path: s(f, "/path"), additions: n(f, "/additions") as u32, deletions: n(f, "/deletions") as u32, change: s(f, "/changeType"), viewed: s(f, "/viewerViewedState") == "VIEWED" })
                .collect()
        })
        .unwrap_or_default();
    Ok((s(&pr, "/id"), files))
}

/// Mark a file Viewed (or not) for the signed-in user.
pub fn set_viewed(cwd: &Path, pr_id: &str, path: &str, viewed: bool) -> Result<()> {
    let m = if viewed { "markFileAsViewed" } else { "unmarkFileAsViewed" };
    let q = format!("query=mutation($id:ID!,$path:String!){{{m}(input:{{pullRequestId:$id,path:$path}}){{clientMutationId}}}}");
    let id = format!("id={pr_id}");
    let p = format!("path={path}");
    json(&gh(cwd, &["api", "graphql", "-f", &q, "-f", &id, "-f", &p])?).map(|_| ())
}

/// The PR's whole patch (`gh pr diff`).
pub fn pr_diff(cwd: &Path, number: u64) -> Result<String> {
    gh(cwd, &["pr", "diff", &number.to_string(), "--color", "never"])
}

/// One file's part of a whole patch (by its new path, or old for a deletion).
pub fn file_patch(patch: &str, path: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for line in patch.split_inclusive('\n') {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            let rest = rest.trim_end();
            inside = rest.ends_with(&format!(" b/{path}")) || rest.starts_with(&format!("a/{path} "));
        }
        if inside {
            out.push_str(line);
        }
    }
    out
}

// ---- timelines (PR conversation / issue Activity) --------------------------------

/// One entry of an issue's or PR's Activity: a comment or an event.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TimelineItem {
    /// `commented`, `closed`, `reopened`, `labeled`, `assigned`,
    /// `cross-referenced`, `renamed`, `reviewed`, `committed`…
    pub event: String,
    pub actor: String,
    pub created_at: String,
    /// The comment body, or what the event did ("bug", "#12 Fix x", "old → new").
    pub detail: String,
    /// A comment's id (to react to it).
    pub comment_id: Option<u64>,
}

/// Comments and events, oldest first (REST `issues/N/timeline`, which
/// covers pull requests too).
pub fn timeline(cwd: &Path, number: u64) -> Result<Vec<TimelineItem>> {
    let ep = format!("repos/{{owner}}/{{repo}}/issues/{number}/timeline?per_page=100");
    parse_timeline(&gh(cwd, &["api", "-H", "Accept: application/vnd.github+json", &ep])?)
}

pub fn parse_timeline(out: &str) -> Result<Vec<TimelineItem>> {
    let v = json(out)?;
    let items = v.as_array().cloned().unwrap_or_default();
    let mut list: Vec<TimelineItem> = items
        .iter()
        .filter_map(|e| {
            let event = s(e, "/event");
            let actor = [s(e, "/actor/login"), s(e, "/user/login"), s(e, "/author/name")].into_iter().find(|x| !x.is_empty()).unwrap_or_else(|| "ghost".into());
            let created_at = [s(e, "/created_at"), s(e, "/submitted_at"), s(e, "/author/date")].into_iter().find(|x| !x.is_empty()).unwrap_or_default();
            let detail = match event.as_str() {
                "commented" | "reviewed" => s(e, "/body"),
                "labeled" | "unlabeled" => s(e, "/label/name"),
                "assigned" | "unassigned" => s(e, "/assignee/login"),
                "renamed" => format!("{} → {}", s(e, "/rename/from"), s(e, "/rename/to")),
                "cross-referenced" => {
                    let num = n(e, "/source/issue/number");
                    if num == 0 { String::new() } else { format!("#{num} {}", s(e, "/source/issue/title")) }
                }
                "committed" => s(e, "/message").lines().next().unwrap_or_default().to_string(),
                "milestoned" | "demilestoned" => s(e, "/milestone/title"),
                "moved_columns_in_project" | "added_to_project" => s(e, "/project_card/column_name"),
                "review_requested" => s(e, "/requested_reviewer/login"),
                _ => String::new(),
            };
            if event.is_empty() || matches!(event.as_str(), "subscribed" | "unsubscribed" | "mentioned" | "head_ref_force_pushed" | "comment_deleted") && detail.is_empty() {
                return None;
            }
            let comment_id = (event == "commented").then(|| n(e, "/id")).filter(|i| *i > 0);
            Some(TimelineItem { event, actor, created_at, detail, comment_id })
        })
        .collect();
    list.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    Ok(list)
}

/// GitHub's eight reactions (picker): (API content, glyph).
pub const REACTIONS: [(&str, &str); 8] = [("+1", "👍"), ("-1", "👎"), ("laugh", "😄"), ("confused", "😕"), ("heart", "❤️"), ("hooray", "🎉"), ("rocket", "🚀"), ("eyes", "👀")];

/// React to a conversation comment (`issues/comments/{id}/reactions`).
pub fn react(cwd: &Path, comment_id: u64, content: &str) -> Result<()> {
    if !REACTIONS.iter().any(|(c, _)| *c == content) {
        return Err(GhError::Other(format!("unknown reaction {content}")));
    }
    let ep = format!("repos/{{owner}}/{{repo}}/issues/comments/{comment_id}/reactions");
    let c = format!("content={content}");
    gh(cwd, &["api", "-X", "POST", &ep, "-f", &c]).map(|_| ())
}

// ---- issue actions ----------------------------------------------------------------

pub fn edit_issue(cwd: &Path, number: u64, title: &str, body: &str) -> Result<()> {
    let title = title.trim();
    if title.is_empty() {
        return Err(GhError::Other(crate::i18n::t("pr.err_invalid")));
    }
    with_body_file(body, |f| gh(cwd, &["issue", "edit", &number.to_string(), "--title", title, "--body-file", f]).map(|_| ()))
}

pub fn comment_issue(cwd: &Path, number: u64, body: &str) -> Result<()> {
    with_body_file(body, |f| gh(cwd, &["issue", "comment", &number.to_string(), "--body-file", f]).map(|_| ()))
}

pub fn close_issue(cwd: &Path, number: u64) -> Result<()> {
    gh(cwd, &["issue", "close", &number.to_string()]).map(|_| ())
}

pub fn reopen_issue(cwd: &Path, number: u64) -> Result<()> {
    gh(cwd, &["issue", "reopen", &number.to_string()]).map(|_| ())
}

// ---- a check's job log -------------------------------------------------------------

/// The Actions job id in a check's link (`…/actions/runs/1/job/2` → 2).
pub fn job_id(url: &str) -> Option<u64> {
    let mut parts = url.split('/');
    while let Some(p) = parts.next() {
        if p == "job" || p == "jobs" {
            return parts.next().and_then(|j| j.split(['?', '#']).next()).and_then(|j| j.parse().ok());
        }
    }
    None
}

/// How much of a job's log is read: its end, enough for the lines shown.
/// A log can run to hundreds of megabytes; only this much is ever held.
const LOG_TAIL_BYTES: usize = 512 * 1024;

/// The last lines of a job's log: its failed steps when it failed,
/// otherwise the whole log's tail.
pub fn job_log(cwd: &Path, job: u64) -> Result<String> {
    let id = job.to_string();
    let tail = |args: &[&str]| {
        if !crate::gh::available() {
            return Err(GhError::Missing);
        }
        process::run_limited_tail("gh", args, cwd, ENV, LIMIT, LOG_TAIL_BYTES).map_err(classify)
    };
    let log = match tail(&["run", "view", "--job", &id, "--log-failed"]) {
        Ok(l) if !l.trim().is_empty() => l,
        _ => tail(&["run", "view", "--job", &id, "--log"])?,
    };
    let lines: Vec<&str> = log.lines().collect();
    Ok(lines[lines.len().saturating_sub(200)..].join("\n"))
}

// ---- stacks ---------------------------------------------------------------------

/// A PR stack as GitHub registers it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Stack {
    pub number: u64,
    pub size: u32,
    pub base: String,
    pub layers: Vec<Layer>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Layer {
    pub position: u32,
    pub number: u64,
    pub title: String,
    pub url: String,
    pub state: String,
    pub is_draft: bool,
    pub mergeable: String,
    pub review: String,
    /// The rollup state of its checks: `SUCCESS`, `FAILURE`, `PENDING`…
    pub checks: String,
}

impl Stack {
    /// Layers below and including `number` (what "Merge through #N" covers).
    pub fn through(&self, number: u64) -> Vec<u64> {
        let mut v = Vec::new();
        for l in &self.layers {
            v.push(l.number);
            if l.number == number {
                return v;
            }
        }
        Vec::new()
    }
}

const STACK_QUERY: &str = "query($owner:String!,$name:String!,$pr:Int!){repository(owner:$owner,name:$name){pullRequest(number:$pr){stack{number size baseRefName entries(first:100){nodes{position pullRequest{number title url state isDraft mergeable reviewDecision statusCheckRollup{state}}}}}}}}";

/// The stack a PR is in, if GitHub registered one.
pub fn stack(cwd: &Path, number: u64) -> Result<Option<Stack>> {
    let q = format!("query={STACK_QUERY}");
    let num = format!("pr={number}");
    match gh(cwd, &["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-F", &num, "-f", &q]) {
        Ok(out) => parse_stack(&out),
        // Hosts without stacks answer with a schema error: no stack.
        Err(GhError::Other(m)) if m.to_ascii_lowercase().contains("stack") => Ok(None),
        Err(e) => Err(e),
    }
}

pub fn parse_stack(out: &str) -> Result<Option<Stack>> {
    let v = json(out)?;
    let Some(st) = v.pointer("/data/repository/pullRequest/stack").filter(|x| !x.is_null()) else { return Ok(None) };
    let mut layers: Vec<Layer> = st
        .pointer("/entries/nodes")
        .and_then(|x| x.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|e| {
                    let pr = e.get("pullRequest")?;
                    Some(Layer {
                        position: n(e, "/position") as u32,
                        number: n(pr, "/number"),
                        title: s(pr, "/title"),
                        url: s(pr, "/url"),
                        state: s(pr, "/state"),
                        is_draft: b(pr, "/isDraft"),
                        mergeable: s(pr, "/mergeable"),
                        review: s(pr, "/reviewDecision"),
                        checks: s(pr, "/statusCheckRollup/state"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    layers.sort_by_key(|l| l.position);
    Ok(Some(Stack { number: n(st, "/number"), size: n(st, "/size") as u32, base: s(st, "/baseRefName"), layers }))
}

/// The open PR whose head is `branch` (the base's PR a new one can stack on).
pub fn open_pr_for_head(cwd: &Path, branch: &str) -> Result<Option<(u64, String)>> {
    #[derive(Deserialize)]
    struct Found {
        number: u64,
        title: String,
    }
    let out = gh(cwd, &["pr", "list", "--head", branch, "--state", "open", "--limit", "2", "--json", "number,title"])?;
    let list: Vec<Found> = serde_json::from_str(&out).map_err(|e| GhError::Other(format!("unexpected gh output: {e}")))?;
    Ok(match list.as_slice() {
        [one] => Some((one.number, one.title.clone())),
        _ => None,
    })
}

/// Stacks a PR belongs to (REST `stacks?pull_request=N`): (stack number,
/// open, its PR numbers bottom-up).
pub fn stacks_for(cwd: &Path, number: u64) -> Result<Vec<(u64, bool, Vec<u64>)>> {
    let ep = format!("repos/{{owner}}/{{repo}}/stacks?pull_request={number}");
    parse_stacks(&gh(cwd, &["api", &ep])?)
}

pub fn parse_stacks(out: &str) -> Result<Vec<(u64, bool, Vec<u64>)>> {
    let v = json(out)?;
    Ok(v.as_array()
        .map(|a| {
            a.iter()
                .filter(|x| n(x, "/number") > 0)
                .map(|x| (n(x, "/number"), b(x, "/open"), x.get("pull_requests").and_then(|p| p.as_array()).map(|p| p.iter().map(|e| n(e, "/number")).filter(|n| *n > 0).collect()).unwrap_or_default()))
                .collect()
        })
        .unwrap_or_default())
}

/// Stack `current` above `parent`: extend the parent's open stack when it
/// tops one, otherwise start a stack of the two. Refused when the parent is
/// in several stacks, a closed one, or not on top.
pub fn register_stack(cwd: &Path, parent: u64, current: u64) -> Result<u64> {
    let parents = stacks_for(cwd, parent)?;
    let (endpoint, prs) = match parents.as_slice() {
        [] => ("repos/{owner}/{repo}/stacks".to_string(), vec![parent, current]),
        [(num, open, list)] => {
            if !open {
                return Err(GhError::Other(crate::i18n::t("pr.stack_closed")));
            }
            if list.last() != Some(&parent) {
                return Err(GhError::Other(crate::i18n::t("pr.stack_not_top")));
            }
            (format!("repos/{{owner}}/{{repo}}/stacks/{num}/add"), vec![current])
        }
        _ => return Err(GhError::Other(crate::i18n::t("pr.stack_many"))),
    };
    let fields: Vec<String> = prs.iter().map(|p| format!("pull_requests[]={p}")).collect();
    let mut args = vec!["api", "-X", "POST", endpoint.as_str()];
    for f in &fields {
        args.push("-F");
        args.push(f);
    }
    let v = json(&gh(cwd, &args)?)?;
    let num = n(&v, "/number");
    if num == 0 {
        return Err(GhError::Other("GitHub returned an invalid stack response.".into()));
    }
    Ok(num)
}

/// Merge a stack through `number` (it and every PR below it, atomically),
/// or queue it when the base uses a merge queue.
pub fn merge_stack(cwd: &Path, number: u64, method: Method, queue: bool) -> Result<String> {
    let ep = format!("repos/{{owner}}/{{repo}}/pulls/{number}/merge-async");
    let action = format!("merge_action={}", if queue { "merge_queue" } else { "direct_merge" });
    let m = format!("merge_method={}", method.api());
    let mut args = vec!["api", "-X", "PUT", ep.as_str(), "-f", action.as_str()];
    if !queue {
        args.push("-f");
        args.push(&m);
    }
    let v = json(&gh(cwd, &args)?)?;
    Ok(s(&v, "/status"))
}

// ---- the API budget -----------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Bucket {
    pub limit: u64,
    pub remaining: u64,
    /// Unix seconds when it refills.
    pub reset: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RateLimit {
    pub core: Bucket,
    pub search: Bucket,
    pub graphql: Bucket,
}

/// Remaining REST, Search and GraphQL quota (`gh api rate_limit`, which
/// does not count against it).
pub fn rate_limit(cwd: &Path) -> Result<RateLimit> {
    parse_rate_limit(&gh(cwd, &["api", "rate_limit"])?)
}

pub fn parse_rate_limit(out: &str) -> Result<RateLimit> {
    let v = json(out)?;
    let bucket = |k: &str| Bucket { limit: n(&v, &format!("/resources/{k}/limit")), remaining: n(&v, &format!("/resources/{k}/remaining")), reset: n(&v, &format!("/resources/{k}/reset")) as i64 };
    Ok(RateLimit { core: bucket("core"), search: bucket("search"), graphql: bucket("graphql") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_options_follow_the_repository() {
        let out = r#"{"data":{"repository":{"autoMergeAllowed":true,"mergeCommitAllowed":true,"squashMergeAllowed":true,"rebaseMergeAllowed":false,
            "viewerDefaultMergeMethod":"MERGE","mergeQueue":null,
            "pullRequest":{"id":"PR_1","state":"OPEN","isDraft":false,"mergeable":"MERGEABLE","mergeStateStatus":"BLOCKED","isInMergeQueue":false,"autoMergeRequest":null}}}}"#;
        let m = parse_merge_options(out).unwrap();
        assert_eq!(m.methods, vec![Method::Merge, Method::Squash], "the default first, rebase not allowed");
        assert!(m.can_merge() && m.can_auto_merge() && !m.auto_merge && !m.merge_queue);
        let draft = MergeOptions { is_draft: true, ..m.clone() };
        assert!(!draft.can_merge() && !draft.can_auto_merge());
        let dirty = MergeOptions { merge_state: "DIRTY".into(), mergeable: "CONFLICTING".into(), ..m.clone() };
        assert!(!dirty.can_merge() && !dirty.can_auto_merge());
        let queued = parse_merge_options(&out.replace("\"mergeQueue\":null", "\"mergeQueue\":{\"id\":\"Q\"}").replace("\"autoMergeRequest\":null", "\"autoMergeRequest\":{\"mergeMethod\":\"SQUASH\"}")).unwrap();
        assert!(queued.merge_queue && queued.auto_merge);
        assert!(parse_merge_options(r#"{"errors":[{"message":"Field 'mergeQueue' doesn't exist"}]}"#).is_err());
    }

    #[test]
    fn files_patches_and_timelines() {
        let (id, files) = parse_pr_files(r#"{"data":{"repository":{"pullRequest":{"id":"PR_9","files":{"nodes":[
            {"path":"a.rs","additions":3,"deletions":1,"changeType":"MODIFIED","viewerViewedState":"VIEWED"},
            {"path":"b.rs","additions":0,"deletions":4,"changeType":"DELETED","viewerViewedState":"UNVIEWED"}]}}}}}"#)
        .unwrap();
        assert_eq!(id, "PR_9");
        assert!(files[0].viewed && !files[1].viewed && files[1].deletions == 4);
        let patch = "diff --git a/a.rs b/a.rs\n@@ -1 +1 @@\n-x\n+y\ndiff --git a/b.rs b/b.rs\ndeleted file mode 100644\n@@ -1 +0,0 @@\n-z\n";
        assert_eq!(file_patch(patch, "a.rs"), "diff --git a/a.rs b/a.rs\n@@ -1 +1 @@\n-x\n+y\n");
        assert!(file_patch(patch, "b.rs").ends_with("-z\n"));
        assert_eq!(file_patch(patch, "c.rs"), "");
        let tl = parse_timeline(r#"[
            {"event":"labeled","actor":{"login":"a"},"created_at":"2026-01-02T00:00:00Z","label":{"name":"bug"}},
            {"event":"commented","id":77,"user":{"login":"b"},"created_at":"2026-01-01T00:00:00Z","body":"First"},
            {"event":"subscribed","actor":{"login":"a"},"created_at":"2026-01-01T00:00:00Z"},
            {"event":"cross-referenced","actor":{"login":"c"},"created_at":"2026-01-03T00:00:00Z","source":{"issue":{"number":12,"title":"Fix x"}}},
            {"event":"renamed","actor":{"login":"a"},"created_at":"2026-01-04T00:00:00Z","rename":{"from":"old","to":"new"}}]"#)
        .unwrap();
        let got: Vec<(&str, &str, &str)> = tl.iter().map(|i| (i.event.as_str(), i.actor.as_str(), i.detail.as_str())).collect();
        assert_eq!(got, vec![("commented", "b", "First"), ("labeled", "a", "bug"), ("cross-referenced", "c", "#12 Fix x"), ("renamed", "a", "old → new")]);
        assert_eq!(tl[0].comment_id, Some(77));
    }

    #[test]
    fn stacks_jobs_and_budget() {
        let st = parse_stack(r#"{"data":{"repository":{"pullRequest":{"stack":{"number":4,"size":3,"baseRefName":"main","entries":{"nodes":[
            {"position":2,"pullRequest":{"number":12,"title":"c","url":"u","state":"OPEN","isDraft":false,"mergeable":"MERGEABLE","reviewDecision":"","statusCheckRollup":{"state":"FAILURE"}}},
            {"position":0,"pullRequest":{"number":10,"title":"a","url":"u","state":"OPEN","isDraft":false,"mergeable":"MERGEABLE","reviewDecision":"APPROVED","statusCheckRollup":null}},
            {"position":1,"pullRequest":{"number":11,"title":"b","url":"u","state":"OPEN","isDraft":true,"mergeable":"MERGEABLE","reviewDecision":"","statusCheckRollup":{"state":"SUCCESS"}}}]}}}}}}"#)
        .unwrap()
        .unwrap();
        assert_eq!(st.layers.iter().map(|l| l.number).collect::<Vec<_>>(), vec![10, 11, 12]);
        assert_eq!(st.through(11), vec![10, 11]);
        assert!(st.through(99).is_empty());
        assert_eq!(st.layers[2].checks, "FAILURE");
        assert_eq!(parse_stack(r#"{"data":{"repository":{"pullRequest":{"stack":null}}}}"#).unwrap(), None);
        assert_eq!(parse_stacks(r#"[{"number":4,"open":true,"pull_requests":[{"number":10},{"number":11}]}]"#).unwrap(), vec![(4, true, vec![10, 11])]);
        assert_eq!(job_id("https://github.com/o/r/actions/runs/123/job/456?pr=7"), Some(456));
        assert_eq!(job_id("https://ci.example.com/build/1"), None);
        let rl = parse_rate_limit(r#"{"resources":{"core":{"limit":5000,"remaining":4990,"reset":1700000000},"search":{"limit":30,"remaining":30,"reset":1},"graphql":{"limit":5000,"remaining":12,"reset":2}}}"#).unwrap();
        assert_eq!((rl.core.remaining, rl.search.limit, rl.graphql.remaining), (4990, 30, 12));
    }
}
