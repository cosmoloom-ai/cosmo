/** The canvas: one page with every screen live at its device's size. It loads the screens from its own folder, so it works in the app and in a browser. */

import fs from 'node:fs/promises'
import path from 'node:path'
import { t } from '../i18n'
import { resourceText } from '../resources_dir'
import { type Store, writeAtomic } from '../store'
import { Device } from './device'
import { type Screen, htmlPath, list, validName } from './files'

/** The words of the page → their keys. */
const LABELS = {
  hint: 'canvas_hint', empty: 'empty', zoomIn: 'zoom_in', zoomOut: 'zoom_out', fit: 'zoom_fit', actual: 'zoom_actual', fullscreen: 'fullscreen', close: 'fullscreen_close',
  hotspots: 'hotspots', hotNav: 'hotspots_nav', hotAction: 'hotspots_action', back: 'back', forward: 'forward', reload: 'reload', missing: 'missing_screen',
  generating: 'generating', revising: 'revising', variant: 'variant',
}

/** What the page shows (`cosmo.update(data)` in it): the screens, the choice of devices, its words and what `extra` adds (colours, the selection…). */
export function canvasData(screens: readonly Screen[], extra: Record<string, unknown>): Record<string, unknown> {
  const sized = (d: Device): { w: number; h: number } => ({ w: Device.size(d)[0], h: Device.size(d)[1] })
  return {
    screens: screens.filter((s) => validName(s.name)).map((s) => ({
      name: s.name, title: s.title, device: s.device, deviceLabel: t(Device.key(s.device)), ...sized(s.device), x: s.x ?? null, y: s.y ?? null, v: s.updated, variantOf: s.variant_of ?? null,
    })),
    devices: Device.all().map((d) => ({ id: d, label: t(Device.key(d)), ...sized(d) })),
    labels: Object.fromEntries(Object.entries(LABELS).map(([name, key]) => [name, t(`screens.${key}`)])),
    ...extra,
  }
}

/** The page showing `data`. */
export function canvasHtml(data: Record<string, unknown>): string {
  // No `<` in the data can end the script it stands in or begin a comment.
  const json = JSON.stringify(data).replaceAll('<', '\\u003c')
  return resourceText('screens_canvas.html').replace('/*COSMO_DATA*/null', () => json)
}

/** Writes the page to `.cosmo/ui/canvas.html`, to open in a browser; its path. */
export function writeCanvas(store: Store): string {
  const screens = list(store)
  if (!screens.length) throw new Error('no screens yet')
  const file = path.join(store.path('ui'), 'canvas.html')
  writeAtomic(file, canvasHtml(canvasData(screens, {})))
  return file
}

/** What the app's canvas may load: `canvas.html`, made by `page`, and the pages of screens; null for anything else. */
export async function canvasFile(store: Store, requestPath: string, page: () => string): Promise<Uint8Array | null> {
  const file = requestPath.replace(/^\/+/, '').split(/[?#]/)[0]!
  if (file === 'canvas.html') return Buffer.from(page())
  const name = file.replace(/\.html$/, '')
  return file.endsWith('.html') && validName(name) ? fs.readFile(htmlPath(store, name)).catch(() => null) : null
}
