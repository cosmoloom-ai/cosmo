/** Checks of pictures from outside. An SVG is rebuilt from the parts that only draw: whatever is not known here is left out. */

import { decodeEntities } from '../../util/entities'

const SVG_NS = 'http://www.w3.org/2000/svg'
const XLINK_NS = 'http://www.w3.org/1999/xlink'

/** Elements that only draw. Animations are missing: they could set a link that was checked before. */
const ELEMENTS = new Set([
  ...['svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'style', 'switch', 'image', 'marker', 'mask', 'pattern', 'clipPath', 'filter'],
  ...['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'linearGradient', 'radialGradient', 'stop'],
  ...['feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR'],
  ...['feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset', 'feTile', 'feTurbulence'],
])

const PICTURE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]*$/i

/** Comments, declarations, character data, closing tags, opening tags, text. */
const TOKEN =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([\w:.-]+)\s*>|<([A-Za-z_][\w:.-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>|[^<]+/y
const DOCTYPE = /<!DOCTYPE(?:[^[>]|\[[\s\S]*?\]\s*(?=>))*>/i
const ENTITY = /<!ENTITY\s+([\w.-]+)\s+(?:"([^"&<]{0,200})"|'([^'&<]{0,200})')\s*>/g
const ATTRIBUTE = /([^\s=/"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Styles that load nothing. Comments and backslashes go first: they can hide a word. */
const withoutLoads = (css: string): string =>
  css
    .replace(/\/\*[\s\S]*?\*\/|\\/g, '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/(?:url\((?!\s*["']?\s*#)|(?:-webkit-)?(?:image-set|cross-fade|src)\()[^)]*\)?/gi, 'none')

/** The value an attribute may keep; null when the attribute has to go. */
function attribute(name: string, value: string): string | null {
  if (/^on/i.test(name) || name === 'src') return null
  if (name === 'href' || name === 'xlink:href') return value.trim().startsWith('#') || PICTURE.test(value.trim()) ? value : null
  // the root gets its own namespaces; other prefixes belong to drawing programs
  if (name === 'xmlns' || (name.includes(':') && name !== 'xml:space')) return null
  return /[\\(@]/.test(value) ? withoutLoads(value) : value
}

/** An SVG document that only draws and loads nothing from elsewhere; null when the text is no (complete) SVG. */
export function sanitizeSvg(text: string): string | null {
  // drawing programs write their namespaces as entities (`xmlns="&ns_svg;"`)
  const entities = new Map<string, string>()
  const source = text.replace(/^\ufeff/, '').replace(DOCTYPE, (doctype) => {
    for (const [, name, double, single] of doctype.matchAll(ENTITY)) entities.set(name!, double ?? single ?? '')
    return ''
  })
  const decode = (raw: string): string =>
    decodeEntities(entities.size ? raw.replace(/&([\w.-]+);/g, (whole, name: string) => entities.get(name) ?? whole) : raw)

  let out = ''
  /** Elements around the present place; what is inside one that is not kept is not kept either. */
  const open: { name: string; kept: boolean }[] = []
  const token = new RegExp(TOKEN)
  while (token.lastIndex < source.length) {
    const m = token.exec(source)
    if (!m) return null
    const [whole, data, closed, opened, inner = ''] = m
    const parent = open.at(-1)
    if (closed) {
      if (open.pop()?.name !== closed) return null
      if (parent!.kept) out += `</${closed}>`
      if (!open.length) return source.slice(token.lastIndex).replace(/<!--[\s\S]*?-->/g, '').trim() ? null : out
    } else if (opened) {
      if (!parent && opened !== 'svg') return null
      const empty = /\/\s*$/.test(inner)
      const kept = (parent?.kept ?? true) && ELEMENTS.has(opened)
      if (kept) out += `<${opened}${parent ? '' : ` xmlns="${SVG_NS}" xmlns:xlink="${XLINK_NS}"`}${attributes(inner, decode)}${empty ? '/' : ''}>`
      if (!empty) open.push({ name: opened, kept })
      else if (!parent) return null
    } else if (/^<[?]|^<!--/.test(whole)) {
      continue
    } else if (parent?.kept) {
      const said = data ?? decode(whole)
      out += escape(parent.name === 'style' ? withoutLoads(said) : said)
    } else if (!parent && whole.trim()) return null
  }
  return null
}

function attributes(inner: string, decode: (raw: string) => string): string {
  const seen = new Set<string>()
  let out = ''
  for (const [, name, double, single] of inner.matchAll(ATTRIBUTE)) {
    const value = attribute(name!, decode(double ?? single ?? ''))
    if (value === null || seen.has(name!) || !/^[A-Za-z_][\w:.-]*$/.test(name!)) continue
    seen.add(name!)
    out += ` ${name}="${escape(value).replace(/"/g, '&quot;')}"`
  }
  return out
}

/** Width and height of an SVG from its `viewBox`, else its own size. */
export function svgSize(svg: string): [w: number, h: number] | null {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0]
  if (!root) return null
  const box = /\sviewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(root)
  const w = Number(box?.[1] ?? /\swidth\s*=\s*["']?([\d.]+)/.exec(root)?.[1])
  const h = Number(box?.[2] ?? /\sheight\s*=\s*["']?([\d.]+)/.exec(root)?.[1])
  return w > 0 && h > 0 ? [w, h] : null
}

const PNG_START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]

/** The size of a PNG; null when the bytes are none. */
export function pngSize(bytes: Uint8Array): [w: number, h: number] | null {
  if (bytes.length < 24 || PNG_START.some((b, i) => bytes[i] !== b)) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  return [view.getUint32(16), view.getUint32(20)]
}
