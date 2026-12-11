//! Scripting commands: `cosmo workspace`, `tab`, `pane`, `layout`, `events`,
//! `session`, `report-agent`, the scripting verbs of `cosmo agent` (`start`,
//! `prompt`, `wait`, `send-keys`, `rename`, `get`, `read`, `explain`,
//! `manifests`) and `cosmo app status | ls | commands | shot | do`.
//!
//! Each prints the app's answer as one JSON line (`{"id", "result"}`; a
//! script reads `.result.handle`, `.result.terminal.handle`, …); reads print
//! the terminal's text; input commands print nothing. An error prints the
//! JSON answer on stderr and exits with 1; a usage error exits with 2.
//! Handles: workspace `ws1`, tab `ws1.tab1`, terminal `ws1.term1`, an agent's
//! terminal `ws1.agent1` (terminal and session ids work too).

use crate::{Ctx, Usage};
use anyhow::{Result, bail};
use cosmo_core::control::{self, CallError};
use serde_json::{Map, Value, json};
use std::io::Write;
use std::time::Duration;

/// A command line: words, `--flag value` / `--flag=value` options
/// (repeatable), bare `--switches`, and what follows `--`.
#[derive(Default, Debug)]
struct Line {
    words: Vec<String>,
    options: Vec<(String, String)>,
    switches: Vec<String>,
    tail: Vec<String>,
}

impl Line {
    /// `valued`: the flags that take a value.
    fn parse(args: &[String], valued: &[&str]) -> Line {
        let mut l = Line::default();
        let mut it = args.iter();
        while let Some(arg) = it.next() {
            if arg == "--" {
                l.tail = it.cloned().collect();
                break;
            }
            let Some(flag) = arg.strip_prefix("--") else {
                l.words.push(arg.clone());
                continue;
            };
            if let Some((k, v)) = flag.split_once('=') {
                l.options.push((k.to_string(), v.to_string()));
            } else if valued.contains(&flag) {
                match it.next() {
                    Some(v) => l.options.push((flag.to_string(), v.clone())),
                    None => l.switches.push(flag.to_string()),
                }
            } else {
                l.switches.push(flag.to_string());
            }
        }
        l
    }

    /// The last value of a flag (any of its spellings).
    fn get(&self, names: &[&str]) -> Option<String> {
        self.options.iter().rev().find(|(k, _)| names.contains(&k.as_str())).map(|(_, v)| v.clone())
    }

    fn opt(&self, name: &str) -> Option<String> {
        self.get(&[name])
    }

    fn every(&self, name: &str) -> Vec<String> {
        self.options.iter().filter(|(k, _)| k == name).map(|(_, v)| v.clone()).collect()
    }

    fn has(&self, name: &str) -> bool {
        self.switches.iter().any(|s| s == name)
    }

    fn word(&self, i: usize, usage: &str) -> Result<String> {
        self.words.get(i).cloned().ok_or_else(|| Usage(usage.into()).into())
    }

    /// The words from `i` on, joined with spaces.
    fn rest_from(&self, i: usize) -> String {
        self.words.get(i..).unwrap_or_default().join(" ")
    }

    fn number(&self, name: &str) -> Result<Option<u64>> {
        self.opt(name).map(|v| v.parse::<u64>().map_err(|_| Usage(format!("invalid --{name}: {v}")).into())).transpose()
    }

    fn float(&self, name: &str) -> Result<Option<f64>> {
        self.opt(name).map(|v| v.parse::<f64>().ok().filter(|f| f.is_finite()).ok_or_else(|| Usage(format!("invalid --{name}: {v}")).into())).transpose()
    }

    /// `--focus` / `--no-focus`: the last one wins; no focus by default.
    fn focus(&self) -> bool {
        self.switches.iter().rev().find(|s| *s == "focus" || *s == "no-focus").is_some_and(|s| s == "focus")
    }

    /// A required, non-blank option.
    fn need(&self, names: &[&str]) -> Result<String> {
        self.get(names).filter(|v| !v.trim().is_empty()).ok_or_else(|| Usage(format!("missing required --{}", names[0])).into())
    }
}

/// How long to wait for an answer: the request's own timeout and a margin,
/// or (no timeout: the wait has no end) a month.
fn patience(timeout_ms: Option<u64>) -> Duration {
    timeout_ms.map_or(Duration::from_secs(30 * 24 * 3600), |ms| Duration::from_millis(ms) + Duration::from_secs(10))
}

