//! Jira Cloud and Server / Data Center through the REST API:
//!
//! - **Cloud**: site URL, the Atlassian email (optional) and an API token.
//!   With an email the token goes as Basic auth to the site and, after a
//!   401, to the Atlassian gateway; without one it is a scoped token sent as
//!   Bearer to `https://api.atlassian.com/ex/jira/<cloudId>` (the cloud ID
//!   comes from the site's `/_edge/tenant_info`, read without the token).
//!   REST v3, search through `/rest/api/3/search/jql`.
//! - **Server / DC**: base URL and a personal access token (Bearer) or
//!   username + password (Basic). REST v2, `/rest/api/2/search`.
//!
//! The search box takes plain words, an issue key or JQL
//! ([`search_input`]). Issue detail with
//! comments (Atlassian Document Format read as text), transitions, priority,
//! assign to me, comment and new issue.

use super::{Connection, Error, Http, Request, Result, base64, encode, json, normalize_url, send};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const FIELDS: &[&str] = &["summary", "status", "priority", "assignee", "issuetype", "project", "updated", "labels"];

/// List presets (`assigned | reported | all | done`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Filter {
    #[default]
    Assigned,
    Reported,
    All,
    Done,
}

impl Filter {
    pub const ALL: [Filter; 4] = [Filter::Assigned, Filter::Reported, Filter::All, Filter::Done];

    pub fn id(self) -> &'static str {
        match self {
            Filter::Assigned => "assigned",
            Filter::Reported => "reported",
            Filter::All => "all",
            Filter::Done => "done",
        }
    }
}

/// The JQL of a preset filter (`resolution` for old Servers without `statusCategory`).
pub fn preset_jql(filter: Filter, resolution: bool) -> String {
    let mut clauses = vec![];
    match filter {
        Filter::Assigned | Filter::Done => clauses.push("assignee = currentUser()"),
        Filter::Reported => clauses.push("reporter = currentUser()"),
        Filter::All => {}
    }
    let done = filter == Filter::Done;
    clauses.push(match (resolution, done) {
        (true, true) => "resolution IS NOT EMPTY",
        (true, false) => "resolution = Unresolved",
        (false, true) => "statusCategory = Done",
        (false, false) => "statusCategory != Done",
    });
    format!("{} ORDER BY updated DESC", clauses.join(" AND "))
}

/// Does the input look like JQL (an operator, `was` /
/// `changed`, `in (…)`, `is [not] empty|null`, or a leading `ORDER BY`)?
pub fn may_be_jql(input: &str) -> bool {
    use std::sync::OnceLock;
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        regex::Regex::new(
            r#"(?i)[=~<>]|(?:^|[^\w-])(?:was|changed)(?:$|[^\w-])|(?:^|[^\w-])in(?:\s+[a-z_][\w.]*|\s*"[^"]+"|\s*'[^']+')?\s*\(|(?:^|[^\w-])is\s+(?:not\s+)?(?:empty|null)(?:$|[^\w-])|^order\s+by\b"#,
        )
        .expect("jql pattern")
    });
    re.is_match(input.trim())
}

/// An issue key: a project key, a dash, a number (`ABC-12`).
pub fn is_key(input: &str) -> bool {
    let s = input.trim();
    let Some((p, n)) = s.rsplit_once('-') else { return false };
    p.chars().next().is_some_and(|c| c.is_ascii_alphabetic()) && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && !n.is_empty() && n.chars().all(|c| c.is_ascii_digit())
}

