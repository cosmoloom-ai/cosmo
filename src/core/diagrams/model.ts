/**
 * The Cosmo diagram format v1, the JSON the app and agents write: nodes with `data`, edges with `source` / `target`, optional
 * positions. A diagram in memory has the shape of its file. Fields Cosmo does not know stay on the object they came with.
 */

import { readDiagram, writeDiagram } from './fields'
import { Kind } from './kinds'

/** A field that may be left out; null means the same as missing. */
type Opt<T> = T | null

/** A fact about the thing drawn: null means "not known" and is written as such (never guessed), a missing field says nothing. */
export type Fact<T> = T | null

export interface Pos {
  x: number
  y: number
}

export interface Size {
  w: number
  h: number
}

/** An attribute or a method of a class. */
export interface Member {
  name: string
  type?: Opt<string>
  params?: Opt<string>
  returns?: Opt<string>
  visibility?: Opt<string>
  static?: Opt<boolean>
  abstract?: Opt<boolean>
}

export interface Column {
  name: string
  type: string
  pk?: Opt<boolean>
  /** The column it references (`users.id`); empty for a foreign key whose target is not named. */
  fk?: Opt<string>
  nullable?: Opt<boolean>
  unique?: Opt<boolean>
  default?: Opt<string>
}

/** hw-schematic: one pin of a part. */
export interface Pin {
  name: string
  number?: Fact<string>
  dir: string
  net?: Opt<string>
}

/** Bits as a number, or a parameter name (`DATA_W`). */
export type NumOrStr = number | string

/** fpga-block: one port or bus interface of a block (`out` = master). */
export interface Port {
  name: string
  dir: string
  width?: Fact<NumOrStr>
  iface?: Opt<string>
  clock?: Opt<string>
  reset?: Opt<string>
}

export interface NodeData {
  technology?: Opt<string>
  responsibilities?: Opt<string[]>
  stereotype?: Opt<string>
  abstract?: Opt<boolean>
  attributes?: Opt<Member[]>
  methods?: Opt<Member[]>
  values?: Opt<string[]>
  columns?: Opt<Column[]>
  entry?: Opt<string>
  exit?: Opt<string>
  platform?: Opt<string>
  route?: Opt<string>
  elements?: Opt<string[]>
  requirements?: Opt<string[]>
  security?: Opt<string[]>
  standards?: Opt<string[]>
  code?: Opt<string[]>
  /** Frames: ids of the nodes drawn inside. */
  contains?: Opt<string[]>
  /** Drawn size of a frame (fitted around the members when missing), and the least one of a plain shape. */
  size?: Opt<Size>
  number?: Opt<string>
  provider?: Opt<string>
  service?: Opt<string>
  category?: Opt<string>
  icon?: Opt<string>
  scope?: Opt<string>
  exposure?: Opt<string>
  region?: Opt<string>
  tier?: Opt<string>
  sku?: Opt<string>
  /** A technology whose logo is shown ("PostgreSQL"). */
  tech?: Opt<string>
  mlRole?: Opt<string>
  /** nn-architecture: layer type ("Conv2d"). */
  layer?: Opt<string>
  params?: Opt<Record<string, unknown>>
  outShape?: Fact<string>
  paramCount?: Fact<number>
  repeat?: unknown
  part?: Opt<string>
  partNumber?: Fact<string>
  package?: Fact<string>
  pins?: Opt<Pin[]>
  voltage?: Fact<string>
  ipType?: Opt<string>
  vendorIp?: Fact<string>
  ports?: Opt<Port[]>
  clockDomain?: Opt<string>
  frequency?: Fact<string>
  /** What is measured or named beside it: "10 kΩ", "42 %". */
  value?: Fact<string>
  /** Days, or any other words for a time that sort: "2027-01-15". */
  start?: Opt<string>
  end?: Opt<string>
  /** In the unit of the diagram; null: nobody has estimated it. */
  duration?: Fact<number>
  /** Percent done. */
  progress?: Opt<number>
  /** A heading that rows of a plan stand under. */
  section?: Opt<string>
  /** Pairs in lines: "Jan 12", "0 Idle". */
  points?: Opt<string[]>
  /** A message in bytes, a field in a line: `uint32 no little "number"`. */
  fields?: Opt<string[]>
  /** Height in a rack, and the lowest unit it takes. */
  units?: Opt<number>
  slot?: Opt<number>
  /** gitflow: the branch a commit is on. */
  branch?: Opt<string>
  /** pipeline: what an instruction does in each cycle, from `cycle` on. */
  stages?: Opt<string[]>
  cycle?: Opt<number>
  owner?: Opt<string>
  /** What an event, a gateway or a task of a process is: timer, message, parallel. */
  marker?: Opt<string>
  /** Venn: the sets that share it. */
  sets?: Opt<string[]>
  /** Degrees, by quarters. */
  rotation?: Opt<number>
}

