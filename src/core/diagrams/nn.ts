/** Model architecture diagrams (`nn-architecture`): layer families for the drawing, short parameter texts, parameter totals. */

import { parentMap, ancestors } from './graph'
import type { Diagram, ModelInfo, Node } from './model'
import type { Ink } from './scene/types'

interface Family {
  icon: string
  ink: Ink
  /** Layer types that belong to it. */
  types?: RegExp
}

/** Any of the names (patterns, apart by spaces), whole. */
const oneOf = (names: string): RegExp => new RegExp(`^(${names.trim().split(/\s+/).join('|')})$`, 'i')

/** The first family whose `types` match a layer's name wins. */
const FAMILIES: readonly Family[] = [
  { icon: 'arrow-down-to-line', ink: 'fg2', types: /^(input(layer)?|output|placeholder)$/i },
  { icon: 'scan-eye', ink: 'orange', types: /attention|^transformer(encoder|decoder)?(layer)?$|^mha$|^sdpa$/i },
  { icon: 'repeat', ink: 'orange', types: /^(bi)?(lstm|gru|rnn|simplernn|convlstm\d?d?)(cell)?$|^bidirectional$/i },
  { icon: 'binary', ink: 'warn', types: /embed|positional|^patch/i },
  { icon: 'sliders-horizontal', ink: 'violet', types: /.norm|^norm(?!aliz)/i },
  { icon: 'grid-3x3', ink: 'accent', types: /conv|^depthwise|^separable/i },
  { icon: 'shrink', ink: 'ok', types: /pool/i },
  {
    icon: 'dices',
    ink: 'violet',
    types: /^(dropout\d?d?|alphadropout|spatialdropout\d?d?|droppath|stochasticdepth|gaussiannoise|gaussiandropout|activityregularization)$/i,
  },
  {
    icon: 'zap',
    ink: 'ok',
    types: oneOf(`
      relu\\d? leakyrelu prelu elu selu celu gelu silu swish mish sigmoid hardsigmoid tanh hardtanh softmax logsoftmax softplus softsign
      activation hardswish glu threshold
    `),
  },
  { icon: 'combine', ink: 'fg2', types: /^(add|concat(enate)?|cat|multiply|mul|subtract|average|maximum|minimum|dot|stack|residual)$/i },
  {
    icon: 'rows-3',
    ink: 'violet',
    types: oneOf(`
      flatten unflatten reshape permute view squeeze unsqueeze transpose repeatvector cropping\\d?d? zeropadding\\d?d? identity lambda
      upsampl\\w* resizing rescaling normalization_?layer normalization
    `),
  },
  { icon: 'network', ink: 'blue', types: /^(linear|dense|bilinear|lazylinear|einsumdense|fc)$/i },
  {
    icon: 'funnel',
    ink: 'warn',
    types: oneOf(`
      columntransformer featureunion pipeline standardscaler minmaxscaler maxabsscaler robustscaler normalizer binarizer onehotencoder
      ordinalencoder labelencoder targetencoder simpleimputer knnimputer iterativeimputer polynomialfeatures splinetransformer
      functiontransformer kbinsdiscretizer powertransformer quantiletransformer pca truncatedsvd kernelpca nmf tfidfvectorizer
      countvectorizer hashingvectorizer tfidftransformer selectkbest selectfrommodel variancethreshold rfe rfecv smote
    `),
  },
  {
    icon: 'target',
    ink: 'accent',
    types: oneOf(`
      .*(regression|regressor|classifier).* (xgb|lgbm|catboost).* svc svr linearsvc nusvc kmeans dbscan lasso ridge elasticnet
      gaussiannb multinomialnb bernoullinb isolationforest gaussianmixture agglomerativeclustering
    `),
  },
]
const BLOCK: Family = { icon: 'layers', ink: 'accent' }
const CUSTOM: Family = { icon: 'box', ink: 'fg3' }

/** The type of a layer without its module (`nn.Conv2d` → `Conv2d`). */
export const layerType = (n: Node): string => n.data.layer?.trim().split('.').at(-1) ?? ''

/** The family a layer belongs to: its colour and icon. */
export function family(n: Node): Family {
  const type = layerType(n)
  return (type && FAMILIES.find((f) => f.types!.test(type))) || (n.type === 'block' ? BLOCK : CUSTOM)
}

const SHORT: Record<string, string> = {
  in_channels: 'in',
  in_features: 'in',
  input_dim: 'in',
  input_size: 'in',
  out_channels: 'out',
  out_features: 'out',
  output_dim: 'out',
  kernel_size: 'k',
  stride: 's',
  strides: 's',
  padding: 'p',
  dilation: 'd',
  num_features: 'n',
  normalized_shape: 'shape',
  num_embeddings: 'vocab',
  embedding_dim: 'dim',
  embed_dim: 'dim',
  hidden_size: 'hidden',
  num_layers: 'layers',
  num_heads: 'heads',
  key_dim: 'key',
  activation: 'act',
  pool_size: 'pool',
  rate: 'p',
}

