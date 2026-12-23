/**
 * Mermaid text read into a diagram, so that Cosmo's own renderer draws it: flowcharts (`flowchart` / `graph`, node shapes, links with
 * labels, chains and `&`, subgraphs as frames) and sequence diagrams. Text that is not finished yet (an answer still being written)
 * gives what is there so far.
 */

import { Diagram, type Edge, type Node } from './diagrams/model'
import { decodeEntities } from './util/entities'

/** The diagram, or null when the notation is another one. */
export function parse(text: string): Diagram | null {
  const lines = text
    .replace(/%%\{[\s\S]*?\}%%/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'))
  let title = ''
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1)
    if (end < 0) return null
    const front = lines.splice(0, end + 1)
    title = plain(front.map((l) => /^title:\s*(.+)$/.exec(l)?.[1]).find(Boolean) ?? '')
  }
  const [head = '', ...rest] = statements(lines.shift() ?? '')
  const notation = /^[\w-]+/.exec(head)?.[0].toLowerCase()
  const d = notation === 'flowchart' || notation === 'graph' ? flowchart(head, rest, lines) : notation === 'sequencediagram' ? sequence(lines) : null
  if (d && title) d.title = title
  return d
}

/** Text as it is shown: without its quotes, markup and character codes, on one line. */
const plain = (text: string): string =>
  decodeEntities(
    text
      .trim()
      .replace(/^"([\s\S]*)"$/, '$1')
      .replace(/^`([\s\S]*)`$/, '$1')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/?(?:b|i|u|em|strong|small|sub|sup|span|code)\b[^>]*>/gi, '')
      .replace(/#(\w+);/g, (_, code: string) => (/^\d/.test(code) ? `&#${code};` : `&${code};`)),
  ).trim()

const newNode = (id: string, type: string, label = id): Node => ({ id, type, label, data: {} })

// ---- flowchart ----

/** One line cut at each `;` that is not in brackets or quotes, without a comment at its end. */
function statements(line: string): string[] {
  const out: string[] = []
  let start = 0
  let depth = 0
  let quoted = false
  let i = 0
  for (; i < line.length; i++) {
    const c = line[i]!
    if (c === '"') quoted = !quoted
    if (quoted) continue
    if ('[({'.includes(c)) depth++
    else if ('])}'.includes(c)) depth--
    else if (c === '%' && line[i + 1] === '%' && depth <= 0 && /\s/.test(line[i - 1] ?? ' ')) break
    else if (c === ';' && depth <= 0) {
      out.push(line.slice(start, i))
      start = i + 1
    }
  }
  out.push(line.slice(start, i))
  return out.map((s) => s.trim()).filter(Boolean)
}

/** Node shapes with the type each is drawn as; an opener that starts like another one comes first. */
const SHAPES: readonly [open: string, close: string, type: string][] = [
  ['(((', ')))', 'action'],
  ['([', '])', 'start'],
  ['((', '))', 'action'],
  ['[[', ']]', 'action'],
  ['[(', ')]', 'action'],
  ['[/', '/]', 'action'],
  ['[/', '\\]', 'action'],
  ['[\\', '\\]', 'action'],
  ['[\\', '/]', 'action'],
  ['{{', '}}', 'decision'],
  ['[', ']', 'action'],
  ['(', ')', 'action'],
  ['{', '}', 'decision'],
  ['>', ']', 'action'],
]

