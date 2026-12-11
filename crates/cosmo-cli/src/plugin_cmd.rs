//! `cosmo plugin …`: plugins installed for all of the user's projects, and
//! Cosmo's own plugin catalogue.
//!
//! Installing or updating shows everything the plugin will run first and
//! asks before going on. `--yes` answers for the user; without a terminal
//! to ask in it is required.

use anyhow::{Result, anyhow, bail};
use cosmo_core::plugin_runtime;
use cosmo_core::plugins::{Platform, PreviewKind, PreviewLine};
use cosmo_core::user_plugins::{Home, Installed, Prepared, SourceKind};
use std::io::{IsTerminal, Write};
use std::path::Path;

const USAGE: &str = "usage: cosmo plugin list
       cosmo plugin install <owner/repo[/folder]> [--ref REF] [--yes]
       cosmo plugin link <folder>
       cosmo plugin update [ID…] [--yes]
       cosmo plugin remove|enable|disable|config-dir|log <ID>
       cosmo plugin catalog [status|update|reset]
       cosmo plugin action list [--plugin ID] | action invoke <plugin.action> [--plugin ID]
       cosmo plugin pane open --plugin ID --entrypoint ID [--placement overlay|popup|split|tab|zoomed]";

/// A subcommand's words, its `--name value` options and `--yes`.
#[derive(Debug, Default, PartialEq)]
struct Words {
    plain: Vec<String>,
    named: Vec<(String, String)>,
    yes: bool,
}

impl Words {
    /// Read `args`; options other than `takes` (which take a value) and
    /// `--yes`/`-y` are refused.
    fn read(args: &[String], takes: &[&str]) -> Result<Words> {
        let mut w = Words::default();
        let mut it = args.iter();
        while let Some(arg) = it.next() {
            if arg == "--yes" || arg == "-y" {
                w.yes = true;
                continue;
            }
            let Some(option) = arg.strip_prefix("--") else {
                if arg.starts_with('-') && arg.len() > 1 {
                    bail!("unknown option {arg}\n{USAGE}");
                }
                w.plain.push(arg.clone());
                continue;
            };
            let (name, inline) = match option.split_once('=') {
                Some((n, v)) => (n, Some(v.to_string())),
                None => (option, None),
            };
            if !takes.contains(&name) {
                bail!("unknown option --{name}\n{USAGE}");
            }
            let value = inline.or_else(|| it.next().cloned()).ok_or_else(|| anyhow!("--{name} needs a value"))?;
            w.named.push((name.to_string(), value));
        }
        Ok(w)
    }

    /// The last value given for `--name`.
    fn get(&self, name: &str) -> Option<&str> {
        self.named.iter().rev().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }

    /// The one plain word the subcommand takes.
    fn single(&self, what: &str) -> Result<&str> {
        match self.plain.as_slice() {
            [one] => Ok(one),
            [] => bail!("name the {what}\n{USAGE}"),
            _ => bail!("give one {what} only\n{USAGE}"),
        }
    }
}

