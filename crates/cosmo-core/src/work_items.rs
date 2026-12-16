//! Work linked to a workspace ("Linked work"): pull/merge requests shown
//! under **Reviews**, issues and tickets under **Issues & tasks**, each
//! stored by URL with its native key (`owner/repo#12`, `group/proj!7`,
//! `ENG-42`). Also the *issue command*: the prompt template a task gets
//! when it starts from a linked issue.
//!
//! Links are kept per workspace in `.cosmo/worktrees/references.json`
//! (outside git), keyed by [`crate::worktree_meta::key`].

use crate::store::Store;
use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

const LINKS_FILE: &str = "worktrees/references.json";

/// The section a link is listed in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Group {
    /// Pull and merge requests.
    Review,
    /// Issues and tickets.
    Issue,
}

/// The service a link belongs to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    GitHub,
    GitLab,
    Linear,
    Jira,
    Other,
}

/// One linked item.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reference {
    pub url: String,
    pub source: Source,
    pub group: Group,
    /// The service's own name for it; empty for unknown services.
    pub key: String,
}

/// An http(s) URL taken apart.
struct Url<'a> {
    host: String,
    segments: Vec<&'a str>,
    query: &'a str,
}

impl<'a> Url<'a> {
    fn split(url: &'a str) -> Option<Url<'a>> {
        let rest = ["https://", "http://"].iter().find_map(|p| url.strip_prefix(p))?;
        let (host, tail) = rest.split_once('/').unwrap_or((rest, ""));
        if host.is_empty() || host.contains(char::is_whitespace) {
            return None;
        }
        let (path, query) = match tail.find(['?', '#']) {
            Some(i) => (&tail[..i], &tail[i + 1..]),
            None => (tail, ""),
        };
        Some(Url { host: host.to_ascii_lowercase(), segments: path.split('/').filter(|s| !s.is_empty()).collect(), query })
    }

    /// The segment after the first `word` segment.
    fn after(&self, word: &str) -> Option<&'a str> {
        let at = self.segments.iter().position(|s| *s == word)?;
        self.segments.get(at + 1).copied()
    }
}

fn is_number(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

type Recognised = (Source, Group, String);

/// `owner/repo/pull/N` and `owner/repo/issues/N` (GitHub and its
/// Enterprise hosts).
fn forge_item(u: &Url) -> Option<Recognised> {
    let [owner, repo, kind, n, ..] = u.segments[..] else { return None };
    if u.segments.contains(&"-") || !is_number(n) {
        return None;
    }
    let group = match kind {
        "pull" => Group::Review,
        "issues" => Group::Issue,
        _ => return None,
    };
    let source = if u.host.contains("gitlab") { Source::GitLab } else { Source::GitHub };
    Some((source, group, format!("{owner}/{repo}#{n}")))
}

/// `group/…/project/-/merge_requests/N`, `…/-/issues/N`, `…/-/work_items/N`.
fn gitlab_item(u: &Url) -> Option<Recognised> {
    let dash = u.segments.iter().position(|s| *s == "-")?;
    let (kind, n) = (*u.segments.get(dash + 1)?, *u.segments.get(dash + 2)?);
    if !is_number(n) {
        return None;
    }
    let project = u.segments[..dash].join("/");
    match kind {
        "merge_requests" => Some((Source::GitLab, Group::Review, format!("{project}!{n}"))),
        "issues" | "work_items" => Some((Source::GitLab, Group::Issue, format!("{project}#{n}"))),
        _ => None,
    }
}

/// `linear.app/<team>/issue/<KEY>/<slug>`.
fn linear_item(u: &Url) -> Option<Recognised> {
    if !u.host.ends_with("linear.app") {
        return None;
    }
    Some((Source::Linear, Group::Issue, u.after("issue")?.to_ascii_uppercase()))
}

/// `…/browse/<KEY>` or a board URL with `selectedIssue=<KEY>`.
fn jira_item(u: &Url) -> Option<Recognised> {
    let key = u.after("browse").or_else(|| u.query.split('&').find_map(|p| p.strip_prefix("selectedIssue=")).filter(|k| !k.is_empty()))?;
    Some((Source::Jira, Group::Issue, key.to_ascii_uppercase()))
}

/// Recognise a full http(s) URL; any such URL is accepted (unknown
/// services as [`Source::Other`]).
pub fn parse(url: &str) -> Option<Reference> {
    let url = url.trim();
    let parts = Url::split(url)?;
    let recognisers: [fn(&Url) -> Option<Recognised>; 4] = [forge_item, gitlab_item, linear_item, jira_item];
    let (source, group, key) = recognisers.iter().find_map(|r| r(&parts)).unwrap_or((Source::Other, Group::Issue, String::new()));
    Some(Reference { url: url.to_string(), source, group, key })
}

/// The stored links of every workspace.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct LinkBook {
    worktrees: BTreeMap<String, Vec<Reference>>,
}

impl LinkBook {
    fn open(store: &Store) -> LinkBook {
        store.read_json(LINKS_FILE)
    }

