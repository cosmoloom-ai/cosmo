/**
 * A scene as a standalone SVG document (also the source of the PNG export). Colours come from a palette; the caller resolves the icons,
 * whose markup is placed inside, so nothing outside the file is referenced.
 */

import { Rect } from './geometry'
import type { Icon, Ink, Paint, Prim, Scene, Shape, Weight } from './scene/types'

/** Colours of the theme tokens. */
export interface Palette {
  colors: Readonly<Record<Ink, string>>
  background: string | null
  dark: boolean
}

/** Colours for things of one kind beside each other. They hold for every theme: each step was checked against its ground and its neighbours. */
export const SERIES_COLORS = {
  light: { s1: '#257de0', s2: '#f47230', s3: '#00b894', s4: '#f2a600', s5: '#ee7fac', s6: '#008a17', s7: '#6a4ce2', s8: '#ec4647' },
  dark: { s1: '#338ced', s2: '#e76624', s3: '#00a888', s4: '#d28e05', s5: '#e24d8b', s6: '#0aac23', s7: '#9887ef', s8: '#eb6263' },
} as const

const LIGHT: Palette = {
  colors: {
    fg: '#111111',
    fg2: '#524f4c',
    fg3: '#6d6863',
    fg4: '#a19e9a',
    bg: '#ffffff',
    card: '#ffffff',
    sunk: '#f3f2ef',
    line: '#e7e5e2',
    line_strong: '#d9d6d1',
    accent: '#bb4000',
    accent_text: '#a43800',
    ok: '#2e8b4e',
    warn: '#c2620a',
    danger: '#c42b36',
    blue: '#2f7fd1',
    orange: '#b44d27',
    violet: '#6d5bd0',
    rose: '#c2457a',
    edge: '#827d77',
    note: '#d99a0a',
    ...SERIES_COLORS.light,
  },
  background: '#ffffff',
  dark: false,
}

const DARK: Palette = {
  colors: {
    fg: '#f7f4ed',
    fg2: '#bdbbb7',
    fg3: '#989693',
    fg4: '#696865',
    bg: '#141414',
    card: '#1b1b1b',
    sunk: '#101010',
    line: '#292929',
    line_strong: '#383838',
    accent: '#ff621c',
    accent_text: '#ff894f',
    ok: '#4cb36b',
    warn: '#f0a33a',
    danger: '#f06b6b',
    blue: '#6fb3ff',
    orange: '#e58a5c',
    violet: '#a596f0',
    rose: '#e57aa6',
    edge: '#989693',
    note: '#f0b44a',
    ...SERIES_COLORS.dark,
  },
  background: '#141414',
  dark: true,
}

export const Palette = { light: (): Palette => LIGHT, dark: (): Palette => DARK }

/** Most pixels of an exported picture: beyond that a drawing takes a gigabyte of memory. */
const MAX_PIXELS = 64_000_000

/** The scale to draw a picture at: `wanted`, or less when it would have too many pixels. */
export const pngScale = (w: number, h: number, wanted: number): number => Math.min(wanted, Math.sqrt(MAX_PIXELS / Math.max(1, w * h)))

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }

