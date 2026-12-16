//! The repository's forge from its remote URL, and the hosted reviews of the
//! forges besides GitHub (GitLab, Bitbucket, Azure DevOps and Gitea):
//!
//! - **GitLab** (gitlab.com or a self-hosted host): merge requests (with the
//!   head pipeline's jobs and the discussion), issues (open, or assigned to
//!   me), pipelines with their jobs and bridge (child / downstream) jobs and
//!   a job's trace; Draft → Ready, Close / Reopen, comments. Through the
//!   signed-in `glab` CLI (`glab api`) or a personal access token.
//! - **Bitbucket Cloud** (email + API token, or an access token), **Azure
//!   DevOps** (personal access token) and **Gitea / Forgejo** (token, or
//!   anonymous for public repositories): pull requests with their build
//!   statuses and comments.
//!
//! Everything blocks; run it off the UI thread.

use super::{Auth, Connection, Credential, Error, Http, Provider, Request, Result, SecretStore, base64, encode, json, send};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Which forge hosts a repository.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Forge {
    GitHub,
    GitLab,
    Bitbucket,
    AzureDevOps,
    Gitea,
}

impl Forge {
    pub fn label(self) -> &'static str {
        match self {
            Forge::GitHub => "GitHub",
            Forge::GitLab => "GitLab",
            Forge::Bitbucket => "Bitbucket",
            Forge::AzureDevOps => "Azure DevOps",
            Forge::Gitea => "Gitea",
        }
    }

    /// The Settings → Integrations provider that connects it.
    pub fn provider(self) -> Option<Provider> {
        match self {
            Forge::GitHub => None,
            Forge::GitLab => Some(Provider::GitLab),
            Forge::Bitbucket => Some(Provider::Bitbucket),
            Forge::AzureDevOps => Some(Provider::AzureDevOps),
            Forge::Gitea => Some(Provider::Gitea),
        }
    }

    /// GitLab calls them merge requests.
    pub fn has_issues_and_pipelines(self) -> bool {
        matches!(self, Forge::GitHub | Forge::GitLab)
    }
}

/// A repository on a forge.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Repo {
    pub forge: Forge,
    /// The web host (`gitlab.example.com`, `gitea.local:3000`).
    pub host: String,
    /// `https://<host>` (Azure DevOps: `https://dev.azure.com/<org>`).
    pub web: String,
    /// `owner/repo`, GitLab's `group/sub/project`, Azure's `project/repo`.
    pub path: String,
}

impl Repo {
    /// Azure DevOps: (organization, project, repository).
    pub fn azure(&self) -> Option<(String, String, String)> {
        let org = self.web.rsplit('/').next()?.to_string();
        let (project, repo) = self.path.split_once('/')?;
        Some((org, project.to_string(), repo.to_string()))
    }

    /// The repository's page.
    pub fn url(&self) -> String {
        match self.forge {
            Forge::AzureDevOps => {
                let (_, project, repo) = self.azure().unwrap_or_default();
                format!("{}/{}/_git/{}", self.web, encode(&project), encode(&repo))
            }
            _ => format!("{}/{}", self.web, self.path),
        }
    }
}

/// Self-hosted hosts known from Settings → Integrations (or `glab`).
#[derive(Clone, Debug, Default)]
pub struct KnownHosts {
    pub gitlab: Vec<String>,
    pub gitea: Vec<String>,
}

impl KnownHosts {
    pub fn from_connections(all: &super::Integrations) -> Self {
        let hosts = |p| all.all(p).iter().filter(|c| !c.url.is_empty()).map(|c| super::host_of(&c.url)).collect();
        KnownHosts { gitlab: hosts(Provider::GitLab), gitea: hosts(Provider::Gitea) }
    }
}

/// Split a remote URL into (host, path, explicit https port kept).
/// `git@host:a/b.git`, `ssh://git@host:22/a/b`, `https://u@host:8443/a/b.git`.
fn split_remote(url: &str) -> Option<(String, String, bool)> {
    let url = url.trim();
    if let Some((scheme, rest)) = url.split_once("://") {
        let rest = rest.rsplit_once('@').filter(|(u, _)| !u.contains('/')).map(|(_, r)| r).unwrap_or(rest);
        let (hostport, path) = rest.split_once('/')?;
        let web = scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http");
        // An SSH port is not the web port.
        let host = if web { hostport.to_string() } else { hostport.split(':').next().unwrap_or("").to_string() };
        return Some((host.to_ascii_lowercase(), path.to_string(), web));
    }
    // scp-like: [user@]host:path
    let (left, path) = url.split_once(':')?;
    if left.contains('/') || path.starts_with("//") {
        return None;
    }
    let host = left.rsplit('@').next().unwrap_or(left);
    Some((host.to_ascii_lowercase(), path.to_string(), false))
}

fn clean_path(path: &str) -> Vec<String> {
    path.split(['?', '#'])
        .next()
        .unwrap_or("")
        .trim_matches('/')
        .trim_end_matches(".git")
        .split('/')
        .filter(|p| !p.is_empty())
        .map(|p| p.replace("%20", " "))
        .collect()
}

/// The forge of a remote URL. `None` for local paths and unknown hosts.
pub fn parse_remote(url: &str, known: &KnownHosts) -> Option<Repo> {
    let (host, path, _) = split_remote(url)?;
    let parts = clean_path(&path);
    let bare = host.split(':').next().unwrap_or("").to_string();
    // Azure DevOps.
    if bare == "dev.azure.com" || bare == "ssh.dev.azure.com" || bare.ends_with(".visualstudio.com") || bare.starts_with("vs-ssh.visualstudio.com") {
        let (org, rest): (String, Vec<String>) = if bare.ends_with(".visualstudio.com") && bare != "vs-ssh.visualstudio.com" {
            (bare.trim_end_matches(".visualstudio.com").to_string(), parts.iter().filter(|p| !p.eq_ignore_ascii_case("DefaultCollection")).cloned().collect())
        } else {
            // ssh: v3/org/project/repo; https: org/project/_git/repo
            let p: Vec<String> = parts.iter().skip_while(|p| p.as_str() == "v3").cloned().collect();
            (p.first()?.clone(), p[1..].to_vec())
        };
        let rest: Vec<String> = rest.into_iter().filter(|p| p != "_git" && p != "_ssh").collect();
        let (project, repo) = match rest.as_slice() {
            [repo] => (repo.clone(), repo.clone()),
            [project, repo, ..] => (project.clone(), repo.clone()),
            _ => return None,
        };
        return Some(Repo { forge: Forge::AzureDevOps, host: "dev.azure.com".into(), web: format!("https://dev.azure.com/{org}"), path: format!("{project}/{repo}") });
    }
    if parts.len() < 2 {
        return None;
    }
    let web_host = if bare.starts_with("ssh.") && bare != "ssh.dev.azure.com" { bare.trim_start_matches("ssh.").to_string() } else { host.clone() };
    let forge = if bare == "github.com" || bare.ends_with(".ghe.com") || bare.contains("github") {
        Forge::GitHub
    } else if bare == "bitbucket.org" {
        Forge::Bitbucket
    } else if bare == "gitlab.com" || known.gitlab.iter().any(|h| h.split(':').next() == Some(bare.as_str())) {
        // Self-hosted GitLab / Gitea only when connected in Settings: a host
        // that merely looks like one never becomes one (no token goes there).
        Forge::GitLab
    } else if bare == "codeberg.org" || known.gitea.iter().any(|h| h.split(':').next() == Some(bare.as_str())) {
        Forge::Gitea
    } else {
        return None;
    };
    let path = if forge == Forge::GitLab { parts.join("/") } else { parts[parts.len() - 2..].join("/") };
    // Self-hosted Gitea / GitLab keep a configured port.
    let web_host = match forge {
        Forge::Gitea | Forge::GitLab => {
            let configured = known.gitea.iter().chain(&known.gitlab).find(|h| h.split(':').next() == Some(bare.as_str()));
            configured.cloned().unwrap_or(web_host)
        }
        _ => web_host,
    };
    Some(Repo { forge, host: web_host.clone(), web: format!("https://{web_host}"), path })
}

