/** What can be written about a box, a line and a diagram, each as text. */

import { hwEdgeText, IFACES, linesToPins, linesToPorts, pinsToLines, portsToLines } from '../../../../core/diagrams/hw'
import { type Group, Kind } from '../../../../core/diagrams/kinds'
import { columnsToText, linesToList, membersToText, textToColumns, textToMembers } from '../../../../core/diagrams/members'
import { Diagram, type Edge, type EdgeData, type ModelInfo, type Node, type NodeData } from '../../../../core/diagrams/model'
import { formatCount, linesToParams, paramsToLines, parseCount } from '../../../../core/diagrams/nn'
import { symbolOf } from '../../../../core/diagrams/shapes'

export interface FieldOf<T> {
  /** `diagrams.f_<key>` is its label. */
  key: string
  read: (thing: T) => string
  /** Takes the text over; the text may be half written. */
  write: (thing: T, text: string) => void
  /** Several lines · code in several lines. */
  form?: 'lines' | 'code'
  /** Seldom needed: shown under More. */
  isExtra?: boolean
}

/** Not known, written as such: the file says null, and nobody guesses. */
const UNKNOWN = '?'

type Name<T> = keyof T & string

/** A text in `data`. `fact`: a question mark says that it is not known. */
function text<D extends object>(key: string, name: Name<D>, options: { fact?: boolean; form?: 'lines'; isExtra?: boolean } = {}): FieldOf<{ data: D }> {
  const { fact, ...look } = options
  return {
    key, ...look,
    read: ({ data }) => (fact && data[name] === null ? UNKNOWN : data[name] === undefined || data[name] === null ? '' : String(data[name])),
    write: ({ data }, value) => {
      if (fact && value.trim() === UNKNOWN) Object.assign(data, { [name]: null })
      else if (value.trim()) Object.assign(data, { [name]: value })
      else delete data[name]
    }
  }
}

/** A list in `data`, one per line. */
function list(key: string, name: Name<NodeData>, options: { form?: 'lines' | 'code'; isExtra?: boolean } = {}): FieldOf<Node> {
  return shaped(key, { form: 'lines', ...options }, (data) => ((data[name] as string[] | null | undefined) ?? []).join('\n'), (data, value) => {
    const items = linesToList(value)
    if (items) Object.assign(data, { [name]: items })
    else delete data[name]
  })
}

/** A number in `data`; what is no number is not taken over. */
function number<D extends object>(key: string, name: Name<D>, options: { fact?: boolean } = {}): FieldOf<{ data: D }> {
  return {
    key,
    read: text<D>(key, name, options).read,
    write: ({ data }, value) => {
      const typed = value.trim().replace(',', '.')
      if (!typed) delete data[name]
      else if (options.fact && typed === UNKNOWN) Object.assign(data, { [name]: null })
      else if (Number.isFinite(Number(typed))) Object.assign(data, { [name]: Number(typed) })
    }
  }
}

/** Something in `data` with a notation of its own. */
const shaped = (key: string, look: { form?: 'lines' | 'code'; isExtra?: boolean }, read: (data: NodeData) => string, write: (data: NodeData, value: string) => void): FieldOf<Node> =>
  ({ key, ...look, read: ({ data }) => read(data), write: ({ data }, value) => write(data, value) })

const n = (key: string, name: Name<NodeData>, options?: Parameters<typeof text>[2]): FieldOf<Node> => text<NodeData>(key, name, options)
const e = (key: string, name: Name<EdgeData>, options?: Parameters<typeof text>[2]): FieldOf<Edge> => text<EdgeData>(key, name, options)

