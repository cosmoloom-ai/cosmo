//! Linear through its GraphQL API with a personal API token: the viewer (verify), teams, issue lists
//! (assigned to me / created by me / open / completed, per team, text
//! search, `Load more` by cursor), issue detail with comments and the
//! team's workflow states and members, and the writes the issue drawer
//! and `cosmo linear` make — status, assignee, priority, comment, new issue.
//!
//! Worktrees from an issue use Linear's own suggested branch name
//! (`branchName`), falling back to `<key>-<title slug>` name
//! ([`branch_name`]).

use super::{Error, Http, Request, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const API: &str = "https://api.linear.app/graphql";

const ISSUE_FIELDS: &str = "id identifier title url branchName priority estimate updatedAt
  state { id name type color }
  team { id key name }
  project { id name }
  assignee { id displayName }
  labels(first: 20) { nodes { id name } }";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct User {
    pub id: String,
    pub display_name: String,
    pub name: String,
    pub email: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Team {
    pub id: String,
    pub key: String,
    pub name: String,
}

/// A workflow state (`type`: backlog, unstarted, started, completed, canceled, triage).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub color: String,
    pub position: f64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Named {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Nodes<T> {
    nodes: Vec<T>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Issue {
    pub id: String,
    pub identifier: String,
    pub title: String,
    pub url: String,
    /// Linear's suggested git branch (`alice/eng-123-fix-login`).
    pub branch_name: Option<String>,
    /// 0 none, 1 urgent, 2 high, 3 medium, 4 low.
    pub priority: u8,
    pub estimate: Option<f64>,
    pub updated_at: String,
    pub state: Option<State>,
    pub team: Option<Team>,
    pub project: Option<Named>,
    pub assignee: Option<User>,
    #[serde(serialize_with = "ser_labels", deserialize_with = "de_labels")]
    pub labels: Vec<Named>,
}

fn de_labels<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Vec<Named>, D::Error> {
    let v = Option::<Value>::deserialize(d)?;
    Ok(match v {
        Some(Value::Object(o)) => o.get("nodes").cloned().and_then(|n| serde_json::from_value(n).ok()).unwrap_or_default(),
        Some(Value::Array(a)) => serde_json::from_value(Value::Array(a)).unwrap_or_default(),
        _ => vec![],
    })
}

fn ser_labels<S: serde::Serializer>(v: &[Named], s: S) -> std::result::Result<S::Ok, S::Error> {
    v.serialize(s)
}

impl Issue {
    pub fn state_name(&self) -> &str {
        self.state.as_ref().map(|s| s.name.as_str()).unwrap_or("")
    }

    pub fn assignee_name(&self) -> &str {
        self.assignee.as_ref().map(|a| a.display_name.as_str()).unwrap_or("")
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Comment {
    pub id: String,
    pub body: String,
    pub created_at: String,
    pub user: Option<User>,
}

/// An issue with what its drawer shows and edits.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct IssueDetail {
    pub issue: Issue,
    pub description: String,
    pub comments: Vec<Comment>,
    /// The team's workflow states, in board order.
    pub states: Vec<State>,
    /// The team's members (assignee choices).
    pub members: Vec<User>,
}

/// One page of a list.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Page {
    pub issues: Vec<Issue>,
    /// The cursor for `Load more`; `None` on the last page.
    pub next: Option<String>,
}

/// List filters (`assigned | created | open | completed`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Filter {
    #[default]
    Assigned,
    Created,
    Open,
    Completed,
}

impl Filter {
    pub const ALL: [Filter; 4] = [Filter::Assigned, Filter::Created, Filter::Open, Filter::Completed];

    pub fn id(self) -> &'static str {
        match self {
            Filter::Assigned => "assigned",
            Filter::Created => "created",
            Filter::Open => "open",
            Filter::Completed => "completed",
        }
    }

    pub fn parse(s: &str) -> Option<Filter> {
        Filter::ALL.into_iter().find(|f| f.id() == s)
    }

    /// The `IssueFilter`, with a team.
    pub fn graphql(self, team: Option<&str>) -> Value {
        let done = json!(["completed", "canceled"]);
        let mut f = match self {
            Filter::Completed => json!({ "state": { "type": { "in": done } } }),
            _ => json!({ "state": { "type": { "nin": done } } }),
        };
        if let Some(t) = team.filter(|t| !t.is_empty()) {
            f["team"] = json!({ "id": { "eq": t } });
        }
        f
    }
}

/// Priority names as Linear shows them.
pub fn priority_label(p: u8) -> &'static str {
    match p {
        1 => "Urgent",
        2 => "High",
        3 => "Medium",
        4 => "Low",
        _ => "No priority",
    }
}

