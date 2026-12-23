/**
 * The diagram files of a workspace: Cosmo's own (`.cosmo/diagrams/x.json`) and those the design skills write (`diagrams/x.cosmo.json`,
 * `ux/x.cosmo.json`).
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fillMissing, fromKey, platforms } from '../manifest/platform'
import { slug } from '../model'
import { replaceFile, type Store } from '../store'
import { mapLimit } from '../util/async'
import { withoutAccents } from './ids'
import { Kind } from './kinds'
import { Diagram } from './model'

/** A diagram file by its path from the workspace's root, with `/`. */
export type Key = string

/** A pasted import of a big board stays far below. */
const MAX_FILE = 16 * 1024 * 1024
const MAX_PER_FOLDER = 500

/** The extension the files of the skills had once. */
const OLD_EXTENSION = /\.orqen\.json$/

const workspaceRoot = (store: Store): string => path.dirname(store.root())

/** Reads one diagram file, older formats too. */
export async function read(file: string): Promise<Diagram> {
  if ((await fsp.stat(file)).size > MAX_FILE) throw new Error(`${file} is too large`)
  return parse(await fsp.readFile(file, 'utf8'), file)
}

/** The diagram in the text of `file`. */
export function parse(text: string, file: string): Diagram {
  const d = Diagram.from(JSON.parse(text.replace(/^\ufeff/, '')))
  if (!d.title.trim()) d.title = titleFromFile(path.basename(file))
  return d
}

/** `order-service.cosmo.json` → "Order service" */
function titleFromFile(name: string): string {
  const words = name.replace(/(\.(cosmo|orqen))?\.json$/, '').replace(/[-_]/g, ' ')
  return words.replace(/^./u, (first) => first.toUpperCase())
}

/**
 * Every diagram of the workspace, Cosmo's own first; files that hold none are left out. Screens and clients without a platform show the
 * manifest's, which is saved with the next edit.
 */
export async function list(store: Store): Promise<[Key, Diagram][]> {
  const allowed = platforms(store)
  const all = await mapLimit(await files(store), 8, async ([key, file]): Promise<[Key, Diagram] | null> => {
    const d = await read(file).catch(() => null)
    // of a kind this Cosmo does not know it is drawn with boxes; without any it is some other JSON
    if (!d || (!Kind.fromId(d.kind) && !d.nodes.length)) return null
    fillMissing(d, allowed, fromKey(key))
    return [key, d]
  })
  return all.filter((entry) => entry !== null)
}

/** The files that may hold a diagram, with their keys, Cosmo's own first. */
export async function files(store: Store): Promise<[Key, string][]> {
  const found = await Promise.all([
    filesIn(store.diagramsDir(), '.cosmo/diagrams', /^[^.].*\.json$/),
    filesIn(path.join(workspaceRoot(store), 'diagrams'), 'diagrams', /^[^.].*\.(cosmo|orqen)\.json$/),
    filesIn(path.join(workspaceRoot(store), 'ux'), 'ux', /^[^.].*\.(cosmo|orqen)\.json$/),
  ])
  return found.flat()
}

async function filesIn(dir: string, folder: string, name: RegExp): Promise<[Key, string][]> {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((e) => !e.isDirectory() && name.test(e.name))
    .map((e) => e.name)
    .sort()
    .slice(0, MAX_PER_FOLDER)
    .map((file) => [`${folder}/${file}`, path.join(dir, file)])
}

/** The file of a key; one that leaves the workspace is refused. */
export function pathOf(store: Store, key: Key): string {
  const parts = key.split(/[\\/]/)
  if (path.isAbsolute(key) || /^[a-z]:/i.test(key) || parts.some((p) => p === '' || p === '.' || p === '..')) throw new Error(`bad diagram path ${key}`)
  return path.join(workspaceRoot(store), ...parts)
}

/** The first of `<base>.json`, `<base>-2.json`, … that is no file yet. */
function free(store: Store, base: string, extension: string): Key {
  let key = base + extension
  for (let i = 2; fs.existsSync(pathOf(store, key)); i++) key = `${base}-${i}${extension}`
  return key
}

/** The key of a new diagram with this name. */
export const newKey = (store: Store, name: string): Key => free(store, `.cosmo/diagrams/${slug(withoutAccents(name))}`, '.json')

/** Writes a diagram and returns the key it is at now: a file with the old extension (`x.orqen.json`) moves to `x.cosmo.json`. */
export function save(store: Store, key: Key, diagram: Diagram): Key {
  const old = OLD_EXTENSION.test(key)
  const target = old ? free(store, key.replace(OLD_EXTENSION, ''), '.cosmo.json') : key
  const file = pathOf(store, target)
  const text = Diagram.toText(diagram)
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) replaceFile(file, text)
  if (old) fs.rmSync(pathOf(store, key), { force: true })
  return target
}

export const delete_ = (store: Store, key: Key): void => fs.rmSync(pathOf(store, key))
