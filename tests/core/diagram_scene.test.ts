import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blank, emptyCanvas } from '../../src/core/diagrams/blank'
import { Rect } from '../../src/core/diagrams/geometry'
import { Kind } from '../../src/core/diagrams/kinds'
import { arrangeAll, arrangeForView, issues } from '../../src/core/diagrams/layout'
import type { Diagram } from '../../src/core/diagrams/model'
import { isNameless, problems } from '../../src/core/diagrams/rules'
import { build, categoryIcon, roleIcon, type Prim, type Scene } from '../../src/core/diagrams/scene'
import { Palette, pngScale, toSvg } from '../../src/core/diagrams/svg'
import { truncate, width, wrap } from '../../src/core/diagrams/text'
import { table } from '../../src/core/i18n'
import { diagram, edge, fixture, node, sample, scene } from './util/diagram'
import { advances } from './util/font'

const t = (key: string): string => key
/** Known by their form: they begin without a name. */
const CIRCLES = new Set(['start-event', 'end-event', 'gateway', 'commit'])
const texts = (s: Scene): string[] => s.items.flatMap((i) => (i.kind === 'text' ? [i.text] : []))
type Text = Extract<Prim, { kind: 'text' }>
const extentOf = (i: Text): Rect => {
  const w = width(i.text, { size: i.size, bold: i.weight === 'bold', mono: i.mono })
  return { x: i.x + { left: 0, center: 0.5, right: 1 }[i.align] * (i.w - w), y: i.y, w, h: i.size * 1.3 }
}

describe('text', () => {
  const file = (name: string): string => path.join(import.meta.dirname, `../../resources/assets/fonts/${name}.woff2`)

  it('is as wide as the interface font draws it, Turkish letters included', () => {
    const real = new Map([...advances(file('Geist-latin-ext-normal')), ...advances(file('Geist-latin-normal'))])
    const letters = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i))
    for (const c of [...letters, ...'çğıöşüÇĞİÖŞÜâîûéñßłđøæœÆŒőř\u00a0·•’…–—€“”«»§°²×−↑↓½']) {
      expect(Math.abs(width(c, { size: 1000 }) - real.get(c.charCodeAt(0))!), c).toBeLessThan(letters.includes(c) ? 1 : 60)
    }
    const words = 'Sipariş işleme servisi: müşteriye gönderilen bildirimler, ödeme ve iade'
    const sum = [...words].reduce((all, c) => all + real.get(c.charCodeAt(0))!, 0)
    expect(width(words, { size: 1000 }) / sum).toBeCloseTo(1, 2)
  })

  it('is wrapped at words and cut with an ellipsis', () => {
    const lines = wrap('Workspace, terminals, review, memory, crews and a long tail of other things', { size: 11 }, 120, 2)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe('Workspace, terminals,')
    expect(lines[1]).toMatch(/…$/)
    for (const l of lines) expect(width(l, { size: 11 })).toBeLessThanOrEqual(120)
    expect(width(truncate('a very long label indeed', { size: 12, mono: true }, 60), { size: 12, mono: true })).toBeLessThanOrEqual(60)
    expect(truncate('short', { size: 12 }, 60)).toBe('short')
  })

  it('breaks a word wider than the line, and keeps emoji and combined letters whole', () => {
    for (const line of wrap('com.example.payments.internal.OrderRepositoryImplementation', { size: 11 }, 100, 9)) expect(width(line, { size: 11 })).toBeLessThanOrEqual(100)
    expect(truncate('👩‍💻👩‍💻👩‍💻👩‍💻👩‍💻👩‍💻', { size: 12 }, 60).isWellFormed()).toBe(true)
    expect(wrap('注文サービスは支払いを受け取ります', { size: 11 }, 60, 9).length).toBeGreaterThan(1)
  })
})

