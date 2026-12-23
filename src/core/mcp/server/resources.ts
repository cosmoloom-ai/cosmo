import fs from 'node:fs/promises'
import * as diagrams from '../../diagrams'
import * as memory from '../../memory'
import * as pipeline from '../../pipeline'
import * as screens from '../../screens'
import type { Store } from '../../store'
import * as tasks from '../../tasks'

/** The workspace's files as MCP resources. */

const MARKDOWN = 'text/markdown'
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

/** The resources that are one file of `.cosmo`: there when the file is. */
const FILES: (Resource & { file: string; read(store: Store): Promise<string> | string })[] = [
  { key: 'intent', name: 'intent', description: 'What the user wants (.cosmo/intent.md)', type: MARKDOWN, file: 'intent.md', read: (store) => pipeline.intent(store) },
  {
    ...{ key: 'requirements', name: 'requirements', description: 'The requirements (.cosmo/requirements.json)', type: JSON_TYPE, file: 'requirements.json' },
    read: (store) => pretty(pipeline.requirements(store)),
  },
  { key: 'tasks', name: 'tasks', description: 'The task board (.cosmo/tasks.json)', type: JSON_TYPE, file: 'tasks.json', read: (store) => pretty(tasks.load(store)) },
  {
    ...{ key: 'manifest', name: 'manifest', description: 'The engineering rules (.cosmo/manifest.md)', type: MARKDOWN, file: 'manifest.md' },
    read: (store) => fs.readFile(store.path('manifest.md'), 'utf8'),
  },
]

/** The resources there are many of, by the first part of their key. */
const FOLDERS: Record<string, { type: string; list(store: Store): Promise<Resource[]>; read(store: Store, name: string): Promise<string | null> }> = {
  memory: {
    type: MARKDOWN,
    list: async (store) =>
      memory.list(store).map((n) => ({ key: `memory/${n.name}`, name: `memory: ${n.name}`, description: 'A shared memory note', type: MARKDOWN })),
    read: async (store, name) => memory.list(store).find((n) => n.name === name)?.body ?? null,
  },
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

const isFile = (file: string): Promise<boolean> =>
  fs.stat(file).then(
    (stat) => stat.isFile(),
    () => false,
  )

export async function listResources(store: Store): Promise<Record<string, string>[]> {
  const present = await Promise.all(FILES.map(async (resource) => ((await isFile(store.path(resource.file))) ? [resource] : [])))
  const many = await Promise.all(Object.values(FOLDERS).map((folder) => folder.list(store)))
  return [...present, ...many].flat().map(({ key, name, description, type }) => ({ uri: SCHEME + key, name, description, mimeType: type }))
}

/** One resource's contents; `null` when there is none at `uri`. */
export async function readResource(store: Store, uri: string): Promise<Record<string, string> | null> {
  if (!uri.startsWith(SCHEME)) return null
  const key = uri.slice(SCHEME.length)
  const file = FILES.find((resource) => resource.key === key)
  const slash = key.indexOf('/')
  const folder = FOLDERS[key.slice(0, slash)]
  try {
    const text = file ? await file.read(store) : ((await folder?.read(store, key.slice(slash + 1))) ?? null)
    return text === null ? null : { uri, mimeType: (file ?? folder)!.type, text }
  } catch {
    return null
  }
}
