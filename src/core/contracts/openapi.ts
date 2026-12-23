import { Slices } from '../util/slices'
import type { Doc, Op, Param, Response } from './doc'
import { Schemas, typeText } from './schema'
import { Sections, operation } from './sections'
import { deref, entries, get, items, strings, text, yes } from './value'

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']

/** OpenAPI 3 and Swagger 2. */
export async function readOpenApi(root: unknown): Promise<Doc> {
  const schemas = new Schemas(root)
  const slices = new Slices()
  const sections = new Sections()
  for (const tag of items(get(root, 'tags'))) if (text(tag, 'name')) sections.at(text(tag, 'name'), text(tag, 'description'))
  let count = 0
  for (const [path, value] of entries(get(root, 'paths'))) {
    const item = deref(root, value)
    for (const method of METHODS) {
      const op = get(item, method)
      if (op === undefined) continue
      count++
      const group = strings(get(op, 'tags'))[0] ?? `/${path.replace(/^\/+/, '').split('/')[0]}`
      sections.at(group).ops.push(readOp(root, schemas, path, method, item, op))
      if (slices.over()) await slices.pause()
    }
  }
  const shared = []
  for (const [name, schema] of entries(get(get(root, 'components'), 'schemas') ?? get(root, 'definitions'))) {
    shared.push({ title: name, lines: schemas.lines(schema) })
    if (slices.over()) await slices.pause()
  }
  const info = get(root, 'info')
  const swagger = text(root, 'swagger')
  return {
    spec: 'openapi',
    spec_version: swagger ? `Swagger ${swagger}` : `OpenAPI ${text(root, 'openapi')}`,
    title: text(info, 'title'),
    version: text(info, 'version'),
    description: text(info, 'description') || text(info, 'summary'),
    servers: serversOf(root),
    sections: sections.used(),
    schemas: shared,
    op_count: count,
    repaired: [],
  }
}

function serversOf(root: unknown): string[] {
  const servers = items(get(root, 'servers')).map((s) => [text(s, 'url'), text(s, 'description')].filter(Boolean).join(' — '))
  const host = text(root, 'host')
  return !servers.length && host ? [host + text(root, 'basePath')] : servers
}

function readOp(root: unknown, schemas: Schemas, path: string, method: string, item: unknown, op: unknown): Op {
  const params = new Map<string, Param>()
  const request = schemas.bodies(get(deref(root, get(op, 'requestBody')), 'content'))
  // The operation's own come last and replace those of the path.
  for (const raw of [...items(get(item, 'parameters')), ...items(get(op, 'parameters'))]) {
    const p = deref(root, raw)
    const [name, location] = [text(p, 'name'), text(p, 'in')]
    // The request of Swagger 2 is a parameter.
    if (location === 'body') request.push(schemas.body('body', get(p, 'schema')))
    else {
      const required = get(p, 'required') === undefined ? location === 'path' : yes(get(p, 'required'))
      params.set(`${location} ${name}`, { name, location, required, ty: typeText(get(p, 'schema') ?? p), description: text(p, 'description') })
    }
  }
  const responses = entries(get(op, 'responses')).map(([status, raw]): Response => {
    const r = deref(root, raw)
    const bodies = schemas.bodies(get(r, 'content'))
    if (get(r, 'schema')) bodies.push(schemas.body('', get(r, 'schema')))
    return { status, description: text(r, 'description'), bodies }
  })
  return { ...operation(op), method: method.toUpperCase(), path, params: [...params.values()], request, responses }
}
