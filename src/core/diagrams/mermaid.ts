/** Mermaid text of a diagram: its own notation where Mermaid has one (class, ER, state, sequence), else a flowchart with subgraphs. */

import { readCardinality, type Cardinality } from './cardinality'
import { fragmentRuns, splitFragment } from './fragments'
import { parentMap, sortedMessages } from './graph'
import { hwEdgeText } from './hw'
import { withoutAccents } from './ids'
import { DASHED_EDGES, Kind, stereo } from './kinds'
import { Diagram, type Edge, type Node } from './model'
import { repeatText } from './nn'

/** Whether Mermaid has a notation closer than a flowchart for this kind. */
export const native = (kind: Kind): boolean => kind === 'uml-class' || kind === 'erd' || kind === 'uml-state' || kind === 'uml-sequence'

export function toMermaid(d: Diagram): string {
  switch (Diagram.kind(d)) {
    case 'uml-class':
      return classDiagram(d)
    case 'erd':
      return erDiagram(d)
    case 'uml-state':
      return stateDiagram(d)
    case 'uml-sequence':
      return sequenceDiagram(d)
    default:
      return flowchart(d)
  }
}

/** Words with a meaning of their own in one of the notations. */
const RESERVED =
  /^(accdescr|acctitle|actor|and|alt|autonumber|box|break|call|class|classdef|click|create|critical|default|destroy|direction|else|end|flowchart|graph|href|link|linkstyle|loop|namespace|note|o|opt|option|par|participant|rect|state|style|subgraph|title|x)$/i

/** A Mermaid id for every node: letters, digits and `_`, no reserved word, no two alike. */
function mermaidIds(nodes: readonly Node[]): Map<string, string> {
  const taken = new Set<string>()
  return new Map(
    nodes.map((n) => {
      let base = withoutAccents(n.id).replace(/[^A-Za-z0-9_]+/g, '_')
      if (!/^[A-Za-z]/.test(base)) base = `n${base}`
      if (RESERVED.test(base)) base += '_'
      let id = base
      for (let i = 2; taken.has(id); i++) id = `${base}_${i}`
      taken.add(id)
      return [n.id, id]
    }),
  )
}

const ENTITIES: Record<string, string> = { '"': '#quot;', '<': '#lt;', '>': '#gt;', '\n': '<br/>' }

/** Text between quotes; line breaks stay. */
const quoted = (text: string): string => `"${text.trim().replace(/["<>\n]/g, (c) => ENTITIES[c]!)}"`

/** Text up to the end of a line, where `;` would end the statement. */
const inline = (text: string): string => text.trim().replace(/\s*\n\s*/g, '<br/>').replaceAll(';', '#59;')

const isText = (part: string | null | undefined | false): part is string => !!part
const joined = (parts: (string | null | undefined | false)[], by: string): string => parts.filter(isText).join(by)

/** The Mermaid ids of an edge's ends; null when one of them is not in the text. */
function endsOf(e: Edge, ids: ReadonlyMap<string, string>): [string, string] | null {
  const from = ids.get(e.source)
  const to = ids.get(e.target)
  return from && to ? [from, to] : null
}

// ---- class diagram ----

const RELATIONS: Record<string, string> = {
  inheritance: '--|>',
  implementation: '..|>',
  composition: '*--',
  aggregation: 'o--',
  dependency: '..>',
}

const CLASS_MARKS: Record<string, string> = { interface: 'interface', enum: 'enumeration', package: 'package' }

function classDiagram(d: Diagram): string {
  const classes = d.nodes.filter((n) => n.type !== 'note')
  const ids = mermaidIds(classes)
  const lines = ['classDiagram']
  // Mermaid marks generics with `~`; braces would end the class
  const member = (text: string): string => `    ${text.replace(/[<>]/g, '~').replace(/[{}\n]/g, ' ').trim()}`
  for (const n of classes) {
    const { data } = n
    const id = ids.get(n.id)!
    const mark = CLASS_MARKS[n.type] ?? (data.stereotype || (data.abstract && 'abstract'))
    const body = [
      ...(mark ? [`    <<${mark.replace(/[<>«»]/g, '')}>>`] : []),
      ...(n.type === 'enum' ? (data.values ?? []) : []).map(member),
      ...(data.attributes ?? []).map((a) => member(`${a.visibility ?? ''}${a.name}${a.type ? ` : ${a.type}` : ''}${a.static ? '$' : ''}`)),
      ...(data.methods ?? []).map((m) => {
        const mark = m.static ? '$' : m.abstract ? '*' : ''
        return member(`${m.visibility ?? ''}${m.name}(${m.params ?? ''})${m.returns ? ` ${m.returns}` : ''}${mark}`)
      }),
    ]
    const head = `  class ${id}${n.label && n.label !== id ? `[${quoted(n.label)}]` : ''}`
    lines.push(...(body.length ? [`${head} {`, ...body, '  }'] : [head]))
  }
  const multiplicity = (c: string | null | undefined): string => (c ? ` ${quoted(c)}` : '')
  for (const e of d.edges) {
    const ends = endsOf(e, ids)
    if (!ends) continue
    const from = ends[0] + multiplicity(e.data.sourceCardinality)
    const to = `${multiplicity(e.data.targetCardinality)} ${ends[1]}`
    lines.push(`  ${from} ${RELATIONS[e.type] ?? '-->'}${to}${e.label ? ` : ${inline(e.label)}` : ''}`)
  }
  for (const n of d.nodes) if (n.type === 'note') lines.push(`  note ${quoted(n.label)}`)
  return lines.join('\n')
}

