/**
 * The modules of a Verilog / SystemVerilog text: ports, parameters, nets and what each instantiates. The text is only read, not
 * elaborated: both branches of an `ifdef are taken, and a statement that cannot be read is stepped over.
 */

import { Slices } from '../../util/slices'
import type { Dir } from './hdl_names'
import { NAME, type Span, Tokens, lexer } from './tokens'

const RULE = lexer(
  [
    /\s+/,
    /\/\/[^\n]*/,
    /\/\*[^]*?(?:\*\/|$)/,
    // An attribute; `@(*)` is not one.
    /\(\*(?!\s*\))[^]*?(?:\*\)|$)/,
    /`(?:timescale|include|define|default_nettype|pragma|line|begin_keywords)\b[^\n\\]*(?:\\[^][^\n\\]*)*/,
    /`(?:ifdef|ifndef|elsif|undef)\s+\w+/,
    /`(?:else|endif|resetall|celldefine|endcelldefine|end_keywords)\b/,
  ],
  [/"[^"\\\n]*(?:\\[^][^"\\\n]*)*"?/, /`\w+/, /\\\S+/, new RegExp(`\\$?${NAME.source}`), /\d*'[sS]?[bBoOdDhH][\da-fA-FxXzZ?_]+/, /'[01xXzZ]\b/, /\d[\w.]*/, /::|\.\*|\*\*|<<|>>/]
)

const words = (list: string): string[] => list.trim().split(/\s+/)

const KEYWORDS = new Set(
  words(`module endmodule macromodule input output inout wire reg logic tri wand wor supply0 supply1 var assign always always_ff always_comb always_latch initial final
    generate endgenerate genvar integer real time parameter localparam defparam function endfunction task endtask if else for foreach while repeat forever case casez casex
    endcase begin end typedef struct union enum import export bit byte int shortint longint return default wait fork join join_any join_none force release assert assume
    cover property endproperty sequence endsequence interface endinterface modport package endpackage specify endspecify automatic static unique unique0 priority posedge
    negedge or and nand nor xor xnor not buf bufif0 bufif1 notif0 notif1 pullup pulldown class endclass virtual constraint covergroup endgroup program endprogram checker
    endchecker config endconfig primitive endprimitive table endtable signed unsigned const string chandle event alias bind`)
)

/** Words another statement follows; the block ones may have a name (`begin : lanes`). */
const PREFIXES = new Set(words('begin end generate endgenerate else fork join join_any join_none endcase unique unique0 priority initial always_comb always_latch ;'))
/** Words with a condition in brackets before the statement. */
const CONDITIONS = new Set(words('if for foreach while repeat case casez casex'))
/** Parts whose statements say nothing about the module's own ports and blocks. */
const SKIPPED = new Map([
  ['function', 'endfunction'],
  ['task', 'endtask'],
  ['class', 'endclass'],
  ['specify', 'endspecify'],
  ['property', 'endproperty'],
  ['sequence', 'endsequence'],
  ['covergroup', 'endgroup'],
  ['clocking', 'endclocking'],
  ['table', 'endtable'],
])

const DIRS = new Map<string, Dir>([['input', 'in'], ['output', 'out'], ['inout', 'inout']])
const NETS = new Set(words('wire logic reg tri bit var wand wor integer int byte shortint longint time'))
const BITS = new Map([['integer', 32], ['int', 32], ['byte', 8], ['shortint', 16], ['longint', 64], ['time', 64]])

export const isName = (token: string): boolean => /^(?:[A-Za-z_\u00c0-\uffff]|\\.)/.test(token) && !KEYWORDS.has(token)

/** The name a token spells: `\bus[3]` is the name `bus[3]`. */
export const nameOf = (token: string): string => (token.startsWith('\\') ? token.slice(1) : token)

/** What a declaration says about width. */
export interface Shape {
  /** Of its type; null for a type of the user's own. */
  bits: number | null
  /** What is in each `[7:0]` before the name. */
  ranges: Span[]
}

export interface Param {
  name: string
  value: Span
  /** `localparam`: an instance cannot set it. */
  local: boolean
}

/** An instance as written. */
export interface Block {
  type: string
  name: string
  params: Span | null
  connections: Span
}

export interface Module {
  name: string
  params: Param[]
  ports: Map<string, { dir: Dir; shape: Shape }>
  nets: Map<string, Shape>
  blocks: Block[]
}

/** The modules by name, and the tokens their spans are of. */
export async function readModules(text: string): Promise<{ tokens: Tokens; modules: Map<string, Module> }> {
  const tokens = await Tokens.read(text, RULE)
  const modules = new Map<string, Module>()
  const slices = new Slices()
  for (let i = 0; i < tokens.length; ) {
    if (!isStart(tokens.at(i))) {
      i++
      continue
    }
    let end = i + 1
    while (end < tokens.length && tokens.at(end) !== 'endmodule' && !isStart(tokens.at(end))) end++
    const reader = new ModuleReader(tokens, i + 1, end)
    while (reader.next()) if (slices.over()) await slices.pause()
    if (reader.module.name) modules.set(reader.module.name, reader.module)
    i = end
  }
  return { tokens, modules }
}

