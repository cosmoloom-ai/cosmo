import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import * as diagrams from '../core/diagrams/files'
import { Kind } from '../core/diagrams/kinds'
import { Diagram } from '../core/diagrams/model'
import { faults } from '../core/diagrams/rules'
import { fillMissing, fromKey, platforms } from '../core/manifest/platform'
import { replaceFile, replaceUnchanged, type Store } from '../core/store'
import { mapLimit } from '../core/util/async'
import type { DiagramFile, DiagramInfo, SaveResult } from '../shared/diagrams'
import { why } from './text'

const versionOf = (bytes: Uint8Array): string => createHash('sha1').update(bytes).digest('base64url')

const isGone = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'

/** The diagram in the bytes of a file, with the manifest's platform on screens that name none (saved with the next edit). */
function parsed(store: Store, key: string, bytes: Buffer): DiagramFile {
  const diagram = diagrams.parse(bytes.toString('utf8'), key)
  fillMissing(diagram, platforms(store), fromKey(key))
  return { diagram, version: versionOf(bytes) }
}

/** The diagram of a key; null when its file is gone. Throws when the file cannot be read as one. */
export async function readDiagram(store: Store, key: string): Promise<DiagramFile | null> {
  try {
    return parsed(store, key, await fsp.readFile(diagrams.pathOf(store, key)))
  } catch (error) {
    if (isGone(error)) return null
    throw error
  }
}

const bytesOf = (file: string): Buffer | null => {
  try {
    return fs.readFileSync(file)
  } catch (error) {
    if (isGone(error)) return null
    throw error
  }
}

/** Writes a diagram over the version it was made from (null: a file that is not there). When the file holds something else, it stays. */
export function saveDiagram(store: Store, key: string, diagram: Diagram, version: string | null): SaveResult {
  const file = diagrams.pathOf(store, key)
  const before = bytesOf(file)
  const changed = (): SaveResult => {
    const now = bytesOf(file)
    return { changed: now && parsed(store, key, now) }
  }
  if ((before && versionOf(before)) !== version) return changed()
  const text = Buffer.from(Diagram.toText(diagram))
  // A file with the extension of an older version moves to today's.
  if (key.endsWith('.orqen.json')) return { key: diagrams.save(store, key, diagram), version: versionOf(text) }
  if (!before) replaceFile(file, text)
  else if (!before.equals(text) && !replaceUnchanged(file, text, before)) return changed()
  return { key, version: versionOf(text) }
}

/** Writes a diagram whatever its file holds, when the user chose that: it is gone or cannot be read. Returns the version. */
export function replaceDiagram(store: Store, key: string, diagram: Diagram): string {
  const text = Buffer.from(Diagram.toText(diagram))
  replaceFile(diagrams.pathOf(store, key), text)
  return versionOf(text)
}

/** Saves a new diagram under a name of its own. */
export function createDiagram(store: Store, name: string, diagram: Diagram): string {
  return diagrams.save(store, diagrams.newKey(store, name), diagram)
}

/** Takes the file away and returns what it held. */
export function removeDiagram(store: Store, key: string): string {
  const text = fs.readFileSync(diagrams.pathOf(store, key), 'utf8')
  diagrams.delete_(store, key)
  return text
}

/** Puts a removed file back, unless there is one again. */
export function restoreDiagram(store: Store, key: string, text: string): void {
  const file = diagrams.pathOf(store, key)
  if (!fs.existsSync(file)) replaceFile(file, text)
}

interface Known {
  /** Tells whether the file is still the one that was read. */
  stamp: string
  info: DiagramInfo | null
}

/** The diagrams of a workspace for the gallery: only files that changed are read again. */
export class DiagramList {
  private known = new Map<string, Known>()

  constructor(private readonly store: Store) {}

  async read(): Promise<DiagramInfo[]> {
    const next = new Map<string, Known>()
    await mapLimit(await diagrams.files(this.store), 8, async ([key, file]) => {
      const stat = await fsp.stat(file).catch(() => null)
      if (!stat) return
      const stamp = `${stat.mtimeMs} ${stat.size} ${stat.ino}`
      const old = this.known.get(key)
      next.set(key, old?.stamp === stamp ? old : { stamp, info: await this.look(key, file, stat) })
    })
    this.known = next
    return [...next.values()].flatMap(({ info }) => info ?? [])
  }

  /** What the gallery shows of a file; null when it is some other JSON. */
  private async look(key: string, file: string, stat: fs.Stats): Promise<DiagramInfo | null> {
    const changed = Math.floor(stat.mtimeMs / 1000)
    try {
      const d = await diagrams.read(file)
      if (!Kind.fromId(d.kind) && !d.nodes.length) return null
      return { key, title: d.title, kind: d.kind, boxes: d.nodes.length, links: d.edges.length, faults: faults(d).length, version: stat.mtimeMs.toString(36), changed, error: null }
    } catch (error) {
      return { key, title: key.split('/').at(-1)!, kind: '', boxes: 0, links: 0, faults: 0, version: '', changed, error: why(error) }
    }
  }
}