describe('the drawing', () => {
  it.each(Kind.all())('%s: every box is there and holds its texts', (kind) => {
    const s = scene(arrangeAll(sample(kind)))
    expect(s.boxes.size).toBe(sample(kind).nodes.length)
    const solid = [...s.boxes.values()].filter((b) => !b.frame).map((b) => b.r)
    for (const i of s.items) {
      // a multiplicity may stand in the corner of a round shape
      if (i.kind !== 'text' || i.text === '1' || i.text === '0..*') continue
      const at = extentOf(i)
      const middle = Rect.center(at)
      const around = solid.find((b) => Rect.contains(b, middle.x, middle.y))
      if (around) {
        expect(at.x, i.text).toBeGreaterThanOrEqual(around.x - 1)
        expect(Rect.right(at), i.text).toBeLessThanOrEqual(Rect.right(around) + 1)
        expect(at.y, i.text).toBeGreaterThanOrEqual(around.y - 1)
        expect(at.y + i.size, i.text).toBeLessThanOrEqual(Rect.bottom(around) + 1)
      }
      const all = Rect.inflate(s.extent, 24)
      expect(Rect.contains(all, at.x, at.y) && Rect.contains(all, Rect.right(at), at.y + i.size), `${i.text} is outside`).toBe(true)
    }
  })

  it('labels of edges are large enough to read', () => {
    for (const name of ['ux-flow', 'containers']) {
      const d = arrangeAll(fixture(name))
      const labels = new Set(scene(d).routes.map((r) => r.label).filter(Boolean))
      const drawn = scene(d).items.filter((i) => i.kind === 'text' && labels.has(i.text)) as Text[]
      expect(drawn.length).toBeGreaterThan(3)
      for (const i of drawn) expect(i.size).toBeGreaterThanOrEqual(11)
    }
  })

  it.each(['uml-class', 'erd'] as const)('%s: multiplicities stand beside their lines, on no box', (kind) => {
    const d = arrangeAll(sample(kind))
    // those that a crow's foot cannot say are written
    for (const e of d.edges) e.data = { sourceCardinality: '1..5', targetCardinality: '2..10' }
    const s = scene(d)
    const written = s.items.filter((i) => i.kind === 'text' && /^\d\.\.\d+$/.test(i.text)) as Text[]
    expect(written).toHaveLength(2 * d.edges.length)
    for (const i of written) {
      const at = extentOf(i)
      for (const [id, b] of s.boxes) expect(Rect.intersects(at, b.r), `${i.text} on ${id}`).toBe(false)
    }
    d.edges.forEach((_, i) => {
      const { pts } = s.routes[i]!
      // `drawEnds` writes the one at the source, then the one at the target, edge by edge
      const own = [written[2 * i]!, written[2 * i + 1]!].map(extentOf)
      for (const k of [1, pts.length - 1]) for (const at of own) expect(Rect.intersects(at, Rect.inflate(Rect.spanning(pts[k - 1]!, pts[k]!), 0.1))).toBe(false)
    })
  })

  it('a free canvas starts empty and takes every shape, with logos', () => {
    const d = emptyCanvas('Sketch')
    expect([d.nodes, d.edges, d.title]).toEqual([[], [], 'Sketch'])
    expect(scene(d).items).toEqual([])
    d.nodes = Kind.rules('freeform').nodes.map((type, i) => node(`n${i}`, type, { tech: 'MongoDB' }, { position: { x: i * 300, y: 0 } }))
    d.edges = [edge('n0', 'n1', 'line')]
    expect(problems(d)).toEqual([])
    const s = scene(d)
    expect(s.boxes.size).toBe(d.nodes.length)
    expect(s.items.some((i) => i.kind === 'icon' && i.icon.kind === 'tech' && i.icon.slug === 'mongodb')).toBe(true)
  })

  it.each(Kind.all())('%s starts with a small drawing that follows its rules', (kind) => {
    for (const language of ['en', 'tr']) {
      const words = table('core', language)
      const d = blank(kind, 'New', (key) => words[key] ?? `no words for ${key}`)
      expect(d).toMatchObject({ kind, title: 'New' })
      expect(d.nodes.length).toBeGreaterThan(1)
      expect(d.nodes.length).toBeLessThan(15)
      expect(problems(d)).toEqual([])
      expect(d.nodes.filter((n) => n.label.startsWith('no words') || (!n.label && !isNameless(n.type) && !CIRCLES.has(n.type)))).toEqual([])
      const [view] = arrangeForView(d)
      // on a free page a door lies on its wall
      if (Kind.layout(kind) !== 'free') expect(issues(view)).toEqual({ overlaps: [], misfit: [] })
      expect(scene(view).boxes.size).toBe(d.nodes.length)
      expect(toSvg(scene(view), Palette.light(), '', null, () => null).svg).not.toMatch(/NaN|undefined|Infinity/)
    }
  })

  it('takes a vendor’s icon before a logo, a logo before a role, a role before a category', () => {
    const d = diagram('high-level', [node('a', 'service', { provider: 'aws', service: 'Amazon EC2', tech: 'Redis', mlRole: 'llm', category: 'compute' })])
    const icon = (packIcon?: () => string): unknown => build(d, { t, packIcon }).items.flatMap((i) => (i.kind === 'icon' ? [i.icon] : []))[0]
    expect(icon(() => '/packs/ec2.svg')).toEqual({ kind: 'file', path: '/packs/ec2.svg' })
    expect(icon()).toMatchObject({ kind: 'tech', slug: 'redis' })
    d.nodes[0]!.data.tech = 'something of our own'
    expect(icon()).toEqual({ kind: 'lucide', name: roleIcon('llm') })
    delete d.nodes[0]!.data.mlRole
    expect(icon()).toEqual({ kind: 'lucide', name: categoryIcon('compute') })
  })

  it('names only icons the app has', () => {
    const src = path.join(import.meta.dirname, '../../src/core/diagrams')
    const files = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /^(scene[\\/]|hw|nn|sequence).*\.ts$/.test(f))
    const names = new Set(files.flatMap((f) => [...fs.readFileSync(path.join(src, f), 'utf8').matchAll(/(?:lucide\(|icon: )'([a-z0-9-]+)'/g)].map((m) => m[1]!)))
    for (const kind of Kind.all()) for (const i of scene(arrangeAll(sample(kind))).items) if (i.kind === 'icon' && i.icon.kind === 'lucide') names.add(i.icon.name)
    expect(names.size).toBeGreaterThan(20)
    const icons = path.join(import.meta.dirname, '../../node_modules/lucide-react/dist/esm/icons')
    const has = new Set(fs.readdirSync(icons).map((f) => f.replace(/\.m?js$/, '')))
    expect([...names].filter((n) => !has.has(n))).toEqual([])
  })
})