pub fn run(rest: &[String]) -> Result<()> {
    let (sub, tail) = match rest.split_first() {
        Some((s, t)) => (s.as_str(), t),
        None => ("list", &[][..]),
    };
    let home = Home::user();
    match sub {
        "catalog" => catalog(tail),
        "action" | "actions" => action(&home, tail),
        "pane" => pane(tail),
        "list" | "ls" => {
            Words::read(tail, &[])?;
            list(&home);
            Ok(())
        }
        "install" => {
            let w = Words::read(tail, &["ref"])?;
            let spec = w.single("repository")?;
            need_answer_or_yes(w.yes, "install")?;
            let prepared = home.prepare_install(spec, w.get("ref"))?;
            settle(&home, prepared, w.yes)
        }
        "link" => {
            let w = Words::read(tail, &[])?;
            let prepared = home.prepare_link(Path::new(w.single("folder")?))?;
            show_preview(&prepared);
            let p = prepared.install()?;
            println!("Linked {} to {}.", p.id, p.root.display());
            println!("Its settings folder: {}", home.config_dir(&p.id).display());
            Ok(())
        }
        "update" => update(&home, &Words::read(tail, &[])?),
        "remove" | "uninstall" | "unlink" => {
            let w = Words::read(tail, &[])?;
            let p = home.remove(w.single("plugin")?)?;
            println!("Removed {}. Its settings stay in {}.", p.id, home.config_dir(&p.id).display());
            Ok(())
        }
        "enable" | "disable" => {
            let w = Words::read(tail, &[])?;
            let id = w.single("plugin")?;
            let on = sub == "enable";
            home.set_enabled(id, on)?;
            println!("{id} is {}.", if on { "on" } else { "off" });
            Ok(())
        }
        "config-dir" => {
            let w = Words::read(tail, &[])?;
            let id = w.single("plugin")?;
            home.ensure_user_dirs(id)?;
            println!("{}", home.config_dir(id).display());
            Ok(())
        }
        "log" | "logs" => {
            let w = Words::read(tail, &[])?;
            let id = w.single("plugin")?;
            let text = home.read_log(id);
            if text.is_empty() {
                println!("{id} has logged nothing yet (its log: {}).", home.log_file(id).display());
            } else {
                print!("{text}");
            }
            Ok(())
        }
        other => bail!("unknown plugin command {other}\n{USAGE}"),
    }
}

/// Asking needs a terminal; without one `--yes` must have answered.
fn need_answer_or_yes(yes: bool, what: &str) -> Result<()> {
    if !yes && !std::io::stdin().is_terminal() {
        bail!("plugin {what} asks before it runs anything; add --yes when there is no terminal to answer in");
    }
    Ok(())
}