/// Text search JQL: Lucene syntax becomes
/// spaces, a trailing word gets `*`. Empty when no words remain.
pub fn text_jql(input: &str) -> String {
    let cleaned: String = input.chars().map(|c| if "+-&|!(){}[]^\"~*?:\\/".contains(c) { ' ' } else { c }).collect();
    let words = cleaned.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    if words.is_empty() {
        return String::new();
    }
    let last = words.rsplit(' ').next().unwrap_or("");
    let wild = last.chars().all(|c| c.is_alphanumeric() || c == '\'');
    format!("text ~ \"{words}{}\"", if wild { "*" } else { "" })
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Issue {
    pub key: String,
    pub summary: String,
    pub status: String,
    /// `new` | `indeterminate` | `done`.
    pub category: String,
    pub priority: String,
    pub assignee: String,
    pub issue_type: String,
    pub project: String,
    pub updated: String,
    pub labels: Vec<String>,
    /// `<site>/browse/<key>`.
    pub url: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Comment {
    pub author: String,
    pub body: String,
    pub created: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct IssueDetail {
    pub issue: Issue,
    pub description: String,
    pub reporter: String,
    pub comments: Vec<Comment>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Transition {
    pub id: String,
    pub name: String,
    /// The status it moves to.
    pub to: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub key: String,
    pub name: String,
}

/// The signed-in account: Cloud `accountId`, Server `name`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Me {
    pub id: String,
    pub name: String,
}

/// A connected site and its token.
pub struct Client<'a> {
    http: &'a dyn Http,
    site: String,
    base: String,
    server: bool,
    auth: String,
}

/// The Authorization header: Basic for an email (or user name) with an
/// API token, Bearer for a personal access token alone.
pub fn auth_header(email: &str, token: &str) -> String {
    if email.trim().is_empty() { format!("Bearer {}", token.trim()) } else { format!("Basic {}", base64(&format!("{}:{}", email.trim(), token.trim()))) }
}

impl<'a> Client<'a> {
    pub fn new(http: &'a dyn Http, conn: &Connection, token: &str) -> Self {
        let site = normalize_url(&conn.url).unwrap_or_default();
        let base = if !conn.server && !conn.api_base.is_empty() { conn.api_base.clone() } else { site.clone() };
        Client { http, site, base, server: conn.server, auth: auth_header(&conn.email, token) }
    }

    fn api(&self) -> &'static str {
        if self.server { "/rest/api/2" } else { "/rest/api/3" }
    }

    fn req(&self, r: Request) -> Request {
        r.header("Authorization", &self.auth).header("Accept", "application/json")
    }

    fn get(&self, path: &str) -> Result<Value> {
        json(&send(self.http, &self.req(Request::get(format!("{}{path}", self.base))))?)
    }

    fn post(&self, path: &str, body: Value) -> Result<String> {
        send(self.http, &self.req(Request::post(format!("{}{path}", self.base), body.to_string())))
    }

    fn put(&self, path: &str, body: Value) -> Result<String> {
        send(self.http, &self.req(Request::put(format!("{}{path}", self.base), body.to_string())))
    }

    pub fn site(&self) -> &str {
        &self.site
    }

    pub fn myself(&self) -> Result<Me> {
        let v = self.get(&format!("{}/myself", self.api()))?;
        let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
        let id = if self.server { s("name") } else { s("accountId") };
        let name = [s("displayName"), s("emailAddress"), s("name")].into_iter().find(|n| !n.is_empty()).unwrap_or_default();
        Ok(Me { id, name })
    }

    /// Issues for a JQL query, newest change first.
    pub fn search(&self, jql: &str, limit: usize) -> Result<Vec<Issue>> {
        let path = if self.server { "/rest/api/2/search".to_string() } else { "/rest/api/3/search/jql".to_string() };
        let body = json!({ "jql": jql, "maxResults": limit.clamp(1, 100), "fields": FIELDS });
        let v: Value = json(&self.post(&path, body)?)?;
        Ok(v.get("issues").and_then(|i| i.as_array()).map(|a| a.iter().map(|i| map_issue(&self.site, i)).collect()).unwrap_or_default())
    }

    /// A preset list. Cloud refuses unbounded JQL, so "all" is limited to
    /// the visible projects; old Servers without
    /// `statusCategory` fall back to `resolution`.
    pub fn list(&self, filter: Filter, limit: usize) -> Result<Vec<Issue>> {
        let jql = preset_jql(filter, false);
        if filter == Filter::All && !self.server {
            let keys: Vec<String> = self.projects()?.into_iter().take(100).map(|p| format!("\"{}\"", p.key)).collect();
            if keys.is_empty() {
                return Ok(vec![]);
            }
            return self.search(&format!("project in ({}) AND {jql}", keys.join(", ")), limit);
        }
        match self.search(&jql, limit) {
            Err(Error::Api(m)) if self.server && m.contains("statusCategory") => self.search(&preset_jql(filter, true), limit),
            r => r,
        }
    }

    /// One issue with its description and comments.
    pub fn issue(&self, key: &str) -> Result<IssueDetail> {
        let v = self.get(&format!("{}/issue/{}?fields={},description,reporter,comment", self.api(), encode(key), FIELDS.join(",")))?;
        Ok(map_detail(&self.site, &v))
    }

    pub fn transitions(&self, key: &str) -> Result<Vec<Transition>> {
        let v = self.get(&format!("{}/issue/{}/transitions", self.api(), encode(key)))?;
        Ok(parse_transitions(&v))
    }

    pub fn transition(&self, key: &str, id: &str) -> Result<()> {
        self.post(&format!("{}/issue/{}/transitions", self.api(), encode(key)), json!({ "transition": { "id": id } })).map(|_| ())
    }

    pub fn comment(&self, key: &str, text: &str) -> Result<()> {
        let body = if self.server { json!(text) } else { text_to_adf(text) };
        self.post(&format!("{}/issue/{}/comment", self.api(), encode(key)), json!({ "body": body })).map(|_| ())
    }

    pub fn assign_to_me(&self, key: &str) -> Result<()> {
        let me = self.myself()?;
        let body = if self.server { json!({ "name": me.id }) } else { json!({ "accountId": me.id }) };
        self.put(&format!("{}/issue/{}/assignee", self.api(), encode(key)), body).map(|_| ())
    }

    /// The site's priority names, highest first.
    pub fn priorities(&self) -> Result<Vec<String>> {
        let v = self.get(&format!("{}/priority", self.api()))?;
        Ok(v.as_array().map(|a| a.iter().filter_map(|p| p.get("name").and_then(|n| n.as_str()).map(str::to_string)).collect()).unwrap_or_default())
    }

    pub fn set_priority(&self, key: &str, name: &str) -> Result<()> {
        self.put(&format!("{}/issue/{}", self.api(), encode(key)), json!({ "fields": { "priority": { "name": name } } })).map(|_| ())
    }

    pub fn projects(&self) -> Result<Vec<Project>> {
        let v = if self.server { self.get("/rest/api/2/project")? } else { self.get("/rest/api/3/project/search?maxResults=100&orderBy=lastIssueUpdatedTime")? };
        let list = v.get("values").cloned().unwrap_or(v);
        Ok(serde_json::from_value::<Vec<Project>>(list).unwrap_or_default())
    }

    /// The issue types a project creates (falls back to `Task`).
    pub fn issue_types(&self, project: &str) -> Vec<String> {
        let v = self.get(&format!("{}/issue/createmeta/{}/issuetypes", self.api(), encode(project))).unwrap_or(Value::Null);
        let list = v.get("issueTypes").or_else(|| v.get("values")).and_then(|l| l.as_array()).cloned().unwrap_or_default();
        let names: Vec<String> = list.iter().filter(|t| !t.get("subtask").and_then(|s| s.as_bool()).unwrap_or(false)).filter_map(|t| t.get("name").and_then(|n| n.as_str()).map(str::to_string)).collect();
        if names.is_empty() { vec!["Task".into()] } else { names }
    }

    /// New issue; its key.
    pub fn create(&self, project: &str, issue_type: &str, summary: &str, description: &str) -> Result<String> {
        let mut fields = json!({ "project": { "key": project }, "summary": summary, "issuetype": { "name": issue_type } });
        if !description.trim().is_empty() {
            fields["description"] = if self.server { json!(description) } else { text_to_adf(description) };
        }
        let v: Value = json(&self.post(&format!("{}/issue", self.api()), json!({ "fields": fields }))?)?;
        v.get("key").and_then(|k| k.as_str()).map(str::to_string).ok_or_else(|| Error::Parse("no key".into()))
    }
}

/// What the search box does with its input: JQL as JQL (falling back
/// to a text search, with Jira's reason, when Jira rejects it with a 400);
/// otherwise an exact key first, then text.
pub fn search_input(c: &Client, input: &str, limit: usize) -> Result<(Vec<Issue>, Option<String>)> {
    let input = input.trim();
    let bad_request = |e: &Error| matches!(e, Error::Api(m) if m.starts_with("HTTP 400"));
    if may_be_jql(input) {
        return match c.search(input, limit) {
            Ok(v) => Ok((v, None)),
            Err(e) if bad_request(&e) => {
                let reason = match &e {
                    Error::Api(m) => m.trim_start_matches("HTTP 400").trim_start_matches(':').trim().to_string(),
                    _ => String::new(),
                };
                let text = text_jql(input);
                Ok((if text.is_empty() { vec![] } else { c.search(&text, limit)? }, Some(reason)))
            }
            Err(e) => Err(e),
        };
    }
    if is_key(input) {
        match c.search(&format!("key = \"{}\"", input.to_ascii_uppercase()), limit) {
            Ok(v) if !v.is_empty() => return Ok((v, None)),
            Ok(_) => {}
            Err(e) if bad_request(&e) => {}
            Err(e) => return Err(e),
        }
    }
    let text = text_jql(input);
    Ok((if text.is_empty() { vec![] } else { c.search(&text, limit)? }, None))
}

/// Check a connection; the account name and the gateway base (empty when
/// the site itself answers).
pub fn verify(http: &dyn Http, conn: &Connection, token: &str) -> Result<(String, String)> {
    let site = normalize_url(&conn.url).ok_or_else(|| Error::Api(crate::i18n::t("integrations.bad_url")))?;
    let conn = Connection { url: site.clone(), api_base: String::new(), ..conn.clone() };
    if conn.server {
        return Ok((Client::new(http, &conn, token).myself()?.name, String::new()));
    }
    if !conn.email.trim().is_empty() {
        match Client::new(http, &conn, token).myself() {
            Ok(me) => return Ok((me.name, String::new())),
            Err(Error::Unauthorized(_)) => {}
            Err(e) => return Err(e),
        }
    }
    let gateway = gateway_base(http, &site)?;
    let gw = Connection { api_base: gateway.clone(), ..conn };
    Ok((Client::new(http, &gw, token).myself()?.name, gateway))
}

/// `https://api.atlassian.com/ex/jira/<cloudId>` from the site's tenant info.
pub fn gateway_base(http: &dyn Http, site: &str) -> Result<String> {
    let v: Value = json(&send(http, &Request::get(format!("{site}/_edge/tenant_info")).header("Accept", "application/json"))?)?;
    let id = v.get("cloudId").and_then(|c| c.as_str()).filter(|c| !c.is_empty() && c.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-')).ok_or_else(|| Error::Parse("no cloudId".into()))?;
    Ok(format!("https://api.atlassian.com/ex/jira/{id}"))
}

fn str_at<'v>(v: &'v Value, p: &str) -> &'v str {
    v.pointer(p).and_then(|x| x.as_str()).unwrap_or("")
}