describe('a sequence diagram', () => {
  const d: Diagram = diagram(
    'uml-sequence',
    [node('user', 'actor'), node('api', 'participant'), node('db', 'participant'), node('hint', 'note', {}, { description: 'Retries twice' })],
    [
      edge('api', 'db', 'message', { order: 2, messageType: 'sync', fragment: 'alt [ok]' }, { label: 'save()' }),
      edge('user', 'api', 'message', { order: 1, messageType: 'sync' }, { label: 'order()' }),
      edge('api', 'api', 'message', { order: 3, fragment: 'else [full]' }, { label: 'queue()' }),
      edge('api', 'user', 'message', { order: 4, messageType: 'reply' }, { label: 'done' }),
    ],
  )

  it('has its messages in order, its participants in file order and its fragments around their messages', () => {
    const s = scene(d)
    const y = (i: number): number => s.routes[i]!.pts[0]!.y
    expect([1, 0, 2, 3].map(y)).toEqual([1, 0, 2, 3].map(y).sort((a, b) => a - b))
    const x = (id: string): number => s.boxes.get(id)!.r.x
    expect(x('user')).toBeLessThan(x('api'))
    expect(x('api')).toBeLessThan(x('db'))
    expect(texts(s)).toEqual(expect.arrayContaining(['alt', '[ok]', '[full]', '2. save()', '3. queue()', 'Retries twice']))
  })

  it('is drawn without its messages too', () => {
    expect(scene({ ...d, edges: [] }).boxes.size).toBe(4)
    expect(scene(diagram('uml-sequence', [])).items).toEqual([])
  })
})