function valueText(v: unknown): string {
  if (v === null) return '?'
  if (Array.isArray(v)) return `(${v.map(valueText).join(', ')})`
  return typeof v === 'object' ? JSON.stringify(v) : String(v)
}

/** `out=64 · k=3 · s=2`: the first `max` hyper-parameters of a layer as one short text. */
export function paramsText(params: Record<string, unknown> | null | undefined, max: number): string {
  const all = Object.entries(params ?? {})
  const shown = all.slice(0, max).map(([k, v]) => `${Object.hasOwn(SHORT, k) ? SHORT[k] : k}=${valueText(v)}`)
  if (all.length > max) shown.push(`+${all.length - max}`)
  return shown.join(' · ')
}

/** 9408 → `9.41K`, 11689512 → `11.7M`. */
export function formatCount(n: number): string {
  for (const [unit, size] of [['B', 1e9], ['M', 1e6], ['K', 1e3]] as const) {
    // 999,950 is a million, not "1000K"
    if (Math.abs(n) < size * 0.9995) continue
    const v = n / size
    return `${Number(v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2))}${unit}`
  }
  return String(n)
}

/** `×3`, `×N`; null when a block is not repeated. */
export function repeatText(repeat: unknown): string | null {
  if (repeat == null || repeat === '' || repeat === 1) return null
  return `×${typeof repeat === 'object' ? JSON.stringify(repeat) : String(repeat)}`
}

/** `key = value` per line. */
export const paramsToLines = (params: Record<string, unknown> | null | undefined): string =>
  Object.entries(params ?? {})
    .map(([k, v]) => `${k} = ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join('\n')

export function linesToParams(text: string): Record<string, unknown> | null {
  const out: Record<string, unknown> = {}
  for (const line of text.split('\n')) {
    const [, key, value] = /^\s*([^=:]*[^=:\s])\s*[=:](.*)$/.exec(line) ?? []
    if (key) out[key] = scalar(value!)
  }
  return Object.keys(out).length ? out : null
}

/** A written value as JSON: `64`, `true`, `null`, `[3, 3]`; anything else is text, without its quotes. */
function scalar(written: string): unknown {
  const s = written.trim().replace(/,$/, '')
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return Number(s)
  if (/^(true|false)$/i.test(s)) return s.toLowerCase() === 'true'
  if (/^(null|none)$/i.test(s)) return null
  if (/^(\[.*\]|\{.*\})$/.test(s)) {
    try {
      return JSON.parse(s) as unknown
    } catch {
      return s
    }
  }
  return /^(["']).*\1$/.test(s) && s.length > 1 ? s.slice(1, -1) : s
}

/** `1,234,567` / `1.2M` → a whole number; null when it is none. */
export function parseCount(text: string): number | null {
  const [, digits, unit = ''] = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([kmb]?)$/i.exec(text.replace(/[\s,_]/g, '')) ?? []
  if (!digits) return null
  return Math.round(Number(digits) * { '': 1, k: 1e3, m: 1e6, b: 1e9 }[unit.toLowerCase() as '' | 'k' | 'm' | 'b'])
}

export interface ParamSum {
  total: number
  /** Layers whose count is not known. */
  unknown: number
  layers: number
  /** Layers that say something about their count. */
  written: number
}

/** How often a block stands for itself; null when it is a name (`N`). */
function repeats(block: Node): number | null {
  const { repeat } = block.data
  if (repeat == null) return 1
  const n = Number(repeat)
  return Number.isInteger(n) && n >= 1 ? n : null
}

/** Parameters of the drawn layers, times the repeats of the blocks around them. */
export function sumParams(d: Diagram): ParamSum {
  const byId = new Map(d.nodes.map((n) => [n.id, n]))
  const parents = parentMap(d)
  const frames = new Set(parents.values())
  const sum: ParamSum = { total: 0, unknown: 0, layers: 0, written: 0 }
  for (const n of d.nodes) {
    if ((n.type !== 'layer' && n.type !== 'block') || frames.has(n.id)) continue
    const count = n.data.paramCount
    const around = [n, ...ancestors(parents, n.id).map((id) => byId.get(id)!)].filter((b) => b.type === 'block')
    const times = around.reduce<number | null>((all, b) => {
      const r = repeats(b)
      return all === null || r === null ? null : all * r
    }, 1)
    sum.layers++
    if (count !== undefined) sum.written++
    if (count == null || times === null) sum.unknown++
    else sum.total += count * times
  }
  return sum
}

export interface ModelView {
  model: ModelInfo
  sum: ParamSum
  /** The stated total is not what the layers add up to. */
  mismatch: boolean
  /** Parameters are mentioned at all. */
  counted: boolean
}

/** The model summary to show: the file's `model` with the sum of the drawn layers. */
export function modelView(d: Diagram): ModelView {
  const model = d.model ?? {}
  const sum = sumParams(d)
  const total = model.totalParams
  return {
    model,
    sum,
    mismatch: total != null && sum.layers > 0 && sum.unknown === 0 && sum.total !== total,
    counted: total !== undefined || sum.written > 0,
  }
}
