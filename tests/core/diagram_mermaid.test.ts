import { describe, expect, it } from 'vitest'
import { native, toMermaid } from '../../src/core/diagrams/mermaid'
import { Diagram, type Edge, type Node } from '../../src/core/diagrams/model'
import { parse } from '../../src/core/mermaid_parse'

const node = (id: string, type: string, label = id, data: Node['data'] = {}): Node => ({ id, type, label, data })
const edge = (source: string, target: string, type: string, label?: string, data: Edge['data'] = {}): Edge => ({ id: `${source}-${target}`, source, target, type, label, data })
const diagram = (kind: string, nodes: Node[], edges: Edge[] = []): Diagram => ({ ...Diagram.default(), kind, nodes, edges })
const lines = (d: Diagram): string[] => toMermaid(d).split('\n').map((l) => l.trim())

it('writes ER diagrams with every way to say how many', () => {
  const d = diagram(
    'erd',
    [
      node('users', 'entity', 'Kullanıcılar', { columns: [{ name: 'id', type: 'uuid', pk: true, unique: true }, { name: 'full name', type: 'varchar(80)' }, { name: 'org', type: '', fk: '' }] }),
      node('orders', 'entity'),
    ],
    [
      edge('users', 'orders', 'relationship', 'places', { sourceCardinality: '1', targetCardinality: '0..*' }),
      edge('users', 'orders', 'relationship', undefined, { sourceCardinality: 'zero or one', targetCardinality: 'M' }),
      edge('users', 'orders', 'relationship', undefined, { sourceCardinality: 'exactly one', targetCardinality: '1..5' }),
      edge('users', 'gone', 'relationship'),
    ],
  )
  expect(lines(d)).toEqual([
    'erDiagram',
    'users["Kullanıcılar"] {',
    'uuid id PK, UK',
    'varchar(80) full_name',
    'text org FK',
    '}',
    'orders',
    'users ||--o{ orders : "places"',
    'users |o--|{ orders : "ref"',
    'users ||--|{ orders : "ref"',
  ])
})

it('writes class diagrams with members, marks and labels', () => {
  const d = diagram(
    'uml-class',
    [
      node('a-b', 'class', 'Repo<T>', { abstract: true, attributes: [{ name: 'items', type: 'List<T>', visibility: '-', static: true }], methods: [{ name: 'find', params: 'id: string', returns: 'T', visibility: '+', abstract: true }] }),
      node('a_b', 'enum', 'State', { values: ['on', 'off'] }),
      node('Empty', 'class'),
      node('n', 'note', 'Read "this"'),
    ],
    [edge('a-b', 'a_b', 'aggregation', 'has', { targetCardinality: '*' }), edge('Empty', 'a-b', 'inheritance')],
  )
  expect(lines(d)).toEqual([
    'classDiagram',
    'class a_b["Repo#lt;T#gt;"] {',
    '<<abstract>>',
    '-items : List~T~$',
    '+find(id: string) T*',
    '}',
    'class a_b_2["State"] {',
    '<<enumeration>>',
    'on',
    'off',
    '}',
    'class Empty',
    'a_b o-- "*" a_b_2 : has',
    'Empty --|> a_b',
    'note "Read #quot;this#quot;"',
  ])
})

it('writes state diagrams with ids Mermaid accepts', () => {
  const d = diagram(
    'uml-state',
    [node('s0', 'initial'), node('order-open', 'state', 'Open: waiting'), node('state', 'choice'), node('end', 'final')],
    [edge('s0', 'order-open', 'transition'), edge('order-open', 'state', 'transition', 'pay', { guard: '[paid]' }), edge('state', 'end', 'transition', 'x', { trigger: 'close; now' })],
  )
  expect(lines(d)).toEqual([
    'stateDiagram-v2',
    'state "Open: waiting" as order_open',
    'state state_ <<choice>>',
    '[*] --> order_open',
    'order_open --> state_ : pay [paid]',
    'state_ --> [*] : close#59; now',
  ])
})

