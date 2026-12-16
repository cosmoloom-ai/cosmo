//! Shell chrome: the strip (bell, Inbox, breadcrumb), the bell's panel
//! (read, unread, all read, clear, Escape), the status bar (keep awake, the
//! Ports panel), the keymap's filter, the pet and the crash report dialog.
//! No agents run.

use super::*;
use crate::notices::NoticeKind;

fn open_app() -> Ui {
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root)
}

fn history(ui: &mut Ui) -> Entity<crate::notices::History> {
    ui.app.read_with(&ui.cx, |a, _| a.history())
}

fn unread(ui: &mut Ui) -> usize {
    let h = history(ui);
    h.read_with(&ui.cx, |h, _| h.unread())
}

#[test]
fn the_strip_opens_the_bell_and_the_inbox() {
    let Some(_g) = setup() else { return };
    let mut ui = open_app();
    assert!(ui.bounds("jsui-error").is_none(), "every script loaded");
    assert!(ui.bounds("strip").is_some() && ui.bounds("strip-drag").is_some(), "the strip and its drag area");
    assert!(ui.bounds("status-bar").is_some(), "the status bar");

    // Two notices: the bell counts them; its panel lists them.
    let root = ui.read(|s| s.ws.as_ref().map(|w| w.root.clone())).unwrap();
    let h = history(&mut ui);
    ui.cx.update(|_, cx| {
        h.update(cx, |h, cx| {
            h.push(NoticeKind::Finished, "Claude finished".into(), "Refactor the cart".into(), Some(root.clone()), Some("r1".into()));
            h.push(NoticeKind::Info, "Build done".into(), String::new(), None, None);
            cx.notify();
        })
    });
    ui.click("bell");
    assert!(ui.bounds("notice-panel").is_some(), "the bell opens its panel");
    assert!(ui.bounds("notice-0").is_some() && ui.bounds("notice-1").is_some());
    assert_eq!(unread(&mut ui), 2);

    // The dot marks one read, and unread again; "Mark all read" reads all.
    ui.click("notice-read-0");
    assert_eq!(unread(&mut ui), 1);
    ui.click("notice-read-0");
    assert_eq!(unread(&mut ui), 2);
    ui.click("notices-all-read");
    assert_eq!(unread(&mut ui), 0);
    assert!(ui.bounds("notices-all-read").is_none(), "nothing left to mark");

    // Escape closes the panel and gives the keyboard back to the app.
    ui.keys("escape");
    assert!(ui.bounds("notice-panel").is_none(), "Escape closes the panel");
    ui.keys("ctrl-/");
    assert!(ui.bounds("keymap-close").is_some(), "shortcuts work after the panel");
    ui.keys("escape");

    // A notice with a session jumps there: the panel goes; one without
    // stays (it is only marked read).
    ui.click("bell");
    ui.click("notice-0");
    assert!(ui.bounds("notice-panel").is_some(), "no session behind it");
    ui.click("notice-1");
    assert!(ui.bounds("notice-panel").is_none(), "the jump closes the panel");

    // The bell again, then its close button; Clear empties the history.
    ui.click("bell");
    ui.click("notices-clear");
    assert_eq!(history(&mut ui).read_with(&ui.cx, |h, _| h.entries.len()), 0);
    assert!(ui.bounds("notice-0").is_none());
    ui.click("notices-close");
    assert!(ui.bounds("notice-panel").is_none());

    // The Inbox button opens and closes the drawer.
    ui.click("inbox-btn");
    assert!(ui.bounds("inbox-drawer").is_some(), "the Inbox opens");
    ui.click("inbox-btn");
    assert!(ui.bounds("inbox-drawer").is_none(), "and closes");
    assert!(ui.close());
}

#[test]
fn the_status_bar_keeps_awake_and_opens_the_ports() {
    let Some(_g) = setup() else { return };
    let mut ui = open_app();
    let before = ui.read(|s| s.prefs.keep_awake);
    ui.click("sb-awake");
    ui.pump(100);
    assert_ne!(ui.read(|s| s.prefs.keep_awake), before, "the coffee segment toggles keep awake");
    ui.click("sb-awake");
    ui.pump(100);
    assert_eq!(ui.read(|s| s.prefs.keep_awake), before);

    ui.click("sb-ports");
    assert!(ui.bounds("ports").is_some() && ui.bounds("ports-refresh").is_some(), "the Ports panel");
    ui.click("ports-refresh");
    ui.keys("escape");
    assert!(ui.bounds("ports").is_none(), "Escape closes it");
    ui.click("sb-ports");
    ui.click("ports-close");
    assert!(ui.bounds("ports").is_none(), "and its close button");
    assert!(ui.close());
}

#[test]
fn the_keymap_filter_clears_before_it_closes() {
    let Some(_g) = setup() else { return };
    let mut ui = open_app();
    ui.keys("ctrl-/");
    assert!(ui.bounds("keymap").is_some());
    ui.keys("p a n e");
    // The first Escape clears what was typed, the second closes.
    ui.keys("escape");
    assert!(ui.bounds("keymap").is_some(), "Escape cleared the filter first");
    ui.keys("escape");
    assert!(ui.bounds("keymap").is_none(), "then closed");
    // Its close button too.
    ui.keys("ctrl-/");
    ui.click("keymap-close");
    assert!(ui.bounds("keymap").is_none());
    assert!(ui.close());
}

