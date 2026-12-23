import type { Body, Doc } from './doc'
import { Schemas } from './schema'
import { Sections, operation } from './sections'
import { deref, entries, get, refName, text } from './value'

/** AsyncAPI 3 and 2. */
export function readAsyncApi(root: unknown): Doc {
  const version = text(root, 'asyncapi')
  const messages = new Messages(root)
  const sections = new Sections()
  const count = version.startsWith('2') ? readChannels2(root, messages, sections) : readOperations3(root, messages, sections)
  const components = get(root, 'components')
  const shared = messages.all(get(components, 'messages'))
  const info = get(root, 'info')
  return {
    spec: 'asyncapi',
    spec_version: `AsyncAPI ${version}`,
    title: text(info, 'title'),
    version: text(info, 'version'),
    description: text(info, 'description'),
    servers: entries(get(root, 'servers')).map(([name, s]) => {
      const protocol = text(s, 'protocol')
      const host = text(s, 'host') || text(s, 'url')
      return `${name}: ${protocol && !host.includes('://') ? `${protocol}://` : ''}${host}${text(s, 'pathname')}`
    }),
    sections: sections.used(),
    schemas: shared.length ? shared : entries(get(components, 'schemas')).map(([name, s]) => ({ title: name, lines: messages.schemas.lines(s) })),
    op_count: count,
    repaired: [],
  }
}

/** Version 2: the key of a channel is its address, and the operations are in it. */
function readChannels2(root: unknown, messages: Messages, sections: Sections): number {
  let count = 0
  for (const [path, value] of entries(get(root, 'channels'))) {
    const channel = deref(root, value)
    const section = sections.at(path, text(channel, 'description'))
    for (const action of ['publish', 'subscribe']) {
      const op = get(channel, action)
      if (op === undefined) continue
      count++
      section.ops.push({ ...operation(op), method: action.toUpperCase(), path, messages: messages.all(get(op, 'message')) })
    }
  }
  return count
}

/** Version 3: operations name their channel, whose address is a field. */
function readOperations3(root: unknown, messages: Messages, sections: Sections): number {
  const channels = entries(get(root, 'channels')).map(([key, value]) => {
    const channel = deref(root, value)
    return { channel, path: text(channel, 'address') || key }
  })
  for (const { channel, path } of channels) sections.at(path, text(channel, 'description') || text(channel, 'summary'))
  const operations = entries(get(root, 'operations'))
  for (const [id, value] of operations) {
    const op = deref(root, value)
    const channel = deref(root, get(op, 'channel'))
    const path = text(channel, 'address') || refName(get(op, 'channel'))
    const own = messages.all(get(op, 'messages'))
    sections.at(path).ops.push({ ...operation(op), id, method: text(op, 'action').toUpperCase(), path, messages: own.length ? own : messages.all(get(channel, 'messages')) })
  }
  // A channel no operation uses still shows what flows on it.
  for (const { channel, path } of channels) {
    const { ops } = sections.at(path)
    const own = ops.length ? [] : messages.all(get(channel, 'messages'))
    if (own.length) ops.push({ ...operation({}), method: 'CHANNEL', path, messages: own })
  }
  return operations.length
}

class Messages {
  readonly schemas: Schemas

  constructor(private root: unknown) {
    this.schemas = new Schemas(root)
  }

  /** The messages in one value: a message, a list, a map by name, or `oneOf`. */
  all(v: unknown): Body[] {
    if (Array.isArray(v)) return v.map((m) => this.one('', m))
    const target = deref(this.root, v)
    if (get(target, 'oneOf')) return this.all(get(target, 'oneOf'))
    if (get(target, 'payload') !== undefined || typeof get(target, 'name') === 'string') return [this.one('', v)]
    return entries(target).map(([name, m]) => this.one(name, m))
  }

  private one(key: string, v: unknown): Body {
    const message = deref(this.root, v)
    const title = [text(message, 'name') || refName(v) || key, text(message, 'contentType')].filter(Boolean).join(' · ')
    const payload = get(message, 'payload')
    // Version 3 may wrap the schema: `{ schemaFormat, schema }`.
    const lines = this.schemas.lines(get(payload, 'schemaFormat') === undefined ? payload : get(payload, 'schema'))
    const note = text(message, 'summary') || text(message, 'title')
    return { title, lines: note ? [{ depth: 0, name: '', ty: '', required: false, note }, ...lines] : lines }
  }
}
