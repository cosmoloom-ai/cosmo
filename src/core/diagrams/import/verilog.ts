import { mapInSlices } from '../../util/slices'
import { type Values, evaluate, rangeWidth } from './constants'
import { type Connection, type Design, type Instance, type Width, drawDesign } from './hdl'
import { guessDir, paramValue } from './hdl_names'
import type { Span, Tokens } from './tokens'
import type { Draft, Labels } from './types'
import { type Block, type Module, type Shape, isName, nameOf, readModules } from './verilog_modules'

/** Verilog / SystemVerilog → the block diagram of its top module; null when no module in the text instantiates another. */
export async function parseVerilog(text: string, labels: Labels): Promise<Draft | null> {
  const { tokens, modules } = await readModules(text)
  const top = topModule([...modules.values()])
  return top?.blocks.length ? drawDesign(await describe(tokens, top, modules), labels) : null
}

/** The module no other one instantiates; of several the one with the most blocks, then the last (a file usually ends with its top level). */
function topModule(modules: Module[]): Module | null {
  const used = new Set(modules.flatMap((m) => m.blocks.map((b) => b.type)))
  const unused = modules.filter((m) => !used.has(m.name))
  return (unused.length ? unused : modules).reduce<Module | null>((best, m) => (best && best.blocks.length > m.blocks.length ? best : m), null)
}

async function describe(t: Tokens, top: Module, modules: Map<string, Module>): Promise<Design> {
  const values = constants(t, top)
  const widths = new Map<string, Width>()
  for (const [name, shape] of top.nets) widths.set(name, widthOf(t, shape, values))
  for (const [name, { shape }] of top.ports) widths.set(name, widthOf(t, shape, values))
  return {
    name: top.name,
    ports: [...top.ports].map(([name, { dir }]) => ({ name, dir, width: widths.get(name) ?? null })),
    widths,
    instances: await mapInSlices(top.blocks, (block) => describeInstance(t, block, modules.get(block.type) ?? null, values)),
  }
}

function describeInstance(t: Tokens, block: Block, module: Module | null, values: Values): Instance {
  const params = block.params ? overrides(t, block.params, module) : new Map<string, Span>()
  const own = module && constants(t, module, new Map([...params].map(([name, value]) => [name, evaluate(t, value, values)])))
  const connections = connectionsOf(t, block, module).map(([name, value]): Connection => {
    const port = module?.ports.get(name)
    return {
      port: { name, dir: port?.dir ?? guessDir(name), width: port && own ? widthOf(t, port.shape, own) : null },
      signals: value ? signals(t, value) : [name],
      whole: !value ? name : value[1] - value[0] === 1 && isName(t.at(value[0])) ? nameOf(t.at(value[0])) : null,
    }
  })
  const shown = Object.fromEntries([...params].map(([name, value]) => [name, paramValue(t.text(value).replace(/^"(.*)"$/s, '$1'))]))
  return { type: block.type, name: block.name, defined: module !== null, params: shown, connections }
}

/** The constants of a module, some of them set by the instance. */
function constants(t: Tokens, module: Module, set: Map<string, number | null> = new Map()): Values {
  const known = new Map<string, number | null>()
  const values: Values = (name) => known.get(nameOf(name)) ?? null
  for (const { name, value, local } of module.params) known.set(name, !local && set.has(name) ? set.get(name)! : evaluate(t, value, values))
  return values
}

/** The parameters an instance sets: `.WIDTH(8)`, or by their order. */
function overrides(t: Tokens, span: Span, module: Module | null): Map<string, Span> {
  const order = module?.params.filter((p) => !p.local) ?? []
  const out = new Map<string, Span>()
  for (const [k, part] of t.split(',', span).entries()) {
    const named = t.at(part[0]) === '.' ? t.inside(part[0] + 2, part[1]) : null
    if (named) out.set(nameOf(t.at(part[0] + 1)), named)
    else if (order[k]) out.set(order[k].name, part)
  }
  return out
}

/** The ports of an instance with the expression each is connected to; null: the signal of the same name (`.clk`, `.*`). */
function connectionsOf(t: Tokens, block: Block, module: Module | null): [port: string, value: Span | null][] {
  const order = [...(module?.ports.keys() ?? [])]
  const out = new Map<string, Span | null>()
  let others = false
  for (const [k, [from, to]] of t.split(',', block.connections).entries()) {
    if (t.at(from) === '.*') others = true
    else if (t.at(from) === '.') out.set(nameOf(t.at(from + 1)), t.inside(from + 2, to))
    else out.set(order[k] ?? `#${k + 1}`, [from, to])
  }
  if (others) for (const name of order) if (!out.has(name)) out.set(name, null)
  return [...out]
}

/** The signals an expression reads or drives, without indices, constants, functions and members (`bus` of `bus.data[i]`). */
function signals(t: Tokens, [from, to]: Span): string[] {
  const out: string[] = []
  for (let i = from; i < to; i++) {
    const token = t.at(i)
    if (token === '[') i = t.closing(i, to) ?? i
    else if (isName(token) && !['.', '::'].includes(t.at(i - 1)) && !['(', '::', "'"].includes(t.at(i + 1))) out.push(nameOf(token))
  }
  return out
}

function widthOf(t: Tokens, { bits, ranges }: Shape, values: Values): Width {
  if (bits === null) return null
  const widths = ranges.map((range) => {
    const [left, right, ...more] = t.split(':', range)
    return left && right && !more.length ? rangeWidth(t, left, right, values) : null
  })
  if (widths.length < 2) return widths.length ? widths[0]! : bits
  return widths.reduce<Width>((all, w) => (typeof all === 'number' && typeof w === 'number' ? all * w : null), bits)
}
