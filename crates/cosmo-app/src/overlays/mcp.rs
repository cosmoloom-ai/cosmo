//! Settings → MCP servers: this computer's servers ("Yours"), the ones set
//! up inside agents' own settings ("In your agents", Copy / Move to Cosmo),
//! and the open repository's own files (read-only). "Add a server" opens the
//! catalogue and Custom server (a pasted URL, command, `mcpServers` block or
//! `claude mcp add` lines). A server's page has a switch per agent, the
//! workspace checklist with "Workspaces added later", and its launch or
//! connection with saved values (kept in the keychain). Changes apply to new
//! sessions. Above the list, a switch hands Cosmo's own server (`cosmo mcp
//! serve`) to every new session. See [`cosmo_core::mcp`].
//!
//! The Rust half of `ui/settings/mcp.js`: the pages' state and fields (saved
//! values never enter the script), the store's work, a `snapshot` and an `act`.

use crate::pages::report;
use crate::state::AppState;
use crate::ui::*;
use cosmo_core::mcp::{self, McpServer, McpStore, Problem, agent_configs::{self, Discovered}, catalog, workspace_key};
use gpui_kit::*;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;

enum View {
    List,
    Add,
    Server(String),
}

/// The open server page's fields: what they start with.
struct Page {
    name: String,
    /// The command line, or the URL.
    target: String,
    /// Values by name and what each field starts with (a saved value's
    /// field starts empty: empty keeps the saved value).
    values: Vec<(String, String)>,
}

