import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, session as sessions, type Session, type WebContents } from 'electron'
import { digest } from '../../core/util/digest'
import { siteOf } from '../../core/browser/address'
import * as home from '../../core/home'
import { newId } from '../../core/model'
import { logWarn } from '../../core/store'
import { inside, reason } from '../../core/util/paths'
import type { Ask } from '../../shared/browser'

/** An `Ask` before it has a number. */
export type Question = Ask extends infer A ? (A extends Ask ? Omit<A, 'id'> : never) : never

/** What the guard needs of the page a request comes from. */
export interface Guarded {
  /** The only folder its files may come from. */
  readonly folder: string
  /** Asks the user; false also when the page is gone before they answer. */
  ask(question: Question): Promise<boolean>
  failed(url: string, why: string): void
  /** A script of the page sent a request, and what came of it: a status, why there was no answer, or null when the page gave it up. */
  asked(id: number): void
  answered(id: number, method: string, url: string, result: number | string | null): void
  saved(file: string): void
}

/** What a page may ask the user for. Everything else is refused without a word. */
const ASKED: Record<string, string> = { media: 'media', geolocation: 'geolocation', notifications: 'notifications', 'clipboard-read': 'clipboard', midi: 'midi', 'display-capture': 'screen' }
/** What a page may do in any browser once it was clicked. */
const HARMLESS = new Set(['clipboard-sanitized-write', 'fullscreen', 'pointerLock', 'background-sync'])

/** Whether a page may have this file: only one that really is in its task's folder. */
export function isAllowedFile(url: string, folder: string): boolean {
  try {
    const file = fileURLToPath(url)
    return fs.existsSync(file) ? inside(file, folder) : inside(path.dirname(file), folder)
  } catch {
    return false
  }
}

const guarded = new Set<Session>()

/** The browser session of a workspace: its own cookies and storage, nothing of the app's, and a page gets what the user allows. */
export function sessionOf(root: string, find: (contents: WebContents) => Guarded | null): Session {
  const session = sessions.fromPartition(`persist:cosmo-browser-${digest(root).slice(0, 16)}`)
  if (guarded.has(session)) return session
  guarded.add(session)
  // The words about Cosmo and Electron make some sites refuse, and tell them more than they need.
  session.setUserAgent(session.getUserAgent().split(' ').filter((part) => !/^(Electron|cosmo[^/]*)\//i.test(part)).join(' '))
  const pageOf = (contents: WebContents | null | undefined): Guarded | null => (contents ? find(contents) : null)

  /** What the user said, by site; it holds until Cosmo ends. */
  const said = new Map<string, boolean>()
  session.setPermissionRequestHandler((contents, permission, answer, { requestingUrl, isMainFrame }) => {
    if (HARMLESS.has(permission)) return answer(true)
    const page = pageOf(contents)
    const asked = ASKED[permission]
    if (!page || !asked || !isMainFrame) return answer(false)
    const site = siteOf(requestingUrl)
    const known = said.get(`${site} ${permission}`)
    if (known !== undefined) return answer(known)
    void page.ask({ kind: 'permission', permission: asked, site }).then((yes) => {
      said.set(`${site} ${permission}`, yes)
      answer(yes)
    })
  })
  session.setPermissionCheckHandler((_contents, permission, site) => HARMLESS.has(permission) || said.get(`${siteOf(site)} ${permission}`) === true)
  session.setDevicePermissionHandler(() => false)
  session.setDisplayMediaRequestHandler((_request, answer) => answer({}))

  session.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, ({ url, webContents }, answer) => {
    const page = pageOf(webContents)
    answer({ cancel: !page || !isAllowedFile(url, page.folder) })
  })
  session.webRequest.onSendHeaders({ urls: ['<all_urls>'], types: ['xhr'] }, ({ id, webContents }) => pageOf(webContents)?.asked(id))
  session.webRequest.onCompleted(({ id, url, statusCode, method, webContents, resourceType }) => {
    if (resourceType === 'xhr') pageOf(webContents)?.answered(id, method, url, statusCode)
    if (statusCode >= 400) pageOf(webContents)?.failed(url, `${method} ${statusCode}`)
  })
  session.webRequest.onErrorOccurred(({ id, url, error, method, webContents, resourceType }) => {
    // Left before it was there: a new page, or a script that changed its mind.
    const why = /ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|ERR_CACHE_MISS/.test(error) || url.startsWith('file:') ? null : error.replace(/^net::/, '')
    if (resourceType === 'xhr') pageOf(webContents)?.answered(id, method, url, why)
    if (why !== null) pageOf(webContents)?.failed(url, `${method} ${why}`)
  })

  session.on('will-download', (event, item, contents) => {
    const page = pageOf(contents)
    if (!page) return event.preventDefault()
    // Kept aside until the user said whether they want it: a small file is there before anybody can answer.
    const aside = path.join(app.getPath('temp'), newId('cosmo-download'))
    item.setSavePath(aside)
    item.pause()
    const ended = new Promise<boolean>((resolve) => item.once('done', (_, state) => resolve(state === 'completed')))
    const name = path.basename(item.getFilename())
    void page.ask({ kind: 'download', name, bytes: item.getTotalBytes(), site: siteOf(contents.getURL()) }).then(async (yes) => {
      if (yes) item.resume()
      else item.cancel()
      const isThere = await ended
      if (!yes || !isThere) {
        if (yes) page.failed(item.getURL(), 'GET DOWNLOAD_FAILED')
        return fsp.rm(aside, { force: true })
      }
      const file = freeFile(name)
      // The folder for what is there for a while can be on another disk.
      await fsp.rename(aside, file).catch(() => fsp.copyFile(aside, file).then(() => fsp.rm(aside, { force: true })))
      page.saved(file)
    }).catch((e: unknown) => logWarn(`browser: ${name} could not be saved: ${reason(e)}`))
  })
  return session
}

const downloads = (): string => (home.isRedirected() ? path.join(home.dir(), 'Downloads') : app.getPath('downloads'))

/** A name in Downloads nothing has yet. */
function freeFile(name: string): string {
  const { name: stem, ext } = path.parse(path.basename(name) || 'download')
  fs.mkdirSync(downloads(), { recursive: true })
  for (let n = 0; ; n++) {
    const file = path.join(downloads(), `${stem}${n ? ` (${n})` : ''}${ext}`)
    if (!fs.existsSync(file)) return file
  }
}

/** Certificates that are not valid and that the user accepted as they are, by site, until Cosmo ends. */
const accepted = new Map<string, string>()
export const accept = (url: string, fingerprint: string): void => void accepted.set(siteOf(url), fingerprint)
export const isAccepted = (url: string, fingerprint: string): boolean => accepted.get(siteOf(url)) === fingerprint