const LABEL: FieldOf<Node> = { key: 'label', read: ({ label }) => label, write: (node, value) => void (node.label = value) }
const DESCRIPTION: FieldOf<Node> = { key: 'description', form: 'lines', read: ({ description }) => description ?? '', write: (node, value) => void (node.description = value.trim() ? value : null) }
const TECHNOLOGY = n('technology', 'technology')
const STEREOTYPE = n('stereotype', 'stereotype')
const NUMBER = n('number', 'number')
const ELEMENTS = list('elements', 'elements')
const LAYER = [
  n('layer', 'layer'),
  shaped('params', { form: 'code' }, ({ params }) => paramsToLines(params), (data, value) => { data.params = linesToParams(value) ?? undefined }),
  n('out_shape', 'outShape', { fact: true }),
  shaped('param_count', {}, ({ paramCount }) => (paramCount === null ? UNKNOWN : paramCount === undefined ? '' : formatCount(paramCount)), (data, value) => {
    if (value.trim() === UNKNOWN) data.paramCount = null
    else data.paramCount = parseCount(value) ?? undefined
  }),
  shaped('repeat', {}, ({ repeat }) => (repeat === undefined || repeat === null ? '' : typeof repeat === 'object' ? JSON.stringify(repeat) : String(repeat)), (data, value) => {
    data.repeat = value.trim() ? (Number.isFinite(Number(value)) ? Number(value) : value.trim()) : undefined
  })
]
const MEMBERS = [
  shaped('attributes', { form: 'code' }, ({ attributes }) => membersToText(attributes ?? [], false), (data, value) => { data.attributes = value.trim() ? textToMembers(value, false) : undefined }),
  shaped('methods', { form: 'code' }, ({ methods }) => membersToText(methods ?? [], true), (data, value) => { data.methods = value.trim() ? textToMembers(value, true) : undefined })
]

const VALUE = n('value', 'value', { fact: true })
const TAGS = list('tags', 'elements')
const OWNER = n('owner', 'owner')
const START = n('start', 'start')
const UNTIL = n('until', 'end')
const DURATION = number<NodeData>('duration', 'duration', { fact: true })
const POINTS = list('points', 'points', { form: 'code' })
const IN_RACK = [TECHNOLOGY, number<NodeData>('units', 'units'), number<NodeData>('slot', 'slot'), DESCRIPTION]
const same = <T>(types: string, fields: T): Record<string, T> => Object.fromEntries(types.split(' ').map((type) => [type, fields]))

/** Types that say the same wherever they stand. */
const FIELDS: Readonly<Record<string, readonly FieldOf<Node>[]>> = {
  ...same('commit release', [n('branch', 'branch'), DESCRIPTION]),
  branch: [DESCRIPTION], library: [n('version', 'technology'), DESCRIPTION],
  ...same('threat mitigation requirement test-case', [NUMBER, DESCRIPTION]),
  packet: [NUMBER, list('bytes', 'fields', { form: 'code' }), DESCRIPTION],
  rack: [number<NodeData>('units', 'units'), DESCRIPTION], ...same('server-unit switch-unit patch-panel storage-unit firewall-unit ups pdu shelf blank-panel', IN_RACK),
  ...same('stereotype metaclass sysml-block constraint production-step', [ELEMENTS, DESCRIPTION]),
  lifeline: [list('states', 'values'), list('changes', 'points', { form: 'code' })], stage: [n('unit', 'value')], 'choreography-task': [list('parties', 'elements')],
  ...same('risk outcome', [n('probability', 'value', { fact: true }), DESCRIPTION]),
  ...same('processor core cache memory accelerator controller peripheral power-supply clock-source transceiver display plug-connector chip', [TECHNOLOGY, VALUE, DESCRIPTION]),
  instruction: [list('stages', 'stages'), number<NodeData>('cycle', 'cycle')],
  ...same('card story user-step', [TAGS, OWNER, DESCRIPTION]), column: [n('limit', 'value')], ...same('entry section activity', [DESCRIPTION]),
  job: [START, UNTIL, DURATION, number<NodeData>('progress', 'progress'), OWNER, n('phase', 'section'), DESCRIPTION],
  milestone: [START, n('phase', 'section'), DESCRIPTION], 'pert-task': [DURATION, DESCRIPTION], event: [START, DESCRIPTION], period: [START, UNTIL, n('row', 'section'), DESCRIPTION],
  position: [n('does', 'technology'), DESCRIPTION],
  ...same('bars line area', [POINTS]), slice: [VALUE], set: [ELEMENTS], shared: [ELEMENTS],
  figure: [VALUE], medallion: [NUMBER], ...same('text-field dropdown', [VALUE]), ...same('item-list nav-bar', [ELEMENTS]), 'browser-window': [n('route', 'route')], room: [n('space', 'value')],
  ...same('inventory tank pump valve control-valve heat-exchanger reactor distillation-column compressor filter mixer resistor capacitor inductor diode led transistor mosfet op-amp voltage-source current-source battery fuse lamp motor crystal switch', [VALUE, DESCRIPTION]),
}