#[test]
fn the_pet_and_the_crash_report() {
    let Some(_g) = setup() else { return };
    let mut ui = open_app();
    assert!(ui.bounds("pet").is_none(), "off by default");
    let st = ui.state();
    ui.cx.update(|_, cx| {
        st.update(cx, |s, cx| {
            s.prefs.pet = true;
            cx.notify();
        })
    });
    assert!(ui.bounds("pet").is_some(), "Settings › Appearance › Pet shows it");
    assert!(ui.bounds("pet-hat").is_none(), "nothing over its head on the home page");
    // In a session: its agent's logo over its head.
    ui.cx.update(|_, cx| {
        st.update(cx, |s, cx| {
            let mut run = cosmo_core::orchestrator::RunInfo::bare("pet-run", cosmo_core::orchestrator::RunState::Done, false);
            run.agent = cosmo_core::providers::AgentKind::CODEX;
            s.runs.push(run);
            s.selected_run = Some("pet-run".into());
            s.place = crate::state::Place::Agents;
            cx.notify();
        })
    });
    ui.pump(50);
    assert!(ui.bounds("pet-hat").is_some(), "a session: the agent over its head");
    ui.cx.update(|_, cx| {
        st.update(cx, |s, cx| {
            s.selected_run = None;
            s.runs.retain(|r| r.id != "pet-run");
            s.place = crate::state::Place::Terminal;
            cx.notify();
        })
    });
    ui.pump(50);
    assert!(ui.bounds("pet-hat").is_some(), "a terminal: a terminal over its head");
    // A click opens the command palette.
    ui.click("pet");
    ui.wait("the palette", 15, |ui| ui.bounds("palette").is_some());
    ui.keys("escape");

    // A crash report from the last run is offered; Copy says so; Dismiss
    // (or Escape) puts it away.
    let report = "Cosmo crash report\n\npanic: boom at x.rs:1\n".to_string();
    ui.app.update(&mut ui.cx, |a, cx| a.offer_crash(PathBuf::from("crash-report.txt"), report.clone(), cx));
    assert!(ui.bounds("crash").is_some(), "the crash report dialog");
    ui.click("crash-copy");
    ui.pump(100);
    assert!(ui.read(|s| s.toast.is_some()), "copied");
    ui.click("crash-dismiss");
    assert!(ui.bounds("crash").is_none(), "dismissed");
    ui.app.update(&mut ui.cx, |a, cx| a.offer_crash(PathBuf::from("crash-report.txt"), report.clone(), cx));
    assert!(ui.bounds("crash").is_some());
    ui.keys("escape");
    assert!(ui.bounds("crash").is_none(), "Escape dismisses it");
    assert!(ui.close());
}

/// The sidebar's text fields and tooltips (the shared `field` and `tip`
/// natives): an icon button's tooltip shows under the pointer; the filter
/// takes the keyboard as it opens and Escape closes it; Rename puts a field
/// with the name selected in the row, typing replaces it and Enter keeps it.
#[test]
fn sidebar_fields_take_the_keyboard_and_tooltips_show() {
    let Some(_g) = setup() else { return };
    let mut ui = open_app();
    let root = ui.open_roots().0[0].display().to_string();

    let b = ui.bounds("side-collapse").expect("the hide button");
    ui.cx.simulate_mouse_move(b.center(), None, Modifiers::none());
    ui.pump(800);
    assert!(ui.bounds("jsui-tooltip").is_some(), "its tooltip is up");

    ui.click("side-find");
    ui.pump(100);
    assert!(ui.bounds("side-filter-field").is_some(), "the filter opens");
    ui.type_text("zz");
    ui.keys("escape");
    ui.pump(100);
    assert!(ui.bounds("side-filter-field").is_none(), "Escape closes it");

    ui.right_click("ws-row-0");
    ui.click("ws-m-rename");
    ui.pump(100);
    assert!(ui.bounds("side-rename-field").is_some(), "the rename field is in the row");
    ui.type_text("Shop");
    ui.keys("enter");
    ui.pump(200);
    assert!(ui.bounds("side-rename-field").is_none(), "Enter closes it");
    let name = ui.read(|s| s.prefs.sidebar.ws_names.get(&root).cloned());
    assert_eq!(name.as_deref(), Some("Shop"), "the typed name replaced the selected one");
    assert!(ui.bounds("jsui-error").is_none());
    assert!(ui.close());
}

