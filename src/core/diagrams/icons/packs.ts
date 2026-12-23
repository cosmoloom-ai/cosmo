/**
 * Importing a vendor's icon pack the user downloaded, and the packs that are there. Cosmo ships no vendor icons.
 *
 * A pack is not trusted: sizes and counts are limited, only pictures are taken, its names are never used as paths (icons are stored as
 * `<provider>/<pack id>/icons/000001.svg`) and every SVG is rebuilt without what does not draw.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { reason } from '../../util/paths'
import { describePath, detectProvider, isJunk, isPackId, isUnsafe, packIdOf, variantScore, type Described } from './names'
import { pngSize, sanitizeSvg, svgSize } from './svg'
import { ICON_KINDS, IconError, isProvider, Limits, PROVIDERS, type IconEntry, type Pack, type PackIndex } from './types'
import { listZip, readEntry } from './zip'

/** Icons read, checked and written at a time. */
const BATCH = 48

export interface Imported {
  index: PackIndex
  /** Files left out: broken, too large, or with a name that is not trusted. */
  skipped: number
}

/** A file of a pack that could be an icon. */
interface Source {
  name: string
  size: number
  readable: boolean
  read: () => Promise<Buffer>
}

type Chosen = Described & Pick<Source, 'read'>

/** The best variant of every icon, by kind and name. */
function choose(files: readonly Source[]): { icons: Chosen[]; skipped: number } {
  const best = new Map<string, { icon: Chosen; score: number }>()
  let skipped = 0
  for (const f of files) {
    const described = isJunk(f.name) ? null : describePath(f.name)
    if (!described) continue
    if (!f.readable || isUnsafe(f.name) || f.size > Limits.ICON_BYTES || f.size === 0) {
      skipped++
      continue
    }
    const key = `${described.kind} ${described.name.toLowerCase()}`
    const score = variantScore(f.name)
    if (score > (best.get(key)?.score ?? -Infinity)) best.set(key, { icon: { ...described, read: f.read }, score })
  }
  const rank = (d: Described): number => ICON_KINDS.indexOf(d.kind)
  const icons = [...best.values()].map((b) => b.icon).sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : 1))
  return { icons, skipped }
}

interface Checked {
  data: string | Buffer
  size: [w: number, h: number] | null
}

/** The icon's checked content and size; null when it is no such picture. */
function check(format: IconEntry['format'], content: Buffer): Checked | null {
  if (format === 'svg') {
    const svg = sanitizeSvg(content.toString())
    return svg === null ? null : { data: svg, size: svgSize(svg) }
  }
  const size = pngSize(content)
  return size && { data: content, size }
}

