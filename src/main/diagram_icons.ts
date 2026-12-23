import fsp from 'node:fs/promises'
import path from 'node:path'
import { configDir } from '../core/config/dir'
import { IconError, importFolder, importZip, listPacks, type Pack, resolve } from '../core/diagrams/icons'
import type { Node } from '../core/diagrams/model'
import { mapLimit } from '../core/util/async'
import { Emitter } from '../core/util/emitter'
import type { IconPack, PackIcon } from '../shared/diagrams'

/** Most icons a search shows. */
const MOST = 60

/** The imported icon packs of the cloud vendors. */
export class DiagramIcons extends Emitter<{ change: void }> {
  private packs: Promise<Pack[]> | null = null

  private folder(): string {
    return path.join(configDir(), 'cloud-icons')
  }

  private all(): Promise<Pack[]> {
    return (this.packs ??= listPacks(this.folder()))
  }

  async list(): Promise<IconPack[]> {
    return (await this.all()).map(({ index }) => ({ provider: index.provider, name: index.name, icons: index.icons.length }))
  }

  /** Imports a ZIP or a folder. `unknown`: the vendor has to be chosen by the user. */
  async import(from: string, provider: string | null): Promise<{ icons: number } | { unknown: string }> {
    try {
      const isFolder = (await fsp.stat(from)).isDirectory()
      const made = isFolder ? await importFolder(from, this.folder(), provider) : [await importZip(from, this.folder(), provider)]
      this.packs = null
      this.emit('change')
      return { icons: made.reduce((sum, { index }) => sum + index.icons.length, 0) }
    } catch (error) {
      if (error instanceof IconError && error.code === 'provider_unknown') return { unknown: from }
      throw error
    }
  }

  /** The icon file of each node (null: no pack has one), and the pictures of the files. */
  async of(nodes: readonly Node[]): Promise<{ icons: (string | null)[]; pictures: Record<string, string> }> {
    const packs = await this.all()
    const icons = nodes.map((n) => resolve(packs, n))
    const files = [...new Set(icons.filter((file) => file !== null))]
    const pictures = await mapLimit(files, 8, async (file) => [file, await picture(file)] as const)
    return { icons, pictures: Object.fromEntries(pictures.filter((entry): entry is [string, string] => entry[1] !== null)) }
  }

  /** Icons whose name has every word of `query`. */
  async search(query: string): Promise<PackIcon[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return []
    const found = (await this.all()).flatMap(({ index, dir }) => index.icons
      .filter(({ name, alt = [] }) => words.every((word) => [name, ...alt].some((n) => n.toLowerCase().includes(word))))
      .map(({ name, stem, file }) => ({ provider: index.provider, name, icon: stem, file: `${dir}/${file}` })))
    const shown = found.sort((a, b) => a.name.length - b.name.length).slice(0, MOST)
    const pictures = await mapLimit(shown, 8, ({ file }) => picture(file))
    return shown.flatMap(({ provider, name, icon }, i) => (pictures[i] ? [{ provider, name, icon, url: pictures[i] }] : []))
  }
}

/** An icon file (cleaned when it was imported) as a `data:` URL. */
async function picture(file: string): Promise<string | null> {
  const bytes = await fsp.readFile(file).catch(() => null)
  return bytes && `data:image/${file.endsWith('.png') ? 'png' : 'svg+xml'};base64,${bytes.toString('base64')}`
}
