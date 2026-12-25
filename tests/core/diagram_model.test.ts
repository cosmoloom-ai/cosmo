import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { membersOf, parentMap, renumber, sortedMessages } from '../../src/core/diagrams/graph'
import { uniqueId } from '../../src/core/diagrams/ids'
import { Group, Kind } from '../../src/core/diagrams/kinds'
import { columnsToText, linesToList, membersToText, textToColumns, textToMembers } from '../../src/core/diagrams/members'
import { Diagram } from '../../src/core/diagrams/model'
import { normalize, problems } from '../../src/core/diagrams/rules'
import { diagram, edge, fixture, node, sample } from './util/diagram'

describe('reading a file', () => {
  it('takes the fields of older files and writes the ones of today', () => {
    const d = Diagram.from({
      version: 1,
      kind: 'uml-class',
      title: 'T',
      nodes: [
        { id: 'z', type: 'package', label: 'P' },
        { id: 'a', type: 'class', label: 'Order', details: ['id: UUID', '---', '+total(): Money'], parent: 'z', tech: 'postgresql', x: 10, y: 20 },
      ],
      edges: [{ from: 'a', to: 'z', type: 'dependency', label: '' }],
    })
    expect(d.nodes[1]).toMatchObject({
      position: { x: 10, y: 20 },
      data: { attributes: [{ name: 'id', type: 'UUID' }], methods: [{ name: 'total', returns: 'Money', visibility: '+' }], tech: 'postgresql' },
    })
    expect(d.nodes[0]!.data.contains).toEqual(['a'])
    expect(d.edges[0]).toMatchObject({ source: 'a', target: 'z' })
    expect(d.edges[0]!.id, 'edges get ids').not.toBe('')
    const text = Diagram.toText(d)
    expect(text).toContain('"source"')
    for (const old of ['"from"', 'details', '"parent"', '"x": 10,\n      "y": 20,\n      "']) expect(text).not.toContain(old)
  })

  it('keeps what it does not know, nulls and the version', () => {
    const raw = {
      version: 3,
      kind: 'nn-architecture',
      title: 'M',
      nodes: [{ id: 'l', type: 'layer', label: 'fc', shine: true, data: { outShape: null, paramCount: 9408, mine: 'x' } }],
      edges: [],
      model: { totalParams: null, later: [1] },
      custom: 1,
    }
    expect(Diagram.toJson(Diagram.from(raw))).toEqual(raw)
  })

  it.each(['ux-flow', 'containers', 'data-flow-placed'])('writes %s back as it was', (name) => {
    const d = fixture(name)
    expect(Diagram.from(JSON.parse(Diagram.toText(d)))).toEqual(d)
  })

  it('turns fields of another shape into the right one, or leaves only them out', () => {
    const d = Diagram.from({
      kind: 'high-level',
      title: ['Two', 'parts'],
      version: 'one',
      meta: 7,
      nodes: [
        { id: 'api', type: 'service', label: 42, data: { technology: ['Python', 'FastAPI'], responsibilities: 'Serve the API', columns: 7 } },
        { id: 5, type: 'database', label: 'DB', position: 'top', data: 'none' },
        'not a node',
      ],
      edges: [{ source: 'api', target: 5, type: 'uses', label: 1, data: { order: 'first' } }],
    })
    expect(d.nodes).toHaveLength(2)
    expect(d.nodes[0]).toMatchObject({ label: '42', data: { technology: 'Python, FastAPI', responsibilities: ['Serve the API'] } })
    expect(d.nodes[0]!.data.columns ?? []).toEqual([])
    expect(d.nodes[1]).toMatchObject({ id: '5', label: 'DB' })
    expect(d.nodes[1]!.position).toBeUndefined()
    expect(d.edges[0]).toMatchObject({ source: 'api', target: '5', label: '1' })
    expect(problems(d)).toEqual([])
  })

  it('gives every edge an id of its own', () => {
    const edges = Diagram.from({ nodes: [], edges: [{ id: 'e', source: 'a', target: 'b' }, { id: 'e', source: 'b', target: 'c' }, { source: 'a', target: 'b' }, { source: 'a', target: 'b' }] }).edges
    expect(new Set(edges.map((e) => e.id)).size).toBe(4)
    expect(edges[0]!.id).toBe('e')
  })

  it('refuses only what is no diagram at all', () => {
    for (const raw of [null, [], 'text', {}, { name: 'cosmo', version: '1.0.0' }, { nodes: {} }, { kind: 'erd', edges: 'none' }]) expect(() => Diagram.from(raw)).toThrow('not a Cosmo diagram')
    expect(Diagram.from({ kind: 'erd' }).nodes).toEqual([])
  })
})

