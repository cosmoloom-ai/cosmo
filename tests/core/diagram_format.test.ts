import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUSES, IFACES, IP_TYPES, linesToPins, linesToPorts, PART_KINDS } from '../../src/core/diagrams/hw'
import { Kind } from '../../src/core/diagrams/kinds'
import { arrangeAll } from '../../src/core/diagrams/layout'
import { Diagram, type Node } from '../../src/core/diagrams/model'
import { problems } from '../../src/core/diagrams/rules'
import { build, categoryIcon, roleIcon } from '../../src/core/diagrams/scene'

// Agents draw diagrams by these texts: what they say has to be what the app reads and draws.
const FILES = ['diagram-format.md', 'diagram-uml.md', 'diagram-architecture.md', 'hardware-diagrams.md', 'cloud-services.md', 'model-architecture.md']
const text = (file: string): string => fs.readFileSync(path.join(import.meta.dirname, '../../resources/plugins/references', file), 'utf8')
const format = text('diagram-format.md')
const hardware = text('hardware-diagrams.md')

/** The words in backticks of the passage between two phrases. */
function named(source: string, from: string, to: string): string[] {
  const flat = source.replace(/\s+/g, ' ')
  const start = flat.indexOf(from)
  const end = flat.indexOf(to, start + from.length)
  if (start < 0 || end < 0) throw new Error(`the text no longer says "${start < 0 ? from : to}"`)
  return [...flat.slice(start + from.length, end).matchAll(/`([^`]+)`/g)].map((m) => m[1]!)
}

const draw = (kind: Kind, nodes: Node[]): ReturnType<typeof build> => build(arrangeAll({ ...Diagram.default(), kind, nodes }), { t: (key) => key })
const iconsOf = (scene: ReturnType<typeof build>): string[] => scene.items.flatMap((i) => (i.kind === 'icon' && i.icon.kind === 'lucide' ? [i.icon.name] : []))

it('every JSON example is a diagram without a problem, and nothing in it is lost', () => {
  const examples = FILES.flatMap((file) => [...text(file).matchAll(/^ *```json\n([\s\S]*?)^ *```/gm)].map((m) => ({ file, raw: JSON.parse(m[1]!) as unknown })))
  expect(examples.length).toBeGreaterThan(0)
  for (const { file, raw } of examples) {
    const d = Diagram.from(raw)
    expect(problems(d), file).toEqual([])
    expect(Diagram.toJson(d), file).toEqual(raw)
    expect(build(arrangeAll(d), { t: (key) => key }).boxes.size, file).toBe(d.nodes.length)
  }
})

it('every rule is in one part, and each part is named where the rules begin', () => {
  const numbers = FILES.map((file) => ({ file, rules: [...text(file).matchAll(/^(\d+)\. /gm)].map(([, n]) => Number(n)) })).filter(({ rules }) => rules.length > 0)
  const all = numbers.flatMap(({ rules }) => rules)
  expect(all.toSorted((a, b) => a - b)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1))
  for (const { file } of numbers.slice(1)) expect(format).toContain(`| \`${file}\` |`)
})

describe('the table of kinds', () => {
  const rows = [...format.matchAll(/^\| `([\w-]+)` \| ([^|]+) \| ([^|]+) \|$/gm)].map(([, kind, nodes, edges]) => ({ kind: kind!, nodes: nodes!.trim().split(', '), edges: edges!.trim().split(', ') }))

  it('names every kind but the free canvas, which is drawn by hand', () => {
    expect(rows.map((r) => r.kind).sort()).toEqual(Kind.all().filter((k) => k !== 'freeform').sort())
  })

  it.each(rows)('$kind has the node and edge types it says', ({ kind, nodes, edges }) => {
    const rules = Kind.rules(Kind.fromId(kind)!)
    expect(nodes.sort()).toEqual([...rules.nodes].sort())
    expect(edges.sort()).toEqual([...rules.edges].sort())
  })
})

it('other texts name only kinds, node types and edge types there are', () => {
  const kinds = new Set<string>(Kind.all())
  /** A devicetree node, and the name of the box a model architecture belongs to. */
  const others = new Set(['regulator-fixed', 'training'])
  const types = new Set(Kind.all().flatMap((k) => [...Kind.rules(k).nodes, ...Kind.rules(k).edges]))
  expect(named(text('hardware-diagrams.md'), 'the two hardware kinds', 'from a design').filter((w) => !w.endsWith('.md'))).toEqual(['hw-schematic', 'fpga-block'])
  for (const file of FILES) {
    for (const [, kind] of text(file).matchAll(/`((?:c4|uml|nn|hw|fpga)-[a-z]+)`/g)) expect(kinds.has(kind!), `${file}: ${kind}`).toBe(true)
    for (const [, words] of text(file).matchAll(/((?:`[\w-]+`(?:, |\/| and | or )?)+) (?:nodes?|edges?)\b/g)) {
      for (const [, word] of words!.matchAll(/`([\w-]+)`/g)) expect(types.has(word!) || others.has(word!), `${file}: ${word}`).toBe(true)
    }
  }
})

