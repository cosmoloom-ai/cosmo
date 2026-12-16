//! Commands that need no running app: worktrees (`worktree list |
//! current | show | create | rm`, `worktree`), the environment
//! doctor, decision gates (`gate-create` / `gate-resolve`) and shell
//! completions (`completion`).

use crate::{Ctx, Usage, json_mode, opt, print_json};
use anyhow::{Result, anyhow, bail};
use cosmo_core::worktrees::{self, WorktreeInfo};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const WORKTREE_USAGE: &str = "usage: cosmo worktree list | create <branch> [--base REF] [--setup run|skip] | rm <branch|path> [--force] [--delete-branch]";

fn wt_json(w: &WorktreeInfo) -> Value {
    json!({
        "path": w.path,
        "branch": w.branch,
        "head": w.head,
        "main": w.is_main,
        "locked": w.locked,
        "prunable": w.prunable,
        "ahead": w.status.as_ref().map(|s| s.ahead),
        "behind": w.status.as_ref().map(|s| s.behind),
        "dirty": w.status.as_ref().map(|s| s.dirty),
    })
}

fn find(root: &Path, key: &str) -> Option<WorktreeInfo> {
    let abs = std::path::absolute(key).ok();
    worktrees::list(root).into_iter().find(|w| w.branch.as_deref() == Some(key) || abs.as_ref().is_some_and(|a| cosmo_core::git::same_path(&w.path, a)) || w.path.file_name().is_some_and(|n| n == key))
}

/// The main checkout of the repository the workspace is in.
fn repo_root(c: &Ctx) -> PathBuf {
    worktrees::list(&c.root).into_iter().find(|w| w.is_main).map(|w| w.path).unwrap_or_else(|| c.root.clone())
}

pub fn worktree(c: &Ctx, rest: &[String]) -> Result<()> {
    let sub = rest.first().map(String::as_str).unwrap_or("list");
    let args = rest.get(1..).unwrap_or_default();
    let words: Vec<&String> = {
        let mut out = vec![];
        let mut skip = false;
        for a in args {
            if skip {
                skip = false;
            } else if ["--base", "--setup"].contains(&a.as_str()) {
                skip = true;
            } else if !a.starts_with("--") {
                out.push(a);
            }
        }
        out
    };
    let root = repo_root(c);
    match sub {
        "list" | "ls" | "ps" => {
            let list = worktrees::with_status(&root);
            if json_mode() {
                return print_json(&Value::Array(list.iter().map(wt_json).collect()));
            }
            for w in &list {
                let st = w.status.as_ref().map(|s| format!("  +{} -{} ~{}", s.ahead, s.behind, s.dirty)).unwrap_or_default();
                println!("{}  {}{}{}", w.branch.as_deref().unwrap_or("(detached)"), w.path.display(), if w.is_main { "  (main)" } else { "" }, st);
            }
            Ok(())
        }
        "create" | "new" => {
            let branch = words.first().ok_or_else(|| Usage(WORKTREE_USAGE.into()))?;
            let base = opt(args, "--base").or_else(|| opt(args, "--base-branch"));
            let setup = opt(args, "--setup").unwrap_or_else(|| "run".into());
            let cfg = cosmo_core::config::AppConfig::load();
            let store = cosmo_core::store::Store::new(&root);
            // Setup scripts run only in a trusted workspace (as in the app).
            let wcfg = if setup == "skip" { Default::default() } else { cosmo_core::git::worktree_config(&store) };
            let path = worktrees::create(&root, &cfg.worktree_base(), branch, base.as_deref(), &wcfg, |l| {
                if !json_mode() {
                    eprintln!("{l}");
                }
            })?;
            if json_mode() {
                return print_json(&json!({ "path": path, "branch": branch }));
            }
            println!("{}", path.display());
            Ok(())
        }
        "rm" | "remove" => {
            let key = words.first().ok_or_else(|| Usage(WORKTREE_USAGE.into()))?;
            let w = find(&root, key).ok_or_else(|| anyhow!("no worktree `{key}`"))?;
            let store = cosmo_core::store::Store::new(&root);
            let force = args.iter().any(|a| a == "--force");
            // Asked for: git runs even in a workspace not trusted.
            let removed = cosmo_core::git::user_asked(|| worktrees::remove(&root, &w.path, &cosmo_core::git::worktree_config(&store), force, args.iter().any(|a| a == "--delete-branch")))?;
            if json_mode() {
                return print_json(&json!({ "removed": w.path, "branch_kept": removed.branch_kept }));
            }
            println!("Removed {}", w.path.display());
            if let Some(b) = removed.branch_kept {
                println!("Branch {b} has commits merged nowhere, so it was kept.");
            }
            Ok(())
        }
        _ => bail!(Usage(WORKTREE_USAGE.into())),
    }
}