/// The remote URL of a checkout (`origin`, else the first remote).
pub fn remote_url(root: &Path) -> Option<String> {
    let run = |args: &[&str]| crate::process::run("git", args, root).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    run(&["remote", "get-url", "origin"]).or_else(|| {
        let first = run(&["remote"])?.lines().next()?.trim().to_string();
        run(&["remote", "get-url", &first])
    })
}

/// The forge of a checkout.
pub fn detect(root: &Path) -> Option<Repo> {
    let url = remote_url(root)?;
    parse_remote(&url, &KnownHosts::from_connections(&super::Integrations::load()))
}

// ---- model ----------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ReviewState {
    #[default]
    Open,
    Draft,
    Merged,
    Closed,
}

/// A pull / merge request.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Review {
    pub number: u64,
    pub title: String,
    pub state: ReviewState,
    pub author: String,
    pub source: String,
    pub target: String,
    pub url: String,
    pub updated: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum CheckState {
    Pass,
    Fail,
    #[default]
    Pending,
    Skipped,
}

impl CheckState {
    /// The many spellings of the forges (`success`, `SUCCESSFUL`, `succeeded`…).
    pub fn parse(s: &str) -> CheckState {
        match s.to_ascii_lowercase().as_str() {
            "success" | "successful" | "succeeded" | "passed" => CheckState::Pass,
            "failed" | "failure" | "error" | "stopped" | "canceled" | "cancelled" => CheckState::Fail,
            "skipped" | "manual" | "notapplicable" | "not_applicable" | "warning" => CheckState::Skipped,
            _ => CheckState::Pending,
        }
    }
}