/// One issue of a search or a read.
pub fn map_issue(site: &str, v: &Value) -> Issue {
    let key = str_at(v, "/key").to_string();
    Issue {
        url: format!("{site}/browse/{key}"),
        key,
        summary: str_at(v, "/fields/summary").to_string(),
        status: str_at(v, "/fields/status/name").to_string(),
        category: str_at(v, "/fields/status/statusCategory/key").to_string(),
        priority: str_at(v, "/fields/priority/name").to_string(),
        assignee: str_at(v, "/fields/assignee/displayName").to_string(),
        issue_type: str_at(v, "/fields/issuetype/name").to_string(),
        project: str_at(v, "/fields/project/key").to_string(),
        updated: str_at(v, "/fields/updated").to_string(),
        labels: v.pointer("/fields/labels").and_then(|l| l.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default(),
    }
}

/// A rich text field: Cloud's ADF document or Server's plain string.
fn rich(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(doc @ Value::Object(_)) => adf_to_text(doc),
        _ => String::new(),
    }
}

pub fn map_detail(site: &str, v: &Value) -> IssueDetail {
    let comments = v
        .pointer("/fields/comment/comments")
        .and_then(|c| c.as_array())
        .map(|a| a.iter().map(|c| Comment { author: str_at(c, "/author/displayName").to_string(), body: rich(c.get("body")), created: str_at(c, "/created").to_string() }).collect())
        .unwrap_or_default();
    IssueDetail { issue: map_issue(site, v), description: rich(v.pointer("/fields/description")), reporter: str_at(v, "/fields/reporter/displayName").to_string(), comments }
}

