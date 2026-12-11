//! Group addresses for `cosmo send` (orchestration messaging:
//! `send --to @all | @idle | @claude | @codex | … | @worktree:<id>`). A
//! group reaches the live sessions of the sender's crew (every live
//! session when the sender has no crew), never the sender itself.
//!
//! - `@all`: all of them;
//! - `@idle`: those waiting for their next message;
//! - `@<agent>`: those running that agent (`@claude`, `@codex`, `@kimi`…);
//! - `@worktree:<id>`: those working in that worktree (its branch, its
//!   folder name or its path).

use std::path::Path;

/// A session as a group address sees it.
pub struct Member<'a> {
    pub id: &'a str,
    pub agent_id: &'a str,
    pub agent_label: &'a str,
    pub live: bool,
    pub idle: bool,
    pub cwd: &'a Path,
    pub branch: Option<&'a str>,
    pub crew: Option<&'a str>,
}

pub fn is_group(to: &str) -> bool {
    to.starts_with('@') && to.len() > 1
}

/// Is `m` addressed by group `to`, sent by `sender` of crew `crew`?
pub fn matches(to: &str, m: &Member, sender: Option<&str>, crew: Option<&str>) -> bool {
    if !m.live || Some(m.id) == sender || (crew.is_some() && m.crew != crew) {
        return false;
    }
    let target = to.trim_start_matches('@').to_ascii_lowercase();
    match target.as_str() {
        "all" => true,
        "idle" => m.idle,
        _ => {
            if let Some(wt) = target.strip_prefix("worktree:") {
                let name = m.cwd.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
                let path = m.cwd.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
                return m.branch.is_some_and(|b| b.eq_ignore_ascii_case(wt)) || name == wt || path == wt.replace('\\', "/").trim_end_matches('/');
            }
            // `@claude` matches Claude Code (`claude_code`), `@qwen-code` Qwen Code.
            let norm = |s: &str| s.to_ascii_lowercase().replace(['_', '-', ' '], "");
            let t = norm(&target);
            let first = m.agent_id.split(['_', '-']).next().unwrap_or_default();
            norm(m.agent_id) == t || norm(m.agent_label) == t || norm(first) == t
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn groups_pick_live_crew_mates_but_never_the_sender() {
        let wt = PathBuf::from("/w/shop-wt/feat-login");
        let main = PathBuf::from("/w/shop");
        let m = |id: &'static str, agent: &'static str, label: &'static str, idle: bool, cwd: &'static Path, branch: Option<&'static str>| Member {
            id,
            agent_id: agent,
            agent_label: label,
            live: true,
            idle,
            cwd,
            branch,
            crew: Some("c1"),
        };
        let wt: &'static Path = Box::leak(wt.into_boxed_path());
        let main: &'static Path = Box::leak(main.into_boxed_path());
        let a = m("r1", "claude_code", "Claude Code", false, main, None);
        let b = m("r2", "codex", "Codex", true, wt, Some("feat-login"));
        let crew = Some("c1");
        assert!(matches("@all", &b, Some("r1"), crew) && !matches("@all", &a, Some("r1"), crew));
        assert!(matches("@idle", &b, None, crew) && !matches("@idle", &a, None, crew));
        assert!(matches("@claude", &a, None, crew) && !matches("@claude", &b, None, crew));
        assert!(matches("@codex", &b, None, crew));
        assert!(matches("@worktree:feat-login", &b, None, crew) && !matches("@worktree:feat-login", &a, None, crew));
        assert!(!matches("@all", &b, None, Some("other")), "another crew's sessions are not reached");
        let gone = Member { live: false, ..m("r3", "codex", "Codex", true, wt, None) };
        assert!(!matches("@all", &gone, None, crew));
        assert!(is_group("@all") && !is_group("@") && !is_group("lead"));
    }
}