/// One request to the app. On an error the JSON answer goes to stderr and
/// the process exits with 1.
fn ask(c: &Ctx, method: &str, params: Value, wait: Duration) -> Value {
    let id = format!("cli:{method}");
    let die = |code: &str, message: String| -> ! {
        eprintln!("{}", json!({ "id": id, "error": { "code": code, "message": message } }));
        std::process::exit(1)
    };
    let running = control::instances();
    let Some(app) = control::pick(&running, Some(&c.root)) else { die("not_running", CallError::NotRunning.to_string()) };
    match control::call(&app, method, params, Some(&c.root), wait) {
        Ok(v) => v,
        Err(CallError::App(e)) => die(&e.code, e.message),
        Err(CallError::Timeout) => die("timeout", "Cosmo did not answer in time".into()),
        Err(e) => die("failed", e.to_string()),
    }
}

fn quick(c: &Ctx, method: &str, params: Value) -> Value {
    ask(c, method, params, Duration::from_secs(30))
}

fn print_answer(method: &str, result: &Value) -> Result<()> {
    println!("{}", json!({ "id": format!("cli:{method}"), "result": result }));
    Ok(())
}

/// Ask and print the answer line.
fn run(c: &Ctx, method: &str, params: Value) -> Result<()> {
    let v = quick(c, method, params);
    print_answer(method, &v)
}

fn print_text(v: &Value) -> Result<()> {
    let text = v["text"].as_str().unwrap_or_default();
    let mut out = std::io::stdout();
    out.write_all(text.as_bytes())?;
    if !text.is_empty() && !text.ends_with('\n') {
        out.write_all(b"\n")?;
    }
    Ok(())
}

fn absolute(p: &str) -> String {
    std::path::absolute(p).unwrap_or_else(|_| p.into()).display().to_string()
}

/// The terminal this command runs in (`COSMO_PANE_ID`).
fn here() -> Option<String> {
    std::env::var("COSMO_PANE_ID").ok().filter(|s| !s.is_empty())
}

/// The terminal a command is about: `--current` (needs `COSMO_PANE_ID`),
/// `--pane ID`, or word `i`.
fn terminal_arg(l: &Line, i: Option<usize>) -> Result<Option<String>> {
    if l.has("current") {
        return here().map(Some).ok_or_else(|| Usage("--current needs COSMO_PANE_ID (run it in a Cosmo terminal)".into()).into());
    }
    Ok(l.get(&["pane", "terminal"]).or_else(|| i.and_then(|i| l.words.get(i).cloned())))
}

/// Params naming a terminal, falling back to the calling one in the app.
fn about(l: &Line, i: Option<usize>, more: Value) -> Result<Value> {
    let mut p = more;
    p["terminal"] = json!(terminal_arg(l, i)?);
    if let Some(me) = here() {
        p["caller"] = json!(me);
    }
    Ok(p)
}

/// `--token NAME=VALUE` and `--clear-token NAME`.
fn tokens(l: &Line) -> Result<Value> {
    let mut m = Map::new();
    for t in l.every("token") {
        let (k, v) = t.split_once('=').ok_or_else(|| Usage(format!("--token {t}: use NAME=VALUE")))?;
        m.insert(k.to_string(), json!(v));
    }
    for k in l.every("clear-token") {
        m.insert(k, Value::Null);
    }
    Ok(Value::Object(m))
}

const WORKSPACE_USAGE: &str = "usage: cosmo workspace list | create [--cwd PATH] [--name TEXT] [--focus|--no-focus] | get <ws> | focus <ws> | rename <ws> <name>|--clear | close <ws>
       cosmo workspace annotate <ws> --source ID [--token NAME=VALUE] [--clear-token NAME] [--seq N] [--ttl-ms N]";

/// `cosmo workspace …`.
pub fn workspace(c: &Ctx, rest: &[String]) -> Result<()> {
    let sub = rest.first().map(String::as_str).unwrap_or("list");
    let l = Line::parse(rest.get(1..).unwrap_or_default(), &["cwd", "label", "name", "source", "token", "clear-token", "seq", "ttl-ms"]);
    let ws = || l.word(0, WORKSPACE_USAGE);
    match sub {
        "list" | "ls" => run(c, "workspace.list", json!({})),
        "create" | "new" => run(c, "workspace.create", json!({ "cwd": absolute(&l.opt("cwd").unwrap_or_else(|| ".".into())), "name": l.get(&["name", "label"]), "focus": l.focus() })),
        "get" | "show" => run(c, "workspace.get", json!({ "workspace": ws()? })),
        "focus" => run(c, "workspace.focus", json!({ "workspace": ws()? })),
        "rename" => {
            let name = if l.has("clear") { String::new() } else { l.rest_from(1) };
            run(c, "workspace.rename", json!({ "workspace": ws()?, "name": name }))
        }
        "close" => run(c, "workspace.close", json!({ "workspace": ws()? })),
        "annotate" | "report-metadata" => run(c, "workspace.annotate", json!({ "workspace": ws()?, "source": l.need(&["source"])?, "tokens": tokens(&l)?, "seq": l.number("seq")?, "ttl_ms": l.number("ttl-ms")? })),
        _ => bail!(Usage(WORKSPACE_USAGE.into())),
    }
}

