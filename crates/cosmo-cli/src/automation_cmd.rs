//! `cosmo automation …`: scheduled prompts
//! for agents. list / show / add / edit / rm / enable / disable / history
//! edit `<config dir>/automations.json` directly (under its lock; the app
//! picks the change up); `run` asks the running app, which starts the run
//! (it bypasses the precheck).

use crate::{Ctx, Usage, json_mode, print_json};
use anyhow::{Result, anyhow, bail};
use cosmo_core::automations::{self, Automation, Book, Draft, Precheck, Run, WorkspaceMode, schedule};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub const HELP: &str = "  cosmo automation list | show <id> | history <id> [--limit N]
  cosmo automation add --name NAME --prompt TEXT [--trigger hourly|daily|weekdays|weekly|CRON|RRULE]
                 [--time HH:MM] [--day 0-6|mon…] [--timezone ZONE] [--agent ID] [--model ID]
                 [--workspace PATH] [--worktree PATH | --new-worktree] [--precheck CMD]
                 [--precheck-timeout SECS] [--reuse-session] [--extra-agent-args=ARGS]
                 [--missed-run-grace-minutes N] [--disabled]
  cosmo automation edit <id> [the same flags] [--enabled | --disabled] [--fresh-session]
  cosmo automation rm <id> | enable <id> | disable <id>
  cosmo automation run <id>          run now in the open app (skips the precheck)
";

const USAGE: &str = "usage: cosmo automation list | show <id> | add --name NAME --prompt TEXT [--trigger …] | edit <id> … | rm <id> | enable <id> | disable <id> | run <id> | history <id>";

/// Flags that take a value.
const VALUED: &[&str] = &[
    "--name",
    "--prompt",
    "--trigger",
    "--schedule",
    "--time",
    "--day",
    "--timezone",
    "--agent",
    "--provider",
    "--model",
    "--workspace",
    "--repo",
    "--worktree",
    "--precheck",
    "--precheck-timeout",
    "--extra-agent-args",
    "--missed-run-grace-minutes",
    "--limit",
    "--id",
];
const SWITCHES: &[&str] = &["--enabled", "--disabled", "--reuse-session", "--fresh-session", "--new-worktree", "--json"];

/// Parsed arguments: positional words and `--flag value` / `--flag=value`.
#[derive(Debug, Default)]
pub struct Args {
    words: Vec<String>,
    flags: Vec<(String, Option<String>)>,
}

impl Args {
    pub fn parse(rest: &[String]) -> Result<Args> {
        let mut a = Args::default();
        let mut i = 0;
        while i < rest.len() {
            let w = &rest[i];
            if let Some((k, v)) = w.split_once('=').filter(|(k, _)| k.starts_with("--")) {
                if !VALUED.contains(&k) {
                    return Err(Usage(format!("unknown flag `{k}`")).into());
                }
                a.flags.push((k.to_string(), Some(v.to_string())));
            } else if VALUED.contains(&w.as_str()) {
                let v = rest.get(i + 1).cloned().ok_or_else(|| Usage(format!("`{w}` needs a value")))?;
                a.flags.push((w.clone(), Some(v)));
                i += 1;
            } else if SWITCHES.contains(&w.as_str()) {
                a.flags.push((w.clone(), None));
            } else if w.starts_with("--") {
                return Err(Usage(format!("unknown flag `{w}`")).into());
            } else {
                a.words.push(w.clone());
            }
            i += 1;
        }
        Ok(a)
    }

    fn get(&self, names: &[&str]) -> Option<&str> {
        self.flags.iter().rev().find(|(k, _)| names.contains(&k.as_str())).and_then(|(_, v)| v.as_deref())
    }

    fn has(&self, name: &str) -> bool {
        self.flags.iter().any(|(k, _)| k == name)
    }

    fn id(&self) -> Result<String> {
        self.words.first().cloned().or_else(|| self.get(&["--id"]).map(str::to_string)).ok_or_else(|| Usage(USAGE.into()).into())
    }
}

fn local(t: i64) -> String {
    schedule::local_time(t)
}

pub fn automation_json(a: &Automation, book: &Book) -> Value {
    let mut v = serde_json::to_value(a).unwrap_or_default();
    v["schedule_label"] = json!(schedule::label_en(&a.schedule));
    v["last_run"] = book.latest_run(&a.id).map(run_json).unwrap_or(Value::Null);
    v
}