pub fn parse_transitions(v: &Value) -> Vec<Transition> {
    v.get("transitions")
        .and_then(|t| t.as_array())
        .map(|a| a.iter().map(|t| Transition { id: str_at(t, "/id").to_string(), name: str_at(t, "/name").to_string(), to: str_at(t, "/to/name").to_string() }).collect())
        .unwrap_or_default()
}

/// Atlassian Document Format as plain text: paragraphs and headings as
/// blocks, lists with `- ` / `1. `, code in fences, mentions and links as
/// their text.
pub fn adf_to_text(doc: &Value) -> String {
    fn inline(n: &Value, out: &mut String) {
        let kind = n.get("type").and_then(|t| t.as_str()).unwrap_or("");
        match kind {
            "text" => out.push_str(n.get("text").and_then(|t| t.as_str()).unwrap_or("")),
            "hardBreak" => out.push('\n'),
            "mention" | "emoji" | "status" | "date" => out.push_str(n.pointer("/attrs/text").or_else(|| n.pointer("/attrs/shortName")).and_then(|t| t.as_str()).unwrap_or("")),
            "inlineCard" => out.push_str(n.pointer("/attrs/url").and_then(|t| t.as_str()).unwrap_or("")),
            _ => {
                for c in n.get("content").and_then(|c| c.as_array()).into_iter().flatten() {
                    inline(c, out);
                }
            }
        }
    }
    fn block(n: &Value, prefix: &str, out: &mut Vec<String>) {
        let kind = n.get("type").and_then(|t| t.as_str()).unwrap_or("");
        let children = n.get("content").and_then(|c| c.as_array()).cloned().unwrap_or_default();
        match kind {
            "doc" | "panel" | "blockquote" | "expand" | "layoutSection" | "layoutColumn" | "tableCell" | "tableHeader" | "tableRow" | "table" => {
                for c in &children {
                    block(c, prefix, out);
                }
            }
            "bulletList" | "orderedList" => {
                for (i, item) in children.iter().enumerate() {
                    let mark = if kind == "bulletList" { "- ".to_string() } else { format!("{}. ", i + 1) };
                    let mut inner = vec![];
                    for c in item.get("content").and_then(|c| c.as_array()).into_iter().flatten() {
                        block(c, "", &mut inner);
                    }
                    let text = inner.join("\n");
                    out.push(format!("{prefix}{mark}{}", text.replace('\n', &format!("\n{prefix}  "))));
                }
            }
            "codeBlock" => {
                let mut s = String::new();
                inline(n, &mut s);
                out.push(format!("```\n{s}\n```"));
            }
            "rule" => out.push("---".into()),
            "mediaSingle" | "mediaGroup" | "media" => out.push("[attachment]".into()),
            _ => {
                let mut s = String::new();
                inline(n, &mut s);
                if !s.is_empty() {
                    out.push(format!("{prefix}{s}"));
                }
            }
        }
    }
    let mut out = vec![];
    block(doc, "", &mut out);
    out.join("\n\n")
}