it('the diagrams to choose from for a project all exist', () => {
  const rows = [...text('diagram-selection.md').matchAll(/^\| [^|`]+ \(`([\w-]+)`[^)]*\) \|/gm)].map((m) => m[1]!)
  expect(rows.length).toBeGreaterThan(15)
  expect(rows.filter((kind) => !Kind.fromId(kind))).toEqual([])
})

describe('the words for parts of hardware', () => {
  it('are the ones the inspector offers', () => {
    expect(named(hardware, '`data.part` is its kind —', '(Cosmo draws')).toEqual(PART_KINDS)
    expect(named(hardware, '(the net\'s name: `"+3V3"`, `"I2C1"`, `"RADIO_IRQ"`), `data.bus` (', ')')).toEqual(BUSES)
    expect(named(hardware, '`data.ipType` —', '; `data.vendorIp`')).toEqual(IP_TYPES)
    const ifaces = [...named(hardware, 'is **one** port (`"S_AXI_LITE"`, `"m_axis"`) with `iface`', ', where'), ...named(hardware, 'clock and reset inputs / outputs have `iface`', '. `width`')]
    expect(ifaces).toEqual(IFACES)
  })

  it('say the directions pins and ports have', () => {
    const dirs = (words: string[]): string[] => words.filter((w) => w !== 'dir')
    for (const dir of dirs(named(hardware, 'with `dir`', '. Cosmo draws them as stubs'))) expect(linesToPins(`x ${dir}`)).toEqual([{ name: 'x', dir }])
    for (const dir of dirs(named(hardware, '"reset"? }` —', '; an interface'))) expect(linesToPorts(`x ${dir}`)).toEqual([{ name: 'x', dir }])
  })
})

it('every scope of a hardware frame has a look of its own', () => {
  const scopes = {
    'hw-schematic': named(hardware, '- Frames: `zone`s with `data.scope`', '. A rail').filter((w) => !w.startsWith('data.')),
    'fpga-block': named(hardware, 'Frames: `zone`s with `data.scope` `clock-domain`', '. A block').filter((w) => !w.startsWith('data.')).concat('clock-domain'),
  }
  expect(scopes).toEqual({ 'hw-schematic': ['board', 'power-domain', 'shield', 'subsystem'], 'fpga-block': ['subsystem', 'clock-domain'] })
  for (const [kind, list] of Object.entries(scopes)) {
    for (const scope of list) {
      const icons = iconsOf(draw(kind as Kind, [{ id: 'z', type: 'zone', label: 'Z', data: { scope } }]))
      expect(icons.length, scope).toBe(1)
      expect(icons, scope).not.toContain('layers')
    }
  }
})

it('every role and category has an icon', () => {
  const roles = named(text('diagram-architecture.md'), 'each building block `data.mlRole` —', '— and,')
  expect(roles).toHaveLength(16)
  for (const role of roles) if (role !== 'model') expect(roleIcon(role), role).not.toBe(roleIcon('?'))
  const categories = new Set([...text('cloud-services.md').matchAll(/^\| [^|]*\(`([a-z-]+)`\)/gm)].map((m) => m[1]!))
  expect(categories.size).toBeGreaterThan(5)
  for (const category of categories) expect(categoryIcon(category), category).not.toBe(categoryIcon('?'))
})

it('crossings of clock domains are green with a synchroniser and red without', () => {
  const block = (id: string, clockDomain: string): Node => ({ id, type: 'ip', label: id, data: { clockDomain } })
  const signal = (id: string, target: string, cdc?: string): Diagram['edges'][number] => ({ id, source: 'a', target, type: 'signal', data: { cdc } })
  const d: Diagram = { ...Diagram.default(), kind: 'fpga-block', nodes: [block('a', 'x'), block('b', 'y'), block('c', 'y')], edges: [signal('safe', 'b', '2FF'), signal('open', 'c')] }
  const inks = build(arrangeAll(d), { t: (key) => key }).items.flatMap((i) => (i.kind === 'path' && i.stroke ? [i.stroke.paint.ink] : []))
  expect(inks).toEqual(expect.arrayContaining(['ok', 'danger']))
})
