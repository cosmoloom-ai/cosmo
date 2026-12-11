//! `cosmo computer …` (computer use) and `cosmo
//! emulator …` (mobile emulator). Both go to the running app, which
//! runs them; computer use only for an agent session the user turned
//! Allow computer use on for. Flags follow the (`--app`,
//! `--element-index`, `--window-id`, `--json`…); `--text-stdin` and
//! `--value-stdin` read secrets from stdin instead of the command line.

use crate::{Ctx, Usage, json_mode, print_json};
use anyhow::{Result, anyhow, bail};
use cosmo_core::control::{self, CallError};
use serde_json::{Map, Value, json};
use std::io::Read;
use std::time::Duration;

pub const COMPUTER_HELP: &str = "  cosmo computer permissions | capabilities      what this computer supports
  cosmo computer list-apps                       running apps with windows
  cosmo computer list-windows --app APP          an app's windows (ids for --window-id)
  cosmo computer get-app-state --app APP [--window-id ID | --window-index N] [--element-index N]
                     [--query TEXT] [--max-elements N] [--no-screenshot]
                                                 accessibility tree (+ screenshot path)
  cosmo computer click --app APP --element-index N | --x X --y Y [--restore-window]
  cosmo computer set-value --app APP --element-index N --value TEXT | --value-stdin
  cosmo computer type-text --app APP [--element-index N] --text TEXT | --text-stdin
  cosmo computer press-key|hotkey --app APP --key Return|Ctrl+S [--allow-system-shortcut]
  cosmo computer scroll --app APP --element-index N --direction up|down|left|right [--pages N]
  cosmo computer perform-secondary-action --app APP --element-index N --action Toggle|Expand|…
  cosmo computer wait --app APP --text TEXT | --enabled TEXT | --window-title TEXT [--timeout MS]
                     APP: exe name (notepad), pid:<n>; actions print the changed tree lines
                     (--full-tree for all). Only when the user turned on Allow computer use
                     for this session.
";