const TAB_USAGE: &str = "usage: cosmo tab list [--workspace WS] | create [--workspace WS] [--cwd PATH] [--name TEXT] [--focus|--no-focus] | get <tab> | focus <tab> | rename <tab> <name>|--clear | close <tab>";

/// `cosmo tab …` (a tab is one terminal layout).
pub fn tab(c: &Ctx, rest: &[String]) -> Result<()> {
    let sub = rest.first().map(String::as_str).unwrap_or("list");
    let l = Line::parse(rest.get(1..).unwrap_or_default(), &["workspace", "cwd", "label", "name"]);
    let tab = || l.word(0, TAB_USAGE);
    match sub {
        "list" | "ls" => run(c, "tab.list", json!({ "workspace": l.opt("workspace") })),
        "create" | "new" => run(c, "tab.create", json!({ "workspace": l.opt("workspace"), "cwd": l.opt("cwd").map(|p| absolute(&p)), "name": l.get(&["name", "label"]), "focus": l.focus() })),
        "get" | "show" => run(c, "tab.get", json!({ "tab": tab()? })),
        "focus" => run(c, "tab.focus", json!({ "tab": tab()? })),
        "rename" => {
            let name = if l.has("clear") { String::new() } else { l.rest_from(1) };
            run(c, "tab.rename", json!({ "tab": tab()?, "name": name }))
        }
        "close" => run(c, "tab.close", json!({ "tab": tab()? })),
        _ => bail!(Usage(TAB_USAGE.into())),
    }
}

const PANE_USAGE: &str = "usage: cosmo pane list [--workspace WS] | current | get <term> | layout | edges | neighbor --direction D   [--pane ID|--current]
  focus <term> | focus --direction left|right|up|down [--pane ID|--current]
  split [<term>] [--direction right|down] [--ratio F] [--cwd PATH] [--focus|--no-focus]
  resize --direction D [--amount F] | swap --direction D | swap <term> --with <term>
  rename <term> <name>|--clear | close <term>
  read <term> [--source visible|recent|recent-unwrapped|detection] [--lines N] [--format text|ansi] [--ansi]
  send-text <term> <text> | send-keys <term> <key> [key ...] | run <term> <command>
  wait-output <term> (--match TEXT | --regex PATTERN) [--source visible|recent] [--lines N] [--timeout MS]
  annotate <term> --source ID [--agent KIND] [--title T|--clear-title] [--agent-label T|--clear-agent-label]
           [--status-text STATUS=TEXT] [--clear-status-text] [--token NAME=VALUE] [--clear-token NAME] [--seq N] [--ttl-ms N]
  report-agent [<term>] --source ID --agent NAME --state idle|working|blocked|unknown [--message T] [--session ID] [--seq N]
  report-agent-session [<term>] --source ID --agent NAME --session ID [--seq N]
  release-agent [<term>] --source ID --agent NAME [--seq N]
      (<term> defaults to COSMO_PANE_ID: the terminal the command runs in)";

const PANE_FLAGS: &[&str] = &[
    "workspace", "pane", "terminal", "direction", "amount", "ratio", "cwd", "with", "source-pane", "target-pane", "source", "lines", "format", "match", "regex", "timeout", "title", "display-agent",
    "agent-label", "state-label", "status-text", "token", "clear-token", "seq", "ttl-ms", "agent", "name", "label", "state", "message", "session", "agent-session-id",
];

