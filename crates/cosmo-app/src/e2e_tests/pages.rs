//! Settings' panes and the pages without a test of their own (Agents ›
//! History and Usage, Project › Screens): each opens, does its main thing
//! and closes, and the app's shortcuts work afterwards. In a window of the
//! smallest size a select near the bottom opens its menu over its trigger
//! instead of covering it, and the chosen section stays in sight in the
//! sections' column. Terminal's font menu sets the family. Only fake agents run.

use super::*;
use gpui_kit::{px, size};

/// Every section of Settings, and something each one shows.
const PANES: [(&str, &str); 14] = [
    ("settings.general", "sv-chat"),
    ("settings.agents", "sw-all-agents"),
    ("settings.skills", "skills-install"),
    ("settings.plugins", "add-plugin"),
    ("settings.mcp", "mcp-add"),
    ("settings.integrations", "int-open-linear"),
    ("settings.machines", "m-add"),
    ("settings.repositories", "rt-agents"),
    ("settings.cleanup", "cl-preview"),
    ("settings.project", "env-add"),
    ("settings.notifications", "sw-notify"),
    ("settings.appearance", "sw-animations"),
    ("settings.terminal", "tset-theme"),
    ("settings.shortcuts", "keys-reset-all"),
];

#[test]
fn settings_panes_open_their_controls_and_close() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    // The MCP pane lists the servers in the agents' own settings under the
    // tests' home, never the user's real ones: one server there, and the
    // pane lists exactly that one.
    let home = cosmo_core::home::dir().expect("the tests' home");
    assert_eq!(home, PathBuf::from(std::env::var_os(cosmo_core::home::VAR).expect("moved")), "the tests' home is moved");
    let gemini = home.join(".gemini");
    std::fs::create_dir_all(&gemini).unwrap();
    std::fs::write(gemini.join("settings.json"), r#"{"mcpServers":{"home-probe":{"command":"probe-server"}}}"#).unwrap();
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    // The smallest window the app allows.
    ui.cx.simulate_resize(size(px(1000.), px(680.)));
    ui.frame();

    ui.keys("ctrl-,");
    for (section, shows) in PANES {
        // The sections' column scrolls (the last ones are below it here).
        let nav = ui.bounds("settings-nav").expect("the sections");
        let b = ui.bounds(section).unwrap_or_else(|| panic!("{section} in the nav"));
        if b.origin.y + b.size.height > nav.origin.y + nav.size.height {
            ui.scroll_down("settings-nav");
        }
        ui.click(section);
        ui.wait(&format!("{section} to show `{shows}`"), 10, |ui| ui.bounds(shows).is_some());
        assert!(ui.bounds("jsui-error").is_none(), "{section} drew without an error");
        if section == "settings.mcp" {
            // Only the tests' home's server is found.
            ui.wait("the server in the tests' home", 10, |ui| ui.bounds("mcp-copy-0").is_some());
            assert!(ui.bounds("mcp-copy-1").is_none(), "no other agent settings were read");
        }
    }
    let _ = std::fs::remove_dir_all(&gemini);
    // Workspace cleanup: the pane's header names it; the pane does not
    // repeat its title under it (the Resource Manager's tab shows it).
    ui.click("settings.cleanup");
    ui.wait("the cleanup rules", 10, |ui| ui.bounds("cl-merged-0").is_some());
    assert!(ui.bounds("cleanup-title").is_none(), "no second title under the pane's header");

    // Terminal › Theme: the long menu does not cover its own trigger; a
    // pick sets the theme and closes it.
    ui.click("settings.terminal");
    let before = cosmo_core::term_settings::get().theme;
    ui.click("tset-theme");
    let trigger = ui.bounds("tset-theme").expect("the theme select");
    let menu = ui.bounds("menu").expect("the theme menu");
    let apart = menu.origin.y + menu.size.height <= trigger.origin.y || menu.origin.y >= trigger.origin.y + trigger.size.height;
    assert!(apart, "the menu {menu:?} leaves its trigger {trigger:?} visible");
    assert!(menu.origin.y >= px(0.) && menu.origin.y + menu.size.height <= px(680.), "the menu stays in the window: {menu:?}");
    ui.click("tset-theme-1");
    assert!(ui.bounds("menu").is_none(), "a pick closes the menu");
    assert_ne!(cosmo_core::term_settings::get().theme, before, "the theme was picked");
    ui.click("tset-theme");
    ui.click("tset-theme-0");
    assert_eq!(cosmo_core::term_settings::get().theme, before, "back to the app's colours");

    // Terminal › Font family: the menu lists the installed monospaced
    // families (each a font that loads); a pick sets the family, the
    // bundled row clears it.
    ui.click("tset-font");
    ui.wait("the installed fonts", 30, |ui| ui.bounds("tset-font-loading").is_none());
    assert!(ui.bounds("tset-font-bundled").is_some(), "the bundled font heads the menu");
    if ui.bounds("tset-font-0").is_some() {
        ui.click("tset-font-0");
        assert!(ui.bounds("menu").is_none(), "a pick closes the menu");
        assert!(!cosmo_core::term_settings::get().font_family.is_empty(), "a family was picked");
        ui.click("tset-font");
    }
    ui.click("tset-font-bundled");
    assert!(cosmo_core::term_settings::get().font_family.is_empty(), "back to the bundled font");

    // Shortcuts: Escape cancels a recording and leaves Settings open.
    ui.click("settings.shortcuts");
    ui.click("rec-app.palette");
    ui.keys("escape");
    assert!(ui.bounds("keys-reset-all").is_some(), "Escape while recording keeps Settings open");
    assert!(!std::fs::read_to_string(cosmo_core::keybindings::path()).unwrap_or_default().contains("app.palette"), "nothing was bound");

    // Search: rows without the words go, the section that has them shows.
    ui.click("settings.general");
    ui.click_text("settings-search");
    ui.type_text("animations");
    assert!(ui.bounds("sw-animations").is_some(), "search shows Appearance's row");
    assert!(ui.bounds("sv-chat").is_none(), "rows without the words go");
    // The chosen section is in sight in the sections' column.
    let (nav, b) = (ui.bounds("settings-nav").unwrap(), ui.bounds("settings.appearance").expect("Appearance in the nav"));
    assert!(b.origin.y >= nav.origin.y && b.origin.y + b.size.height <= nav.origin.y + nav.size.height, "the chosen section {b:?} is in sight in {nav:?}");

    // The close button closes it; the app's shortcuts work again.
    ui.click("set-close");
    assert!(ui.bounds("set-close").is_none(), "Settings closed");
    ui.keys("ctrl-k");
    ui.wait("the palette after Settings", 15, |ui| ui.bounds("palette").is_some());
    ui.keys("escape");
    assert!(ui.close());
}

