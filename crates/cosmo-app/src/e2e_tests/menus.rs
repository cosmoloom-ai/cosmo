//! Escape closes an open menu wherever the keyboard is: a page's menus
//! (Project › Plan's more menu, Git › History's branch menu) open while the
//! keyboard stays at the app root; a select's menu in Settings closes
//! before Settings does. With no menu open Escape goes on as before (it
//! closes Settings). No agents run.

use super::*;
use crate::state::{GitView, Place, ProjectView};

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

#[test]
fn escape_closes_page_menus_and_a_select_before_its_dialog() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);

    // Project › Plan: the more menu.
    go(&mut ui, Place::Project(ProjectView::Plan));
    ui.wait("the Plan page", 15, |ui| ui.bounds("plan-more").is_some());
    ui.click("plan-more");
    assert!(ui.bounds("pm-derive").is_some(), "the more menu is open");
    ui.keys("escape");
    assert!(ui.bounds("pm-derive").is_none(), "Escape closed the more menu");
    // It opens again with the next click (Escape is not a press outside).
    ui.click("plan-more");
    assert!(ui.bounds("pm-derive").is_some(), "the more menu opens again");
    ui.keys("escape");
    assert!(ui.bounds("menu").is_none());

    // Git › History: the branch menu.
    go(&mut ui, Place::Git(GitView::History));
    ui.wait("the History toolbar", 15, |ui| ui.bounds("g-branch").is_some());
    ui.click("g-branch");
    assert!(ui.bounds("gb-all").is_some(), "the branch menu is open");
    ui.keys("escape");
    assert!(ui.bounds("gb-all").is_none(), "Escape closed the branch menu");
    assert!(matches!(ui.place(), Place::Git(GitView::History)), "and nothing else happened");

    // Settings › Terminal: Escape closes the theme menu, then Settings.
    ui.keys("ctrl-,");
    ui.wait("Settings", 10, |ui| ui.bounds("settings.terminal").is_some());
    ui.click("settings.terminal");
    ui.wait("the Terminal pane", 10, |ui| ui.bounds("tset-theme").is_some());
    ui.click("tset-theme");
    assert!(ui.bounds("menu").is_some(), "the theme menu is open");
    ui.keys("escape");
    assert!(ui.bounds("menu").is_none(), "Escape closed the menu");
    assert!(ui.bounds("tset-theme").is_some(), "and left Settings open");
    ui.keys("escape");
    assert!(ui.bounds("set-close").is_none(), "with no menu open Escape closes Settings");
    ui.keys("ctrl-k");
    ui.wait("the palette", 15, |ui| ui.bounds("palette").is_some());
    ui.keys("escape");
    assert!(ui.close());
}