/** Reads one icon; null when it cannot be used. A ZIP that is damaged as a whole is an error. */
async function load(icon: Chosen): Promise<(Checked & { icon: Chosen }) | null> {
  try {
    const checked = check(icon.format, await icon.read())
    return checked && { icon, ...checked }
  } catch (e) {
    if (e instanceof IconError && e.code === 'not_zip' && /\((bad local|truncated)/.test(e.message)) throw e
    return null
  }
}

let imports = 0
const hundredths = (v: number): number => Math.round(v * 100) / 100

async function store(dataDir: string, about: Pick<PackIndex, 'provider' | 'packId' | 'name' | 'source'>, icons: readonly Chosen[]): Promise<Imported> {
  if (!icons.length) throw new IconError('no_icons')
  if (icons.length > Limits.ICONS) throw new IconError('too_many_entries', `${icons.length} icons`)
  const folder = path.join(dataDir, about.provider)
  // everything is written beside the packs first: an import that stops leaves no half pack
  const temp = path.join(folder, `.tmp-${process.pid}-${imports++}`)
  await fs.mkdir(path.join(temp, 'icons'), { recursive: true })
  try {
    const entries: IconEntry[] = []
    let bytes = 0
    for (let i = 0; i < icons.length; i += BATCH) {
      const loaded = (await Promise.all(icons.slice(i, i + BATCH).map(load))).filter((l) => l !== null)
      const writes = loaded.map(({ icon: { read: _, alt, category, ...icon }, data, size }) => {
        const file = `icons/${String(entries.length + 1).padStart(6, '0')}.${icon.format}`
        const measured = size && { w: hundredths(size[0]), h: hundredths(size[1]) }
        entries.push({ ...icon, ...(alt.length && { alt }), ...(category && { category }), file, ...measured })
        bytes += Buffer.byteLength(data)
        return { file, data }
      })
      if (bytes > Limits.TOTAL_BYTES) throw new IconError('too_big', `${bytes} bytes`)
      await Promise.all(writes.map(({ file, data }) => fs.writeFile(path.join(temp, file), data)))
    }
    if (!entries.length) throw new IconError('no_icons')
    const index: PackIndex = {
      version: 1,
      provider: about.provider,
      packId: about.packId,
      name: about.name.slice(0, 120),
      source: about.source.slice(0, 200),
      importedAt: new Date().toISOString().replace(/\.\d+/, ''),
      bytes,
      icons: entries,
    }
    await fs.writeFile(path.join(temp, 'index.json'), JSON.stringify(index))
    const final = path.join(folder, about.packId)
    await fs.rm(final, { recursive: true, force: true })
    await fs.rename(temp, final)
    return { index, skipped: icons.length - entries.length }
  } catch (e) {
    await fs.rm(temp, { recursive: true, force: true })
    throw e
  }
}

/** Chooses the icons of a pack and stores them. `provider` when the user named it. */
async function importFiles(
  dataDir: string,
  files: readonly Source[],
  name: string,
  hash: () => Promise<number>,
  provider: string | null | undefined,
): Promise<Imported> {
  const names = files.map((f) => f.name)
  const known = isProvider(provider) ? provider : detectProvider(names, name)
  if (!known) throw new IconError('provider_unknown')
  const { icons, skipped } = choose(files)
  const about = { provider: known, packId: packIdOf(name, await hash()), name: name.replace(/\.zip$/i, ''), source: name }
  const imported = await store(dataDir, about, icons)
  return { ...imported, skipped: imported.skipped + skipped }
}

/** Errors of the file system as errors of the import. */
async function reported<T>(work: Promise<T>): Promise<T> {
  try {
    return await work
  } catch (e) {
    throw e instanceof IconError ? e : new IconError('io', reason(e))
  }
}

const HASH_START = 0x84222325
/** The lower half of FNV-1a (64 bits), which names a pack by its content. */
function hashOn(hash: number, bytes: Uint8Array): number {
  let h = hash
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i]!, 0x1b3)
  return h
}

/** Imports a ZIP into `dataDir`; one that was imported before takes its old place. */
export const importZip = (zip: string, dataDir: string, provider?: string | null): Promise<Imported> => reported(readZip(zip, dataDir, provider))

async function readZip(zip: string, dataDir: string, provider: string | null | undefined): Promise<Imported> {
  const file = await fs.open(zip, 'r')
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new IconError('io', 'not a file')
    if (stat.size > Limits.ZIP_BYTES) throw new IconError('too_big', `${stat.size} bytes`)
    const files = (await listZip(file)).map((e): Source => ({ name: e.name, size: e.size, readable: e.readable, read: () => readEntry(file, e) }))
    const hash = async (): Promise<number> => {
      let h = HASH_START
      for await (const chunk of file.createReadStream({ start: 0, autoClose: false, highWaterMark: 1 << 20 })) h = hashOn(h, chunk as Buffer)
      return h
    }
    return await importFiles(dataDir, files, path.basename(zip), hash, provider)
  } finally {
    await file.close()
  }
}

/** Imports a folder: an unpacked pack, a folder with an `index.json` Cosmo wrote, or a `cloud-icons` folder with several of them. */
export const importFolder = (dir: string, dataDir: string, provider?: string | null): Promise<Imported[]> => reported(readFolder(dir, dataDir, provider))