/// `cosmo pane …` (a pane is one shell terminal).
pub fn pane(c: &Ctx, rest: &[String]) -> Result<()> {
    let sub = rest.first().map(String::as_str).unwrap_or("list");
    let l = Line::parse(rest.get(1..).unwrap_or_default(), PANE_FLAGS);
    let named = || -> Result<String> { terminal_arg(&l, Some(0))?.ok_or_else(|| Usage(PANE_USAGE.into()).into()) };
    let direction = || l.opt("direction").ok_or_else(|| anyhow::Error::from(Usage("missing required --direction".into())));
    match sub {
        "list" | "ls" => run(c, "pane.list", json!({ "workspace": l.opt("workspace") })),
        "current" => run(c, "pane.get", about(&l, None, json!({}))?),
        "get" | "show" => run(c, "pane.get", json!({ "terminal": named()? })),
        "layout" | "edges" | "neighbor" | "geometry" => {
            let g = quick(c, "pane.geometry", about(&l, None, json!({}))?);
            let shown = match sub {
                "layout" => g["layout"].clone(),
                "edges" => json!({ "terminal": g["terminal"], "edges": g["edges"] }),
                "neighbor" => {
                    let d = direction()?;
                    json!({ "terminal": g["terminal"], "direction": d, "neighbor": g["neighbors"][&d] })
                }
                _ => g,
            };
            print_answer("pane.geometry", &shown)
        }
        "focus" => match l.opt("direction") {
            Some(d) => run(c, "pane.focus", about(&l, None, json!({ "direction": d }))?),
            None => run(c, "pane.focus", json!({ "terminal": named()? })),
        },
        "resize" => run(c, "pane.resize", about(&l, None, json!({ "direction": direction()?, "amount": l.float("amount")? }))?),
        "split" => run(c, "pane.split", about(&l, Some(0), json!({ "direction": l.opt("direction").unwrap_or_else(|| "right".into()), "ratio": l.float("ratio")?, "cwd": l.opt("cwd").map(|p| absolute(&p)), "focus": l.focus() }))?),
        "swap" => {
            let with = l.get(&["with", "target-pane"]);
            let params = match (with, l.opt("direction")) {
                (Some(w), None) => {
                    let first = l.get(&["source-pane"]).map(Some).map_or_else(|| terminal_arg(&l, Some(0)), Ok)?;
                    json!({ "terminal": first, "with": w, "caller": here() })
                }
                (None, Some(d)) => about(&l, None, json!({ "direction": d }))?,
                _ => bail!(Usage("use --direction D, or <term> --with <term>".into())),
            };
            run(c, "pane.swap", params)
        }
        "rename" => {
            let id = l.word(0, PANE_USAGE)?;
            let name = if l.has("clear") { String::new() } else { l.rest_from(1) };
            if name.is_empty() && !l.has("clear") {
                bail!(Usage(PANE_USAGE.into()));
            }
            run(c, "pane.rename", json!({ "terminal": id, "name": name }))
        }
        "close" => {
            quick(c, "pane.close", json!({ "terminal": l.word(0, PANE_USAGE)? }));
            Ok(())
        }
        "read" => print_text(&quick(c, "pane.read", read_params(&l, json!({ "terminal": named()? }))?)),
        "send-text" => {
            quick(c, "pane.input", json!({ "terminal": l.word(0, PANE_USAGE)?, "text": l.rest_from(1) }));
            Ok(())
        }
        "send-keys" => {
            let id = l.word(0, PANE_USAGE)?;
            let keys = l.words.get(1..).unwrap_or_default().to_vec();
            if keys.is_empty() {
                bail!(Usage("usage: cosmo pane send-keys <term> <key> [key ...]".into()));
            }
            quick(c, "pane.input", json!({ "terminal": id, "keys": keys }));
            Ok(())
        }
        "run" => {
            let id = l.word(0, PANE_USAGE)?;
            let command = l.rest_from(1);
            if command.is_empty() {
                bail!(Usage("usage: cosmo pane run <term> <command>".into()));
            }
            quick(c, "pane.input", json!({ "terminal": id, "text": command, "keys": ["enter"] }));
            Ok(())
        }
        "wait-output" | "wait" => {
            let id = l.word(0, PANE_USAGE)?;
            let mut params = json!({ "terminal": id, "source": l.opt("source"), "lines": l.number("lines")?, "timeout_ms": l.number("timeout")? });
            match (l.opt("match"), l.opt("regex")) {
                (Some(t), None) => params["text"] = json!(t),
                (None, Some(r)) => params["regex"] = json!(r),
                _ => bail!(Usage("give one of --match TEXT or --regex PATTERN".into())),
            }
            let v = ask(c, "pane.wait", params, patience(l.number("timeout")?));
            print_answer("pane.wait", &v)
        }
        "annotate" | "report-metadata" => {
            let id = l.word(0, PANE_USAGE)?;
            let mut texts = Map::new();
            for pair in l.every("status-text").into_iter().chain(l.every("state-label")) {
                let (k, v) = pair.split_once('=').ok_or_else(|| Usage(format!("--status-text {pair}: use STATUS=TEXT")))?;
                texts.insert(k.to_string(), json!(v));
            }
            let mut clear = vec![];
            for (flags, field) in [(["clear-title", "clear-title"], "title"), (["clear-agent-label", "clear-display-agent"], "agent_label"), (["clear-status-text", "clear-state-labels"], "status_text")] {
                if flags.iter().any(|f| l.has(f)) {
                    clear.push(field);
                }
            }
            run(
                c,
                "pane.annotate",
                json!({
                    "terminal": id, "source": l.need(&["source"])?, "for_agent": l.opt("agent"),
                    "title": l.opt("title"), "agent_label": l.get(&["agent-label", "display-agent"]),
                    "status_text": texts, "clear": clear, "tokens": tokens(&l)?,
                    "seq": l.number("seq")?, "ttl_ms": l.number("ttl-ms")?,
                }),
            )
        }
        "report-agent" | "report-agent-session" | "release-agent" => self_report(c, sub, &l),
        _ => bail!(Usage(PANE_USAGE.into())),
    }
}