pub fn run_json(r: &Run) -> Value {
    serde_json::to_value(r).unwrap_or_default()
}

/// The schedule the flags describe: `--trigger` (a preset with `--time` and
/// `--day`, or a cron / RRULE string as is); `None` when they say nothing.
pub fn schedule_of(a: &Args) -> Result<Option<String>> {
    let trigger = a.get(&["--trigger", "--schedule"]);
    let time = a.get(&["--time"]);
    let day = a.get(&["--day"]);
    let Some(trigger) = trigger else {
        if time.is_some() || day.is_some() {
            bail!(Usage("--time and --day go with --trigger hourly|daily|weekdays|weekly".into()));
        }
        return Ok(None);
    };
    match schedule::Preset::parse(trigger) {
        Some(p) => {
            let (h, m) = match time {
                Some(t) => schedule::parse_time(t).ok_or_else(|| Usage(format!("--time {t}: use HH:MM")))?,
                None if p == schedule::Preset::Hourly => (0, 0),
                None => (9, 0),
            };
            let d = match day {
                Some(d) => schedule::parse_day(d).ok_or_else(|| Usage(format!("--day {d}: use 0-6 (0 = Sunday) or a day name")))?,
                None => 1,
            };
            Ok(Some(schedule::build_rrule(p, h, m, d)))
        }
        None => {
            if time.is_some() || day.is_some() {
                bail!(Usage("--time and --day go with a preset trigger, not a cron or RRULE string".into()));
            }
            schedule::parse(trigger).map_err(|e| anyhow!("invalid trigger: {e}"))?;
            Ok(Some(trigger.trim().to_string()))
        }
    }
}

fn abs(p: &str) -> PathBuf {
    let p = PathBuf::from(p);
    std::path::absolute(&p).unwrap_or(p)
}

/// The workspace and folder a new automation runs in: the flags, else the
/// caller's (its enclosing worktree, resolved from the shell's folder).
fn target_of(c: &Ctx, a: &Args) -> (PathBuf, Option<PathBuf>) {
    // git names folders with `/`; keep this system's separators.
    let native = |p: PathBuf| PathBuf::from(p.to_string_lossy().replace('/', std::path::MAIN_SEPARATOR_STR));
    let main_of = |dir: &Path| cosmo_core::worktrees::list(dir).into_iter().find(|w| w.is_main).map(|w| native(w.path));
    if let Some(ws) = a.get(&["--workspace", "--repo"]) {
        let ws = abs(ws);
        let root = main_of(&ws).unwrap_or(ws);
        return (root, a.get(&["--worktree"]).map(abs));
    }
    let here = std::env::current_dir().unwrap_or_else(|_| c.root.clone());
    let root = main_of(&c.root).unwrap_or_else(|| c.root.clone());
    let worktree = a.get(&["--worktree"]).map(abs).or_else(|| {
        cosmo_core::worktrees::list(&root).into_iter().filter(|w| !w.is_main).find(|w| cosmo_core::git::inside(&here, &w.path)).map(|w| native(w.path))
    });
    (root, worktree)
}

/// Apply the flags to `d` (a new draft, or an automation's for `edit`).
pub fn fill(d: &mut Draft, a: &Args, editing: bool) -> Result<()> {
    if let Some(v) = a.get(&["--name"]) {
        d.name = v.to_string();
    }
    if let Some(v) = a.get(&["--prompt"]) {
        d.prompt = v.to_string();
    }
    if let Some(s) = schedule_of(a)? {
        d.schedule = s;
    }
    if let Some(v) = a.get(&["--timezone"]) {
        d.timezone = v.to_string();
    }
    if let Some(v) = a.get(&["--agent", "--provider"]) {
        let k = automations::agent_named(v).ok_or_else(|| anyhow!("unknown agent `{v}` (see `cosmo agent installed`)"))?;
        if editing && Some(k) != d.agent && a.get(&["--model"]).is_none() {
            d.model.clear();
        }
        d.agent = Some(k);
    }
    if let Some(v) = a.get(&["--model"]) {
        d.model = v.to_string();
    }
    if a.has("--new-worktree") {
        d.workspace_mode = WorkspaceMode::NewPerRun;
        d.target = None;
    } else if let Some(w) = a.get(&["--worktree"]) {
        d.workspace_mode = WorkspaceMode::Existing;
        d.target = Some(abs(w));
    }
    if let Some(cmd) = a.get(&["--precheck"]) {
        d.precheck = (!cmd.trim().is_empty()).then(|| Precheck { command: cmd.to_string(), timeout_secs: d.precheck.as_ref().map(|p| p.timeout_secs).unwrap_or(0) });
    }
    if let Some(t) = a.get(&["--precheck-timeout"]) {
        let secs: u32 = t.parse().map_err(|_| Usage(format!("--precheck-timeout {t}: seconds")))?;
        match d.precheck.as_mut() {
            Some(p) => p.timeout_secs = secs,
            None => bail!(Usage("--precheck-timeout needs a --precheck command".into())),
        }
    }
    if a.has("--reuse-session") {
        d.reuse_session = true;
    }
    if a.has("--fresh-session") {
        d.reuse_session = false;
    }
    if let Some(v) = a.get(&["--extra-agent-args"]) {
        d.extra_args = v.to_string();
    }
    if let Some(v) = a.get(&["--missed-run-grace-minutes"]) {
        d.missed_run_grace_minutes = Some(v.parse().map_err(|_| Usage(format!("--missed-run-grace-minutes {v}: minutes")))?);
    }
    if a.has("--enabled") {
        d.enabled = true;
    }
    if a.has("--disabled") {
        d.enabled = false;
    }
    Ok(())
}

