import { Slices } from '../../util/slices'
import { Diagram, type Edge, type ModelInfo, type Node } from '../model'
import { Ids } from './ids'
import type { Draft } from './types'

type Source = 'torchinfo' | 'torchsummary' | 'Keras model.summary()'

interface Row {
  label: string
  /** The class of the layer, `Conv2d`. */
  type: string
  /** How far in it stands; what follows deeper is inside it. */
  depth: number
  shape: string | null
  /** null when the text does not say. */
  params: number | null
  /** Names of the layers it takes its input from. */
  inputs: string[]
}

/**
 * The summary of a model as torchinfo, torchsummary or Keras print it → its layers with output shapes and parameter counts; null without
 * any. Nested modules of torchinfo become frames. Edges follow the "Connected to" column of Keras, else the layers in order.
 */
export async function parseModelSummary(text: string): Promise<Draft | null> {
  const source = sourceOf(text)
  if (!source) return null
  const { rows, outputShape } = await readRows(text, source)
  if (!rows.length) return null

  const ids = new Ids()
  const nodes = drawRows(rows, ids)
  const layers = rows.flatMap((row, i) => (nodes[i]!.type === 'layer' ? [{ row, id: nodes[i]!.id }] : []))
  const input = layers.find((l) => /^input(layer)?$/i.test(l.row.type))
  const model: ModelInfo = {
    tech: source.startsWith('Keras') ? 'Keras' : 'PyTorch',
    inputShape: input?.row.shape ?? null,
    outputShape: outputShape ?? layers.at(-1)?.row.shape ?? null,
    totalParams: countOf(/Total params:\s*([\d,]+)/i.exec(text)?.[1]),
    trainableParams: countOf(/(?<!Non-)Trainable params:\s*([\d,]+)/i.exec(text)?.[1]),
    ...flopsOf(text),
    source: 'summary',
  }
  const edges = connect(layers, ids)
  return {
    diagram: { ...Diagram.default(), kind: 'nn-architecture', nodes, edges, model, meta: { generatedBy: 'cosmo-editor' } },
    name: source,
    items: layers.length,
    links: edges.length,
    omitted: 0,
    warnings: [],
  }
}

