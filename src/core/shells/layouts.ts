import { type Axis, Pane, paneSession } from '../panes'

/** Where a pane goes: beside `beside`, to its right or below it, or on the other side with `before`. */
export interface Spot {
  beside: string
  axis: Axis
  before: boolean
}

/** What the user gave a tab. */
export interface TabLook {
  name?: string
  color?: string
  /** It stays at the front. */
  pinned?: boolean
}
/** One tab: terminals split side by side and stacked. */
export type Layout = Pane & TabLook

export const Layout = {
  /** A saved layout; null when it is not one. */
  from(raw: unknown): Layout | null {
    const pane = Pane.from(raw)
    if (!pane) return null
    const { name, color, pinned } = raw as { [Key in keyof TabLook]: unknown }
    return { ...pane, ...(typeof name === 'string' && { name }), ...(typeof color === 'string' && { color }), ...(pinned === true && { pinned }) }
  }
}

/** How a workspace's terminals are split. Each is in exactly one layout; one that is not split has a layout to itself. */
export class Layouts {
  private panes: Layout[]

  /** The saved layouts, made to hold exactly the terminals `ids`, and the sessions that were shown between them. */
  constructor(saved: Layout[], ids: readonly string[]) {
    const missing = new Set(ids)
    const sessions = new Set<string>()
    const isNew = (id: string): boolean => (paneSession(id) === null ? missing.delete(id) : !sessions.has(id) && Boolean(sessions.add(id)))
    this.panes = saved.flatMap((pane) => {
      const twice = Pane.terminals(pane).filter((id) => !isNew(id))
      return prune(pane, twice) ?? []
    })
    for (const id of missing) this.add(id)
  }

  /** In the order the sidebar lists them. */
  all(): readonly Layout[] {
    return this.panes
  }

  of(id: string): Layout | null {
    return this.panes.find((pane) => Pane.contains(pane, id)) ?? null
  }

  add(id: string, at = this.panes.length): void {
    this.panes.splice(at, 0, Pane.terminal(id))
  }

  /** Put a terminal that is in no layout beside another. */
  split(id: string, { beside, axis, before }: Spot): void {
    const pane = this.of(beside)
    if (!pane) return this.add(id)
    Pane.split(pane, beside, axis, id)
    if (before) Pane.swap(pane, beside, id)
  }

  /** Take a terminal out; returns the one that has its place now: the one before it in the split, else the one after. */
  remove(id: string): string | null {
    const pane = this.of(id)
    if (!pane) return null
    const order = Pane.terminals(pane)
    const at = order.indexOf(id)
    if (!Pane.remove(pane, id)) this.panes.splice(this.panes.indexOf(pane), 1)
    return order[at - 1] ?? order[at + 1] ?? null
  }

  /** Move a terminal beside another, or (null) into a layout of its own after the one it left. Whether it moved. */
  move(id: string, to: Spot | null): boolean {
    const pane = this.of(id)
    if (!pane || (to && (to.beside === id || !this.of(to.beside)))) return false
    if (!to && Pane.id(pane) === id) return false
    const at = this.panes.indexOf(pane)
    this.remove(id)
    if (to) this.split(id, to)
    else this.add(id, at + 1)
    return true
  }

  /** Move the layout that holds `id` by `by` places, round and round. Whether it moved. */
  shift(id: string, by: number): boolean {
    const [from, count] = [this.panes.findIndex((pane) => Pane.contains(pane, id)), this.panes.length]
    const to = (((from + by) % count) + count) % count
    if (from < 0 || to === from) return false
    this.panes.splice(to, 0, ...this.panes.splice(from, 1))
    return true
  }

  /** Give the layout that holds `id` a name, a colour or a place at the front; null takes it away. Whether it has one. */
  dress(id: string, look: { [Key in keyof TabLook]: TabLook[Key] | null }): boolean {
    const pane = this.of(id)
    if (!pane) return false
    for (const key of ['name', 'color', 'pinned'] as const) if (key in look) Object.assign(pane, { [key]: look[key] || undefined })
    // Those at the front stay together, in the order they came there.
    if ('pinned' in look) this.panes = [...this.panes.filter((p) => p.pinned && p !== pane), pane, ...this.panes.filter((p) => !p.pinned && p !== pane)]
    return true
  }

  /** Put the layout that holds `id` at place `to`; those at the front stay before the others. Whether it moved. */
  put(id: string, to: number): boolean {
    const from = this.panes.findIndex((pane) => Pane.contains(pane, id))
    if (from < 0) return false
    const front = this.panes.filter((pane) => pane.pinned).length
    const [least, most] = this.panes[from]!.pinned ? [0, front - 1] : [front, this.panes.length - 1]
    const at = Math.min(Math.max(to, least), most)
    if (at === from) return false
    this.panes.splice(at, 0, ...this.panes.splice(from, 1))
    return true
  }

  /** `back`, taken out of the layout `was`, are here again: as they were, or beside what is left of it when that changed meanwhile. */
  restore(was: Layout, back: readonly string[], at: number): void {
    const around = [...new Set(Pane.terminals(was).map((id) => this.of(id)).filter((pane) => pane !== null))]
    const [rest] = around
    const stayed = rest ? Pane.terminals(rest) : []
    const shape = prune(was, Pane.terminals(was).filter((id) => !back.includes(id) && !stayed.includes(id)))
    if (!shape) return
    if (!rest) this.panes.splice(at, 0, shape)
    else if (around.length === 1 && stayed.every((id) => Pane.contains(shape, id))) this.panes[this.panes.indexOf(rest)] = shape
    else for (const id of back) this.split(id, { beside: stayed.at(-1)!, axis: 'row', before: false })
  }

  /** The layouts as they are without some terminals. */
  without(ids: readonly string[]): Layout[] {
    return structuredClone(this.panes).flatMap((pane) => prune(pane, ids) ?? [])
  }
}

/** `pane` without `ids`; null when nothing is left. */
function prune(pane: Layout, ids: readonly string[]): Layout | null {
  for (const id of ids) if (Pane.contains(pane, id) && !Pane.remove(pane, id)) return null
  // Nothing beside it shares its space.
  return { ...pane, weight: 1 }
}