    fn save(&self, store: &Store) -> Result<()> {
        store.write_json(LINKS_FILE, self)
    }
}

/// The links of the workspace at `path`, oldest first.
pub fn list(store: &Store, path: &Path) -> Vec<Reference> {
    LinkBook::open(store).worktrees.remove(&crate::worktree_meta::key(path)).unwrap_or_default()
}

/// Every workspace's links, by [`crate::worktree_meta::key`] (one read of
/// the file for a whole list, where [`list`] reads it for one).
pub fn all(store: &Store) -> BTreeMap<String, Vec<Reference>> {
    LinkBook::open(store).worktrees
}

/// Link full URLs to a workspace. Returns how many were not linked yet.
pub fn add(store: &Store, path: &Path, urls: &[String]) -> Result<usize> {
    let refs = urls.iter().map(|u| parse(u).ok_or_else(|| anyhow::anyhow!("{u} is not a full URL"))).collect::<Result<Vec<_>>>()?;
    let mut book = LinkBook::open(store);
    let links = book.worktrees.entry(crate::worktree_meta::key(path)).or_default();
    let before = links.len();
    for r in refs {
        if links.iter().all(|l| l.url != r.url) {
            links.push(r);
        }
    }
    let added = links.len() - before;
    if added > 0 {
        book.save(store)?;
    }
    Ok(added)
}

/// Unlink by URL or native key. Returns how many links went away.
pub fn remove(store: &Store, path: &Path, url_or_key: &str) -> Result<usize> {
    let wanted = url_or_key.trim();
    let id = crate::worktree_meta::key(path);
    let mut book = LinkBook::open(store);
    let Some(links) = book.worktrees.get_mut(&id) else { return Ok(0) };
    let before = links.len();
    links.retain(|l| l.url != wanted && (l.key.is_empty() || l.key != wanted));
    let removed = before - links.len();
    if links.is_empty() {
        book.worktrees.remove(&id);
    }
    if removed > 0 {
        book.save(store)?;
    }
    Ok(removed)
}

/// Which workspaces link `query`: a full URL, or a native key such as
/// `ENG-42` or `owner/repo#12` (`repo#12` also matches). A bare number is
/// ambiguous and refused.
pub fn find(store: &Store, query: &str) -> Result<Vec<(String, Reference)>> {
    let q = query.trim();
    if q.chars().all(|c| c.is_ascii_digit() || c == '#') {
        bail!("give a full URL or an issue key, not a bare number");
    }
    let matches: Box<dyn Fn(&Reference) -> bool> = if Url::split(q).is_some() {
        Box::new(|r: &Reference| r.url == q)
    } else {
        let lower = q.to_ascii_lowercase();
        let tail = format!("/{lower}");
        Box::new(move |r: &Reference| {
            let key = r.key.to_ascii_lowercase();
            !key.is_empty() && (key == lower || key.ends_with(&tail))
        })
    };
    let book = LinkBook::open(store);
    Ok(book.worktrees.into_iter().flat_map(|(ws, links)| links.into_iter().map(move |l| (ws.clone(), l))).filter(|(_, l)| matches(l)).collect())
}

// ---- issue command -----------------------------------------------------------

fn nonblank(text: &str) -> Option<String> {
    (!text.trim().is_empty()).then(|| text.trim_end().to_string())
}

/// The issue command for the repository whose main checkout is `root`:
/// `.cosmo/issue-command`, else `issueCommand` in `.cosmo/worktree.json`,
/// else in `cosmo.yaml` (`cosmo.yml`).
pub fn issue_command(root: &Path) -> Option<String> {
    let read = |rel: &str| std::fs::read_to_string(root.join(rel)).ok();
    let from_override = || read(".cosmo/issue-command").as_deref().and_then(nonblank);
    let from_json = || {
        let json: serde_json::Value = serde_json::from_str(&read(".cosmo/worktree.json")?).ok()?;
        json.get("issueCommand")?.as_str().and_then(nonblank)
    };
    let from_yaml = || {
        let text = read("cosmo.yaml").or_else(|| read("cosmo.yml"))?;
        let doc = crate::yaml_lite::parse(&text).ok()?;
        doc.field("issueCommand")?.text().and_then(nonblank)
    };
    from_override().or_else(from_json).or_else(from_yaml)
}

