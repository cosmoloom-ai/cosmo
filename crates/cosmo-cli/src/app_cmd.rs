//! Commands that talk to the running app (CLI reference: terminals,
//! agents by id, repos, files, ports; `notification show`, window
//! title, `server reload-config`, `api schema`). They go through
//! [`cosmo_core::control`]; every one prints text, or JSON with `--json`
//! (`.result`), and fails with exit code 1 (app error) or 2
//! (usage).

use crate::{Ctx, Usage, json_mode, opt, print_json};
use anyhow::{Result, anyhow, bail};
use cosmo_core::control::{self, CallError};
use serde_json::{Value, json};
use std::path::Path;
use std::time::{Duration, Instant};

const CALL_TIMEOUT: Duration = Duration::from_secs(15);

/// One call to the app holding the caller's workspace.
pub fn call(c: &Ctx, method: &str, params: Value) -> Result<Value> {
    let list = control::instances();
    let inst = control::pick(&list, Some(&c.root)).ok_or_else(|| anyhow!("{}", CallError::NotRunning))?;
    control::call(&inst, method, params, Some(&c.root), CALL_TIMEOUT).map_err(|e| anyhow!("{e}"))
}

fn lines_of(v: &Value) -> Vec<String> {
    v["lines"].as_array().map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default()
}

fn need<'a>(words: &'a [String], i: usize, usage: &str) -> Result<&'a str> {
    words.get(i).map(String::as_str).ok_or_else(|| Usage(usage.into()).into())
}

/// Words (positional arguments) without flags and their values.
fn words(rest: &[String], valued: &[&str]) -> Vec<String> {
    let mut out = vec![];
    let mut skip = false;
    for a in rest {
        if skip {
            skip = false;
            continue;
        }
        if valued.contains(&a.as_str()) {
            skip = true;
        } else if !a.starts_with("--") {
            out.push(a.clone());
        }
    }
    out
}

const TERMINAL_USAGE: &str = "usage: cosmo terminal list | show <id> | read <id> [--limit N] | send <id> <text> [--enter] | \
wait <id> [--for idle|exit] [--quiet-ms N] [--timeout-ms N] | create [--cwd PATH] [--focus] | split <id> [--direction right|down] | focus <id> | rename <id> <name>|--clear | close <id>";