/// An agent (its hook or plugin) about itself, to the terminal it runs in.
/// The wait is short: a report never holds the agent up.
fn self_report(c: &Ctx, sub: &str, l: &Line) -> Result<()> {
    let terminal = terminal_arg(l, Some(0))?.or_else(here).ok_or_else(|| Usage(format!("{sub}: give a terminal or run it in a Cosmo terminal (COSMO_PANE_ID)")))?;
    let mut params = json!({ "terminal": terminal, "source": l.need(&["source"])?, "agent": l.need(&["agent"])?, "seq": l.number("seq")? });
    let session = l.get(&["session", "agent-session-id"]).filter(|s| !s.trim().is_empty());
    let method = match sub {
        "report-agent" => {
            let state = l.need(&["state"])?;
            if cosmo_core::agent_report::ReportState::parse(&state).is_none() {
                bail!(Usage(format!("invalid --state {state}: idle, working, blocked or unknown")));
            }
            params["state"] = json!(state);
            params["message"] = json!(l.opt("message"));
            params["session"] = json!(session);
            "agent.report"
        }
        "report-agent-session" => {
            params["session"] = json!(session.ok_or_else(|| Usage("missing required --session".into()))?);
            "agent.report"
        }
        _ => "agent.release",
    };
    let v = ask(c, method, params, Duration::from_secs(3));
    print_answer(method, &v)
}

/// `cosmo report-agent …`, `report-agent-session …`, `release-agent …`: the
/// same as under `cosmo pane`, for the calling terminal.
pub fn report_agent_top(c: &Ctx, sub: &str, rest: &[String]) -> Result<()> {
    let l = Line::parse(rest, &["pane", "terminal", "source", "agent", "state", "message", "seq", "session", "agent-session-id"]);
    self_report(c, sub, &l)
}

/// `--source`, `--lines`, `--format` / `--ansi` of a read.
fn read_params(l: &Line, mut p: Value) -> Result<Value> {
    if let Some(f) = l.opt("format").filter(|f| f != "text" && f != "ansi") {
        bail!(Usage(format!("invalid --format {f}: text or ansi")));
    }
    p["source"] = json!(l.opt("source").unwrap_or_else(|| "recent".into()));
    if let Some(n) = l.number("lines")? {
        p["lines"] = json!(n);
    }
    let ansi = l.has("ansi") || l.opt("format").as_deref() == Some("ansi");
    p["format"] = json!(if ansi { "ansi" } else { "text" });
    Ok(p)
}

const AGENT_USAGE: &str = "usage: cosmo agent start <name> --kind KIND [--pane TERM] [--cwd PATH] [--prompt TEXT] [--timeout MS]
       cosmo agent start <kind> --name NAME [--pane TERM] [--cwd PATH] [--prompt TEXT] [--timeout MS]
       cosmo agent get <agent> | rename <agent> <name>|--clear | focus <agent>
       cosmo agent prompt <agent> <text> [--wait] [--until STATUS]... [--timeout MS]
       cosmo agent wait <agent> [--until STATUS]... [--timeout MS]
       cosmo agent read <agent> [--source visible|recent|recent-unwrapped|detection] [--lines N] [--format text|ansi] [--ansi]
       cosmo agent send-keys <agent> <key> [key ...]
       cosmo agent explain <agent> [--json|--verbose] | explain --file PATH --agent LABEL [--json|--verbose]
       cosmo agent manifests [--reload] [--json]
  <agent>: its name, its terminal (ws1.agent1) or its session id; for explain also a shell
  terminal with an agent started in it (ws1.term1)";

