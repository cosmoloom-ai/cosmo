import type { Body, Line } from './doc'
import { deref, entries, get, items, refName, scalar, strings, text } from './value'

/** Levels shown below a field, and rows of one schema. */
const MAX_DEPTH = 5
const MAX_LINES = 400

/** A short type: `string (uuid)`, `Order`, `Order[]`, `Cat | Dog`. */
export function typeText(v: unknown): string {
  const name = refName(v)
  if (name) return name
  for (const [key, joint] of [['oneOf', ' | '], ['anyOf', ' | '], ['allOf', ' & ']] as const) {
    const parts = items(get(v, key)).map(typeText).filter(Boolean)
    if (parts.length) return parts.join(joint)
  }
  const type = strings(get(v, 'type')).join(' | ') || (get(v, 'properties') ? 'object' : get(v, 'items') ? 'array' : '')
  if (/\barray\b/.test(type)) {
    const item = typeText(get(v, 'items'))
    return item ? type.replace('array', () => (/ [|&] /.test(item) ? `(${item})[]` : `${item}[]`)) : type
  }
  const format = text(v, 'format')
  return format ? `${type} (${format})`.trim() : type
}

/** What a row says besides the type: the first line of the description (`own` stands beside a reference), the values. */
function noteOf(v: unknown, own = ''): string {
  const values = items(get(v, 'enum')).map(scalar).join(' | ')
  const [pattern, example] = [text(v, 'pattern'), text(v, 'example')]
  return [(own || text(v, 'description')).split('\n')[0], values, pattern && `pattern ${pattern}`, example && `e.g. ${example}`].filter(Boolean).join(' · ')
}

/** The schemas of a document as lists of fields. A shared one is listed once and the list used wherever it is named. */
export class Schemas {
  private known = new Map<unknown, Line[]>()

  constructor(private root: unknown) {}

  /** The schema under `title`; the name of a shared one is added to it. */
  body(title: string, schema: unknown): Body {
    return { title: [title, refName(schema)].filter(Boolean).join(' · '), lines: this.lines(schema) }
  }

  /** One body for each media type of a request or a response. */
  bodies(content: unknown): Body[] {
    return entries(content).filter(([, media]) => get(media, 'schema') !== undefined).map(([type, media]) => this.body(type, get(media, 'schema')))
  }

  lines(schema: unknown): Line[] {
    const target = deref(this.root, schema)
    let lines = this.known.get(target)
    if (!lines) {
      this.known.set(target, (lines = []))
      this.fields(target, 0, [], lines)
    }
    if (lines.length || !typeText(schema)) return lines
    return [{ depth: 0, name: '', ty: typeText(schema), required: false, note: noteOf(target) }]
  }

  /** Adds the fields of a schema. One that holds itself (`within` are those around it) stops at its name. */
  private fields(schema: unknown, depth: number, within: unknown[], out: Line[]): void {
    const s = deref(this.root, schema)
    if (depth > MAX_DEPTH || within.includes(s)) return
    const around = [...within, s]
    const row = (name: string, v: unknown, required: boolean): void => {
      if (out.length >= MAX_LINES) return
      out.push({ depth, name, ty: typeText(v), required, note: noteOf(deref(this.root, v), text(v, 'description')) })
      this.fields(v, depth + 1, around, out)
    }
    for (const part of items(get(s, 'allOf'))) this.fields(part, depth, around, out)
    for (const key of ['oneOf', 'anyOf']) for (const choice of items(get(s, key))) row(`(${key})`, choice, false)
    const required = new Set(strings(get(s, 'required')))
    for (const [name, v] of entries(get(s, 'properties'))) row(name, v, required.has(name))
    if (get(s, 'items')) this.fields(get(s, 'items'), depth, around, out)
  }
}
