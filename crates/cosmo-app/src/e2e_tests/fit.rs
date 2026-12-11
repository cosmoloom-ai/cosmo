//! The smallest window (1000x680) with the sidebar showing: Git › Changes
//! (the Changes panel and its diff), Git › History with a commit's panel
//! and Project › Plan (beside the Project column) fit the page: nothing
//! reaches past its right edge and the columns keep their minimums. Local
//! git only, no agents.

use super::*;
use crate::state::{GitView, Place, ProjectView};
use gpui_kit::{px, size};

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

/// `what` is on screen and ends inside the page.
fn inside(ui: &mut Ui, what: &str) {
    let page = ui.bounds("sheet").expect("the page");
    let b = ui.bounds(what).unwrap_or_else(|| panic!("`{what}` on screen"));
    let (right, edge) = (b.origin.x + b.size.width, page.origin.x + page.size.width);
    assert!(right <= edge + px(0.5), "`{what}` ends at {right:?}, past the page's edge at {edge:?}");
}

#[test]
fn git_and_plan_fit_the_smallest_window_beside_the_sidebar() {
    let Some(_g) = setup() else { return };
    let root = repo();
    // A long line in the diff: the panel used to take its width.
    std::fs::write(root.join("main.rs"), format!("fn main() {{\n    println!(\"{}\");\n}}\n", "wide ".repeat(80))).unwrap();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    ui.cx.simulate_resize(size(px(1000.), px(680.)));
    // A sidebar a bit wider than its default.
    let st = ui.state();
    ui.cx.update(|_, cx| st.update(cx, |s, _| s.prefs.sidebar.width = 300.));
    ui.frame();
    assert!(ui.bounds("nav-git").is_some(), "the sidebar shows");

    // Git › Changes: the file's diff and its toolbar fit.
    go(&mut ui, Place::Git(GitView::Changes));
    ui.wait("the changed file", 15, |ui| ui.bounds("ch-file-0").is_some());
    ui.click("ch-file-0");
    ui.wait("the diff's toolbar", 15, |ui| ui.bounds("dv-more").is_some());
    for what in ["dv-more", "dv-next", "ch-refresh", "g-refresh", "g-ci"] {
        inside(&mut ui, what);
    }

    // Git › History with a commit's panel open.
    go(&mut ui, Place::Git(GitView::History));
    ui.wait("the history", 15, |ui| ui.bounds("commit-0").is_some());
    ui.click("commit-0");
    ui.wait("the commit's panel", 15, |ui| ui.bounds("graph-revert").is_some());
    for what in ["graph-revert", "g-refresh", "g-search", "g-branch", "g-ci"] {
        inside(&mut ui, what);
    }

    // Project › Plan beside the Project column: the three columns fit.
    go(&mut ui, Place::Project(ProjectView::Plan));
    ui.wait("the plan's columns", 15, |ui| ui.bounds("flow-tasks").is_some());
    // The Project column gave way: its rows fit it (the Diagrams count shows).
    let first = ui.bounds("flow-intent").unwrap();
    for what in ["project.plan", "project.diagrams"] {
        let b = ui.bounds(what).unwrap();
        assert!(b.origin.x + b.size.width <= first.origin.x, "`{what}` {b:?} fits the Project column (the plan starts at {first:?})");
    }
    for what in ["flow-intent", "flow-reqs", "flow-tasks", "plan-more"] {
        inside(&mut ui, what);
    }
    for (what, least) in [("flow-intent", 150.), ("flow-reqs", 190.), ("flow-tasks", 190.)] {
        // Inside its 1 px border.
        let w = ui.bounds(what).unwrap().size.width;
        assert!(w >= px(least - 1.5), "`{what}` keeps its {least} px: {w:?}");
    }
    assert!(ui.bounds("jsui-error").is_none());
    assert!(ui.close());
}
