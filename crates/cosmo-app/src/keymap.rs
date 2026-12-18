//! The app's shortcuts: one table ([`entries`]) that binds the keys
//! (`bind_all`, called from `main.rs`), lists them in Settings › Shortcuts
//! (Shortcuts pane, where each one can be changed, removed or
//! reset) and in the keymap overlay (keybinds help, Ctrl+/).
//! Changes are kept in `keybindings.json` in the config folder
//! (`cosmo_core::keybindings`, file format); `bind_all` reads it
//! each time, so a change applies at once.

use crate::{
    NewSession, NewTask, NewTerminal, NewWorktreeAction, NextAgent, OpenFolder, OpenNotificationTarget, OpenSettings, PreviousAgent, Quit, QuitCompletely, ReloadConfig, RunCustomCommand, ShowKeymap, ShowPorts, StopAllAgents,
    ToggleChanges, ToggleInbox, ToggleKeepAwake, ToggleNotifications, TogglePalette, ToggleTheme,
};
use cosmo_core::keybindings::{self, Chord, Overrides};
use gpui_kit::*;
use std::rc::Rc;
use std::sync::RwLock;

/// One group of rows: (title key, [(label key, keys)]).
pub type Group = (&'static str, Vec<(String, String)>);

/// A remappable action.
pub struct Entry {
    /// Stable id in `keybindings.json` (`app.palette`).
    pub id: &'static str,
    pub label: &'static str,
    pub group: &'static str,
    /// The key context it is bound in (`None`: everywhere).
    pub context: Option<&'static str>,
    /// Default chords (form; `Mod` is Cmd on macOS, Ctrl elsewhere).
    pub defaults: fn(bool) -> Vec<&'static str>,
    pub action: fn() -> Box<dyn Action>,
    /// Bound by its own module with its current chords ([`bind_own`]): a
    /// global key that module also binds in contexts that would shadow it
    /// (Quick Open, Find in Files). `bind_all` leaves it alone.
    pub own: bool,
}

const GENERAL: &str = "shortcut.group_general";
const AGENTS: &str = "shortcut.group_agents";
const PANES: &str = "shortcut.group_panes";
const EDITOR: &str = "shortcut.group_editor";
/// `places::terminal`'s key context.
const TERMINAL_PANES: &str = "TerminalPanes";
/// `places::tabs`'s key context.
const TAB_GROUPS: &str = crate::places::tabs::CONTEXT;
/// `editor`'s key context (the code viewer).
const CODE_VIEWER: &str = crate::editor::CONTEXT;

macro_rules! entry {
    ($id:literal, $label:literal, $group:expr, $ctx:expr, $defaults:expr, $action:expr) => {
        Entry { id: $id, label: $label, group: $group, context: $ctx, defaults: $defaults, action: || Box::new($action), own: false }
    };
    (own $id:literal, $label:literal, $group:expr, $defaults:expr, $action:expr) => {
        Entry { id: $id, label: $label, group: $group, context: None, defaults: $defaults, action: || Box::new($action), own: true }
    };
}

/// Every remappable shortcut, in the order the lists show them.
pub fn entries() -> Vec<Entry> {
    use crate::places::terminal::{ClosePane, FocusPaneDown, FocusPaneLeft, FocusPaneRight, FocusPaneUp, SplitDown, SplitRight, ZoomPane};
    use crate::places::terminal::{CloseTab, NextPane, NextTab, PreviousPane, PreviousTab, RenamePane, ResizePaneDown, ResizePaneLeft, ResizePaneRight, ResizePaneUp, SwapPaneDown, SwapPaneLeft, SwapPaneRight, SwapPaneUp};
    vec![
        // Off macOS Ctrl+K belongs to the program in a terminal (it kills
        // the line): Ctrl+Shift+P opens the palette from there too.
        entry!("app.palette", "shortcut.palette", GENERAL, None, |mac| if mac { vec!["Mod+K"] } else { vec!["Mod+K", "Ctrl+Shift+P"] }, TogglePalette),
        entry!("task.new", "shortcut.new_task", GENERAL, None, |_| vec!["Mod+N"], NewTask),
        entry!("session.new", "shortcut.new_session", GENERAL, None, |_| vec!["Mod+Shift+T"], NewSession),
        entry!("worktree.new", "shortcut.new_worktree", GENERAL, None, |_| vec!["Mod+Shift+N"], NewWorktreeAction),
        entry!("worktree.jump", "shortcut.jump", GENERAL, None, |mac| if mac { vec!["Cmd+J"] } else { vec!["Ctrl+Shift+J"] }, crate::shell::ToggleJump),
        entry!("worktree.deleteHovered", "shortcut.delete_hovered", GENERAL, None, |_| vec!["Mod+Shift+Backspace"], crate::shell::DeleteHoveredWorktree),
        entry!("terminal.new", "shortcut.new_terminal", GENERAL, None, |_| vec!["Ctrl+Shift+Backtick", "Ctrl+~"], NewTerminal),
        entry!("app.openFolder", "shortcut.open", GENERAL, None, |_| vec!["Mod+O"], OpenFolder),
        entry!("app.settings", "shortcut.settings", GENERAL, None, |_| vec!["Mod+Comma"], OpenSettings),
        entry!("app.theme", "shortcut.theme", GENERAL, None, |_| vec!["Ctrl+Shift+L"], ToggleTheme),
        entry!("app.keymap", "shortcut.keymap", GENERAL, None, |_| vec!["Mod+Slash"], ShowKeymap),
        entry!("app.reloadConfig", "shortcut.reload_config", GENERAL, None, |_| vec!["Mod+Shift+R"], ReloadConfig),
        entry!("app.keepAwake", "shortcut.keep_awake", GENERAL, None, |_| vec![], ToggleKeepAwake),
        entry!("app.ports", "shortcut.ports", GENERAL, None, |_| vec![], ShowPorts),
        entry!("app.resources", "shortcut.resources", GENERAL, None, |_| vec![], crate::overlays::resources::ShowResources),
        entry!("app.emulator", "shortcut.emulator", GENERAL, None, |_| vec![], crate::overlays::emulator::ShowEmulator),
        entry!("workspace.board", "shortcut.workspace_board", GENERAL, None, |_| vec![], crate::overlays::board::ToggleWorkspaceBoard),
        entry!("app.quit", "shortcut.quit", GENERAL, None, |mac| if mac { vec!["Mod+Q"] } else { vec![] }, Quit),
        entry!("app.quitCompletely", "shortcut.quit_completely", GENERAL, None, |_| vec![], QuitCompletely),
        entry!("app.stopAllAgents", "shortcut.stop_all_agents", GENERAL, None, |_| vec![], StopAllAgents),
        entry!("agent.next", "shortcut.next_agent", AGENTS, None, |_| vec!["Mod+Shift+ArrowDown"], NextAgent),
        entry!("agent.previous", "shortcut.prev_agent", AGENTS, None, |_| vec!["Mod+Shift+ArrowUp"], PreviousAgent),
        entry!("inbox.toggle", "shortcut.inbox", AGENTS, None, |_| vec!["Mod+I"], ToggleInbox),
        entry!("notifications.toggle", "shortcut.notifications", AGENTS, None, |_| vec![], ToggleNotifications),
        entry!("notifications.openTarget", "shortcut.open_notification", AGENTS, None, |_| vec!["Mod+Alt+O"], OpenNotificationTarget),
        entry!("changes.toggle", "shortcut.changes", AGENTS, None, |_| vec!["Mod+Backslash"], ToggleChanges),
        entry!("pane.splitRight", "shortcut.split_right", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+D"] } else { vec!["Ctrl+Shift+O"] }, SplitRight),
        entry!("pane.splitDown", "shortcut.split_down", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Shift+D"] } else { vec!["Ctrl+Shift+E"] }, SplitDown),
        entry!("pane.close", "shortcut.close_pane", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Shift+W"] } else { vec!["Ctrl+Shift+X"] }, ClosePane),
        entry!("pane.zoom", "shortcut.zoom_pane", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Shift+Enter"] } else { vec!["Ctrl+Shift+Z"] }, ZoomPane),
        entry!("pane.focusLeft", "shortcut.focus_left", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Alt+ArrowLeft"] } else { vec!["Alt+H", "Alt+ArrowLeft"] }, FocusPaneLeft),
        entry!("pane.focusRight", "shortcut.focus_right", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Alt+ArrowRight"] } else { vec!["Alt+L", "Alt+ArrowRight"] }, FocusPaneRight),
        entry!("pane.focusUp", "shortcut.focus_up", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Alt+ArrowUp"] } else { vec!["Alt+K"] }, FocusPaneUp),
        entry!("pane.focusDown", "shortcut.focus_down", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Alt+ArrowDown"] } else { vec!["Alt+J"] }, FocusPaneDown),
        //  Pane and tab keys (`places::terminal::bind_keys`).
        entry!("pane.swapLeft", "shortcut.swap_left", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Alt+Shift+ArrowLeft"] } else { vec!["Alt+Shift+H"] }, SwapPaneLeft),
        entry!("pane.swapRight", "shortcut.swap_right", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Alt+Shift+ArrowRight"] } else { vec!["Alt+Shift+L"] }, SwapPaneRight),
        entry!("pane.swapUp", "shortcut.swap_up", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Alt+Shift+ArrowUp"] } else { vec!["Alt+Shift+K"] }, SwapPaneUp),
        entry!("pane.swapDown", "shortcut.swap_down", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Alt+Shift+ArrowDown"] } else { vec!["Alt+Shift+J"] }, SwapPaneDown),
        entry!("pane.resizeLeft", "shortcut.resize_left", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Ctrl+ArrowLeft"] } else { vec!["Ctrl+Alt+ArrowLeft"] }, ResizePaneLeft),
        entry!("pane.resizeRight", "shortcut.resize_right", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Ctrl+ArrowRight"] } else { vec!["Ctrl+Alt+ArrowRight"] }, ResizePaneRight),
        entry!("pane.resizeUp", "shortcut.resize_up", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Ctrl+ArrowUp"] } else { vec!["Ctrl+Alt+ArrowUp"] }, ResizePaneUp),
        entry!("pane.resizeDown", "shortcut.resize_down", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Ctrl+ArrowDown"] } else { vec!["Ctrl+Alt+ArrowDown"] }, ResizePaneDown),
        entry!("pane.next", "shortcut.next_pane", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Ctrl+]"] } else { vec!["Ctrl+Alt+]"] }, NextPane),
        entry!("pane.previous", "shortcut.prev_pane", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+Ctrl+["] } else { vec!["Ctrl+Alt+["] }, PreviousPane),
        entry!("pane.rename", "shortcut.rename_pane", PANES, Some(TERMINAL_PANES), |_| vec!["F2"], RenamePane),
        entry!("tab.next", "shortcut.next_tab", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Ctrl+Tab", "Cmd+Shift+]"] } else { vec!["Ctrl+Tab", "Ctrl+PageDown", "Ctrl+Shift+]"] }, NextTab),
        entry!("tab.previous", "shortcut.prev_tab", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Ctrl+Shift+Tab", "Cmd+Shift+["] } else { vec!["Ctrl+Shift+Tab", "Ctrl+PageUp", "Ctrl+Shift+["] }, PreviousTab),
        entry!("tab.close", "shortcut.close_tab", PANES, Some(TERMINAL_PANES), |mac| if mac { vec!["Cmd+W"] } else { vec!["Ctrl+Shift+W"] }, CloseTab),
        // Tab groups (`places::tabs::bind_keys`).
        entry!("tab.previousRecent", "shortcut.tab_recent", PANES, Some(TAB_GROUPS), |_| vec!["Ctrl+Tab"], crate::places::tabs::RecentTab),
        entry!("tab.nextAllTypes", "shortcut.tab_next_all", PANES, Some(TAB_GROUPS), |_| vec!["Mod+Shift+]"], crate::places::tabs::NextTabAll),
        entry!("tab.previousAllTypes", "shortcut.tab_prev_all", PANES, Some(TAB_GROUPS), |_| vec!["Mod+Shift+["], crate::places::tabs::PreviousTabAll),
        entry!("tab.nextSameType", "shortcut.tab_next_same", PANES, Some(TAB_GROUPS), |_| vec!["Mod+Alt+]"], crate::places::tabs::NextTabSameType),
        entry!("tab.previousSameType", "shortcut.tab_prev_same", PANES, Some(TAB_GROUPS), |_| vec!["Mod+Alt+["], crate::places::tabs::PreviousTabSameType),
        entry!("tab.newTerminal", "shortcut.tab_new_terminal", PANES, Some(TAB_GROUPS), |_| vec!["Mod+T"], crate::places::tabs::NewTerminalTab),
        entry!("tabGroup.close", "shortcut.tab_close", PANES, Some(TAB_GROUPS), |mac| if mac { vec!["Mod+W"] } else { vec!["Ctrl+W", "Ctrl+Shift+W"] }, crate::places::tabs::CloseActiveTab),
        entry!("tab.closeAll", "shortcut.tab_close_files", PANES, Some(TAB_GROUPS), |_| vec!["Mod+Alt+W"], crate::places::tabs::CloseFileTabs),
        entry!("tab.splitRight", "shortcut.tab_split_right", PANES, Some(TAB_GROUPS), |mac| if mac { vec!["Cmd+D"] } else { vec!["Ctrl+Shift+D", "Ctrl+Shift+O"] }, crate::places::tabs::SplitGroupRight),
        entry!("tab.splitDown", "shortcut.tab_split_down", PANES, Some(TAB_GROUPS), |mac| if mac { vec!["Cmd+Shift+D"] } else { vec!["Alt+Shift+D", "Ctrl+Shift+E"] }, crate::places::tabs::SplitGroupDown),
        entry!("tabs.open", "shortcut.tabs_open", GENERAL, None, |_| vec![], crate::places::tabs::OpenTabs),
        entry!("tabs.popOut", "shortcut.tabs_pop_out", GENERAL, None, |_| vec![], crate::places::tabs::PopOutTabs),
        entry!("agents.popOut", "shortcut.board_pop_out", AGENTS, None, |_| vec![], crate::places::tabs::PopOutBoard),
        // Floating terminal.
        entry!("terminal.floating", "shortcut.floating_terminal", GENERAL, None, |_| vec!["Mod+Alt+A"], crate::ui::floating_terminal::ToggleFloatingTerminal),
        // Updates, What's new, onboarding (unbound) and
        // Cmd+M.
        entry!("app.checkForUpdates", "shortcut.check_updates", GENERAL, None, |_| vec![], crate::CheckForUpdates),
        entry!("app.restartToUpdate", "shortcut.restart_update", GENERAL, None, |_| vec![], crate::RestartToUpdate),
        entry!("app.whatsNew", "shortcut.whats_new", GENERAL, None, |_| vec![], crate::ShowWhatsNew),
        entry!("app.onboarding", "shortcut.onboarding", GENERAL, None, |_| vec![], crate::ShowOnboarding),
        entry!("window.minimize", "shortcut.minimize", GENERAL, None, |mac| if mac { vec!["Cmd+M"] } else { vec![] }, crate::MinimizeWindow),
        // Editor keys (`editor::bind_keys`).
        entry!(own "editor.quickOpen", "shortcut.quick_open", EDITOR, |_| vec!["Mod+P"], crate::editor::QuickOpen),
        entry!(own "editor.findInFiles", "shortcut.find_in_files", EDITOR, |_| vec!["Mod+Shift+F"], crate::editor::FindInFiles),
        entry!("editor.save", "shortcut.save_file", EDITOR, Some(CODE_VIEWER), |_| vec!["Mod+S"], crate::editor::SaveFile),
        entry!("editor.toggleWordWrap", "shortcut.word_wrap", EDITOR, Some(CODE_VIEWER), |_| vec!["Alt+Z"], crate::editor::ToggleWordWrap),
        entry!("editor.copyRelativePath", "shortcut.copy_relative_path", EDITOR, Some(CODE_VIEWER), |_| vec!["Mod+Alt+Shift+C"], crate::editor::CopyRelativePath),
        entry!("editor.toggleMarkdownPreview", "shortcut.markdown_preview", EDITOR, Some(CODE_VIEWER), |_| vec!["Mod+Shift+M"], crate::editor::ToggleMarkdownPreview),
    ]
}

pub fn mac() -> bool {
    cfg!(target_os = "macos")
}

fn loaded() -> &'static RwLock<Overrides> {
    static L: RwLock<Overrides> = RwLock::new(Overrides { map: std::collections::BTreeMap::new(), commands: Vec::new(), diagnostics: Vec::new() });
    &L
}

/// What `keybindings.json` said when the keys were last bound.
pub fn overrides() -> Overrides {
    loaded().read().map(|o| o.clone()).unwrap_or_default()
}

/// The chords that apply to an entry now.
pub fn effective(e: &Entry) -> Vec<Chord> {
    if let Some(list) = overrides().get(e.id) {
        return list.to_vec();
    }
    defaults(e)
}

pub fn defaults(e: &Entry) -> Vec<Chord> {
    (e.defaults)(mac()).into_iter().filter_map(|s| Chord::parse(s).ok()).collect()
}

/// Is this entry changed from its default?
pub fn is_custom(e: &Entry) -> bool {
    overrides().get(e.id).is_some_and(|o| o != defaults(e).as_slice())
}

/// Shown keys of a list of chords ("—" when unbound).
pub fn shown(chords: &[Chord]) -> String {
    if chords.is_empty() {
        return "\u{2014}".into();
    }
    chords.iter().map(|c| c.display(mac())).collect::<Vec<_>>().join(" / ")
}

fn bind(cx: &mut App, chord: &Chord, action: Box<dyn Action>, context: Option<&str>) {
    let predicate = context.and_then(|c| KeyBindingContextPredicate::parse(c).ok()).map(Rc::new);
    match KeyBinding::load(&chord.to_gpui(mac()), action, predicate, false, None, cx) {
        Ok(b) => cx.bind_keys([b]),
        Err(e) => cosmo_core::store::log_warn(&format!("shortcut {} not bound: {e}", chord.to_file())),
    }
}

/// Read `keybindings.json`. Call before any binding, so the modules that
/// bind their own entries ([`bind_own`]) see the user's chords.
pub fn load() {
    let ids: Vec<&'static str> = entries().iter().map(|e| e.id).collect();
    let known = move |a: &str| ids.contains(&a);
    let o = keybindings::load(&known);
    for d in &o.diagnostics {
        cosmo_core::store::log_warn(&format!("keybindings.json: {}", d.message));
    }
    if let Ok(mut l) = loaded().write() {
        *l = o;
    }
}

/// Bind an entry its own module binds (`own`): its current chords
/// everywhere and in the contexts `also` (whose own keys would shadow it);
/// off macOS a plain Ctrl+letter chord is left to the program in a terminal.
pub fn bind_own(cx: &mut App, id: &str, also: &[&str]) {
    let Some(e) = entries().into_iter().find(|e| e.id == id) else { return };
    for c in &effective(&e) {
        bind(cx, c, (e.action)(), None);
        for ctx in also {
            bind(cx, c, (e.action)(), Some(ctx));
        }
        if !mac() && c.ctrl_only_letter() {
            bind(cx, c, Box::new(NoAction {}), Some("Terminal"));
        }
    }
}

/// Bind every entry as [`load`] read it (the user's chords where set, else
/// the defaults), plus the custom command keys. Call after the other
/// bindings of a context (`places::terminal::bind_keys`), so a remapped
/// pane key wins and its old default is switched off.
pub fn bind_all(cx: &mut App) {
    let o = overrides();
    for e in entries().into_iter().filter(|e| !e.own) {
        let chords = match o.get(e.id) {
            Some(list) => {
                // A context bound by its own module keeps its defaults: switch them off.
                if e.context.is_some() {
                    for d in defaults(&e) {
                        bind(cx, &d, Box::new(NoAction {}), e.context);
                    }
                }
                list.to_vec()
            }
            // Its own module binds a context's defaults (`places::terminal`).
            None if e.context.is_some() => vec![],
            None => defaults(&e),
        };
        for c in &chords {
            bind(cx, c, (e.action)(), e.context);
            // In the tab groups a new terminal opens as a tab there.
            if e.id == "terminal.new" {
                bind(cx, c, Box::new(crate::places::tabs::NewTerminalTab), Some(TAB_GROUPS));
            }
            // In an agent terminal plain Ctrl+letter keys belong to the agent
            // (Ctrl+K kills a line, Ctrl+I is Tab, Ctrl+N is next, Ctrl+W
            // deletes a word…), in the tab groups too.
            if (e.context.is_none() || e.context == Some(TAB_GROUPS)) && !mac() && c.ctrl_only_letter() {
                bind(cx, c, Box::new(NoAction {}), Some("Terminal"));
            }
        }
    }
    for (i, cmd) in o.commands.iter().enumerate() {
        bind(cx, &cmd.chord, Box::new(RunCustomCommand(i)), None);
    }
}

trait CtrlOnly {
    fn ctrl_only_letter(&self) -> bool;
}

impl CtrlOnly for Chord {
    /// Ctrl (or Mod off macOS) with a letter or `\\` and nothing else.
    fn ctrl_only_letter(&self) -> bool {
        (self.ctrl || self.primary) && !self.alt && !self.shift && !self.cmd && (self.key.len() == 1 && self.key.chars().all(|c| c.is_ascii_alphabetic()) || self.key == "\\")
    }
}

/// The platform's main modifier as shown: "Cmd" on macOS, else "Ctrl".
pub fn modifier() -> &'static str {
    if mac() { "Cmd" } else { "Ctrl" }
}

/// The modifier of the tab digits (Alt+1..9; Ctrl+1..9 on macOS).
fn session_modifier() -> &'static str {
    if mac() { "Ctrl" } else { "Alt" }
}

/// Every shortcut as the lists show it, grouped: the table's entries with
/// their current keys, the fixed digit ranges and Allow / Deny, and the
/// custom commands.
pub fn groups() -> Vec<Group> {
    let m = modifier();
    let mut out: Vec<Group> = vec![(GENERAL, vec![]), (AGENTS, vec![]), (PANES, vec![]), (EDITOR, vec![])];
    for e in entries() {
        if let Some(g) = out.iter_mut().find(|g| g.0 == e.group) {
            g.1.push((crate::i18n::t(e.label), shown(&effective(&e))));
        }
    }
    if let Some(g) = out.iter_mut().find(|g| g.0 == AGENTS) {
        g.1.push((crate::i18n::t("shortcut.workspace_n"), format!("{m} 1\u{2013}9")));
        g.1.push((crate::i18n::t("shortcut.session_n"), format!("{} 1\u{2013}9", session_modifier())));
        g.1.push((crate::i18n::t("shortcut.approve"), "Y / N".to_string()));
    }
    let cmds = overrides().commands;
    if !cmds.is_empty() {
        out.push(("shortcut.group_commands", cmds.iter().map(|c| (c.description.clone(), c.chord.display(mac()))).collect()));
    }
    out
}

/// Live filter: rows whose label or keys contain every word of
/// `query` (case-insensitive); empty groups drop out.
pub fn filter(groups: Vec<Group>, query: &str) -> Vec<Group> {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() {
        return groups;
    }
    groups
        .into_iter()
        .filter_map(|(title, rows)| {
            let title_text = crate::i18n::t(title).to_lowercase();
            let rows: Vec<(String, String)> = rows
                .into_iter()
                .filter(|(label, keys)| {
                    let hay = format!("{} {} {title_text}", label.to_lowercase(), keys.to_lowercase());
                    words.iter().all(|w| hay.contains(w.as_str()))
                })
                .collect();
            (!rows.is_empty()).then_some((title, rows))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    // Not `super::*`: GPUI's `test` macro would shadow Rust's `#[test]`.
    use super::{defaults, entries, filter, groups};
    use cosmo_core::keybindings::Chord;

    #[test]
    fn every_row_has_a_label_and_keys() {
        for (title, rows) in groups() {
            assert_ne!(crate::i18n::t(title), title);
            for (label, keys) in rows {
                assert!(!label.contains("shortcut."), "{label} has no text");
                assert!(!keys.trim().is_empty());
            }
        }
    }

    #[test]
    fn entries_have_unique_ids_and_valid_defaults() {
        let list = entries();
        let mut ids: Vec<&str> = list.iter().map(|e| e.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), list.len());
        for e in &list {
            for mac in [false, true] {
                for d in (e.defaults)(mac) {
                    assert!(Chord::parse(d).is_ok(), "{}: {d}", e.id);
                }
            }
        }
        // The old literal bindings, from the table.
        let palette = list.iter().find(|e| e.id == "app.palette").unwrap();
        assert_eq!(defaults(palette)[0].to_gpui(false), "ctrl-k");
        assert_eq!(defaults(palette)[0].to_gpui(true), "cmd-k");
        let term = list.iter().find(|e| e.id == "terminal.new").unwrap();
        assert_eq!(defaults(term).iter().map(|c| c.to_gpui(false)).collect::<Vec<_>>(), vec!["ctrl-shift-`", "ctrl-~"]);
    }

    #[test]
    fn the_filter_keeps_matching_rows_only() {
        let g = vec![("shortcut.group_general", vec![("Command palette".to_string(), "Ctrl K".to_string()), ("Settings".to_string(), "Ctrl ,".to_string())])];
        let f = filter(g.clone(), "pal");
        assert_eq!(f[0].1.len(), 1);
        assert_eq!(filter(g.clone(), "ctrl ,")[0].1[0].0, "Settings");
        assert!(filter(g.clone(), "zzz").is_empty());
        assert_eq!(filter(g, "  ")[0].1.len(), 2);
    }
}
