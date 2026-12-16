//! The app's side of the `cosmo` CLI's control requests
//! (`cosmo_core::control`): terminal / agent / repo / file commands
//! and the notification, window title and reload-config calls. What
//! only needs the shared state is answered here; what needs the window or
//! a slow job comes back as an [`AppAction`] for the root view.

use crate::places::terminal::shell_name;
use crate::state::{AppState, Place, UiRequest};
use cosmo_core::control::{ErrorBody, Request, param_str};
use cosmo_core::git::same_path;
use cosmo_core::shells::{Shell, Shells};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// What the root view does for a request.
pub enum AppAction {
    Notify { title: String, body: Option<String>, sound: String },
    Reload,
    Title(Option<String>),
    OpenFile { path: PathBuf, line: Option<u32>, focus: bool },
    Ports { root: PathBuf, all: bool },
}

pub enum Reply {
    Value(Value),
    App(AppAction),
    /// Answered later from [`crate::control_panes::tick`] (a wait).
    Later,
}

fn err(code: &str, message: impl Into<String>) -> ErrorBody {
    ErrorBody { code: code.into(), message: message.into() }
}

/// The open workspace a request is about: the caller's (or the one it
/// names), else the one on screen.
fn workspace(s: &AppState, req: &Request, named: Option<&str>) -> Result<PathBuf, ErrorBody> {
    let want = named.map(PathBuf::from).or_else(|| req.workspace.clone());
    if let Some(w) = want
        && let Some(root) = s.order.iter().find(|r| cosmo_core::git::inside(&w, r)).cloned()
    {
        return Ok(root);
    }
    s.ws.as_ref().map(|w| w.root.clone()).ok_or_else(|| err("no_workspace", "no workspace is open"))
}

fn lines_tail(lines: Vec<String>, limit: Option<u64>) -> Vec<String> {
    let mut lines = lines;
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    match limit {
        Some(n) if (n as usize) < lines.len() => lines.split_off(lines.len() - n as usize),
        _ => lines,
    }
}

/// A terminal of `shells`. One whose shell is still starting counts as
/// running (`starting` says so; what is sent to it waits for it).
fn terminal_json(shells: &Shells, sh: &Shell) -> Value {
    json!({
        "id": sh.id(),
        "n": sh.entry.n,
        "name": shell_name(&sh.entry),
        "cwd": sh.entry.cwd,
        "running": shells.live(sh.id()),
        "starting": shells.starting(sh.id()),
        "title": sh.session.as_ref().map(|t| t.title()).unwrap_or_default(),
        "error": sh.error,
    })
}

fn run_json(r: &cosmo_core::orchestrator::RunInfo) -> Value {
    json!({
        "id": r.id,
        "title": r.title,
        "agent": r.agent.id(),
        "agent_name": r.agent.label(),
        "state": format!("{:?}", r.state).to_lowercase(),
        "live": r.state.is_live(),
        "needs_you": r.state.needs_you(),
        "unseen": r.unseen,
        "role": r.role,
        "model": r.model,
        "branch": r.branch,
        "cwd": r.cwd,
        "task": r.task_id,
        "crew": r.crew_id,
        "parent": r.parent,
        "started": r.started,
        "last_line": r.last_line,
    })
}

