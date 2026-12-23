import { clipboard, type ContextMenuParams, Menu, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { isWeb, otherApp } from '../../core/browser/address'
import { text } from '../text'
import type { TaskBrowser } from './task_browser'

/** The menu of a page. The system draws it: one of the window's would lie under the page. */
export function showPageMenu(browser: TaskBrowser, contents: WebContents, { linkURL, selectionText, isEditable, editFlags, x, y }: ContextMenuParams, openOutside: (url: string) => void): void {
  const history = contents.navigationHistory
  const line: MenuItemConstructorOptions = { type: 'separator' }
  const link: MenuItemConstructorOptions[] = isWeb(linkURL) || linkURL.startsWith('file:') || otherApp(linkURL)
    ? [
        { label: text('browser.open_in_tab'), enabled: !otherApp(linkURL), click: () => browser.openTab(linkURL, true) },
        { label: text('browser.open_external'), enabled: !linkURL.startsWith('file:'), click: () => openOutside(linkURL) },
        { label: text('browser.copy_link'), click: () => clipboard.writeText(linkURL) }, line
      ]
    : []
  const edit: MenuItemConstructorOptions[] = isEditable
    ? [{ role: 'cut', label: text('menu.cut'), enabled: editFlags.canCut }, { role: 'copy', label: text('menu.copy'), enabled: editFlags.canCopy }, { role: 'paste', label: text('menu.paste'), enabled: editFlags.canPaste }, line]
    : selectionText.trim() ? [{ role: 'copy', label: text('menu.copy') }, line] : []
  Menu.buildFromTemplate([
    ...link, ...edit,
    { label: text('browser.point'), click: () => void browser.point(true) }, line,
    { label: text('browser.back'), enabled: history.canGoBack(), click: () => browser.active?.back() },
    { label: text('browser.forward'), enabled: history.canGoForward(), click: () => browser.active?.forward() },
    { label: text('browser.reload'), click: () => browser.active?.reload() }, line,
    { label: text('browser.inspect'), click: () => contents.inspectElement(x, y) }
  ]).popup()
}
