//! Conflict review (three-way, Accept Current / Incoming / Both,
//! Mark resolved) from the conflict row, and the Workspace Board (lanes by
//! workspace status, board settings). Local git only (no `gh`, no agents).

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

fn conflicted(root: &Path) -> bool {
    cosmo_core::git::status(root).unwrap().iter().any(|c| cosmo_core::git_ops::is_conflict(&c.code))
}

#[test]
fn conflict_review_accepts_both_sides_and_marks_resolved() {
    let Some(_g) = setup() else { return };
    let root = repo();
    git(&root, &["switch", "-qc", "side"]);
    std::fs::write(root.join("main.rs"), "side\n").unwrap();
    git(&root, &["commit", "-qam", "side"]);
    git(&root, &["switch", "-q", "main"]);
    std::fs::write(root.join("main.rs"), "main\n").unwrap();
    git(&root, &["commit", "-qam", "main"]);
    assert!(cosmo_core::process::run("git", &["merge", "side"], &root).is_err(), "a conflict");
    let tools = temp("cosmo-ui-cf-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-cf-wt")), &root);
    go(&mut ui, Place::Git(GitView::Changes));
    ui.wait("the conflict row", 15, |ui| ui.bounds("sc-review-conflicts").is_some());
    ui.click("sc-review-conflicts");
    ui.wait("the conflict review with its block", 15, |ui| ui.bounds("cf-both-0").is_some());
    assert!(ui.bounds("cf-cur-0").is_some() && ui.bounds("cf-inc-0").is_some());
    ui.click("cf-both-0");
    ui.wait("both sides kept", 15, |_| std::fs::read_to_string(root.join("main.rs")).unwrap().replace("\r\n", "\n") == "main\nside\n");
    ui.wait("no block left", 15, |ui| ui.bounds("cf-both-0").is_none() && ui.bounds("cf-resolved").is_some());
    ui.click("cf-resolved");
    ui.wait("staged as resolved", 15, |_| !conflicted(&root));
    ui.wait("all resolved", 15, |ui| ui.bounds("cf-dismiss").is_some());
    ui.click("cf-dismiss");
    ui.wait("the review closed", 15, |ui| ui.bounds("cf-close").is_none());
    assert!(ui.close());
}

#[test]
fn workspace_board_lists_worktrees_by_status_and_edits_statuses() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let wt = temp("cosmo-ui-board-wt").join("feature");
    git(&root, &["worktree", "add", "-q", "-b", "feature", &wt.to_string_lossy()]);
    let store = cosmo_core::store::Store::new(&root);
    cosmo_core::worktree_meta::update(&store, &wt, |m| {
        m.status = Some("in-review".into());
        m.origin = Some(cosmo_core::worktree_meta::Origin::Cli);
    })
    .unwrap();
    let board_file = cosmo_core::config::AppConfig::dir().join("workspace-board.json");
    let _ = std::fs::remove_file(&board_file);
    let tools = temp("cosmo-ui-board-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-board-wts")), &root);
    ui.wait("the sidebar's board button", 15, |ui| ui.bounds("side-board").is_some());
    ui.click("side-board");
    ui.wait("the board", 15, |ui| ui.bounds("board-settings").is_some());
    // In review is the third lane (index 2): the feature worktree's card.
    ui.wait("the feature card in In review", 20, |ui| ui.bounds("board-card-20000").is_some());
    // The main checkout has no status: the default lane, In progress.
    assert!(ui.bounds("board-card-10000").is_some());
    ui.click("board-settings");
    ui.wait("the board settings", 15, |ui| ui.bounds("bs-add").is_some());
    ui.click("bs-add");
    ui.wait("a fifth status saved", 15, |_| cosmo_core::workspace_status::Board::load().statuses.len() == 5);
    ui.wait("its lane", 15, |ui| ui.bounds("board-new-4").is_some());
    assert!(ui.close());
    let _ = std::fs::remove_file(&board_file);
}