/// One Claude transcript in the test's Claude folder (what History lists).
fn transcript(root: &Path, title: &str) {
    let home = PathBuf::from(std::env::var("CLAUDE_CONFIG_DIR").expect("the tests' Claude folder"));
    let dir = home.join("projects").join(cosmo_core::session::claude::encode_project(root));
    std::fs::create_dir_all(&dir).unwrap();
    let id = cosmo_core::model::new_id("s");
    let cwd = root.display().to_string().replace('\\', "\\\\");
    let lines = [
        format!(r#"{{"type":"user","uuid":"u1","sessionId":"{id}","cwd":"{cwd}","timestamp":"2026-12-01T10:00:00Z","message":{{"role":"user","content":"{title}"}}}}"#),
        format!(r#"{{"type":"assistant","uuid":"a1","sessionId":"{id}","cwd":"{cwd}","timestamp":"2026-12-01T10:01:00Z","message":{{"role":"assistant","model":"claude-sonnet-4-5","content":[{{"type":"text","text":"Done."}}],"usage":{{"input_tokens":10,"output_tokens":5}}}}}}"#),
    ];
    std::fs::write(dir.join(format!("{id}.jsonl")), lines.join("\n") + "\n").unwrap();
}

#[test]
fn history_usage_and_screens_pages_open_and_close() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    transcript(&root, "Tidy the README");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);

    // In the smallest window the tabs scroll sideways: the chosen one is
    // never cut off under the header's button.
    ui.cx.simulate_resize(size(px(1000.), px(680.)));
    ui.click("nav-agents");
    ui.click("hub-t-automations");
    let (tab, button) = (ui.bounds("hub-t-automations").unwrap(), ui.bounds("hub-new-automation").expect("New automation"));
    assert!(tab.origin.x + tab.size.width <= button.origin.x, "the chosen tab {tab:?} is clear of {button:?}");

    // Agents › History: the conversation is listed; a click shows its
    // details, another hides them.
    ui.click("hub-t-history");
    ui.click("h-reload");
    ui.wait("the conversation in History", 20, |ui| ui.bounds("hist-0").is_some());
    ui.click("hist-0");
    assert!(ui.bounds("h-cmd-0").is_some(), "the details show");
    ui.click("hist-0");
    assert!(ui.bounds("h-cmd-0").is_none(), "and hide again");

    // Agents › Usage: reads its records again.
    ui.click("hub-t-usage");
    assert!(ui.bounds("usage").is_some());
    ui.click("u-reload");
    assert!(ui.bounds("jsui-error").is_none());

    // Project › Screens opens; leaving the page closes it.
    ui.click("nav-project");
    ui.click("project.screens");
    ui.wait("the Screens page", 10, |ui| ui.place() == crate::state::Place::Project(crate::state::ProjectView::Screens));
    assert!(ui.bounds("jsui-error").is_none(), "Screens drew without an error");
    ui.click("nav-agents");
    assert!(matches!(ui.place(), crate::state::Place::Hub(_)));
    ui.keys("ctrl-k");
    ui.wait("the palette", 15, |ui| ui.bounds("palette").is_some());
    ui.keys("escape");
    assert!(ui.close());
}