/** An id ends before a link, a shape, `:::` and `@{`. */
const ID = /(?:(?!--|==|-\.|~~~|:::|@\{)[^\s[\](){}<>|&"])+/y
const STYLE_CLASS = /:::(?:(?!--|==|-\.|~~~)[^\s[\](){}<>|&";])+/y
const ATTRIBUTES = /@\{([^}]*)\}?/y
/** `-->`, `---`, `--x`, `-.->`, `==>`, `~~~`, longer ones, and those with a head at both ends. */
const LINK = /\s*(?:[\w-]+@)?[<ox]?(?:--+[->xo]|==+[=>xo]|-\.+-[>xo]?|~~~+)/y
/** `-- text -->`, `== text ==>`, `-. text .->`. */
const LINK_AROUND_TEXT = [
  /\s*[<ox]?--\s*("[^"]*"|\S.*?)\s*--+[->xo]/y,
  /\s*[<ox]?==\s*("[^"]*"|\S.*?)\s*==+[=>xo]/y,
  /\s*[<ox]?-\.\s*("[^"]*"|\S.*?)\s*\.+-[>xo]?/y,
]
const LINK_LABEL = /\s*\|("[^"]*"|[^|]*)\|/y

/** Reads one statement from left to right. */
class Reader {
  private at = 0
  constructor(private readonly text: string) {}

  /** The match of a sticky pattern here, read past; null when there is none. */
  take(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.at
    const m = pattern.exec(this.text)
    if (m) this.at = pattern.lastIndex
    return m
  }

  skip(token: string): boolean {
    const found = this.text.startsWith(token, this.at)
    if (found) this.at += token.length
    return found
  }

  /** The text of a node's shape. */
  shape(): { label: string; type: string } | null {
    const openers = SHAPES.filter(([open]) => this.text.startsWith(open, this.at))
    for (const [open, close, type] of openers) {
      const from = this.at + open.length
      const quoted = /\s*"[^"]*"\s*/y
      quoted.lastIndex = from
      const end = this.text.indexOf(close, quoted.test(this.text) ? quoted.lastIndex : from)
      if (end < 0 || (openers.length > 1 && open.length === 1 && this.text.startsWith(open, from))) continue
      const label = plain(this.text.slice(from, end))
      this.at = end + close.length
      return { label, type }
    }
    const last = openers.at(-1)
    if (!last) return null
    // not closed (yet): the rest is its text
    const label = plain(this.text.slice(this.at + last[0].length).replace(/^"|[\])}"/\\]+$/g, ''))
    this.at = this.text.length
    return { label, type: last[2] }
  }
}

/** Statements that only style the drawing or say things Cosmo does not show. */
const IGNORED = /^(?:classDef|class|style|click|linkStyle|direction|accTitle|accDescr)(?=[\s:]|$)/i

class Flowchart {
  readonly d: Diagram
  private readonly nodes = new Map<string, Node>()
  /** Subgraphs around the present statement. */
  private readonly frames: Node[] = []
  private readonly framed = new Set<string>()

  constructor(direction: string) {
    this.d = { ...Diagram.default(), kind: 'ux-flow', meta: { direction } }
  }

  statement(s: string): void {
    if (/^end$/i.test(s)) this.frames.pop()
    else if (/^subgraph(?=\s|$)/i.test(s)) this.open(s.slice('subgraph'.length).trim())
    else if (!IGNORED.test(s)) this.chain(new Reader(s))
  }

  private open(title: string): void {
    const r = new Reader(title)
    const id = r.take(ID)?.[0]
    r.take(/\s*/y)
    const shape = id ? r.shape() : null
    // `subgraph Some words` names the frame by its title
    const named = id !== undefined && (shape !== null || id === title)
    const frame = this.node(named ? id : plain(title) || `frame${this.d.nodes.length}`)
    frame.type = 'zone'
    if (shape) frame.label = shape.label
    frame.data.contains ??= []
    this.frames.push(frame)
  }

  /** `A --> B & C -- text --> D` */
  private chain(r: Reader): void {
    let from = this.group(r)
    while (from.length) {
      const link = r.take(LINK)
      const around = link ? null : LINK_AROUND_TEXT.map((p) => r.take(p)).find(Boolean)
      if (!link && !around) return
      const label = plain(around?.[1] ?? r.take(LINK_LABEL)?.[1] ?? '')
      const to = this.group(r)
      const arrow = (link ?? around)![0]
      if (!arrow.includes('~~~')) for (const a of from) for (const b of to) this.edge(a, b, label, /-\.|\.-/.test(arrow.replace(around?.[1] ?? '', '')))
      from = to
    }
  }

  private edge(source: string, target: string, label: string, dotted: boolean): void {
    const e: Edge = { id: `e${this.d.edges.length + 1}`, source, target, type: dotted ? 'dependency' : 'navigate', data: {} }
    if (label) e.label = label
    this.d.edges.push(e)
  }

  /** `A & B`, each with its shape. */
  private group(r: Reader): string[] {
    const ids: string[] = []
    do {
      r.take(/\s*/y)
      const id = r.take(ID)?.[0]
      if (!id) break
      const n = this.node(id)
      const shape = r.shape()
      const attributes = r.take(ATTRIBUTES)?.[1]
      const label = attributes && /\blabel\s*:\s*("[^"]*"|[^,]*)/.exec(attributes)?.[1]
      if (shape && n.type !== 'zone') n.type = shape.type
      if (shape?.label || label) n.label = shape?.label || plain(label!)
      r.take(STYLE_CLASS)
      r.take(/\s*/y)
      ids.push(id)
    } while (r.skip('&'))
    return ids
  }

  /** The node with this id, in the innermost subgraph that names it first. */
  private node(id: string): Node {
    let n = this.nodes.get(id)
    if (!n) {
      n = newNode(id, 'action')
      this.nodes.set(id, n)
      this.d.nodes.push(n)
    }
    const frame = this.frames.at(-1)
    if (frame && !this.framed.has(id) && !this.frames.includes(n)) {
      frame.data.contains!.push(id)
      this.framed.add(id)
    }
    return n
  }
}

function flowchart(head: string, rest: readonly string[], lines: readonly string[]): Diagram {
  const f = new Flowchart(head.split(/\s+/)[1]?.toUpperCase() ?? 'TD')
  for (const s of [...rest, ...lines.flatMap(statements)]) f.statement(s)
  const { nodes, edges } = f.d
  const sources = new Set(edges.map((e) => e.source))
  const targets = new Set(edges.map((e) => e.target))
  for (const n of nodes) if (n.type === 'start' && targets.has(n.id) && !sources.has(n.id)) n.type = 'end'
  return f.d
}

// ---- sequence diagram ----

/** Arrows; the ones that end like another one come first. */
const ARROWS = [/<<--?>>|--?>>/, /--?(?:>|x|\))/]
const PARTICIPANT = /^(?:create\s+)?(participant|actor)\s+(.+?)(?:@\{[^}]*\})?(?:\s+as\s+(.+))?$/i
const NOTE = /^note\s+(?:left of|right of|over)\s+[^:]+:\s*(.+)$/i
const FRAGMENT = /^(?:loop|alt|opt|par|critical|break)(?=\s|$)/i
/** Colours behind a part: they end like a fragment, but are none. */
const BACKGROUND = /^(?:rect|box)(?=\s|$)/i
const OPERAND = /^(?:else|and|option)(?=\s|$)/i

