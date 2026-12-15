//! MacOS menu bar (`window/menu`): Cosmo, File,
//! Edit, View, Window and Help. Each item runs the same action as its key,
//! and macOS shows the key bound to it (the user's own from
//! `keybindings.json`, as `keymap::bind_all` binds them). Only macOS has a
//! menu bar; elsewhere the palette lists the same commands.

use crate::i18n::t;
use crate::{
    CheckForUpdates, CloseWindow, MinimizeWindow, NewSession, NewTask, NewTerminal, NewWorktreeAction, NextAgent, OpenFolder, OpenSettings, PreviousAgent, Quit, ReloadConfig, ShowKeymap, ShowOnboarding, ShowPorts,
    ShowWhatsNew, ToggleChanges, ToggleInbox, ToggleNotifications, TogglePalette, ToggleTheme,
};
use gpui_kit::component::input::{Copy, Cut, Paste, Redo, SelectAll, Undo};
use gpui_kit::*;

/// The menus, titles in the UI language.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn app_menus() -> Vec<Menu> {
    vec![
        Menu::new("Cosmo").items([
            MenuItem::action(t("menu.settings"), OpenSettings),
            MenuItem::action(t("menu.check_updates"), CheckForUpdates),
            MenuItem::separator(),
            MenuItem::os_submenu(t("menu.services"), SystemMenuType::Services),
            MenuItem::separator(),
            MenuItem::action(t("menu.quit"), Quit),
        ]),
        Menu::new(t("menu.file")).items([
            MenuItem::action(t("shortcut.new_task"), NewTask),
            MenuItem::action(t("shortcut.new_session"), NewSession),
            MenuItem::action(t("shortcut.new_worktree"), NewWorktreeAction),
            MenuItem::action(t("shortcut.new_terminal"), NewTerminal),
            MenuItem::separator(),
            MenuItem::action(t("shortcut.open"), OpenFolder),
            MenuItem::action(t("shortcut.reload_config"), ReloadConfig),
            MenuItem::separator(),
            MenuItem::action(t("menu.close_window"), CloseWindow),
        ]),
        Menu::new(t("menu.edit")).items([
            MenuItem::os_action(t("menu.undo"), Undo, OsAction::Undo),
            MenuItem::os_action(t("menu.redo"), Redo, OsAction::Redo),
            MenuItem::separator(),
            MenuItem::os_action(t("menu.cut"), Cut, OsAction::Cut),
            MenuItem::os_action(t("menu.copy"), Copy, OsAction::Copy),
            MenuItem::os_action(t("menu.paste"), Paste, OsAction::Paste),
            MenuItem::os_action(t("menu.select_all"), SelectAll, OsAction::SelectAll),
        ]),
        Menu::new(t("menu.view")).items([
            MenuItem::action(t("shortcut.palette"), TogglePalette),
            MenuItem::action(t("shortcut.theme"), ToggleTheme),
            MenuItem::separator(),
            MenuItem::action(t("shortcut.inbox"), ToggleInbox),
            MenuItem::action(t("shortcut.notifications"), ToggleNotifications),
            MenuItem::action(t("shortcut.changes"), ToggleChanges),
            MenuItem::action(t("shortcut.ports"), ShowPorts),
            MenuItem::action(t("shortcut.floating_terminal"), crate::ui::floating_terminal::ToggleFloatingTerminal),
        ]),
        Menu::new(t("menu.window")).items([
            MenuItem::action(t("shortcut.minimize"), MinimizeWindow),
            MenuItem::separator(),
            MenuItem::action(t("shortcut.next_agent"), NextAgent),
            MenuItem::action(t("shortcut.prev_agent"), PreviousAgent),
        ]),
        Menu::new(t("menu.help")).items([
            MenuItem::action(t("shortcut.whats_new"), ShowWhatsNew),
            MenuItem::action(t("shortcut.onboarding"), ShowOnboarding),
            MenuItem::action(t("shortcut.keymap"), ShowKeymap),
            MenuItem::separator(),
            MenuItem::action(t("menu.check_updates"), CheckForUpdates),
        ]),
    ]
}

#[cfg(test)]
mod tests {
    #[test]
    fn menu_bar_has_the_menus_with_named_items() {
        let menus = super::app_menus();
        assert_eq!(menus.len(), 6);
        for m in &menus {
            assert!(!m.items.is_empty());
            for item in &m.items {
                if let gpui_kit::MenuItem::Action { name, .. } = item {
                    assert!(!name.is_empty() && !name.starts_with("menu.") && !name.starts_with("shortcut."), "untranslated menu item {name}");
                }
            }
        }
    }
}