/// Plain text as an ADF document (paragraphs; line breaks kept).
pub fn text_to_adf(text: &str) -> Value {
    let paras: Vec<Value> = text
        .split("\n\n")
        .filter(|p| !p.trim().is_empty())
        .map(|p| {
            let mut content = vec![];
            for (i, line) in p.lines().enumerate() {
                if i > 0 {
                    content.push(json!({ "type": "hardBreak" }));
                }
                if !line.is_empty() {
                    content.push(json!({ "type": "text", "text": line }));
                }
            }
            json!({ "type": "paragraph", "content": content })
        })
        .collect();
    json!({ "type": "doc", "version": 1, "content": paras })
}

/// Jira workspace name: the key, then the summary's slug.
pub fn workspace_name(issue: &Issue) -> String {
    super::issue_workspace_name(&issue.key, &issue.summary)
}

pub fn task_prompt(d: &IssueDetail) -> String {
    let comments: Vec<(String, String)> = d.comments.iter().map(|c| (c.author.clone(), c.body.clone())).collect();
    super::issue_prompt("Jira", &d.issue.key, &d.issue.summary, &d.issue.url, &d.description, &comments)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::integrations::Recorded;

    /// A Cloud `/rest/api/3/search/jql` answer (fields as requested).
    const SEARCH: &str = r#"{"issues":[{"id":"10001","key":"SHOP-12","fields":{"summary":"Checkout fails on Safari",
      "status":{"name":"In Progress","statusCategory":{"key":"indeterminate","name":"In Progress"}},"priority":{"name":"High"},
      "assignee":{"accountId":"5b10","displayName":"Ann Lee"},"issuetype":{"name":"Bug"},"project":{"key":"SHOP","name":"Shop"},
      "updated":"2026-12-01T10:00:00.000+0000","labels":["web","checkout"]}}],"isLast":true}"#;

    const DETAIL: &str = r#"{"id":"10001","key":"SHOP-12","fields":{"summary":"Checkout fails on Safari","status":{"name":"To Do","statusCategory":{"key":"new"}},
      "priority":{"name":"High"},"assignee":null,"issuetype":{"name":"Bug"},"project":{"key":"SHOP"},"updated":"2026-12-01T10:00:00.000+0000","labels":[],
      "reporter":{"displayName":"Bo"},
      "description":{"type":"doc","version":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"Steps:"}]},
        {"type":"orderedList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"Open "},{"type":"inlineCard","attrs":{"url":"https://shop.test"}}]}]},
          {"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"Pay"}]}]}]},
        {"type":"codeBlock","content":[{"type":"text","text":"TypeError: x is null"}]}]},
      "comment":{"comments":[{"author":{"displayName":"Ann Lee"},"created":"2026-12-02T09:00:00.000+0000",
        "body":{"type":"doc","version":1,"content":[{"type":"paragraph","content":[{"type":"mention","attrs":{"text":"@Bo"}},{"type":"text","text":" can you check?"}]}]}}]}}}"#;

    fn cloud(email: &str) -> Connection {
        Connection { provider: Some(super::super::Provider::Jira), url: "https://acme.atlassian.net".into(), email: email.into(), ..Default::default() }
    }

    #[test]
    fn jql_is_detected() {
        for jql in ["project = SHOP", "assignee in (currentUser())", "status was Done", "labels is EMPTY", "order by updated", "summary ~ login"] {
            assert!(may_be_jql(jql), "{jql}");
        }
        for text in ["login is slow", "sign-in broken", "checkout in safari", "SHOP-12"] {
            assert!(!may_be_jql(text), "{text}");
        }
        assert!(is_key("SHOP-12") && is_key("ab_1-3") && !is_key("utf-8x") && !is_key("-1") && !is_key("SHOP-"));
        assert_eq!(text_jql("Login: fails!"), r#"text ~ "login fails*""#);
        assert_eq!(text_jql("c#"), r#"text ~ "c#""#);
        assert_eq!(text_jql("()"), "");
        assert_eq!(preset_jql(Filter::Assigned, false), "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC");
        assert_eq!(preset_jql(Filter::Done, true), "assignee = currentUser() AND resolution IS NOT EMPTY ORDER BY updated DESC");
        assert_eq!(preset_jql(Filter::All, false), "statusCategory != Done ORDER BY updated DESC");
    }

    #[test]
    fn cloud_search_parses_issues_and_uses_basic_auth() {
        let http = Recorded::new().on("/rest/api/3/search/jql", 200, SEARCH);
        let c = Client::new(&http, &cloud("me@acme.io"), "tok");
        let list = c.list(Filter::Assigned, 30).unwrap();
        assert_eq!(list.len(), 1);
        let i = &list[0];
        assert_eq!((i.key.as_str(), i.status.as_str(), i.category.as_str(), i.priority.as_str(), i.assignee.as_str()), ("SHOP-12", "In Progress", "indeterminate", "High", "Ann Lee"));
        assert_eq!(i.url, "https://acme.atlassian.net/browse/SHOP-12");
        assert_eq!(i.labels, ["web", "checkout"]);
        let sent = &http.requests()[0];
        assert_eq!(sent.method, "POST");
        assert_eq!(sent.header_value("Authorization"), Some(format!("Basic {}", base64("me@acme.io:tok")).as_str()));
        assert!(sent.body.as_deref().unwrap().contains("statusCategory != Done"));
    }

    #[test]
    fn server_uses_v2_and_bearer() {
        let http = Recorded::new().on("/rest/api/2/search", 200, SEARCH);
        let conn = Connection { server: true, email: String::new(), ..cloud("") };
        Client::new(&http, &conn, "pat").search("project = SHOP", 10).unwrap();
        let sent = &http.requests()[0];
        assert!(sent.url.ends_with("/rest/api/2/search"));
        assert_eq!(sent.header_value("Authorization"), Some("Bearer pat"));
    }

    #[test]
    fn detail_reads_adf() {
        let http = Recorded::new().on("/issue/SHOP-12", 200, DETAIL);
        let d = Client::new(&http, &cloud("a@b.c"), "t").issue("SHOP-12").unwrap();
        assert_eq!(d.description, "Steps:\n\n1. Open https://shop.test\n\n2. Pay\n\n```\nTypeError: x is null\n```");
        assert_eq!(d.comments, vec![Comment { author: "Ann Lee".into(), body: "@Bo can you check?".into(), created: "2026-12-02T09:00:00.000+0000".into() }]);
        assert_eq!(d.reporter, "Bo");
        assert_eq!(workspace_name(&d.issue), "shop-12-checkout-fails-on-safari");
        assert!(task_prompt(&d).starts_with("Work on Jira issue SHOP-12: Checkout fails on Safari\nhttps://acme.atlassian.net/browse/SHOP-12"));
        assert_eq!(text_to_adf("a\nb\n\nc")["content"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn search_input_tries_the_key_then_text_and_falls_back_on_bad_jql() {
        // Key lookup finds nothing → text search.
        let http = Recorded::new().on("key = ", 200, r#"{"issues":[]}"#).on("text ~", 200, SEARCH);
        let c = Client::new(&http, &cloud("a@b.c"), "t");
        let (found, why) = search_input(&c, "shop-12", 20).unwrap();
        assert_eq!((found.len(), why), (1, None));
        // Rejected JQL → text matches plus Jira's reason.
        let http = Recorded::new().on("text ~", 200, SEARCH).on("project = ", 400, r#"{"errorMessages":["Field 'projct' does not exist"]}"#);
        let c = Client::new(&http, &cloud("a@b.c"), "t");
        let (found, why) = search_input(&c, "project = NOPE", 20).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(why.as_deref(), Some("Field 'projct' does not exist"));
    }

    #[test]
    fn scoped_tokens_go_through_the_gateway() {
        let http = Recorded::new()
            .on("/_edge/tenant_info", 200, r#"{"cloudId":"abc-123"}"#)
            .on("api.atlassian.com/ex/jira/abc-123/rest/api/3/myself", 200, r#"{"accountId":"5b10","displayName":"Ann Lee"}"#);
        let (name, base) = verify(&http, &cloud(""), "scoped").unwrap();
        assert_eq!((name.as_str(), base.as_str()), ("Ann Lee", "https://api.atlassian.com/ex/jira/abc-123"));
        let sent = http.requests();
        assert_eq!(sent[0].header_value("Authorization"), None, "tenant info is read without the token");
        assert_eq!(sent[1].header_value("Authorization"), Some("Bearer scoped"));
        // With an email: the site first, the gateway after a 401.
        let http = Recorded::new()
            .on("acme.atlassian.net/rest/api/3/myself", 401, "{}")
            .on("/_edge/tenant_info", 200, r#"{"cloudId":"abc-123"}"#)
            .on("api.atlassian.com", 200, r#"{"accountId":"5b10","displayName":"Ann"}"#);
        assert_eq!(verify(&http, &cloud("a@b.c"), "t").unwrap().1, "https://api.atlassian.com/ex/jira/abc-123");
    }

    #[test]
    fn transitions_and_writes() {
        let http = Recorded::new()
            .on_method("GET", "/transitions", 200, r#"{"transitions":[{"id":"21","name":"Start progress","to":{"name":"In Progress"}},{"id":"31","name":"Done","to":{"name":"Done"}}]}"#)
            .on_method("POST", "/transitions", 204, "")
            .on_method("POST", "/comment", 201, "{}");
        let c = Client::new(&http, &cloud("a@b.c"), "t");
        let ts = c.transitions("SHOP-12").unwrap();
        assert_eq!(ts[0], Transition { id: "21".into(), name: "Start progress".into(), to: "In Progress".into() });
        c.transition("SHOP-12", "31").unwrap();
        c.comment("SHOP-12", "Looking").unwrap();
        let sent = http.requests();
        assert_eq!(sent[1].body.as_deref(), Some(r#"{"transition":{"id":"31"}}"#));
        assert!(sent[2].body.as_deref().unwrap().contains(r#""type":"doc""#), "Cloud comments are ADF");
    }
}