pub const EMULATOR_HELP: &str = "  cosmo emulator list                            Android emulators/devices (adb), iOS Simulators (macOS)
  cosmo emulator attach <id-or-name>             attach one to this worktree (the app shows its screen)
  cosmo emulator detach
  cosmo emulator tap <x> <y>                     normalized 0–1 coordinates
  cosmo emulator swipe <x1> <y1> <x2> <y2> [--duration MS]
  cosmo emulator gesture '<json points>'         [{\"type\":\"begin\",\"x\":0.5,\"y\":0.8},…,{\"type\":\"end\",…}]
  cosmo emulator type <text>
  cosmo emulator key home|back|enter|delete|tab|menu|power|volume_up|volume_down|app_switch
  cosmo emulator rotate portrait|landscape_left|landscape_right|portrait_upside_down
  cosmo emulator screenshot                      saves a PNG, prints its path
  cosmo emulator kill                            shut the emulator down
                     --device <id-or-name> targets another device.
";

/// Flags that take a value, and the JSON name each goes to.
const VALUED: &[(&str, &str)] = &[
    ("--app", "app"),
    ("--window-id", "window_id"),
    ("--window-index", "window_index"),
    ("--element-index", "element_index"),
    ("--x", "x"),
    ("--y", "y"),
    ("--text", "text"),
    ("--value", "value"),
    ("--key", "key"),
    ("--direction", "direction"),
    ("--pages", "pages"),
    ("--action", "action"),
    ("--query", "query"),
    ("--max-elements", "max_elements"),
    ("--timeout", "timeout"),
    ("--enabled", "enabled"),
    ("--window-title", "window_title"),
];

const SWITCHES: &[(&str, &str)] = &[("--no-screenshot", "no_screenshot"), ("--restore-window", "restore_window"), ("--allow-system-shortcut", "allow_system_shortcut"), ("--full-tree", "full_tree")];

const NUMERIC: &[&str] = &["window_id", "window_index", "element_index", "x", "y", "pages", "max_elements", "timeout"];

/// `cosmo computer` flags → the request's params.
pub fn computer_params(args: &[String], stdin: impl FnOnce() -> Result<String>) -> Result<Map<String, Value>> {
    let mut m = Map::new();
    let mut i = 0;
    let mut stdin = Some(stdin);
    while i < args.len() {
        let a = args[i].as_str();
        if a == "--json" {
            i += 1;
            continue;
        }
        if let Some((_, name)) = VALUED.iter().find(|(f, _)| *f == a) {
            let v = args.get(i + 1).ok_or_else(|| Usage(format!("{a} needs a value")))?;
            let val = if NUMERIC.contains(name) { json!(v.parse::<i64>().map_err(|_| Usage(format!("{a} takes a number")))?) } else { json!(v) };
            m.insert(name.to_string(), val);
            i += 2;
            continue;
        }
        if let Some((_, name)) = SWITCHES.iter().find(|(f, _)| *f == a) {
            m.insert(name.to_string(), json!(true));
            i += 1;
            continue;
        }
        if a == "--text-stdin" || a == "--value-stdin" {
            let read = stdin.take().ok_or_else(|| Usage("stdin can be read once".into()))?;
            m.insert(if a == "--text-stdin" { "text" } else { "value" }.into(), json!(read()?));
            i += 1;
            continue;
        }
        bail!(Usage(format!("unknown flag `{a}` (cosmo computer --help)")));
    }
    Ok(m)
}

fn call(c: &Ctx, method: &str, params: Value, timeout: Duration) -> Result<Value> {
    let list = control::instances();
    let inst = control::pick(&list, Some(&c.root)).ok_or_else(|| anyhow!("{}", CallError::NotRunning))?;
    control::call(&inst, method, params, Some(&c.root), timeout).map_err(|e| anyhow!("{e}"))
}

fn read_stdin() -> Result<String> {
    let mut s = String::new();
    std::io::stdin().read_to_string(&mut s)?;
    Ok(s.trim_end_matches(['\r', '\n']).to_string())
}

pub fn computer(c: &Ctx, rest: &[String]) -> Result<()> {
    let Some(cmd) = rest.first().map(String::as_str).filter(|s| !s.starts_with("--")) else {
        print!("{COMPUTER_HELP}");
        return Ok(());
    };
    if cmd == "help" || rest.iter().any(|a| a == "--help") {
        print!("{COMPUTER_HELP}");
        return Ok(());
    }
    if !cosmo_core::computer::COMMANDS.contains(&cmd) {
        bail!(Usage(format!("unknown `cosmo computer {cmd}`\n{COMPUTER_HELP}")));
    }
    let mut params = computer_params(&rest[1..], read_stdin)?;
    // The app checks this session's Allow computer use.
    params.insert("session".into(), json!(c.run.clone().or_else(|| std::env::var("COSMO_RUN_ID").ok()).unwrap_or_default()));
    let wait_ms = params.get("timeout").and_then(Value::as_u64).unwrap_or(10_000).min(120_000);
    let v = call(c, &format!("computer.{cmd}"), Value::Object(params), Duration::from_millis(wait_ms + 30_000))?;
    if json_mode() {
        return print_json(&v);
    }
    if let Some(t) = v.pointer("/snapshot/treeText").and_then(Value::as_str) {
        println!("{t}");
        if let Some(p) = v.pointer("/screenshot/path").and_then(Value::as_str) {
            println!("\nScreenshot: {p}");
        }
        if let Some(d) = v.pointer("/action/delivery").and_then(Value::as_str) {
            println!("\n(delivery: {d})");
        }
        return Ok(());
    }
    print_json(&v)
}

/// `cosmo emulator` words → the request's params.
pub fn emulator_params(cmd: &str, args: &[String]) -> Result<Map<String, Value>> {
    let mut m = Map::new();
    let mut words = vec![];
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--json" => {}
            "--device" | "--duration" => {
                let v = args.get(i + 1).ok_or_else(|| Usage(format!("{} needs a value", args[i])))?;
                let key = args[i].trim_start_matches("--").to_string();
                m.insert(key.clone(), if key == "duration" { json!(v.parse::<u64>().map_err(|_| Usage("--duration takes milliseconds".into()))?) } else { json!(v) });
                i += 1;
            }
            w => words.push(w.to_string()),
        }
        i += 1;
    }
    let need = |n: usize| -> Result<()> {
        if words.len() < n {
            bail!(Usage(format!("cosmo emulator {cmd}: missing arguments\n{EMULATOR_HELP}")));
        }
        Ok(())
    };
    let num = |s: &str| -> Result<Value> { Ok(json!(s.parse::<f64>().map_err(|_| Usage(format!("`{s}` is not a number")))?)) };
    match cmd {
        "attach" => {
            need(1)?;
            m.insert("device".into(), json!(words[0]));
        }
        "tap" => {
            need(2)?;
            m.insert("x".into(), num(&words[0])?);
            m.insert("y".into(), num(&words[1])?);
        }
        "swipe" => {
            need(4)?;
            for (k, w) in ["x1", "y1", "x2", "y2"].iter().zip(&words) {
                m.insert(k.to_string(), num(w)?);
            }
        }
        "gesture" => {
            need(1)?;
            m.insert("points".into(), json!(words[0]));
        }
        "type" => {
            need(1)?;
            m.insert("text".into(), json!(words.join(" ")));
        }
        "key" => {
            need(1)?;
            m.insert("key".into(), json!(words[0]));
        }
        "rotate" => {
            need(1)?;
            m.insert("orientation".into(), json!(words[0]));
        }
        "list" | "detach" | "screenshot" | "kill" => {}
        other => bail!(Usage(format!("unknown `cosmo emulator {other}`\n{EMULATOR_HELP}"))),
    }
    Ok(m)
}

