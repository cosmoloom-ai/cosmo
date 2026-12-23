import { Menu, type MenuItemConstructorOptions } from 'electron'
import { type Chord } from '../shared/chord'
import type { CommandId } from '../shared/shortcuts'
import { text } from './text'

const MAC = process.platform === 'darwin'

const KEYS: Record<string, string> = { up: 'Up', down: 'Down', left: 'Left', right: 'Right', enter: 'Return', escape: 'Esc', '+': 'Plus' }
/** A chord as Electron writes it (`CmdOrCtrl+Shift+K`). */
export function accelerator(chord: Chord): string {
  const key = KEYS[chord.key] ?? (chord.key.length > 1 ? chord.key[0]!.toUpperCase() + chord.key.slice(1) : chord.key.toUpperCase())
  return [chord.primary && 'CmdOrCtrl', chord.ctrl && 'Ctrl', chord.alt && 'Alt', chord.shift && 'Shift', chord.cmd && 'Super', key].filter(Boolean).join('+')
}

/**
 * The menu bar of macOS. An item runs the command of its key; the window listens for the keys itself (it knows what has the
 * keyboard), so the menu only shows them. Elsewhere there is no menu bar: the palette lists the same commands.
 */
export function installMenus(run: (command: CommandId) => void, chordsOf: (command: CommandId) => readonly Chord[], develop: boolean): void {
  if (!MAC) return Menu.setApplicationMenu(null)
  const item = (label: string, command: CommandId): MenuItemConstructorOptions => {
    const [chord] = chordsOf(command)
    return { label: text(label), click: () => run(command), ...(chord && { accelerator: accelerator(chord), registerAccelerator: false }) }
  }
  const line: MenuItemConstructorOptions = { type: 'separator' }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Cosmo', submenu: [{ role: 'about' }, line, item('menu.settings', 'app.settings'), item('menu.check_updates', 'app.checkForUpdates'), line, { role: 'services', label: text('menu.services') }, line,
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, line, item('menu.quit', 'app.quit')] },
    { label: text('menu.file'), submenu: [item('shortcut.new_task', 'task.new'), item('shortcut.new_session', 'session.new'), item('shortcut.new_worktree', 'worktree.new'), item('shortcut.new_terminal', 'terminal.new'),
      line, item('shortcut.open', 'app.openFolder'), item('shortcut.reload_config', 'app.reloadConfig'), line, { label: text('menu.close_window'), role: 'close', accelerator: '' }] },
    { label: text('menu.edit'), submenu: [{ role: 'undo', label: text('menu.undo') }, { role: 'redo', label: text('menu.redo') }, line, { role: 'cut', label: text('menu.cut') }, { role: 'copy', label: text('menu.copy') },
      { role: 'paste', label: text('menu.paste') }, { role: 'selectAll', label: text('menu.select_all') }, line, item('shortcut.dictate', 'voice.dictate')] },
    { label: text('menu.view'), submenu: [item('shortcut.palette', 'app.palette'), item('shortcut.theme', 'app.theme'), line, item('shortcut.inbox', 'inbox.toggle'), item('shortcut.notifications', 'notifications.toggle'),
      item('shortcut.changes', 'changes.toggle'), item('shortcut.browser', 'browser.toggle'), item('shortcut.ports', 'app.ports'), item('shortcut.resources', 'app.resources'), item('shortcut.emulator', 'app.emulator'), item('shortcut.computer_allow', 'computer.allow'), item('shortcut.floating_terminal', 'terminal.floating'), line, { role: 'togglefullscreen' },
      ...(develop ? [{ role: 'reload', accelerator: '' } as const, { role: 'toggleDevTools' } as const] : [])] },
    { label: text('menu.window'), role: 'windowMenu', submenu: [item('shortcut.minimize', 'window.minimize'), { role: 'zoom' }, line, item('shortcut.page_pop_out', 'page.popOut'), line, item('shortcut.next_agent', 'agent.next'), item('shortcut.prev_agent', 'agent.previous')] },
    { label: text('menu.help'), role: 'help', submenu: [item('shortcut.whats_new', 'app.whatsNew'), item('shortcut.onboarding', 'app.onboarding'), item('shortcut.keymap', 'app.keymap'), line,
      item('menu.check_updates', 'app.checkForUpdates')] }
  ]))
}
