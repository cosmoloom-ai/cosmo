//! Tabs and panes (`places::tabs`): terminal tabs open, split into
//! a second group, a tab dragged onto a group's edge opens a new group
//! there, Ctrl+Tab goes back to the previous tab, the tab keys step and
//! close, the layout comes back after a restart, and the tabs open in a
//! window of their own. Pane moves in the Terminal place: a pane
//! dragged by its grip swaps with another, and moves out to a tab of its
//! own with its shell running.

use super::*;
use cosmo_core::tabs::{TabKind, TabLayout};

fn layout(ui: &mut Ui, root: &Path) -> TabLayout {
    let store = ui.read(|s| s.ws.as_ref().map(|w| w.store.clone())).expect("a workspace");
    cosmo_core::tabs::load(&store, root)
}

fn shells(ui: &mut Ui) -> usize {
    ui.read(|s| s.shells.as_ref().map(|x| x.list().len()).unwrap_or_default())
}

fn drag(ui: &mut Ui, from: gpui_kit::Point<gpui_kit::Pixels>, to: gpui_kit::Point<gpui_kit::Pixels>) {
    let left = Some(gpui_kit::MouseButton::Left);
    ui.cx.simulate_event(gpui_kit::MouseDownEvent { button: gpui_kit::MouseButton::Left, position: from, modifiers: Modifiers::none(), click_count: 1, first_mouse: false });
    ui.frame();
    let start = gpui_kit::point(from.x + gpui_kit::px(12.), from.y + gpui_kit::px(4.));
    ui.cx.simulate_event(gpui_kit::MouseMoveEvent { position: start, pressed_button: left, modifiers: Modifiers::none() });
    ui.frame();
    ui.cx.simulate_event(gpui_kit::MouseMoveEvent { position: to, pressed_button: left, modifiers: Modifiers::none() });
    ui.frame();
    ui.cx.simulate_event(gpui_kit::MouseMoveEvent { position: to, pressed_button: left, modifiers: Modifiers::none() });
    ui.frame();
    ui.cx.simulate_event(gpui_kit::MouseUpEvent { button: gpui_kit::MouseButton::Left, position: to, modifiers: Modifiers::none(), click_count: 1 });
    ui.frame();
}

#[test]
fn tabs_split_drag_switch_and_restore() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    let mut ui = Ui::open(cfg.clone(), &root);
    let mac = cfg!(target_os = "macos");

    // The Tabs place: an empty group with the landing.
    ui.click("nav-tabs");
    assert_eq!(ui.place(), crate::state::Place::Tabs);
    assert!(ui.bounds("tabs-view").is_some());
    assert!(ui.bounds("tab-landing-0").is_some(), "the empty pane's landing");

    // Mod+T: a terminal tab, its shell one of the workspace's terminals.
    ui.keys(if mac { "cmd-t" } else { "ctrl-t" });
    ui.wait("the terminal tab", 20, |ui| shells(ui) == 1);
    let l = layout(&mut ui, &root);
    assert_eq!(l.tabs().len(), 1);
    let (g1, t1) = (l.focused.clone(), l.tabs()[0].id.clone());
    assert!(matches!(&l.tabs()[0].kind, TabKind::Terminal { .. }));
    assert!(ui.bounds(&format!("tab-{t1}")).is_some());

    // Split right: a terminal tab's split opens a new terminal beside it.
    ui.click("tabs-split-right");
    ui.wait("the split's terminal", 20, |ui| shells(ui) == 2);
    let l = layout(&mut ui, &root);
    assert_eq!(l.group_order().len(), 2);
    let g2 = l.focused.clone();
    let t2 = l.active_tab().unwrap().to_string();
    let (r1, r2) = (ui.bounds(&format!("tab-group-{g1}")).unwrap(), ui.bounds(&format!("tab-group-{g2}")).unwrap());
    assert!(r1.right() <= r2.left(), "side by side: {r1:?} {r2:?}");

    // Drag t2 onto the bottom edge of g1: a new group below g1 holds it,
    // and the emptied g2 goes.
    let from = ui.bounds(&format!("tab-{t2}")).unwrap().center();
    let to = gpui_kit::point(r1.center().x, r1.bottom() - gpui_kit::px(6.));
    drag(&mut ui, from, to);
    let l = layout(&mut ui, &root);
    assert_eq!(l.group_order().len(), 2, "{l:?}");
    assert!(l.group(&g2).is_none(), "the emptied group went");
    let g3 = l.group_of(&t2).unwrap().to_string();
    assert_eq!(l.group_order(), [g1.clone(), g3.clone()]);
    let (r1, r3) = (ui.bounds(&format!("tab-group-{g1}")).unwrap(), ui.bounds(&format!("tab-group-{g3}")).unwrap());
    assert!(r1.bottom() <= r3.top(), "stacked: {r1:?} {r3:?}");

    // A second tab in g3 (the terminal has the keys: off macOS Ctrl+T is
    // the shell's; the app's new-terminal key, bound everywhere, opens a
    // tab here on every system), then Ctrl+Tab goes back to t2 (recent
    // switcher).
    ui.keys("ctrl-shift-`");
    ui.wait("the third terminal", 20, |ui| shells(ui) == 3);
    let t3 = layout(&mut ui, &root).active_tab().unwrap().to_string();
    assert_ne!(t3, t2);
    ui.keys("ctrl-tab");
    if ui.bounds("tab-switcher").is_some() {
        ui.keys("enter");
    }
    ui.frame();
    assert_eq!(layout(&mut ui, &root).active_tab(), Some(t2.as_str()), "back to the previous tab");
    // Next tab (all types) steps to t3 in the group's order; Mod+W closes it with its shell.
    ui.keys(if mac { "cmd-shift-]" } else { "ctrl-shift-]" });
    assert_eq!(layout(&mut ui, &root).active_tab(), Some(t3.as_str()));
    ui.keys(if mac { "cmd-w" } else { "ctrl-shift-w" });
    ui.wait("the closed tab's terminal to go", 20, |ui| shells(ui) == 2);
    let l = layout(&mut ui, &root);
    assert!(l.tab(&t3).is_none());
    assert_eq!(l.active_tab(), Some(t2.as_str()));

    // The tabs in a window of their own: one more window, the same tabs.
    let before = ui.cx.windows().len();
    ui.click("tabs-popout");
    ui.pump(200);
    let windows = ui.cx.windows();
    assert_eq!(windows.len(), before + 1, "a pop-out window opened");
    let main = ui.cx.update(|window, _| window.window_handle().window_id());
    for w in windows.into_iter().filter(|w| w.window_id() != main) {
        let _ = ui.cx.update_window(w, |_, window, _| window.remove_window());
    }
    ui.pump(100);

    // After a restart the layout is back as it was.
    assert!(ui.close());
    let mut ui = Ui::open(cfg, &root);
    ui.click("nav-tabs");
    let l = layout(&mut ui, &root);
    assert_eq!(l.group_order(), [g1.clone(), g3.clone()]);
    assert!(ui.bounds(&format!("tab-{t1}")).is_some() && ui.bounds(&format!("tab-{t2}")).is_some(), "both tabs back");
    assert!(ui.close());
}

