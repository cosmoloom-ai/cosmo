import { describe, expect, it } from 'vitest'
import { Rect } from '../../src/core/diagrams/geometry'
import { Group, Kind } from '../../src/core/diagrams/kinds'
import { arrangeAll, arrangeForView } from '../../src/core/diagrams/layout'
import { Diagram, type Pos } from '../../src/core/diagrams/model'
import { normalize, problems } from '../../src/core/diagrams/rules'
import type { Prim, Scene } from '../../src/core/diagrams/scene'
import { Palette, toSvg } from '../../src/core/diagrams/svg'
import { terminals } from '../../src/core/diagrams/terminals'
import { table } from '../../src/core/i18n'
import { EXAMPLES } from '../fixtures/diagram_examples'
import { diagram, edge, node, scene } from './util/diagram'

/** The example of a kind as the app shows it. */
function shown(kind: Kind): { d: Diagram; s: Scene; r: (id: string) => Rect; route: (source: string, target: string) => Pos[] } {
  const [d] = arrangeForView(EXAMPLES.find((one) => one.kind === kind)!)
  const s = scene(d)
  return { d, s, r: (id) => s.boxes.get(id)!.r, route: (source, target) => s.routes[d.edges.findIndex((e) => e.source === source && e.target === target)]!.pts }
}
const texts = (s: Scene): string[] => s.items.flatMap((i) => (i.kind === 'text' ? [i.text] : []))
const middle = (r: Rect): Pos => Rect.center(r)

describe('every kind', () => {
  it('has a name, a line about it, an icon and names for all it holds, in both languages', () => {
    for (const language of ['en', 'tr']) {
      const words = table('core', language)
      const wanted = [
        ...Group.all().map(Group.key),
        ...Kind.all().flatMap((kind) => [Kind.key(kind), `${Kind.key(kind)}.desc`, ...Kind.rules(kind).nodes.map((type) => `dnode.${type}`), ...Kind.rules(kind).edges.map((type) => `dedge.${type}`)]),
      ]
      expect(wanted.filter((key) => !words[key]?.trim()), language).toEqual([])
      const names = Kind.all().map((kind) => words[Kind.key(kind)])
      expect(new Set(names).size, language).toBe(names.length)
    }
  })

  it.each(EXAMPLES.map((d) => [`${d.kind}, ${d.title}`, d] as const))('%s: follows its rules, survives its file and is drawn whole', (_, d) => {
    expect(problems(d)).toEqual([])
    const read = Diagram.from(JSON.parse(Diagram.toText(d)))
    expect(Diagram.toJson(read)).toEqual(Diagram.toJson(d))
    normalize(read)
    expect(read.nodes.map((n) => n.label)).toEqual(d.nodes.map((n) => n.label))
    const s = scene(arrangeForView(read)[0])
    expect([...s.boxes.keys()].toSorted()).toEqual(d.nodes.map((n) => n.id).toSorted())
    expect(s.routes).toHaveLength(d.edges.length)
    for (const palette of [Palette.light(), Palette.dark()]) expect(toSvg(s, palette, d.title, null, () => null).svg).not.toMatch(/NaN|undefined|Infinity/)
  })
})

describe('a message on the wire', () => {
  it('is a table with the place of each field, beside its number and its size', () => {
    const { s, r } = shown('protocol')
    expect(texts(s)).toEqual(expect.arrayContaining(['SetSpeed', '0x01 · 13 B', '0', '4', '5', '9', 'uint32', 'no', 'LE', 'number of the message', '0x02 · 6 + length B', '4.1', 'uint8[length]']))
    const inside = s.items.filter((i): i is Extract<Prim, { kind: 'text' }> => i.kind === 'text' && Rect.contains(r('set'), i.x + 1, i.y + 1))
    for (const i of inside) expect(i.x + (i.align === 'left' ? 0 : i.w)).toBeLessThanOrEqual(Rect.right(r('set')))
  })

  it('is read from lines, one text or mappings', () => {
    const packet = (fields: unknown): unknown => Diagram.from({ kind: 'protocol', nodes: [{ id: 'p', type: 'packet', label: 'P', data: { fields } }] }).nodes[0]!.data.fields
    const lines = ['uint32 no little "bu veri numarasi"', 'int8 control - "control"']
    expect(packet(lines)).toEqual(lines)
    expect(packet(lines.join('\n'))).toEqual(lines)
    expect(packet([{ type: 'uint32', name: 'no', endian: 'little', description: 'bu veri numarasi' }, { type: 'int8', name: 'control', note: 'control' }])).toEqual(lines)
  })
})