fn print_automation(a: &Automation, book: &Book) {
    let state = if a.enabled { "enabled" } else { "paused" };
    let last = book.latest_run(&a.id).map(|r| format!("{} {}", r.status.key(), local(r.listed_at()))).unwrap_or_else(|| "never ran".into());
    println!("{}  {state}  {}  {}  next {}  last {last}", a.id, a.name, schedule::label_en(&a.schedule), if a.enabled { local(a.next_run_at) } else { "-".into() });
}

fn show(a: &Automation, book: &Book) {
    println!("{}  {}", a.id, a.name);
    println!("  state:     {}", if a.enabled { "enabled" } else { "paused" });
    println!("  schedule:  {} ({}){}", schedule::label_en(&a.schedule), a.schedule, if a.timezone.is_empty() { String::new() } else { format!(" in {}", a.timezone) });
    println!("  next run:  {}", if a.enabled { local(a.next_run_at) } else { "-".into() });
    println!("  agent:     {}{}", a.agent.id(), if a.model.is_empty() { String::new() } else { format!(" ({})", a.model) });
    println!("  workspace: {}", a.workspace.display());
    match a.workspace_mode {
        WorkspaceMode::NewPerRun => println!("  runs in:   a new worktree per run"),
        WorkspaceMode::Existing => println!("  runs in:   {}", a.folder().display()),
    }
    if let Some(p) = &a.precheck {
        println!("  precheck:  {} (timeout {}s)", p.command, p.timeout_secs);
    }
    println!("  session:   {}", if a.reuse_session { "reuse the previous live session" } else { "fresh per run" });
    if !a.extra_args.is_empty() {
        println!("  extra args: {}", a.extra_args);
    }
    println!("  missed-run grace: {} min", a.missed_run_grace_minutes);
    println!("  prompt:\n    {}", a.prompt.replace('\n', "\n    "));
    if let Some(r) = book.latest_run(&a.id) {
        println!("  last run:  {} {}", r.status.key(), local(r.listed_at()));
    }
}

fn print_run(r: &Run) {
    let n = if r.occurrences > 1 { format!(" ×{}", r.occurrences) } else { String::new() };
    let trigger = match r.trigger {
        automations::Trigger::Scheduled => "scheduled",
        automations::Trigger::Manual => "manual",
    };
    let detail = r.error.clone().or_else(|| r.session.as_ref().map(|s| format!("session {s}"))).unwrap_or_default();
    println!("{}  {}  {}{n}  {trigger}  {detail}", r.id, local(r.listed_at()), r.status.key());
}

