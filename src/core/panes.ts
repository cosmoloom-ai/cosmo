/**
 * Split panes: terminals (or tab groups, see `tabs.ts`) side by side and stacked, as a tree whose leaves are ids.
 *
 * - A new pane goes right after the one it splits, with half of its share. A split already running that way takes it in.
 * - A closed pane hands its share to the pane before it (the one it was split from), else to the one after.
 * - The focus moves to the nearest pane on that side, the widest overlap among equally near ones.
 * - Dragging a divider moves share only between the two panes beside it, never below `MIN_SHARE` of their split.
 */

/** `row`: left to right ("split right"); `column`: top to bottom ("split down"). */
export type Axis = 'row' | 'column'
export type Dir = 'left' | 'right' | 'up' | 'down'

export interface Split {
  axis: Axis
  children: Pane[]
}

export type Node = { terminal: string } | { split: Split }

export interface Pane {
  weight: number
  node: Node
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** The smallest share of its split a pane can be dragged down to. */
export const MIN_SHARE = 0.07

/** Below this, lengths count as equal. */
const EPS = 1e-4
const UNIT: Rect = { x: 0, y: 0, w: 1, h: 1 }

const SESSION = 'run:'
/** An agent's session shown between the terminals, as the id of its pane. */
export const sessionPane = (run: string): string => SESSION + run
/** The session such a pane shows; null: the pane is a terminal. */
export const paneSession = (id: string): string | null => (id.startsWith(SESSION) ? id.slice(SESSION.length) : null)

const leaf = (id: string, weight = 1): Pane => ({ weight, node: { terminal: id } })
const splitOf = (p: Pane): Split | null => ('split' in p.node ? p.node.split : null)
const total = (children: Pane[]): number => children.reduce((sum, c) => sum + c.weight, 0) || Number.EPSILON
const clamp = (v: number, low: number, high: number): number => Math.min(Math.max(v, low), high)

function at(p: Pane, path: number[]): Pane | null {
  let here: Pane | undefined = p
  for (const i of path) here = here && splitOf(here)?.children[i]
  return here ?? null
}

function pathTo(p: Pane, id: string): number[] | null {
  if ('terminal' in p.node) return p.node.terminal === id ? [] : null
  for (const [i, child] of p.node.split.children.entries()) {
    const below = pathTo(child, id)
    if (below) return [i, ...below]
  }
  return null
}

/** Its simplest form: empty splits go, a split of one becomes that one, a split in a same-way split joins it. */
function simplify(p: Pane): void {
  const split = splitOf(p)
  if (!split) return
  const flat: Pane[] = []
  for (const child of split.children) {
    simplify(child)
    const inner = splitOf(child)
    if (inner?.axis === split.axis || inner?.children.length === 0) {
      const scale = child.weight / total(inner.children)
      flat.push(...inner.children.map((c) => ({ weight: c.weight * scale, node: c.node })))
    } else flat.push(child)
  }
  p.node = flat.length === 1 ? flat[0]!.node : { split: { axis: split.axis, children: flat } }
}

function place(p: Pane, r: Rect, out: [string, Rect][]): void {
  if ('terminal' in p.node) {
    out.push([p.node.terminal, r])
    return
  }
  const { axis, children } = p.node.split
  const sum = total(children)
  const [start, length] = axis === 'row' ? [r.x, r.w] : [r.y, r.h]
  let before = 0
  let from = start
  for (const [i, child] of children.entries()) {
    before += child.weight
    // The last part ends exactly where the whole does.
    const to = i + 1 === children.length ? start + length : start + length * (before / sum)
    place(child, axis === 'row' ? { ...r, x: from, w: to - from } : { ...r, y: from, h: to - from }, out)
    from = to
  }
}

/** How far `to` is from `from` going `dir`, and how much they overlap across that way. */
function measure(from: Rect, to: Rect, dir: Dir): { gap: number; overlap: number } {
  const span = (a: number, aLength: number, b: number, bLength: number): number => Math.min(a + aLength, b + bLength) - Math.max(a, b)
  const overlap = dir === 'left' || dir === 'right' ? span(from.y, from.h, to.y, to.h) : span(from.x, from.w, to.x, to.w)
  switch (dir) {
    case 'left':
      return { gap: from.x - (to.x + to.w), overlap }
    case 'right':
      return { gap: to.x - (from.x + from.w), overlap }
    case 'up':
      return { gap: from.y - (to.y + to.h), overlap }
    case 'down':
      return { gap: to.y - (from.y + from.h), overlap }
  }
}

function readNode(raw: unknown): Node | null {
  const node = raw as { terminal?: unknown; split?: { axis?: unknown; children?: unknown } } | null
  if (typeof node?.terminal === 'string') return { terminal: node.terminal }
  const { axis, children } = node?.split ?? {}
  if ((axis !== 'row' && axis !== 'column') || !Array.isArray(children) || !children.length) return null
  const read = children.map(Pane.from)
  return read.every((c) => c !== null) ? { split: { axis, children: read } } : null
}

export const Pane = {
  /** A layout of one pane. */
  terminal: (id: string): Pane => leaf(id),

  /** A saved layout; `null` when it is not one. */
  from(raw: unknown): Pane | null {
    const saved = raw as { weight?: unknown; node?: unknown } | null
    const node = readNode(saved?.node)
    if (!node) return null
    const weight = typeof saved?.weight === 'number' && saved.weight > 0 ? saved.weight : 1
    return { weight, node }
  },

  /** The id of a leaf. */
  id: (p: Pane): string | null => ('terminal' in p.node ? p.node.terminal : null),

  /** The leaves in reading order (left to right, top to bottom). */
  terminals: (p: Pane): string[] => ('terminal' in p.node ? [p.node.terminal] : p.node.split.children.flatMap(Pane.terminals)),

  contains: (p: Pane, id: string): boolean => pathTo(p, id) !== null,

  /** The pane reached by following child indexes `path`. */
  at,

  /** The child indexes leading to leaf `id`. */
  pathTo,

  /** Put leaf `added` right after `target` along `axis`. False when `target` is not here. */
  split(p: Pane, target: string, axis: Axis, added: string): boolean {
    const path = pathTo(p, target)
    if (!path) return false
    const pane = at(p, path)!
    const index = path.at(-1)
    const parent = index === undefined ? null : splitOf(at(p, path.slice(0, -1))!)
    if (parent?.axis === axis) {
      pane.weight /= 2
      parent.children.splice(index! + 1, 0, leaf(added, pane.weight))
    } else pane.node = { split: { axis, children: [{ weight: 1, node: pane.node }, leaf(added)] } }
    return true
  },

  /** Take leaf `id` out. False when it is not here or is the only pane (the caller drops the whole layout then). */
  remove(p: Pane, id: string): boolean {
    const path = pathTo(p, id)
    const index = path?.at(-1)
    if (!path || index === undefined) return false
    const { children } = splitOf(at(p, path.slice(0, -1))!)!
    const [gone] = children.splice(index, 1)
    const heir = children[Math.max(index - 1, 0)]
    if (heir) heir.weight += gone!.weight
    simplify(p)
    return true
  },

  /** Each leaf's rectangle when the layout fills `r`; neighbours share their edges exactly. */
  rects(p: Pane, r: Rect): [string, Rect][] {
    const out: [string, Rect][] = []
    place(p, r, out)
    return out
  },

  /** The pane the focus moves to from `from` going `dir`. */
  neighbor(p: Pane, from: string, dir: Dir): string | null {
    const all = Pane.rects(p, UNIT)
    const here = all.find(([id]) => id === from)?.[1]
    if (!here) return null
    let best: { id: string; gap: number; overlap: number } | null = null
    for (const [id, rect] of all) {
      const { gap, overlap } = measure(here, rect, dir)
      if (id === from || gap < -EPS || overlap <= EPS) continue
      if (!best || gap < best.gap - EPS || (Math.abs(gap - best.gap) <= EPS && overlap > best.overlap + EPS)) best = { id, gap, overlap }
    }
    return best?.id ?? null
  },

  /**
   * Move the divider after child `index` of the split at `path` by `delta` (a share of that split; positive: right or
   * down). Whether it moved.
   */
  resize(p: Pane, path: number[], index: number, delta: number): boolean {
    const pane = at(p, path)
    const children = (pane && splitOf(pane)?.children) ?? []
    const [first, second] = [children[index], children[index + 1]]
    if (!first || !second || !Number.isFinite(delta)) return false
    const sum = total(children)
    const share = first.weight / sum
    const pair = share + second.weight / sum
    const least = Math.min(MIN_SHARE, pair / 2)
    const moved = clamp(share + delta, least, pair - least)
    if (Math.abs(moved - share) < 1e-7) return false
    first.weight = moved * sum
    second.weight = (pair - moved) * sum
    return true
  },

  /** The parts of the split at `path` get equal shares again. */
  equalize(p: Pane, path: number[]): void {
    const pane = at(p, path)
    for (const child of (pane && splitOf(pane)?.children) ?? []) child.weight = 1
  },

  /** Every split's parts get equal shares. */
  equalizeAll(p: Pane): void {
    for (const child of splitOf(p)?.children ?? []) {
      child.weight = 1
      Pane.equalizeAll(child)
    }
  },

  /** Two leaves trade places; the shares stay with the places. False unless both are here and differ. */
  swap(p: Pane, a: string, b: string): boolean {
    const [pathA, pathB] = [pathTo(p, a), pathTo(p, b)]
    if (a === b || !pathA || !pathB) return false
    at(p, pathA)!.node = { terminal: b }
    at(p, pathB)!.node = { terminal: a }
    return true
  },

  /** The leaf after `id` in reading order (`forward`) or before it, wrapping around. */
  cycle(p: Pane, id: string, forward: boolean): string | null {
    const order = Pane.terminals(p)
    const i = order.indexOf(id)
    if (i < 0 || order.length < 2) return null
    return order[(i + (forward ? 1 : order.length - 1)) % order.length]!
  },

  /**
   * Move a divider next to leaf `id` toward `dir` by `amount`: the one on that side of the pane in the nearest split
   * running that way, else the one on its other side.
   */
  resizeToward(p: Pane, id: string, dir: Dir, amount: number): boolean {
    const path = pathTo(p, id)
    if (!path) return false
    const axis: Axis = dir === 'left' || dir === 'right' ? 'row' : 'column'
    const forward = dir === 'right' || dir === 'down'
    const delta = forward ? amount : -amount
    let otherSide: (() => boolean) | null = null
    for (let depth = path.length - 1; depth >= 0; depth--) {
      const parent = path.slice(0, depth)
      const split = splitOf(at(p, parent)!)!
      if (split.axis !== axis) continue
      const i = path[depth]!
      const after = i + 1 < split.children.length ? i : null
      const before = i > 0 ? i - 1 : null
      const [near, far] = forward ? [after, before] : [before, after]
      if (near !== null) return Pane.resize(p, parent, near, delta)
      if (far !== null) otherSide ??= () => Pane.resize(p, parent, far, delta)
    }
    return otherSide?.() ?? false
  },

  /** Give child `index` of the split at `path` the share `ratio` (0.1 to 0.9) of the pair it forms with the next one. */
  setRatio(p: Pane, path: number[], index: number, ratio: number): boolean {
    const pane = at(p, path)
    const children = (pane && splitOf(pane)?.children) ?? []
    const [first, second] = [children[index], children[index + 1]]
    if (!first || !second || !Number.isFinite(ratio)) return false
    const pair = first.weight + second.weight
    return Pane.resize(p, path, index, (pair * clamp(ratio, 0.1, 0.9) - first.weight) / total(children))
  },
}
