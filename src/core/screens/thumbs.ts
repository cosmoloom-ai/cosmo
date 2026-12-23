/** Pictures of the screens. The app draws them in a hidden window of its own; without it (the command line) an installed browser does. */

import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { capture, which } from '../process'
import { type Store, logWarn, writeAtomic } from '../store'
import { limiter } from '../util/async'
import { reason } from '../util/paths'
import { Device } from './device'
import { type Screen, fileUrl, htmlPath, removeThumbs, thumbPath } from './files'
import { cropPng } from './png'

/**
 * Draws the page `file` in a view of `width` × `height` and returns the PNG; null when it cannot. Nobody waits for it any more when
 * `late` aborts: it closes its window then.
 */
export type ThumbRenderer = (file: string, width: number, height: number, late: AbortSignal) => Promise<Uint8Array | null>

/** For a page that never settles and a browser stuck on its start. */
const LIMIT_MS = 30_000

let renderer: ThumbRenderer = drawInBrowser

/** Lets `fn` draw the pictures; null goes back to an installed browser. */
export function setThumbRenderer(fn: ThumbRenderer | null): void {
  renderer = fn ?? drawInBrowser
}

/** Pictures being drawn, by their path: a second request for one waits for the first. */
const drawing = new Map<string, Promise<string | null>>()
const twoAtOnce = limiter(2)

/** The path of a screen's picture, drawn when it is not there yet; null when nothing here can draw it. */
export function renderThumb(store: Store, screen: Screen): Promise<string | null> {
  const file = thumbPath(store, screen)
  let result = drawing.get(file)
  if (!result) {
    result = twoAtOnce(() => draw(store, screen, file)).finally(() => drawing.delete(file))
    drawing.set(file, result)
  }
  return result
}

async function draw(store: Store, screen: Screen, file: string): Promise<string | null> {
  if (existsSync(file)) return file
  try {
    const png = await inTime((late) => renderer(htmlPath(store, screen.name), ...Device.size(screen.device), late))
    if (!png) return null
    writeAtomic(file, png)
    removeThumbs(store, screen.name, screen.updated)
    return file
  } catch (e) {
    logWarn(`picture of the screen ${screen.name}: ${reason(e)}`)
    return null
  }
}

/** What `work` gives; it fails after the limit, whether or not the work heeds the signal: one that is stuck keeps no other waiting. */
async function inTime<T>(work: (late: AbortSignal) => Promise<T>): Promise<T> {
  const late = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const end = new Promise<never>((_, fail) => {
    timer = setTimeout(() => {
      late.abort()
      fail(new Error('it took too long'))
    }, LIMIT_MS)
  })
  try {
    return await Promise.race([work(late.signal), end])
  } finally {
    clearTimeout(timer)
  }
}

// ---- an installed browser ----------------------------------------------------

/** Chromium has no narrower window: a phone's page goes into a frame of its size, and the picture is cut. */
const MIN_WIDTH = 600

const BROWSERS: Partial<Record<NodeJS.Platform, string[]>> = {
  win32: ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe'].flatMap((p) => [`C:\\Program Files\\${p}`, `C:\\Program Files (x86)\\${p}`]),
  darwin: ['Google Chrome', 'Microsoft Edge', 'Chromium'].map((name) => `/Applications/${name}.app/Contents/MacOS/${name}`),
}
const COMMANDS = ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge']

/** A browser of the Chromium family. */
export function headlessBrowser(): string | null {
  const installed = BROWSERS[process.platform]?.find((p) => existsSync(p))
  if (installed) return installed
  for (const command of COMMANDS) {
    const found = which(command)
    if (found) return found
  }
  return null
}

async function drawInBrowser(file: string, width: number, height: number, late: AbortSignal): Promise<Uint8Array | null> {
  const browser = headlessBrowser()
  if (!browser) return null
  // With a profile of its own: a browser that is open already would take the page into its own window.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cosmo-thumb-'))
  try {
    const shot = path.join(dir, 'shot.png')
    let page = file
    if (width < MIN_WIDTH) await fs.writeFile((page = path.join(dir, 'frame.html')), frame(fileUrl(file), width, height))
    const { success, stderr } = await capture(
      browser,
      [
        '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--virtual-time-budget=4000', `--user-data-dir=${path.join(dir, 'profile')}`,
        `--window-size=${Math.max(width, MIN_WIDTH)},${height}`, `--screenshot=${shot}`, fileUrl(page),
      ],
      { cwd: dir, signal: late }
    )
    if (!success) throw new Error(stderr.trim().split('\n').at(-1) || 'the browser failed')
    const png = await fs.readFile(shot)
    return page === file ? png : await cropPng(png, width, height)
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
  }
}

const frame = (url: string, width: number, height: number): string =>
  `<!DOCTYPE html><meta charset="utf-8"><style>html,body{margin:0;background:#fff}iframe{display:block;border:0;width:${width}px;height:${height}px}</style><iframe src="${url}"></iframe>`
