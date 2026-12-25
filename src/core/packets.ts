/**
 * Messages in bytes (TCP, UDP, a serial line): their fields as people write them, a line for each, and where each lies. Runs without Node:
 * contracts, diagrams and the window share it.
 */

/** `uint32 no little "number of this record"`. */
export interface PacketField {
  type: string
  name: string
  /** `little` or `big`; empty: the one of the message, or a single byte that has none. */
  endian: string
  note: string
}

/** A field at its place. Texts, for what is not known in advance is a name: `4 + length`. */
export interface PlacedField extends PacketField {
  /** Bytes before it; `4.3` is bit 3 of byte 4. */
  offset: string
  size: string
  /** Fields of a type of its own stand further in. */
  depth: number
}

export interface PacketLayout {
  fields: PlacedField[]
  /** All bytes. */
  size: string
}

const ORDER = /^(?:(little|le|lsb)|(big|be|msb|network)|-|–|none)$/i
const TYPE = /^[A-Za-z_][\w.:]*(?:\[[^\]]*\])*$/

const orderOf = (word: string): string | null => {
  const found = ORDER.exec(word)
  return found && (found[1] ? 'little' : found[2] ? 'big' : '')
}

/** A field in one line: type, name, byte order (or `-`) and what it is, in quotes or not. null when it is none. */
export function readField(line: string): PacketField | null {
  const [, type = '', name = '', rest = ''] = /^\s*(?:[-*]\s+)?(\S+)\s+(\S+)\s*(.*?)\s*[;,]?\s*$/.exec(line.replace(/^(\s*(?:[-*]\s+)?)unsigned\s+(?=\w)/, '$1u')) ?? []
  if (!TYPE.test(type) || !name) return null
  // `uint8 data[16]` is written like that in C.
  const [, plain = name, count = ''] = /^(.*?)((?:\[[^\]]*\])+)[;,]?$/.exec(name) ?? []
  const words = rest.split(/\s+/)
  const order = orderOf(words[0] ?? '')
  const after = order === null ? rest : words.slice(/^endian$/i.test(words[1] ?? '') ? 2 : 1).join(' ')
  const note = after.replace(/^(?:\/\/|\/\*|#)\s*|\s*\*\/$/g, '').replace(/^(["'“])(.*)["'”]$/, '$2').trim()
  return { type: type + count, name: plain.replace(/[;,]$/, ''), endian: (order ?? '').replace(/-?endian$/, ''), note }
}

export const fieldText = ({ type, name, endian, note }: PacketField): string => [type, name, endian || '-', note && `"${note}"`].filter(Boolean).join(' ')
export const fieldsToText = (fields: readonly PacketField[]): string => fields.map(fieldText).join('\n')
export const textToFields = (text: string): PacketField[] => text.split('\n').flatMap((line) => readField(line.replace(/\b(little|big)[ -]endian\b/i, '$1')) ?? [])

const BITS: Record<string, number> = { bool: 8, boolean: 8, char: 8, uchar: 8, byte: 8, octet: 8, short: 16, ushort: 16, half: 16, float: 32, single: 32, real: 32, double: 64, bit: 1, bits: 1, ipv4: 32, mac: 48, ipv6: 128, uuid: 128 }

/** Bits of one value of a type; null when it is not known. */
export function bitsOf(type: string): number | null {
  const [, base = '', part] = /^([A-Za-z_]\w*)(?::(\d+))?$/.exec(type) ?? []
  // `uint8:3`: three bits of it.
  if (part) return Number(part)
  const known = BITS[base.toLowerCase()]
  if (known) return known
  const [, wide] = /^(?:u?int|[uisf]|float|word|bits?)(\d+)(?:_t)?$/i.exec(base) ?? []
  return wide ? Number(wide) : null
}

/** So many bits, and beside them parts whose length only the message says. */
interface Extent {
  bits: number
  open: string[]
}

const add = (a: Extent, b: Extent): Extent => ({ bits: a.bits + b.bits, open: [...a.open, ...b.open] })

/** Of a given length they have a byte for each character. */
const TEXT = /^(?:string|str|bytes|text|cstring|blob|payload)$/i
const NESTED = 8

/** Where the fields of a message lie; `types`: those the file defines itself. */
export function layoutOf(fields: readonly PacketField[], types: ReadonlyMap<string, readonly PacketField[]> = new Map(), order = ''): PacketLayout {
  const placed: PlacedField[] = []
  let at: Extent = { bits: 0, open: [] }
  const text = ({ bits, open }: Extent): string => {
    const [bytes, rest] = [Math.floor(bits / 8), bits % 8]
    const known = rest ? `${bytes}.${rest}` : String(bytes)
    return open.length ? [...(bits ? [known] : []), ...open].join(' + ') : known
  }
  const sizeText = ({ bits, open }: Extent): string => (bits % 8 && !open.length ? `${bits} bit` : text({ bits, open }))
  const sizeOf = (type: string, depth: number): Extent => {
    const [, one = type, counts = ''] = /^([^[]+)(.*)$/.exec(type) ?? []
    const own = types.get(one)
    const bits = counts && TEXT.test(one) ? 8 : bitsOf(one)
    const single = own && depth < NESTED ? own.reduce<Extent>((sum, field) => add(sum, sizeOf(field.type, depth + 1)), { bits: 0, open: [] }) : { bits: bits ?? 0, open: bits === null ? ['?'] : [] }
    return [...counts.matchAll(/\[([^\]]*)\]/g)].reduce<Extent>((size, [, count = '']) => {
      const times = count.trim()
      if (/^\d+$/.test(times)) return { bits: size.bits * Number(times), open: Number(times) ? size.open.map((part) => (times === '1' ? part : `${times} × ${part}`)) : [] }
      const bytes = size.bits / 8
      return { bits: 0, open: [size.open.length ? '?' : bytes === 1 ? times || '?' : `${bytes} × ${times || '?'}`] }
    }, single)
  }
  const place = (list: readonly PacketField[], depth: number): void => {
    for (const field of list) {
      const size = sizeOf(field.type, depth)
      const own = types.get(field.type)
      const hasOrder = /^(?!bool|char|byte|octet|mac|uuid|ipv)/i.test(field.type) && (bitsOf(field.type.replace(/\[.*$/, '')) ?? 0) > 8
      placed.push({ ...field, endian: field.endian || (hasOrder ? order : ''), offset: text(at), size: sizeText(size), depth })
      if (own && depth < NESTED) place(own, depth + 1)
      else at = add(at, size)
    }
  }
  place(fields, 0)
  return { fields: placed, size: text(at) }
}