export interface EdgeData {
  technology?: Opt<string>
  sourceCardinality?: Opt<string>
  targetCardinality?: Opt<string>
  trigger?: Opt<string>
  guard?: Opt<string>
  /** Sequence and communication diagrams: 1-based position of the message. */
  order?: Opt<number>
  messageType?: Opt<string>
  fragment?: Opt<string>
  net?: Opt<string>
  bus?: Opt<string>
  sourcePin?: Opt<string>
  targetPin?: Opt<string>
  address?: Opt<string>
  voltage?: Fact<string>
  iface?: Opt<string>
  width?: Fact<NumOrStr>
  frequency?: Fact<string>
  clockDomain?: Opt<string>
  /** How a clock-domain crossing is synchronised. */
  cdc?: Opt<string>
  /** How much flows. */
  value?: Fact<number>
}

/** nn-architecture: the model as a whole. */
export interface ModelInfo {
  tech?: Opt<string>
  task?: Opt<string>
  inputShape?: Fact<string>
  outputShape?: Fact<string>
  totalParams?: Fact<number>
  trainableParams?: Fact<number>
  flops?: unknown
  source?: Opt<string>
}

export interface Node {
  id: string
  type: string
  label: string
  description?: Opt<string>
  position?: Opt<Pos>
  data: NodeData
}

export interface Edge {
  id: string
  source: string
  target: string
  type: string
  label?: Opt<string>
  data: EdgeData
}

export interface Diagram {
  $schema?: Opt<string>
  version: number
  kind: string
  title: string
  description?: Opt<string>
  nodes: Node[]
  edges: Edge[]
  meta?: unknown
  model?: Opt<ModelInfo>
}

export const Diagram = {
  default: (): Diagram => ({ version: 1, kind: 'uml-class', title: '', nodes: [], edges: [] }),

  /**
   * A diagram from JSON written by the app or an agent. A field in a shape the format does not have (a list where text
   * belongs, a number for a flag) is turned into the format's shape when it can be, else left out: one odd field never loses the
   * whole drawing. Older files (`details`, `parent`, `from` / `to`, `x` / `y`) are read too. Throws when it is no diagram at all.
   */
  from: (raw: unknown): Diagram => readDiagram(raw),

  /** The object to write to a file: fields in the format's order, empty ones left out. */
  toJson: (d: Diagram): Record<string, unknown> => writeDiagram(d),

  /** The text of its file. */
  toText: (d: Diagram): string => `${JSON.stringify(writeDiagram(d), null, 2)}\n`,

  /** The kind the drawing rules follow (a file may name one Cosmo does not know). */
  kind: (d: Diagram): Kind => Kind.fromId(d.kind) ?? 'high-level',

  node: (d: Diagram, id: string): Node | null => d.nodes.find((n) => n.id === id) ?? null,
  edge: (d: Diagram, id: string): Edge | null => d.edges.find((e) => e.id === id) ?? null,

  /** Every node and edge id (new ids must not collide with either). */
  takenIds: (d: Diagram): Set<string> => new Set([...d.nodes.map((n) => n.id), ...d.edges.map((e) => e.id)]),
}

/** `9408`, `0.5`. */
export const fmtNum = (v: number): string => String(v)