/// `urgent | high | medium | low | none` or `0..4` → Linear's number.
pub fn parse_priority(s: &str) -> Option<u8> {
    match s.trim().to_ascii_lowercase().as_str() {
        "urgent" | "1" => Some(1),
        "high" | "2" => Some(2),
        "medium" | "normal" | "3" => Some(3),
        "low" | "4" => Some(4),
        "none" | "no priority" | "0" => Some(0),
        _ => None,
    }
}

/// The branch a worktree from this issue gets: Linear's suggestion when it
/// has one, else `<key>-<title slug>`.
pub fn branch_name(issue: &Issue) -> String {
    issue.branch_name.as_deref().map(str::trim).filter(|b| !b.is_empty()).map(str::to_string).unwrap_or_else(|| workspace_name(issue))
}

/// The worktree name pre-filled for an issue.
pub fn workspace_name(issue: &Issue) -> String {
    super::issue_workspace_name(&issue.identifier, &issue.title)
}

/// Personal API token client.
pub struct Client<'a> {
    http: &'a dyn Http,
    token: String,
    url: String,
}

impl<'a> Client<'a> {
    pub fn new(http: &'a dyn Http, token: &str) -> Self {
        Client { http, token: token.trim().to_string(), url: API.to_string() }
    }

    /// Run a query; `data` on success. GraphQL errors become [`Error`]s
    /// (authentication ones as `Unauthorized`).
    pub fn query(&self, query: &str, variables: Value) -> Result<Value> {
        if self.token.is_empty() {
            return Err(Error::NotConnected);
        }
        // Personal API keys go as they are (linear-graphql-client);
        // OAuth tokens would take `Bearer`.
        let req = Request::post(&self.url, json!({ "query": query, "variables": variables }).to_string()).header("Authorization", &self.token);
        let res = self.http.send(&req).map_err(Error::Network)?;
        let v: Value = serde_json::from_str(&res.body).unwrap_or(Value::Null);
        if let Some(errs) = v.get("errors").and_then(|e| e.as_array()).filter(|e| !e.is_empty()) {
            let first = &errs[0];
            let msg = first.get("message").and_then(|m| m.as_str()).unwrap_or("Linear error").to_string();
            let code = first.pointer("/extensions/code").or_else(|| first.pointer("/extensions/type")).and_then(|c| c.as_str()).unwrap_or("").to_ascii_lowercase();
            if code.contains("authentication") || code.contains("forbidden") || res.status == 401 {
                return Err(Error::Unauthorized(msg));
            }
            return Err(Error::Api(msg));
        }
        if !res.ok() {
            return Err(match res.status {
                401 | 403 => Error::Unauthorized(super::error_detail(&res.body)),
                s => Error::Api(format!("HTTP {s}")),
            });
        }
        v.get("data").cloned().filter(|d| !d.is_null()).ok_or_else(|| Error::Parse("no data".into()))
    }

    fn at<T: serde::de::DeserializeOwned>(data: &Value, pointer: &str) -> Result<T> {
        let v = data.pointer(pointer).cloned().unwrap_or(Value::Null);
        if v.is_null() {
            return Err(Error::NotFound);
        }
        serde_json::from_value(v).map_err(|e| Error::Parse(e.to_string()))
    }

    pub fn viewer(&self) -> Result<User> {
        let d = self.query("query CosmoViewer { viewer { id name displayName email } }", json!({}))?;
        Self::at(&d, "/viewer")
    }

    pub fn teams(&self) -> Result<Vec<Team>> {
        let d = self.query("query CosmoTeams { teams(first: 100) { nodes { id key name } } }", json!({}))?;
        Ok(Self::at::<Nodes<Team>>(&d, "/teams")?.nodes)
    }

