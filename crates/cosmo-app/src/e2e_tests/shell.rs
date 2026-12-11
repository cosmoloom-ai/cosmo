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
