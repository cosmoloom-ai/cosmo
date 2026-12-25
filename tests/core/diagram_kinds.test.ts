import { describe, expect, it } from 'vitest'
import { Rect } from '../../src/core/diagrams/geometry'
import { Group, Kind } from '../../src/core/diagrams/kinds'
import { arrangeAll, arrangeForView } from '../../src/core/diagrams/layout'
import { Diagram, type Pos } from '../../src/core/diagrams/model'
import { normalize, problems } from '../../src/core/diagrams/rules'
import type { Prim, Route, Scene } from '../../src/core/diagrams/scene'
import { Palette, toSvg } from '../../src/core/diagrams/svg'
import { terminals } from '../../src/core/diagrams/terminals'
import { table } from '../../src/core/i18n'
import { EXAMPLES } from '../fixtures/diagram_examples'
import { diagram, edge, labelRect, node, scene } from './util/diagram'

/** The example of a kind as the app shows it. */
function shown(kind: Kind, nth = 0): { d: Diagram; s: Scene; r: (id: string) => Rect; route: (source: string, target: string) => Pos[] } {
  const [d] = arrangeForView(EXAMPLES.filter((one) => one.kind === kind)[nth]!)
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

describe('radio', () => {
  const flashes = (s: Scene): Rect[] => s.items.flatMap((i) => (i.kind === 'path' && i.fill?.ink === 's4' ? [Rect.bounds([...i.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y), w: 0, h: 0 })))!] : []))

  it('links have a flash each, beside their label', () => {
    for (const kind of ['wireless-network', 'rf-bench'] as const) {
      const { d, s } = shown(kind)
      const all = flashes(s)
      expect(all).toHaveLength(d.edges.filter((e) => e.type === 'radio').length)
      for (const label of s.routes.flatMap((r) => labelRect(r) ?? [])) for (const flash of all) expect(Rect.intersects(flash, label), kind).toBe(false)
    }
  })

  it('goes straight from antenna to antenna, and a signal over their feeds', () => {
    const d = diagram('rf-bench', [node('pa', 'amplifier'), node('tx', 'antenna'), node('rx', 'antenna'), node('lna', 'amplifier')], [edge('pa', 'tx', 'rf'), edge('tx', 'rx', 'radio'), edge('rx', 'lna', 'rf')])
    const s = scene(arrangeAll(d))
    const [feed, air, out] = s.routes as [Route, Route, Route]
    const foot = (id: string): Pos => ({ x: middle(s.boxes.get(id)!.r).x, y: Rect.bottom(s.boxes.get(id)!.r) })
    expect([feed.pts.at(-1), out.pts[0]]).toEqual([foot('tx'), foot('rx')])
    // Its name is above it, not in the way.
    expect(air.curve).toBe(true)
    for (const i of s.items) if (i.kind === 'text' && ['tx', 'rx'].includes(i.text)) expect(i.y + 14).toBeLessThan(air.pts[0]!.y)
    expect(air.pts[0]!.y).toBeCloseTo(air.pts.at(-1)!.y)
  })

  it('an oscillator feeds the LO of a mixer', () => {
    const { d, r, route } = shown('rf-bench')
    const lo = terminals(Diagram.node(d, 'mix')!, r('mix')).find((t) => t.name === 'LO')!
    expect(route('lo', 'mix').at(-1)).toMatchObject({ x: lo.x, y: lo.y })
    // Its name is above it: below, the oscillator's line comes in.
    const s = scene(diagram('rf-bench', [{ ...node('m', 'mixer'), position: { x: 0, y: 0 } }]))
    const name = s.items.find((i): i is Extract<Prim, { kind: 'text' }> => i.kind === 'text')!
    expect(name.y).toBeLessThan(middle(s.boxes.get('m')!.r).y - 22)
  })

  it('a cell leaves its corners out, but none of its members', () => {
    const { d, r } = shown('wireless-network')
    const cells = d.nodes.filter((n) => n.type === 'cell')
    expect(cells).toHaveLength(4)
    for (const cell of cells) {
      const { x, y, w, h } = r(cell.id)
      const round = Math.min(110, w / 2, h / 2)
      for (const m of cell.data.contains!.map(r)) for (const [px, py] of [[m.x, m.y], [Rect.right(m), m.y], [m.x, Rect.bottom(m)], [Rect.right(m), Rect.bottom(m)]] as const) {
        const [dx, dy] = [Math.max(0, x + round - px, px - (x + w - round)), Math.max(0, y + round - py, py - (y + h - round))]
        expect(Math.hypot(dx, dy)).toBeLessThan(round)
      }
    }
  })

  it('a bench has its zones below each other, a bus across what hangs on it and signals from left to right', () => {
    const { r } = shown('rf-bench')
    expect(Rect.bottom(r('sim'))).toBeLessThan(r('lab').y)
    for (const id of ['gen', 'vsa', 'spec']) expect(r(id).y).toBeGreaterThan(Rect.bottom(r('gpib')))
    const chain = ['bb', 'dac', 'lpf', 'mix', 'bpf', 'pa', 'tx'].map((id) => r(id).x)
    expect(chain).toEqual(chain.toSorted((a, b) => a - b))
  })

  it('a bus is as long as what hangs on it, and speaks both ways', () => {
    const instruments = ['signal-generator', 'spectrum-analyzer', 'oscilloscope', 'power-meter', 'frequency-counter', 'bench-supply'].map((type, i) => node(`i${i}`, type))
    const d = arrangeAll(diagram('rf-bench', [node('gpib', 'bus-bar'), ...instruments], instruments.map(({ id }) => edge('gpib', id, 'bus'))))
    const s = scene(d)
    const bar = s.boxes.get('gpib')!.r
    for (const { pts } of s.routes) {
      expect(new Set(pts.map((p) => p.x)).size).toBe(1)
      // On the shaft of the arrow, not at its heads or beside it.
      expect(pts[0]!.y).toBeCloseTo(Rect.bottom(bar) - 9)
      expect(pts[0]!.x).toBeGreaterThan(bar.x + 26)
      expect(pts[0]!.x).toBeLessThan(Rect.right(bar) - 26)
    }
    const heads = s.items.filter((i) => i.kind === 'path' && i.fill?.ink === 'edge')
    expect(heads).toHaveLength(2 * instruments.length)
    // Placed again it stays as it is.
    expect(arrangeAll(d).nodes.map((n) => [n.position, n.data.size])).toEqual(d.nodes.map((n) => [n.position, n.data.size]))
  })

  it('a part gives its second signal, its sample and its supply their own places', () => {
    const { d, r, route } = shown('rf-bench', 1)
    const at = (id: string, name: string): Pos => {
      const { x, y } = terminals(Diagram.node(d, id)!, r(id)).find((t) => t.name === name)!
      return { x, y }
    }
    for (const [from, to, name] of [['dup', 'array', 'ANT'], ['dup', 'lim', 'RX'], ['cpl', 'dup', 'out'], ['cpl', 'meter', 'CPL'], ['circ', 'det', '2'], ['circ', 'load', '3'], ['demod', 'ai', 'I'], ['demod', 'aq', 'Q']] as const) expect(route(from, to)[0], `${from} ${to}`).toMatchObject(at(from, name))
    for (const [from, to, name] of [['i', 'mod', 'I'], ['q', 'mod', 'Q'], ['x2', 'mod', 'LO'], ['ref', 'pll', 'ref'], ['supply', 'pa', 'V+'], ['cpl', 'dup', 'TX']] as const) expect(route(from, to).at(-1), `${from} ${to}`).toMatchObject(at(to, name))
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

  it('a tree grows downwards, or to the right where that is wider, each box at the middle of what comes from it', () => {
    const { d, r } = shown('risk-tree')
    const isDown = d.edges.every((e) => r(e.target).y >= Rect.bottom(r(e.source)))
    if (!isDown) for (const e of d.edges) expect(r(e.target).x).toBeGreaterThanOrEqual(Rect.right(r(e.source)))
    const at = (id: string): number => middle(r(id))[isDown ? 'x' : 'y']
    for (const [parent, lines] of Map.groupBy(d.edges, (e) => e.source)) expect(Math.abs(at(parent) - (at(lines[0]!.target) + at(lines.at(-1)!.target)) / 2), parent).toBeLessThanOrEqual(1)
  })

  it('of a screen nothing is moved, whatever lies on what', () => {
    const given = EXAMPLES.find((d) => d.kind === 'wireframe')!
    const { d } = shown('wireframe')
    expect(d.nodes.map((n) => n.position)).toEqual(given.nodes.map((n) => n.position))
  })

  it('a kind whose places are laid down can still be arranged again', () => {
    for (const kind of ['kanban', 'risk-tree', 'gitflow', 'swimlane'] as const) {
      const d = arrangeAll(shown(kind).d)
      expect(d.nodes.map((n) => n.position), kind).toEqual(shown(kind).d.nodes.map((n) => n.position))
    }
  })
})

it('a circle of edges stops no kind from being drawn', () => {
  for (const kind of Kind.all()) {
    const { nodes, edges } = Kind.rules(kind)
    const d = diagram(kind, ['a', 'b', 'c'].map((id) => node(id, nodes[0]!, { value: '1' })), [['a', 'b'], ['b', 'c'], ['c', 'a'], ['a', 'a']].map(([from, to]) => edge(from!, to!, edges[0]!, { value: 1, order: 1 })))
    expect(scene(arrangeForView(d)[0]).boxes.size, kind).toBe(3)
  }
})

it('a file of a kind Cosmo once had opens as boxes and keeps all it holds', () => {
  const file = {
    version: 1, kind: 'floorplan', title: 'Flat',
    nodes: [{ id: 'r', type: 'room', label: 'Kitchen', position: { x: 0, y: 0 }, data: { contains: ['s'], size: { w: 300, h: 200 } } }, { id: 's', type: 'sofa', label: 'Sofa', position: { x: 20, y: 60 }, data: { rotation: 90 } }], edges: [],
  }
  const d = Diagram.from(file)
  expect(scene(arrangeForView(d)[0]).boxes.size).toBe(2)
  expect(Diagram.toJson(d)).toMatchObject(file)
})
