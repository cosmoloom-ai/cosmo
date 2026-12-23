/** Reads devicetree source into nodes. Nothing is preprocessed: files it includes count only when they were pasted too, macros stay as written. */

import { Slices } from '../../util/slices'
import { type Span, Tokens, lexer } from './tokens'

const DIRECTIVES = 'include|define|undef|if|ifdef|ifndef|elif|else|endif|pragma|error|warning|line'

const RULE = lexer(
  [/\s+/, /\/\/[^\n]*/, /\/\*[^]*?(?:\*\/|$)/, new RegExp(`#(?<=(?:^|\\n)[ \\t]*#)[ \\t]*(?!include\\b)(?:${DIRECTIVES})\\b(?!-)[^\\n\\\\]*(?:\\\\[^][^\\n\\\\]*)*`)],
  [/"[^"\\]*(?:\\[^][^"\\]*)*"?/, /'[^'\n]'/, /#(?<=(?:^|\n)[ \t]*#)[ \t]*include\b[^\n]*/, /\/include\/\s*"[^"\n]*"/, /\/[a-z][a-z0-9-]*\//, /&\{[^{}\n;]*\}?/, /&\w+/, /[\w,.+\-@#?*$]+/]
)

/** A value of a property: a text, or the cells of `<…>`, references as `&label`. */
export type Value = string | string[]

const MAX_DEPTH = 64

export class DtNode {
  readonly labels: string[] = []
  readonly props = new Map<string, Value[]>()
  readonly children = new Map<string, DtNode>()
  /** Stands for a node that is changed in the text but not defined in it. */
  assumed = false
  readonly depth: number

  constructor(
    readonly name: string,
    readonly parent: DtNode | null
  ) {
    this.depth = parent ? parent.depth + 1 : 0
  }

  /** `bme280` of `bme280@76`. */
  get base(): string {
    return this.name.split('@')[0]!
  }

  get label(): string {
    return this.labels[0] ?? this.base
  }

  texts(prop: string): string[] {
    return (this.props.get(prop) ?? []).filter((v) => typeof v === 'string')
  }

  text(prop: string): string | null {
    return this.texts(prop)[0] ?? null
  }

  /** The first cell of a property. */
  cell(prop: string): string | null {
    return this.props.get(prop)?.find((v) => typeof v !== 'string')?.[0] ?? null
  }

  /** References with the cells after each: `<&gpioa 3 0>, <&gpiob 1 0>`; without their `&`. */
  references(prop: string): [target: string, ...cells: string[]][] {
    const out: [string, ...string[]][] = []
    for (const value of this.props.get(prop) ?? []) {
      if (typeof value === 'string') continue
      for (const cell of value) {
        if (cell.startsWith('&')) out.push([cell.slice(1)])
        else out.at(-1)?.push(cell)
      }
    }
    return out
  }

  /** `okay`, or not said. */
  get enabled(): boolean {
    return /^(okay|ok)$/.test(this.text('status') ?? 'okay')
  }

  /** The node and all below it. */
  *all(): Generator<DtNode> {
    yield this
    for (const child of this.children.values()) yield* child.all()
  }
}

/** `&label { … }` or `/delete-node/ &label;`: done after all nodes are read, so that what they change may stand below them. */
interface Change {
  target: string
  /** The body of an overlay; null deletes the node. */
  body: Span | null
  labels: string[]
}

export class Devicetree {
  readonly root = new DtNode('/', null)
  readonly labels = new Map<string, DtNode>()
  /** Files included but not pasted. */
  includes = 0
  tooDeep = 0
  /** Labels and paths that overlays name and the text does not define. */
  readonly unknown: string[] = []
  /** Where in the text the first thing is that could not be read. */
  private error: number | null = null
  private changes: Change[] = []

  private constructor(
    private text: string,
    private t: Tokens
  ) {}

  static async read(text: string): Promise<Devicetree> {
    const tree = new Devicetree(text, await Tokens.read(text, RULE))
    const slices = new Slices()
    for (let i = 0; i < tree.t.length; ) {
      i = tree.statement(i, tree.t.length, tree.root, true)
      if (slices.over()) await slices.pause()
    }
    for (const change of tree.changes) {
      tree.apply(change)
      if (slices.over()) await slices.pause()
    }
    return tree
  }

  /** The line of the first thing that could not be read. */
  get errorLine(): number | null {
    return this.error === null ? null : this.text.slice(0, this.error).split('\n').length
  }

  private failed(i: number): void {
    const at = this.t.offset(i)
    if (this.error === null || at < this.error) this.error = at
  }

  private past(i: number, to: number): number {
    return (this.t.find(';', i, to) ?? to) + 1
  }

  /** Reads what starts at `i` into `node`, or outside all nodes (`top`); where the next one starts. */
  private statement(i: number, to: number, node: DtNode, top = false): number {
    const { t } = this
    const start = t.at(i)
    if (start === ';') return i + 1
    if (/^(#|\/include\/)/.test(start) && start.includes('include')) {
      this.includes++
      return i + 1
    }
    if (/^\/[a-z]/.test(start)) return this.directive(start, i, to, node, top)
    const labels: string[] = []
    for (; t.at(i + 1) === ':'; i += 2) labels.push(t.at(i))
    const name = t.at(i)
    const next = t.at(i + 1)
    if (next === '{' && name.startsWith('&') && top) {
      const body = t.inside(i + 1, to) ?? [i + 2, to]
      this.changes.push({ target: name.replace(/^&\{?|\}$/g, ''), body, labels })
      return body[1] + 1
    }
    if (/^[\w,.+\-@#?*$]/.test(name) || (name === '/' && top)) {
      if (next === '{') {
        const body = t.inside(i + 1, to) ?? [i + 2, to]
        this.body(body, name === '/' ? node : this.child(node, name), labels)
        return body[1] + 1
      }
      if (next === ';') {
        node.props.set(name, [])
        return i + 2
      }
      if (next === '=') {
        const { values, end } = this.values(i + 2, to)
        node.props.set(name, values)
        if (t.at(end) !== ';' || end >= to) this.failed(i)
        return t.at(end) === ';' ? end + 1 : end
      }
    }
    this.failed(i)
    return this.past(i, to)
  }

  private directive(name: string, i: number, to: number, node: DtNode, top: boolean): number {
    const target = this.t.at(i + 1)
    // A note on the node after it, `/omit-if-no-ref/`.
    if (!/^\/(delete-property|delete-node|memreserve|dts-v1|plugin)\/$/.test(name)) return i + 1
    if (name === '/delete-property/') node.props.delete(target)
    else if (name === '/delete-node/' && target.startsWith('&')) {
      const change = { target: target.replace(/^&\{?|\}$/g, ''), body: null, labels: [] }
      if (top) this.changes.push(change)
      else this.apply(change)
    } else if (name === '/delete-node/') this.remove(node.children.get(target))
    return this.past(i, to)
  }

  private body([from, to]: Span, node: DtNode, labels: readonly string[]): void {
    for (const label of labels) this.name(node, label)
    if (node.depth > MAX_DEPTH) {
      this.tooDeep++
      return
    }
    for (let i = from; i < to; ) i = this.statement(i, to, node)
  }

  private child(parent: DtNode, name: string): DtNode {
    let child = parent.children.get(name)
    if (!child) parent.children.set(name, (child = new DtNode(name, parent)))
    return child
  }

  private name(node: DtNode, label: string): void {
    if (!node.labels.includes(label)) node.labels.push(label)
    if (!this.labels.has(label)) this.labels.set(label, node)
  }

  private remove(node: DtNode | null | undefined): void {
    if (!node?.parent) return
    node.parent.children.delete(node.name)
    for (const n of node.all()) for (const label of n.labels) if (this.labels.get(label) === n) this.labels.delete(label)
  }

  private apply({ target, body, labels }: Change): void {
    let node = target.startsWith('/') ? this.atPath(target) : this.labels.get(target)
    if (!body) return this.remove(node)
    if (!node) {
      this.unknown.push(target)
      node = this.child(this.root, target.split('/').filter(Boolean).at(-1) ?? target)
      node.assumed = true
      if (!target.startsWith('/')) this.name(node, target)
    }
    this.body(body, node, labels)
  }

  private atPath(path: string): DtNode | null {
    let node: DtNode | undefined = this.root
    for (const name of path.split('/').filter(Boolean)) node = node?.children.get(name) ?? [...(node?.children.values() ?? [])].find((c) => c.base === name)
    return node ?? null
  }

  /** `"a", <1 2>, &label`, and where they end. */
  private values(i: number, to: number): { values: Value[]; end: number } {
    const { t } = this
    const values: Value[] = []
    while (i < to) {
      while (t.at(i + 1) === ':') i += 2
      const token = t.at(i)
      if (token === '/bits/') {
        i += 2
        continue
      }
      if (token.startsWith('"')) values.push(token.replace(/^"|"$/g, '').replace(/\\([^])/g, '$1'))
      else if (token === '<') {
        const { cells, end } = this.cells(i + 1, to)
        values.push(cells)
        i = end
      } else if (token.startsWith('&')) values.push([token])
      else if (token === '[') i = t.closing(i, to) ?? i
      // A macro, maybe with arguments.
      else if (/^\w/.test(token)) i = t.closing(i + 1, to) ?? i
      else break
      if (t.at(++i) !== ',') break
      i++
    }
    return { values, end: Math.min(i, to) }
  }

  /** What is in `<…>`: words, references, `MACRO(…)` and `(1 << 3)`, each one cell. */
  private cells(i: number, to: number): { cells: string[]; end: number } {
    const { t } = this
    const cells: string[] = []
    for (; i < to && t.at(i) !== '>' && t.at(i) !== ';'; i++) {
      if (t.at(i + 1) === ':') {
        i++
        continue
      }
      const bracket = t.at(i) === '(' ? i : t.at(i + 1) === '(' ? i + 1 : null
      const close = bracket === null ? null : t.closing(bracket, to)
      cells.push(close === null ? t.at(i) : t.text([i, close + 1]))
      i = close ?? i
    }
    return { cells, end: i }
  }
}