    /// A page of issues, newest change first.
    pub fn issues(&self, filter: Filter, team: Option<&str>, first: usize, after: Option<&str>) -> Result<Page> {
        let (root, conn) = match filter {
            Filter::Assigned => ("viewer { assignedIssues", "/viewer/assignedIssues"),
            Filter::Created => ("viewer { createdIssues", "/viewer/createdIssues"),
            Filter::Open | Filter::Completed => ("issues", "/issues"),
        };
        let close = if root.starts_with("viewer") { "}" } else { "" };
        let q = format!(
            "query CosmoIssues($first: Int, $after: String, $filter: IssueFilter) {{ {root}(first: $first, after: $after, filter: $filter, orderBy: updatedAt) {{ nodes {{ {ISSUE_FIELDS} }} pageInfo {{ hasNextPage endCursor }} }} {close} }}"
        );
        let d = self.query(&q, json!({ "first": first.clamp(1, 100), "after": after, "filter": filter.graphql(team) }))?;
        page(&d, conn)
    }

    /// Text search (`searchIssues`).
    pub fn search(&self, term: &str, first: usize) -> Result<Vec<Issue>> {
        let q = format!("query CosmoSearch($term: String!, $first: Int) {{ searchIssues(term: $term, first: $first) {{ nodes {{ {ISSUE_FIELDS} }} }} }}");
        let d = self.query(&q, json!({ "term": term, "first": first.clamp(1, 100) }))?;
        Ok(Self::at::<Nodes<Issue>>(&d, "/searchIssues")?.nodes)
    }

    /// One issue by id or identifier (`ENG-123`) with comments, the team's
    /// states and members.
    pub fn issue(&self, id: &str) -> Result<IssueDetail> {
        let q = format!(
            "query CosmoIssue($id: String!) {{ issue(id: $id) {{ {ISSUE_FIELDS} description
              comments(first: 50) {{ nodes {{ id body createdAt user {{ id displayName }} }} }}
              team {{ id key name states {{ nodes {{ id name type color position }} }} members(first: 100) {{ nodes {{ id displayName name }} }} }} }} }}"
        );
        let d = self.query(&q, json!({ "id": id }))?;
        parse_detail(&d)
    }

    pub fn team_states(&self, team: &str) -> Result<Vec<State>> {
        let d = self.query("query CosmoStates($id: String!) { team(id: $id) { states { nodes { id name type color position } } } }", json!({ "id": team }))?;
        let mut s = Self::at::<Nodes<State>>(&d, "/team/states")?.nodes;
        s.sort_by(|a, b| a.position.partial_cmp(&b.position).unwrap_or(std::cmp::Ordering::Equal));
        Ok(s)
    }

    pub fn team_members(&self, team: &str) -> Result<Vec<User>> {
        let d = self.query("query CosmoMembers($id: String!) { team(id: $id) { members(first: 100) { nodes { id displayName name } } } }", json!({ "id": team }))?;
        Ok(Self::at::<Nodes<User>>(&d, "/team/members")?.nodes)
    }

    /// Change fields (`issueUpdate`). Unset fields stay as they are;
    /// `assignee: Some(None)` unassigns.
    pub fn update(&self, id: &str, change: &Change) -> Result<Issue> {
        let mut input = serde_json::Map::new();
        if let Some(s) = &change.state {
            input.insert("stateId".into(), json!(s));
        }
        if let Some(a) = &change.assignee {
            input.insert("assigneeId".into(), json!(a));
        }
        if let Some(p) = change.priority {
            input.insert("priority".into(), json!(p));
        }
        if let Some(t) = &change.title {
            input.insert("title".into(), json!(t));
        }
        let q = format!("mutation CosmoUpdate($id: String!, $input: IssueUpdateInput!) {{ issueUpdate(id: $id, input: $input) {{ success issue {{ {ISSUE_FIELDS} }} }} }}");
        let d = self.query(&q, json!({ "id": id, "input": Value::Object(input) }))?;
        Self::at(&d, "/issueUpdate/issue")
    }

    pub fn comment(&self, issue_id: &str, body: &str) -> Result<()> {
        let d = self.query("mutation CosmoComment($input: CommentCreateInput!) { commentCreate(input: $input) { success } }", json!({ "input": { "issueId": issue_id, "body": body } }))?;
        if d.pointer("/commentCreate/success").and_then(|s| s.as_bool()) == Some(true) { Ok(()) } else { Err(Error::Api("Linear did not add the comment".into())) }
    }

    /// New issue (`issueCreate`).
    pub fn create(&self, new: &NewIssue) -> Result<Issue> {
        let mut input = json!({ "teamId": new.team, "title": new.title });
        if !new.description.trim().is_empty() {
            input["description"] = json!(new.description);
        }
        if let Some(p) = new.priority {
            input["priority"] = json!(p);
        }
        if let Some(a) = &new.assignee {
            input["assigneeId"] = json!(a);
        }
        if let Some(s) = &new.state {
            input["stateId"] = json!(s);
        }
        let q = format!("mutation CosmoCreate($input: IssueCreateInput!) {{ issueCreate(input: $input) {{ success issue {{ {ISSUE_FIELDS} }} }} }}");
        let d = self.query(&q, json!({ "input": input }))?;
        Self::at(&d, "/issueCreate/issue")
    }

    /// A team by id, key (`ENG`) or name.
    pub fn find_team(&self, input: &str) -> Result<Team> {
        let i = input.trim();
        self.teams()?.into_iter().find(|t| t.id == i || t.key.eq_ignore_ascii_case(i) || t.name.eq_ignore_ascii_case(i)).ok_or(Error::NotFound)
    }
}