/// `cosmo doctor [--json]`: exit 1 when a check fails.
pub fn doctor(c: &Ctx) -> Result<()> {
    let cfg = cosmo_core::config::AppConfig::load();
    let root = c.root.is_dir().then_some(c.root.as_path());
    let checks = cosmo_core::doctor::run(root, &cfg);
    if json_mode() {
        print_json(&serde_json::to_value(&checks)?)?;
    } else {
        for ch in &checks {
            let mark = match ch.level {
                cosmo_core::doctor::Level::Pass => "ok  ",
                cosmo_core::doctor::Level::Warn => "warn",
                cosmo_core::doctor::Level::Fail => "FAIL",
            };
            println!("[{mark}] {}", ch.message);
            if let Some(f) = &ch.fix {
                println!("       {f}");
            }
        }
    }
    if cosmo_core::doctor::worst(&checks) == cosmo_core::doctor::Level::Fail {
        bail!("some checks failed");
    }
    Ok(())
}

const GATE_USAGE: &str = "usage: cosmo gate create --question TEXT [--task ID] [--options a,b] | resolve <gate-id> <answer> | list [--task ID] [--open] | wait <gate-id> [--timeout SECS]";

/// `cosmo gate …`: decision gates (`gate-create` / `gate-resolve`).
pub fn gate(c: &Ctx, rest: &[String]) -> Result<()> {
    use cosmo_core::gates;
    let sub = rest.first().map(String::as_str).unwrap_or("list");
    let args = rest.get(1..).unwrap_or_default();
    let show = |g: &gates::Gate| {
        let state = g.answer.as_deref().map(|a| format!("resolved: {a}")).unwrap_or_else(|| "open".into());
        let opts = if g.options.is_empty() { String::new() } else { format!("  [{}]", g.options.join(" / ")) };
        println!("{}  {state}  {}{opts}{}", g.id, g.question, g.task.as_deref().map(|t| format!("  (task {t})")).unwrap_or_default());
    };
    match sub {
        "create" => {
            let question = opt(args, "--question").or_else(|| (!args.is_empty() && !args[0].starts_with("--")).then(|| args[0].clone())).ok_or_else(|| Usage(GATE_USAGE.into()))?;
            let options = opt(args, "--options").map(|o| o.split(',').map(str::to_string).collect()).unwrap_or_default();
            let g = gates::create(&c.store, opt(args, "--task"), &question, options, &c.role, c.run.clone())?;
            if json_mode() {
                return print_json(&serde_json::to_value(&g)?);
            }
            println!("{}", g.id);
            Ok(())
        }
        "resolve" => {
            let (Some(id), Some(_)) = (args.first(), args.get(1)) else { bail!(Usage(GATE_USAGE.into())) };
            let g = gates::resolve(&c.store, id, &args[1..].join(" "), &c.role).map_err(|e| anyhow!("{e}"))?;
            if json_mode() {
                return print_json(&serde_json::to_value(&g)?);
            }
            show(&g);
            Ok(())
        }
        "list" | "ls" => {
            let task = opt(args, "--task");
            let open = args.iter().any(|a| a == "--open");
            let list: Vec<gates::Gate> = gates::load(&c.store).into_iter().filter(|g| task.as_ref().is_none_or(|t| g.task.as_ref() == Some(t)) && (!open || g.is_open())).collect();
            if json_mode() {
                return print_json(&serde_json::to_value(&list)?);
            }
            if list.is_empty() {
                println!("No gates.");
            }
            list.iter().for_each(show);
            Ok(())
        }
        "wait" => {
            let id = args.first().ok_or_else(|| Usage(GATE_USAGE.into()))?;
            let secs = opt(args, "--timeout").and_then(|v| v.parse().ok()).unwrap_or(600);
            let deadline = Instant::now() + Duration::from_secs(secs);
            loop {
                let g = gates::load(&c.store).into_iter().find(|g| &g.id == id).ok_or_else(|| anyhow!("no such gate"))?;
                if !g.is_open() {
                    if json_mode() {
                        return print_json(&serde_json::to_value(&g)?);
                    }
                    println!("{}", g.answer.unwrap_or_default());
                    return Ok(());
                }
                if Instant::now() >= deadline {
                    bail!("timed out; the gate is still open");
                }
                std::thread::sleep(Duration::from_millis(700));
            }
        }
        _ => bail!(Usage(GATE_USAGE.into())),
    }
}

