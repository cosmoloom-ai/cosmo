import { decodeEntities } from '../../util/entities'
import { Slices } from '../../util/slices'

export interface Element {
  tag: string
  attributes: Map<string, string>
  /** The `<parameter name value>` elements in it. */
  params: Map<string, string>
  text: string
}

const PIECE =
  /<!--[^]*?(?:-->|$)|<!\[CDATA\[([^]*?)(?:\]\]>|$)|<\?[^]*?(?:\?>|$)|<!DOCTYPE[^>]*>|<(\/?)([A-Za-z_][\w:.-]*)([^"'<>]*(?:(?:"[^"]*"|'[^']*')[^"'<>]*)*)>|([^<]+)|</g
const ATTRIBUTE = /(?<![\w:.-])([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const MAX_DEPTH = 128

/** Hands each element to `use` when it closes; false when some were not closed, or closed twice (a partial paste). */
export async function readXml(text: string, use: (element: Element) => void): Promise<boolean> {
  const open: Element[] = []
  const slices = new Slices()
  let balanced = true

  const close = (element: Element): void => {
    const name = element.tag === 'parameter' ? element.attributes.get('name') : undefined
    if (name === undefined) use(element)
    else open.at(-1)?.params.set(name, (element.attributes.get('value') ?? element.text).trim())
  }

  let n = 0
  for (const [, data, slash, tag, attributes = '', plain] of text.matchAll(PIECE)) {
    if (++n % 256 === 0 && slices.over()) await slices.pause()
    const parent = open.at(-1)
    if (!tag) {
      if (parent) parent.text += data ?? decodeEntities(plain ?? '')
    } else if (slash) {
      const at = open.findLastIndex((e) => e.tag === tag)
      if (at !== open.length - 1 || at < 0) balanced = false
      while (at >= 0 && open.length > at) close(open.pop()!)
    } else {
      const element: Element = { tag, attributes: new Map(), params: new Map(), text: '' }
      for (const [, name, double, single] of attributes.matchAll(ATTRIBUTE)) element.attributes.set(name!, decodeEntities(double ?? single ?? ''))
      if (attributes.endsWith('/') || open.length >= MAX_DEPTH) close(element)
      else open.push(element)
    }
  }
  if (open.length) balanced = false
  while (open.length) close(open.pop()!)
  return balanced
}