/// Fields to change.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Change {
    pub state: Option<String>,
    pub assignee: Option<Option<String>>,
    pub priority: Option<u8>,
    pub title: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NewIssue {
    pub team: String,
    pub title: String,
    pub description: String,
    pub priority: Option<u8>,
    pub assignee: Option<String>,
    pub state: Option<String>,
}

fn page(d: &Value, conn: &str) -> Result<Page> {
    let c = d.pointer(conn).ok_or_else(|| Error::Parse(format!("no {conn}")))?;
    let issues: Vec<Issue> = serde_json::from_value(c.get("nodes").cloned().unwrap_or(json!([]))).map_err(|e| Error::Parse(e.to_string()))?;
    let more = c.pointer("/pageInfo/hasNextPage").and_then(|v| v.as_bool()).unwrap_or(false);
    let next = c.pointer("/pageInfo/endCursor").and_then(|v| v.as_str()).filter(|_| more).map(str::to_string);
    Ok(Page { issues, next })
}

/// The `issue` query's answer (`data`) as a detail.
pub fn parse_detail(d: &Value) -> Result<IssueDetail> {
    let raw = d.get("issue").filter(|v| !v.is_null()).ok_or(Error::NotFound)?;
    let issue: Issue = serde_json::from_value(raw.clone()).map_err(|e| Error::Parse(e.to_string()))?;
    let description = raw.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let list = |p: &str| raw.pointer(p).cloned().unwrap_or(json!([]));
    let mut comments: Vec<Comment> = serde_json::from_value(list("/comments/nodes")).unwrap_or_default();
    comments.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    let mut states: Vec<State> = serde_json::from_value(list("/team/states/nodes")).unwrap_or_default();
    states.sort_by(|a, b| a.position.partial_cmp(&b.position).unwrap_or(std::cmp::Ordering::Equal));
    let members: Vec<User> = serde_json::from_value(list("/team/members/nodes")).unwrap_or_default();
    Ok(IssueDetail { issue, description, comments, states, members })
}

/// The prompt a task from this issue starts with.
pub fn task_prompt(d: &IssueDetail) -> String {
    let comments: Vec<(String, String)> = d.comments.iter().map(|c| (c.user.as_ref().map(|u| u.display_name.clone()).unwrap_or_default(), c.body.clone())).collect();
    super::issue_prompt("Linear", &d.issue.identifier, &d.issue.title, &d.issue.url, &d.description, &comments)
}