pub fn emulator(c: &Ctx, rest: &[String]) -> Result<()> {
    let cmd = rest.first().map(String::as_str).unwrap_or("list");
    if cmd == "help" || cmd == "--help" {
        print!("{EMULATOR_HELP}");
        return Ok(());
    }
    let mut params = emulator_params(cmd, rest.get(1..).unwrap_or_default())?;
    // Attachments belong to the caller's worktree (its folder).
    let cwd = std::env::current_dir()?;
    let wt = cosmo_core::worktree_meta::worktree_of(&cwd).unwrap_or(cwd);
    params.insert("worktree".into(), json!(wt.display().to_string()));
    let v = call(c, &format!("emulator.{cmd}"), Value::Object(params), Duration::from_secs(60))?;
    if json_mode() {
        return print_json(&v);
    }
    match cmd {
        "list" => {
            let list = v["devices"].as_array().cloned().unwrap_or_default();
            if list.is_empty() {
                println!("No devices. adb: {}", v["adb"].as_str().unwrap_or("not found"));
            }
            for d in list {
                println!("{}{}  {}  {}  {}", if d["attached"] == json!(true) { "* " } else { "  " }, d["id"].as_str().unwrap_or(""), d["name"].as_str().unwrap_or(""), d["platform"].as_str().unwrap_or(""), d["state"].as_str().unwrap_or(""));
            }
            Ok(())
        }
        "screenshot" => {
            println!("{}", v["path"].as_str().unwrap_or(""));
            Ok(())
        }
        _ => print_json(&v),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn computer_flags_become_params() {
        let m = computer_params(&s(&["--app", "notepad", "--element-index", "12", "--no-screenshot", "--json"]), || unreachable!()).unwrap();
        assert_eq!(Value::Object(m), json!({ "app": "notepad", "element_index": 12, "no_screenshot": true }));
        let m = computer_params(&s(&["--app", "x", "--value-stdin"]), || Ok("secret".into())).unwrap();
        assert_eq!(m["value"], json!("secret"));
        assert!(computer_params(&s(&["--element-index", "a"]), || unreachable!()).is_err());
        assert!(computer_params(&s(&["--app"]), || unreachable!()).is_err());
        assert!(computer_params(&s(&["--bogus"]), || unreachable!()).is_err());
        // The params parse as the core's.
        let m = computer_params(&s(&["--app", "pid:4", "--key", "Ctrl+S", "--allow-system-shortcut"]), || unreachable!()).unwrap();
        let p: cosmo_core::computer::Params = serde_json::from_value(Value::Object(m)).unwrap();
        assert_eq!((p.app.as_deref(), p.key.as_deref(), p.allow_system_shortcut), (Some("pid:4"), Some("Ctrl+S"), true));
    }

    #[test]
    fn emulator_words_become_params() {
        assert_eq!(Value::Object(emulator_params("tap", &s(&["0.5", "0.7", "--json"])).unwrap()), json!({ "x": 0.5, "y": 0.7 }));
        assert_eq!(Value::Object(emulator_params("swipe", &s(&["0", "1", "0", "0.2", "--duration", "500"])).unwrap()), json!({ "x1": 0.0, "y1": 1.0, "x2": 0.0, "y2": 0.2, "duration": 500 }));
        assert_eq!(emulator_params("type", &s(&["hello", "world"])).unwrap()["text"], json!("hello world"));
        assert_eq!(emulator_params("attach", &s(&["Pixel 8", "--device", "x"])).unwrap()["device"], json!("Pixel 8"));
        assert!(emulator_params("tap", &s(&["0.5"])).is_err());
        assert!(emulator_params("fly", &[]).is_err());
    }
}