async function readFolder(dir: string, dataDir: string, provider: string | null | undefined): Promise<Imported[]> {
  const own = await readPack(dir)
  const packs = own ? [own] : await packsIn(dir)
  if (packs.length) {
    const copied: Imported[] = []
    for (const pack of packs) copied.push(await copyPack(pack, dataDir))
    return copied
  }
  const files = await listFolder(dir)
  const names = Buffer.from(files.map((f) => f.name).join('\n'))
  return [await importFiles(dataDir, files, path.basename(path.resolve(dir)) || 'pack', () => Promise.resolve(hashOn(HASH_START, names)), provider)]
}

/** The pictures under a folder, by name. Links are not followed. */
async function listFolder(dir: string): Promise<Source[]> {
  const files: Source[] = []
  const enter = async (inside: string, depth: number): Promise<void> => {
    for await (const entry of await fs.opendir(path.join(dir, inside))) {
      const name = inside + entry.name
      if (isJunk(entry.name)) continue
      if (entry.isDirectory()) {
        if (depth < Limits.DEPTH) await enter(`${name}/`, depth + 1)
      } else if (entry.isFile() && /\.(svg|png)$/i.test(entry.name)) {
        if (files.length >= Limits.ENTRIES) throw new IconError('too_many_entries', `more than ${Limits.ENTRIES}`)
        const file = path.join(dir, name)
        files.push({ name, size: (await fs.stat(file)).size, readable: true, read: () => fs.readFile(file) })
      }
    }
  }
  await enter('', 0)
  return files.sort((a, b) => (a.name < b.name ? -1 : 1))
}

/** Takes over a pack another Cosmo imported: its icons are checked again. */
async function copyPack({ index, dir }: Pack, dataDir: string): Promise<Imported> {
  const real = (p: string): Promise<string | null> => fs.realpath(p).catch(() => null)
  if ((await real(path.dirname(path.dirname(path.resolve(dir))))) === (await real(dataDir))) return { index, skipped: 0 }
  const icons = index.icons.map((icon): Chosen => {
    const file = path.join(dir, icon.file)
    const read = async (): Promise<Buffer> => {
      if ((await fs.stat(file)).size > Limits.ICON_BYTES) throw new IconError('too_big', icon.file)
      return fs.readFile(file)
    }
    return { stem: icon.stem, name: icon.name, kind: icon.kind, category: icon.category, alt: icon.alt ?? [], format: icon.format, read }
  })
  return store(dataDir, index, icons)
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '')

/** The pack in a folder; null when there is none, or one of another version. */
async function readPack(dir: string): Promise<Pack | null> {
  try {
    const index = JSON.parse(await fs.readFile(path.join(dir, 'index.json'), 'utf8')) as Partial<PackIndex> | null
    if (index?.version !== 1 || !isProvider(index.provider) || !isPackId(index.packId) || !Array.isArray(index.icons)) return null
    const icons = index.icons.filter((i) => typeof i?.name === 'string' && typeof i.stem === 'string' && /^icons\/\d{6}\.(svg|png)$/.test(text(i.file)))
    return {
      dir,
      index: {
        version: 1,
        provider: index.provider,
        packId: index.packId,
        name: text(index.name),
        source: text(index.source),
        importedAt: text(index.importedAt),
        bytes: Number(index.bytes) || 0,
        icons: icons.map((i) => (ICON_KINDS.includes(i.kind) ? i : { ...i, kind: 'service' })),
      },
    }
  } catch {
    return null
  }
}

/** The packs in a folder of packs (`<provider>/<pack id>`). */
async function packsIn(dir: string): Promise<Pack[]> {
  const folders = await Promise.all(
    PROVIDERS.map(async (provider) => {
      const names = await fs.readdir(path.join(dir, provider)).catch(() => [])
      return names.filter(isPackId).map((name) => path.join(dir, provider, name))
    }),
  )
  return (await Promise.all(folders.flat().map(readPack))).filter((p) => p !== null)
}

/** Every imported pack, newest first. */
export async function listPacks(dataDir: string): Promise<Pack[]> {
  const packs = await packsIn(dataDir)
  return packs
    .filter(({ index, dir }) => index.packId === path.basename(dir) && index.provider === path.basename(path.dirname(dir)))
    .sort((a, b) => (a.index.importedAt < b.index.importedAt ? 1 : -1))
}