/// An identifier like `ENG-123` (or a Linear issue URL) → the identifier.
pub fn parse_identifier(input: &str) -> Option<String> {
    let s = input.trim();
    if let Some(r) = crate::work_items::parse(s).filter(|r| r.source == crate::work_items::Source::Linear) {
        return Some(r.key);
    }
    let (team, n) = s.split_once('-')?;
    (!team.is_empty() && team.chars().all(|c| c.is_ascii_alphanumeric()) && team.chars().next().is_some_and(|c| c.is_ascii_alphabetic()) && !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
        .then(|| s.to_ascii_uppercase())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::integrations::Recorded;

    /// `viewer.assignedIssues`, as Linear's API answers.
    const ASSIGNED: &str = r##"{"data":{"viewer":{"assignedIssues":{"nodes":[
      {"id":"9cfb","identifier":"ENG-123","title":"Fix login redirect","url":"https://linear.app/acme/issue/ENG-123/fix-login-redirect",
       "branchName":"ann/eng-123-fix-login-redirect","priority":2,"estimate":3,"updatedAt":"2026-12-01T10:00:00.000Z",
       "state":{"id":"s2","name":"In Progress","type":"started","color":"#f2c94c"},
       "team":{"id":"t1","key":"ENG","name":"Engineering"},"project":null,
       "assignee":{"id":"u1","displayName":"ann"},"labels":{"nodes":[{"id":"l1","name":"Bug"}]}},
      {"id":"77aa","identifier":"ENG-9","title":"Docs","url":"https://linear.app/acme/issue/ENG-9/docs","branchName":"",
       "priority":0,"estimate":null,"updatedAt":"2026-11-01T10:00:00.000Z","state":null,"team":null,"project":null,"assignee":null,"labels":{"nodes":[]}}
    ],"pageInfo":{"hasNextPage":true,"endCursor":"cur-2"}}}}}"##;

    const DETAIL: &str = r##"{"data":{"issue":{"id":"9cfb","identifier":"ENG-123","title":"Fix login redirect","url":"https://linear.app/acme/issue/ENG-123",
      "branchName":"ann/eng-123-fix-login-redirect","priority":2,"estimate":null,"updatedAt":"2026-12-01T10:00:00.000Z",
      "state":{"id":"s2","name":"In Progress","type":"started","color":"#f2c94c"},"team":{"id":"t1","key":"ENG","name":"Engineering",
        "states":{"nodes":[{"id":"s3","name":"Done","type":"completed","color":"#5e6ad2","position":3},{"id":"s1","name":"Todo","type":"unstarted","color":"#e2e2e2","position":1},{"id":"s2","name":"In Progress","type":"started","color":"#f2c94c","position":2}]},
        "members":{"nodes":[{"id":"u1","displayName":"ann","name":"Ann Lee"},{"id":"u2","displayName":"bo","name":"Bo"}]}},
      "project":{"id":"p1","name":"Auth"},"assignee":{"id":"u1","displayName":"ann"},"labels":{"nodes":[]},
      "description":"After sign-in the app lands on /404.",
      "comments":{"nodes":[{"id":"c2","body":"Second","createdAt":"2026-12-02T00:00:00Z","user":{"id":"u2","displayName":"bo"}},{"id":"c1","body":"First","createdAt":"2026-12-01T00:00:00Z","user":{"id":"u1","displayName":"ann"}}]}}}}"##;

    #[test]
    fn assigned_issues_parse_with_the_next_cursor() {
        let http = Recorded::new().on("assignedIssues", 200, ASSIGNED);
        let page = Client::new(&http, "lin_api_x").issues(Filter::Assigned, Some("t1"), 50, None).unwrap();
        assert_eq!(page.issues.len(), 2);
        let i = &page.issues[0];
        assert_eq!((i.identifier.as_str(), i.priority, i.state_name(), i.assignee_name()), ("ENG-123", 2, "In Progress", "ann"));
        assert_eq!(i.labels, vec![Named { id: "l1".into(), name: "Bug".into() }]);
        assert_eq!(page.next.as_deref(), Some("cur-2"));
        // The token goes as it is; the filter excludes done work and scopes the team.
        let sent = http.requests();
        assert_eq!(sent[0].header_value("Authorization"), Some("lin_api_x"));
        let body: Value = serde_json::from_str(sent[0].body.as_deref().unwrap()).unwrap();
        assert_eq!(body["variables"]["filter"], json!({ "state": { "type": { "nin": ["completed", "canceled"] } }, "team": { "id": { "eq": "t1" } } }));
        assert_eq!(body["variables"]["first"], 50);
    }

    #[test]
    fn branch_names_prefer_linears_own() {
        let http = Recorded::new().on("assignedIssues", 200, ASSIGNED);
        let page = Client::new(&http, "k").issues(Filter::Assigned, None, 50, None).unwrap();
        assert_eq!(branch_name(&page.issues[0]), "ann/eng-123-fix-login-redirect");
        assert_eq!(workspace_name(&page.issues[0]), "eng-123-fix-login-redirect");
        // A blank suggestion falls back to the generated name.
        assert_eq!(branch_name(&page.issues[1]), "eng-9-docs");
    }

    #[test]
    fn detail_sorts_states_and_comments() {
        let http = Recorded::new().on("CosmoIssue", 200, DETAIL);
        let d = Client::new(&http, "k").issue("ENG-123").unwrap();
        assert_eq!(d.description, "After sign-in the app lands on /404.");
        assert_eq!(d.states.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["Todo", "In Progress", "Done"]);
        assert_eq!(d.comments.iter().map(|c| c.body.as_str()).collect::<Vec<_>>(), ["First", "Second"]);
        assert_eq!(d.members.len(), 2);
        assert!(task_prompt(&d).contains("Linear issue ENG-123: Fix login redirect"));
    }

    #[test]
    fn authentication_errors_say_so() {
        let http = Recorded::new().on("viewer", 400, r#"{"errors":[{"message":"Authentication required, not authenticated","extensions":{"code":"AUTHENTICATION_ERROR"}}]}"#);
        assert!(matches!(Client::new(&http, "bad").viewer(), Err(Error::Unauthorized(_))));
        let http = Recorded::new().on("viewer", 200, r#"{"data":{"viewer":{"id":"u1","name":"Ann Lee","displayName":"ann","email":"a@x.io"}}}"#);
        assert_eq!(Client::new(&http, "k").viewer().unwrap().display_name, "ann");
        assert_eq!(Client::new(&http, "  ").viewer(), Err(Error::NotConnected));
    }

    #[test]
    fn writes_send_only_what_changes() {
        let issue = r#"{"data":{"issueUpdate":{"success":true,"issue":{"id":"9cfb","identifier":"ENG-123","title":"T","url":"u","priority":1,"updatedAt":"","labels":{"nodes":[]}}}}}"#;
        let http = Recorded::new().on("issueUpdate", 200, issue).on("commentCreate", 200, r#"{"data":{"commentCreate":{"success":true}}}"#);
        let c = Client::new(&http, "k");
        let out = c.update("9cfb", &Change { state: Some("s3".into()), assignee: Some(None), priority: Some(1), ..Default::default() }).unwrap();
        assert_eq!(out.priority, 1);
        c.comment("9cfb", "On it").unwrap();
        let sent = http.requests();
        let body: Value = serde_json::from_str(sent[0].body.as_deref().unwrap()).unwrap();
        assert_eq!(body["variables"]["input"], json!({ "stateId": "s3", "assigneeId": null, "priority": 1 }));
        let body: Value = serde_json::from_str(sent[1].body.as_deref().unwrap()).unwrap();
        assert_eq!(body["variables"]["input"], json!({ "issueId": "9cfb", "body": "On it" }));
    }

    #[test]
    fn priorities_and_identifiers_parse() {
        assert_eq!(parse_priority("High"), Some(2));
        assert_eq!(parse_priority("none"), Some(0));
        assert_eq!(parse_priority("x"), None);
        assert_eq!(priority_label(1), "Urgent");
        assert_eq!(parse_identifier("eng-12").as_deref(), Some("ENG-12"));
        assert_eq!(parse_identifier("https://linear.app/acme/issue/ENG-7/slug").as_deref(), Some("ENG-7"));
        assert_eq!(parse_identifier("utf-x"), None);
        assert_eq!(Filter::parse("completed"), Some(Filter::Completed));
        assert_eq!(Filter::Completed.graphql(None), json!({ "state": { "type": { "in": ["completed", "canceled"] } } }));
    }
}
