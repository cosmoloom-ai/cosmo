/** API contracts: the OpenAPI, AsyncAPI and packet files of a workspace, read to be shown. Nothing is validated; what a file lacks is left out. */

import type { Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { readAsyncApi } from './contracts/asyncapi'
import type { Doc, Spec } from './contracts/doc'
import { readOpenApi } from './contracts/openapi'
import { readPackets } from './contracts/packets'
import { get } from './contracts/value'
import { mapLimit } from './util/async'

export type { Body, Doc, Line, Op, Param, Response, Section, Spec } from './contracts/doc'

export interface ContractFile {
  /** From the workspace on, `/` between folders. */
  rel: string
  name: string
  spec: Spec
}

/** Large enough for the biggest generated ones. */
const MAX_BYTES = 8 * 1024 * 1024
const MAX_FILES = 500

const EXTENSION = /\.(ya?ml|json)$/i
const AT_ROOT = /^(openapi|asyncapi|swagger).*\.(ya?ml|json)$/i
/** The key that says what a file is. */
const KIND = /(?:^|[{,]\s*)(["']?)(openapi|swagger|asyncapi|packets)\1\s*:/im

/** The contracts in `contracts/` and the folders in it, then `openapi.*`, `asyncapi.*` and `swagger.*` at the root. */
export async function list(root: string): Promise<ContractFile[]> {
  const [top, own] = await Promise.all([entriesOf(root), entriesOf(path.join(root, 'contracts'))])
  const nested = await mapLimit(own, 8, async (entry) => {
    const rel = `contracts/${entry.name}`
    if (!entry.isDirectory()) return EXTENSION.test(rel) ? [rel] : []
    return entry.name.startsWith('.') ? [] : (await entriesOf(path.join(root, rel))).filter((e) => !e.isDirectory() && EXTENSION.test(e.name)).map((e) => `${rel}/${e.name}`)
  })
  const files = [...nested.flat().slice(0, MAX_FILES), ...top.filter((e) => !e.isDirectory() && AT_ROOT.test(e.name)).map((e) => e.name)]
  const found = await mapLimit(files, 8, async (rel) => ({ rel, name: rel.slice(rel.lastIndexOf('/') + 1), spec: await specOf(path.join(root, rel)) }))
  return found.flatMap(({ spec, ...file }) => (spec ? [{ ...file, spec }] : []))
}

const entriesOf = async (dir: string): Promise<Dirent[]> =>
  (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).sort((a, b) => (a.name < b.name ? -1 : 1))

/** What the first lines of a file say it is; null when it cannot be read. */
async function specOf(file: string): Promise<Spec | null> {
  try {
    const handle = await fs.open(file)
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(16_384), 0, 16_384, 0)
      const kind = KIND.exec(buffer.toString('utf8', 0, bytesRead))?.[2]!.toLowerCase()
      return kind === 'asyncapi' || kind === 'packets' ? kind : kind ? 'openapi' : 'other'
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

/** A contract's text and what it says. */
export async function read(file: string): Promise<[text: string, doc: Doc]> {
  if ((await fs.stat(file)).size > MAX_BYTES) throw new Error(`${file} is too large to show`)
  const text = await fs.readFile(file, 'utf8')
  return [text, await parse(text)]
}

export async function parse(text: string): Promise<Doc> {
  const { value, repaired } = await valueOf(text)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not an API contract (no top-level mapping)')
  if (get(value, 'asyncapi') !== undefined) return { ...readAsyncApi(value), repaired }
  if (get(value, 'openapi') !== undefined || get(value, 'swagger') !== undefined) return { ...(await readOpenApi(value)), repaired }
  if (get(value, 'packets') !== undefined) return { ...readPackets(value), repaired }
  throw new Error('neither an OpenAPI nor an AsyncAPI document, nor one of packets')
}

async function valueOf(text: string): Promise<{ value: unknown; repaired: number[] }> {
  if (/^\ufeff?\s*\{/.test(text)) {
    try {
      return { value: JSON.parse(text.replace(/^\ufeff/, '')), repaired: [] }
    } catch {
      // YAML has inline mappings too.
    }
  }
  return (await import('./contracts/yaml')).readYaml(text)
}
