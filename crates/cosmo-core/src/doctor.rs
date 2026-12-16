//! Environment doctor: is everything
//! an agent needs in a workspace there? git, the tools the repository's own
//! files imply (`repo-tool-requirements`), the agent CLIs and their
//! sign-in, the GitHub CLI, the repository's remote, the setup script and
//! the `cosmo` command. Each check passes, warns or fails, with a fix.
//! Blocking (runs programs): call it off the UI thread. `cosmo doctor`
//! prints the same list.

use crate::config::AppConfig;
use crate::i18n::{t, tf};
use crate::process::{RunError, run_limited, which};
use crate::providers::{AgentKind, detect};
use serde::Serialize;
use std::path::Path;
use std::time::Duration;

/// Probe timeout for local commands; network probes get longer.
const PROBE: Duration = Duration::from_secs(5);
const NETWORK: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Pass,
    Warn,
    Fail,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Check {
    /// `tools`, `agents`, `git`, `github`, `setup`, `cosmo`.
    pub group: &'static str,
    /// Stable id (`tool.git`, `agent.claude_code`…).
    pub id: String,
    pub level: Level,
    pub message: String,
    /// What to do about a warning or failure.
    pub fix: Option<String>,
}

fn check(group: &'static str, id: impl Into<String>, level: Level, message: String, fix: Option<String>) -> Check {
    Check { group, id: id.into(), level, message, fix }
}

/// CLIs the repository's own files imply (a package manager from
/// the lockfile, Cargo.toml → cargo, go.mod → go, uv.lock → uv, Gemfile →
/// bundle, Python markers → python). (command, the file that implies it).
pub fn tool_requirements(root: &Path) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = vec![];
    let mut add = |cmd: &str, why: &str| {
        if !out.iter().any(|(c, _)| c == cmd) {
            out.push((cmd.to_string(), why.to_string()));
        }
    };
    let has = |f: &str| root.join(f).exists();
    if has("package.json") {
        let manager = [("bun.lockb", "bun"), ("bun.lock", "bun"), ("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"), ("package-lock.json", "npm")].into_iter().find(|(f, _)| has(f));
        let (file, manager) = manager.unwrap_or(("package.json", "npm"));
        if manager != "bun" {
            add("node", "package.json");
        }
        add(manager, file);
    }
    for (file, cmd) in [("Cargo.toml", "cargo"), ("go.mod", "go"), ("uv.lock", "uv"), ("Gemfile", "bundle")] {
        if has(file) {
            add(cmd, file);
        }
    }
    let uv = has("uv.lock");
    if !uv && let Some(marker) = ["pyproject.toml", "requirements.txt"].into_iter().find(|f| has(f)) {
        add(if cfg!(windows) { "python" } else { "python3" }, marker);
    }
    out
}

/// Sign-in probes by exit code only (wording changes between releases).
fn sign_in_probe(kind: AgentKind) -> Option<(&'static [&'static str], &'static str)> {
    match kind.id() {
        "claude_code" => Some((&["auth", "status"], "claude auth login")),
        "codex" => Some((&["login", "status"], "codex login --device-auth")),
        _ => None,
    }
}