/// `cosmo terminal …` (terminal commands).
pub fn terminal(c: &Ctx, rest: &[String]) -> Result<()> {
    let sub = rest.first().map(String::as_str).unwrap_or("list");
    let args = rest.get(1..).unwrap_or_default();
    let w = words(args, &["--limit", "--for", "--quiet-ms", "--timeout-ms", "--cwd", "--direction"]);
    let has = |f: &str| args.iter().any(|a| a == f);
    match sub {
        "list" | "ls" => {
            let v = call(c, "terminal.list", json!({}))?;
            if json_mode() {
                return print_json(&v);
            }
            let list = v.as_array().cloned().unwrap_or_default();
            if list.is_empty() {
                println!("No terminals.");
            }
            for t in list {
                println!("{}  {}  {}  {}", t["id"].as_str().unwrap_or(""), t["name"].as_str().unwrap_or(""), if t["running"].as_bool() == Some(true) { "running" } else { "exited" }, t["cwd"].as_str().unwrap_or(""));
            }
            Ok(())
        }
        "show" => {
            let id = need(&w, 0, TERMINAL_USAGE)?;
            let v = call(c, "terminal.show", json!({ "id": id }))?;
            if json_mode() {
                return print_json(&v);
            }
            println!("{}  {}  quiet {} ms  {}", v["id"].as_str().unwrap_or(""), v["name"].as_str().unwrap_or(""), v["quiet_ms"], v["cwd"].as_str().unwrap_or(""));
            Ok(())
        }
        "read" => {
            let id = need(&w, 0, TERMINAL_USAGE)?;
            let limit = opt(args, "--limit").and_then(|v| v.parse::<u64>().ok());
            let v = call(c, "terminal.read", json!({ "id": id, "limit": limit }))?;
            if json_mode() {
                return print_json(&v);
            }
            for l in lines_of(&v) {
                println!("{l}");
            }
            Ok(())
        }
        "send" => {
            let id = need(&w, 0, TERMINAL_USAGE)?;
            let text = w.get(1..).unwrap_or_default().join(" ");
            if text.is_empty() && !has("--enter") {
                bail!(Usage(TERMINAL_USAGE.into()));
            }
            call(c, "terminal.send", json!({ "id": id, "text": text, "enter": has("--enter") }))?;
            done_json()
        }
        "wait" => {
            let id = need(&w, 0, TERMINAL_USAGE)?.to_string();
            let what = opt(args, "--for").unwrap_or_else(|| "idle".into());
            let quiet = opt(args, "--quiet-ms").and_then(|v| v.parse::<u64>().ok()).unwrap_or(1500);
            let timeout = Duration::from_millis(opt(args, "--timeout-ms").and_then(|v| v.parse().ok()).unwrap_or(120_000));
            wait_until(timeout, || {
                let v = call(c, "terminal.show", json!({ "id": id }));
                Ok(match what.as_str() {
                    // A closed terminal is gone from the list.
                    "exit" => v.is_err() || v.as_ref().is_ok_and(|v| v["running"].as_bool() == Some(false)),
                    "idle" | "tui-idle" => v?["quiet_ms"].as_u64().unwrap_or(0) >= quiet,
                    other => bail!(Usage(format!("unknown --for {other}: use idle or exit"))),
                })
            })
        }
        "create" | "new" => {
            let cwd = opt(args, "--cwd").map(|p| std::path::absolute(&p).unwrap_or(p.into()));
            let v = call(c, "terminal.create", json!({ "cwd": cwd, "focus": has("--focus") }))?;
            if json_mode() {
                return print_json(&v);
            }
            println!("{}", v["id"].as_str().unwrap_or(""));
            Ok(())
        }
        "split" => {
            let id = need(&w, 0, TERMINAL_USAGE)?;
            let dir = opt(args, "--direction").unwrap_or_else(|| "right".into());
            let v = call(c, "terminal.split", json!({ "id": id, "direction": dir }))?;
            if json_mode() {
                return print_json(&v);
            }
            println!("{}", v["id"].as_str().unwrap_or(""));
            Ok(())
        }
        "rename" | "set-pane-title" | "set-title" => {
            let id = need(&w, 0, TERMINAL_USAGE)?;
            let name = if has("--clear") { String::new() } else { w.get(1..).unwrap_or_default().join(" ") };
            if name.trim().is_empty() && !has("--clear") {
                bail!(Usage(TERMINAL_USAGE.into()));
            }
            call(c, "terminal.rename", json!({ "id": id, "name": name }))?;
            done_json()
        }
        "focus" | "switch" => {
            call(c, "terminal.focus", json!({ "id": need(&w, 0, TERMINAL_USAGE)? }))?;
            done_json()
        }
        "close" => {
            call(c, "terminal.close", json!({ "id": need(&w, 0, TERMINAL_USAGE)? }))?;
            done_json()
        }
        _ => bail!(Usage(TERMINAL_USAGE.into())),
    }
}

/// Poll `done` until it says yes or the time is up (exit 1 then).
fn wait_until(timeout: Duration, mut done: impl FnMut() -> Result<bool>) -> Result<()> {
    let deadline = Instant::now() + timeout;
    loop {
        if done()? {
            return done_json();
        }
        if Instant::now() >= deadline {
            bail!("timed out");
        }
        std::thread::sleep(Duration::from_millis(300));
    }
}

fn done_json() -> Result<()> {
    if json_mode() {
        print_json(&json!({ "ok": true }))?;
    }
    Ok(())
}

const AGENT_USAGE: &str = "usage: cosmo agent installed | list | show <id> | read <id> [--limit N] | send <id> <text> | wait <id> [--for idle|done] [--timeout-ms N] | focus <id>
       (start | get | prompt | wait --until | read --source | send-keys | rename; see `cosmo agent start --help`)";