/// A CI check of a review, or a pipeline job.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Check {
    pub id: u64,
    pub name: String,
    pub stage: String,
    pub state: CheckState,
    pub url: String,
    /// A GitLab bridge job (a child or downstream pipeline).
    pub bridge: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Note {
    pub author: String,
    pub body: String,
    pub created: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReviewDetail {
    pub review: Review,
    pub body: String,
    pub checks: Vec<Check>,
    pub notes: Vec<Note>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Issue {
    pub number: u64,
    pub title: String,
    pub open: bool,
    pub author: String,
    pub labels: Vec<String>,
    pub assignees: Vec<String>,
    pub url: String,
    pub updated: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct IssueDetail {
    pub issue: Issue,
    pub body: String,
    pub notes: Vec<Note>,
}

/// A GitLab pipeline.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pipeline {
    pub id: u64,
    pub status: String,
    pub state: CheckState,
    pub reference: String,
    pub sha: String,
    pub source: String,
    pub url: String,
    pub updated: String,
}

// ---- parsing (one function per documented answer) ---------------------------------

fn s(v: &Value, p: &str) -> String {
    v.pointer(p).and_then(|x| x.as_str()).unwrap_or("").to_string()
}

fn n(v: &Value, p: &str) -> u64 {
    v.pointer(p).and_then(|x| x.as_u64()).unwrap_or(0)
}

fn arr(v: &Value) -> Vec<Value> {
    v.as_array().cloned().or_else(|| v.get("values").or_else(|| v.get("value")).and_then(|a| a.as_array()).cloned()).unwrap_or_default()
}

/// GitLab `GET /projects/:id/merge_requests`.
pub fn gitlab_review(v: &Value) -> Review {
    let state = match s(v, "/state").as_str() {
        "merged" => ReviewState::Merged,
        "closed" | "locked" => ReviewState::Closed,
        _ if v.get("draft").and_then(|d| d.as_bool()).unwrap_or(false) || v.get("work_in_progress").and_then(|d| d.as_bool()).unwrap_or(false) => ReviewState::Draft,
        _ => ReviewState::Open,
    };
    Review { number: n(v, "/iid"), title: s(v, "/title"), state, author: s(v, "/author/username"), source: s(v, "/source_branch"), target: s(v, "/target_branch"), url: s(v, "/web_url"), updated: s(v, "/updated_at") }
}

/// GitLab issues.
pub fn gitlab_issue(v: &Value) -> Issue {
    Issue {
        number: n(v, "/iid"),
        title: s(v, "/title"),
        open: s(v, "/state") == "opened",
        author: s(v, "/author/username"),
        labels: v.get("labels").and_then(|l| l.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default(),
        assignees: v.get("assignees").and_then(|l| l.as_array()).map(|a| a.iter().map(|x| s(x, "/username")).collect()).unwrap_or_default(),
        url: s(v, "/web_url"),
        updated: s(v, "/updated_at"),
    }
}

/// GitLab notes (system notes left out), oldest first.
pub fn gitlab_notes(v: &Value) -> Vec<Note> {
    arr(v).iter().filter(|x| !x.get("system").and_then(|b| b.as_bool()).unwrap_or(false)).map(|x| Note { author: s(x, "/author/username"), body: s(x, "/body"), created: s(x, "/created_at") }).collect()
}

/// GitLab pipeline jobs and bridges (`/jobs` + `/bridges`), stage order kept.
pub fn gitlab_jobs(jobs: &Value, bridges: &Value) -> Vec<Check> {
    let job = |x: &Value, bridge: bool| Check {
        id: n(x, "/id"),
        name: s(x, "/name"),
        stage: s(x, "/stage"),
        state: CheckState::parse(&if bridge { Some(s(x, "/downstream_pipeline/status")).filter(|d| !d.is_empty()).unwrap_or_else(|| s(x, "/status")) } else { s(x, "/status") }),
        url: if bridge { Some(s(x, "/downstream_pipeline/web_url")).filter(|u| !u.is_empty()).unwrap_or_else(|| s(x, "/web_url")) } else { s(x, "/web_url") },
        bridge,
    };
    let mut out: Vec<Check> = arr(jobs).iter().map(|x| job(x, false)).chain(arr(bridges).iter().map(|x| job(x, true))).collect();
    // The API lists newest first; show them in run order.
    out.sort_by_key(|c| c.id);
    out
}

pub fn gitlab_pipeline(v: &Value) -> Pipeline {
    let status = s(v, "/status");
    Pipeline { id: n(v, "/id"), state: CheckState::parse(&status), status, reference: s(v, "/ref"), sha: s(v, "/sha"), source: s(v, "/source"), url: s(v, "/web_url"), updated: s(v, "/updated_at") }
}

/// Bitbucket Cloud `GET /2.0/repositories/{ws}/{repo}/pullrequests`.
pub fn bitbucket_review(v: &Value) -> Review {
    let state = match s(v, "/state").as_str() {
        "MERGED" => ReviewState::Merged,
        "DECLINED" | "SUPERSEDED" => ReviewState::Closed,
        _ if v.get("draft").and_then(|d| d.as_bool()).unwrap_or(false) => ReviewState::Draft,
        _ => ReviewState::Open,
    };
    Review {
        number: n(v, "/id"),
        title: s(v, "/title"),
        state,
        author: s(v, "/author/display_name"),
        source: s(v, "/source/branch/name"),
        target: s(v, "/destination/branch/name"),
        url: s(v, "/links/html/href"),
        updated: s(v, "/updated_on"),
    }
}

pub fn bitbucket_checks(v: &Value) -> Vec<Check> {
    arr(v).iter().map(|x| Check { name: Some(s(x, "/name")).filter(|n| !n.is_empty()).unwrap_or_else(|| s(x, "/key")), state: CheckState::parse(&s(x, "/state")), url: s(x, "/url"), ..Default::default() }).collect()
}

pub fn bitbucket_notes(v: &Value) -> Vec<Note> {
    arr(v).iter().filter(|x| !x.get("deleted").and_then(|b| b.as_bool()).unwrap_or(false)).map(|x| Note { author: s(x, "/user/display_name"), body: s(x, "/content/raw"), created: s(x, "/created_on") }).collect()
}

/// Azure DevOps `GET …/pullrequests` (`refs/heads/` dropped from branches).
pub fn azure_review(v: &Value, repo: &Repo) -> Review {
    let state = match s(v, "/status").as_str() {
        "completed" => ReviewState::Merged,
        "abandoned" => ReviewState::Closed,
        _ if v.get("isDraft").and_then(|d| d.as_bool()).unwrap_or(false) => ReviewState::Draft,
        _ => ReviewState::Open,
    };
    let number = n(v, "/pullRequestId");
    let branch = |p: &str| s(v, p).trim_start_matches("refs/heads/").to_string();
    Review {
        number,
        title: s(v, "/title"),
        state,
        author: s(v, "/createdBy/displayName"),
        source: branch("/sourceRefName"),
        target: branch("/targetRefName"),
        url: format!("{}/pullrequest/{number}", repo.url()),
        updated: Some(s(v, "/closedDate")).filter(|d| !d.is_empty()).unwrap_or_else(|| s(v, "/creationDate")),
    }
}

pub fn azure_checks(v: &Value) -> Vec<Check> {
    arr(v)
        .iter()
        .map(|x| {
            let name = [s(x, "/context/genre"), s(x, "/context/name")].into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join("/");
            Check { name: if name.is_empty() { s(x, "/description") } else { name }, state: CheckState::parse(&s(x, "/state")), url: s(x, "/targetUrl"), ..Default::default() }
        })
        .collect()
}

/// Azure DevOps threads → their human comments.
pub fn azure_notes(v: &Value) -> Vec<Note> {
    let mut out = vec![];
    for t in arr(v) {
        for c in t.get("comments").and_then(|c| c.as_array()).into_iter().flatten() {
            if s(c, "/commentType") == "system" || c.get("isDeleted").and_then(|d| d.as_bool()).unwrap_or(false) {
                continue;
            }
            out.push(Note { author: s(c, "/author/displayName"), body: s(c, "/content"), created: s(c, "/publishedDate") });
        }
    }
    out.sort_by(|a, b| a.created.cmp(&b.created));
    out
}

/// Gitea `GET /repos/{owner}/{repo}/pulls`.
pub fn gitea_review(v: &Value) -> Review {
    let state = if v.get("merged").and_then(|m| m.as_bool()).unwrap_or(false) {
        ReviewState::Merged
    } else if s(v, "/state") == "closed" {
        ReviewState::Closed
    } else if v.get("draft").and_then(|d| d.as_bool()).unwrap_or(false) || s(v, "/title").to_ascii_lowercase().starts_with("wip:") {
        ReviewState::Draft
    } else {
        ReviewState::Open
    };
    Review { number: n(v, "/number"), title: s(v, "/title"), state, author: s(v, "/user/login"), source: s(v, "/head/ref"), target: s(v, "/base/ref"), url: s(v, "/html_url"), updated: s(v, "/updated_at") }
}

pub fn gitea_checks(v: &Value) -> Vec<Check> {
    v.get("statuses").map(arr).unwrap_or_default().iter().map(|x| Check { name: s(x, "/context"), state: CheckState::parse(&Some(s(x, "/status")).filter(|v| !v.is_empty()).unwrap_or_else(|| s(x, "/state"))), url: s(x, "/target_url"), ..Default::default() }).collect()
}

pub fn gitea_notes(v: &Value) -> Vec<Note> {
    arr(v).iter().map(|x| Note { author: s(x, "/user/login"), body: s(x, "/body"), created: s(x, "/created_at") }).collect()
}

// ---- verification (Settings → Integrations → Test connection) ------------------------

fn api_base(conn: &Connection, default: &str) -> String {
    super::normalize_url(&conn.url).unwrap_or_else(|| default.to_string())
}

/// GitLab `GET /api/v4/user` with the token, or `glab api user`.
pub fn gitlab_verify(http: &dyn Http, conn: &Connection, token: &str) -> Result<String> {
    if conn.auth == Auth::Cli {
        let host = super::host_of(&api_base(conn, "https://gitlab.com"));
        let v: Value = json(&glab(&std::env::temp_dir(), &host, "GET", "user", &[], None)?)?;
        return Ok(s(&v, "/username"));
    }
    let base = api_base(conn, "https://gitlab.com");
    let v: Value = json(&send(http, &Request::get(format!("{base}/api/v4/user")).header("PRIVATE-TOKEN", token.trim()))?)?;
    Ok(s(&v, "/username"))
}

/// Bitbucket's auth header: Basic for email + API token, else Bearer.
pub fn bitbucket_auth(email: &str, token: &str) -> String {
    if email.trim().is_empty() { format!("Bearer {}", token.trim()) } else { format!("Basic {}", base64(&format!("{}:{}", email.trim(), token.trim()))) }
}

pub fn bitbucket_verify(http: &dyn Http, conn: &Connection, token: &str) -> Result<String> {
    let base = api_base(conn, "https://api.bitbucket.org");
    let v: Value = json(&send(http, &Request::get(format!("{base}/2.0/user")).header("Authorization", bitbucket_auth(&conn.email, token)))?)?;
    Ok(Some(s(&v, "/display_name")).filter(|n| !n.is_empty()).unwrap_or_else(|| s(&v, "/username")))
}

/// Azure DevOps PATs go as Basic with an empty user.
pub fn azure_auth(token: &str) -> String {
    format!("Basic {}", base64(&format!(":{}", token.trim())))
}

pub fn azure_verify(http: &dyn Http, conn: &Connection, token: &str) -> Result<String> {
    if let Some(base) = super::normalize_url(&conn.url) {
        let v: Value = json(&send(http, &Request::get(format!("{base}/_apis/connectionData")).header("Authorization", azure_auth(token)))?)?;
        return Ok(s(&v, "/authenticatedUser/providerDisplayName"));
    }
    let v: Value = json(&send(http, &Request::get("https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1").header("Authorization", azure_auth(token)))?)?;
    Ok(s(&v, "/displayName"))
}

pub fn gitea_verify(http: &dyn Http, conn: &Connection, token: &str) -> Result<String> {
    let base = super::normalize_url(&conn.url).ok_or_else(|| Error::Api(crate::i18n::t("integrations.bad_url")))?;
    let v: Value = json(&send(http, &Request::get(format!("{}/user", gitea_api(&base))).header("Authorization", format!("token {}", token.trim())))?)?;
    Ok(Some(s(&v, "/full_name")).filter(|n| !n.is_empty()).unwrap_or_else(|| s(&v, "/login")))
}

/// `https://gitea.x` → `https://gitea.x/api/v1`.
pub fn gitea_api(base: &str) -> String {
    let b = base.trim_end_matches('/');
    if b.to_ascii_lowercase().ends_with("/api/v1") { b.to_string() } else { format!("{b}/api/v1") }
}

// ---- the client -------------------------------------------------------------------------

/// `glab api` (GitLab is read through `glab`), never prompting; with
/// `tail`, only the answer's last `tail` bytes are kept.
fn glab(cwd: &Path, host: &str, method: &str, path: &str, fields: &[(&str, &str)], tail: Option<usize>) -> Result<String> {
    if crate::process::which("glab").is_none() {
        return Err(Error::Tool(crate::i18n::t("integrations.glab_missing")));
    }
    let mut args: Vec<String> = vec!["api".into(), "--hostname".into(), host.into(), "-X".into(), method.into(), path.trim_start_matches('/').to_string()];
    for (k, v) in fields {
        args.push("-f".into());
        args.push(format!("{k}={v}"));
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let env = [("GLAB_NO_PROMPT", "1"), ("NO_COLOR", "1"), ("GLAB_CHECK_UPDATE", "false")];
    let ran = match tail {
        Some(keep) => crate::process::run_limited_tail("glab", &refs, cwd, &env, super::LIMIT, keep),
        None => crate::process::run_limited("glab", &refs, cwd, &env, super::LIMIT),
    };
    ran.map_err(|e| match e {
        crate::process::RunError::TimedOut => Error::Network("timed out".into()),
        crate::process::RunError::NotStarted(m) => Error::Tool(m),
        crate::process::RunError::NotTrusted(e) => Error::Tool(e.to_string()),
        crate::process::RunError::Failed { stderr, .. } => {
            let l = stderr.to_ascii_lowercase();
            let line = crate::session::clip(stderr.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim(), 160);
            if l.contains("401") || l.contains("unauthorized") || l.contains("not logged") || l.contains("glab auth login") {
                Error::Unauthorized(line)
            } else if l.contains("404") {
                Error::NotFound
            } else {
                Error::Api(line)
            }
        }
    })
}

/// How requests to a forge authenticate.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Access {
    /// Public reads only (Gitea without a token).
    Anonymous,
    /// A header with the saved token.
    Header(String, String),
    /// GitLab through `glab` in this folder.
    Glab(PathBuf),
}

/// Reads and writes for one repository.
pub struct Client<'a> {
    pub repo: Repo,
    http: &'a dyn Http,
    access: Access,
}

/// The host a connection's token belongs to: its URL's host, or the
/// provider's cloud host when it has no URL. Gitea has no cloud: `None`.
pub fn connection_host(conn: &Connection) -> Option<String> {
    let h = super::host_of(&conn.url);
    let h = h.split(':').next().unwrap_or("").to_string();
    if !h.is_empty() {
        return Some(h);
    }
    match conn.provider? {
        Provider::GitLab => Some("gitlab.com".into()),
        Provider::Bitbucket => Some("bitbucket.org".into()),
        Provider::AzureDevOps => Some("dev.azure.com".into()),
        _ => None,
    }
}

/// The access for a repository from saved credentials: a token saved for
/// exactly its host (a connection without a URL stands for the provider's
/// cloud host), else `glab` for GitLab (glab keeps its own per-host
/// tokens), else anonymous for Gitea; `NotConnected` otherwise. A token is
/// never sent to a host other than its connection's.
pub fn access_for(repo: &Repo, creds: &[Credential], cwd: &Path) -> Result<Access> {
    let p = repo.forge.provider().ok_or(Error::NotConnected)?;
    let host = repo.host.split(':').next().unwrap_or("").to_ascii_lowercase();
    let matching = creds.iter().filter(|c| c.conn.provider == Some(p)).find(|c| connection_host(&c.conn).is_some_and(|h| h == host));
    match (repo.forge, matching) {
        (Forge::GitLab, Some(c)) if c.conn.auth == Auth::Cli => Ok(Access::Glab(cwd.to_path_buf())),
        (Forge::GitLab, Some(c)) => Ok(Access::Header("PRIVATE-TOKEN".into(), c.secret.trim().to_string())),
        (Forge::GitLab, None) if crate::process::which("glab").is_some() => Ok(Access::Glab(cwd.to_path_buf())),
        (Forge::Bitbucket, Some(c)) => Ok(Access::Header("Authorization".into(), bitbucket_auth(&c.conn.email, &c.secret))),
        (Forge::AzureDevOps, Some(c)) => Ok(Access::Header("Authorization".into(), azure_auth(&c.secret))),
        (Forge::Gitea, Some(c)) => Ok(Access::Header("Authorization".into(), format!("token {}", c.secret.trim()))),
        (Forge::Gitea, None) => Ok(Access::Anonymous),
        _ => Err(Error::NotConnected),
    }
}

/// The client for a checkout's forge from the saved credentials.
pub fn client_for<'a>(http: &'a dyn Http, store: &dyn SecretStore, repo: &Repo, cwd: &Path) -> Result<Client<'a>> {
    let creds = repo.forge.provider().map(|p| super::credentials(store, p)).unwrap_or_default();
    Ok(Client::new(http, repo.clone(), access_for(repo, &creds, cwd)?))
}