// ---- ER diagram ----

const CROWS_FEET: Record<Cardinality, [left: string, right: string]> = {
  one: ['||', '||'],
  zero_one: ['|o', 'o|'],
  one_many: ['}|', '|{'],
  zero_many: ['}o', 'o{'],
}

function erDiagram(d: Diagram): string {
  const entities = d.nodes.filter((n) => n.type === 'entity')
  const ids = mermaidIds(entities)
  const lines = ['erDiagram']
  const word = (text: string, otherwise: string): string => {
    const name = withoutAccents(text.trim()).replace(/[^\w()[\]-]+/g, '_')
    return !name ? otherwise : /^[A-Za-z_]/.test(name) ? name : `_${name}`
  }
  for (const n of entities) {
    const id = ids.get(n.id)!
    const head = `  ${id}${n.label && n.label !== id ? `[${quoted(n.label)}]` : ''}`
    const columns = (n.data.columns ?? []).map((c) => {
      const keys = joined([c.pk && 'PK', c.fk != null && 'FK', c.unique && 'UK'], ', ')
      return `    ${joined([word(c.type, 'text'), word(c.name, 'column'), keys], ' ')}`
    })
    lines.push(...(columns.length ? [`${head} {`, ...columns, '  }'] : [head]))
  }
  for (const e of d.edges) {
    const ends = endsOf(e, ids)
    if (!ends) continue
    const left = CROWS_FEET[readCardinality(e.data.sourceCardinality)][0]
    const right = CROWS_FEET[readCardinality(e.data.targetCardinality)][1]
    lines.push(`  ${ends[0]} ${left}--${right} ${ends[1]} : ${quoted(e.label || 'ref')}`)
  }
  return lines.join('\n')
}

// ---- state diagram ----

function stateDiagram(d: Diagram): string {
  const ids = mermaidIds(d.nodes.filter((n) => n.type !== 'note'))
  const lines = ['stateDiagram-v2']
  for (const n of d.nodes) {
    const id = ids.get(n.id)
    if (!id) continue
    if (n.type === 'initial' || n.type === 'final') ids.set(n.id, '[*]')
    else if (n.type === 'choice') lines.push(`  state ${id} <<choice>>`)
    else lines.push(`  state ${quoted(n.label || n.id)} as ${id}`)
  }
  for (const e of d.edges) {
    const ends = endsOf(e, ids)
    if (!ends) continue
    const guard = e.data.guard?.replace(/^\[|\]$/g, '')
    const text = joined([e.data.trigger || e.label, guard && `[${guard}]`], ' ')
    lines.push(`  ${ends[0]} --> ${ends[1]}${text && ` : ${inline(text)}`}`)
  }
  return lines.join('\n')
}

// ---- sequence diagram ----

const FRAGMENTS: ReadonlySet<string> = new Set(['loop', 'alt', 'opt', 'par', 'critical', 'break'])

function sequenceDiagram(d: Diagram): string {
  const participants = d.nodes.filter((n) => n.type !== 'note')
  const ids = mermaidIds(participants)
  const lines = ['sequenceDiagram']
  for (const n of participants) lines.push(`  ${n.type === 'actor' ? 'actor' : 'participant'} ${ids.get(n.id)} as ${inline(n.label || n.id)}`)
  const messages = sortedMessages(d)
    .map((i) => d.edges[i]!)
    .filter((e) => endsOf(e, ids))
  const say = (e: Edge, indent: string): void => {
    const [from, to] = endsOf(e, ids)!
    const arrow = e.data.messageType === 'async' ? '-)' : e.data.messageType === 'reply' ? '-->>' : '->>'
    lines.push(`${indent}${from}${arrow}${to}: ${inline(e.label ?? '')}`)
  }
  for (const run of fragmentRuns(messages, (e) => e.data.fragment)) {
    if (!run.operands) {
      for (const e of run.messages) say(e, '  ')
      continue
    }
    run.operands.forEach(({ text, messages: said }, i) => {
      const { keyword, condition } = splitFragment(text)
      const known = i > 0 || FRAGMENTS.has(keyword.toLowerCase())
      lines.push(`  ${known ? `${keyword.toLowerCase()} ${inline(condition)}`.trimEnd() : `opt ${inline(text)}`}`)
      for (const e of said) say(e, '    ')
    })
    lines.push('  end')
  }
  return lines.join('\n')
}

