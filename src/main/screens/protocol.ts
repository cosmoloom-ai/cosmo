import path from 'node:path'
import { BrowserWindow, protocol } from 'electron'
import { digest } from '../../core/util/digest'
import * as screens from '../../core/screens'
import type { App } from '../app'
import { SCREEN_SCHEME } from '../../shared/screens'
import { followShortcuts } from './keys'

export const SCREEN_PRIVILEGES = { scheme: SCREEN_SCHEME, privileges: { standard: true, secure: true } }

/** The address of the page that shows a project's screens. */
export const canvasUrl = (root: string): string => `${SCREEN_SCHEME}://${digest(root)}/canvas.html`

/** Runs in the canvas page only: talks to the window it is in, and to nobody else. */
const BRIDGE = `<script>window.ipc = { postMessage: (message) => parent.postMessage(JSON.parse(message), '*') }
addEventListener('message', ({ source, data }) => { if (source === parent && data && typeof data.call === 'string' && Object.hasOwn(cosmo, data.call)) cosmo[data.call](...(data.args || [])) })</script>`

const CANVAS_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'; form-action 'none'"
/** Pages of agents may load what designs load (styles, fonts, pictures), but send nothing and talk to nobody. */
const SCREEN_POLICY = "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'"

/** Shows the screens of open workspaces, in frames that have an origin of their own: they can reach neither the app nor its files. */
export function serveScreens(app: App): void {
  followShortcuts(app.keys)
  protocol.handle(SCREEN_SCHEME, async ({ url }) => {
    const { hostname, pathname } = new URL(url)
    const open = app.workspaces.all().find(({ root }) => digest(root) === hostname)
    const isCanvas = pathname === '/canvas.html'
    const bytes = open && (await screens.canvasFile(open.ws.store, pathname, () => screens.canvasHtml({ screens: [], bare: true }).replace('<head>', `<head>${BRIDGE}`)))
    if (!bytes) return new Response(null, { status: 404 })
    return new Response(new Uint8Array(bytes), {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': isCanvas ? CANVAS_POLICY : SCREEN_POLICY }
    })
  })
}

/** A page's fonts and scripts from the web need a moment after it loaded. */
const SETTLE_MS = 700
const THUMB_WIDTH = 640

/** Pictures of the screens are drawn in a window nobody sees, without anything of the app in it. */
export function drawThumbs(): void {
  screens.setThumbRenderer(async (file, width, height, late) => {
    const window = new BrowserWindow({ show: false, width, height, useContentSize: true, webPreferences: { offscreen: true, sandbox: true, partition: 'cosmo-pictures', devTools: false } })
    const close = (): void => {
      if (!window.isDestroyed()) window.destroy()
    }
    late.addEventListener('abort', close)
    try {
      const { webContents } = window
      webContents.setAudioMuted(true)
      webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      webContents.on('will-navigate', (event) => event.preventDefault())
      await window.loadFile(path.resolve(file))
      await new Promise((done) => setTimeout(done, SETTLE_MS))
      if (window.isDestroyed()) return null
      const picture = await webContents.capturePage()
      return picture.isEmpty() ? null : picture.resize({ width: Math.min(THUMB_WIDTH, width), quality: 'good' }).toPNG()
    } finally {
      close()
    }
  })
}
