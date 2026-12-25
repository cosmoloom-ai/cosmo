/**
 * Reading and writing diagram JSON. Each part of the format has a table of its fields in the order they are written, with what turns
 * a value into the field's shape. Agents write the same thing in several shapes (a flag as `"yes"`, a list where text belongs, a
 * foreign key as `true`): what can be read is read, what cannot is left out, and fields that are not in a table are kept.
 */

import { fieldText } from '../packets'
import { nameEdges } from './ids'
import { textToColumns, textToMembers } from './members'
import type { Column, Diagram, Edge, EdgeData, Member, ModelInfo, Node, NodeData, NumOrStr, Pin, Port, Pos, Size } from './model'

type Json = Record<string, unknown>

/** Turns a value into the shape of a field; undefined leaves the field out. */
type Reader = (value: unknown) => unknown

interface Field {
  read: Reader
  /** null is written: it says "not known". */
  fact?: true
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The known fields of `raw` in the order of `fields`, then the rest as it is. */
function pick(raw: Json, fields: Record<string, Field>): Json {
  const out: Json = {}
  for (const name in fields) {
    const field = fields[name]!
    const value = raw[name]
    if (value === undefined) continue
    const read = value === null ? undefined : field.read(value)
    if (read !== undefined) out[name] = read
    else if (field.fact) out[name] = null
  }
  for (const name in raw) if (!Object.hasOwn(fields, name) && raw[name] !== undefined) out[name] = raw[name]
  return out
}

// ---- values ----------------------------------------------------------------

/** Text of any value; a list of `{name, type}` reads as `name: type, …`. */
function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return undefined
  if (Array.isArray(value)) return value.map(itemText).filter((t) => t !== undefined).join(', ')
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

function itemText(item: unknown): string | undefined {
  const name = isObject(item) ? text(item.name) : undefined
  if (!name) return text(item)
  const type = text((item as Json).type)
  return type === undefined ? name : `${name}: ${type}`
}

const list: Reader = (value) => (Array.isArray(value) ? value.map(itemText).filter((t) => t !== undefined) : [text(value)])

const number = (value: unknown): number | undefined => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}

const numberOrName = (value: unknown): NumOrStr | undefined => (typeof value === 'number' ? value : text(value))

const isYes = (value: unknown): boolean =>
  typeof value === 'string' ? /^\s*(true|yes|y|1)\s*$/i.test(value) : typeof value === 'number' ? value !== 0 : value === true

/** Written only when it is set. */
const flag: Reader = (value) => isYes(value) || undefined

/** The column a foreign key references; empty for a key whose target is not named. */
const foreignKey: Reader = (value) => {
  if (typeof value === 'boolean') return value ? '' : undefined
  if (!isObject(value)) return text(value)?.trim()
  const part = (...names: string[]): string | undefined => names.map((n) => text(value[n])?.trim()).find(Boolean)
  const table = part('table', 'entity')
  const column = part('column', 'field')
  return table ? (column ? `${table}.${column}` : table) : (part('references') ?? '')
}

const pos: Reader = (value) => {
  const [x, y] = Array.isArray(value) ? [number(value[0]), number(value[1])] : isObject(value) ? [number(value.x), number(value.y)] : []
  return x === undefined || y === undefined ? undefined : ({ x, y } satisfies Pos)
}

const size: Reader = (value) => {
  const [w, h] = Array.isArray(value) ? [number(value[0]), number(value[1])] : isObject(value) ? [number(value.w), number(value.h)] : []
  return w === undefined || h === undefined ? undefined : ({ w, h } satisfies Size)
}

/** Fields of a message: lines, one text of several, or mappings. */
const packetFields: Reader = (value) =>
  (Array.isArray(value) ? value : [value]).flatMap((item) => {
    if (!isObject(item)) return (text(item) ?? '').split('\n').filter((line) => line.trim())
    const part = (...names: string[]): string => names.map((n) => text(item[n])).find(Boolean) ?? ''
    return part('type') && part('name') ? [fieldText({ type: part('type'), name: part('name'), endian: part('endian'), note: part('description', 'note') })] : []
  })

const object: Reader = (value) => (isObject(value) ? value : undefined)
const any: Reader = (value) => value

/** A list of parts: objects, or lines in the form `parse` reads (`+ total(): Money`). */
const parts =
  (fields: Record<string, Field>, required: Json, parse: (line: string) => unknown[]): Reader =>
  (value) =>
    (Array.isArray(value) ? value : [value]).flatMap((item) => (isObject(item) ? [{ ...required, ...pick(item, fields) }] : typeof item === 'string' ? parse(item) : []))

