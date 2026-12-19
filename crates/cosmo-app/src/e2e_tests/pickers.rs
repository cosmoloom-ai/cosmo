//! The task overlays and pickers drawn by UI scripts: the Resource Manager
//! (with Settings' Workspace Cleanup inside it), the command palette, the
//! onboarding flow (with the agent picker) and the emulator pane. Each opens,
//! does its main thing and closes with Escape, giving the keyboard back.

use super::*;

fn dispatch(ui: &mut Ui, action: Box<dyn gpui_kit::Action>) {
    ui.cx.update(|window, cx| window.dispatch_action(action, cx));
    ui.pump(200);
}

#[test]
fn resource_manager_tabs_and_cleanup_rules() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    dispatch(&mut ui, Box::new(crate::overlays::resources::ShowResources));
    ui.wait("the resource manager", 15, |ui| ui.bounds("res-kill-all").is_some());
    assert!(ui.bounds("jsui-error").is_none());
    // Workspaces: the scan lists the main checkout, which cannot be selected.
    ui.click("res-tab-ws");
    ui.wait("the workspaces tab", 15, |ui| ui.bounds("res-sort-size").is_some());
    ui.click("res-sort-size");
    // Cleanup rules: the Settings pane, drawn inside.
    ui.click("res-tab-rules");
    ui.wait("the cleanup rules", 15, |ui| ui.bounds("cl-merged-0").is_some());
    assert!(ui.bounds("cleanup-title").is_some(), "the pane names itself inside the manager");
    ui.click("cl-preview");
    ui.pump(500);
    assert!(ui.bounds("jsui-error").is_none());
    // Escape closes it and the app has the keyboard again (Ctrl+N works).
    ui.keys("escape");
    ui.pump(200);
    assert!(ui.bounds("res-tab-rules").is_none(), "Escape closed the manager");
    ui.keys("ctrl-n");
    ui.pump(200);
    assert!(ui.bounds("la-start").is_some(), "the app's shortcuts work after it closed");
    assert!(ui.close());
}

#[test]
fn onboarding_walks_its_steps_with_the_agent_picker() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    dispatch(&mut ui, Box::new(crate::ShowOnboarding));
    ui.wait("the onboarding", 15, |ui| ui.bounds("ob-next").is_some());
    ui.click("ob-terminal");
    assert_eq!(ui.read(|s| s.prefs.session_view), crate::prefs::SessionView::Terminal, "the choice is saved at once");
    ui.click("ob-next");
    // The default agent: the agent picker inside the flow.
    ui.wait("the agent picker", 15, |ui| ui.bounds("onboarding-agent-trigger").is_some());
    ui.click("onboarding-agent-trigger");
    ui.wait("its popup", 15, |ui| ui.bounds("onboarding-agent-popup").is_some());
    ui.click("onboarding-agent-e-High");
    assert_eq!(ui.read(|s| s.config.provider(s.config.default_agent).default_effort), cosmo_core::providers::Effort::High, "the picker edits the default agent");
    ui.keys("escape");
    ui.pump(200);
    assert!(ui.bounds("onboarding-agent-popup").is_none(), "Escape closes the popup");
    assert!(ui.bounds("ob-next").is_some(), "and not the flow");
    for _ in 0..4 {
        ui.click("ob-next");
    }
    ui.wait("the last step", 15, |ui| ui.bounds("ob-finish").is_some());
    ui.click("ob-finish");
    ui.pump(200);
    assert!(ui.bounds("onboarding").is_none(), "finished");
    assert_eq!(ui.read(|s| s.prefs.onboarding), crate::prefs::Onboarding::Done);
    assert!(ui.close());
}

#[test]
fn emulator_pane_opens_and_closes() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    dispatch(&mut ui, Box::new(crate::overlays::emulator::ShowEmulator));
    ui.wait("the emulator pane", 15, |ui| ui.bounds("emu-close").is_some());
    assert!(ui.bounds("jsui-error").is_none());
    ui.keys("escape");
    ui.pump(200);
    assert!(ui.bounds("emu-close").is_none(), "Escape closed it");
    ui.keys("ctrl-n");
    ui.pump(200);
    assert!(ui.bounds("la-start").is_some(), "the app has the keyboard again");
    assert!(ui.close());
}

#[test]
fn palette_filters_moves_and_runs() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    ui.keys("ctrl-k");
    ui.wait("the palette", 15, |ui| ui.bounds("palette").is_some());
    assert!(ui.bounds("jsui-error").is_none());
    // Down moves the keyboard's row; typing starts again from the top.
    ui.keys("down down");
    ui.type_text("shortcuts");
    ui.pump(200);
    ui.keys("enter");
    ui.pump(300);
    assert!(ui.bounds("palette").is_none(), "Enter ran the row and closed the palette");
    assert!(ui.bounds("keymap").is_some(), "the keymap opened");
    ui.click("keymap-close");
    // Escape closes it; the app's shortcuts work again.
    ui.keys("ctrl-k");
    ui.wait("the palette again", 15, |ui| ui.bounds("palette").is_some());
    ui.keys("escape");
    ui.pump(200);
    assert!(ui.bounds("palette").is_none());
    ui.keys("ctrl-n");
    ui.pump(200);
    assert!(ui.bounds("la-start").is_some());
    assert!(ui.close());
}