/// Answer one request.
pub fn answer(s: &mut AppState, req: &Request) -> Result<Reply, ErrorBody> {
    let p = &req.params;
    let v = |v: Value| Ok(Reply::Value(v));
    // Workspace / tab / pane / agent / layout / event methods.
    if crate::control_panes::handles(&req.method) {
        return crate::control_panes::answer(s, req);
    }
    match req.method.as_str() {
        "app.ping" => v(json!({ "version": env!("CARGO_PKG_VERSION"), "pid": std::process::id(), "protocol": 2 })),
        "workspace.list" => {
            let active = s.ws.as_ref().map(|w| w.root.clone());
            let list: Vec<Value> = s
                .open_list()
                .iter()
                .map(|w| {
                    let live = w.runs.iter().filter(|r| r.state.is_live()).count();
                    json!({
                        "root": w.root(),
                        "name": w.ws.name(),
                        "active": active.as_deref().is_some_and(|a| same_path(a, w.root())),
                        "agents": live,
                        "terminals": w.shells.map(|x| x.list().len()).unwrap_or(0),
                    })
                })
                .collect();
            v(Value::Array(list))
        }
        "workspace.open" => {
            let path = PathBuf::from(param_str(p, "path")?);
            if !path.is_dir() {
                return Err(err("not_found", format!("{} is not a folder", path.display())));
            }
            s.request(UiRequest::OpenPath(path.clone()));
            v(json!({ "root": path }))
        }
        "workspace.show" => {
            let root = workspace(s, req, p.get("root").and_then(Value::as_str))?;
            let list = s.open_list();
            let w = list.iter().find(|w| same_path(w.root(), &root)).ok_or_else(|| err("not_found", "not open"))?;
            v(json!({
                "root": w.root(),
                "name": w.ws.name(),
                "git": w.ws.is_git(),
                "agents": w.runs.len(),
                "live_agents": w.runs.iter().filter(|r| r.state.is_live()).count(),
                "terminals": w.shells.map(|x| x.list().len()).unwrap_or(0),
                "open_inbox": w.inbox.iter().filter(|i| i.state == cosmo_core::inbox::InboxState::Open).count(),
            }))
        }
        "terminal.list" => {
            let root = workspace(s, req, None)?;
            let list = s.shells_at(&root).map(|x| x.list().iter().map(|sh| terminal_json(x, sh)).collect()).unwrap_or_default();
            v(Value::Array(list))
        }
        "terminal.show" | "terminal.read" | "terminal.send" => {
            let root = workspace(s, req, None)?;
            let id = param_str(p, "id")?.to_string();
            let shells = s.shells_at(&root).ok_or_else(|| err("no_workspace", "no terminals"))?;
            let sh = shells.get(&id).ok_or_else(|| err("not_found", format!("no terminal {id}")))?;
            match req.method.as_str() {
                "terminal.show" => {
                    let mut j = terminal_json(shells, sh);
                    j["quiet_ms"] = json!(sh.session.as_ref().and_then(|t| t.quiet_for()).map(|d| d.as_millis() as u64).unwrap_or(0));
                    v(j)
                }
                "terminal.read" => {
                    let lines = sh.session.as_ref().map(|t| t.lines()).unwrap_or_default();
                    v(json!({ "lines": lines_tail(lines, p.get("limit").and_then(Value::as_u64)) }))
                }
                _ => {
                    // A shell still starting gets it once it runs.
                    if sh.session.is_none() && !shells.starting(&id) {
                        return Err(err("failed", "the terminal is not running"));
                    }
                    let text = p.get("text").and_then(Value::as_str).unwrap_or_default();
                    if !text.is_empty() {
                        shells.paste(&id, text);
                    }
                    if p.get("enter").and_then(Value::as_bool) == Some(true) {
                        shells.input(&id, b"\r");
                    }
                    v(json!({}))
                }
            }
        }
        "terminal.create" => {
            let root = workspace(s, req, None)?;
            let cwd = p.get("cwd").and_then(Value::as_str).map(PathBuf::from).unwrap_or_else(|| root.clone());
            let shells = s.shells_at(&root).ok_or_else(|| err("no_workspace", "no terminals"))?;
            let id = shells.open(&cwd).map_err(|e| err("failed", format!("{e:#}")))?;
            if p.get("focus").and_then(Value::as_bool) == Some(true) {
                focus_terminal(s, &root, &id);
            }
            s.changed();
            v(json!({ "id": id }))
        }
        "terminal.split" => {
            let root = workspace(s, req, None)?;
            let id = param_str(p, "id")?.to_string();
            let axis = match p.get("direction").and_then(Value::as_str).unwrap_or("right") {
                "right" => cosmo_core::panes::Axis::Row,
                "down" => cosmo_core::panes::Axis::Column,
                other => return Err(err("invalid_params", format!("direction `{other}`: right or down"))),
            };
            let shells = s.shells_at(&root).ok_or_else(|| err("no_workspace", "no terminals"))?;
            let new = shells.split(&id, axis).map_err(|e| err("not_found", format!("{e:#}")))?;
            s.changed();
            v(json!({ "id": new }))
        }
        "terminal.focus" => {
            let root = workspace(s, req, None)?;
            let id = param_str(p, "id")?.to_string();
            if s.shells_at(&root).and_then(|x| x.get(&id)).is_none() {
                return Err(err("not_found", format!("no terminal {id}")));
            }
            focus_terminal(s, &root, &id);
            v(json!({}))
        }
        "terminal.rename" => {
            let root = workspace(s, req, None)?;
            let id = param_str(p, "id")?.to_string();
            let name = p.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
            let shells = s.shells_at(&root).ok_or_else(|| err("no_workspace", "no terminals"))?;
            if shells.get(&id).is_none() {
                return Err(err("not_found", format!("no terminal {id}")));
            }
            shells.rename(&id, Some(&name));
            s.changed();
            v(json!({}))
        }
        "terminal.close" => {
            let root = workspace(s, req, None)?;
            let id = param_str(p, "id")?.to_string();
            let shells = s.shells_at(&root).ok_or_else(|| err("no_workspace", "no terminals"))?;
            if shells.get(&id).is_none() {
                return Err(err("not_found", format!("no terminal {id}")));
            }
            shells.close(&id);
            s.changed();
            v(json!({}))
        }
        "agent.list" => {
            let root = workspace(s, req, None)?;
            let list = s.open_list().iter().find(|w| same_path(w.root(), &root)).map(|w| w.runs.iter().map(run_json).collect()).unwrap_or_default();
            v(Value::Array(list))
        }
        "agent.show" | "agent.read" | "agent.send" | "agent.focus" => {
            let root = workspace(s, req, None)?;
            let id = param_str(p, "id")?.to_string();
            let run = s.open_list().iter().find(|w| same_path(w.root(), &root)).and_then(|w| w.run(&id).cloned()).ok_or_else(|| err("not_found", format!("no session {id}")))?;
            match req.method.as_str() {
                "agent.show" => v(run_json(&run)),
                "agent.read" => {
                    let lines = s.orch_at(&root).map(|o| o.log(&id)).unwrap_or_default();
                    v(json!({ "lines": lines_tail(lines, p.get("limit").and_then(Value::as_u64)) }))
                }
                "agent.send" => {
                    let text = param_str(p, "text")?.to_string();
                    let o = s.orch_at(&root).ok_or_else(|| err("no_workspace", "no agents"))?;
                    o.send_to_session(&id, &text).map_err(|e| err("failed", format!("{e:#}")))?;
                    s.changed();
                    v(json!({}))
                }
                _ => {
                    s.activate(&root);
                    s.selected_run = Some(id);
                    s.place = Place::Agents;
                    v(json!({}))
                }
            }
        }
        "file.open" | "file.diff" => {
            let path = PathBuf::from(param_str(p, "path")?);
            if !path.exists() {
                return Err(err("not_found", format!("{} does not exist", path.display())));
            }
            if req.method == "file.diff" {
                if let Some(root) = s.order.iter().find(|r| cosmo_core::git::inside(&path, r)).cloned() {
                    s.activate(&root);
                }
                s.place = Place::Git(crate::state::GitView::Changes);
                return v(json!({}));
            }
            let line = p.get("line").and_then(Value::as_u64).map(|l| l as u32);
            Ok(Reply::App(AppAction::OpenFile { path, line, focus: p.get("focus").and_then(Value::as_bool) == Some(true) }))
        }
        "notification.show" => Ok(Reply::App(AppAction::Notify {
            title: param_str(p, "title")?.to_string(),
            body: p.get("body").and_then(Value::as_str).map(str::to_string),
            sound: p.get("sound").and_then(Value::as_str).unwrap_or("none").to_string(),
        })),
        "config.reload" => Ok(Reply::App(AppAction::Reload)),
        "window.title" => Ok(Reply::App(AppAction::Title(p.get("title").and_then(Value::as_str).map(str::to_string)))),
        "automation.run" => {
            let id = param_str(p, "id")?;
            let rerun = p.get("rerun").and_then(Value::as_str);
            let run = crate::automations::run_now(s, id, rerun).map_err(|e| err("failed", e))?;
            v(serde_json::to_value(&run).unwrap_or_default())
        }
        "ports.list" => {
            let root = workspace(s, req, None)?;
            Ok(Reply::App(AppAction::Ports { root, all: p.get("all").and_then(Value::as_bool) == Some(true) }))
        }
        other if cosmo_core::control::known(other) => Err(err("failed", format!("{other} is not handled"))),
        other => Err(err("unknown_method", format!("unknown method `{other}`"))),
    }
}