const field = (read: Reader): Field => ({ read })
const fact = (read: Reader): Field => ({ read, fact: true })

// ---- the format ------------------------------------------------------------

const MEMBER: Record<keyof Member, Field> = {
  name: field(text),
  type: field(text),
  params: field(text),
  returns: field(text),
  visibility: field(text),
  static: field(flag),
  abstract: field(flag),
}

const COLUMN: Record<keyof Column, Field> = {
  name: field(text),
  type: field(text),
  pk: field(flag),
  fk: field(foreignKey),
  nullable: field(flag),
  unique: field(flag),
  default: field(text),
}

const PIN: Record<keyof Pin, Field> = { name: field(text), number: fact(text), dir: field(text), net: field(text) }

const PORT: Record<keyof Port, Field> = { name: field(text), dir: field(text), width: fact(numberOrName), iface: field(text), clock: field(text), reset: field(text) }

const named = (rest: Json) => (line: string): unknown[] => [{ name: line, ...rest }]

const NODE_DATA: Record<keyof NodeData, Field> = {
  technology: field(text),
  responsibilities: field(list),
  stereotype: field(text),
  abstract: field(isYes),
  attributes: field(parts(MEMBER, { name: '' }, (line) => textToMembers(line, false))),
  methods: field(parts(MEMBER, { name: '' }, (line) => textToMembers(line, true))),
  values: field(list),
  columns: field(parts(COLUMN, { name: '', type: '' }, textToColumns)),
  entry: field(text),
  exit: field(text),
  platform: field(text),
  route: field(text),
  elements: field(list),
  requirements: field(list),
  security: field(list),
  standards: field(list),
  code: field(list),
  contains: field(list),
  size: field(size),
  number: field(text),
  provider: field(text),
  service: field(text),
  category: field(text),
  icon: field(text),
  scope: field(text),
  exposure: field(text),
  region: field(text),
  tier: field(text),
  sku: field(text),
  tech: field(text),
  mlRole: field(text),
  layer: field(text),
  params: field(object),
  outShape: fact(text),
  paramCount: fact(number),
  repeat: field(any),
  part: field(text),
  partNumber: fact(text),
  package: fact(text),
  pins: field(parts(PIN, { name: '', dir: '' }, named({ dir: 'io' }))),
  voltage: fact(text),
  ipType: field(text),
  vendorIp: fact(text),
  ports: field(parts(PORT, { name: '', dir: '' }, named({ dir: 'in' }))),
  clockDomain: field(text),
  frequency: fact(text),
  value: fact(text),
  start: field(text),
  end: field(text),
  duration: fact(number),
  progress: field(number),
  section: field(text),
  points: field(list),
  fields: field(packetFields),
  units: field(number),
  slot: field(number),
  branch: field(text),
  stages: field(list),
  cycle: field(number),
  owner: field(text),
  marker: field(text),
  sets: field(list),
  rotation: field(number),
}

const EDGE_DATA: Record<keyof EdgeData, Field> = {
  technology: field(text),
  sourceCardinality: field(text),
  targetCardinality: field(text),
  trigger: field(text),
  guard: field(text),
  order: field(number),
  messageType: field(text),
  fragment: field(text),
  net: field(text),
  bus: field(text),
  sourcePin: field(text),
  targetPin: field(text),
  address: field(text),
  voltage: fact(text),
  iface: field(text),
  width: fact(numberOrName),
  frequency: fact(text),
  clockDomain: field(text),
  cdc: field(text),
  value: fact(number),
}

const MODEL: Record<keyof ModelInfo, Field> = {
  tech: field(text),
  task: field(text),
  inputShape: fact(text),
  outputShape: fact(text),
  totalParams: fact(number),
  trainableParams: fact(number),
  flops: fact(any),
  source: field(text),
}

const data = (fields: Record<string, Field>): Reader => (value) => (isObject(value) ? pick(value, fields) : {})

/** A label without text is no label. */
const label: Reader = (value) => text(value) || undefined

const NODE: Record<keyof Node, Field> = {
  id: field(text),
  type: field(text),
  label: field(text),
  description: field(text),
  position: field(pos),
  data: field(data(NODE_DATA)),
}

const EDGE: Record<keyof Edge, Field> = {
  id: field(text),
  source: field(text),
  target: field(text),
  type: field(text),
  label: field(label),
  data: field(data(EDGE_DATA)),
}

