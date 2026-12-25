import fs from 'node:fs/promises'
import path from 'node:path'
import * as contracts from '../contracts'
import { files, read } from '../diagrams/files'
import { type Group, Kind } from '../diagrams/kinds'
import type { Diagram } from '../diagrams/model'
import { reading } from '../diagrams/reading'
import * as screens from '../screens'
import type { Store } from '../store'
import type { Part } from './choices'

/** One of Diagrams & Screens, as it is held against the code. */
export interface Doc {
  part: Part
  /** Its file from the project on. */
  rel: string
  title: string
  /** What it is about in a few lines. */
  outline: string
  /** All that it says, where that is short and has no places to copy from (a diagram). */
  reading: string | null
  /** The names in it that code can have too, as `nameKey` writes them. */
  names: ReadonlySet<string>
  /** It shows how something goes on, and not only what there is: a line inside a function can change it. */
  flow: boolean
}

/** Characters of an outline. */
const OUTLINE = 420
/** Operations of a contract that are listed. */
const MOST_OPS = 150

/** Diagrams of other things than code: nothing in the code makes them wrong. */
const NOT_CODE: ReadonlySet<Group> = new Set(['business', 'maps', 'charts'])
const FLOWS: ReadonlySet<Group> = new Set(['uml_behaviour', 'flow'])

const WORD = /[\p{L}_$][\p{L}\p{N}_$]{2,}/gu

/** `order_items`, `OrderItem` and `orderItems` are one name. */
export const nameKey = (word: string): string => word.toLowerCase().replace(/[_$]/g, '').replace(/s$/, '')
export const namesIn = (text: string): Set<string> => new Set([...text.matchAll(WORD)].map(([word]) => nameKey(word)))

const clipped = (text: string, most = OUTLINE): string => (text.length <= most ? text : `${text.slice(0, most)}…`)

/** The documents of `parts` that code can make wrong. One that cannot be read is not touched. */
export async function documents(store: Store, root: string, parts: readonly Part[]): Promise<Doc[]> {
  const read = { diagrams: () => diagramDocs(store), screens: () => screenDocs(store), contracts: () => contractDocs(root) }
  return (await Promise.all(parts.map((part) => read[part]()))).flat()
}

async function diagramDocs(store: Store): Promise<Doc[]> {
  const docs = await Promise.all((await files(store)).map(async ([rel, file]): Promise<Doc | null> => {
    const diagram = await read(file).catch(() => null)
    const kind = diagram && Kind.fromId(diagram.kind)
    if (!diagram || !kind || NOT_CODE.has(Kind.group(kind)) || diagram.nodes.length === 0) return null
    return {
      part: 'diagrams', rel, title: diagram.title, flow: FLOWS.has(Kind.group(kind)), names: namesIn(diagram.nodes.map(({ id, label }) => `${id} ${label}`).join(' ')),
      outline: `${kind}: ${clipped(labels(diagram))}`, reading: reading(rel, diagram)
    }
  }))
  return docs.filter((doc) => doc !== null)
}

const labels = ({ nodes }: Diagram): string => nodes.map(({ id, label }) => label || id).join(', ')

/** Other designs of a screen are no part of the product. */
async function screenDocs(store: Store): Promise<Doc[]> {
  return Promise.all(screens.chosen(screens.list(store)).map(async ({ name, title, device }): Promise<Doc> => {
    const html = await fs.readFile(screens.htmlPath(store, name), 'utf8').catch(() => '')
    const words = html.replace(/<(style|script|svg|head)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    return { part: 'screens', rel: `.cosmo/ui/${name}.html`, title, flow: false, names: namesIn(`${name} ${title}`), outline: `${device}: ${clipped(words)}`, reading: null }
  }))
}

async function contractDocs(root: string): Promise<Doc[]> {
  const docs = await Promise.all((await contracts.list(root)).map(async ({ rel, name }): Promise<Doc | null> => {
    const read = await contracts.read(path.join(root, rel)).catch(() => null)
    if (!read) return null
    const [, doc] = read
    const ops = doc.sections.flatMap(({ ops }) => ops)
    const shapes = doc.schemas.map(({ title }) => title)
    const outline = [
      doc.spec_version, ...ops.slice(0, MOST_OPS).map(({ method, path, id }) => `  ${method} ${path}${id && id !== path ? ` ${id}` : ''}`), ...(ops.length > MOST_OPS ? ['  …'] : []),
      ...(shapes.length > 0 ? [`  schemas: ${clipped(shapes.join(', '), 1500)}`] : [])
    ].join('\n')
    return { part: 'contracts', rel, title: doc.title || name, flow: false, names: namesIn(`${ops.map(({ id, path }) => `${id} ${path}`).join(' ')} ${shapes.join(' ')}`), outline, reading: null }
  }))
  return docs.filter((doc) => doc !== null)
}