/// `cosmo approve <id>` / `cosmo deny <id> [--reason TEXT]`: a coordinator
/// answers its worker's permission prompt (setting "Let
/// coordinators approve worker permission prompts").
pub fn decide(c: &Ctx, allow: bool, rest: &[String]) -> Result<()> {
    let usage = if allow { "usage: cosmo approve <prompt id>" } else { "usage: cosmo deny <prompt id> [--reason TEXT]" };
    let id = rest.iter().find(|a| !a.starts_with("--")).ok_or_else(|| Usage(usage.into()))?;
    let reason = opt(rest, "--reason").unwrap_or_default();
    let by = c.run.clone().unwrap_or_else(|| c.role.clone());
    cosmo_core::coordinator::write(&c.store, id, &cosmo_core::coordinator::Decision { allow, reason, by })?;
    if json_mode() {
        return print_json(&json!({ "ok": true, "id": id, "allow": allow }));
    }
    println!("{} {id}. If the user answered first, theirs counts.", if allow { "Approved" } else { "Denied" });
    Ok(())
}

/// `--since 7d | 24h | 30m | 3` (days) → seconds back from now.
pub fn since_secs(s: &str) -> Option<i64> {
    let s = s.trim();
    let (num, unit) = match s.char_indices().last()? {
        (i, c) if c.is_ascii_alphabetic() => (&s[..i], c.to_ascii_lowercase()),
        _ => (s, 'd'),
    };
    let n: i64 = num.trim().parse().ok().filter(|n| *n >= 0)?;
    Some(match unit {
        'd' => n * 86_400,
        'h' => n * 3_600,
        'm' => n * 60,
        'w' => n * 7 * 86_400,
        _ => return None,
    })
}

/// `cosmo search <query> [--agent claude|codex] [--since 7d] [--folder F]
/// [--limit N]`: session search over the agents' own transcripts.
pub fn search(rest: &[String]) -> Result<()> {
    use cosmo_core::session::history::{self, HistoryAgent, Roots, SearchOptions};
    const USAGE: &str = "usage: cosmo search <query> [--agent claude|codex] [--since 7d|24h|N] [--folder PATH] [--limit N]";
    let mut words = vec![];
    let mut skip = false;
    for a in rest {
        if skip {
            skip = false;
        } else if ["--agent", "--since", "--folder", "--limit"].contains(&a.as_str()) {
            skip = true;
        } else if !a.starts_with("--") {
            words.push(a.clone());
        }
    }
    let query = words.join(" ");
    if query.trim().is_empty() {
        bail!(Usage(USAGE.into()));
    }
    let agent = match opt(rest, "--agent") {
        Some(a) => Some(HistoryAgent::parse(&a).ok_or_else(|| Usage(format!("unknown agent `{a}`: claude or codex")))?),
        None => None,
    };
    let since = match opt(rest, "--since") {
        Some(s) => Some(cosmo_core::model::now() - since_secs(&s).ok_or_else(|| Usage(format!("bad --since `{s}`: like 7d, 24h or 3")))?),
        None => None,
    };
    let folder = opt(rest, "--folder").map(|f| std::path::absolute(&f).unwrap_or_else(|_| f.into()));
    let limit = match opt(rest, "--limit") {
        Some(l) => l.parse().map_err(|_| Usage(format!("bad --limit `{l}`")))?,
        None => 0,
    };
    let hits = history::search(&Roots::user(), &query, &SearchOptions { agent, since, folder, limit });
    if json_mode() {
        return print_json(&serde_json::to_value(&hits)?);
    }
    if hits.is_empty() {
        println!("No sessions match.");
    }
    for h in &hits {
        let s = &h.session;
        println!("{}  {}  {}  {}", s.agent.map(|a| a.id()).unwrap_or("-"), s.id, s.title, s.cwd);
        println!("    {}{}", h.snippet, if h.count > 1 { format!("  (+{} more)", h.count - 1) } else { String::new() });
    }
    Ok(())
}