/// The window's script (`ui/surfaces/app.js`): the sidebar slides away and
/// back, an overlay's scrim closes it, What's new closes with its button
/// and with Escape wherever the focus is, and the app's keys keep working.
#[test]
fn the_window_script_lays_out_its_layers() {
    let Some(_g) = setup() else { return };
    let mut ui = open_app();
    assert!(ui.bounds("jsui-error").is_none(), "every script loaded");
    assert!(ui.bounds("sheet").is_some() && ui.bounds("status-bar").is_some());

    // The sidebar hides (the strip leads with "Show sidebar") and comes back.
    // Hidden, its column stays at no width, so its script keeps its state
    // and the sidebar comes back as it was, not drawn afresh.
    let width = |ui: &mut Ui| ui.bounds("side-column").map(|b| b.size.width);
    let shown = width(&mut ui).expect("the sidebar's column");
    assert!(shown > gpui_kit::px(100.));
    ui.cx.update(|_, cx| crate::jsui::bridge::take_causes(cx));
    ui.click("side-collapse");
    ui.pump(400);
    assert_eq!(width(&mut ui), Some(gpui_kit::px(0.)), "the sidebar is gone once it slid away");
    ui.click("show-side");
    ui.pump(400);
    assert!(ui.bounds("show-side").is_none());
    assert_eq!(width(&mut ui), Some(shown), "the sidebar is back at its width");
    let causes = ui.cx.update(|_, cx| crate::jsui::bridge::take_causes(cx));
    assert!(!causes.contains("renewed:sidebar"), "the sidebar's script was kept, not started afresh: {causes}");
    let b = ui.bounds("side-collapse").expect("the hide button");
    assert!(b.size.width > gpui_kit::px(0.) && b.origin.x < shown, "the hide button is within the sidebar");

    // A click on the scrim closes the palette; the keys still work after it.
    ui.keys("ctrl-k");
    assert!(ui.bounds("palette").is_some());
    let scrim = ui.bounds("scrim").expect("the overlay's scrim");
    ui.cx.simulate_click(gpui_kit::point(scrim.origin.x + gpui_kit::px(8.), scrim.origin.y + gpui_kit::px(8.)), Modifiers::none());
    ui.frame();
    assert!(ui.bounds("palette").is_none(), "the scrim closes it");
    ui.keys("ctrl-k");
    assert!(ui.bounds("palette").is_some(), "the keys work after it");
    ui.keys("escape");
    assert!(ui.bounds("palette").is_none());

    // What's new: its notes in the window's layer; "Got it" closes, so does
    // Escape with the focus on the app.
    let dir = cosmo_core::config::AppConfig::dir();
    cosmo_core::update::save_notes(&dir, cosmo_core::update::CURRENT, "## Notes\n\n- One\n- Two");
    ui.cx.dispatch_action(crate::ShowWhatsNew);
    ui.frame();
    assert!(ui.bounds("whats-new").is_some() && ui.bounds("whats-new-notes").is_some(), "What's new shows");
    ui.click("whats-new-ok");
    assert!(ui.bounds("whats-new").is_none(), "Got it closes it");
    ui.cx.dispatch_action(crate::ShowWhatsNew);
    ui.frame();
    let app = ui.app.clone();
    ui.cx.update(|window, cx| {
        let f = app.read(cx).focus_handle.clone();
        window.focus(&f, cx);
    });
    ui.keys("escape");
    assert!(ui.bounds("whats-new").is_none(), "Escape closes it");
    let _ = std::fs::remove_file(dir.join("release-notes.json"));
    ui.keys("ctrl-/");
    assert!(ui.bounds("keymap-close").is_some(), "the keys work after it");
    assert!(ui.close());
}

/// With Settings › Appearance › Animations on (off by default, when every
/// transition is drawn at its end), the sidebar slides: its column runs
/// through the widths between, one mark stands in for the sidebar's and the
/// strip's while it moves, and the sidebar's script is kept all along.
#[test]
fn the_sidebar_slides_when_animations_are_on() {
    let Some(_g) = setup() else { return };
    let mut ui = open_app();
    ui.cx.update(|_, cx| cx.set_reduce_motion(false));
    let width = |ui: &mut Ui| ui.bounds("side-column").map(|b| b.size.width);
    let shown = width(&mut ui).expect("the sidebar's column");
    ui.cx.update(|_, cx| crate::jsui::bridge::take_causes(cx));

    ui.click("side-collapse");
    ui.pump(100);
    let mid = width(&mut ui).expect("the column while it slides away");
    assert!(mid > gpui_kit::px(8.) && mid < shown, "part way: {mid:?} of {shown:?}");
    assert!(ui.bounds("side-mark").is_some(), "one mark while it slides");
    ui.pump(400);
    assert_eq!(width(&mut ui), Some(gpui_kit::px(0.)), "gone once it slid away");
    assert!(ui.bounds("side-mark").is_none(), "the strip draws the mark again");

    ui.click("show-side");
    ui.pump(100);
    let mid = width(&mut ui).expect("the column while it slides in");
    assert!(mid > gpui_kit::px(8.) && mid < shown, "part way back: {mid:?} of {shown:?}");
    ui.pump(400);
    assert_eq!(width(&mut ui), Some(shown), "back at its width");
    let causes = ui.cx.update(|_, cx| crate::jsui::bridge::take_causes(cx));
    assert!(!causes.contains("renewed:sidebar"), "the sidebar's script was kept: {causes}");
    assert!(ui.close());
}
