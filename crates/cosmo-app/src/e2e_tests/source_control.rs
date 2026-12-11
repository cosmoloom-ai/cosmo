//! Git › Changes as the Source Control: Stage all / Unstage all, the
//! tree view, and the conflict row of a paused merge (Abort clicked twice).
//! Local git only (no `gh`, no agents).

use super::*;
use crate::state::{GitView, Place};

fn go(ui: &mut Ui, place: Place) {
    let st = ui.state();
    ui.cx.update(|_, cx| {
        st.update(cx, |s, cx| {
            s.place = place;
            cx.notify();
        })
    });
    ui.pump(300);
}

fn status(root: &Path) -> Vec<String> {
    let mut v: Vec<String> = cosmo_core::git::status(root).unwrap().into_iter().filter(|c| !cosmo_core::git::is_cosmo_state(&c.path)).map(|c| format!("{}|{}", c.code, c.path)).collect();
    v.sort();
    v
}

#[test]
fn changes_stage_all_unstage_all_and_tree_view() {
    let Some(_g) = setup() else { return };
    let root = repo();
    std::fs::write(root.join("main.rs"), "fn main() {}\n").unwrap();
    std::fs::write(root.join("new.txt"), "n\n").unwrap();
    let tools = temp("cosmo-ui-sc-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-sc-wt")), &root);
    go(&mut ui, Place::Git(GitView::Changes));
    ui.wait("the Changes section", 15, |ui| ui.bounds("sc-stage-all").is_some());
    // Nothing staged: the primary action is Stage all (ladder).
    ui.click("sc-primary");
    ui.wait("everything staged", 15, |_| status(&root) == vec!["A |new.txt".to_string(), "M |main.rs".to_string()]);
    ui.wait("the Staged Changes section", 15, |ui| ui.bounds("sc-unstage-all").is_some());
    ui.click("sc-unstage-all");
    ui.wait("everything unstaged", 15, |_| status(&root) == vec![" M|main.rs".to_string(), "??|new.txt".to_string()]);
    ui.wait("the Changes section again", 15, |ui| ui.bounds("sc-stage-all").is_some());
    ui.click("sc-stage-all");
    ui.wait("staged again", 15, |_| status(&root).iter().all(|s| !s.starts_with(' ') && !s.starts_with('?')));
    ui.wait("the list reloaded", 15, |ui| ui.bounds("sc-unstage-all").is_some() && ui.bounds("sc-stage-all").is_none());
    // The tree view lists the same files.
    ui.click("ch-tree");
    ui.wait("the tree view", 15, |ui| ui.bounds("sc-unstage-all").is_some());
    assert!(ui.close());
}

#[test]
fn paused_merge_shows_the_conflict_row_and_aborts_on_the_second_click() {
    let Some(_g) = setup() else { return };
    let root = repo();
    git(&root, &["switch", "-qc", "side"]);
    std::fs::write(root.join("main.rs"), "side\n").unwrap();
    git(&root, &["commit", "-qam", "side"]);
    git(&root, &["switch", "-q", "main"]);
    std::fs::write(root.join("main.rs"), "main\n").unwrap();
    git(&root, &["commit", "-qam", "main"]);
    assert!(cosmo_core::process::run("git", &["merge", "side"], &root).is_err(), "a conflict");
    assert_eq!(cosmo_core::git_ops::operation(&root), Some(cosmo_core::git_ops::Operation::Merge));
    let tools = temp("cosmo-ui-sc-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-sc-wt")), &root);
    go(&mut ui, Place::Git(GitView::Changes));
    ui.wait("the conflict row", 15, |ui| ui.bounds("sc-abort").is_some());
    assert!(ui.bounds("sc-resolve-ai").is_some() && ui.bounds("sc-continue").is_some());
    // The first click only arms Abort.
    ui.click("sc-abort");
    ui.pump(300);
    assert_eq!(cosmo_core::git_ops::operation(&root), Some(cosmo_core::git_ops::Operation::Merge));
    ui.click("sc-abort");
    ui.wait("the merge aborted", 15, |_| cosmo_core::git_ops::operation(&root).is_none());
    ui.wait("the row gone", 15, |ui| ui.bounds("sc-abort").is_none());
    assert!(ui.close());
}

/// A commit a hook refuses keeps its output; Fix with AI starts an agent in
/// the checkout with the repair prompt (a fake agent script here).
#[test]
fn failed_commit_offers_fix_with_ai() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let hook = root.join(".git/hooks/pre-commit");
    std::fs::write(&hook, "#!/bin/sh\necho \"lint failed: main.rs is wrong\" >&2\nexit 1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    std::fs::write(root.join("main.rs"), "fn main() {}\n").unwrap();
    git(&root, &["add", "-A"]);
    let tools = temp("cosmo-ui-sc-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-sc-wt")), &root);
    go(&mut ui, Place::Git(GitView::Changes));
    ui.wait("the commit area", 15, |ui| ui.bounds("sc-message").is_some() && ui.bounds("sc-unstage-all").is_some());
    ui.click_text("sc-message");
    ui.type_text("Change main");
    ui.click("sc-primary");
    ui.wait("the failure details", 30, |ui| ui.bounds("sc-fix-ai").is_some());
    assert_eq!(status(&root), vec!["M |main.rs".to_string()], "nothing was committed");
    ui.click("sc-fix-ai");
    ui.wait("the repair agent", 30, |ui| ui.runs().iter().any(|r| r.title == crate::i18n::t("sc.fix_commit_title")));
    let run = ui.titled(&crate::i18n::t("sc.fix_commit_title")).unwrap();
    assert!(cosmo_core::git::same_path(&run.cwd, &root), "the agent works in the checkout");
    assert!(ui.close());
}