describe('the exported picture', () => {
  const d = arrangeAll(diagram('c4-container', [node('a', 'container', {}, { label: 'Web <app>' }), node('b', 'database', {}, { label: 'Sipariş\u001b[0m DB' })], [edge('a', 'b', 'uses', {}, { label: 'okur & yazar' })]))
  const svg = (icon: (n: number) => string | null = () => null): string => {
    let n = 0
    return toSvg(scene(d), Palette.light(), 'A & B', null, () => icon(n++)).svg
  }

  it('is a whole SVG file whatever the texts hold', () => {
    const { svg, w, h } = toSvg(scene(d), Palette.dark(), 'A & B', null, () => null)
    expect(svg).toMatch(/^<svg [\s\S]*<\/svg>\n$/)
    for (const text of ['Web &lt;app&gt;', '<title>A &amp; B</title>', 'okur &amp; yazar', 'Sipariş[0m DB', 'font-family="Geist,']) expect(svg).toContain(text)
    expect(svg).not.toContain('\u001b')
    expect(svg).not.toMatch(/NaN|undefined|null/)
    expect(w).toBeGreaterThan(100)
    expect(h).toBeGreaterThan(100)
  })

  it.each(Kind.all())('%s has no broken numbers', (kind) => {
    expect(toSvg(scene(arrangeAll(sample(kind))), Palette.light(), kind, null, () => null).svg).not.toMatch(/NaN|undefined|Infinity/)
  })

  it('cuts out a part', () => {
    const part = { x: 10, y: 20, w: 100, h: 60 }
    expect(toSvg(scene(d), Palette.light(), '', part, () => null)).toMatchObject({ w: 148, h: 108, svg: expect.stringContaining('viewBox="-14 -4 148 108"') as string })
  })

  it('keeps ids and styles of the icons in it apart', () => {
    d.nodes.forEach((n) => (n.data.tech = 'Redis'))
    const out = svg((n) => `<svg xmlns="http://www.w3.org/2000/svg" id="x" width="9" height="9" viewBox="0 0 9 9"><style>.a{fill:#${n}${n}${n}}</style><defs><linearGradient id="g"/></defs><path class="a b" fill="url(#g)" d="M0 0"/><use href="#g"/></svg>`)
    for (const text of ['.i0-a{fill:#000}', '.i1-a{fill:#111}', 'id="i0-g"', 'id="i1-g"', 'class="i0-a i0-b"', 'url(#i1-g)', 'href="#i1-g"']) expect(out).toContain(text)
    expect(out.match(/ id="([^"]+)"/g)!.length).toBe(new Set(out.match(/ id="([^"]+)"/g)).size)
    expect(out).not.toContain('width="9"')
    expect(svg(() => 'data:image/png;base64,AA==')).toContain('href="data:image/png;base64,AA=="')
    expect(svg(() => 'no picture')).not.toContain('no picture')
  })

  it('has at most 64 million pixels as PNG', () => {
    expect(pngScale(1000, 800, 2)).toBe(2)
    for (const [w, h] of [[20_000, 9_000], [200_000, 100_000], [64_000, 1000]] as const) {
      const scale = pngScale(w, h, 3)
      expect(scale).toBeGreaterThan(0)
      expect(w * scale * h * scale).toBeLessThanOrEqual(64_000_001)
    }
    expect(pngScale(0, 0, 2)).toBe(2)
  })
})

describe('parts of a drawing', () => {
  it('say which shapes belong to which box or edge, and leave none out', () => {
    for (const kind of Kind.all().filter((k) => !Kind.isWhole(k))) {
      const d = arrangeAll(sample(kind))
      const s = scene(d)
      let at = 0
      for (const part of s.parts) {
        expect(part.from, kind).toBe(at)
        at = part.to
      }
      expect(at, kind).toBe(s.items.length)
      const boxes = s.parts.filter((p) => p.what === 'box' || p.what === 'frame').map((p) => p.of)
      expect(boxes.toSorted(), kind).toEqual(d.nodes.map((n) => n.id).toSorted())
      expect(s.parts.filter((p) => p.what === 'line').map((p) => p.of), kind).toEqual(d.edges.map((e) => e.id))
    }
  })
})

describe('a size of its own', () => {
  it('makes a plain shape larger, never smaller than its words, and no other box', () => {
    const own = (type: string, w: number, h: number): Rect => scene(diagram('freeform', [node('a', type, { size: { w, h } }, { label: 'Orders' })])).boxes.get('a')!.r
    expect(own('box', 400, 300)).toMatchObject({ w: 400, h: 300 })
    expect(own('box', 10, 10)).toEqual(scene(diagram('freeform', [node('a', 'box', {}, { label: 'Orders' })])).boxes.get('a')!.r)
    expect(own('database', 400, 300).w).toBe(220)
  })
})

describe('the words of a card', () => {
  it('are in its middle, however large it is', () => {
    for (const size of [undefined, { w: 260, h: 90 }, { w: 400, h: 300 }]) {
      const s = scene(diagram('freeform', [node('a', 'box', size ? { size } : {}, { label: 'Orders' })]))
      const { r } = s.boxes.get('a')!
      const words = s.items.filter((i): i is Text => i.kind === 'text').map(extentOf)
      const all = Rect.bounds(words)!
      expect(Math.abs(Rect.center(all).y - Rect.center(r).y), JSON.stringify(size)).toBeLessThan(3)
      expect(Math.abs(Rect.center(all).x - Rect.center(r).x), JSON.stringify(size)).toBeLessThan(1)
    }
  })
})