describe('the rules of a kind', () => {
  it('say what is wrong with a file', () => {
    const d = diagram('dataflow', [node('a', 'process'), node('b', 'datastore'), node('c', 'datastore'), node('d', 'service')], [edge('a', 'b', 'dataflow'), edge('b', 'c', 'dataflow'), edge('a', 'gone', 'dataflow'), edge('a', 'c', 'uses')])
    expect(problems(d)).toEqual([
      'd: node type "service" is not part of this kind',
      'b-c: a data flow must start or end at a process',
      'a-gone: an end is missing',
      'a-c: edge type "uses" is not part of this kind',
    ])
    expect(problems(diagram('spider', []))).toEqual(['unknown kind "spider"'])
    for (const kind of Kind.all()) if (kind !== 'dataflow') expect(problems(sample(kind)), kind).toEqual([])
  })

  it('turn an agent’s drawing into one that follows them', () => {
    const d = diagram(
      'x',
      [node('n2', 'zone', { contains: ['a', 'gone', 'n2'] }), node('a', 'bogus', {}, { label: ' ' }), node('a', 'service'), node('', 'service')],
      [edge('a', 'gone', 'uses'), edge('a', 'n2', 'bogus')],
    )
    d.kind = 'microservice'
    normalize(d)
    expect(d.nodes.map((n) => n.id)).toEqual(['n2', 'a', 'n3', 'n4'])
    expect(d.nodes[1]).toMatchObject({ type: 'service', label: 'a' })
    expect(d.nodes[0]!.data.contains).toEqual(['a'])
    expect(d.edges.map((e) => [e.source, e.target, e.type])).toEqual([['a', 'n2', Kind.rules('microservice').edges[0]]])
  })

  it('every kind belongs to a group and has a name', () => {
    expect(Kind.all()).toHaveLength(83)
    for (const kind of Kind.all()) {
      expect(Kind.fromId(kind)).toBe(kind)
      expect(Group.all()).toContain(Kind.group(kind))
    }
    for (const group of Group.all()) expect(Kind.all().some((kind) => Kind.group(kind) === group), group).toBe(true)
    expect(Kind.fromId('toString')).toBeNull()
  })
})

describe('frames and messages', () => {
  it('a box is in the first frame that lists it, and no frame is inside itself', () => {
    const d = diagram('high-level', [node('x', 'zone', { contains: ['y', 'a'] }), node('y', 'zone', { contains: ['x', 'a', 'b'] }), node('a', 'service'), node('b', 'service')])
    expect([...parentMap(d)]).toEqual([['y', 'x'], ['a', 'x'], ['b', 'y']])
    expect(membersOf(d, 'x')).toEqual(['y', 'a', 'b'])
  })

  it('messages without a number come last and get one', () => {
    const d = diagram('uml-sequence', [], [edge('a', 'b', 'message'), edge('b', 'a', 'message', { order: 2 }), edge('a', 'c', 'message', { order: 1 })])
    expect(sortedMessages(d)).toEqual([2, 1, 0])
    renumber(d)
    expect(d.edges.map((e) => e.data.order)).toEqual([3, 2, 1])
  })

  it('new ids are plain letters and collide with none', () => {
    expect(uniqueId('Sipariş İşleme', new Set())).toMatch(/^[A-Za-z0-9_-]+$/)
    const first = uniqueId('Order', new Set())
    expect(uniqueId('Order', new Set([first]))).not.toBe(first)
  })
})

describe('text fields of the inspector', () => {
  it.each([
    [false, '+ id: UUID\n- total: Money = 0\n# static count: number'],
    [true, '+ pay(amount: Money): Payment\n- check()\n+ all(cb: (e: Event) => void): void'],
  ])('members go to text and back (methods: %s)', (methods, text) => {
    const members = textToMembers(text, methods)
    expect(members).toHaveLength(3)
    expect(textToMembers(membersToText(members, methods), methods)).toEqual(members)
  })

  it('columns go to text and back', () => {
    const columns = textToColumns('id uuid PK\ntenant_id uuid FK=tenants.id\nnote varchar(50) NULL\ntotal numeric(10, 2) UNIQUE DEFAULT=0')
    expect(columns).toMatchObject([
      { name: 'id', type: 'uuid', pk: true },
      { name: 'tenant_id', type: 'uuid', fk: 'tenants.id' },
      { name: 'note', type: 'varchar(50)', nullable: true },
      { name: 'total', type: 'numeric(10, 2)', unique: true, default: '0' },
    ])
    expect(textToColumns(columnsToText(columns))).toEqual(columns)
  })

  it('an empty list is none', () => {
    expect(linesToList(' a \n\n b')).toEqual(['a', 'b'])
    expect(linesToList('\n ')).toBeNull()
  })
})

it('what the window imports needs no Node', () => {
  const core = path.join(import.meta.dirname, '../../src/core')
  const seen = new Set<string>()
  const enter = (file: string): void => {
    if (seen.has(file)) return
    seen.add(file)
    for (const [, from] of fs.readFileSync(file, 'utf8').matchAll(/^(?:import|export)(?! type)[^'"]*?from '([^']+)'/gm)) {
      expect(from, file).toMatch(/^\./)
      const target = path.resolve(path.dirname(file), from!)
      enter(fs.existsSync(`${target}.ts`) ? `${target}.ts` : path.join(target, 'index.ts'))
    }
  }
  for (const name of ['model', 'kinds', 'graph', 'rules', 'members', 'ids', 'blank', 'shapes', 'terminals', 'layout/index', 'route/index', 'scene/index', 'size', 'text', 'svg', 'nn', 'hw', 'mermaid', 'icons/match', 'icons/svg', 'icon_names']) enter(path.join(core, `diagrams/${name}.ts`))
  enter(path.join(core, 'mermaid_parse.ts'))
  expect(seen.size).toBeGreaterThan(40)
})
