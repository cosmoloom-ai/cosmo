import type { Icon } from '../../../../core/diagrams/scene/types'

type Attributes = Record<string, string | number | undefined>
interface IconData {
  node: readonly [tag: string, attributes: Attributes][]
}

/** The Lucide icons drawings use, as data. */
const lucide = import.meta.glob<IconData>('../../../../../node_modules/lucide-react/dist/esm/icons/{activity,arrow-down-to-line,arrow-left-right,audio-waveform,battery-full,binary,book-check,bot,box,boxes,brain,bug,building-complex,cable,chart-column,circuit-board,clock,cloud,cog,combine,component,container,cpu,database,database-zap,dices,dumbbell,file,file-code,flask-conical,folder,funnel,gauge,globe,grid-3x3,hard-drive,key-round,layers,library,memory-stick,message-square-text,microchip,minus,monitor,network,notebook-pen,package,plug,radio-tower,repeat,rocket,rows-3,scan-eye,settings-2,shield,shield-check,shield-exclamation-point,shield-half,shrink,sliders-horizontal,smartphone,sparkles,square-function,table-2,tags,target,waypoints,workflow,zap}.mjs', { eager: true, import: '__iconData' })
/** Icons that have another name in this version of Lucide. */
const RENAMED: Record<string, string> = { 'building-2': 'building-complex', 'shield-alert': 'shield-exclamation-point' }
const lucideByName = new Map(Object.entries(lucide).map(([file, data]) => [file.split('/').at(-1)!.replace('.mjs', ''), data]))

/** Technology logos by slug; each is read when it is first drawn. */
const logos = import.meta.glob<string>('../../../../../resources/assets/tech/*.svg', { query: '?raw', import: 'default' })

const num = (v: string | number | undefined): number => Number(v ?? 0)

/** The path data of a Lucide shape. */
function pathOf([tag, a]: IconData['node'][number]): string {
  switch (tag) {
    case 'path':
      // Several become one path: a small `m` at its beginning means a place, and not a way from where the last one ended.
      return `M0 0${a.d}`
    case 'line':
      return `M${a.x1} ${a.y1}L${a.x2} ${a.y2}`
    case 'circle':
      return ellipsePath(num(a.cx), num(a.cy), num(a.r), num(a.r))
    case 'ellipse':
      return ellipsePath(num(a.cx), num(a.cy), num(a.rx), num(a.ry))
    case 'polyline':
    case 'polygon':
      return `M${String(a.points).trim()}${tag === 'polygon' ? 'Z' : ''}`
    case 'rect': {
      const [x, y, w, h] = [num(a.x), num(a.y), num(a.width), num(a.height)]
      const r = Math.min(num(a.rx ?? a.ry), w / 2, h / 2)
      return `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}z`
    }
    default:
      return ''
  }
}
const ellipsePath = (cx: number, cy: number, rx: number, ry: number): string => `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0z`

/** An icon as path data in a square of 24, stroked in the ink or filled in its own colour. */
export interface IconPath {
  d: string
  fill: boolean
}

const paths = new Map<string, IconPath | null>()
/** Logos that are being read: whoever painted without them paints again. */
const loading = new Map<string, Promise<void>>()

const keyOf = (icon: Exclude<Icon, { kind: 'file' }>): string => (icon.kind === 'lucide' ? icon.name : `tech ${icon.slug}`)

/** The path of an icon; `undefined` while its file is read, null when there is none. */
export function iconPath(icon: Exclude<Icon, { kind: 'file' }>): IconPath | null | undefined {
  const key = keyOf(icon)
  const known = paths.get(key)
  if (known !== undefined) return known
  if (icon.kind === 'lucide') {
    const data = lucideByName.get(RENAMED[icon.name] ?? icon.name)
    const made = data ? { d: data.node.map(pathOf).join(''), fill: false } : null
    paths.set(key, made)
    return made
  }
  void loadLogo(icon.slug)
  return undefined
}

function loadLogo(slug: string): Promise<void> {
  const key = `tech ${slug}`
  const running = loading.get(key)
  if (running) return running
  const read = logos[`../../../../../resources/assets/tech/${slug}.svg`]
  const work = (read ? read() : Promise.resolve('')).then((svg) => {
    const d = [...svg.matchAll(/<path\b[^>]*\sd="([^"]+)"/g)].map(([, data]) => data).join('')
    paths.set(key, d ? { d, fill: true } : null)
    loading.delete(key)
  })
  loading.set(key, work)
  return work
}

/** The pictures of vendor icons, by the file each came from. */
const files = new Map<string, HTMLImageElement>()
const urls = new Map<string, string>()

/** Makes the pictures of vendor icons known. */
export async function addPictures(pictures: Readonly<Record<string, string>>): Promise<void> {
  await Promise.all(Object.entries(pictures).filter(([file]) => !files.has(file)).map(async ([file, url]) => {
    const image = new Image()
    image.src = url
    await image.decode().then(() => files.set(file, image), () => null)
    urls.set(file, url)
  }))
}
export const pictureOf = (file: string): HTMLImageElement | null => files.get(file) ?? null
export const pictureUrl = (file: string): string | null => urls.get(file) ?? null

/** Settles when every icon of `icons` can be painted. */
export async function loadIcons(icons: Iterable<Icon>): Promise<void> {
  await Promise.all([...new Set([...icons].flatMap((icon) => (icon.kind === 'tech' ? icon.slug : [])))].map((slug) => (paths.has(`tech ${slug}`) ? null : loadLogo(slug))))
}