/// The scripting verbs of `cosmo agent …` (the others are in `app_cmd::agent`).
pub fn agent(c: &Ctx, sub: &str, rest: &[String]) -> Result<()> {
    let l = Line::parse(rest, &["kind", "name", "pane", "terminal", "cwd", "prompt", "timeout", "until", "source", "lines", "format", "file", "agent"]);
    let target = || l.word(0, AGENT_USAGE);
    match sub {
        "explain" => {
            let e = match l.opt("file") {
                Some(path) => {
                    let label = l.opt("agent").ok_or_else(|| Usage("cosmo agent explain --file needs --agent LABEL".into()))?;
                    let text = std::fs::read_to_string(&path).map_err(|e| anyhow::anyhow!("cannot read {path}: {e}"))?;
                    let label = cosmo_core::foreground::lookup(&label).unwrap_or(&label).to_string();
                    cosmo_core::detect::explain(&label, cosmo_core::detect::Screen { text: &text, title: "", progress: "" })
                }
                None => {
                    if l.opt("agent").is_some() {
                        bail!(Usage("--agent goes with --file".into()));
                    }
                    quick(c, "agent.explain", json!({ "agent": target()? }))
                }
            };
            if l.has("json") || crate::json_mode() {
                return crate::print_json(&e);
            }
            println!("{}", cosmo_core::detect::explain_text(&e, l.has("verbose")));
            Ok(())
        }
        "manifests" | "rules" => {
            let v = quick(c, "detect.rules", json!({ "reload": l.has("reload") }));
            if l.has("json") || crate::json_mode() {
                return crate::print_json(&v);
            }
            println!("local rule files: {}", v["dir"].as_str().unwrap_or(""));
            for a in v["agents"].as_array().into_iter().flatten() {
                let warning = a["warning"].as_str().map(|w| format!("  ({w})")).unwrap_or_default();
                println!("{}\t{}\t{}{warning}", a["agent"].as_str().unwrap_or(""), a["origin"].as_str().unwrap_or(""), a["revision"].as_str().unwrap_or("-"));
            }
            Ok(())
        }
        "start" => {
            let first = target()?;
            let (name, kind) = match (l.opt("kind"), l.opt("name")) {
                (Some(kind), None) => (first, kind),
                (None, Some(name)) => (name, first),
                (None, None) => (first.clone(), first),
                (Some(_), Some(_)) => bail!(Usage(AGENT_USAGE.into())),
            };
            let timeout = l.number("timeout")?;
            if timeout.is_some_and(|t| !(3001..=300_000).contains(&t)) {
                bail!(Usage("--timeout is more than 3000 and at most 300000".into()));
            }
            let params = json!({ "name": name, "kind": kind, "terminal": l.get(&["pane", "terminal"]), "cwd": l.opt("cwd").map(|p| absolute(&p)), "prompt": l.opt("prompt"), "args": l.tail, "timeout_ms": timeout });
            let v = ask(c, "agent.start", params, patience(Some(timeout.unwrap_or(30_000))));
            print_answer("agent.start", &v)
        }
        "get" => run(c, "agent.get", json!({ "agent": target()? })),
        "rename" => {
            let name = if l.has("clear") { None } else { Some(l.word(1, AGENT_USAGE)?) };
            run(c, "agent.rename", json!({ "agent": target()?, "name": name }))
        }
        "prompt" => {
            let agent = target()?;
            let text = l.rest_from(1);
            if text.trim().is_empty() {
                bail!(Usage(AGENT_USAGE.into()));
            }
            let until = l.every("until");
            if !until.is_empty() && !l.has("wait") {
                bail!(Usage("--until goes with --wait".into()));
            }
            let timeout = l.number("timeout")?;
            let mut params = json!({ "agent": agent, "text": text });
            if l.has("wait") {
                params["wait"] = json!({ "until": until, "timeout_ms": timeout });
            }
            let v = ask(c, "agent.prompt", params, if l.has("wait") { patience(timeout) } else { Duration::from_secs(30) });
            print_answer("agent.prompt", &v)
        }
        "wait" => {
            let timeout = l.number("timeout")?;
            let v = ask(c, "agent.wait", json!({ "agent": target()?, "until": l.every("until"), "timeout_ms": timeout }), patience(timeout));
            print_answer("agent.wait", &v)
        }
        "read" => print_text(&quick(c, "agent.read", read_params(&l, json!({ "agent": target()? }))?)),
        "send-keys" => {
            let agent = target()?;
            let keys = l.words.get(1..).unwrap_or_default().to_vec();
            if keys.is_empty() {
                bail!(Usage(AGENT_USAGE.into()));
            }
            quick(c, "agent.input", json!({ "agent": agent, "keys": keys }));
            Ok(())
        }
        _ => bail!(Usage(AGENT_USAGE.into())),
    }
}

const LAYOUT_USAGE: &str = "usage: cosmo layout export [--tab TAB | --pane TERM | --current] | apply <file.json|-> [--workspace WS] [--tab TAB] [--focus|--no-focus]
       cosmo layout set-ratio <tab> [--path 0.1 | --split 0 --divider 1] --ratio FLOAT";