impl<'a> Client<'a> {
    pub fn new(http: &'a dyn Http, repo: Repo, access: Access) -> Self {
        Client { repo, http, access }
    }

    fn base(&self) -> String {
        match self.repo.forge {
            Forge::GitLab => format!("{}/api/v4/projects/{}", self.repo.web, encode(&self.repo.path)),
            Forge::Bitbucket => format!("https://api.bitbucket.org/2.0/repositories/{}", self.repo.path),
            Forge::AzureDevOps => {
                let (_, project, repo) = self.repo.azure().unwrap_or_default();
                format!("{}/{}/_apis/git/repositories/{}", self.repo.web, encode(&project), encode(&repo))
            }
            Forge::Gitea => format!("{}/repos/{}", gitea_api(&self.repo.web), self.repo.path),
            Forge::GitHub => String::new(),
        }
    }

    /// Call a path under the repository's API base.
    fn call(&self, method: &'static str, path: &str, body: Option<Value>) -> Result<String> {
        self.call_tail(method, path, body, None)
    }

    /// [`Self::call`], keeping only the answer's last `tail` bytes when given.
    fn call_tail(&self, method: &'static str, path: &str, body: Option<Value>, tail: Option<usize>) -> Result<String> {
        if let Access::Glab(cwd) = &self.access {
            let full = format!("projects/{}{path}", encode(&self.repo.path));
            let fields: Vec<(String, String)> = body.as_ref().and_then(|b| b.as_object()).map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))).collect()).unwrap_or_default();
            let refs: Vec<(&str, &str)> = fields.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
            return glab(cwd, &self.repo.host, method, &full, &refs, tail);
        }
        let mut url = format!("{}{path}", self.base());
        if self.repo.forge == Forge::AzureDevOps {
            url.push_str(if url.contains('?') { "&api-version=7.1" } else { "?api-version=7.1" });
        }
        let mut req = match (method, body) {
            ("GET", _) | (_, None) => Request { method, url, ..Default::default() },
            (_, Some(b)) => Request { method, ..Request::post(url, b.to_string()) },
        }
        .header("Accept", "application/json");
        if let Access::Header(k, v) = &self.access {
            req = req.header(k, v);
        }
        req.tail = tail;
        send(self.http, &req)
    }

    fn get(&self, path: &str) -> Result<Value> {
        json(&self.call("GET", path, None)?)
    }

    /// Open pull / merge requests, most recently updated first.
    pub fn reviews(&self) -> Result<Vec<Review>> {
        Ok(match self.repo.forge {
            Forge::GitLab => arr(&self.get("/merge_requests?state=opened&order_by=updated_at&per_page=30")?).iter().map(gitlab_review).collect(),
            Forge::Bitbucket => arr(&self.get("/pullrequests?state=OPEN&pagelen=30")?).iter().map(bitbucket_review).collect(),
            Forge::AzureDevOps => arr(&self.get("/pullrequests?searchCriteria.status=active&$top=30")?).iter().map(|v| azure_review(v, &self.repo)).collect(),
            Forge::Gitea => arr(&self.get("/pulls?state=open&sort=recentupdate&limit=30")?).iter().map(gitea_review).collect(),
            Forge::GitHub => vec![],
        })
    }

    /// One review with its checks and discussion.
    pub fn review(&self, number: u64) -> Result<ReviewDetail> {
        match self.repo.forge {
            Forge::GitLab => {
                let v = self.get(&format!("/merge_requests/{number}"))?;
                let notes = self.get(&format!("/merge_requests/{number}/notes?sort=asc&order_by=created_at&per_page=50")).map(|n| gitlab_notes(&n)).unwrap_or_default();
                let checks = match n(&v, "/head_pipeline/id") {
                    0 => vec![],
                    id => self.jobs(id).unwrap_or_default(),
                };
                Ok(ReviewDetail { review: gitlab_review(&v), body: s(&v, "/description"), checks, notes })
            }
            Forge::Bitbucket => {
                let v = self.get(&format!("/pullrequests/{number}"))?;
                let checks = self.get(&format!("/pullrequests/{number}/statuses")).map(|c| bitbucket_checks(&c)).unwrap_or_default();
                let notes = self.get(&format!("/pullrequests/{number}/comments?pagelen=50")).map(|c| bitbucket_notes(&c)).unwrap_or_default();
                Ok(ReviewDetail { review: bitbucket_review(&v), body: s(&v, "/description"), checks, notes })
            }
            Forge::AzureDevOps => {
                let v = self.get(&format!("/pullrequests/{number}"))?;
                let checks = self.get(&format!("/pullrequests/{number}/statuses")).map(|c| azure_checks(&c)).unwrap_or_default();
                let notes = self.get(&format!("/pullrequests/{number}/threads")).map(|c| azure_notes(&c)).unwrap_or_default();
                Ok(ReviewDetail { review: azure_review(&v, &self.repo), body: s(&v, "/description"), checks, notes })
            }
            Forge::Gitea => {
                let v = self.get(&format!("/pulls/{number}"))?;
                let sha = s(&v, "/head/sha");
                let checks = if sha.is_empty() { vec![] } else { self.get(&format!("/commits/{sha}/status")).map(|c| gitea_checks(&c)).unwrap_or_default() };
                let notes = self.get(&format!("/issues/{number}/comments")).map(|c| gitea_notes(&c)).unwrap_or_default();
                Ok(ReviewDetail { review: gitea_review(&v), body: s(&v, "/body"), checks, notes })
            }
            Forge::GitHub => Err(Error::NotFound),
        }
    }

    /// GitLab issues: open ones, or the ones assigned to me.
    pub fn issues(&self, mine: bool) -> Result<Vec<Issue>> {
        if self.repo.forge != Forge::GitLab {
            return Ok(vec![]);
        }
        let scope = if mine { "&scope=assigned_to_me" } else { "" };
        Ok(arr(&self.get(&format!("/issues?state=opened&order_by=updated_at&per_page=30{scope}"))?).iter().map(gitlab_issue).collect())
    }

    pub fn issue(&self, number: u64) -> Result<IssueDetail> {
        let v = self.get(&format!("/issues/{number}"))?;
        let notes = self.get(&format!("/issues/{number}/notes?sort=asc&order_by=created_at&per_page=50")).map(|n| gitlab_notes(&n)).unwrap_or_default();
        Ok(IssueDetail { issue: gitlab_issue(&v), body: s(&v, "/description"), notes })
    }

    /// GitLab pipelines, newest first.
    pub fn pipelines(&self) -> Result<Vec<Pipeline>> {
        if self.repo.forge != Forge::GitLab {
            return Ok(vec![]);
        }
        Ok(arr(&self.get("/pipelines?per_page=20&order_by=id&sort=desc")?).iter().map(gitlab_pipeline).collect())
    }

    /// A pipeline's jobs, with bridge (child / downstream) jobs.
    pub fn jobs(&self, pipeline: u64) -> Result<Vec<Check>> {
        let jobs = self.get(&format!("/pipelines/{pipeline}/jobs?per_page=100"))?;
        let bridges = self.get(&format!("/pipelines/{pipeline}/bridges?per_page=100")).unwrap_or(json!([]));
        Ok(gitlab_jobs(&jobs, &bridges))
    }

    /// A job's log (its last 400 lines). Only the log's end is read: a
    /// long one is bigger than any JSON answer may be.
    pub fn job_trace(&self, job: u64) -> Result<String> {
        let text = self.call_tail("GET", &format!("/jobs/{job}/trace"), None, Some(512 * 1024))?;
        let lines: Vec<&str> = text.lines().collect();
        Ok(lines[lines.len().saturating_sub(400)..].join("\n"))
    }

    /// Comment on a GitLab issue.
    pub fn comment_issue(&self, number: u64, body: &str) -> Result<()> {
        self.call("POST", &format!("/issues/{number}/notes"), Some(json!({ "body": body }))).map(|_| ())
    }

    /// Comment on a review.
    pub fn comment_review(&self, number: u64, body: &str) -> Result<()> {
        let (path, payload) = match self.repo.forge {
            Forge::GitLab => (format!("/merge_requests/{number}/notes"), json!({ "body": body })),
            Forge::Bitbucket => (format!("/pullrequests/{number}/comments"), json!({ "content": { "raw": body } })),
            Forge::AzureDevOps => (format!("/pullrequests/{number}/threads"), json!({ "comments": [{ "parentCommentId": 0, "content": body, "commentType": 1 }], "status": 1 })),
            Forge::Gitea => (format!("/issues/{number}/comments"), json!({ "body": body })),
            Forge::GitHub => return Err(Error::NotFound),
        };
        self.call("POST", &path, Some(payload)).map(|_| ())
    }

    /// GitLab Draft → Ready: the title loses its `Draft:` / `WIP:` prefix
    /// (`merge-request-ready`).
    pub fn mark_ready(&self, number: u64, title: &str) -> Result<()> {
        self.call("PUT", &format!("/merge_requests/{number}"), Some(json!({ "title": ready_title(title) }))).map(|_| ())
    }

    /// Close (or reopen) a GitLab merge request.
    pub fn set_review_open(&self, number: u64, open: bool) -> Result<()> {
        self.call("PUT", &format!("/merge_requests/{number}"), Some(json!({ "state_event": if open { "reopen" } else { "close" } }))).map(|_| ())
    }
}