const DIAGRAM: Record<keyof Diagram, Field> = {
  $schema: field(text),
  version: field(number),
  kind: field(text),
  title: field(text),
  description: field(text),
  nodes: field((value) => objects(value).map(readNode)),
  edges: field((value) => objects(value).map(readEdge)),
  meta: field(any),
  model: field((value) => (isObject(value) ? pick(value, MODEL) : undefined)),
}

const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : [])

// ---- older files -----------------------------------------------------------

/** `details` lines of the older format → the fields of the node's type. */
function readDetails(node: Node, details: string[]): void {
  const lines = details.map((l) => l.trim()).filter(Boolean)
  const cut = lines.indexOf('---')
  const [above, below] = cut < 0 ? [lines, []] : [lines.slice(0, cut), lines.slice(cut + 1)]
  const all = [...above, ...below]
  switch (node.type) {
    case 'class':
    case 'interface': {
      // a single list of "name()" lines is methods only
      const onlyMethods = cut < 0 && above.every((l) => l.includes('('))
      const attributes = textToMembers((onlyMethods ? [] : above).join('\n'), false)
      const methods = textToMembers((onlyMethods ? above : below).join('\n'), true)
      if (attributes.length) node.data.attributes = attributes
      if (methods.length) node.data.methods = methods
      break
    }
    case 'enum':
      node.data.values = all
      break
    case 'entity':
      // "id: uuid PK" or "id uuid PK"
      node.data.columns = textToColumns(all.map((l) => l.replace(':', ' ')).join('\n'))
      break
    default:
      if (node.description == null && all.length) node.description = all.join('\n')
  }
}

const OLD_NODE_FIELDS = ['details', 'parent', 'tech', 'x', 'y']
const OLD_EDGE_FIELDS = ['from', 'to']

const without = (raw: Json, names: string[]): Json => Object.fromEntries(Object.entries(raw).filter(([name]) => !names.includes(name)))

function readNode(raw: Json): Node {
  const node: Node = { id: '', type: '', label: '', data: {}, ...pick(without(raw, OLD_NODE_FIELDS), NODE) }
  if (Array.isArray(raw.details)) readDetails(node, raw.details.map((l) => text(l) ?? ''))
  if (node.data.tech === undefined && typeof raw.tech === 'string' && raw.tech.trim()) node.data.tech = raw.tech
  if (!node.position) {
    const at = pos({ x: raw.x, y: raw.y }) as Pos | undefined
    if (at) node.position = at
  }
  return node
}

function readEdge(raw: Json): Edge {
  const old = { source: raw.source ?? raw.from, target: raw.target ?? raw.to }
  return { id: '', source: '', target: '', type: '', data: {}, ...pick({ ...without(raw, OLD_EDGE_FIELDS), ...old }, EDGE) }
}

/** Members of a frame were once named by the member (`parent`), now the frame lists them. */
function adoptChildren(nodes: Node[], raw: Json[]): void {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  raw.forEach((r, i) => {
    const frame = typeof r.parent === 'string' ? byId.get(r.parent) : undefined
    const child = nodes[i]!.id
    if (!frame || frame.id === child) return
    const members = (frame.data.contains ??= [])
    if (!members.includes(child)) members.push(child)
  })
}

// ---- whole diagrams --------------------------------------------------------

export function readDiagram(raw: unknown): Diagram {
  if (!isObject(raw)) throw new Error('not a Cosmo diagram: expected a JSON object')
  if (raw.kind == null && raw.nodes == null) throw new Error('not a Cosmo diagram: it has no "nodes"')
  for (const key of ['nodes', 'edges']) if (raw[key] != null && !Array.isArray(raw[key])) throw new Error(`not a Cosmo diagram: "${key}" is not a list`)
  const d = { version: 1, kind: 'uml-class', title: '', nodes: [], edges: [], ...pick(raw, DIAGRAM) } as Diagram
  adoptChildren(d.nodes, objects(raw.nodes))
  nameEdges(d)
  return d
}

export function writeDiagram(d: Diagram): Json {
  const out = pick(d as unknown as Json, { ...DIAGRAM, nodes: field(any), edges: field(any) })
  out.nodes = d.nodes.map((n) => tidy(pick(n as unknown as Json, NODE)))
  out.edges = d.edges.map((e) => tidy(pick(e as unknown as Json, EDGE)))
  return out
}

function tidy(part: Json): Json {
  if (Object.keys(part.data as object).length === 0) delete part.data
  return part
}