const LABEL_ONLY = new Set(['initial', 'final', 'fork', 'join', 'merge', 'text'])
/** Groups whose boxes are about code. */
const ABOUT_CODE = new Set<Group>(['architecture', 'cloud', 'uml_structure', 'uml_behaviour', 'data', 'flow', 'hardware', 'ml', 'ux'])
const PLAIN = new Set(['decision', 'choice', 'usecase', 'start', 'end', 'action', 'note', 'actor', 'connector'])
/** Types whose rows can be about a cloud service. */
const CLOUD = new Set(['service', 'database', 'queue', 'api-gateway', 'container', 'component', 'client'])
const CLOUD_KINDS = new Set<Kind>(['high-level', 'microservice', 'uml-deployment', 'aws', 'azure', 'gcp', 'ibm-cloud', 'sap', 'salesforce', 'citrix', 'veeam'])

/** The fields that make a type what it is. */
function ownFields(kind: Kind, type: string, isFrame: boolean): FieldOf<Node>[] {
  const isHardware = Kind.isHardware(kind)
  const own = FIELDS[type]
  if (own) return [...own]
  // A gate, a chair: its name and how it is turned are all there is to say.
  if (symbolOf(type)) return []
  if (isFrame) {
    return [
      n('scope', 'scope'), TECHNOLOGY, ...(isHardware ? [n('voltage', 'voltage', { fact: true }), n('clock_domain', 'clockDomain'), n('frequency', 'frequency', { fact: true })] : []),
      ...(CLOUD_KINDS.has(kind) ? [n('provider', 'provider'), n('region', 'region'), n('exposure', 'exposure'), n('icon', 'icon')] : []), DESCRIPTION
    ]
  }
  if (LABEL_ONLY.has(type)) return []
  if (PLAIN.has(type)) return [DESCRIPTION]
  if (kind === 'freeform') return ['rounded', 'ellipse', 'diamond'].includes(type) ? [DESCRIPTION] : [TECHNOLOGY, DESCRIPTION]
  switch (type) {
    case 'class':
    case 'interface':
      return [STEREOTYPE, ...MEMBERS, DESCRIPTION]
    case 'enum':
      return [list('values', 'values')]
    case 'entity':
      return [shaped('columns', { form: 'code' }, ({ columns }) => columnsToText(columns ?? []), (data, value) => { data.columns = value.trim() ? textToColumns(value) : undefined }), DESCRIPTION]
    case 'screen':
      return [n('route', 'route'), ELEMENTS]
    case 'state':
      return [n('entry', 'entry'), n('exit', 'exit'), DESCRIPTION]
    case 'process':
    case 'datastore':
      return [NUMBER, TECHNOLOGY, DESCRIPTION]
    case 'package':
      return [STEREOTYPE, ELEMENTS, DESCRIPTION]
    case 'broker':
      return [TECHNOLOGY, ELEMENTS, DESCRIPTION]
    case 'layer':
    case 'block':
      return [...LAYER, DESCRIPTION]
    case 'part':
      return [
        n('part_number', 'partNumber', { fact: true }), n('package', 'package', { fact: true }), n('voltage', 'voltage', { fact: true }),
        shaped('pins', { form: 'code' }, ({ pins }) => pinsToLines(pins ?? []), (data, value) => { data.pins = linesToPins(value) ?? [] }), DESCRIPTION
      ]
    case 'ip':
      return [
        n('vendor_ip', 'vendorIp', { fact: true }), n('clock_domain', 'clockDomain'),
        shaped('ports', { form: 'code' }, ({ ports }) => portsToLines(ports ?? []), (data, value) => { data.ports = linesToPorts(value) ?? [] }),
        shaped('params', { form: 'code' }, ({ params }) => paramsToLines(params), (data, value) => { data.params = linesToParams(value) ?? undefined }), DESCRIPTION
      ]
    default:
      return [TECHNOLOGY, DESCRIPTION, list('responsibilities', 'responsibilities')]
  }
}

