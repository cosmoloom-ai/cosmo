/** The screens on disk: `.cosmo/ui/<name>.html` and the index `.cosmo/ui/screens.json`, which agents write too. */

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { now, slug } from '../model'
import { type Store, writeAtomic } from '../store'
import { ascii } from '../util/ascii'
import { type Fields, list as readList, num, oneOf, optNum, optStr, str } from '../util/fields'
import { removeWhere } from '../util/lists'
import { Device } from './device'

export interface Screen {
  name: string
  title: string
  /** What was asked for. */
  prompt: string
  device: Device
  /** Unix seconds; a new value makes the thumbnail and the canvas load the page again. */
  updated: number
  /** The top left on the canvas; next to the others when missing. */
  x?: number
  y?: number
  /** The screen this is another design of; it is no part of the product until it is chosen. */
  variant_of?: string
}

export const Screen = {
  default: (): Screen => ({ name: '', title: '', prompt: '', device: 'desktop', updated: 0 }),
  from: (raw: unknown): Screen => {
    const f = (typeof raw === 'object' && raw ? raw : {}) as Fields
    const [x, y, variantOf] = [optNum(f.x), optNum(f.y), optStr(f.variant_of)]
    return {
      name: str(f.name, ''),
      title: str(f.title, ''),
      prompt: str(f.prompt, ''),
      // Screens from before the web was a device of its own name none.
      device: oneOf(f.device, Device.all(), 'desktop'),
      updated: Math.floor(num(f.updated, 0)),
      ...(x === null ? {} : { x }),
      ...(y === null ? {} : { y }),
      ...(variantOf ? { variant_of: variantOf } : {}),
    }
  },
}

const INDEX = 'ui/screens.json'
const readIndex = (raw: unknown): Screen[] => readList(raw, Screen.from)

/** Names become file paths and come with the repository: anything but a slug is no screen. */
export const validName = (name: string): boolean => /^[a-z0-9-]{1,120}$/.test(name)

function mustBeValid(name: string): void {
  if (!validName(name)) throw new Error(`not a screen name: ${name}`)
}

export const htmlPath = (store: Store, name: string): string => path.join(store.path('ui'), `${name}.html`)

/** The screens that have a page, the last changed first. */
export function list(store: Store): Screen[] {
  let files: Set<string>
  try {
    files = new Set(fs.readdirSync(store.path('ui')))
  } catch {
    return []
  }
  if (!files.has('screens.json')) return []
  return store.readJson(INDEX, readIndex).filter((s) => validName(s.name) && files.has(`${s.name}.html`)).sort((a, b) => b.updated - a.updated)
}

/** The name for a title: `Giriş Ekranı` → `giris-ekrani`. */
export const nameFor = (title: string): string => slug(ascii(title)).slice(0, 80).replace(/-$/, '')

/** `base`, or `base-2`, `base-3`… when there is a page of that name. */
export function uniqueName(store: Store, base: string): string {
  let name = base
  for (let n = 2; fs.existsSync(htmlPath(store, name)); n++) name = `${base}-${n}`
  return name
}

/** Saves a page. A screen without a name is a new one: it gets a free name from its title and never replaces another. */
export function save(store: Store, screen: Screen, html: string): Screen {
  if (screen.name) mustBeValid(screen.name)
  // All under the lock of the index: when that cannot be read, no page is written either.
  return store.updateJson(INDEX, readIndex, (all) => {
    const name = screen.name || uniqueName(store, nameFor(screen.title))
    const before = all.find((s) => s.name === name)
    // Later than before also within a second, or its picture would be the old one's.
    const saved = { ...screen, name, updated: Math.max(now(), (before?.updated ?? 0) + 1) }
    writeAtomic(htmlPath(store, name), html)
    removeWhere(all, (s) => s.name === name)
    all.push(saved)
    return saved
  })
}

/** Deletes a screen; its other designs then stand for themselves. */
export function delete_(store: Store, name: string): void {
  mustBeValid(name)
  store.updateJson(INDEX, readIndex, (all) => {
    fs.rmSync(htmlPath(store, name), { force: true })
    removeWhere(all, (s) => s.name === name)
    for (const screen of all) if (screen.variant_of === name) delete screen.variant_of
  })
  removeThumbs(store, name)
}

/** The screens of the product, without the other designs that were tried. */
export const chosen = (all: readonly Screen[]): Screen[] => all.filter((screen) => !all.some((other) => other.name === screen.variant_of))

/** Takes another design in place of the screen it was made for, which becomes the other design. Links to the screen stay right. */
export function choose(store: Store, name: string): Screen {
  const variant = list(store).find((screen) => screen.name === name)
  const screen = list(store).find((other) => other.name === variant?.variant_of)
  if (!variant || !screen) throw new Error(`not another design of a screen: ${name}`)
  const [page, other] = [screen, variant].map((one) => fs.readFileSync(htmlPath(store, one.name), 'utf8')) as [string, string]
  save(store, { ...variant, prompt: screen.prompt }, page)
  return save(store, { ...screen, prompt: variant.prompt }, other)
}

/** The screen's picture; its name changes with the page, so no cache shows an old one. */
export const thumbPath = (store: Store, { name, updated }: Screen): string => path.join(store.path('ui'), '.thumbs', `${name}-${updated}.png`)

/** Removes the pictures of the screen `name` from `before`; those of `home` are not those of `home-page`. */
export function removeThumbs(store: Store, name: string, before = Infinity): void {
  const dir = path.join(store.path('ui'), '.thumbs')
  const own = new RegExp(`^${name}-(\\d+)\\.(png|frame\\.html)$`)
  for (const file of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const drawn = own.exec(file)?.[1]
    if (drawn !== undefined && +drawn < before) fs.rmSync(path.join(dir, file), { force: true })
  }
}

export const fileUrl = (file: string): string => pathToFileURL(file).href

/** Moves screens on the canvas. */
export function setPositions(store: Store, places: readonly (readonly [name: string, x: number, y: number])[]): void {
  places.forEach(([name]) => mustBeValid(name))
  const to = new Map(places.map(([name, x, y]) => [name, { x, y }]))
  store.updateJson(INDEX, readIndex, (all) => {
    for (const screen of all) Object.assign(screen, to.get(screen.name))
  })
}