/// Fill a template's `{{artifact_url}}` and `{{issue}}` placeholders
/// (spaces inside the braces allowed).
pub fn render_issue_command(template: &str, url: &str, number: u64) -> String {
    let number = number.to_string();
    [("artifact_url", url), ("issue", number.as_str())].iter().fold(template.to_string(), |text, (name, value)| text.replace(&format!("{{{{{name}}}}}"), value).replace(&format!("{{{{ {name} }}}}"), value))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn summary(url: &str) -> (Source, Group, String) {
        let r = parse(url).unwrap();
        (r.source, r.group, r.key)
    }

    #[test]
    fn urls_are_recognised_per_service() {
        assert_eq!(summary("https://github.com/acme/api/pull/5123"), (Source::GitHub, Group::Review, "acme/api#5123".into()));
        assert_eq!(summary("https://github.com/acme/api/issues/7?x=1"), (Source::GitHub, Group::Issue, "acme/api#7".into()));
        assert_eq!(summary("https://ghe.corp.example/acme/api/pull/3/files"), (Source::GitHub, Group::Review, "acme/api#3".into()));
        assert_eq!(summary("https://gitlab.com/g/sub/proj/-/merge_requests/9"), (Source::GitLab, Group::Review, "g/sub/proj!9".into()));
        assert_eq!(summary("https://gitlab.example/g/proj/-/work_items/4"), (Source::GitLab, Group::Issue, "g/proj#4".into()));
        assert_eq!(summary("https://linear.app/acme/issue/sta-1234/fix-login"), (Source::Linear, Group::Issue, "STA-1234".into()));
        assert_eq!(summary("https://acme.atlassian.net/browse/PROJ-5"), (Source::Jira, Group::Issue, "PROJ-5".into()));
        assert_eq!(summary("https://acme.atlassian.net/jira/software/projects/P/boards/1?selectedIssue=p-9&x=1"), (Source::Jira, Group::Issue, "P-9".into()));
        assert_eq!(summary("https://example.com/x"), (Source::Other, Group::Issue, String::new()));
        assert!(parse("STA-1234").is_none() && parse("123").is_none() && parse("https:///x").is_none());
    }

    #[test]
    fn stored_names_stay_readable() {
        let r = parse("https://github.com/a/b/pull/1").unwrap();
        let json = serde_json::to_string(&r).unwrap();
        assert!(json.contains("\"source\":\"git_hub\"") && json.contains("\"group\":\"review\""), "{json}");
    }

    #[test]
    fn add_remove_and_find() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-refs"));
        let store = Store::new(&dir);
        let wt = dir.join("wt");
        assert_eq!(add(&store, &wt, &["https://github.com/acme/api/pull/5".into(), "https://linear.app/acme/issue/STA-1/x".into()]).unwrap(), 2);
        assert_eq!(add(&store, &wt, &["https://github.com/acme/api/pull/5".into()]).unwrap(), 0, "duplicate adds are no-ops");
        assert!(add(&store, &wt, &["https://example.com/ok".into(), "#12".into()]).is_err(), "full URLs only");
        assert_eq!(list(&store, &wt).len(), 2, "a rejected batch adds nothing");
        assert_eq!(all(&store).get(&crate::worktree_meta::key(&wt)), Some(&list(&store, &wt)), "the whole book, by worktree key");
        assert_eq!(find(&store, "sta-1").unwrap().len(), 1);
        assert_eq!(find(&store, "acme/api#5").unwrap().len(), 1);
        assert_eq!(find(&store, "api#5").unwrap().len(), 1);
        assert_eq!(find(&store, "https://github.com/acme/api/pull/5").unwrap().len(), 1);
        assert!(find(&store, "5").is_err() && find(&store, "#5").is_err() && find(&store, " ").is_err(), "bare numbers are rejected");
        assert_eq!(remove(&store, &wt, "STA-1").unwrap(), 1);
        assert_eq!(remove(&store, &wt, "https://nope").unwrap(), 0);
        assert_eq!(list(&store, &wt).iter().map(|r| r.key.as_str()).collect::<Vec<_>>(), vec!["acme/api#5"]);
        assert_eq!(remove(&store, &wt, "https://github.com/acme/api/pull/5").unwrap(), 1);
        assert!(list(&store, &wt).is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn issue_command_sources_and_rendering() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-issuecmd"));
        std::fs::create_dir_all(root.join(".cosmo")).unwrap();
        assert_eq!(issue_command(&root), None);
        std::fs::write(root.join("cosmo.yaml"), "setup: make\nissueCommand: |\n  Fix {{artifact_url}}\n  Then test.\ndefaultTabs: []\n").unwrap();
        assert_eq!(issue_command(&root).as_deref(), Some("Fix {{artifact_url}}\nThen test."));
        std::fs::write(root.join("cosmo.yaml"), "issueCommand: \"a\\nb\"\n").unwrap();
        assert_eq!(issue_command(&root).as_deref(), Some("a\nb"));
        std::fs::write(root.join(".cosmo/worktree.json"), r#"{"issueCommand":"Work on #{{issue}}"}"#).unwrap();
        assert_eq!(issue_command(&root).as_deref(), Some("Work on #{{issue}}"));
        std::fs::write(root.join(".cosmo/issue-command"), "  \n").unwrap();
        assert_eq!(issue_command(&root).as_deref(), Some("Work on #{{issue}}"), "an empty override restores the shared one");
        std::fs::write(root.join(".cosmo/issue-command"), "Local {{issue}}\n").unwrap();
        assert_eq!(issue_command(&root).as_deref(), Some("Local {{issue}}"));
        assert_eq!(render_issue_command("Fix {{artifact_url}} (#{{ issue }})", "https://x/1", 1), "Fix https://x/1 (#1)");
        let _ = std::fs::remove_dir_all(root);
    }
}