// ---- flowchart ----

const SHAPES: Record<string, [open: string, close: string]> = {
  database: ['[(', ')]'],
  datastore: ['[(', ')]'],
  decision: ['{', '}'],
  choice: ['{', '}'],
  diamond: ['{', '}'],
  start: ['([', '])'],
  end: ['([', '])'],
  person: ['([', '])'],
  usecase: ['([', '])'],
  ellipse: ['([', '])'],
  rounded: ['(', ')'],
  process: ['((', '))'],
  'api-gateway': ['{{', '}}'],
  broker: ['[[', ']]'],
  queue: ['[[', ']]'],
  client: ['[/', '/]'],
  'input-output': ['[/', '/]'],
  parallelogram: ['[/', '/]'],
  manual: ['[\\', '/]'],
  subprocess: ['[[', ']]'],
  'call-activity': ['[[', ']]'],
  gateway: ['{', '}'],
  connector: ['((', '))'],
  commit: ['((', '))'],
  'start-event': ['((', '))'],
  'intermediate-event': ['((', '))'],
  'end-event': ['(((', ')))'],
  'epc-event': ['{{', '}}'],
  hexagon: ['{{', '}}'],
  topic: ['([', '])'],
  idea: ['(', ')'],
  concept: ['(', ')'],
  task: ['(', ')'],
  nas: ['[(', ')]'],
  'iso-database': ['[(', ')]'],
}

function nodeText(n: Node): string {
  const { data } = n
  const lines = ((): (string | null | undefined | false)[] => {
    switch (n.type) {
      case 'layer':
      case 'block':
        return [n.label, data.layer !== n.label && data.layer, repeatText(data.repeat), data.outShape]
      case 'part':
        return [n.label, data.partNumber]
      case 'ip':
        return [n.label, data.vendorIp]
      case 'process':
        return [data.number, n.label]
      case 'datastore':
        return [joined([data.number, n.label], ' | ')]
      case 'package':
        return [`«package» ${n.label}`]
      default:
        return [n.label, data.technology && `[${data.technology}]`]
    }
  })()
  return joined(lines, '\n') || n.id
}

const flowEdgeText = (e: Edge): string => joined([stereo(e.type), e.label || e.data.trigger, e.data.technology && `[${e.data.technology}]`], ' ')

function flowchart(d: Diagram): string {
  const kind = Diagram.kind(d)
  const hardware = Kind.isHardware(kind)
  const asked = (d.meta as { direction?: unknown } | null | undefined)?.direction
  const direction = typeof asked === 'string' && /^(LR|RL|TB|TD|BT)$/.test(asked) ? asked : ['ux-flow', 'high-level', 'nn-architecture'].includes(kind) ? 'TD' : 'LR'
  const ids = mermaidIds(d.nodes)
  const lines = [`flowchart ${direction}`]

  const parents = parentMap(d)
  const inside = Map.groupBy(d.nodes, (n) => parents.get(n.id) ?? null)
  const write = (n: Node, indent: string): void => {
    const id = ids.get(n.id)!
    const members = inside.get(n.id)
    if (members) {
      lines.push(`${indent}subgraph ${id} [${quoted(joined([n.label, repeatText(n.data.repeat)], ' ') || n.id)}]`)
      for (const m of members) write(m, `${indent}  `)
      lines.push(`${indent}end`)
    } else {
      const [open, close] = SHAPES[n.type] ?? ['[', ']']
      lines.push(`${indent}${id}${open}${quoted(nodeText(n))}${close}`)
    }
  }
  for (const n of inside.get(null) ?? []) write(n, '  ')

  for (const e of d.edges) {
    const ends = endsOf(e, ids)
    if (!ends) continue
    const text = hardware ? hwEdgeText(e) : flowEdgeText(e)
    const arrow = DASHED_EDGES.has(e.type) ? '-.->' : e.data.bus === 'power' ? '==>' : e.type === 'line' || e.type === 'association' ? '---' : '-->'
    lines.push(`  ${ends[0]} ${arrow}${text ? `|${quoted(text)}|` : ''} ${ends[1]}`)
  }
  return lines.join('\n')
}