describe('sequence diagrams', () => {
  it('keeps fragments that Mermaid can read', () => {
    const d = diagram(
      'uml-sequence',
      [node('web', 'participant', 'Web app'), node('user', 'actor')],
      [
        edge('user', 'web', 'message', 'open', { order: 2, fragment: 'alt [first visit]' }),
        edge('web', 'user', 'message', 'page', { order: 3, messageType: 'reply', fragment: 'else' }),
        edge('user', 'web', 'message', 'hello', { order: 1 }),
        edge('user', 'web', 'message', 'again', { order: 4, messageType: 'async', fragment: 'retry 3 times' }),
      ],
    )
    expect(lines(d)).toEqual([
      'sequenceDiagram',
      'participant web as Web app',
      'actor user as user',
      'user->>web: hello',
      'alt first visit',
      'user->>web: open',
      'else',
      'web-->>user: page',
      'end',
      'opt retry 3 times',
      'user-)web: again',
      'end',
    ])
  })

  it('reads back what it writes', () => {
    const d = diagram('uml-sequence', [node('a', 'participant', 'Ayşe'), node('b', 'actor', 'Bob')], [
      edge('a', 'b', 'message', 'merhaba: nasılsın?', { order: 1, messageType: 'sync', fragment: 'loop every day' }),
      edge('b', 'a', 'message', 'iyiyim', { order: 2, messageType: 'reply' }),
    ])
    const back = parse(toMermaid(d))!
    expect(back.nodes).toEqual(d.nodes)
    expect(back.edges.map(({ id: _, ...e }) => e)).toEqual(d.edges.map(({ id: _, ...e }) => e))
  })
})

describe('flowcharts', () => {
  it('writes frames, shapes and ids that are no keywords', () => {
    const d = diagram(
      'high-level',
      [
        node('end', 'service', 'API', { technology: 'Go' }),
        node('db 1', 'database', 'Orders "main"'),
        node('net', 'zone', 'Private', { contains: ['db 1', 'inner'] }),
        node('inner', 'zone', 'Inner', { contains: ['q'] }),
        node('q', 'queue'),
      ],
      [edge('end', 'db 1', 'uses', 'reads\nwrites'), edge('end', 'q', 'publish'), edge('end', 'gone', 'uses')],
    )
    expect(lines(d)).toEqual([
      'flowchart TD',
      'end_["API<br/>[Go]"]',
      'subgraph net ["Private"]',
      'db_1[("Orders #quot;main#quot;")]',
      'subgraph inner ["Inner"]',
      'q[["q"]]',
      'end',
      'end',
      'end_ -->|"reads<br/>writes"| db_1',
      'end_ -.->|"«publish»"| q',
    ])
  })

  it('reads back what it writes', () => {
    const d = diagram('ux-flow', [node('a', 'start', 'Başla'), node('b', 'decision', 'A & B --> "C"?'), node('z', 'zone', 'Frame', { contains: ['b'] })], [
      edge('a', 'b', 'navigate', 'x|y; <z>'),
      edge('b', 'a', 'dependency'),
    ])
    d.meta = { direction: 'RL' }
    const back = parse(toMermaid(d))!
    const key = (n: Node): string => n.id
    expect(back.nodes.toSorted((x, y) => key(x).localeCompare(key(y)))).toEqual(d.nodes)
    expect(back.edges.map((e) => [e.source, e.target, e.type, e.label])).toEqual(d.edges.map((e) => [e.source, e.target, e.type, e.label]))
    expect(back.meta).toEqual(d.meta)
  })
})

it('says which kinds have a notation of their own', () => {
  expect(['uml-class', 'erd', 'uml-state', 'uml-sequence', 'ux-flow', 'freeform'].map((k) => native(k as 'erd'))).toEqual([true, true, true, true, false, false])
})
