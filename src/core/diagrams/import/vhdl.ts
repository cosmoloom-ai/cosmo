import { mapInSlices } from '../../util/slices'
import { type Values, evaluate, rangeWidth } from './constants'
import { type Connection, type Design, type Instance, type Width, drawDesign } from './hdl'
import { guessDir, paramValue } from './hdl_names'
import type { Span, Tokens } from './tokens'
import type { Draft, Labels } from './types'
import { type Architecture, type Block, type Unit, type Units, isName, keyOf, nameOf, readUnits } from './vhdl_units'

/** VHDL → the block diagram of its top level; null when no architecture in the text instantiates a unit. */
export async function parseVhdl(text: string, labels: Labels): Promise<Draft | null> {
  const units = await readUnits(text)
  const top = topLevel(units.architectures)
  return top ? drawDesign(await new Describer(units, top).design(), labels) : null
}

/** The architecture whose entity no other one instantiates; of several the one with the most blocks, then the last. */
function topLevel(architectures: Architecture[]): Architecture | null {
  const used = new Set(architectures.flatMap((a) => a.blocks.map((b) => keyOf(b.unit))))
  const filled = architectures.filter((a) => a.blocks.length)
  const unused = filled.filter((a) => !used.has(keyOf(a.entity)))
  return (unused.length ? unused : filled).reduce<Architecture | null>((best, a) => (best && best.blocks.length > a.blocks.length ? best : a), null)
}

const ONE_BIT = new Set(['std_logic', 'std_ulogic', 'bit', 'boolean'])

class Describer {
  private t: Tokens
  /** The first spelling of each signal: `CLK` and `clk` are one. */
  private spelling = new Map<string, string>()
  private widths = new Map<string, Width>()

  constructor(
    private units: Units,
    private top: Architecture
  ) {
    this.t = units.tokens
  }

  async design(): Promise<Design> {
    const entity = this.units.entities.get(keyOf(this.top.entity)) ?? null
    const values = this.constants(entity)
    const ports = (entity?.ports ?? []).map((p) => ({ name: this.spell(p.name), dir: p.dir, width: this.widthOf(p.type, values) }))
    for (const [name, type] of this.top.signals) this.widths.set(this.spell(name), this.widthOf(type, values))
    for (const p of ports) this.widths.set(p.name, p.width)
    return { name: entity?.name ?? this.top.entity, ports, widths: this.widths, instances: await mapInSlices(this.top.blocks, (b) => this.instance(b, values)) }
  }

  private spell(name: string): string {
    const known = this.spelling.get(keyOf(name))
    if (known === undefined) this.spelling.set(keyOf(name), nameOf(name))
    return known ?? nameOf(name)
  }

  /** The generics of a unit, some of them set by the instance, then the constants of the text. */
  private constants(unit: Unit | null, set: Map<string, number | null> = new Map()): Values {
    const known = new Map<string, number | null>()
    const values: Values = (name) => {
      const key = keyOf(name)
      if (known.has(key)) return known.get(key)!
      const constant = this.units.constants.get(key)
      // Unknown while it is worked out: a constant defined by itself has no value.
      known.set(key, null)
      if (constant) known.set(key, evaluate(this.t, constant, values))
      return known.get(key)!
    }
    for (const { name, value } of unit?.generics ?? []) known.set(keyOf(name), set.has(keyOf(name)) ? set.get(keyOf(name))! : evaluate(this.t, value, values))
    return values
  }

  /** `std_logic` → 1, `std_logic_vector(7 downto 0)` → 8, `(W-1 downto 0)` → `W` when its value is not known. */
  private widthOf([from, to]: Span, values: Values): Width {
    const { t } = this
    let name = from
    while (t.at(name + 1) === '.') name += 2
    if (to === name + 1) return ONE_BIT.has(keyOf(t.at(name))) ? 1 : null
    const range = t.at(name + 1) === '(' ? t.inside(name + 1, to) : null
    if (!range || range[1] + 1 !== to) return null
    for (let i = range[0]; i < range[1]; i = (t.closing(i, range[1]) ?? i) + 1) {
      if (/^(downto|to)$/i.test(t.at(i))) return rangeWidth(t, [range[0], i], [i + 1, range[1]], values)
    }
    return null
  }

  private instance(block: Block, values: Values): Instance {
    const { t, units } = this
    const entity = units.entities.get(keyOf(block.unit))
    const unit = entity ?? units.components.get(keyOf(block.unit)) ?? null
    const generics = block.generics ? this.association(block.generics, unit?.generics ?? []) : []
    const own = this.constants(unit, new Map(generics.map(([name, value]) => [keyOf(name), evaluate(t, value, values)])))
    const ports = new Map(unit?.ports.map((p) => [keyOf(p.name), p]))

    const connections = new Map<string, Connection>()
    for (const [formal, value, partly] of this.association(block.ports, unit?.ports ?? [])) {
      if (value[1] - value[0] === 1 && keyOf(t.at(value[0])) === 'open') continue
      const key = keyOf(formal)
      const port = ports.get(key)
      const signals = this.signals(value)
      const known = connections.get(key)
      if (known) {
        // The port's bits are connected in several parts.
        known.signals.push(...signals)
        continue
      }
      const name = port?.name ?? formal
      const whole = !partly && value[1] - value[0] === 1 ? (signals[0] ?? null) : null
      connections.set(key, { port: { name, dir: port?.dir ?? guessDir(name), width: port ? this.widthOf(port.type, own) : null }, signals, whole })
    }
    const params = Object.fromEntries(generics.map(([name, value]) => [name, paramValue(t.text(value).replace(/^"(.*)"$/s, '$1'))]))
    return { type: unit?.name ?? block.unit, name: block.label, defined: entity !== undefined, params, connections: [...connections.values()] }
  }

  /** `clk => clk_i, data(7 downto 0) => byte`, or values in the order of `formals`; the last says that only a part of the formal is meant. */
  private association(span: Span, formals: readonly { name: string }[]): [formal: string, value: Span, partly: boolean][] {
    const { t } = this
    return t.split(',', span).map(([from, to], k) => {
      const arrow = t.find('=>', from, to)
      if (arrow === null) return [formals[k]?.name ?? `#${k + 1}`, [from, to], false]
      return [nameOf(t.at(from)), [arrow + 1, to], arrow > from + 1]
    })
  }

  /** The signals of an expression, without indices, functions, literals and members (`bus` of `bus.data(3)`). */
  private signals([from, to]: Span): string[] {
    const { t } = this
    const out: string[] = []
    for (let i = from; i < to; i++) {
      const token = t.at(i)
      if (!isName(token) || t.at(i - 1) === '.' || t.at(i - 1) === "'") continue
      const bracket = t.at(i + 1) === '('
      if (bracket && !this.spelling.has(keyOf(token))) continue
      out.push(this.spell(token))
      if (bracket) i = t.closing(i + 1, to) ?? i
    }
    return out
  }
}