/// `cosmo automation …` against an automations file (`path`).
pub fn run_at(c: &Ctx, rest: &[String], path: &Path) -> Result<()> {
    let sub = rest.first().map(String::as_str).unwrap_or("list");
    let a = Args::parse(rest.get(1..).unwrap_or_default())?;
    let now = cosmo_core::model::now();
    let found = |book: &Book, id: &str| -> Result<Automation> { book.get(id).cloned().ok_or_else(|| anyhow!("no automation `{id}` (see `cosmo automation list`)")) };
    match sub {
        "list" | "ls" => {
            let book = automations::load_from(path);
            if json_mode() {
                return print_json(&Value::Array(book.automations.iter().map(|x| automation_json(x, &book)).collect()));
            }
            if book.automations.is_empty() {
                println!("No automations. Add one with `cosmo automation add`.");
            }
            for x in &book.automations {
                print_automation(x, &book);
            }
            Ok(())
        }
        "show" => {
            let book = automations::load_from(path);
            let x = found(&book, &a.id()?)?;
            if json_mode() {
                return print_json(&automation_json(&x, &book));
            }
            show(&x, &book);
            Ok(())
        }
        "add" | "create" | "new" => {
            let (workspace, target) = target_of(c, &a);
            let mut d = Draft { workspace, target, enabled: true, schedule: schedule::build_rrule(schedule::Preset::Daily, 9, 0, 1), ..Default::default() };
            fill(&mut d, &a, false)?;
            if d.agent.is_none() {
                d.agent = Some(cosmo_core::config::AppConfig::load().default_agent);
            }
            let made = automations::update_at(path, |b| b.create(&d, now))??;
            if json_mode() {
                return print_json(&automation_json(&made, &automations::load_from(path)));
            }
            println!("Added {} \"{}\": {}{}.", made.id, made.name, schedule::label_en(&made.schedule), if made.enabled { format!(", next run {}", local(made.next_run_at)) } else { ", paused".into() });
            Ok(())
        }
        "edit" | "update" => {
            let id = a.id()?;
            let mut d = Draft::of(&found(&automations::load_from(path), &id)?);
            fill(&mut d, &a, true)?;
            let made = automations::update_at(path, |b| b.edit(&id, &d, now))??;
            if json_mode() {
                return print_json(&automation_json(&made, &automations::load_from(path)));
            }
            println!("Updated {} \"{}\".", made.id, made.name);
            Ok(())
        }
        "rm" | "remove" | "delete" => {
            let id = a.id()?;
            let gone = automations::update_at(path, |b| b.remove(&id))??;
            if json_mode() {
                return print_json(&json!({ "removed": gone.id }));
            }
            println!("Removed {} \"{}\" and its run history.", gone.id, gone.name);
            Ok(())
        }
        "enable" | "disable" => {
            let id = a.id()?;
            let on = sub == "enable";
            let made = automations::update_at(path, |b| b.set_enabled(&id, on, now))??;
            if json_mode() {
                return print_json(&automation_json(&made, &automations::load_from(path)));
            }
            if on {
                println!("Enabled {}; next run {}.", made.id, local(made.next_run_at));
            } else {
                println!("Paused {}.", made.id);
            }
            Ok(())
        }
        "history" | "runs" => {
            let book = automations::load_from(path);
            let id = a.id()?;
            found(&book, &id)?;
            let limit: usize = a.get(&["--limit"]).and_then(|v| v.parse().ok()).unwrap_or(usize::MAX);
            let runs: Vec<&Run> = book.runs_of(&id).into_iter().take(limit).collect();
            if json_mode() {
                return print_json(&Value::Array(runs.iter().map(|r| run_json(r)).collect()));
            }
            if runs.is_empty() {
                println!("No runs yet.");
            }
            for r in runs {
                print_run(r);
            }
            Ok(())
        }
        "run" => {
            let id = a.id()?;
            found(&automations::load_from(path), &id)?;
            let v = crate::app_cmd::call(c, "automation.run", json!({ "id": id }))?;
            if json_mode() {
                return print_json(&v);
            }
            println!("Started {} (run {}).", id, v["id"].as_str().unwrap_or(""));
            Ok(())
        }
        "help" => {
            print!("{HELP}");
            Ok(())
        }
        _ => Err(Usage(USAGE.into()).into()),
    }
}