const isStart = (token: string): boolean => token === 'module' || token === 'macromodule'

class ModuleReader {
  readonly module: Module = { name: '', params: [], ports: new Map(), nets: new Map(), blocks: [] }

  constructor(
    private t: Tokens,
    private at: number,
    private end: number
  ) {
    if (t.at(at) === 'automatic' || t.at(at) === 'static') this.at++
    if (this.at < end) this.module.name = nameOf(t.at(this.at++))
    while (t.at(this.at) === 'import') this.skip()
    const params = t.at(this.at) === '#' ? t.inside(this.at + 1, end) : null
    if (params) {
      this.params(params)
      this.at = params[1] + 1
    }
    const ports = t.inside(this.at, end)
    if (ports) this.headerPorts(ports)
    this.skip()
  }

  /** Reads a statement, or a word before one; false at the end of the module. */
  next(): boolean {
    if (this.at >= this.end) return false
    const { t } = this
    const word = t.at(this.at)
    const labelled = t.at(this.at + 1) === ':'
    if (PREFIXES.has(word)) this.at += labelled ? 3 : 1
    else if (labelled) this.at += 2
    else if (CONDITIONS.has(word) || word.startsWith('`')) this.at = (t.closing(this.at + 1, this.end) ?? this.at) + 1
    else if (SKIPPED.has(word)) this.at = (t.find(SKIPPED.get(word)!, this.at, this.end) ?? this.end) + 1
    else this.statement(word)
    return true
  }

  private statement(word: string): void {
    const from = this.at
    this.skip()
    const span: Span = [from, this.at - 1]
    if (DIRS.has(word)) this.bodyPorts(span)
    else if (word === 'parameter' || word === 'localparam') this.params(span)
    else if (NETS.has(word)) for (const [name, shape] of this.declared(span)) this.module.nets.set(name, shape)
    else if (isName(word)) this.instances(span)
  }

  /** Past the next `;`. */
  private skip(): void {
    this.at = (this.t.find(';', this.at, this.end) ?? this.end) + 1
  }

  private params(span: Span): void {
    const { t } = this
    let local = false
    for (const [from, to] of t.split(',', span)) {
      if (t.at(from) === 'parameter' || t.at(from) === 'localparam') local = t.at(from) === 'localparam'
      const equals = t.find('=', from, to)
      if (equals !== null) this.module.params.push({ name: nameOf(t.at(equals - 1)), value: [equals + 1, to], local })
    }
  }

  /** `input wire [7:0] a, b, output logic c`; names without a direction are declared in the body. */
  private headerPorts(span: Span): void {
    const { t } = this
    let dir: Dir | null = null
    for (const [name, shape, from, at] of this.declared(span)) {
      // `axi_if.slave s` is an interface: its signals go both ways.
      dir = t.at(at - 2) === '.' ? 'inout' : (DIRS.get(t.at(from)) ?? dir)
      this.module.ports.set(name, { dir: dir ?? 'inout', shape })
    }
  }

  private bodyPorts(span: Span): void {
    const dir = DIRS.get(this.t.at(span[0]))!
    for (const [name, shape] of this.declared(span)) if (this.module.ports.has(name)) this.module.ports.set(name, { dir, shape })
  }

  /** What `wire [7:0] a, b = c, logic d` declares; a name on its own has the shape of the one before. */
  private *declared(span: Span): Generator<[name: string, shape: Shape, from: number, at: number]> {
    const { t } = this
    let shape: Shape = { bits: 1, ranges: [] }
    for (const [from, to] of t.split(',', span)) {
      const end = t.find('=', from, to) ?? to
      const past = (i: number): number => (t.closing(i, end) ?? i) + 1
      // The last name; what follows it are the dimensions of an array.
      let at = -1
      for (let i = from; i < end; i = past(i)) if (isName(t.at(i))) at = i
      if (at < 0) continue
      if (at > from) shape = { bits: 1, ranges: [] }
      for (let i = from; i < at; i = past(i)) {
        const token = t.at(i)
        const range = token === '[' ? t.inside(i, end) : null
        if (range) shape.ranges.push(range)
        else if (isName(token)) shape.bits = null
        else shape.bits = BITS.get(token) ?? shape.bits
      }
      yield [nameOf(t.at(at)), shape, from, at]
    }
  }

  /** `type #(…) name (…), name (…)`. */
  private instances([from, to]: Span): void {
    const { t } = this
    const type = nameOf(t.at(from))
    let i = from + 1
    let params: Span | null = null
    if (t.at(i) === '#') {
      params = t.inside(i + 1, to)
      // Without brackets it is a delay: `#5`.
      i = params ? params[1] + 1 : i + 2
    }
    const found: Block[] = []
    for (let more = true; more; i++) {
      if (!isName(t.at(i))) return
      const name = nameOf(t.at(i++))
      while (t.at(i) === '[') i = (t.closing(i, to) ?? i) + 1
      const connections = t.at(i) === '(' ? t.inside(i, to) : null
      if (!connections) return
      found.push({ type, name, params, connections })
      i = connections[1] + 1
      if (i < to && t.at(i) !== ',') return
      more = i < to
    }
    this.module.blocks.push(...found)
  }
}