function sequence(lines: readonly string[]): Diagram {
  const d: Diagram = { ...Diagram.default(), kind: 'uml-sequence' }
  const known = new Map<string, Node>()
  const participant = (id: string, type = 'participant'): Node => {
    let n = known.get(id)
    if (!n) {
      n = newNode(id, type, plain(id))
      known.set(id, n)
      d.nodes.push(n)
    }
    return n
  }
  /** Fragments around the present line, inner ones last. */
  const open: (string | null)[] = []

  for (const line of lines) {
    const declared = PARTICIPANT.exec(line)
    const note = NOTE.exec(line)
    if (declared) {
      const n = participant(declared[2]!.trim(), declared[1]!.toLowerCase())
      if (declared[3]) n.label = plain(declared[3])
    } else if (note) {
      d.nodes.push(newNode(`note ${d.nodes.length + 1}`, 'note', plain(note[1]!)))
    } else if (FRAGMENT.test(line)) open.push(plain(line))
    else if (BACKGROUND.test(line)) open.push(null)
    else if (OPERAND.test(line)) open.splice(-1, 1, plain(line))
    else if (/^end$/i.test(line)) open.pop()
    else message(line)
  }
  return d

  function message(line: string): void {
    const colon = line.indexOf(':')
    const head = colon < 0 ? line : line.slice(0, colon)
    const arrow = ARROWS.map((a) => a.exec(head)).find(Boolean)
    if (!arrow) return
    const from = head.slice(0, arrow.index).replace(/[\s+-]+$|\(\)/g, '')
    const to = head.slice(arrow.index + arrow[0].length).replace(/^[\s+-]+|\(\)|\s+$/g, '')
    if (!from || !to) return
    participant(from)
    participant(to)
    const order = d.edges.length + 1
    const messageType = arrow[0].endsWith(')') ? 'async' : arrow[0].includes('--') && !arrow[0].endsWith('x') ? 'reply' : 'sync'
    const e: Edge = { id: `m${order}`, source: from, target: to, type: 'message', label: colon < 0 ? '' : plain(line.slice(colon + 1)), data: { order, messageType } }
    const fragment = open.findLast(Boolean)
    if (fragment) e.data.fragment = fragment
    d.edges.push(e)
  }
}
