import { type Chord, parseChord } from './chord'

/** Where a shortcut applies: inside the element with this `data-context`. Without one, everywhere. */
export type ShortcutContext = 'terminal' | 'tabs' | 'editor' | 'browser'
export type ShortcutGroup = 'general' | 'agents' | 'panes' | 'editor'

interface Shortcut {
  /** The command it runs, and its name in `keybindings.json`. */
  id: string
  /** Translation key. */
  label: string
  group: ShortcutGroup
  context?: ShortcutContext
  /** Default chords (on every system, or on macOS when `other` is given). */
  keys: readonly string[]
  /** Default chords on Linux and Windows. */
  other?: readonly string[]
}

/** Every shortcut that can be changed, in the order lists show them. The ids are also the palette's and the menus'. */
export const SHORTCUTS = [
  // General
  { id: 'app.palette', label: 'shortcut.palette', group: 'general', keys: ['Mod+K'], other: ['Mod+K', 'Ctrl+Shift+P'] },
  { id: 'task.new', label: 'shortcut.new_task', group: 'general', keys: ['Mod+N'] },
  { id: 'worktree.new', label: 'shortcut.new_worktree', group: 'general', keys: ['Mod+Shift+N'] },
  { id: 'worktree.jump', label: 'shortcut.jump', group: 'general', keys: ['Cmd+J'], other: ['Ctrl+Shift+J'] },
  { id: 'worktree.deleteHovered', label: 'shortcut.delete_hovered', group: 'general', keys: ['Mod+Shift+Backspace'] },
  { id: 'diagram.new', label: 'shortcut.new_diagram', group: 'general', keys: [] },
  { id: 'terminal.new', label: 'shortcut.new_terminal', group: 'general', keys: ['Ctrl+Shift+Backtick', 'Ctrl+~'] },
  { id: 'app.openFolder', label: 'shortcut.open', group: 'general', keys: ['Mod+O'] },
  { id: 'workspace.close', label: 'shortcut.close_workspace', group: 'general', keys: [] },
  { id: 'app.settings', label: 'shortcut.settings', group: 'general', keys: ['Mod+Comma'] },
  { id: 'view.find', label: 'shortcut.find', group: 'general', keys: ['Mod+F'] },
  { id: 'app.theme', label: 'shortcut.theme', group: 'general', keys: ['Ctrl+Shift+L'] },
  { id: 'app.keymap', label: 'shortcut.keymap', group: 'general', keys: ['Mod+Slash'] },
  { id: 'voice.dictate', label: 'shortcut.dictate', group: 'general', keys: ['Ctrl+Shift+Space'] },
  { id: 'app.reloadConfig', label: 'shortcut.reload_config', group: 'general', keys: ['Mod+Shift+R'] },
  { id: 'app.keepAwake', label: 'shortcut.keep_awake', group: 'general', keys: [] },
  { id: 'app.ports', label: 'shortcut.ports', group: 'general', keys: [] },
  { id: 'app.resources', label: 'shortcut.resources', group: 'general', keys: [] },
  { id: 'app.emulator', label: 'shortcut.emulator', group: 'general', keys: [] },
  { id: 'workspace.board', label: 'shortcut.workspace_board', group: 'general', keys: [] },
  { id: 'app.quit', label: 'shortcut.quit', group: 'general', keys: ['Mod+Q'], other: [] },
  { id: 'app.quitCompletely', label: 'shortcut.quit_completely', group: 'general', keys: [] },
  { id: 'app.stopAllAgents', label: 'shortcut.stop_all_agents', group: 'general', keys: [] },
  { id: 'tabs.open', label: 'shortcut.tabs_open', group: 'general', keys: [] },
  { id: 'tabs.popOut', label: 'shortcut.tabs_pop_out', group: 'general', keys: [] },
  { id: 'page.popOut', label: 'shortcut.page_pop_out', group: 'general', keys: [] },
  { id: 'terminal.floating', label: 'shortcut.floating_terminal', group: 'general', keys: ['Mod+Alt+A'] },
  { id: 'app.checkForUpdates', label: 'shortcut.check_updates', group: 'general', keys: [] },
  { id: 'app.restartToUpdate', label: 'shortcut.restart_update', group: 'general', keys: [] },
  { id: 'app.whatsNew', label: 'shortcut.whats_new', group: 'general', keys: [] },
  { id: 'app.onboarding', label: 'shortcut.onboarding', group: 'general', keys: [] },
  { id: 'window.minimize', label: 'shortcut.minimize', group: 'general', keys: ['Cmd+M'], other: [] },
  // Agents
  { id: 'computer.allow', label: 'shortcut.computer_allow', group: 'agents', keys: [] },
  // Works in every app while an agent uses the computer.
  { id: 'computer.stop', label: 'shortcut.computer_stop', group: 'agents', keys: ['Ctrl+Alt+Escape'] },
  { id: 'agent.next', label: 'shortcut.next_agent', group: 'agents', keys: ['Mod+Shift+ArrowDown'] },
  { id: 'agent.previous', label: 'shortcut.prev_agent', group: 'agents', keys: ['Mod+Shift+ArrowUp'] },
  { id: 'session.remove', label: 'shortcut.remove_session', group: 'agents', keys: [] },
  { id: 'agents.message', label: 'shortcut.message_agents', group: 'agents', keys: [] },
  { id: 'inbox.toggle', label: 'shortcut.inbox', group: 'agents', keys: ['Mod+I'] },
  { id: 'notifications.toggle', label: 'shortcut.notifications', group: 'agents', keys: [] },
  { id: 'notifications.openTarget', label: 'shortcut.open_notification', group: 'agents', keys: ['Mod+Alt+O'] },
  { id: 'changes.toggle', label: 'shortcut.changes', group: 'agents', keys: ['Mod+Backslash'] },
  { id: 'browser.toggle', label: 'shortcut.browser', group: 'agents', keys: ['Mod+Shift+B'] },
  { id: 'browser.point', label: 'shortcut.browser_point', group: 'agents', keys: ['Mod+Shift+X'] },
  { id: 'agents.popOut', label: 'shortcut.board_pop_out', group: 'agents', keys: [] },
  { id: 'browser.address', label: 'shortcut.browser_address', group: 'agents', context: 'browser', keys: ['Mod+L'] },
  { id: 'browser.reload', label: 'shortcut.browser_reload', group: 'agents', context: 'browser', keys: ['Mod+R', 'F5'] },
  { id: 'browser.back', label: 'shortcut.browser_back', group: 'agents', context: 'browser', keys: ['Mod+['], other: ['Alt+ArrowLeft'] },
  { id: 'browser.forward', label: 'shortcut.browser_forward', group: 'agents', context: 'browser', keys: ['Mod+]'], other: ['Alt+ArrowRight'] },
  { id: 'browser.newTab', label: 'shortcut.browser_new_tab', group: 'agents', context: 'browser', keys: ['Mod+T'] },
  { id: 'browser.closeTab', label: 'shortcut.browser_close_tab', group: 'agents', context: 'browser', keys: ['Mod+W'] },
  { id: 'browser.nextTab', label: 'shortcut.browser_next_tab', group: 'agents', context: 'browser', keys: ['Ctrl+Tab', 'Cmd+Shift+]'], other: ['Ctrl+Tab', 'Ctrl+PageDown'] },
  { id: 'browser.previousTab', label: 'shortcut.browser_prev_tab', group: 'agents', context: 'browser', keys: ['Ctrl+Shift+Tab', 'Cmd+Shift+['], other: ['Ctrl+Shift+Tab', 'Ctrl+PageUp'] },
  { id: 'browser.zoomIn', label: 'shortcut.browser_zoom_in', group: 'agents', context: 'browser', keys: ['Mod+Equal', 'Mod+Plus', 'Mod+Shift+Equal'] },
  { id: 'browser.zoomOut', label: 'shortcut.browser_zoom_out', group: 'agents', context: 'browser', keys: ['Mod+Minus'] },
  { id: 'browser.zoomReset', label: 'shortcut.browser_zoom_reset', group: 'agents', context: 'browser', keys: ['Mod+0'] },
  { id: 'browser.inspect', label: 'shortcut.browser_inspect', group: 'agents', context: 'browser', keys: ['F12', 'Cmd+Alt+I'], other: ['F12', 'Ctrl+Shift+I'] },
  // Panes
  { id: 'pane.splitRight', label: 'shortcut.split_right', group: 'panes', context: 'terminal', keys: ['Cmd+D'], other: ['Ctrl+Shift+O'] },
  { id: 'pane.splitDown', label: 'shortcut.split_down', group: 'panes', context: 'terminal', keys: ['Cmd+Shift+D'], other: ['Ctrl+Shift+E'] },
  { id: 'pane.close', label: 'shortcut.close_pane', group: 'panes', context: 'terminal', keys: ['Cmd+Shift+W'], other: ['Ctrl+Shift+X'] },
  { id: 'pane.zoom', label: 'shortcut.zoom_pane', group: 'panes', context: 'terminal', keys: ['Cmd+Shift+Enter'], other: ['Ctrl+Shift+Z'] },
  { id: 'pane.focusLeft', label: 'shortcut.focus_left', group: 'panes', context: 'terminal', keys: ['Cmd+Alt+ArrowLeft'], other: ['Alt+H', 'Alt+ArrowLeft'] },
  { id: 'pane.focusRight', label: 'shortcut.focus_right', group: 'panes', context: 'terminal', keys: ['Cmd+Alt+ArrowRight'], other: ['Alt+L', 'Alt+ArrowRight'] },
  { id: 'pane.focusUp', label: 'shortcut.focus_up', group: 'panes', context: 'terminal', keys: ['Cmd+Alt+ArrowUp'], other: ['Alt+K'] },
  { id: 'pane.focusDown', label: 'shortcut.focus_down', group: 'panes', context: 'terminal', keys: ['Cmd+Alt+ArrowDown'], other: ['Alt+J'] },
  { id: 'pane.swapLeft', label: 'shortcut.swap_left', group: 'panes', context: 'terminal', keys: ['Cmd+Alt+Shift+ArrowLeft'], other: ['Alt+Shift+H'] },
  { id: 'pane.swapRight', label: 'shortcut.swap_right', group: 'panes', context: 'terminal', keys: ['Cmd+Alt+Shift+ArrowRight'], other: ['Alt+Shift+L'] },
  { id: 'pane.swapUp', label: 'shortcut.swap_up', group: 'panes', context: 'terminal', keys: ['Cmd+Alt+Shift+ArrowUp'], other: ['Alt+Shift+K'] },
  { id: 'pane.swapDown', label: 'shortcut.swap_down', group: 'panes', context: 'terminal', keys: ['Cmd+Alt+Shift+ArrowDown'], other: ['Alt+Shift+J'] },
  { id: 'pane.resizeLeft', label: 'shortcut.resize_left', group: 'panes', context: 'terminal', keys: ['Cmd+Ctrl+ArrowLeft'], other: ['Ctrl+Alt+ArrowLeft'] },
  { id: 'pane.resizeRight', label: 'shortcut.resize_right', group: 'panes', context: 'terminal', keys: ['Cmd+Ctrl+ArrowRight'], other: ['Ctrl+Alt+ArrowRight'] },
  { id: 'pane.resizeUp', label: 'shortcut.resize_up', group: 'panes', context: 'terminal', keys: ['Cmd+Ctrl+ArrowUp'], other: ['Ctrl+Alt+ArrowUp'] },
  { id: 'pane.resizeDown', label: 'shortcut.resize_down', group: 'panes', context: 'terminal', keys: ['Cmd+Ctrl+ArrowDown'], other: ['Ctrl+Alt+ArrowDown'] },
  { id: 'pane.next', label: 'shortcut.next_pane', group: 'panes', context: 'terminal', keys: ['Cmd+Ctrl+]'], other: ['Ctrl+Alt+]'] },
  { id: 'pane.previous', label: 'shortcut.prev_pane', group: 'panes', context: 'terminal', keys: ['Cmd+Ctrl+['], other: ['Ctrl+Alt+['] },
  { id: 'pane.rename', label: 'shortcut.rename_pane', group: 'panes', context: 'terminal', keys: ['F2'] },
  { id: 'terminal.copyMode', label: 'shortcut.copy_mode', group: 'panes', context: 'terminal', keys: ['Ctrl+Shift+Space'] },
  { id: 'tab.next', label: 'shortcut.next_tab', group: 'panes', context: 'terminal', keys: ['Ctrl+Tab', 'Cmd+Shift+]'], other: ['Ctrl+Tab', 'Ctrl+PageDown', 'Ctrl+Shift+]'] },
  { id: 'tab.previous', label: 'shortcut.prev_tab', group: 'panes', context: 'terminal', keys: ['Ctrl+Shift+Tab', 'Cmd+Shift+['], other: ['Ctrl+Shift+Tab', 'Ctrl+PageUp', 'Ctrl+Shift+['] },
  { id: 'tab.close', label: 'shortcut.close_tab', group: 'panes', context: 'terminal', keys: ['Cmd+W'], other: ['Ctrl+Shift+W'] },
  { id: 'tab.previousRecent', label: 'shortcut.tab_recent', group: 'panes', context: 'tabs', keys: ['Ctrl+Tab'] },
  { id: 'tab.nextAllTypes', label: 'shortcut.tab_next_all', group: 'panes', context: 'tabs', keys: ['Mod+Shift+]'] },
  { id: 'tab.previousAllTypes', label: 'shortcut.tab_prev_all', group: 'panes', context: 'tabs', keys: ['Mod+Shift+['] },
  { id: 'tab.nextSameType', label: 'shortcut.tab_next_same', group: 'panes', context: 'tabs', keys: ['Mod+Alt+]'], other: ['Ctrl+Alt+Shift+]'] },
  { id: 'tab.previousSameType', label: 'shortcut.tab_prev_same', group: 'panes', context: 'tabs', keys: ['Mod+Alt+['], other: ['Ctrl+Alt+Shift+['] },
  { id: 'tab.otherSide', label: 'shortcut.tab_other_side', group: 'panes', context: 'tabs', keys: ['Cmd+Alt+ArrowLeft', 'Cmd+Alt+ArrowRight'], other: ['Alt+ArrowLeft', 'Alt+ArrowRight'] },
  { id: 'tab.newTerminal', label: 'shortcut.tab_new_terminal', group: 'panes', context: 'tabs', keys: ['Mod+T'] },
  { id: 'tabGroup.close', label: 'shortcut.tab_close', group: 'panes', context: 'tabs', keys: ['Mod+W'], other: ['Ctrl+W', 'Ctrl+Shift+W'] },
  { id: 'tab.closeAll', label: 'shortcut.tab_close_files', group: 'panes', context: 'tabs', keys: ['Mod+Alt+W'] },
  { id: 'tab.splitRight', label: 'shortcut.tab_split_right', group: 'panes', context: 'tabs', keys: ['Cmd+D'], other: ['Ctrl+Shift+D', 'Ctrl+Shift+O'] },
  { id: 'tab.splitDown', label: 'shortcut.tab_split_down', group: 'panes', context: 'tabs', keys: ['Cmd+Shift+D'], other: ['Alt+Shift+D', 'Ctrl+Shift+E'] },
  // Editor
  { id: 'editor.quickOpen', label: 'shortcut.quick_open', group: 'editor', keys: ['Mod+P'] },
  { id: 'editor.findInFiles', label: 'shortcut.find_in_files', group: 'editor', keys: ['Mod+Shift+F'] },
  { id: 'editor.save', label: 'shortcut.save_file', group: 'editor', context: 'editor', keys: ['Mod+S'] },
  { id: 'editor.toggleWordWrap', label: 'shortcut.word_wrap', group: 'editor', context: 'editor', keys: ['Alt+Z'] },
  { id: 'editor.copyRelativePath', label: 'shortcut.copy_relative_path', group: 'editor', context: 'editor', keys: ['Mod+Alt+Shift+C'] },
  { id: 'editor.toggleMarkdownPreview', label: 'shortcut.markdown_preview', group: 'editor', context: 'editor', keys: ['Mod+Shift+M'] },
  { id: 'editor.sendLines', label: 'shortcut.send_lines', group: 'editor', context: 'editor', keys: ['Alt+Enter'] }
] as const satisfies readonly Shortcut[]

export type CommandId = (typeof SHORTCUTS)[number]['id']

export const isCommand = (id: string): id is CommandId => SHORTCUTS.some((shortcut) => shortcut.id === id)

export const defaultChords = (shortcut: Shortcut, mac: boolean): Chord[] => (mac ? shortcut.keys : (shortcut.other ?? shortcut.keys)).map(parseChord)