function sourceOf(text: string): Source | null {
  if (/┃\s*Layer \(type|\(None\b|^[ \t]*Model: "/m.test(text)) return 'Keras model.summary()'
  if (/Layer \(type:depth-idx\)|[├└]─/.test(text)) return 'torchinfo'
  if (!text.includes('Layer (type')) return null
  return text.includes('[-1,') ? 'torchsummary' : 'Keras model.summary()'
}

// ---- rows --------------------------------------------------------------------

const COLUMNS = /Input Shape|Output Shape|Kernel Shape|Param #/g
/** Where the name of a layer ends and its values start: a wide gap, a `--` or a shape. */
const VALUES = /\s\s|\s--(?=\s|$)|\s(?:\[|\((?=None|\?|-?\d+,|\)))/
const VALUE = /\[(?:[^[\]]|\[[^[\]]*\])*\]|\((?:[^()]|\([^()]*\))*\)|\S+/g
const CONNECTION = /([A-Za-z_][\w./-]*)\[\d+\]\[\d+\]/g

async function readRows(text: string, source: Source): Promise<{ rows: Row[]; outputShape: string | null }> {
  const lines = text.split(/\r?\n/)
  const header = lines.findIndex((l) => l.includes('Layer (type'))
  const columns = lines[header]?.match(COLUMNS) ?? ['Output Shape', 'Param #']
  const boxed = lines[header]?.includes('┃')
  const read = boxed ? new BoxedRows() : new AlignedRows(source, columns)
  const slices = new Slices()
  for (const line of lines.slice(header + 1)) {
    if (/^\s*Total params:/.test(line)) break
    // Rulers have no letters or digits.
    if (/[\p{L}\d]/u.test(line)) read.line(line.replaceAll('\t', '    '))
    if (slices.over()) await slices.pause()
  }
  return { rows: read.cells.map((cells) => rowOf(cells, source)), outputShape: read instanceof AlignedRows ? read.outputShape : null }
}

/** The cells of a row as text. */
interface Cells {
  name: string
  depth: number
  shape: string
  params: string
  connected: string
}

/** The table Keras 3 draws with lines. A row goes on in the next line when a cell is too narrow; only its first line counts parameters. */
class BoxedRows {
  readonly cells: Cells[] = []

  line(line: string): void {
    const [name, shape, params, connected = ''] = line.trim().split('│').slice(1, -1).map((c) => c.trim())
    if (name === undefined || shape === undefined || params === undefined) return
    const last = this.cells.at(-1)
    if (params || !last) this.cells.push({ name, depth: 0, shape, params, connected })
    else {
      last.name = `${last.name} ${name}`
      last.shape = `${last.shape} ${shape}`
      last.connected = `${last.connected} ${connected}`
    }
  }
}

/** Columns aligned with spaces: torchinfo, torchsummary, Keras 2. */
class AlignedRows {
  readonly cells: Cells[] = []
  outputShape: string | null = null

  constructor(
    private source: Source,
    private columns: readonly string[]
  ) {}

  line(line: string): void {
    const prefix = /^[\s│|├└─+`\\-]*/.exec(line)![0].length
    const body = line.slice(prefix)
    const end = VALUES.exec(body)?.index ?? body.length
    const name = body.slice(0, end)
    const values = body.slice(end).match(VALUE) ?? []
    const shape = values[this.columns.indexOf('Output Shape')] ?? ''
    const params = values[this.columns.indexOf('Param #')] ?? ''
    const last = this.cells.at(-1)
    if (this.source === 'torchinfo') {
      const [, depth] = /:\s*(\d+)-\d+$/.exec(name) ?? []
      // The first row, without a place in the tree, is the model itself.
      if (depth || prefix) this.cells.push({ name, depth: Number(depth ?? prefix), shape, params, connected: '' })
      else if (!last) this.outputShape ??= shapeOf(shape)
    } else if (/^[[(]/.test(shape) || params) this.cells.push({ name, depth: 0, shape, params, connected: values.join(' ') })
    else if (last) {
      // The end of a long class name or more connections, in a line of their own.
      if (last.name.includes('(') && !last.name.includes(')')) last.name += /^[\w.]*\)/.exec(body)?.[0] ?? ''
      last.connected += ` ${body}`
    }
  }
}

function rowOf({ name, depth, shape, params, connected }: Cells, source: Source): Row {
  const inputs = [...new Set(Array.from(connected.matchAll(CONNECTION), (m) => m[1]!))]
  return { ...namesOf(name, source), depth, shape: shapeOf(shape), params: params === '--' ? 0 : countOf(params), inputs }
}

/** torchinfo: `Conv2d (conv1): 1-1`; torchsummary: `Conv2d-1`; Keras: `conv1 (Conv2D)`. */
function namesOf(text: string, source: Source): { label: string; type: string } {
  const name = text.replace(/:\s*\d+(-\d+)?\s*$/, '').trim()
  if (source === 'torchsummary') {
    const type = name.replace(/-\d+$/, '')
    return { label: type, type }
  }
  const [, before, inside] = /^([^(]*[^(\s])\s*\(([\w.]+)\)?$/.exec(name) ?? []
  if (!before || !inside) return { label: name, type: name }
  return source === 'torchinfo' ? { label: inside, type: before } : { label: before, type: inside }
}

/** `[(None, 32)]` → `(None, 32)`; null for what is no shape (`--`, `multiple`). */
function shapeOf(text: string): string | null {
  const shape = text.replace(/\s+/g, ' ').trim()
  return /^[[(]/.test(shape) ? shape.replace(/^\[\s*(\([^()]*\))\s*\]$/, '$1') : null
}

/** `9,408`, or `(9,408)` for frozen layers. */
function countOf(text: string | undefined): number | null {
  const [, digits] = /^\(?([\d,]*\d[\d,]*)\)?$/.exec(text ?? '') ?? []
  return digits ? Number(digits.replaceAll(',', '')) : null
}

function flopsOf(text: string): Pick<ModelInfo, 'flops'> {
  const [, unit = '', count] = /Total mult-adds(?: \(([\w.]+)\))?:\s*(\d[\d.,]*)/i.exec(text) ?? []
  // Some versions print the name of the unit, `Units.GIGABYTES`.
  return count ? { flops: `${count} ${unit.replace(/^Units\.(?:NONE|(\w)\w*)$/, '$1')}MACs` } : {}
}

// ---- drawing -----------------------------------------------------------------

/** A node per row: a layer, or a frame around the rows deeper than it. */
function drawRows(rows: readonly Row[], ids: Ids): Node[] {
  const open: { depth: number; contains: string[] }[] = []
  return rows.map(({ label, type, depth, shape, params }, i) => {
    const id = ids.make(label)
    while (open.length && open.at(-1)!.depth >= depth) open.pop()
    open.at(-1)?.contains.push(id)
    if ((rows[i + 1]?.depth ?? 0) <= depth) return { id, type: 'layer', label, data: { layer: type, outShape: shape, paramCount: params } }
    const contains: string[] = []
    open.push({ depth, contains })
    return { id, type: 'block', label, data: { layer: type, contains } }
  })
}

function connect(layers: readonly { row: Row; id: string }[], ids: Ids): Edge[] {
  const edge = (source: string, target: string, type: string): Edge => ({ id: ids.make(`e-${source}-${target}`), source, target, type, data: {} })
  if (!layers.some((l) => l.row.inputs.length)) return layers.slice(1).map((layer, i) => edge(layers[i]!.id, layer.id, 'forward'))
  const byName = new Map(layers.map((l) => [l.row.label, l.id]))
  return layers.flatMap(({ row, id }, i) =>
    row.inputs.flatMap((name) => {
      const source = byName.get(name)
      if (!source || source === id) return []
      // What an addition takes from further up is a shortcut around the layers between.
      const skips = source !== layers[i - 1]?.id && /^add$/i.test(row.type)
      return [edge(source, id, skips ? 'skip' : 'forward')]
    })
  )
}