/// A title without its draft marker (`Draft:`, `[Draft]`, `(Draft)`, `WIP:`).
pub fn ready_title(title: &str) -> String {
    let mut t = title.trim();
    loop {
        let lower = t.to_ascii_lowercase();
        let cut = ["draft:", "[draft]", "(draft)", "wip:", "[wip]"].iter().find(|p| lower.starts_with(*p)).map(|p| p.len());
        match cut {
            Some(n) => t = t[n..].trim_start(),
            None => return t.to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::integrations::Recorded;

    fn none() -> KnownHosts {
        KnownHosts::default()
    }

    #[test]
    fn remotes_name_their_forge() {
        let r = parse_remote("git@github.com:acme/shop.git", &none()).unwrap();
        assert_eq!((r.forge, r.path.as_str(), r.web.as_str()), (Forge::GitHub, "acme/shop", "https://github.com"));
        let r = parse_remote("https://gitlab.com/acme/platform/api.git", &none()).unwrap();
        assert_eq!((r.forge, r.path.as_str()), (Forge::GitLab, "acme/platform/api"));
        let self_hosted = KnownHosts { gitlab: vec!["gitlab.example.com".into()], ..Default::default() };
        let r = parse_remote("ssh://git@gitlab.example.com:2222/team/app.git", &self_hosted).unwrap();
        assert_eq!((r.forge, r.host.as_str(), r.web.as_str()), (Forge::GitLab, "gitlab.example.com", "https://gitlab.example.com"));
        let r = parse_remote("https://ann@bitbucket.org/acme/shop.git", &none()).unwrap();
        assert_eq!((r.forge, r.path.as_str()), (Forge::Bitbucket, "acme/shop"));
        let r = parse_remote("https://acme@dev.azure.com/acme/Shop%20Web/_git/shop-api", &none()).unwrap();
        assert_eq!((r.forge, r.web.as_str(), r.path.as_str()), (Forge::AzureDevOps, "https://dev.azure.com/acme", "Shop Web/shop-api"));
        assert_eq!(r.azure(), Some(("acme".into(), "Shop Web".into(), "shop-api".into())));
        assert_eq!(r.url(), "https://dev.azure.com/acme/Shop%20Web/_git/shop-api");
        let r = parse_remote("git@ssh.dev.azure.com:v3/acme/Shop/shop-api", &none()).unwrap();
        assert_eq!((r.forge, r.path.as_str()), (Forge::AzureDevOps, "Shop/shop-api"));
        let r = parse_remote("https://acme.visualstudio.com/DefaultCollection/Shop/_git/api", &none()).unwrap();
        assert_eq!((r.web.as_str(), r.path.as_str()), ("https://dev.azure.com/acme", "Shop/api"));
        // Cloud clone URLs omit the project when it is named like the repository.
        let r = parse_remote("https://dev.azure.com/acme/_git/tools", &none()).unwrap();
        assert_eq!(r.path, "tools/tools");
        let r = parse_remote("https://codeberg.org/ann/notes.git", &none()).unwrap();
        assert_eq!((r.forge, r.path.as_str()), (Forge::Gitea, "ann/notes"));
        // Self-hosted hosts come from Settings → Integrations.
        assert_eq!(parse_remote("git@git.acme.io:team/app.git", &none()), None);
        let known = KnownHosts { gitea: vec!["git.acme.io:3000".into()], ..Default::default() };
        let r = parse_remote("git@git.acme.io:team/app.git", &known).unwrap();
        assert_eq!((r.forge, r.web.as_str()), (Forge::Gitea, "https://git.acme.io:3000"));
        let known = KnownHosts { gitlab: vec!["code.acme.io".into()], ..Default::default() };
        assert_eq!(parse_remote("https://code.acme.io/a/b/c", &known).unwrap().forge, Forge::GitLab);
        assert_eq!(parse_remote("/srv/git/repo.git", &none()), None);
        assert_eq!(parse_remote("C:/repos/x", &none()), None);
    }

    const GL_MRS: &str = r#"[{"iid":7,"title":"Draft: Add checkout","state":"opened","draft":true,"author":{"username":"ann"},"source_branch":"checkout","target_branch":"main","web_url":"https://gitlab.com/acme/shop/-/merge_requests/7","updated_at":"2026-12-01T10:00:00Z"},
      {"iid":6,"title":"Fix cart","state":"merged","draft":false,"author":{"username":"bo"},"source_branch":"cart","target_branch":"main","web_url":"u6","updated_at":"2026-11-30T10:00:00Z"}]"#;

    #[test]
    fn gitlab_merge_requests_issues_and_pipelines() {
        let repo = parse_remote("git@gitlab.com:acme/shop.git", &none()).unwrap();
        let http = Recorded::new()
            .on("/merge_requests?state=opened", 200, GL_MRS)
            .on("/merge_requests/7/notes", 200, r#"[{"body":"added 1 commit","system":true,"author":{"username":"ann"},"created_at":"1"},{"body":"LGTM","system":false,"author":{"username":"bo"},"created_at":"2"}]"#)
            .on("/merge_requests/7", 200, r#"{"iid":7,"title":"Draft: Add checkout","state":"opened","draft":true,"author":{"username":"ann"},"description":"Adds it","head_pipeline":{"id":99,"status":"failed"}}"#)
            .on("/pipelines/99/jobs", 200, r#"[{"id":12,"name":"test","stage":"test","status":"failed","web_url":"j12"},{"id":11,"name":"build","stage":"build","status":"success","web_url":"j11"}]"#)
            .on("/pipelines/99/bridges", 200, r#"[{"id":13,"name":"deploy-child","stage":"deploy","status":"success","downstream_pipeline":{"id":100,"status":"running","web_url":"p100"}}]"#)
            .on("/issues?state=opened", 200, r#"[{"iid":3,"title":"Crash","state":"opened","author":{"username":"cy"},"labels":["bug"],"assignees":[{"username":"ann"}],"web_url":"i3","updated_at":"t"}]"#)
            .on("/pipelines?per_page", 200, r#"[{"id":99,"status":"failed","ref":"checkout","sha":"abc","source":"merge_request_event","web_url":"p99","updated_at":"t"}]"#);
        let c = Client::new(&http, repo, Access::Header("PRIVATE-TOKEN".into(), "glpat".into()));
        let mrs = c.reviews().unwrap();
        assert_eq!((mrs[0].number, mrs[0].state, mrs[0].source.as_str()), (7, ReviewState::Draft, "checkout"));
        assert_eq!(mrs[1].state, ReviewState::Merged);
        let d = c.review(7).unwrap();
        assert_eq!(d.body, "Adds it");
        assert_eq!(d.notes, vec![Note { author: "bo".into(), body: "LGTM".into(), created: "2".into() }]);
        assert_eq!(d.checks.iter().map(|c| (c.name.as_str(), c.state, c.bridge)).collect::<Vec<_>>(), [("build", CheckState::Pass, false), ("test", CheckState::Fail, false), ("deploy-child", CheckState::Pending, true)]);
        assert_eq!(d.checks[2].url, "p100");
        let issues = c.issues(true).unwrap();
        assert_eq!((issues[0].number, issues[0].open, issues[0].assignees.clone()), (3, true, vec!["ann".to_string()]));
        assert_eq!(c.pipelines().unwrap()[0].state, CheckState::Fail);
        let sent = http.requests();
        assert!(sent[0].url.starts_with("https://gitlab.com/api/v4/projects/acme%2Fshop/merge_requests"));
        assert_eq!(sent[0].header_value("PRIVATE-TOKEN"), Some("glpat"));
        assert!(sent.iter().any(|r| r.url.contains("scope=assigned_to_me")));
    }

    #[test]
    fn bitbucket_azure_and_gitea_pull_requests() {
        let bb = parse_remote("git@bitbucket.org:acme/shop.git", &none()).unwrap();
        let http = Recorded::new()
            .on("/pullrequests?state=OPEN", 200, r#"{"values":[{"id":4,"title":"Add search","state":"OPEN","author":{"display_name":"Ann"},"source":{"branch":{"name":"search"}},"destination":{"branch":{"name":"main"}},"links":{"html":{"href":"https://bitbucket.org/acme/shop/pull-requests/4"}},"updated_on":"t"}]}"#)
            .on("/pullrequests/4/statuses", 200, r#"{"values":[{"key":"ci","name":"Pipeline #8","state":"FAILED","url":"b8"}]}"#)
            .on("/pullrequests/4/comments", 200, r#"{"values":[{"content":{"raw":"Nice"},"user":{"display_name":"Bo"},"created_on":"t1","deleted":false}]}"#)
            .on("/pullrequests/4", 200, r#"{"id":4,"title":"Add search","state":"OPEN","description":"Search box"}"#);
        let c = Client::new(&http, bb, Access::Header("Authorization".into(), bitbucket_auth("a@b.c", "t")));
        let list = c.reviews().unwrap();
        assert_eq!((list[0].number, list[0].source.as_str(), list[0].url.as_str()), (4, "search", "https://bitbucket.org/acme/shop/pull-requests/4"));
        let d = c.review(4).unwrap();
        assert_eq!((d.checks[0].name.as_str(), d.checks[0].state), ("Pipeline #8", CheckState::Fail));
        assert_eq!(d.notes[0].body, "Nice");
        assert!(http.requests()[0].url.starts_with("https://api.bitbucket.org/2.0/repositories/acme/shop/pullrequests"));

        let az = parse_remote("https://dev.azure.com/acme/Shop/_git/api", &none()).unwrap();
        let http = Recorded::new().on("/pullrequests?searchCriteria.status=active", 200, r#"{"value":[{"pullRequestId":21,"title":"Retry","status":"active","isDraft":true,"createdBy":{"displayName":"Ann"},"sourceRefName":"refs/heads/retry","targetRefName":"refs/heads/main","creationDate":"t"}],"count":1}"#);
        let c = Client::new(&http, az, Access::Header("Authorization".into(), azure_auth("pat")));
        let list = c.reviews().unwrap();
        assert_eq!((list[0].number, list[0].state, list[0].source.as_str()), (21, ReviewState::Draft, "retry"));
        assert_eq!(list[0].url, "https://dev.azure.com/acme/Shop/_git/api/pullrequest/21");
        let sent = &http.requests()[0];
        assert!(sent.url.ends_with("&api-version=7.1"));
        assert_eq!(sent.header_value("Authorization"), Some(format!("Basic {}", base64(":pat")).as_str()));
        assert_eq!(azure_notes(&json!({"value":[{"comments":[{"content":"Policy","commentType":"system","publishedDate":"1"},{"content":"Why?","commentType":"text","author":{"displayName":"Bo"},"publishedDate":"2"}]}]})).len(), 1);

        let gt = parse_remote("https://codeberg.org/ann/notes.git", &none()).unwrap();
        let http = Recorded::new().on("/pulls?state=open", 200, r#"[{"number":5,"title":"WIP: sync","state":"open","merged":false,"user":{"login":"ann"},"head":{"ref":"sync","sha":"s1"},"base":{"ref":"main"},"html_url":"https://codeberg.org/ann/notes/pulls/5","updated_at":"t"}]"#);
        let c = Client::new(&http, gt, Access::Anonymous);
        let list = c.reviews().unwrap();
        assert_eq!((list[0].number, list[0].state), (5, ReviewState::Draft));
        assert!(http.requests()[0].url.starts_with("https://codeberg.org/api/v1/repos/ann/notes/pulls"));
        assert_eq!(http.requests()[0].header_value("Authorization"), None);
        assert_eq!(gitea_checks(&json!({"state":"failure","statuses":[{"context":"ci/woodpecker","status":"failure","target_url":"w"}]}))[0].state, CheckState::Fail);
    }

    #[test]
    fn credentials_pick_the_access() {
        let gl = parse_remote("git@gitlab.example.com:t/app.git", &KnownHosts { gitlab: vec!["gitlab.example.com".into()], ..Default::default() }).unwrap();
        let cred = |p, url: &str, auth, secret: &str| Credential { conn: Connection { provider: Some(p), url: url.into(), auth, ..Default::default() }, secret: secret.into() };
        let creds = [cred(Provider::GitLab, "https://gitlab.com", Auth::Token, "a"), cred(Provider::GitLab, "https://gitlab.example.com", Auth::Token, "b")];
        assert_eq!(access_for(&gl, &creds, Path::new(".")).unwrap(), Access::Header("PRIVATE-TOKEN".into(), "b".into()));
        let gt = parse_remote("https://codeberg.org/a/b", &none()).unwrap();
        assert_eq!(access_for(&gt, &[], Path::new(".")).unwrap(), Access::Anonymous);
        let bb = parse_remote("git@bitbucket.org:a/b.git", &none()).unwrap();
        assert_eq!(access_for(&bb, &[], Path::new(".")), Err(Error::NotConnected));
        let creds = [Credential { conn: Connection { provider: Some(Provider::Bitbucket), email: "a@b.c".into(), auth: Auth::Basic, ..Default::default() }, secret: "t".into() }];
        assert_eq!(access_for(&bb, &creds, Path::new(".")).unwrap(), Access::Header("Authorization".into(), format!("Basic {}", base64("a@b.c:t"))));
    }

    /// A token only ever goes to its connection's exact host.
    #[test]
    fn tokens_never_reach_other_hosts() {
        // Look-alike hosts are not forges unless connected.
        assert_eq!(parse_remote("git@evil-gitlab.example.com:a/b.git", &none()), None);
        assert_eq!(parse_remote("https://gitea.evil.io/a/b", &none()), None);
        let cred = |p, url: &str, secret: &str| Credential { conn: Connection { provider: Some(p), url: url.into(), ..Default::default() }, secret: secret.into() };
        let leaked = |a: &Result<Access>| matches!(a, Ok(Access::Header(..)));
        // A cloud (URL-less) GitLab token stays on gitlab.com.
        let evil = Repo { forge: Forge::GitLab, host: "evil-gitlab.example.com".into(), web: "https://evil-gitlab.example.com".into(), path: "a/b".into() };
        let cloud = [cred(Provider::GitLab, "", "secret")];
        assert!(!leaked(&access_for(&evil, &cloud, Path::new("."))));
        let real = Repo { host: "gitlab.com".into(), web: "https://gitlab.com".into(), ..evil.clone() };
        assert!(leaked(&access_for(&real, &cloud, Path::new("."))));
        // A self-hosted connection matches only its exact host.
        let own = [cred(Provider::GitLab, "https://gitlab.example.com", "s")];
        let near = Repo { host: "gitlab.example.com.evil.io".into(), ..evil.clone() };
        assert!(!leaked(&access_for(&near, &own, Path::new("."))));
        assert!(!leaked(&access_for(&real, &own, Path::new("."))));
        let exact = Repo { host: "gitlab.example.com".into(), ..evil.clone() };
        assert!(leaked(&access_for(&exact, &own, Path::new("."))));
        // Bitbucket and Azure tokens only for their clouds; Gitea only for its host.
        let bb = Repo { forge: Forge::Bitbucket, host: "bitbucket.evil.io".into(), web: String::new(), path: "a/b".into() };
        assert!(!leaked(&access_for(&bb, &[cred(Provider::Bitbucket, "", "t")], Path::new("."))));
        let az = Repo { forge: Forge::AzureDevOps, host: "dev.azure.com.evil.io".into(), web: String::new(), path: "a/b".into() };
        assert!(!leaked(&access_for(&az, &[cred(Provider::AzureDevOps, "", "t")], Path::new("."))));
        let gt = Repo { forge: Forge::Gitea, host: "other.io".into(), web: String::new(), path: "a/b".into() };
        assert_eq!(access_for(&gt, &[cred(Provider::Gitea, "https://git.acme.io", "t")], Path::new(".")).unwrap(), Access::Anonymous);
    }

    #[test]
    fn verification_and_ready_titles() {
        let http = Recorded::new().on("/api/v4/user", 200, r#"{"id":1,"username":"ann","name":"Ann"}"#).on("/2.0/user", 200, r#"{"display_name":"Ann Lee","username":"ann"}"#).on("/api/v1/user", 200, r#"{"login":"ann","full_name":""}"#);
        let conn = |p, url: &str| Connection { provider: Some(p), url: url.into(), ..Default::default() };
        assert_eq!(gitlab_verify(&http, &conn(Provider::GitLab, ""), "t").unwrap(), "ann");
        assert_eq!(http.requests()[0].url, "https://gitlab.com/api/v4/user");
        assert_eq!(bitbucket_verify(&http, &conn(Provider::Bitbucket, ""), "t").unwrap(), "Ann Lee");
        assert_eq!(gitea_verify(&http, &conn(Provider::Gitea, "https://git.acme.io"), "t").unwrap(), "ann");
        assert_eq!(gitea_api("https://x/api/v1/"), "https://x/api/v1");
        assert_eq!(ready_title("Draft: [WIP] Add it"), "Add it");
        assert_eq!(ready_title("Add it"), "Add it");
        assert_eq!(CheckState::parse("SUCCESSFUL"), CheckState::Pass);
        assert_eq!(CheckState::parse("running"), CheckState::Pending);
    }
}