fn focus_terminal(s: &mut AppState, root: &Path, id: &str) {
    s.activate(root);
    s.selected_shell = Some(id.to_string());
    s.place = Place::Terminal;
}

/// Window title template: `{workspace}`, `{branch}`, `{agent}` (the
/// session on screen), `{needs}` (sessions that need the user); `{{` and
/// `}}` are braces. Empty: "Cosmo".
pub fn window_title(template: &str, workspace: &str, branch: &str, agent: &str, needs: usize) -> String {
    if template.trim().is_empty() {
        return "Cosmo".into();
    }
    let out = template
        .replace("{{", "\u{1}")
        .replace("}}", "\u{2}")
        .replace("{workspace}", workspace)
        .replace("{branch}", branch)
        .replace("{agent}", agent)
        .replace("{needs}", &needs.to_string())
        .replace('\u{1}', "{")
        .replace('\u{2}', "}");
    let out = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let out = out.trim_matches(|c: char| c == '\u{b7}' || c == '-' || c == ':' || c.is_whitespace()).to_string();
    if out.is_empty() { "Cosmo".into() } else { out }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_titles_fill_the_template() {
        assert_eq!(window_title("", "shop", "main", "Claude", 0), "Cosmo");
        assert_eq!(window_title("{workspace} \u{b7} {branch}", "shop", "feat", "", 2), "shop \u{b7} feat");
        assert_eq!(window_title("{workspace} \u{b7} {agent}", "shop", "", "", 0), "shop");
        assert_eq!(window_title("{{x}} {needs}", "", "", "", 3), "{x} 3");
    }

    #[test]
    fn read_trims_blank_tail_and_limits() {
        let l = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(lines_tail(l(&["a", "b", "c", "", ""]), Some(2)), l(&["b", "c"]));
        assert_eq!(lines_tail(l(&["a", ""]), None), l(&["a"]));
    }
}