fn index_path(s: &str) -> Result<Vec<u64>> {
    s.split(['.', ',']).filter(|x| !x.is_empty()).map(|x| x.parse::<u64>().map_err(|_| Usage(format!("invalid index {x}")).into())).collect()
}

/// `cosmo layout …`: Cosmo's split trees.
pub fn layout(c: &Ctx, rest: &[String]) -> Result<()> {
    let sub = rest.first().map(String::as_str).unwrap_or_default();
    let l = Line::parse(rest.get(1..).unwrap_or_default(), &["tab", "pane", "terminal", "workspace", "path", "split", "divider", "ratio"]);
    match sub {
        "export" | "get" => run(c, "layout.get", about(&l, None, json!({ "tab": l.opt("tab") }))?),
        "apply" => {
            let src = l.word(0, LAYOUT_USAGE)?;
            let text = if src == "-" { std::io::read_to_string(std::io::stdin())? } else { std::fs::read_to_string(&src).map_err(|e| anyhow::anyhow!("cannot read {src}: {e}"))? };
            let doc: Value = serde_json::from_str(&text).map_err(|e| Usage(format!("{src} is not JSON: {e}")))?;
            // An exported layout (as printed, or its result) or the tree alone.
            let found = [&doc["result"]["tree"], &doc["tree"]].into_iter().find(|v| !v.is_null()).cloned();
            let tree = found.unwrap_or(doc);
            run(c, "layout.apply", json!({ "workspace": l.opt("workspace"), "tab": l.opt("tab"), "tree": tree, "focus": l.focus() }))
        }
        "set-ratio" | "ratio" => {
            let tab = l.word(0, LAYOUT_USAGE)?;
            // `--path A.B.C`: the split at A.B, divider C.
            let (split, divider) = match l.opt("path") {
                Some(p) => {
                    let mut all = index_path(&p)?;
                    let d = all.pop().unwrap_or(0);
                    (all, d)
                }
                None => (index_path(&l.opt("split").unwrap_or_default())?, l.number("divider")?.unwrap_or(0)),
            };
            let ratio = l.float("ratio")?.ok_or_else(|| Usage("missing required --ratio".into()))?;
            run(c, "layout.ratio", json!({ "tab": tab, "split": split, "divider": divider, "ratio": ratio }))
        }
        _ => bail!(Usage(LAYOUT_USAGE.into())),
    }
}

const EVENTS_USAGE: &str = "usage: cosmo events subscribe [EVENT ...] [--pane TERM] [--status STATUS] [--count N]
  events: workspace.opened|closed|activated|renamed  tab.opened|closed|activated|renamed
          terminal.opened|closed|exited|activated  agent.appeared|left|status  layout.changed (default: all)";

/// `cosmo events subscribe`: one JSON line per event (the first line is the
/// acknowledgement) until interrupted or `--count` events came.
pub fn events(c: &Ctx, rest: &[String]) -> Result<()> {
    if rest.first().map(String::as_str) != Some("subscribe") {
        bail!(Usage(EVENTS_USAGE.into()));
    }
    let l = Line::parse(&rest[1..], &["pane", "terminal", "status", "agent-status", "count"]);
    let names: Vec<String> = if l.words.is_empty() { cosmo_core::pane_api::EVENTS.iter().map(|s| s.to_string()).collect() } else { l.words.clone() };
    let terminal = l.get(&["pane", "terminal"]);
    let status = l.get(&["status", "agent-status"]);
    let subs: Vec<Value> = names
        .iter()
        .map(|n| {
            let mut s = json!({ "event": n });
            if (n.starts_with("terminal.") || n.starts_with("agent."))
                && let Some(t) = &terminal
            {
                s["terminal"] = json!(t);
            }
            if n == "agent.status"
                && let Some(st) = &status
            {
                s["status"] = json!(st);
            }
            s
        })
        .collect();
    let mut left = l.number("count")?;
    let running = control::instances();
    let app = control::pick(&running, Some(&c.root)).ok_or_else(|| anyhow::anyhow!("{}", CallError::NotRunning))?;
    let mut acknowledged = false;
    let res = control::subscribe(&app, json!({ "subscriptions": subs }), Some(&c.root), |line| {
        println!("{line}");
        let _ = std::io::stdout().flush();
        if !std::mem::replace(&mut acknowledged, true) {
            return true;
        }
        match left.as_mut() {
            Some(n) => {
                *n = n.saturating_sub(1);
                *n > 0
            }
            None => true,
        }
    });
    match res {
        Ok(()) => Ok(()),
        Err(CallError::App(e)) => {
            eprintln!("{}", json!({ "id": "cli:events.subscribe", "error": e }));
            std::process::exit(1)
        }
        Err(e) => bail!("{e}"),
    }
}

