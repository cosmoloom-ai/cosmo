import fs from 'node:fs/promises'
import * as diagrams from '../../diagrams'
import * as screens from '../../screens'
import type { Store } from '../../store'

/** The workspace's files as MCP resources. */

const JSON_TYPE = 'application/json'
const HTML = 'text/html'

interface Resource {
  /** Without `cosmo://`. */
  key: string
  name: string
  description: string
  type: string
}

const pretty = (value: unknown): string => JSON.stringify(value, null, 2)

/** The resources there are many of, by the first part of their key. */
const FOLDERS: Record<string, { type: string; list(store: Store): Promise<Resource[]>; read(store: Store, name: string): Promise<string | null> }> = {
  diagram: {
    type: JSON_TYPE,
    async list(store) {
      const all = await diagrams.list(store)
      return all.map(([key, d]) => ({ key: `diagram/${key}`, name: `diagram: ${d.title}`, description: "A diagram as Cosmo's JSON", type: JSON_TYPE }))
    },
    read: async (store, key) => pretty(await diagrams.read(diagrams.pathOf(store, key))),
  },
  screen: {
    type: HTML,
    list: async (store) => screens.list(store).map((s) => ({ key: `screen/${s.name}`, name: `screen: ${s.title}`, description: "A UI screen's HTML", type: HTML })),
    read: async (store, name) => (screens.validName(name) ? fs.readFile(screens.htmlPath(store, name), 'utf8') : null),
  },
}

const SCHEME = 'cosmo://'

export async function listResources(store: Store): Promise<Record<string, string>[]> {
  const many = await Promise.all(Object.values(FOLDERS).map((folder) => folder.list(store)))
  return many.flat().map(({ key, name, description, type }) => ({ uri: SCHEME + key, name, description, mimeType: type }))
}

/** One resource's contents; `null` when there is none at `uri`. */
export async function readResource(store: Store, uri: string): Promise<Record<string, string> | null> {
  if (!uri.startsWith(SCHEME)) return null
  const key = uri.slice(SCHEME.length)
  const slash = key.indexOf('/')
  const folder = FOLDERS[key.slice(0, slash)]
  try {
    const text = (await folder?.read(store, key.slice(slash + 1))) ?? null
    return text === null ? null : { uri, mimeType: folder!.type, text }
  } catch {
    return null
  }
}
