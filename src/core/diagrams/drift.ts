import type { CodeLinks } from '../knowledge/code/links'
import { Kind } from './kinds'
import { Diagram, type Node } from './model'

/** Where a diagram and the code its boxes name say different things. */
export type Difference =
  /** A box names code that is not there. */
  | { kind: 'gone'; box: string; path: string }
  /** The code of `from` uses that of `to`, and no line joins the two. `via`: one of the imports. */
  | { kind: 'not_drawn'; from: string; to: string; via: [from: string, to: string]; count: number }
  /** A folder beside those of the boxes that no box names; `file`: one in it. */
  | { kind: 'no_box'; path: string; file: string }

/** Lines of these stand for what one part of the code has to do with another. In the others an import says nothing. */
const JOINS: ReadonlySet<Kind> = new Set<Kind>(['high-level', 'microservice', 'c4-container', 'c4-component', 'uml-class', 'uml-package', 'uml-component'])
/** Drawn from these, a project is divided into its boxes. A class diagram shows the few classes it is about. */
const DIVIDES: ReadonlySet<Kind> = new Set<Kind>(['high-level', 'microservice', 'c4-container', 'c4-component', 'uml-package', 'uml-component'])

const MOST = 40

/** The boxes that name code, with what they name. */
export const codeBoxes = (d: Diagram): { id: string; code: string[] }[] => d.nodes.flatMap(({ id, data }) => (data.code?.length ? [{ id, code: data.code }] : []))

/** `links`: what the code says about `codeBoxes`, in their order; null: only `gone` is known. */
export function differences(d: Diagram, gone: readonly { box: string; path: string }[], links: CodeLinks | null): Difference[] {
  const out: Difference[] = gone.map((one) => ({ kind: 'gone', ...one }))
  const kind = Diagram.kind(d)
  if (links === null || Kind.fromId(d.kind) === null) return out
  const boxes = codeBoxes(d)
  const { above, family } = frames(d.nodes)
  const isDrawn = (a: string, b: string): boolean => {
    if (above(a).has(b) || above(b).has(a)) return true
    // A line at the frame around a box, or at a box within it, speaks for it. The frame around both does not.
    const [ofA, ofB] = [family(a), family(b)]
    const both = new Set([...ofA].filter((id) => ofB.has(id)))
    const has = (all: Set<string>, id: string): boolean => all.has(id) && !both.has(id)
    return d.edges.some(({ source, target }) => (has(ofA, source) && has(ofB, target)) || (has(ofB, source) && has(ofA, target)))
  }
  if (JOINS.has(kind)) {
    const told = new Set<string>()
    for (const { from, to, via, count } of links.joined) {
      const [a, b] = [boxes[from]!.id, boxes[to]!.id]
      // One line is missing, also when both use each other.
      if (told.has(`${b} ${a}`) || isDrawn(a, b)) continue
      told.add(`${a} ${b}`)
      out.push({ kind: 'not_drawn', from: a, to: b, via, count })
    }
  }
  if (DIVIDES.has(kind)) out.push(...links.outside.map(({ folder, file }) => ({ kind: 'no_box' as const, path: folder, file })))
  return out.slice(0, MOST)
}

/** Which frames a box is in, and those with all that is within it. */
function frames(nodes: readonly Node[]): { above(id: string): Set<string>; family(id: string): Set<string> } {
  const parents = new Map<string, string[]>()
  const children = new Map<string, readonly string[]>()
  for (const { id, data } of nodes) {
    children.set(id, data.contains ?? [])
    for (const inside of data.contains ?? []) parents.set(inside, [...(parents.get(inside) ?? []), id])
  }
  const reach = (id: string, next: ReadonlyMap<string, readonly string[]>): Set<string> => {
    const found = new Set<string>()
    const open = [id]
    while (open.length > 0) for (const one of next.get(open.pop()!) ?? []) if (!found.has(one)) open.push(...(found.add(one), [one]))
    return found
  }
  return { above: (id) => reach(id, parents), family: (id) => new Set([id, ...reach(id, parents), ...reach(id, children)]) }
}

const nameOf = (d: Diagram, id: string): string => {
  const label = Diagram.node(d, id)?.label
  return label && label !== id ? `"${label}" (\`${id}\`)` : `\`${id}\``
}

/** The same in words, for an agent. */
export const differenceText = (d: Diagram, one: Difference): string => {
  if (one.kind === 'gone') return `${nameOf(d, one.box)} names ${one.path}, which is not there`
  if (one.kind === 'no_box') return `no box names ${one.path}/`
  return `${nameOf(d, one.from)} uses ${nameOf(d, one.to)} in the code (${one.via[0]} imports ${one.via[1]}), and no line joins them`
}
