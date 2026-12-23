/** The entities, components and architectures of a VHDL text. Names are kept as written; VHDL compares them without case. */

import { Slices } from '../../util/slices'
import type { Dir } from './hdl_names'
import { NAME, type Span, Tokens, lexer } from './tokens'

const RULE = lexer(
  [/\s+/, /--[^\n]*/, /\/\*[^]*?(?:\*\/|$)/],
  // A tick after a name or a bracket is an attribute (`clk'event`), not a character.
  [/(?:[bodxusBODXUS]{1,2})?"[^"\n]*"?/, /\\[^\\\n]+\\/, NAME, /\d[\w.]*(?:#[\w.]+#)?/, /(?<![\w)\]])'[^\n]'/, /=>|:=|<=|>=|\/=|\*\*/]
)

const KEYWORDS = new Set(
  `abs access after alias all and architecture array assert attribute begin block body buffer bus case component configuration constant disconnect downto else elsif end
  entity exit file for function generate generic group guarded if impure in inertial inout is label library linkage literal loop map mod nand new next nor not null of on open
  or others out package port postponed procedure process pure range record register reject rem report return rol ror select severity signal shared sla sll sra srl subtype
  then to transport type unaffected units until use variable wait when while with xnor xor true false`.split(/\s+/)
)

const DIRS = new Map<string, Dir>([['in', 'in'], ['out', 'out'], ['buffer', 'out'], ['linkage', 'out'], ['inout', 'inout']])

export const isName = (token: string): boolean => /^[A-Za-z\\\u00c0-\uffff]/.test(token) && !KEYWORDS.has(token.toLowerCase())

/** The name a token spells, without the backslashes around an extended one. */
export const nameOf = (token: string): string => token.replaceAll('\\', '')

/** What names are compared by. */
export const keyOf = (token: string): string => nameOf(token).toLowerCase()

export interface Generic {
  name: string
  /** The default; empty when there is none. */
  value: Span
}

export interface PortDef {
  name: string
  dir: Dir
  /** The tokens of its type. */
  type: Span
}

/** An entity or a component. */
export interface Unit {
  name: string
  generics: Generic[]
  ports: PortDef[]
}

/** An instance as written. */
export interface Block {
  label: string
  unit: string
  generics: Span | null
  ports: Span
}

export interface Architecture {
  entity: string
  /** The types of its signals. */
  signals: Map<string, Span>
  blocks: Block[]
}

export interface Units {
  tokens: Tokens
  entities: Map<string, Unit>
  components: Map<string, Unit>
  architectures: Architecture[]
  /** Constants of packages and architectures, by key. */
  constants: Map<string, Span>
}

export async function readUnits(text: string): Promise<Units> {
  const reader = new UnitReader(await Tokens.read(text, RULE))
  const slices = new Slices()
  for (let n = 1; reader.next(); n++) if (n % 256 === 0 && slices.over()) await slices.pause()
  return reader.units
}

class UnitReader {
  readonly units: Units
  private at = 0

  constructor(private t: Tokens) {
    this.units = { tokens: t, entities: new Map(), components: new Map(), architectures: [], constants: new Map() }
  }

  private word(i: number): string {
    return this.t.at(i).toLowerCase()
  }

  /** Reads what starts at the present token; false at the end. */
  next(): boolean {
    const { at, t, units } = this
    if (at >= t.length) return false
    this.at++
    const architecture = units.architectures.at(-1)
    switch (this.word(at)) {
      case 'entity':
        if (this.word(at + 2) === 'is') units.entities.set(keyOf(t.at(at + 1)), this.unit(at + 1, at + 3))
        break
      case 'component':
        if (isName(t.at(at + 1)) && this.word(at - 1) !== 'end') this.component(at)
        break
      case 'architecture':
        if (this.word(at + 2) === 'of' && this.word(at + 4) === 'is') units.architectures.push({ entity: nameOf(t.at(at + 3)), signals: new Map(), blocks: [] })
        break
      case 'signal':
        if (architecture) for (const d of this.declaration(at + 1)) architecture.signals.set(d.name, d.type)
        break
      case 'constant':
        for (const { name, value } of this.declaration(at + 1)) units.constants.set(keyOf(name), value)
        break
      case ':':
        if (architecture) this.instance(architecture)
    }
    return true
  }

  private component(at: number): void {
    const key = keyOf(this.t.at(at + 1))
    const unit = this.unit(at + 1, this.word(at + 2) === 'is' ? at + 3 : at + 2)
    if (!this.units.components.has(key) && (unit.ports.length || unit.generics.length)) this.units.components.set(key, unit)
  }

  /** The unit whose name is at `name`, its clauses from `at` on. */
  private unit(name: number, at: number): Unit {
    const { t } = this
    const unit: Unit = { name: nameOf(t.at(name)), generics: [], ports: [] }
    for (let clause = this.word(at); clause === 'generic' || clause === 'port'; clause = this.word(at)) {
      const items = t.at(at + 1) === '(' ? t.inside(at + 1) : null
      if (!items) break
      for (const item of t.split(';', items)) unit[clause === 'port' ? 'ports' : 'generics'].push(...this.declared(item))
      at = items[1] + 1
      while (t.at(at) === ';') at++
    }
    this.at = Math.max(this.at, at)
    return unit
  }

  /** A declaration up to its `;`. */
  private declaration(from: number): (PortDef & Generic)[] {
    const end = this.t.find(';', from) ?? this.t.length
    this.at = end
    return this.declared([from, end])
  }

  /** `a, b : in std_logic_vector(7 downto 0) := x"00"`. */
  private declared([from, to]: Span): (PortDef & Generic)[] {
    const { t } = this
    const colon = t.find(':', from, to)
    if (colon === null) return []
    const dir = DIRS.get(this.word(colon + 1))
    const assign = t.find(':=', colon, to) ?? to
    const names: string[] = []
    for (let i = from; i < colon; i++) if (isName(t.at(i))) names.push(nameOf(t.at(i)))
    return names.map((name) => ({ name, dir: dir ?? 'in', type: [colon + (dir ? 2 : 1), assign], value: [Math.min(assign + 1, to), to] }))
  }

  /** `label : entity work.unit(rtl) generic map (…) port map (…)`, read from after its colon. */
  private instance(architecture: Architecture): void {
    const { t } = this
    const label = t.at(this.at - 2)
    let i = this.at
    if (['entity', 'component', 'configuration'].includes(this.word(i))) i++
    while (t.at(i + 1) === '.') i += 2
    const unit = t.at(i++)
    if (!isName(label) || !isName(unit)) return
    if (t.at(i) === '(') i = (t.closing(i) ?? i) + 1
    const maps = new Map<string, Span>()
    while (this.word(i + 1) === 'map' && t.at(i + 2) === '(') {
      const map = t.inside(i + 2)
      if (!map) break
      maps.set(this.word(i), map)
      i = map[1] + 1
    }
    const ports = maps.get('port')
    if (!ports) return
    architecture.blocks.push({ label: nameOf(label), unit: nameOf(unit), generics: maps.get('generic') ?? null, ports })
    this.at = i
  }
}