/// `cosmo agent …` (agents by id).
pub fn agent(c: &Ctx, rest: &[String]) -> Result<()> {
    let sub = rest.first().map(String::as_str).unwrap_or("list");
    let args = rest.get(1..).unwrap_or_default();
    let w = words(args, &["--limit", "--for", "--timeout-ms"]);
    // Automation verbs (and its `read` / `wait` options).
    let api_flags = ["--source", "--lines", "--format", "--ansi", "--until", "--timeout"];
    let api = match sub {
        "start" | "get" | "prompt" | "send-keys" | "rename" | "explain" | "manifests" => true,
        "read" | "wait" => args.iter().any(|a| api_flags.iter().any(|f| a == f || a.starts_with(&format!("{f}=")))),
        _ => false,
    };
    if api {
        return crate::pane_cmd::agent(c, sub, args);
    }
    match sub {
        "installed" => {
            let cfg = cosmo_core::config::AppConfig::load();
            let list: Vec<Value> = cosmo_core::providers::AgentKind::all()
                .filter(|k| cosmo_core::providers::detect::check(&cfg.provider(*k)))
                .map(|k| json!({ "id": k.id(), "name": k.label(), "command": cfg.provider(k).command }))
                .collect();
            if json_mode() {
                return print_json(&Value::Array(list));
            }
            for a in list {
                println!("{}\t{}", a["id"].as_str().unwrap_or(""), a["name"].as_str().unwrap_or(""));
            }
            Ok(())
        }
        "list" | "ls" => {
            let v = call(c, "agent.list", json!({}))?;
            if json_mode() {
                return print_json(&v);
            }
            let list = v["agents"].as_array().cloned().unwrap_or_default();
            if list.is_empty() {
                println!("No agent sessions.");
            }
            for r in list {
                let name = r["name"].as_str().map(|n| format!(" ({n})")).unwrap_or_default();
                println!("{}  {}  {}  {}  {}{name}", r["id"].as_str().unwrap_or(""), r["handle"].as_str().unwrap_or(""), r["status"].as_str().unwrap_or(""), r["kind"].as_str().unwrap_or(""), r["title"].as_str().unwrap_or(""));
            }
            Ok(())
        }
        "show" => {
            let v = call(c, "agent.show", json!({ "id": need(&w, 0, AGENT_USAGE)? }))?;
            if json_mode() {
                return print_json(&v);
            }
            for (k, val) in v.as_object().into_iter().flatten() {
                println!("{k}: {}", val.as_str().map(str::to_string).unwrap_or_else(|| val.to_string()));
            }
            Ok(())
        }
        "read" => {
            let limit = opt(args, "--limit").and_then(|v| v.parse::<u64>().ok());
            let v = call(c, "agent.read", json!({ "id": need(&w, 0, AGENT_USAGE)?, "limit": limit }))?;
            if json_mode() {
                return print_json(&v);
            }
            for l in lines_of(&v) {
                println!("{l}");
            }
            Ok(())
        }
        "send" => {
            let id = need(&w, 0, AGENT_USAGE)?;
            let text = w.get(1..).unwrap_or_default().join(" ");
            if text.trim().is_empty() {
                bail!(Usage(AGENT_USAGE.into()));
            }
            call(c, "agent.send", json!({ "id": id, "text": text }))?;
            done_json()
        }
        "wait" => {
            let id = need(&w, 0, AGENT_USAGE)?.to_string();
            let what = opt(args, "--for").unwrap_or_else(|| "idle".into());
            let timeout = Duration::from_millis(opt(args, "--timeout-ms").and_then(|v| v.parse().ok()).unwrap_or(600_000));
            wait_until(timeout, || {
                let v = call(c, "agent.show", json!({ "id": id }))?;
                let state = v["state"].as_str().unwrap_or_default().to_string();
                Ok(match what.as_str() {
                    "done" => !v["live"].as_bool().unwrap_or(false),
                    "idle" => matches!(state.as_str(), "idle" | "done" | "failed" | "stopped" | "waiting"),
                    other => bail!(Usage(format!("unknown --for {other}: use idle or done"))),
                })
            })
        }
        "focus" => {
            call(c, "agent.focus", json!({ "id": need(&w, 0, AGENT_USAGE)? }))?;
            done_json()
        }
        _ => bail!(Usage(AGENT_USAGE.into())),
    }
}

const REPO_USAGE: &str = "usage: cosmo repo list | add <path> | show [path]";

