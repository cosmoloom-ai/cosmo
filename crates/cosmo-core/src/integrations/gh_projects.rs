//! GitHub Projects (v2) through `gh api graphql`: the projects of the signed-in
//! user and the ones linked to this repository, a project's cards (issues,
//! pull requests with their draft state, draft issues) grouped by its
//! Status field, and moving a card — the drop writes the Status field back
//! (`updateProjectV2ItemFieldValue`, or `clearProjectV2ItemFieldValue` for
//! "No status").
//!
//! `gh` needs the `project` scope (`gh auth refresh -s project`); without it
//! GitHub answers INSUFFICIENT_SCOPES, shown as that hint.

use crate::gh::{GhError, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub number: u64,
    pub title: String,
    pub url: String,
    pub owner: String,
    pub closed: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatusOption {
    pub id: String,
    pub name: String,
    pub color: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatusField {
    pub id: String,
    pub name: String,
    pub options: Vec<StatusOption>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum CardKind {
    #[default]
    Issue,
    PullRequest,
    DraftIssue,
    /// Something this view does not show (redacted items).
    Other,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Card {
    /// The project item id (what moves).
    pub id: String,
    pub kind: CardKind,
    pub title: String,
    pub number: u64,
    pub url: String,
    /// `owner/repo`; empty for draft issues.
    pub repo: String,
    /// `OPEN` | `CLOSED` | `MERGED`.
    pub state: String,
    pub draft_pr: bool,
    /// The Status option id; `None` for "No status".
    pub status: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Board {
    pub project: Project,
    pub field: Option<StatusField>,
    pub cards: Vec<Card>,
}

impl Board {
    /// The columns: each Status option, then "No status" (`None`).
    pub fn columns(&self) -> Vec<Option<StatusOption>> {
        let mut cols: Vec<Option<StatusOption>> = self.field.iter().flat_map(|f| f.options.iter().cloned().map(Some)).collect();
        cols.push(None);
        cols
    }

    pub fn cards_in(&self, status: Option<&str>, repo: Option<&str>) -> Vec<&Card> {
        self.cards.iter().filter(|c| c.status.as_deref() == status && repo.is_none_or(|r| c.repo == r) && c.kind != CardKind::Other).collect()
    }

    /// The repositories its cards come from (the repo filter).
    pub fn repos(&self) -> Vec<String> {
        let mut r: Vec<String> = self.cards.iter().map(|c| c.repo.clone()).filter(|r| !r.is_empty()).collect();
        r.sort();
        r.dedup();
        r
    }

    /// Move a card locally (after the write succeeded, or optimistically).
    pub fn set_status(&mut self, item: &str, status: Option<String>) {
        if let Some(c) = self.cards.iter_mut().find(|c| c.id == item) {
            c.status = status;
        }
    }
}

const PROJECT_FIELDS: &str = "id number title url closed owner { ... on User { login } ... on Organization { login } }";

fn graphql(root: &Path, query: &str, vars: &[(&str, &str)]) -> Result<Value> {
    let q = format!("query={query}");
    let mut args: Vec<String> = vec!["api".into(), "graphql".into(), "-f".into(), q];
    for (k, v) in vars {
        args.push("-f".into());
        args.push(format!("{k}={v}"));
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = crate::gh::gh(root, &refs).map_err(scope_hint)?;
    let v: Value = serde_json::from_str(&out).map_err(|e| GhError::Other(format!("unexpected gh output: {e}")))?;
    if let Some(e) = v.get("errors").and_then(|e| e.as_array()).and_then(|a| a.first()) {
        let msg = e.get("message").and_then(|m| m.as_str()).unwrap_or("GitHub error").to_string();
        return Err(scope_hint(GhError::Other(msg)));
    }
    Ok(v.get("data").cloned().unwrap_or(Value::Null))
}

/// Missing `project` scope → the command that grants it.
fn scope_hint(e: GhError) -> GhError {
    match &e {
        GhError::Other(m) if m.contains("INSUFFICIENT_SCOPES") || m.contains("read:project") || m.contains("required scopes") => GhError::Other(crate::i18n::t("integrations.gh_project_scope")),
        _ => e,
    }
}

fn parse_project(v: &Value) -> Project {
    Project {
        id: v.get("id").and_then(|x| x.as_str()).unwrap_or("").into(),
        number: v.get("number").and_then(|x| x.as_u64()).unwrap_or(0),
        title: v.get("title").and_then(|x| x.as_str()).unwrap_or("").into(),
        url: v.get("url").and_then(|x| x.as_str()).unwrap_or("").into(),
        owner: v.pointer("/owner/login").and_then(|x| x.as_str()).unwrap_or("").into(),
        closed: v.get("closed").and_then(|x| x.as_bool()).unwrap_or(false),
    }
}

/// The projects answer: the viewer's and the repository's, deduplicated,
/// open ones first.
pub fn parse_projects(data: &Value) -> Vec<Project> {
    let mut out: Vec<Project> = vec![];
    for p in ["/repository/projectsV2/nodes", "/viewer/projectsV2/nodes"] {
        for n in data.pointer(p).and_then(|a| a.as_array()).into_iter().flatten() {
            let pr = parse_project(n);
            if !pr.id.is_empty() && !out.iter().any(|o| o.id == pr.id) {
                out.push(pr);
            }
        }
    }
    out.sort_by_key(|p| p.closed);
    out
}

/// Projects for this repository (`owner/name`) and the signed-in user.
pub fn projects(root: &Path, owner: &str, name: &str) -> Result<Vec<Project>> {
    let q = format!(
        "query($owner: String!, $name: String!) {{ viewer {{ projectsV2(first: 20, orderBy: {{field: UPDATED_AT, direction: DESC}}) {{ nodes {{ {PROJECT_FIELDS} }} }} }} repository(owner: $owner, name: $name) {{ projectsV2(first: 20) {{ nodes {{ {PROJECT_FIELDS} }} }} }} }}"
    );
    Ok(parse_projects(&graphql(root, &q, &[("owner", owner), ("name", name)])?))
}

/// One page of a board answer (`node`): the project, its Status field and
/// cards; the next cursor when there are more.
pub fn parse_board(data: &Value) -> (Board, Option<String>) {
    let node = data.get("node").cloned().unwrap_or(Value::Null);
    let field = node.get("field").filter(|f| f.get("id").is_some()).map(|f| StatusField {
        id: f.get("id").and_then(|x| x.as_str()).unwrap_or("").into(),
        name: f.get("name").and_then(|x| x.as_str()).unwrap_or("").into(),
        options: f
            .get("options")
            .and_then(|o| o.as_array())
            .into_iter()
            .flatten()
            .map(|o| StatusOption { id: o.get("id").and_then(|x| x.as_str()).unwrap_or("").into(), name: o.get("name").and_then(|x| x.as_str()).unwrap_or("").into(), color: o.get("color").and_then(|x| x.as_str()).unwrap_or("").into() })
            .collect(),
    });
    let items = node.pointer("/items/nodes").and_then(|a| a.as_array()).cloned().unwrap_or_default();
    let cards = items
        .iter()
        .map(|i| {
            let s = |p: &str| i.pointer(p).and_then(|x| x.as_str()).unwrap_or("").to_string();
            let kind = match s("/type").as_str() {
                "ISSUE" => CardKind::Issue,
                "PULL_REQUEST" => CardKind::PullRequest,
                "DRAFT_ISSUE" => CardKind::DraftIssue,
                _ => CardKind::Other,
            };
            Card {
                id: s("/id"),
                kind,
                title: s("/content/title"),
                number: i.pointer("/content/number").and_then(|x| x.as_u64()).unwrap_or(0),
                url: s("/content/url"),
                repo: s("/content/repository/nameWithOwner"),
                state: s("/content/state"),
                draft_pr: i.pointer("/content/isDraft").and_then(|x| x.as_bool()).unwrap_or(false),
                status: Some(s("/fieldValueByName/optionId")).filter(|o| !o.is_empty()),
            }
        })
        .collect();
    let more = node.pointer("/items/pageInfo/hasNextPage").and_then(|x| x.as_bool()).unwrap_or(false);
    let next = node.pointer("/items/pageInfo/endCursor").and_then(|x| x.as_str()).filter(|_| more).map(str::to_string);
    (Board { project: parse_project(&node), field, cards }, next)
}

/// A project's board (up to 500 cards).
pub fn board(root: &Path, project_id: &str) -> Result<Board> {
    let q = "query($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { id number title url closed owner { ... on User { login } ... on Organization { login } }
      field(name: \"Status\") { ... on ProjectV2SingleSelectField { id name options { id name color } } }
      items(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id type
        fieldValueByName(name: \"Status\") { ... on ProjectV2ItemFieldSingleSelectValue { name optionId } }
        content { ... on Issue { title number url state repository { nameWithOwner } } ... on PullRequest { title number url state isDraft repository { nameWithOwner } } ... on DraftIssue { title } } } } } } }";
    let mut after: Option<String> = None;
    let mut out: Option<Board> = None;
    for _ in 0..5 {
        let mut vars = vec![("id", project_id)];
        if let Some(a) = after.as_deref() {
            vars.push(("after", a));
        }
        let (page, next) = parse_board(&graphql(root, q, &vars)?);
        match &mut out {
            Some(b) => b.cards.extend(page.cards),
            None => out = Some(page),
        }
        match next {
            Some(n) => after = Some(n),
            None => break,
        }
    }
    Ok(out.unwrap_or_default())
}

/// Write a card's Status (`None`: clear it).
pub fn move_card(root: &Path, project_id: &str, item_id: &str, field_id: &str, option: Option<&str>) -> Result<()> {
    match option {
        Some(o) => graphql(
            root,
            "mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) { updateProjectV2ItemFieldValue(input: {projectId: $project, itemId: $item, fieldId: $field, value: {singleSelectOptionId: $option}}) { projectV2Item { id } } }",
            &[("project", project_id), ("item", item_id), ("field", field_id), ("option", o)],
        ),
        None => graphql(
            root,
            "mutation($project: ID!, $item: ID!, $field: ID!) { clearProjectV2ItemFieldValue(input: {projectId: $project, itemId: $item, fieldId: $field}) { projectV2Item { id } } }",
            &[("project", project_id), ("item", item_id), ("field", field_id)],
        ),
    }
    .map(|_| ())
}

/// The GitHub `owner/name` of a checkout.
pub fn repo_of(root: &Path) -> Option<(String, String)> {
    let r = super::forge::parse_remote(&super::forge::remote_url(root)?, &Default::default())?;
    if r.forge != super::forge::Forge::GitHub {
        return None;
    }
    let (o, n) = r.path.split_once('/')?;
    Some((o.to_string(), n.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn projects_merge_and_dedupe() {
        let p = |id: &str, closed: bool| json!({"id": id, "number": 1, "title": id, "url": "u", "closed": closed, "owner": {"login": "acme"}});
        let data = json!({"viewer": {"projectsV2": {"nodes": [p("PVT_1", true), p("PVT_2", false)]}}, "repository": {"projectsV2": {"nodes": [p("PVT_2", false)]}}});
        let list = parse_projects(&data);
        assert_eq!(list.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["PVT_2", "PVT_1"]);
        assert_eq!(list[0].owner, "acme");
    }

    #[test]
    fn boards_group_cards_by_status() {
        let data = json!({"node": {"id": "PVT_2", "number": 3, "title": "Roadmap", "url": "https://github.com/orgs/acme/projects/3", "closed": false, "owner": {"login": "acme"},
          "field": {"id": "PVTSSF_1", "name": "Status", "options": [{"id": "o1", "name": "Todo", "color": "GRAY"}, {"id": "o2", "name": "In Progress", "color": "YELLOW"}, {"id": "o3", "name": "Done", "color": "GREEN"}]},
          "items": {"pageInfo": {"hasNextPage": true, "endCursor": "c2"}, "nodes": [
            {"id": "PVTI_a", "type": "ISSUE", "fieldValueByName": {"name": "Todo", "optionId": "o1"}, "content": {"title": "Crash", "number": 4, "url": "i4", "state": "OPEN", "repository": {"nameWithOwner": "acme/shop"}}},
            {"id": "PVTI_b", "type": "PULL_REQUEST", "fieldValueByName": {"name": "In Progress", "optionId": "o2"}, "content": {"title": "Fix", "number": 5, "url": "p5", "state": "OPEN", "isDraft": true, "repository": {"nameWithOwner": "acme/api"}}},
            {"id": "PVTI_c", "type": "DRAFT_ISSUE", "fieldValueByName": null, "content": {"title": "Idea"}},
            {"id": "PVTI_d", "type": "REDACTED", "fieldValueByName": null, "content": null}]}}});
        let (mut b, next) = parse_board(&data);
        assert_eq!(next.as_deref(), Some("c2"));
        assert_eq!(b.columns().len(), 4);
        assert_eq!(b.cards_in(Some("o1"), None)[0].title, "Crash");
        assert!(b.cards_in(Some("o2"), None)[0].draft_pr);
        assert_eq!(b.cards_in(None, None).iter().map(|c| c.title.as_str()).collect::<Vec<_>>(), ["Idea"], "redacted items are not shown");
        assert_eq!(b.repos(), ["acme/api", "acme/shop"]);
        assert!(b.cards_in(Some("o1"), Some("acme/api")).is_empty());
        b.set_status("PVTI_a", Some("o3".into()));
        assert_eq!(b.cards_in(Some("o3"), None).len(), 1);
    }

    #[test]
    fn missing_scope_reads_as_the_fix() {
        let e = scope_hint(GhError::Other("Your token has not been granted the required scopes to execute this query. INSUFFICIENT_SCOPES".into()));
        assert_eq!(e, GhError::Other(crate::i18n::t("integrations.gh_project_scope")));
    }
}
