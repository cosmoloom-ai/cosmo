import extFont from '../../../../resources/assets/fonts/Geist-latin-ext-normal.woff2?url'
import font from '../../../../resources/assets/fonts/Geist-latin-normal.woff2?url'
import mono from '../../../../resources/assets/fonts/JetBrainsMono-400.ttf?url'
import { Rect } from '../../../core/diagrams/geometry'
import { membersOf } from '../../../core/diagrams/graph'
import { toMermaid } from '../../../core/diagrams/mermaid'
import type { Diagram } from '../../../core/diagrams/model'
import type { Icon, Prim } from '../../../core/diagrams/scene/types'
import { pngScale, toSvg } from '../../../core/diagrams/svg'
import { toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import type { Board } from './editor/board'
import { around } from './engine/drawn'
import { iconPath, loadIcons, pictureUrl } from './paint/icons'
import { logoColor, type Look, paletteOf } from './paint/look'
import { paint } from './paint/paint'
import { iconsOf } from './paint/picture'

export type ExportAs = 'png' | 'svg' | 'mermaid'
const MARGIN = 24
const PNG_SCALE = 2

/** What is written into a file: the whole drawing, or the part of it around the selection. */
interface Picture {
  items: Prim[]
  area: Rect
}

function pictureOf(board: Board, onlySelection: boolean): Picture | null {
  const { shown, editor } = board
  if (!shown) return null
  const { doc } = editor.state
  if (!doc || !onlySelection) return { items: shown.parts.flatMap((part) => part.items as Prim[]), area: shown.extent }
  const { nodes, edges } = chosen(doc, editor.state)
  const area = board.areaOf([...nodes], [...edges])
  // A sequence is drawn as a whole.
  const items = shown.parts.filter(({ what, of }) => what === 'all' || nodes.has(of) || edges.has(of)).flatMap((part) => part.items as Prim[])
  return area && { items, area }
}

/** What belongs to a selection: with a frame all that is in it, and the lines between two of its boxes. */
function chosen(doc: Diagram, { nodes: ids, edges: lines }: { nodes: readonly string[]; edges: readonly string[] }): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set(ids.flatMap((id) => [id, ...membersOf(doc, id)]))
  const picked = new Set(lines)
  return { nodes, edges: new Set(doc.edges.filter((e) => picked.has(e.id) || (nodes.has(e.source) && nodes.has(e.target))).map(({ id }) => id)) }
}

async function pngOf({ items, area: drawn }: Picture, look: Look): Promise<Uint8Array> {
  await loadIcons(iconsOf(items))
  const area = Rect.inflate(drawn, MARGIN)
  const scale = pngScale(area.w, area.h, PNG_SCALE)
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(area.w * scale)), Math.max(1, Math.round(area.h * scale)))
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = look.colors.bg
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.setTransform(scale, 0, 0, scale, -area.x * scale, -area.y * scale)
  paint(ctx, items, look, scale)
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
}

/** By `XMLHttpRequest`: a window opened from a file may not `fetch` one. */
const read = (url: string): Promise<ArrayBuffer> => new Promise((resolve, reject) => {
  const request = new XMLHttpRequest()
  request.open('GET', url)
  request.responseType = 'arraybuffer'
  request.onload = () => resolve(request.response as ArrayBuffer)
  request.onerror = () => reject(new Error(url))
  request.send()
})

const dataUrl = (bytes: ArrayBuffer, type: string): Promise<string> => new Promise((resolve) => {
  const reader = new FileReader()
  reader.onload = () => resolve(reader.result as string)
  reader.readAsDataURL(new Blob([bytes], { type }))
})

/** The fonts a drawing uses, in the file itself, so that it looks the same everywhere. */
async function fontsOf(items: readonly Prim[]): Promise<string> {
  const texts = items.filter((item) => item.kind === 'text')
  const faces = [
    { family: 'Geist', url: font, type: 'font/woff2', range: 'U+0000-00FF,U+0131,U+0152-0153,U+2000-206F,U+20AC,U+2122,U+2190-2193,U+2212', used: texts.some(({ mono: isMono }) => !isMono) },
    { family: 'Geist', url: extFont, type: 'font/woff2', range: 'U+0100-0130,U+0132-0151,U+0154-024F,U+1E00-1EFF', used: texts.some(({ mono: isMono, text }) => !isMono && /[\u0100-\u024f\u1e00-\u1eff]/.test(text)) },
    { family: 'JetBrains Mono', url: mono, type: 'font/ttf', range: 'U+0000-FFFF', used: texts.some(({ mono: isMono }) => isMono) }
  ].filter(({ used }) => used)
  const rules = await Promise.all(faces.map(async ({ family, url, type, range }) => `@font-face{font-family:'${family}';font-weight:100 900;src:url(${await dataUrl(await read(url), type)});unicode-range:${range}}`))
  return `<style>${rules.join('')}</style>`
}

/** An icon as SVG for a file. */
function iconSvg(icon: Icon, color: string, look: Look): string | null {
  if (icon.kind === 'file') return pictureUrl(icon.path)
  const path = iconPath(icon)
  if (!path) return null
  const paint = icon.kind === 'tech' ? `fill="${logoColor(icon.color, look)}"` : `fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path ${paint} d="${path.d}"/></svg>`
}

async function svgOf({ items, area }: Picture, look: Look, doc: Diagram): Promise<string> {
  await loadIcons(iconsOf(items))
  const { svg } = toSvg({ items, parts: [], boxes: new Map(), routes: [], extent: area }, paletteOf(look), doc.title, null, (icon, color) => iconSvg(icon, color, look))
  return svg.replace(/(<svg\b[^>]*>)/, `$1${await fontsOf(items)}`)
}

/** Writes the drawing where the user wants it, as it is on the screen now. */
export async function exportDiagram(board: Board, look: Look, as: ExportAs, onlySelection: boolean): Promise<void> {
  const { doc } = board.editor.state
  if (!doc) return
  try {
    const picture = as === 'mermaid' ? null : pictureOf(board, onlySelection)
    const data = as === 'mermaid' ? toMermaid(partOf(board, doc, onlySelection)) : picture && (as === 'png' ? await pngOf(picture, look) : await svgOf(picture, look, doc))
    if (!data) return
    const file = await api.diagrams.exportFile(board.editor.ref.root, doc.title || 'diagram', as === 'mermaid' ? 'mmd' : as, data)
    if (file) toast({ title: t('diagrams.exported', { path: file.split(/[\\/]/).at(-1)! }), tone: 'ok', actions: [{ label: t('diagrams.show_file'), run: () => void api.diagrams.showFile(file) }] })
  } catch (error) {
    toast({ title: t('diagrams.export_failed'), detail: (error as Error).message, tone: 'err' })
  }
}

export async function copyMermaid(board: Board, onlySelection: boolean): Promise<void> {
  const { doc } = board.editor.state
  if (!doc) return
  await navigator.clipboard.writeText(toMermaid(partOf(board, doc, onlySelection)))
  toast({ title: t('diagrams.mermaid_copied'), tone: 'ok' })
}

function partOf({ editor }: Board, doc: Diagram, onlySelection: boolean): Diagram {
  if (!onlySelection) return doc
  const { nodes, edges } = chosen(doc, editor.state)
  // In words a line cannot be without its ends.
  return around(doc, nodes, edges)
}