pub struct McpSettings {
    state: Entity<AppState>,
    store: McpStore,
    view: View,
    servers: Vec<McpServer>,
    problems: HashMap<String, Problem>,
    discovered: Vec<Discovered>,
    repo: Vec<Discovered>,
    /// Bumped when the page's fields start again (a page opened, Cancel)
    /// and when the pasted block clears (added).
    page_rev: u64,
    paste_rev: u64,
    page: Option<Page>,
    /// The "In your agents" row whose Move waits for a second click.
    confirm_move: Option<String>,
    busy: bool,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum McpOp {
    ShowAdd,
    Back,
    Refresh,
    Open { id: String },
    AddCustom { text: String },
    AddEntry { id: String },
    Save { name: String, target: String, values: HashMap<String, String> },
    Cancel,
    Remove,
    Agent { key: String },
    Workspace { key: String },
    Later,
    ValueRemove { key: String },
    ValueAdd { key: String, value: String },
    Copy { key: String },
    AskMove { key: String },
    MoveNo,
    MoveYes { key: String },
    /// The switch for Cosmo's own server (`cosmo mcp serve`).
    CosmoServer,
}

/// `Claude Code, Codex`.
fn agent_names(agents: &[&'static str]) -> String {
    agents.iter().map(|a| agent_configs::agent_label(a)).collect::<Vec<_>>().join(", ")
}

/// The URL without its scheme, or the command line.
fn line_of(s: &McpServer) -> String {
    let d = s.detail();
    if s.is_http() { d.trim_start_matches("https://").trim_start_matches("http://").to_string() } else { d }
}

fn short_path(key: &str) -> String {
    key.rsplit('/').find(|s| !s.is_empty()).unwrap_or(key).to_string()
}

impl McpSettings {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let mut this = Self { state, store: McpStore::user(), view: View::List, servers: vec![], problems: HashMap::new(), discovered: vec![], repo: vec![], page_rev: 0, paste_rev: 0, page: None, confirm_move: None, busy: false };
        this.reload(cx);
        this
    }

    /// The list now; problems and the agents' and repo's servers off the UI thread.
    fn reload(&mut self, cx: &mut Context<Self>) {
        self.servers = self.store.list();
        let store = self.store.clone();
        let root = self.state.read(cx).ws.as_ref().map(|w| w.root.clone());
        let job = blocking(cx, move || {
            let problems: HashMap<String, Problem> = store.list().into_iter().filter_map(|s| s.problem().map(|p| (s.id.clone(), p))).collect();
            let discovered = agent_configs::discover(&agent_configs::Homes::user(), &store);
            let repo = root.map(|r| agent_configs::repo_servers(&r)).unwrap_or_default();
            (problems, discovered, repo)
        });
        cx.spawn(async move |this, cx| {
            if let Some((problems, discovered, repo)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.problems = problems;
                    this.discovered = discovered;
                    this.repo = repo;
                    cx.notify();
                });
            }
        })
        .detach();
        cx.notify();
    }

    /// The workspaces a server's checklist names: open and recent ones.
    fn known_workspaces(&self, cx: &App) -> Vec<String> {
        let st = self.state.read(cx);
        let mut paths: Vec<PathBuf> = st.ws.iter().map(|w| w.root.clone()).collect();
        paths.extend(st.order.iter().cloned());
        paths.extend(st.config.recent.iter().cloned());
        let mut keys: Vec<String> = vec![];
        for p in paths {
            let k = workspace_key(&p);
            if !keys.contains(&k) {
                keys.push(k);
            }
        }
        keys
    }

    /// Run a store change off the UI thread (the keychain may block), then reload.
    fn apply<T: Send + 'static>(&mut self, f: impl FnOnce(&McpStore) -> anyhow::Result<T> + Send + 'static, ok: impl FnOnce(&T) -> Option<String> + 'static, cx: &mut Context<Self>) {
        let store = self.store.clone();
        let job = blocking(cx, move || f(&store));
        let state = self.state.clone();
        self.busy = true;
        cx.spawn(async move |this, cx| {
            let Some(res) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                this.busy = false;
                let msg = res.as_ref().ok().and_then(ok);
                report(&state, res, msg, cx);
                this.reload(cx);
            });
        })
        .detach();
        cx.notify();
    }

    fn open(&mut self, id: String, cx: &mut Context<Self>) {
        let Some(s) = self.servers.iter().find(|s| s.id == id).cloned() else { return };
        let values = s.saved_keys().iter().map(|k| (k.clone(), String::new())).collect();
        self.page = Some(Page { name: s.name.clone(), target: s.detail(), values });
        self.page_rev += 1;
        self.view = View::Server(id);
        cx.notify();
    }

    fn back(&mut self, cx: &mut Context<Self>) {
        self.view = View::List;
        self.page = None;
        self.reload(cx);
    }

    // ---- Adding -------------------------------------------------------------

    fn add_pasted(&mut self, text: String, cx: &mut Context<Self>) {
        let drafts = match mcp::paste::parse(&text) {
            Ok(d) => d,
            Err(e) => {
                report::<()>(&self.state, Err(e), None, cx);
                return;
            }
        };
        self.paste_rev += 1;
        self.view = View::List;
        self.apply(
            move |store| {
                let mut names = vec![];
                for mut d in drafts {
                    d.name = store.free_name(&d.name);
                    names.push(store.add(&d)?.name);
                }
                Ok(names)
            },
            |names: &Vec<String>| Some(if names.len() == 1 { tf("mcp.added", &[("name", &names[0])]) } else { tf("mcp.added_n", &[("n", &names.len().to_string())]) }),
            cx,
        );
    }

    /// Add from the catalogue; one that takes a token opens its page to fill it in.
    fn add_entry(&mut self, entry: &'static catalog::Entry, cx: &mut Context<Self>) {
        let mut draft = entry.draft();
        draft.name = self.store.free_name(&draft.name);
        let res = self.store.add(&draft);
        let token = entry.token_header.is_some();
        let msg = res.as_ref().ok().map(|s| tf("mcp.added", &[("name", &catalog::title(&s.name))]));
        if let Some(s) = report(&self.state, res, msg, cx) {
            self.servers = self.store.list();
            if token {
                self.open(s.id, cx);
                return;
            }
        }
        self.reload(cx);
    }

    // ---- A server's page ----------------------------------------------------

    fn save(&mut self, id: String, name: String, target: String, mut typed: HashMap<String, String>, cx: &mut Context<Self>) {
        let (Some(page), Some(s)) = (self.page.as_ref(), self.servers.iter().find(|s| s.id == id)) else { return };
        let name = name.trim().to_string();
        let target = target.trim().to_string();
        let values: Vec<(String, String)> = page.values.iter().map(|(k, v)| (k.clone(), typed.remove(k).unwrap_or_else(|| v.clone()))).collect();
        let kind = if s.is_http() {
            mcp::DraftKind::Http { url: target, headers: values }
        } else {
            match cosmo_core::editor_settings::tokenize(&target) {
                Ok(words) if !words.is_empty() => mcp::DraftKind::Command { command: words[0].clone(), args: words[1..].to_vec(), env: values },
                Ok(_) => mcp::DraftKind::Command { command: String::new(), args: vec![], env: values },
                Err(e) => {
                    report::<()>(&self.state, Err(e), None, cx);
                    return;
                }
            }
        };
        let draft = mcp::Draft { name, kind };
        self.apply(move |store| store.update(&id, &draft), |s: &McpServer| Some(tf("mcp.saved", &[("name", &catalog::title(&s.name))])), cx);
    }

    fn add_value(&mut self, key: String, value: String, cx: &mut Context<Self>) {
        let Some(page) = self.page.as_mut() else { return };
        let key = key.trim().to_string();
        if key.is_empty() {
            return;
        }
        page.values.retain(|(k, _)| *k != key);
        page.values.push((key, value));
        cx.notify();
    }

    fn page_id(&self) -> Option<String> {
        match &self.view {
            View::Server(id) => Some(id.clone()),
            _ => None,
        }
    }

    fn server_snapshot(&self, s: &McpServer, cx: &App) -> Value {
        let agents: Vec<Value> = mcp::agents()
            .into_iter()
            .filter_map(|kind| {
                let key = mcp::agent_key(kind)?;
                Some(json!({ "agent": kind.id(), "key": key, "label": kind.label(), "on": s.is_on_for_agent(key) }))
            })
            .collect();
        let workspaces: Vec<Value> = self.known_workspaces(cx).into_iter().map(|k| json!({ "name": short_path(&k), "on": s.workspaces.is_on(Some(&k)), "key": k })).collect();
        let page = self.page.as_ref();
        let values: Vec<Value> = page.map(|p| p.values.iter().map(|(k, v)| json!({ "key": k, "value": v })).collect()).unwrap_or_default();
        json!({
            "id": s.id,
            "title": catalog::title(&s.name),
            "line": line_of(s),
            "http": s.is_http(),
            "remote": s.is_http() && s.saved_keys().is_empty(),
            "agents": agents,
            "workspaces": workspaces,
            "later": s.workspaces.default_on,
            "name": page.map(|p| p.name.clone()).unwrap_or_default(),
            "target": page.map(|p| p.target.clone()).unwrap_or_default(),
            "rev": self.page_rev,
            "values": values,
        })
    }

    fn summary(&self, s: &McpServer) -> String {
        let all = mcp::agents();
        let on: Vec<&'static str> = all.iter().filter_map(|k| mcp::agent_key(*k)).filter(|k| s.is_on_for_agent(k)).collect();
        let agents = if on.len() == all.len() {
            t("mcp.all_agents")
        } else if on.is_empty() {
            t("mcp.no_agents")
        } else {
            agent_names(&on)
        };
        let w = &s.workspaces;
        if w.is_all() {
            agents
        } else {
            let list = w.except.iter().map(|k| short_path(k)).collect::<Vec<_>>().join(", ");
            format!("{agents} · {}", tf(if w.default_on { "mcp.ws_all_but" } else { "mcp.ws_only" }, &[("list", &list)]))
        }
    }

    fn discovered_snapshot(&self, d: &Discovered) -> Value {
        let mut where_ = tf("mcp.in_files", &[("agents", &agent_names(&d.agents))]);
        if !d.project_names.is_empty() {
            where_ = format!("{where_} · {}", tf("mcp.ws_only", &[("list", &d.project_names.iter().map(|k| short_path(k)).collect::<Vec<_>>().join(", "))]));
        }
        json!({
            "key": d.key,
            "name": d.name,
            "detail": d.detail,
            "where": where_,
            "can_move": !d.removes_from.is_empty(),
            "confirming": self.confirm_move.as_deref() == Some(d.key.as_str()),
            "move_text": tf("mcp.move_confirm", &[("name", &d.name), ("agents", &agent_names(&d.removes_from))]),
        })
    }

    pub fn snapshot(&self, cx: &App) -> Value {
        let server = self.page_id().and_then(|id| self.servers.iter().find(|s| s.id == id)).filter(|_| self.page.is_some()).map(|s| self.server_snapshot(s, cx));
        let view = match (&self.view, &server) {
            (View::Add, _) => "add",
            (View::Server(_), Some(_)) => "server",
            _ => "list",
        };
        let yours: Vec<Value> = self
            .servers
            .iter()
            .map(|s| {
                let problem = self.problems.get(&s.id).copied();
                json!({ "id": s.id, "title": catalog::title(&s.name), "line": line_of(s), "summary": self.summary(s), "problem": problem.is_some(), "not_found": problem == Some(Problem::CommandNotFound) })
            })
            .collect();
        let have: Vec<String> = self.servers.iter().map(|s| s.merge_key()).collect();
        let catalog: Vec<Value> = catalog::Category::ALL
            .into_iter()
            .filter_map(|cat| {
                let rows: Vec<Value> = catalog::CATALOG
                    .iter()
                    .filter(|e| e.category == cat)
                    .map(|e| {
                        json!({
                            "id": e.id,
                            "name": e.name,
                            "line": if e.token_header.is_some() { format!("{} · {}", e.line, t("mcp.token_note")) } else { e.line.to_string() },
                            "added": have.contains(&mcp::merge_key(&e.draft().endpoint())),
                        })
                    })
                    .collect();
                (!rows.is_empty()).then(|| json!({ "title": t(cat.key()), "rows": rows }))
            })
            .collect();
        json!({
            "view": view,
            "busy": self.busy,
            "cosmo_server": self.state.read(cx).config.cosmo_mcp_server,
            "paste_rev": self.paste_rev,
            "yours": yours,
            "discovered": self.discovered.iter().map(|d| self.discovered_snapshot(d)).collect::<Vec<_>>(),
            "repo": self.repo.iter().map(|d| json!({ "name": d.name, "detail": d.detail })).collect::<Vec<_>>(),
            "catalog": if view == "add" { catalog } else { vec![] },
            "server": server,
        })
    }

    pub fn act(&mut self, op: McpOp, cx: &mut Context<Self>) {
        let sid = self.page_id();
        match op {
            McpOp::ShowAdd => self.view = View::Add,
            McpOp::Back => self.back(cx),
            McpOp::Refresh => self.reload(cx),
            McpOp::Open { id } => self.open(id, cx),
            McpOp::AddCustom { text } => self.add_pasted(text, cx),
            McpOp::AddEntry { id } => {
                if let Some(e) = catalog::CATALOG.iter().find(|e| e.id == id) {
                    self.add_entry(e, cx);
                }
            }
            McpOp::Save { name, target, values } => {
                if let Some(id) = sid {
                    self.save(id, name, target, values, cx);
                }
            }
            // Cancel: the page shows the saved server again.
            McpOp::Cancel => {
                if let Some(id) = sid {
                    self.open(id, cx);
                }
            }
            McpOp::Remove => {
                if let Some(id) = sid {
                    self.view = View::List;
                    self.page = None;
                    self.apply(move |st| st.remove(&id), |s: &McpServer| Some(tf("mcp.removed", &[("name", &catalog::title(&s.name))])), cx);
                }
            }
            McpOp::Agent { key } => {
                let (Some(id), Some(key)) = (sid, mcp::agents().into_iter().filter_map(mcp::agent_key).find(|k| *k == key)) else { return };
                let on = self.servers.iter().find(|s| s.id == id).is_some_and(|s| s.is_on_for_agent(key));
                self.apply(move |st| st.set_agent(&id, key, !on), |_| None, cx);
            }
            McpOp::Workspace { key } => {
                let Some(id) = sid else { return };
                let on = self.servers.iter().find(|s| s.id == id).is_some_and(|s| s.workspaces.is_on(Some(&key)));
                self.apply(move |st| st.set_workspace(&id, &key, !on), |_| None, cx);
            }
            McpOp::Later => {
                let Some(id) = sid else { return };
                let later = self.servers.iter().find(|s| s.id == id).is_some_and(|s| s.workspaces.default_on);
                let known = self.known_workspaces(cx);
                self.apply(move |st| st.set_later(&id, !later, &known), |_| None, cx);
            }
            McpOp::ValueRemove { key } => {
                if let Some(pg) = self.page.as_mut() {
                    pg.values.retain(|(k, _)| *k != key);
                }
            }
            McpOp::ValueAdd { key, value } => self.add_value(key, value, cx),
            McpOp::Copy { key } => {
                let Some(d) = self.discovered.iter().find(|d| d.key == key).cloned() else { return };
                self.confirm_move = None;
                self.apply(move |st| agent_configs::copy(st, &d), |s: &McpServer| Some(tf("mcp.copied", &[("name", &catalog::title(&s.name))])), cx);
            }
            McpOp::AskMove { key } => self.confirm_move = Some(key),
            McpOp::MoveNo => self.confirm_move = None,
            // A setting of the app, not a server of the list: new sessions follow it.
            McpOp::CosmoServer => self.state.update(cx, |s, cx| {
                s.config.cosmo_mcp_server = !s.config.cosmo_mcp_server;
                s.save_config();
                cx.notify();
            }),
            McpOp::MoveYes { key } => {
                let Some(d) = self.discovered.iter().find(|d| d.key == key).cloned() else { return };
                self.confirm_move = None;
                self.apply(move |st| agent_configs::move_to(st, &d), |(s, _): &(McpServer, Vec<PathBuf>)| Some(tf("mcp.moved", &[("name", &catalog::title(&s.name))])), cx);
            }
        }
        cx.notify();
    }
}