/// `cosmo repo …` (repo commands; Cosmo's repos are its open workspaces).
pub fn repo(c: &Ctx, rest: &[String]) -> Result<()> {
    let sub = rest.first().map(String::as_str).unwrap_or("list");
    let w = words(rest.get(1..).unwrap_or_default(), &[]);
    match sub {
        "list" | "ls" => {
            let v = call(c, "workspace.list", json!({}))?;
            if json_mode() {
                return print_json(&v);
            }
            for r in v["workspaces"].as_array().cloned().unwrap_or_default() {
                println!("{}{}  {}  {}", if r["active"].as_bool() == Some(true) { "* " } else { "  " }, r["handle"].as_str().unwrap_or(""), r["name"].as_str().unwrap_or(""), r["root"].as_str().unwrap_or(""));
            }
            Ok(())
        }
        "add" | "open" => {
            let p = need(&w, 0, REPO_USAGE)?;
            let abs = std::path::absolute(p).unwrap_or_else(|_| p.into());
            if !abs.is_dir() {
                bail!("{} is not a folder", abs.display());
            }
            let v = call(c, "workspace.open", json!({ "path": abs }))?;
            if json_mode() {
                return print_json(&v);
            }
            println!("{}", v["root"].as_str().unwrap_or(""));
            Ok(())
        }
        "show" => {
            let root = w.first().map(|p| std::path::absolute(p).unwrap_or_else(|_| p.into()));
            let v = call(c, "workspace.show", json!({ "root": root }))?;
            print_object(&v)
        }
        _ => bail!(Usage(REPO_USAGE.into())),
    }
}

fn print_object(v: &Value) -> Result<()> {
    if json_mode() {
        return print_json(v);
    }
    for (k, val) in v.as_object().into_iter().flatten() {
        println!("{k}: {}", val.as_str().map(str::to_string).unwrap_or_else(|| val.to_string()));
    }
    Ok(())
}

const FILE_USAGE: &str = "usage: cosmo file open <path> [--line N] [--focus] | diff <path>";

/// `cosmo file …` (file commands).
pub fn file(c: &Ctx, rest: &[String]) -> Result<()> {
    let sub = rest.first().map(String::as_str).unwrap_or_default();
    let args = rest.get(1..).unwrap_or_default();
    let w = words(args, &["--line", "--column"]);
    let path = need(&w, 0, FILE_USAGE)?;
    let abs = std::path::absolute(path).unwrap_or_else(|_| path.into());
    match sub {
        "open" => {
            let line = opt(args, "--line").and_then(|v| v.parse::<u64>().ok());
            call(c, "file.open", json!({ "path": abs, "line": line, "focus": args.iter().any(|a| a == "--focus") }))?;
            done_json()
        }
        "diff" => {
            call(c, "file.diff", json!({ "path": abs }))?;
            done_json()
        }
        _ => bail!(Usage(FILE_USAGE.into())),
    }
}

/// `cosmo notification show <title> [--body TEXT] [--sound none|done|request]`.
pub fn notification(c: &Ctx, rest: &[String]) -> Result<()> {
    const USAGE: &str = "usage: cosmo notification show <title> [--body TEXT] [--sound none|done|request]";
    if rest.first().map(String::as_str) != Some("show") {
        bail!(Usage(USAGE.into()));
    }
    let args = &rest[1..];
    let title = words(args, &["--body", "--sound"]).join(" ");
    if title.trim().is_empty() {
        bail!(Usage(USAGE.into()));
    }
    let sound = opt(args, "--sound").unwrap_or_else(|| "none".into());
    if !["none", "done", "request"].contains(&sound.as_str()) {
        bail!(Usage(USAGE.into()));
    }
    call(c, "notification.show", json!({ "title": title, "body": opt(args, "--body"), "sound": sound }))?;
    done_json()
}

/// `cosmo window title [TEXT]` (`window_title.set` / `.clear`).
pub fn window(c: &Ctx, rest: &[String]) -> Result<()> {
    if rest.first().map(String::as_str) != Some("title") {
        bail!(Usage("usage: cosmo window title [TEXT]   (no text: back to the template)".into()));
    }
    let text = rest[1..].join(" ");
    call(c, "window.title", json!({ "title": if text.is_empty() { Value::Null } else { Value::String(text) } }))?;
    done_json()
}