/// The command words completions offer: (command, subcommands).
const COMMANDS: &[(&str, &[&str])] = &[
    ("ask", &[]),
    ("send", &["@all", "@idle", "user"]),
    ("spawn", &[]),
    ("wait", &[]),
    ("inbox", &[]),
    ("status", &["working", "waiting"]),
    ("done", &[]),
    ("memory", &["add", "list"]),
    ("task", &["list", "add", "update", "status", "done"]),
    ("skills", &["list", "get", "install", "update", "uninstall"]),
    ("plugin", &["install", "link", "list", "update", "remove", "enable", "disable", "config-dir", "log"]),
    ("terminal", &["list", "show", "read", "send", "wait", "create", "split", "focus", "rename", "close"]),
    ("agent", &["installed", "list", "show", "read", "send", "wait", "focus"]),
    ("worktree", &["list", "current", "set", "create", "rm"]),
    ("repo", &["list", "add", "show"]),
    ("file", &["open", "diff"]),
    ("notification", &["show"]),
    ("ports", &[]),
    ("doctor", &[]),
    ("mcp", &["list", "add", "rm", "enable", "disable", "import", "serve"]),
    ("gate", &["create", "resolve", "list", "wait"]),
    ("approve", &[]),
    ("search", &[]),
    ("deny", &[]),
    ("config", &["reload", "path", "defaults", "check"]),
    ("keys", &["path", "reset"]),
    ("window", &["title"]),
    ("api", &["schema"]),
    ("automation", &["list", "show", "add", "edit", "rm", "enable", "disable", "run", "history"]),
    ("completion", &["bash", "zsh", "fish", "powershell", "elvish"]),
    ("help", &[]),
];

/// `cosmo completion bash|zsh|fish|powershell|elvish` (completions).
pub fn completion(rest: &[String]) -> Result<()> {
    let shell = rest.first().map(String::as_str).ok_or_else(|| Usage("usage: cosmo completion bash|zsh|fish|powershell|elvish".into()))?;
    print!("{}", completion_script(shell).ok_or_else(|| Usage(format!("unknown shell `{shell}`: bash, zsh, fish, powershell or elvish")))?);
    Ok(())
}