/// Run every check for a workspace (or, without one, the computer-wide ones).
pub fn run(root: Option<&Path>, config: &AppConfig) -> Vec<Check> {
    let cwd = root.map(Path::to_path_buf).unwrap_or_else(std::env::temp_dir);
    let mut out = vec![];
    // `git --version` and `gh auth status` read no repository: run where
    // none is, asked for (a workspace not trusted runs no git by itself).
    let neutral = std::env::temp_dir();

    // Tools.
    let git = which("git").is_some();
    out.push(if git {
        let v = crate::git::user_asked(|| run_limited("git", &["--version"], &neutral, &[], PROBE)).map(|s| s.trim().to_string()).unwrap_or_default();
        check("tools", "tool.git", Level::Pass, tf("doctor.git_ok", &[("version", &v)]), None)
    } else {
        check("tools", "tool.git", Level::Fail, t("doctor.git_missing"), Some(t("doctor.git_fix")))
    });
    if let Some(root) = root {
        for (cmd, why) in tool_requirements(root) {
            out.push(match which(&cmd) {
                Some(_) => check("tools", format!("tool.{cmd}"), Level::Pass, tf("doctor.tool_ok", &[("cmd", &cmd), ("why", &why)]), None),
                None => check("tools", format!("tool.{cmd}"), Level::Fail, tf("doctor.tool_missing", &[("cmd", &cmd), ("why", &why)]), Some(tf("doctor.tool_fix", &[("cmd", &cmd)]))),
            });
        }
    }

    // Agents.
    let installed: Vec<AgentKind> = AgentKind::all().filter(|k| detect::check(&config.provider(*k))).collect();
    if installed.is_empty() {
        out.push(check("agents", "agent.cli", Level::Warn, t("doctor.no_agents"), Some(t("doctor.no_agents_fix"))));
    }
    for kind in installed {
        let id = format!("agent.{}", kind.id());
        let probe = sign_in_probe(kind).map(|(args, login)| {
            let cmd = crate::providers::resolve_command(&config.provider(kind));
            (run_limited(&cmd, args, &cwd, &[], PROBE), login)
        });
        out.push(match probe {
            Some((Ok(_), _)) | None => check("agents", id, Level::Pass, tf("doctor.agent_ok", &[("agent", kind.label())]), None),
            Some((Err(RunError::TimedOut), _)) => check("agents", id, Level::Warn, tf("doctor.agent_unknown", &[("agent", kind.label())]), None),
            Some((Err(_), login)) => check("agents", id, Level::Warn, tf("doctor.agent_signed_out", &[("agent", kind.label())]), Some(tf("doctor.run", &[("cmd", login)]))),
        });
    }

    // GitHub CLI (pull requests, checks, issues).
    out.push(match which("gh") {
        None => check("github", "github.cli", Level::Warn, t("doctor.gh_missing"), Some(t("doctor.gh_fix"))),
        Some(_) => match crate::git::user_asked(|| run_limited("gh", &["auth", "status"], &neutral, &[], PROBE)) {
            Ok(_) => check("github", "github.cli", Level::Pass, t("doctor.gh_ok"), None),
            Err(_) => check("github", "github.cli", Level::Warn, t("doctor.gh_signed_out"), Some(tf("doctor.run", &[("cmd", "gh auth login")]))),
        },
    });

    // The repository.
    if let (Some(root), true) = (root, git) {
        if !root.join(".git").exists() {
            out.push(check("git", "git.repo", Level::Pass, t("doctor.not_repo"), None));
        } else if !crate::git::may_read(root) {
            // Its remotes are its own config: read only once it is trusted.
            out.push(check("git", "git.repo", Level::Warn, t("doctor.not_trusted"), Some(t("doctor.not_trusted_fix"))));
        } else {
            let remotes = run_limited("git", &["remote"], root, &[], PROBE).unwrap_or_default();
            let remote = remotes.lines().map(str::trim).find(|r| *r == "origin").or_else(|| remotes.lines().map(str::trim).find(|r| !r.is_empty())).map(str::to_string);
            match remote {
                None => out.push(check("git", "git.remote", Level::Warn, t("doctor.no_remote"), Some(t("doctor.no_remote_fix")))),
                Some(r) => {
                    let env = [("GIT_TERMINAL_PROMPT", "0")];
                    out.push(match run_limited("git", &["ls-remote", &r, "HEAD"], root, &env, NETWORK) {
                        Ok(_) => check("git", "git.fetch", Level::Pass, tf("doctor.remote_ok", &[("remote", &r)]), None),
                        Err(e) => check("git", "git.fetch", Level::Fail, tf("doctor.remote_failed", &[("remote", &r)]), Some(e.to_string())),
                    });
                }
            }
        }
        // Setup script.
        let store = crate::store::Store::new(root);
        let cfg = crate::git::worktree_config_as_written(&store);
        out.push(if !cfg.setup.is_empty() {
            check("setup", "setup.script", Level::Pass, tf("doctor.setup_ok", &[("n", &cfg.setup.len().to_string())]), None)
        } else if crate::project_env::conductor_scripts(root).and_then(|c| c.setup).is_some() {
            check("setup", "setup.script", Level::Warn, t("doctor.setup_conductor"), Some(t("doctor.setup_conductor_fix")))
        } else {
            check("setup", "setup.script", Level::Pass, t("doctor.setup_none"), None)
        });
        // Secrets the project declares.
        for (name, res) in crate::project_env::check(root) {
            out.push(match res {
                Ok(()) => check("setup", format!("secret.{name}"), Level::Pass, tf("doctor.secret_ok", &[("name", &name)]), None),
                Err(e) => check("setup", format!("secret.{name}"), Level::Fail, tf("doctor.secret_failed", &[("name", &name)]), Some(e)),
            });
        }
    }

    // The cosmo command agents call.
    out.push(match cosmo_cli() {
        Some(p) => check("cosmo", "cosmo.cli", Level::Pass, tf("doctor.cli_ok", &[("path", &p.display().to_string())]), None),
        None => check("cosmo", "cosmo.cli", Level::Fail, t("doctor.cli_missing"), Some(t("doctor.cli_fix"))),
    });
    out
}

/// Where the `cosmo` command is: beside this program, else on PATH.
pub fn cosmo_cli() -> Option<std::path::PathBuf> {
    let name = if cfg!(windows) { "cosmo.exe" } else { "cosmo" };
    std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.join(name))).filter(|p| p.is_file()).or_else(|| which("cosmo"))
}

/// The worst level in a list.
pub fn worst(checks: &[Check]) -> Level {
    if checks.iter().any(|c| c.level == Level::Fail) {
        Level::Fail
    } else if checks.iter().any(|c| c.level == Level::Warn) {
        Level::Warn
    } else {
        Level::Pass
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repository_files_imply_their_tools() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-doctor"));
        std::fs::create_dir_all(&root).unwrap();
        assert!(tool_requirements(&root).is_empty());
        for f in ["package.json", "pnpm-lock.yaml", "Cargo.toml", "requirements.txt"] {
            std::fs::write(root.join(f), "").unwrap();
        }
        let cmds: Vec<String> = tool_requirements(&root).into_iter().map(|(c, _)| c).collect();
        let py = if cfg!(windows) { "python" } else { "python3" };
        assert_eq!(cmds, vec!["node", "pnpm", "cargo", py]);
        std::fs::write(root.join("uv.lock"), "").unwrap();
        let cmds: Vec<String> = tool_requirements(&root).into_iter().map(|(c, _)| c).collect();
        assert!(cmds.contains(&"uv".to_string()) && !cmds.contains(&py.to_string()), "uv brings its own Python");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn worst_level_wins() {
        let c = |level| Check { group: "tools", id: "x".into(), level, message: String::new(), fix: None };
        assert_eq!(worst(&[c(Level::Pass), c(Level::Warn)]), Level::Warn);
        assert_eq!(worst(&[c(Level::Fail), c(Level::Warn)]), Level::Fail);
        assert_eq!(worst(&[]), Level::Pass);
    }
}