pub fn run(c: &Ctx, rest: &[String]) -> Result<()> {
    run_at(c, rest, &automations::path())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(s: &[&str]) -> Args {
        Args::parse(&s.iter().map(|x| x.to_string()).collect::<Vec<_>>()).unwrap()
    }

    fn ctx(root: &Path) -> Ctx {
        Ctx { store: cosmo_core::store::Store::new(root), root: root.to_path_buf(), run: None, role: "agent".into() }
    }

    #[test]
    fn the_help_lists_the_commands() {
        assert!(crate::HELP.contains(HELP));
    }

    #[test]
    fn triggers_become_schedules() {
        assert_eq!(schedule_of(&args(&["--trigger", "daily", "--time", "08:30"])).unwrap().unwrap(), "FREQ=DAILY;BYHOUR=8;BYMINUTE=30");
        assert_eq!(schedule_of(&args(&["--trigger", "weekly", "--day", "thu", "--time", "14:00"])).unwrap().unwrap(), "FREQ=WEEKLY;BYDAY=TH;BYHOUR=14;BYMINUTE=0");
        assert_eq!(schedule_of(&args(&["--trigger", "weekdays"])).unwrap().unwrap(), "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0");
        assert_eq!(schedule_of(&args(&["--trigger", "hourly", "--time", "00:15"])).unwrap().unwrap(), "FREQ=HOURLY;BYMINUTE=15");
        assert_eq!(schedule_of(&args(&["--trigger", "0 18 * * 1-5"])).unwrap().unwrap(), "0 18 * * 1-5");
        assert!(schedule_of(&args(&["--trigger", "FREQ=DAILY;COUNT=2"])).is_err());
        assert!(schedule_of(&args(&["--trigger", "daily", "--time", "25:00"])).is_err());
        assert!(schedule_of(&args(&["--time", "09:00"])).is_err());
        assert!(schedule_of(&args(&[])).unwrap().is_none());
    }

    #[test]
    fn flags_take_both_forms() {
        let a = args(&["abc", "--extra-agent-args=--model opus", "--name", "N", "--reuse-session"]);
        assert_eq!(a.words, ["abc"]);
        assert_eq!(a.get(&["--extra-agent-args"]), Some("--model opus"));
        assert_eq!(a.get(&["--name"]), Some("N"));
        assert!(a.has("--reuse-session"));
        assert!(Args::parse(&["--bogus".to_string()]).is_err());
        assert!(Args::parse(&["--name".to_string()]).is_err());
    }

    #[test]
    fn add_edit_enable_history_and_remove_through_the_file() {
        let dir = std::env::temp_dir().join(format!("cosmo-cli-automations-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("automations.json");
        let ws = dir.join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        let c = ctx(&ws);
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let ws_arg = ws.display().to_string();
        run_at(&c, &s(&["add", "--name", "Weekday triage", "--trigger", "weekdays", "--time", "09:00", "--prompt", "Triage new issues", "--agent", "codex", "--workspace", &ws_arg, "--precheck", "exit 0", "--disabled"]), &file).unwrap();
        let book = automations::load_from(&file);
        let a = book.automations[0].clone();
        assert_eq!(a.name, "Weekday triage");
        assert_eq!(a.agent, cosmo_core::providers::AgentKind::CODEX);
        assert!(!a.enabled);
        assert_eq!(a.precheck.as_ref().unwrap().timeout_secs, automations::precheck::DEFAULT_TIMEOUT_SECS);
        assert_eq!(a.workspace, ws);
        run_at(&c, &s(&["edit", &a.id, "--trigger", "hourly", "--time", "00:15", "--extra-agent-args=-m gpt-5", "--precheck-timeout", "5"]), &file).unwrap();
        let e = automations::load_from(&file).automations[0].clone();
        assert_eq!(e.schedule, "FREQ=HOURLY;BYMINUTE=15");
        assert_eq!(e.extra_args, "-m gpt-5");
        assert_eq!(e.precheck.unwrap().timeout_secs, 5);
        // Reuse and extras do not go together.
        assert!(run_at(&c, &s(&["edit", &a.id, "--reuse-session"]), &file).is_err());
        run_at(&c, &s(&["enable", &a.id]), &file).unwrap();
        assert!(automations::load_from(&file).automations[0].enabled);
        run_at(&c, &s(&["disable", &a.id]), &file).unwrap();
        assert!(!automations::load_from(&file).automations[0].enabled);
        run_at(&c, &s(&["history", &a.id]), &file).unwrap();
        run_at(&c, &s(&["list"]), &file).unwrap();
        run_at(&c, &s(&["show", &a.id]), &file).unwrap();
        assert!(run_at(&c, &s(&["show", "nope"]), &file).is_err());
        assert!(run_at(&c, &s(&["add", "--name", "x", "--agent", "claude", "--workspace", &ws_arg]), &file).unwrap_err().to_string().contains("prompt"));
        run_at(&c, &s(&["rm", &a.id]), &file).unwrap();
        assert!(automations::load_from(&file).automations.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
