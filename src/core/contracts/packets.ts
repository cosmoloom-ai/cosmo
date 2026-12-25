import { layoutOf, type PacketField, textToFields } from '../packets'
import type { Body, Doc } from './doc'
import { Sections, operation } from './sections'
import { entries, get, items, scalar, text } from './value'

/**
 * What goes over a socket or a line in bytes, which neither of the other two formats can say: `packets: 1.0`, `info`, `endpoints`, `endian`,
 * `messages` with their `fields`, and `types` more than one message has.
 */
export function readPackets(root: unknown): Doc {
  const types = new Map(entries(get(root, 'types')).map(([name, type]) => [name, fieldsOf(Array.isArray(type) || typeof type === 'string' ? type : get(type, 'fields'))]))
  const order = orderOf(text(root, 'endian'))
  const endpoints = entries(get(root, 'endpoints')).map(([name, value]) => {
    const protocol = text(value, 'protocol').toLowerCase()
    const place = [text(value, 'address') || text(value, 'host'), text(value, 'port')].filter(Boolean).join(':')
    return { name, protocol, says: `${name}: ${protocol && `${protocol}://`}${place}`, description: text(value, 'description') }
  })
  const body = (title: string, value: unknown): Body => ({ title, lines: [], packet: layoutOf(fieldsOf(get(value, 'fields')), types, orderOf(text(value, 'endian')) || order) })
  const sections = new Sections()
  const messages = entries(get(root, 'messages'))
  for (const [name, message] of messages) {
    const at = text(message, 'endpoint') || (endpoints.length === 1 ? endpoints[0]!.name : '')
    const endpoint = endpoints.find((one) => one.name === at)
    const [from, to] = [text(message, 'from'), text(message, 'to')]
    sections.at(at, endpoint?.description).ops.push({
      ...operation(message), id: text(message, 'id'), path: name, way: from || to ? `${from || '?'} → ${to || '?'}` : '',
      method: (text(message, 'protocol') || endpoint?.protocol || 'packet').toUpperCase(), messages: [body('', message)]
    })
  }
  const info = get(root, 'info')
  return {
    spec: 'packets',
    spec_version: `Packets ${text(root, 'packets')}`.trim(),
    title: text(info, 'title'),
    version: text(info, 'version'),
    description: text(info, 'description'),
    servers: endpoints.map(({ says }) => says),
    sections: sections.used(),
    schemas: [...types].map(([title, fields]) => ({ title, lines: [], packet: layoutOf(fields, types, order) })),
    op_count: messages.length,
    repaired: []
  }
}

const orderOf = (word: string): string => (/^(?:little|le)/i.test(word) ? 'little' : /^(?:big|be|network)/i.test(word) ? 'big' : '')

/** Lines of text, a list of them, or a list of mappings. */
function fieldsOf(value: unknown): PacketField[] {
  if (typeof value === 'string') return textToFields(value)
  return items(value).flatMap((item) => {
    if (typeof item === 'string') return textToFields(item)
    // YAML takes a line with a colon in its quotes for a mapping: it is put together again.
    if (get(item, 'type') === undefined) return textToFields(entries(item).map(([before, after]) => `${before}: ${scalar(after)}`).join(', '))
    return [{ type: text(item, 'type'), name: text(item, 'name'), endian: orderOf(text(item, 'endian')), note: scalar(get(item, 'description') ?? get(item, 'note')) }]
  })
}
