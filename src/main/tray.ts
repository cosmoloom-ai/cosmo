import fs from 'node:fs'
import { Menu, type MenuItemConstructorOptions, nativeImage, Tray } from 'electron'
import color from '../../build/tray.png?asset'
import template from '../../build/tray-template.png?asset'
import { coalesce } from '../core/util/timing'
import { flat, whoWaits, type Work } from '../shared/work'
import type { App } from './app'
import { missionLine } from './asking'
import { text } from './text'
import type { Quitting } from './quitting'

const MAC = process.platform === 'darwin'
/** So many of those who wait are named; the rest is counted. */
const MOST = 8
const NAME_LENGTH = 48
const SOON_MS = 200
const LATEST_MS = 1000

const short = (words: string): string => (words.length > NAME_LENGTH ? `${words.slice(0, NAME_LENGTH - 1)}…` : words)
// A single & marks a key of the menu on Windows and Linux.
const label = (words: string): string => short(words.split('\n', 1)[0]!.trim()).replaceAll('&', '&&')
const counted = (key: string, n: number): string => text(n === 1 ? `${key}_one` : key, { n })

interface Actions {
  open(work: Work | null): void
  run(command: string): void
  quit(completely: boolean): void
}

const saying = ({ mission, now }: Work): string => (mission?.asks ? missionLine(mission.asks) : now)

/** Who waits, what goes on, and the way to it. */
export function trayMenu(work: readonly Work[], { open, run, quit }: Actions): MenuItemConstructorOptions[] {
  const waiting = whoWaits(work)
  // A mission works through its sessions; before it has any, it is the one at work.
  const working = flat(work).filter(({ status, mission, helpers }) => status === 'working' && (!mission || helpers.length === 0)).length
  const line: MenuItemConstructorOptions = { type: 'separator' }
  return [
    { label: waiting.length ? counted('home.turn', waiting.length) : text('tray.nobody'), enabled: false },
    ...waiting.slice(0, MOST).map((one) => ({ label: label(one.title), ...(MAC && saying(one) && { sublabel: label(saying(one)) }), click: () => open(one) })),
    ...(waiting.length > MOST ? [{ label: text('tray.more', { n: waiting.length - MOST }), click: () => open(null) }] : []),
    ...(working ? [{ label: counted('home.working', working), enabled: false }] : []),
    line, { label: text('tray.open'), click: () => open(null) }, { label: text('tray.new_task'), click: () => run('task.new') },
    line, { label: text('menu.quit'), click: () => quit(false) }, { label: text('shortcut.quit_completely'), click: () => quit(true) }
  ]
}

/** Cosmo in the menu bar (the tray elsewhere), while the user wants it there. */
export function keepTray(app: App, quitting: Quitting): void {
  // The menu bar of whoever runs the tests is theirs.
  if (process.env.COSMO_TEST) return
  let tray: Tray | null = null
  let shown = ''
  const draw = (): void => {
    if (!app.prefs.get().menu_bar) {
      tray?.destroy()
      tray = null
      shown = ''
      return
    }
    if (!tray) {
      // Drawn at twice its size, in the menu bar's own colour.
      const icon = MAC ? nativeImage.createFromBuffer(fs.readFileSync(template), { scaleFactor: 2 }) : nativeImage.createFromPath(color)
      icon.setTemplateImage(MAC)
      tray = new Tray(icon)
      // On Windows a click opens the window; the menu is on the other button.
      if (process.platform === 'win32') tray.on('click', () => app.window.show())
    }
    const work = app.sessions.work()
    const waiting = whoWaits(work).length
    const menu = trayMenu(work, {
      open: (one) => (one ? app.window.run('session.show', { root: one.root, id: one.id, mission: one.mission }) : app.window.show()), run: (command) => app.window.run(command), quit: (completely) => void quitting.request(completely)
    })
    // Sessions change all the time, and a menu that is open would close.
    const says = JSON.stringify(menu)
    if (says === shown) return
    shown = says
    if (MAC) tray.setTitle(waiting ? String(waiting) : '', { fontType: 'monospacedDigit' })
    tray.setToolTip(waiting ? `Cosmo · ${counted('home.turn', waiting)}` : 'Cosmo')
    tray.setContextMenu(Menu.buildFromTemplate(menu))
  }
  const update = coalesce(draw, SOON_MS, LATEST_MS)
  app.prefs.on('change', update)
  app.settings.on('change', update)
  app.sessions.on('change', update)
  app.workspaces.on('change', update)
  draw()
}