pub fn completion_script(shell: &str) -> Option<String> {
    let top: Vec<&str> = COMMANDS.iter().map(|(c, _)| *c).collect();
    let cases = |fmt: &dyn Fn(&str, &str) -> String| COMMANDS.iter().filter(|(_, s)| !s.is_empty()).map(|(c, s)| fmt(c, &s.join(" "))).collect::<Vec<_>>().join("");
    Some(match shell {
        "bash" => format!(
            "# cosmo completions for bash: eval \"$(cosmo completion bash)\"\n_cosmo() {{\n  local cur=\"${{COMP_WORDS[COMP_CWORD]}}\"\n  if [ \"$COMP_CWORD\" -eq 1 ]; then\n    COMPREPLY=($(compgen -W \"{}\" -- \"$cur\"))\n    return\n  fi\n  case \"${{COMP_WORDS[1]}}\" in\n{}  esac\n}}\ncomplete -F _cosmo cosmo\n",
            top.join(" "),
            cases(&|c, s| format!("    {c}) [ \"$COMP_CWORD\" -eq 2 ] && COMPREPLY=($(compgen -W \"{s}\" -- \"$cur\")) ;;\n"))
        ),
        "zsh" => format!(
            "#compdef cosmo\n# cosmo completions for zsh: eval \"$(cosmo completion zsh)\"\n_cosmo() {{\n  if (( CURRENT == 2 )); then\n    compadd -- {}\n    return\n  fi\n  case $words[2] in\n{}  esac\n}}\ncompdef _cosmo cosmo\n",
            top.join(" "),
            cases(&|c, s| format!("    {c}) (( CURRENT == 3 )) && compadd -- {s} ;;\n"))
        ),
        "fish" => {
            let mut s = format!("# cosmo completions for fish: cosmo completion fish | source\ncomplete -c cosmo -f -n '__fish_use_subcommand' -a '{}'\n", top.join(" "));
            for (c, subs) in COMMANDS.iter().filter(|(_, s)| !s.is_empty()) {
                s.push_str(&format!("complete -c cosmo -f -n '__fish_seen_subcommand_from {c}' -a '{}'\n", subs.join(" ")));
            }
            s
        }
        "powershell" | "pwsh" => format!(
            "# cosmo completions for PowerShell: cosmo completion powershell | Out-String | Invoke-Expression\nRegister-ArgumentCompleter -Native -CommandName cosmo -ScriptBlock {{\n  param($wordToComplete, $commandAst, $cursorPosition)\n  $words = $commandAst.CommandElements | ForEach-Object {{ $_.ToString() }}\n  $subs = @{{\n{}  }}\n  if ($words.Count -le 2 -and -not ($words.Count -eq 2 -and $wordToComplete -eq '')) {{ $list = @('{}') }}\n  else {{ $list = $subs[$words[1]] }}\n  $list | Where-Object {{ $_ -like \"$wordToComplete*\" }} | ForEach-Object {{ [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }}\n}}\n",
            COMMANDS.iter().filter(|(_, s)| !s.is_empty()).map(|(c, s)| format!("    '{c}' = @('{}')\n", s.join("','"))).collect::<String>(),
            top.join("','")
        ),
        "elvish" => format!(
            "# cosmo completions for elvish: eval (cosmo completion elvish | slurp)\nset edit:completion:arg-completer[cosmo] = {{|@words|\n  var subs = [&{}]\n  if (== (count $words) 2) {{ put {} }} elif (has-key $subs $words[1]) {{ all $subs[$words[1]] }}\n}}\n",
            COMMANDS.iter().filter(|(_, s)| !s.is_empty()).map(|(c, s)| format!("{c}=[{}]", s.join(" "))).collect::<Vec<_>>().join(" &"),
            top.join(" ")
        ),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completions_exist_for_every_shell_and_name_every_command() {
        for shell in ["bash", "zsh", "fish", "powershell", "elvish"] {
            let s = completion_script(shell).unwrap();
            for (c, _) in COMMANDS {
                assert!(s.contains(c), "{shell} lacks {c}");
            }
            assert!(s.contains("terminal") && s.contains("read"));
        }
        assert!(completion_script("tcsh").is_none());
    }

    #[test]
    fn since_reads_days_hours_minutes() {
        assert_eq!(since_secs("7d"), Some(7 * 86_400));
        assert_eq!(since_secs("24h"), Some(86_400));
        assert_eq!(since_secs("30m"), Some(1_800));
        assert_eq!(since_secs("3"), Some(3 * 86_400));
        assert_eq!(since_secs("2w"), Some(14 * 86_400));
        assert!(since_secs("x").is_none() && since_secs("5y").is_none() && since_secs("").is_none());
    }

    #[test]
    fn every_command_in_the_help_is_completed() {
        for (c, _) in COMMANDS {
            assert!(crate::HELP.contains(&format!("cosmo {c}")) || *c == "help", "help lacks {c}");
        }
    }
}