export function nodeFields(d: Diagram, node: Node, isFrame: boolean): FieldOf<Node>[] {
  const kind = Diagram.kind(d)
  const { type } = node
  const fields = [LABEL, ...ownFields(kind, type, isFrame)]
  if (!isFrame && CLOUD.has(type) && CLOUD_KINDS.has(kind)) {
    for (const [key, name] of [['provider', 'provider'], ['service', 'service'], ['category', 'category'], ['ml_role', 'mlRole'], ['icon', 'icon']] as const) fields.push(n(key, name, { isExtra: true }))
  }
  if (type === 'shared') {
    const sets = d.nodes.filter((one) => one.type === 'set')
    const idOf = (words: string): string => sets.find(({ label }) => label === words)?.id ?? words
    fields.push(shaped('sets', { form: 'lines' }, (data) => (data.sets ?? []).map((id) => sets.find((one) => one.id === id)?.label || id).join('\n'), (data, value) => { data.sets = linesToList(value)?.map(idOf) ?? undefined }))
  }
  if (kind !== 'freeform' && ABOUT_CODE.has(Kind.group(kind)) && !symbolOf(type) && !LABEL_ONLY.has(type) && type !== 'note') fields.push(list('security', 'security', { isExtra: true }), list('standards', 'standards', { isExtra: true }), list('code', 'code', { form: 'code', isExtra: true }))
  return fields
}

const EDGE_LABEL: FieldOf<Edge> = { key: 'e_label', read: ({ label }) => label ?? '', write: (edge, value) => void (edge.label = value.trim() ? value : null) }
const CARDINALITIES = [e('src_card', 'sourceCardinality'), e('tgt_card', 'targetCardinality')]
const E_TECHNOLOGY = e('e_technology', 'technology')
const NET = e('net', 'net')

const WIDTH = [e('width', 'width', { fact: true })]
const ORDER = [number<EdgeData>('order', 'order')]

const EDGE_FIELDS: Record<string, readonly FieldOf<Edge>[]> = {
  ...same('wire bus data control', WIDTH), ...same('call reply', ORDER), amount: [number<EdgeData>('amount', 'value')], stimulus: [number<EdgeData>('time', 'value')],
  association: CARDINALITIES, aggregation: CARDINALITIES, composition: CARDINALITIES, relationship: CARDINALITIES,
  transition: [e('trigger', 'trigger'), e('guard', 'guard')],
  flow: [e('guard', 'guard')],
  message: [e('guard', 'guard'), e('fragment', 'fragment')],
  net: [NET, e('address', 'address'), e('e_voltage', 'voltage', { fact: true })],
  signal: [NET, e('width', 'width', { fact: true }), e('address', 'address'), e('cdc', 'cdc')],
  clock: [NET, e('e_clock_domain', 'clockDomain'), e('e_frequency', 'frequency', { fact: true })],
  reset: [NET],
  uses: [E_TECHNOLOGY], request: [E_TECHNOLOGY], publish: [E_TECHNOLOGY], subscribe: [E_TECHNOLOGY], dataflow: [E_TECHNOLOGY], dependency: [E_TECHNOLOGY]
}
export const edgeFields = ({ type }: Edge): readonly FieldOf<Edge>[] => [EDGE_LABEL, ...(EDGE_FIELDS[type] ?? [])]

/** What a line says on the canvas without a label of its own. */
export const edgeText = (edge: Edge): string => edge.label ?? hwEdgeText(edge) ?? ''
export { IFACES }

const m = (key: string, name: Name<ModelInfo>, fact = false): FieldOf<Diagram> => {
  const field = text<ModelInfo>(key, name, { fact })
  return { key, read: ({ model }) => field.read({ data: model ?? {} }), write: (d, value) => field.write({ data: (d.model ??= {}) }, value) }
}
const count = (key: string, name: 'totalParams' | 'trainableParams'): FieldOf<Diagram> => ({
  key,
  read: ({ model }) => (model?.[name] === null ? UNKNOWN : model?.[name] === undefined ? '' : formatCount(model[name])),
  write: (d, value) => {
    const model = (d.model ??= {})
    if (value.trim() === UNKNOWN) model[name] = null
    else model[name] = parseCount(value) ?? undefined
  }
})

/** What can be written about a whole diagram; its title is in the head of the page. */
export const diagramFields = (d: Diagram): readonly FieldOf<Diagram>[] => [
  { key: 'doc_description', form: 'lines', read: ({ description }) => description ?? '', write: (it, value) => void (it.description = value.trim() ? value : null) },
  ...(d.kind === 'nn-architecture' ? [m('m_tech', 'tech'), m('m_task', 'task'), m('m_input', 'inputShape', true), m('m_output', 'outputShape', true), count('m_total', 'totalParams'), count('m_trainable', 'trainableParams'), m('m_flops', 'flops')] : [])
]