/// `cosmo session snapshot` (and `cosmo api snapshot`).
pub fn session(c: &Ctx, rest: &[String]) -> Result<()> {
    match rest.first().map(String::as_str) {
        Some("snapshot") => run(c, "app.snapshot", json!({})),
        _ => bail!(Usage("usage: cosmo session snapshot".into())),
    }
}

const APP_USAGE: &str = "usage: cosmo app status | ls | commands | shot [file.png] | do <method> [--arg value ... | JSON]";

/// `cosmo app …`: `status`, `ls`, `commands` (no window needed), `shot` (a
/// PNG of the window), `do` (any method).
pub fn app(c: &Ctx, rest: &[String]) -> Result<()> {
    match rest.first().map(String::as_str).unwrap_or("status") {
        "status" => run(c, "app.status", json!({})),
        "ls" | "tree" => run(c, "app.tree", json!({})),
        "commands" => {
            let list: Vec<Value> = control::all_methods()
                .map(|m| json!({ "name": m.name, "description": m.summary, "args": m.params.iter().map(|(n, ty, req, d)| json!({ "name": n, "type": ty, "required": req, "description": d })).collect::<Vec<_>>() }))
                .collect();
            println!("{}", serde_json::to_string_pretty(&list)?);
            Ok(())
        }
        "shot" => {
            let path = std::path::absolute(rest.get(1).map(String::as_str).unwrap_or("cosmo-shot.png"))?;
            if path.extension().is_none_or(|e| !e.eq_ignore_ascii_case("png")) {
                bail!(Usage("the screenshot's file name must end in .png".into()));
            }
            let running = control::instances();
            let app = control::pick(&running, Some(&c.root)).ok_or_else(|| anyhow::anyhow!("{}", CallError::NotRunning))?;
            cosmo_core::screenshot::capture(app.pid, &path)?;
            println!("{}", path.display());
            Ok(())
        }
        "do" => {
            let method = rest.get(1).ok_or_else(|| Usage(APP_USAGE.into()))?;
            let params = match &rest[2..] {
                [] => json!({}),
                [raw] if raw.trim_start().starts_with('{') => serde_json::from_str(raw).map_err(|e| Usage(format!("the arguments are not JSON: {e}")))?,
                args => {
                    let mut m = Map::new();
                    let mut it = args.iter();
                    while let Some(flag) = it.next() {
                        let key = flag.strip_prefix("--").ok_or_else(|| Usage(format!("expected --<arg>, got {flag:?}")))?;
                        let raw = it.next().ok_or_else(|| Usage(format!("--{key} needs a value")))?;
                        // JSON when it parses as something other than a string.
                        let v = serde_json::from_str::<Value>(raw).ok().filter(|v| !v.is_string()).unwrap_or_else(|| Value::String(raw.clone()));
                        m.insert(key.replace('-', "_"), v);
                    }
                    Value::Object(m)
                }
            };
            run(c, method, params)
        }
        _ => bail!(Usage(APP_USAGE.into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn flags_take_values_both_ways() {
        let l = Line::parse(&words(&["ws1.term1", "--direction", "right", "--ratio=0.3", "--focus", "--until", "idle", "--until", "done", "--", "-m", "x"]), &["direction", "ratio", "until"]);
        assert_eq!(l.words, ["ws1.term1"]);
        assert_eq!(l.opt("direction").as_deref(), Some("right"));
        assert_eq!(l.float("ratio").unwrap(), Some(0.3));
        assert!(l.focus());
        assert_eq!(l.every("until"), ["idle", "done"]);
        assert_eq!(l.tail, ["-m", "x"]);
        let m = Line::parse(&words(&["--focus", "--no-focus", "--lines", "x", "--name", "a", "--label", "b"]), &["lines", "name", "label"]);
        assert!(!m.focus());
        assert!(m.number("lines").is_err());
        assert_eq!(m.get(&["name", "label"]).as_deref(), Some("b"), "the last spelling given wins");
        assert!(m.need(&["source"]).is_err());
        let dangling = Line::parse(&words(&["--lines"]), &["lines"]);
        assert!(dangling.has("lines"), "a valued flag with nothing after it is a switch");
    }

    #[test]
    fn ratio_paths() {
        assert_eq!(index_path("0.1").unwrap(), [0, 1]);
        assert_eq!(index_path("").unwrap(), Vec::<u64>::new());
        assert!(index_path("0.x").is_err());
    }
}