#[test]
fn terminal_panes_drag_to_swap_and_move_out() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    let mut ui = Ui::open(cfg, &root);
    let mac = cfg!(target_os = "macos");
    let selected = |ui: &mut Ui| ui.read(|s| s.selected_shell.clone()).unwrap_or_default();
    let order = |ui: &mut Ui, id: &str| ui.read(|s| s.shells.as_ref().and_then(|x| x.layout(id)).map(|l| l.terminals().iter().map(|t| t.to_string()).collect::<Vec<_>>())).unwrap_or_default();

    ui.keys("ctrl-shift-`");
    ui.wait("the terminal", 20, |ui| shells(ui) == 1);
    ui.frame();
    let a = selected(&mut ui);
    ui.keys(if mac { "cmd-d" } else { "ctrl-shift-o" });
    ui.wait("the split", 20, |ui| shells(ui) == 2);
    ui.frame();
    let b = selected(&mut ui);
    assert_eq!(order(&mut ui, &a), [a.clone(), b.clone()]);

    // B's grip dropped on the middle of A swaps them.
    let grip = ui.bounds(&format!("pane-grip-{b}")).expect("the pane grip").center();
    let target = ui.bounds(&format!("shell-pane-{a}")).unwrap().center();
    drag(&mut ui, grip, target);
    assert_eq!(order(&mut ui, &a), [b.clone(), a.clone()], "swapped");
    assert_eq!(selected(&mut ui), b, "the dragged pane keeps the keys");

    // Pane move: b out to a tab of its own, its shell still running.
    // Its shell starts off the window's thread (slower on Windows).
    let started = |ui: &mut Ui| ui.read(|s| s.shells.as_ref().and_then(|x| x.get(&b)).and_then(|t| t.session.clone()));
    ui.wait("B's shell", 20, |ui| started(ui).is_some());
    let session = started(&mut ui).unwrap();
    ui.right_click("term-header");
    ui.click("hm-move-new-tab");
    assert_eq!(order(&mut ui, &a), std::slice::from_ref(&a));
    assert_eq!(order(&mut ui, &b), std::slice::from_ref(&b));
    assert!(session.try_wait().is_none(), "the shell kept running");
    assert_eq!(shells(&mut ui), 2);

    // Open in tabs: the Tabs place shows it as a terminal tab.
    ui.click("term-open-tabs");
    assert_eq!(ui.place(), crate::state::Place::Tabs);
    let l = layout(&mut ui, &root);
    assert!(l.tabs().iter().any(|t| t.kind == TabKind::Terminal { shell: b.clone() }), "{l:?}");
    drop(session);
    assert!(ui.close());
}
