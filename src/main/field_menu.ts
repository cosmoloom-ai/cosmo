import { type ContextMenuParams, Menu, type MenuItemConstructorOptions } from 'electron'
import { text } from './text'

/** The menu of a text field, or of selected text, where the page has none of its own there. The system draws it and does what it says. */
export function showFieldMenu({ isEditable, editFlags, selectionText }: ContextMenuParams): void {
  const copy: MenuItemConstructorOptions = { role: 'copy', label: text('menu.copy'), enabled: editFlags.canCopy }
  if (isEditable) {
    Menu.buildFromTemplate([
      { role: 'cut', label: text('menu.cut'), enabled: editFlags.canCut }, copy, { role: 'paste', label: text('menu.paste'), enabled: editFlags.canPaste },
      { type: 'separator' }, { role: 'selectAll', label: text('menu.select_all'), enabled: editFlags.canSelectAll }
    ]).popup()
  } else if (selectionText.trim()) Menu.buildFromTemplate([copy]).popup()
}