/// The user said yes to `question` (on the terminal).
fn confirmed(question: &str) -> Result<bool> {
    eprint!("{question} [y/N] ");
    std::io::stderr().flush().ok();
    let mut answer = String::new();
    std::io::stdin().read_line(&mut answer)?;
    Ok(matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes"))
}

/// Show what `prepared` brings, ask (unless `yes`), then install it.
fn settle(home: &Home, prepared: Prepared, yes: bool) -> Result<()> {
    let updating = prepared.is_update();
    show_preview(&prepared);
    let verb = if updating { "update" } else { "install" };
    if !yes && !confirmed(&format!("Go ahead and {verb} it?"))? {
        eprintln!("Nothing was {}.", if updating { "updated" } else { "installed" });
        return Ok(());
    }
    let from = prepared.source.github_label().unwrap_or_default();
    let p = prepared.install()?;
    println!("{} {} {} from {from}.", if updating { "Updated" } else { "Installed" }, p.id, p.version);
    println!("Its settings folder: {}", home.config_dir(&p.id).display());
    Ok(())
}

/// `plugin update [ID…]`: the named plugins, else every one installed
/// from GitHub. Each is asked about on its own.
fn update(home: &Home, w: &Words) -> Result<()> {
    let targets: Vec<Installed> = if w.plain.is_empty() {
        home.registry().into_iter().filter(|p| p.source.kind == SourceKind::Github).collect()
    } else {
        w.plain.iter().map(|id| home.find(id)).collect::<Result<_>>()?
    };
    if targets.is_empty() {
        println!("No plugin was installed from GitHub, so there is nothing to update.");
        return Ok(());
    }
    need_answer_or_yes(w.yes, "update")?;
    let mut failures = 0;
    for t in &targets {
        let outcome = home.prepare_update(&t.id).and_then(|next| match next {
            None => {
                println!("{} is up to date.", t.id);
                Ok(())
            }
            Some(p) => settle(home, p, w.yes),
        });
        if let Err(e) = outcome {
            eprintln!("{} was not updated: {e:#}", t.id);
            failures += 1;
        }
    }
    match failures {
        0 => Ok(()),
        n => bail!("{n} of {} plugins could not be updated", targets.len()),
    }
}

/// `plugin catalog`: Cosmo's own plugins: which catalogue is in use,
/// fetching a newer one, or going back to the one built in.
fn catalog(args: &[String]) -> Result<()> {
    use cosmo_core::plugin_catalog::{self as pc, Origin, Outcome};
    let show = || {
        let c = pc::current();
        let origin = match &c.origin {
            Origin::Bundled => "built into this Cosmo".to_string(),
            Origin::Updated { commit } => format!("fetched, commit {}", commit.chars().take(12).collect::<String>()),
        };
        println!("Cosmo plugins {} — {origin}", c.version);
        for p in &c.plugins {
            println!("  {:<16} {}", p.id, p.skills.join(", "));
        }
    };
    let w = Words::read(args, &[])?;
    match w.plain.first().map(String::as_str).unwrap_or("status") {
        "status" => show(),
        "update" => match pc::update()? {
            Outcome::UpToDate { version } => println!("Cosmo plugins {version} are the newest."),
            Outcome::Updated { from, to } => {
                println!("Cosmo plugins went from {from} to {to}.");
                println!("To refresh the copies in your agents' folders, run `cosmo skills update --global`.");
            }
        },
        "reset" => {
            pc::reset()?;
            show();
        }
        other => bail!("unknown catalog command {other}\n{USAGE}"),
    }
    Ok(())
}

/// `plugin action list|invoke`. An action runs here, in its plugin's
/// folder, with the context of the terminal this runs in
/// (`COSMO_WORKSPACE`, `COSMO_PANE_ID`); what it did is printed and logged.
fn action(home: &Home, args: &[String]) -> Result<()> {
    let (sub, tail) = args.split_first().map_or(("list", &[][..]), |(s, t)| (s.as_str(), t));
    let w = Words::read(tail, &["plugin"])?;
    let only = w.get("plugin");
    match sub {
        "list" | "ls" => {
            let found: Vec<_> = plugin_runtime::actions(home).into_iter().filter(|a| only.is_none_or(|p| a.plugin_id == p)).collect();
            if found.is_empty() {
                println!("No plugin offers an action{}.", only.map(|p| format!(" ({p})")).unwrap_or_default());
            }
            for a in found {
                let mut notes = vec![];
                if !a.enabled {
                    notes.push("plugin off".to_string());
                }
                if !a.supported {
                    notes.push(format!("not on {}", Platform::current().name()));
                }
                if !a.action.contexts.is_empty() {
                    let ctx: Vec<String> = a.action.contexts.iter().map(|c| format!("{c:?}").to_lowercase()).collect();
                    notes.push(format!("in {}", ctx.join(", ")));
                }
                let notes = if notes.is_empty() { String::new() } else { format!("  ({})", notes.join("; ")) };
                println!("{}  {}{notes}", a.qualified_id(), a.action.title);
                println!("    runs: {}", a.action.command.display());
            }
            Ok(())
        }
        "invoke" | "run" => {
            let id = w.single("action").map_err(|_| anyhow!("usage: cosmo plugin action invoke <plugin.action> [--plugin ID]"))?;
            let found = plugin_runtime::find_action(home, only, id)?;
            let report = plugin_runtime::invoke_and_wait(&found, &plugin_runtime::Context::from_env());
            print!("{report}");
            if !report.contains("→ exit 0") {
                bail!("{} did not succeed", found.qualified_id());
            }
            Ok(())
        }
        other => bail!("unknown action command {other}: use list or invoke"),
    }
}

/// `plugin pane open`: the running app opens the pane, with its own
/// context (workspace, focused pane). `plugin pane exec` is what the app's
/// split pane runs: the pane's command, in that terminal.
fn pane(args: &[String]) -> Result<()> {
    const PANE_USAGE: &str = "usage: cosmo plugin pane open --plugin ID --entrypoint ID [--placement overlay|popup|split|tab|zoomed]";
    match args.split_first() {
        Some((sub, tail)) if sub == "exec" => pane_exec(tail),
        Some((sub, tail)) if sub == "open" => {
            let w = Words::read(tail, &["plugin", "entrypoint", "placement"])?;
            let (Some(plugin), Some(entry), true) = (w.get("plugin"), w.get("entrypoint"), w.plain.is_empty()) else { bail!("{PANE_USAGE}") };
            let mut params = serde_json::json!({ "plugin_id": plugin, "entrypoint": entry });
            if let Some(place) = w.get("placement") {
                if cosmo_core::plugins::PanePlacement::parse(place).is_none() {
                    bail!("{place} is not a placement: use overlay, popup, split, tab or zoomed");
                }
                params["placement"] = place.into();
            }
            let workspace = std::env::var_os("COSMO_WORKSPACE").map(std::path::PathBuf::from).or_else(|| std::env::current_dir().ok());
            let running = cosmo_core::control::instances();
            let app = cosmo_core::control::pick(&running, workspace.as_deref()).ok_or_else(|| anyhow!("{}", cosmo_core::control::CallError::NotRunning))?;
            let answer = cosmo_core::control::call(&app, "plugin.pane.open", params, workspace.as_deref(), std::time::Duration::from_secs(10)).map_err(|e| anyhow!("{e}"))?;
            let shown = answer.get("placement").and_then(|v| v.as_str()).unwrap_or("overlay");
            println!("{plugin}'s pane {entry} is open ({shown}).");
            Ok(())
        }
        _ => bail!("{PANE_USAGE}"),
    }
}

/// The pane's command with the plugin's variables, in this terminal; its
/// exit code becomes ours. `COSMO_PANE_ID` stays this pane's own.
fn pane_exec(args: &[String]) -> Result<()> {
    let [plugin, entry] = args else { bail!("usage: cosmo plugin pane exec <plugin> <entrypoint>") };
    let ctx = plugin_runtime::Context::from_env().source("pane");
    let launch = plugin_runtime::pane_launch(&Home::user(), plugin, entry, None, &ctx)?;
    let mut cmd = cosmo_core::process::command(&launch.program);
    cmd.args(&launch.args).current_dir(&launch.cwd).envs(launch.env.iter().map(|(k, v)| (k.as_str(), v.as_str())));
    if let Ok(own) = std::env::var("COSMO_PANE_ID") {
        cmd.env("COSMO_PANE_ID", own);
    }
    let status = cmd.status()?;
    std::process::exit(status.code().unwrap_or(1));
}

/// Everything the plugin would bring and run, on stderr.
fn show_preview(p: &Prepared) {
    let m = &p.manifest;
    let doing = if p.is_update() {
        "Updating"
    } else if p.is_link() {
        "Linking"
    } else {
        "Installing"
    };
    eprintln!("{doing} plugin {} ({}) {}", m.id, m.name, m.version);
    if !m.description.is_empty() {
        eprintln!("  {}", m.description);
    }
    match p.source.github() {
        Some(gh) => {
            eprintln!("  from: {}", gh.display());
            if let Some(r) = &p.source.requested_ref {
                eprintln!("  ref: {r}");
            }
            if let Some(c) = &p.source.resolved_commit {
                eprintln!("  commit: {c}");
            }
        }
        None => eprintln!("  folder: {}", p.root.display()),
    }
    if let Some(old) = &p.replaces {
        eprintln!("  replaces: {} {} ({})", old.id, old.version, origin(old));
    }
    let counts = [
        ("skills", p.skills.len()),
        ("actions", m.actions.len()),
        ("startup commands", m.startup.len()),
        ("event hooks", m.hooks.len()),
        ("panes", m.panes.len()),
        ("link handlers", m.link_handlers.len()),
        ("build steps", m.build.len()),
    ];
    let summary: Vec<String> = counts.iter().map(|(what, n)| format!("{n} {what}")).collect();
    eprintln!("  brings: {}", summary.join(", "));
    for s in &p.skills {
        eprintln!("    skill {}: {}", s.name, s.description);
    }
    if p.is_link() && !m.build.is_empty() {
        eprintln!("  (a linked folder is not built: its build steps do not run)");
    }
    eprintln!("  what it runs:");
    for line in p.preview() {
        eprintln!("    {}", describe(&line));
    }
    for warning in &p.warnings {
        eprintln!("  warning: {warning}");
    }
    eprintln!("A plugin runs as you, with your environment and the whole cosmo CLI. Install plugins only from people and repositories you trust.");
}

/// One thing a plugin runs, as the preview and the list show it.
fn describe(l: &PreviewLine) -> String {
    let elsewhere = if l.supported { String::new() } else { format!(" [not on {}]", Platform::current().name()) };
    match l.kind {
        PreviewKind::Startup => format!("at startup{elsewhere}: {}", l.command),
        kind => format!("{} {}{elsewhere}: {}", kind.name(), l.name, l.command),
    }
}

/// Where an installed plugin came from.
fn origin(p: &Installed) -> String {
    match p.source.kind {
        SourceKind::Github => format!("GitHub {}", p.source.github_label().unwrap_or_default()),
        SourceKind::Local => format!("linked {}", p.root.display()),
    }
}

/// `plugin list`.
fn list(home: &Home) {
    let all = home.list();
    match all.len() {
        0 => {
            println!("No plugins are installed.");
            return;
        }
        1 => println!("1 plugin:"),
        n => println!("{n} plugins:"),
    }
    for p in all {
        let e = &p.entry;
        let state = if e.enabled { "on" } else { "off" };
        let warned = match p.warnings.len() {
            0 => String::new(),
            n => format!(", {n} warning{}", if n == 1 { "" } else { "s" }),
        };
        println!("{} — {} {} ({state}, {}{warned})", e.id, e.name, e.version, origin(e));
        println!("    settings: {}", home.config_dir(&e.id).display());
        if let Some(m) = &p.manifest {
            for line in cosmo_core::plugins::preview_lines(m).iter().filter(|l| l.kind != PreviewKind::Build) {
                println!("    {}", describe(line));
            }
        }
        for w in &p.warnings {
            println!("    warning: {w}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn words_options_and_yes() {
        let w = Words::read(&strings(&["owner/repo", "--ref", "v2", "-y"]), &["ref"]).unwrap();
        assert_eq!(w, Words { plain: strings(&["owner/repo"]), named: vec![("ref".into(), "v2".into())], yes: true });
        assert_eq!(w.single("repository").unwrap(), "owner/repo");
        let w = Words::read(&strings(&["--plugin=a", "--plugin", "b", "x.y"]), &["plugin"]).unwrap();
        assert_eq!(w.get("plugin"), Some("b"), "the last one counts");
        assert!(Words::read(&strings(&["--ref"]), &["ref"]).unwrap_err().to_string().contains("needs a value"));
        assert!(Words::read(&strings(&["--force"]), &["ref"]).is_err());
        assert!(Words::read(&strings(&["-f"]), &[]).is_err());
        assert!(Words::read(&strings(&["a", "b"]), &[]).unwrap().single("plugin").is_err());
        assert!(Words::read(&[], &[]).unwrap().single("plugin").is_err());
    }

    #[test]
    fn unknown_commands_say_how_to_use_it() {
        let e = run(&strings(&["frobnicate"])).unwrap_err().to_string();
        assert!(e.contains("unknown plugin command") && e.contains("cosmo plugin list"));
        assert!(pane(&strings(&["open", "--plugin", "p"])).is_err(), "the entrypoint is missing");
        assert!(pane(&strings(&["open", "--plugin", "p", "--entrypoint", "e", "--placement", "sideways"])).unwrap_err().to_string().contains("not a placement"));
    }
}
