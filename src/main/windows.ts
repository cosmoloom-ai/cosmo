import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, type BrowserWindowConstructorOptions, nativeTheme, shell, type WebContents } from 'electron'
import trayIcon from '../../build/tray.png?asset'
import type { Page } from '../shared/page'
import { palette } from '../shared/theme'
import type { Look } from '../shared/theme'
import { showFieldMenu } from './field_menu'
import { forwardKeys } from './screens/keys'

const here = path.dirname(fileURLToPath(import.meta.url))
const MAC = process.platform === 'darwin'
/** How high the system draws its buttons on Windows and Linux: the strip above the sheet, and in a window with one page alone that page's head. */
const BUTTONS = { main: 36, page: 52 }
/** Tests look at the window without taking the keyboard from whoever is at the computer. */
const TESTING = Boolean(process.env.COSMO_TEST)

const opened = new Set<WebContents>()
/** The windows with buttons of the system, and how high those are. */
const buttons = new WeakMap<BrowserWindow, number>()
const BARE: BrowserWindowConstructorOptions = { frame: false, transparent: true, titleBarStyle: 'default', titleBarOverlay: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, focusable: false, skipTaskbar: true }
/** Is this one of our own pages? Anything else gets no answer. */
export const isOurs = (contents: WebContents): boolean => opened.has(contents)
export const ourWindows = (): BrowserWindow[] => BrowserWindow.getAllWindows().filter((window) => opened.has(window.webContents))

/** Only web addresses and mail leave the app; anything else a page or an agent's text names is not opened. */
export function openOutside(url: string): void {
  if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
}

interface WindowOptions extends BrowserWindowConstructorOptions {
  /** Everything, or `page` alone. */
  /** Or the sign that an agent uses the computer: a bare strip that never takes the keyboard. */
  view: 'main' | 'page' | 'sign'
  look: Look
  /** See the desktop through the window, blurred, where the system can. */
  blur: boolean
  /** The page a window shows alone, and its workspace. */
  root?: string
  page?: Page
  /** It does not take the keyboard from another window. */
  quietly?: boolean
}

export function openWindow({ view, look, blur, root, page, quietly = false, ...options }: WindowOptions): BrowserWindow {
  const dark = nativeTheme.shouldUseDarkColors
  const colors = palette(dark, look)
  const height = view === 'sign' ? null : BUTTONS[view]
  const window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1000, minHeight: 680, show: false, title: 'Cosmo',
    // Painted before the page is there, so nothing flashes.
    backgroundColor: blur ? '#00000000' : colors.backdrop,
    titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 16 },
    ...(MAC ? (blur ? { vibrancy: 'under-window' as const, visualEffectState: 'active' as const } : {}) : { titleBarOverlay: overlay(colors.fg2, height ?? 0), icon: trayIcon, ...(blur && { backgroundMaterial: 'acrylic' as const }) }),
    ...(height === null && { ...BARE, backgroundColor: '#00000000' }),
    ...options,
    webPreferences: { preload: path.join(here, '../preload/window.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, webviewTag: false }
  })
  const { webContents } = window
  opened.add(webContents)
  if (height !== null) buttons.set(window, height)
  webContents.once('destroyed', () => opened.delete(webContents))
  webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url)
    return { action: 'deny' }
  })
  // Itself it may load again: the dev server asks for that when code changed that it cannot exchange, and without it the window is half old.
  webContents.on('will-navigate', (event) => {
    if (event.url !== webContents.getURL()) event.preventDefault()
  })
  webContents.session.setPermissionRequestHandler((asking, permission, answer, { isMainFrame }) => answer(isMainFrame && isOurs(asking) && ['media', 'clipboard-sanitized-write', 'clipboard-read', 'local-fonts'].includes(permission)))
  forwardKeys(webContents)
  webContents.on('context-menu', (_, params) => showFieldMenu(params))
  if (TESTING) webContents.setAudioMuted(true)
  const show = (): void => (TESTING || quietly ? window.showInactive() : window.show())
  // Wayland draws nothing of a window that is not on screen yet: there it would never be ready.
  if (process.platform === 'linux') webContents.once('did-finish-load', show)
  else window.once('ready-to-show', show)

  const query = { view, ...(root !== undefined && { root }), ...(page && { page: JSON.stringify(page) }) }
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/window.html?${new URLSearchParams(query)}`)
  else void window.loadFile(path.join(here, '../renderer/window.html'), { query })
  return window
}

const overlay = (symbolColor: string, height: number) => ({ color: '#00000000', symbolColor, height })

/** The theme changed: the parts of the windows the system draws follow. */
export function paintWindows(look: Look, blur: boolean): void {
  const colors = palette(nativeTheme.shouldUseDarkColors, look)
  for (const window of ourWindows()) {
    const height = buttons.get(window)
    if (height === undefined) continue
    window.setBackgroundColor(blur ? '#00000000' : colors.backdrop)
    if (MAC) window.setVibrancy(blur ? 'under-window' : null)
    else window.setTitleBarOverlay(overlay(colors.fg2, height))
  }
}

export function bringToFront(window: BrowserWindow): void {
  if (window.isMinimized()) window.restore()
  if (TESTING) window.showInactive()
  else {
    window.show()
    window.focus()
    if (MAC) app.focus({ steal: true })
  }
}