/// `cosmo ports [--all]`: the workspace's listening ports (`ports`).
/// Without the app, the workspace and its worktrees are matched directly.
pub fn ports(c: &Ctx, rest: &[String]) -> Result<()> {
    let all = rest.iter().any(|a| a == "--all");
    let v = match call(c, "ports.list", json!({ "all": all })) {
        Ok(v) => v,
        Err(_) => {
            let mut folders = vec![c.root.clone()];
            folders.extend(cosmo_core::worktrees::list(&c.root).into_iter().map(|w| w.path));
            let list = cosmo_core::ports::listeners();
            if all {
                serde_json::to_value(list)?
            } else {
                serde_json::to_value(cosmo_core::ports::attribute(list, &folders))?
            }
        }
    };
    if json_mode() {
        return print_json(&v);
    }
    let rows = v.as_array().cloned().unwrap_or_default();
    if rows.is_empty() {
        println!("No listening ports.");
    }
    for p in rows {
        let pid = p["pid"].as_u64().map(|p| p.to_string()).unwrap_or_else(|| "-".into());
        println!("{:>5}  {:<15}  pid {:<7} {:<18} {}", p["port"], p["address"].as_str().unwrap_or(""), pid, p["process"].as_str().unwrap_or(""), p["owner"].as_str().unwrap_or(""));
    }
    Ok(())
}

/// `cosmo config reload | path | defaults | check`.
pub fn config(c: &Ctx, rest: &[String]) -> Result<()> {
    match rest.first().map(String::as_str).unwrap_or("path") {
        "reload" => {
            let v = call(c, "config.reload", json!({}))?;
            if json_mode() {
                return print_json(&v);
            }
            let warnings = v["warnings"].as_array().cloned().unwrap_or_default();
            if warnings.is_empty() {
                println!("Reloaded.");
            }
            for w in warnings {
                eprintln!("warning: {}", w.as_str().unwrap_or(""));
            }
            Ok(())
        }
        "path" => {
            println!("{}", cosmo_core::config::AppConfig::dir().display());
            Ok(())
        }
        // `--default-config`: every setting with its default.
        "defaults" => print_json(&serde_json::to_value(cosmo_core::config::AppConfig::default())?),
        "check" => {
            let warnings = cosmo_core::config::check_files();
            if json_mode() {
                return print_json(&json!({ "warnings": warnings }));
            }
            if warnings.is_empty() {
                println!("No problems found.");
            }
            for w in &warnings {
                println!("warning: {w}");
            }
            if warnings.is_empty() { Ok(()) } else { bail!("{} problem(s)", warnings.len()) }
        }
        _ => bail!(Usage("usage: cosmo config reload | path | defaults | check".into())),
    }
}

/// `cosmo keys path | reset` (`config reset-keys`).
pub fn keys(rest: &[String]) -> Result<()> {
    match rest.first().map(String::as_str).unwrap_or("path") {
        "path" => {
            println!("{}", cosmo_core::keybindings::path().display());
            Ok(())
        }
        "reset" => {
            match cosmo_core::keybindings::reset_all()? {
                Some(b) => println!("Shortcuts reset; the old file is {}", b.display()),
                None => println!("No custom shortcuts."),
            }
            Ok(())
        }
        _ => bail!(Usage("usage: cosmo keys path | reset".into())),
    }
}

/// `cosmo api schema [--json] [--output PATH]` (`api schema`).
pub fn api(rest: &[String]) -> Result<()> {
    if rest.first().map(String::as_str) != Some("schema") {
        bail!(Usage("usage: cosmo api schema [--json] [--output PATH]".into()));
    }
    let full = json_mode() || rest.iter().any(|a| a == "--json");
    let text = if full {
        serde_json::to_string_pretty(&control::schema_json())?
    } else {
        let mut s = String::new();
        for m in control::all_methods() {
            s.push_str(&format!("{:<20} {}\n", m.name, m.summary));
            for (n, ty, req, d) in m.params {
                s.push_str(&format!("    {n}{}: {ty}  {d}\n", if *req { "" } else { "?" }));
            }
        }
        s
    };
    match opt(rest, "--output") {
        Some(p) => std::fs::write(Path::new(&p), text).map_err(|e| anyhow!("could not write {p}: {e}")),
        None => {
            print!("{text}");
            if full {
                println!();
            }
            Ok(())
        }
    }
}