/** Text for XML: escaped, and without the characters XML does not allow (a label pasted from a terminal), which would break the file. */
const esc = (s: string): string =>
  s
    .toWellFormed()
    // eslint-disable-next-line no-control-regex
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f\ufffe\uffff]/g, '')
    .replace(/[&<>"]/g, (c) => ENTITIES[c]!)

const num = (v: number): string => String(Math.round(v * 100) / 100)

type Attributes = Record<string, string | number | null | false>

function element(name: string, attributes: Attributes, content = ''): string {
  let out = `<${name}`
  for (const key in attributes) {
    const value = attributes[key]
    if (value !== null && value !== false && value !== undefined) out += ` ${key}="${typeof value === 'number' ? num(value) : esc(value)}"`
  }
  return content ? `${out}>${content}</${name}>` : `${out}/>`
}

const frame = (r: Rect): Attributes => ({ x: r.x, y: r.y, width: r.w, height: r.h })

const opacity = (paint: Paint): number | null => (paint.alpha < 1 ? paint.alpha : null)

const shapeAttributes = (p: Palette, { fill, stroke }: Shape): Attributes => ({
  fill: fill ? p.colors[fill.ink] : 'none',
  'fill-opacity': fill && opacity(fill),
  ...(stroke && {
    stroke: p.colors[stroke.paint.ink],
    'stroke-width': stroke.width,
    'stroke-opacity': opacity(stroke.paint),
    'stroke-dasharray': stroke.dash && stroke.dash.join(' '),
    'stroke-linejoin': 'round',
    'stroke-linecap': 'round',
  }),
})

const FONTS = 'Geist, system-ui, Segoe UI, Helvetica, Arial, sans-serif'
const MONO_FONTS = 'JetBrains Mono, Consolas, monospace'
const WEIGHTS: Record<Weight, number> = { normal: 400, medium: 500, bold: 600 }
const ANCHORS = { left: ['start', 0], center: ['middle', 0.5], right: ['end', 1] } as const

/**
 * The scene as SVG with its size. `only` cuts out a part. `iconSvg` returns an icon's markup (a whole, clean `<svg>` document) or a picture
 * as a `data:` URL; `color` is the one the icon is drawn in.
 */
export function toSvg(
  scene: Scene,
  palette: Palette,
  title: string,
  only: Rect | null,
  iconSvg: (icon: Icon, color: string) => string | null,
): { svg: string; w: number; h: number } {
  const area = Rect.inflate(only ?? scene.extent, 24)
  const w = Math.ceil(area.w)
  const h = Math.ceil(area.h)
  let icons = 0

  const draw = (item: Prim): string => {
    switch (item.kind) {
      case 'rect':
        return element('rect', { ...frame(item.r), rx: item.radius, ...shapeAttributes(palette, item) })
      case 'ellipse': {
        const c = Rect.center(item.r)
        return element('ellipse', { cx: c.x, cy: c.y, rx: item.r.w / 2, ry: item.r.h / 2, ...shapeAttributes(palette, item) })
      }
      case 'path':
        return element('path', { d: item.d, ...shapeAttributes(palette, item) })
      case 'text': {
        const [anchor, along] = ANCHORS[item.align]
        const attributes: Attributes = {
          x: item.x + item.w * along,
          y: item.y + item.size * 1.1,
          'font-size': item.size,
          'font-weight': WEIGHTS[item.weight],
          'text-anchor': anchor,
          fill: palette.colors[item.paint.ink],
          'fill-opacity': opacity(item.paint),
          'font-family': item.mono && MONO_FONTS,
          'font-style': item.italic && 'italic',
          // code and names keep their spaces
          'xml:space': /^\s|\s\s|\s$/.test(item.text) && 'preserve',
        }
        return element('text', attributes, esc(item.text))
      }
      case 'icon': {
        const markup = iconSvg(item.icon, palette.colors[item.paint.ink])
        if (!markup) return ''
        return markup.startsWith('data:') ? element('image', { ...frame(item.r), href: markup }) : nest(markup, item.r, `i${icons++}-`)
      }
    }
  }

  const view = `${num(area.x)} ${num(area.y)} ${w} ${h}`
  const root = `xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" font-family="${FONTS}"`
  const head = `<svg ${root} width="${w}" height="${h}" viewBox="${view}">`
  const background = palette.background ? [element('rect', { ...frame({ ...area, w, h }), fill: palette.background })] : []
  const svg = [head, element('title', {}, esc(title)), ...background, ...scene.items.map(draw).filter(Boolean), '</svg>', ''].join('\n')
  return { svg, w, h }
}

/** The root's own place and look give way to the ones it gets here. */
const DROPPED = new Set(['x', 'y', 'width', 'height', 'class', 'style', 'id'])

/** An SVG document placed into `r`. `prefix` keeps its ids and classes apart from those of the other icons in the file. */
function nest(markup: string, r: Rect, prefix: string): string {
  const [, attributes, content] = /<svg\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*)<\/svg>\s*$/.exec(scoped(markup, prefix)) ?? []
  if (attributes === undefined) return ''
  let own = ''
  for (const [, name, value] of attributes.matchAll(/([\w:-]+)\s*=\s*("[^"]*"|'[^']*')/g)) if (!DROPPED.has(name!) && name !== 'xmlns') own += ` ${name}=${value}`
  if (!/\sviewBox=/.test(own)) own += ' viewBox="0 0 24 24"'
  return `<svg x="${num(r.x)}" y="${num(r.y)}" width="${num(r.w)}" height="${num(r.h)}"${own}>${content}</svg>`
}

/** Prefixes every id and class of the document, and what refers to them. */
function scoped(markup: string, prefix: string): string {
  const classes = (names: string): string => names.trim().split(/\s+/).map((n) => prefix + n).join(' ')
  const selectors = (css: string): string => css.replace(/([.#])(?=[A-Za-z_][\w-]*[^{}]*\{)/g, `$1${prefix}`)
  return markup
    .replace(/(\sid\s*=\s*["'])/g, `$1${prefix}`)
    .replace(/(url\(\s*["']?#|(?:xlink:)?href\s*=\s*["']#)/g, `$1${prefix}`)
    .replace(/(\sclass\s*=\s*)(["'])([^"']*)\2/g, (_, start: string, quote: string, names: string) => start + quote + classes(names) + quote)
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/g, (_, open: string, css: string, close: string) => open + selectors(css) + close)
}