describe('symbols of circuits', () => {
  it('are joined at their terminals, which turn with them', () => {
    const { d, r, route } = shown('circuit')
    const pin = (id: string, name: string): Pos => {
      const { x, y } = terminals(Diagram.node(d, id)!, r(id)).find((t) => t.name === name)!
      return { x, y }
    }
    expect(route('s', 'r')[0]).toMatchObject(pin('s', '2'))
    expect(route('s', 'r').at(-1)).toMatchObject(pin('r', '1'))
    expect(route('d', 'q').at(-1)).toMatchObject(pin('q', 'C'))
    const turned = (rotation: number): string[] => terminals(node('r', 'resistor', { rotation }), { x: 0, y: 0, w: 90, h: 90 }).map((t) => `${t.name} ${t.side}`)
    expect([0, 90, 180, 270].map(turned)).toEqual([['1 l', '2 r'], ['1 t', '2 b'], ['1 r', '2 l'], ['1 b', '2 t']])
  })

  it('have a place for each input of a gate at its left, and one for a clock', () => {
    const { r, route } = shown('logic')
    const [a, b] = [route('a', 'x1').at(-1)!, route('b', 'x1').at(-1)!]
    expect(Math.abs(a.y - b.y)).toBeGreaterThan(8)
    for (const end of [a, b]) expect(end.x).toBeLessThan(middle(r('x1')).x)
    expect(route('x1', 'x2')[0]!.x).toBeGreaterThan(middle(r('x1')).x)
    const rtl = shown('rtl')
    const clk = terminals(Diagram.node(rtl.d, 'r')!, rtl.r('r')).find((t) => t.name === 'CLK')!
    expect(rtl.route('clk', 'r').at(-1)).toMatchObject({ x: clk.x, y: clk.y })
  })

  it('may stay without a name', () => {
    const d = diagram('logic', [node('g', 'and', {}, { label: '' }), node('a', 'input', {}, { label: '' })])
    normalize(d)
    expect(d.nodes.map((n) => n.label)).toEqual(['', 'a'])
  })
})