/// A shortcut held down runs once: the system's repeats of Ctrl+K do not
/// close the palette again, and a fresh press does.
#[test]
fn a_held_toggle_key_runs_once() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    ui.hold("ctrl-k", 6);
    ui.wait("the palette", 15, |ui| ui.bounds("palette").is_some());
    ui.pump(300);
    assert!(ui.bounds("palette").is_some(), "the repeats left the palette open");
    ui.keys("ctrl-k");
    ui.pump(300);
    assert!(ui.bounds("palette").is_none(), "a new press closed it");
    // Two quick presses whose release never came (⌘K on macOS) are two
    // presses: open, then closed.
    ui.press_twice_unreleased("ctrl-k");
    ui.pump(300);
    assert!(ui.bounds("palette").is_none(), "the second press closed it again");
    ui.keys("ctrl-k");
    ui.wait("the palette once more", 15, |ui| ui.bounds("palette").is_some());
    // A key let go while the palette has the keys is heard (the palette is
    // drawn outside the app's root).
    ui.cx.simulate_keystrokes("a");
    assert!(crate::held_keys::is_down("a"));
    ui.cx.simulate_event(gpui_kit::KeyUpEvent { keystroke: gpui_kit::Keystroke::parse("a").unwrap() });
    assert!(!crate::held_keys::is_down("a"), "the release was heard");
    assert!(ui.close());
}

/// What is typed in the dialogs' fields reaches their controllers: a board
/// status renamed with Enter, a crew saved under the name typed.
#[test]
fn typed_text_reaches_the_dialogs() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let board_file = cosmo_core::config::AppConfig::dir().join("workspace-board.json");
    let _ = std::fs::remove_file(&board_file);
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    dispatch(&mut ui, Box::new(crate::overlays::board::ToggleWorkspaceBoard));
    ui.wait("the board", 15, |ui| ui.bounds("board-settings").is_some());
    ui.click("board-settings");
    ui.wait("the board settings", 15, |ui| ui.bounds("bs-name-0").is_some());
    ui.click("bs-name-0");
    ui.pump(200);
    // The old name is selected: typing replaces it.
    ui.type_text("Later");
    ui.keys("enter");
    ui.wait("the status renamed", 15, |_| cosmo_core::workspace_status::Board::load().statuses.first().is_some_and(|s| s.label == "Later"));
    // Escape closes the settings, then the board: the keyboard stayed in it.
    ui.keys("escape");
    ui.pump(200);
    assert!(ui.bounds("bs-add").is_none(), "the settings closed");
    ui.keys("escape");
    ui.pump(200);
    assert!(ui.bounds("board-settings").is_none(), "the board closed");
    let _ = std::fs::remove_file(&board_file);

    ui.click("nav-agents");
    ui.click("hub-t-crews");
    ui.click("hub-new-crew");
    ui.wait("the crew editor", 15, |ui| ui.bounds("crew-save").is_some());
    // Select all is Cmd+A on macOS (Ctrl+A goes to the start of the line).
    ui.keys(if cfg!(target_os = "macos") { "cmd-a" } else { "ctrl-a" });
    ui.type_text("Night shift");
    ui.click("crew-save");
    let store = cosmo_core::store::Store::new(&root);
    ui.wait("the crew saved", 15, |_| cosmo_core::crew::load(&store).iter().any(|c| c.name == "Night shift"));
    assert!(ui.close());
}

#[test]
fn quick_open_finds_and_opens_a_file() {
    let Some(_g) = setup() else { return };
    let root = repo();
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(root.join("src").join("needle.rs"), "fn needle() {}\n").unwrap();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    dispatch(&mut ui, Box::new(crate::editor::QuickOpen));
    ui.wait("quick open", 15, |ui| ui.bounds("quick-open").is_some());
    assert!(ui.bounds("jsui-error").is_none());
    ui.type_text("needle");
    ui.wait("the file found", 15, |ui| ui.bounds("qo-0").is_some());
    ui.keys("enter");
    ui.pump(300);
    assert!(ui.bounds("quick-open").is_none(), "Enter opened the file and closed Quick Open");
    // Again, and Escape closes it.
    dispatch(&mut ui, Box::new(crate::editor::QuickOpen));
    ui.wait("quick open again", 15, |ui| ui.bounds("quick-open").is_some());
    ui.keys("escape");
    ui.pump(200);
    assert!(ui.bounds("quick-open").is_none());
    assert!(ui.close());
}
