import { type Axis, type Dir, Pane } from '../panes'
import { invalid } from './errors'

const DIRS: Dir[] = ['left', 'right', 'up', 'down']

/** A direction as the API spells it. */
export function dir(s: string): Dir {
  if (!DIRS.includes(s as Dir)) throw invalid(`direction \`${s}\`: left, right, up or down`)
  return s as Dir
}

/** Where a split puts the new terminal: `right` (side by side) or `down`. */
export function splitAxis(s: string): Axis {
  if (s !== 'right' && s !== 'down') throw invalid(`direction \`${s}\`: right or down`)
  return s === 'right' ? 'row' : 'column'
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000

/** A layout as the API shows it; `T` describes a terminal. */
export type Tree<T> = { weight?: number } & ({ terminal: T } | { split: Axis; parts: Tree<T>[] })

export function exportTree<T>(p: Pane, leaf: (id: string) => T): Tree<T> {
  if ('terminal' in p.node) return { terminal: leaf(p.node.terminal) }
  const { axis, children } = p.node.split
  const total = children.reduce((sum, c) => sum + c.weight, 0)
  return { split: axis, parts: children.map((c) => ({ ...exportTree(c, leaf), weight: round3(c.weight / total) })) }
}

/** A terminal a plan asks for. */
export interface PlannedTerminal {
  name: string | null
  cwd: string | null
  /** Typed into the shell once it is up. */
  command: string[] | null
}

/** A layout to build (`layout.apply`). */
export type Plan = { weight: number } & ({ terminal: PlannedTerminal } | { split: Axis; parts: Plan[] })

const MAX_PLAN_DEPTH = 32

export const Plan = {
  parse(raw: unknown, depth = 0): Plan {
    if (depth > MAX_PLAN_DEPTH) throw invalid('the layout is nested too deep')
    const { terminal, split, parts, weight = 1 } = (raw ?? {}) as Record<string, unknown>
    if (typeof weight !== 'number' || !(weight > 0 && weight < Infinity)) throw invalid("a part's `weight` is a positive number")
    if (typeof terminal === 'object' && terminal !== null) return { weight, terminal: plannedTerminal(terminal) }
    if (split !== 'row' && split !== 'column') throw invalid('a layout node is {terminal: …} or {split: row|column, parts: […]}')
    if (!Array.isArray(parts) || parts.length < 2) throw invalid('a split has at least two `parts`')
    return { weight, split, parts: parts.map((p) => Plan.parse(p, depth + 1)) }
  },

  /** The terminals, in reading order. */
  terminals: (p: Plan): PlannedTerminal[] => ('terminal' in p ? [p.terminal] : p.parts.flatMap(Plan.terminals)),

  /** The layout with `ids`, one per terminal in the order of `Plan.terminals`. */
  build(p: Plan, ids: readonly string[]): Pane {
    const left = [...ids]
    const make = (p: Plan): Pane => {
      if ('terminal' in p) return { weight: p.weight, node: { terminal: left.shift()! } }
      return { weight: p.weight, node: { split: { axis: p.split, children: p.parts.map(make) } } }
    }
    return { ...make(p), weight: 1 }
  }
}

function plannedTerminal(raw: object): PlannedTerminal {
  const { name, cwd, command } = raw as Record<string, unknown>
  const words = command ?? []
  if (!Array.isArray(words) || !words.every((w) => typeof w === 'string')) throw invalid('`command` is a list of strings')
  const text = (v: unknown): string | null => (typeof v === 'string' ? v : null)
  return { name: text(name), cwd: text(cwd), command: words.length ? words : null }
}

export interface Geometry {
  terminals: { terminal: string; cells: { x: number; y: number; width: number; height: number } }[]
  /** `split`: the path to its split, `index`: the part before it, `ratio`: that part's share of the pair it divides. */
  dividers: { split: number[]; index: number; axis: Axis; ratio: number }[]
}

/** Where each terminal of a layout sits, in cells, and every divider. */
export function geometry(p: Pane, cols: number, rows: number, handle: (id: string) => string): Geometry {
  const terminals = Pane.rects(p, { x: 0, y: 0, w: cols, h: rows }).map(([id, r]) => {
    // Rounded edges, not sizes, so that neighbours still touch.
    const [x, y] = [Math.round(r.x), Math.round(r.y)]
    return { terminal: handle(id), cells: { x, y, width: Math.round(r.x + r.w) - x, height: Math.round(r.y + r.h) - y } }
  })
  return { terminals, dividers: dividers(p, []) }
}

function dividers(p: Pane, path: number[]): Geometry['dividers'] {
  if ('terminal' in p.node) return []
  const { axis, children } = p.node.split
  const own = children.slice(0, -1).map((c, index) => ({ split: path, index, axis, ratio: round3(c.weight / (c.weight + children[index + 1]!.weight)) }))
  return [...own, ...children.flatMap((c, i) => dividers(c, [...path, i]))]
}

/** A command as words typed into a shell, quoted so that each arrives as it is. */
export function commandLine(argv: readonly string[], platform = process.platform): string {
  const quote = platform === 'win32' ? (a: string) => `"${a.replaceAll('"', '\\"')}"` : (a: string) => `'${a.replaceAll("'", "'\\''")}'`
  return argv.map((a) => (/^[\p{Alphabetic}\p{N}_@%+=:,./\\-]+$/u.test(a) && (platform === 'win32' || !a.includes('\\')) ? a : quote(a))).join(' ')
}