describe('places that say something', () => {
  it('a rack has its devices in their units, those without one from the top', () => {
    const { r } = shown('rack')
    expect(['sw', 'web', 'nas', 'ups'].map((id) => r(id).y)).toEqual(['sw', 'web', 'nas', 'ups'].map((id) => r(id).y).toSorted((a, b) => a - b))
    expect(r('web').h).toBeCloseTo(2 * r('sw').h, 0)
    expect(r('nas').h).toBeCloseTo(4 * r('sw').h, 0)
    // from unit 8 to unit 4, that is 4 high, there is nothing between
    expect(r('nas').y).toBeCloseTo(Rect.bottom(r('web')), 0)
    expect(r('pp').y).toBeLessThan(r('fw').y)
    expect(r('pp').y).toBeCloseTo(r('sw').y, 0)
  })

  it('a branch has a row, a commit is on the one of its branch and after the one before it', () => {
    const { r } = shown('gitflow')
    for (const [commit, branch] of [['c1', 'main'], ['v1', 'main'], ['c2', 'develop'], ['c5', 'develop'], ['c3', 'feature'], ['c4', 'feature']]) expect(Math.abs(middle(r(commit!)).y - middle(r(branch!)).y), commit).toBeLessThan(1)
    expect(['c1', 'c2', 'c3', 'c4', 'c5', 'v1'].map((id) => r(id).x)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'v1'].map((id) => r(id).x).toSorted((a, b) => a - b))
  })

  it('lanes lie below each other, as long as each other', () => {
    const { r } = shown('swimlane')
    for (const [a, b] of [['l1', 'l2'], ['l2', 'l3']]) {
      expect(Rect.bottom(r(a!))).toBeCloseTo(r(b!).y, 0)
      expect([r(b!).x, r(b!).w]).toEqual([r(a!).x, r(a!).w])
    }
  })

  it('cards stand below each other in columns beside each other', () => {
    const { r } = shown('kanban')
    expect(new Set(['todo', 'doing', 'done'].map((id) => r(id).y)).size).toBe(1)
    expect(r('todo').x).toBeLessThan(r('doing').x)
    expect(r('doing').x).toBeLessThan(r('done').x)
    expect(r('a').x).toBe(r('b').x)
    expect(Rect.bottom(r('a'))).toBeLessThan(r('b').y)
  })

  it('the fields of a business model and of a SWOT have the places everybody knows', () => {
    const { r } = shown('business-model-canvas')
    const [partners, activities, resources, value, relations, channels, segments, cost, revenue] = Array.from({ length: 9 }, (_, i) => r(`s${i}`))
    expect([partners, activities, value, relations, segments].map((one) => one!.x)).toEqual([partners, activities, value, relations, segments].map((one) => one!.x).toSorted((a, b) => a - b))
    expect([resources!.x, channels!.x]).toEqual([activities!.x, relations!.x])
    expect(resources!.y).toBeGreaterThan(activities!.y)
    expect(cost!.y).toBeGreaterThanOrEqual(Rect.bottom(partners!))
    expect(cost!.y).toBe(revenue!.y)
    const swot = shown('swot').r
    expect([swot('s').y, swot('s').x]).toEqual([swot('w').y, swot('o').x])
    expect([swot('t').x, swot('t').y]).toEqual([swot('w').x, swot('o').y])
  })

  it('a mind map grows to both sides, a tree downwards, a circle round its middle', () => {
    const map = shown('mind-map').r
    const x = middle(map('h')).x
    expect(['g', 's', 'e', 'p'].map((id) => Math.sign(middle(map(id)).x - x)).toSorted()).toEqual([-1, -1, 1, 1])
    for (const [parent, child] of [['g', 'g1'], ['p', 'p2']]) expect(Math.abs(middle(map(child!)).x - x)).toBeGreaterThan(Math.abs(middle(map(parent!)).x - x))
    const tree = shown('tree').r
    for (const [parent, child] of [['s', 'c'], ['s', 'r'], ['c', 'd'], ['c', 't']]) expect(tree(child!).y).toBeGreaterThan(Rect.bottom(tree(parent!)))
    expect(middle(tree('c')).x).toBeCloseTo((middle(tree('d')).x + middle(tree('t')).x) / 2, 0)
    const ring = shown('circular-flow').r
    const all = ['p', 'd', 'c', 'a'].map((id) => middle(ring(id)))
    const centre = { x: all.reduce((sum, at) => sum + at.x, 0) / 4, y: all.reduce((sum, at) => sum + at.y, 0) / 4 }
    expect(all[0]!.y).toBeLessThan(centre.y)
    expect(all[1]!.x).toBeGreaterThan(centre.x)
    expect(all[2]!.y).toBeGreaterThan(centre.y)
    expect(all[3]!.x).toBeLessThan(centre.x)
  })

  it.each(['floorplan', 'wireframe', 'infographic'] as const)('%s: nothing is moved, whatever lies on what', (kind) => {
    const given = EXAMPLES.find((d) => d.kind === kind)!
    const { d } = shown(kind)
    expect(d.nodes.map((n) => n.position)).toEqual(given.nodes.map((n) => n.position))
  })

  it('bonds have one length, and are doubled where they are', () => {
    const { d, r, s } = shown('structural-formula')
    const lengths = d.edges.map((e) => Math.hypot(middle(r(e.source)).x - middle(r(e.target)).x, middle(r(e.source)).y - middle(r(e.target)).y))
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThan(Math.min(...lengths) * 0.35)
    const lines = (id: string): number => s.items.slice(...((part) => [part.from, part.to] as const)(s.parts.find((p) => p.what === 'line' && p.of === id)!)).length
    expect(lines(d.edges[0]!.id)).toBeGreaterThan(lines(d.edges[1]!.id))
  })

  it('a kind whose places are laid down can still be arranged again', () => {
    for (const kind of ['kanban', 'mind-map', 'gitflow', 'swimlane'] as const) {
      const d = arrangeAll(shown(kind).d)
      expect(d.nodes.map((n) => n.position), kind).toEqual(shown(kind).d.nodes.map((n) => n.position))
    }
  })
})

it('a circle of edges stops no kind from being drawn', () => {
  for (const kind of Kind.all()) {
    const { nodes, edges } = Kind.rules(kind)
    const d = diagram(kind, ['a', 'b', 'c'].map((id) => node(id, nodes[0]!, { duration: 1, value: '1' })), [['a', 'b'], ['b', 'c'], ['c', 'a'], ['a', 'a']].map(([from, to]) => edge(from!, to!, edges[0]!, { value: 1, order: 1 })))
    expect(scene(arrangeForView(d)[0]).boxes.size, kind).toBe(3)
  }
})
