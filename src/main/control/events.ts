import { isDeepStrictEqual } from 'node:util'
import type { EVENTS } from '../../core/pane_api'
import type { TermSession } from '../../core/term'
import { coalesce } from '../../core/util/timing'
import type { TerminalKey } from '../../shared/terminals'
import type { Records } from './records'
import type { Rooms } from './rooms'

/** What happens at the same moment is told together. */
const TOLD_MS = 100

export type Event = { event: (typeof EVENTS)[number] } & Record<string, unknown>

interface Thing {
  workspace: string
  name: string
  record: Record<string, unknown>
}
interface Seen extends Thing {
  agent: string
  status: string
}
interface Focus {
  workspace: string | null
  tab: string | null
  terminal: string | null
}

/** All that is open at one moment, by handle. */
export interface Picture {
  workspaces: Map<string, Thing>
  tabs: Map<string, Thing>
  terminals: Map<string, Thing>
  agents: Map<string, Seen>
  layouts: Map<string, Thing>
  /** The programs in the terminals. */
  sessions: Map<string, TermSession>
  active: Focus
}

export function pictureOf(rooms: Rooms, records: Records): Picture {
  const picture: Picture = { workspaces: new Map(), tabs: new Map(), terminals: new Map(), agents: new Map(), layouts: new Map(), sessions: new Map(), active: { workspace: null, tab: null, terminal: null } }
  for (const root of rooms.roots) {
    const own = records.workspace(root)
    const workspace = own.handle
    picture.workspaces.set(workspace, { workspace, name: own.name, record: own })
    if (own.active) picture.active.workspace = workspace
    for (const layout of rooms.layouts(root)) {
      const tab = records.tab({ root, layout })
      picture.tabs.set(tab.handle, { workspace, name: tab.name, record: tab })
      // Where the focus is has events of its own.
      picture.layouts.set(tab.handle, { workspace, name: '', record: { ...records.tree({ root, layout }), active: null } })
    }
    for (const { id, session } of rooms.shells(root)) {
      const record = records.terminal({ root, id }) as { handle: string; name: string; agent?: { label: string; status: string } }
      picture.terminals.set(record.handle, { workspace, name: record.name, record: { ...record } })
      if (session) picture.sessions.set(record.handle, session)
      if (record.agent) picture.agents.set(record.handle, { workspace, name: '', record: {}, agent: record.agent.label, status: record.agent.status })
    }
    for (const agent of rooms.agents(root)) {
      const record = records.agent(agent)
      picture.agents.set(record.handle, { workspace, name: record.name ?? '', record, agent: record.kind, status: record.status })
    }
  }
  const shown = rooms.onScreen()
  if (shown) picture.active = { ...picture.active, tab: records.tabHandle(rooms.tabOf(shown)), terminal: records.paneHandle(shown) }
  return picture
}

const added = <T>(before: Map<string, T>, now: Map<string, T>): [string, T][] => [...now].filter(([handle]) => !before.has(handle))

/** What happened between two pictures. */
export function changesOf(before: Picture, now: Picture): Event[] {
  const events: Event[] = []
  const tell = (event: Event['event'], fields: Record<string, unknown>): void => void events.push({ event, ...fields })
  const renamed = (kind: 'workspaces' | 'tabs', event: Event['event'], fields: (handle: string, thing: Thing) => object): void => {
    for (const [handle, thing] of now[kind]) if (before[kind].has(handle) && before[kind].get(handle)!.name !== thing.name) tell(event, { ...fields(handle, thing), name: thing.name })
  }

  for (const [workspace, { record }] of added(before.workspaces, now.workspaces)) tell('workspace.opened', { workspace, record })
  renamed('workspaces', 'workspace.renamed', (workspace) => ({ workspace }))
  for (const [workspace] of added(now.workspaces, before.workspaces)) tell('workspace.closed', { workspace })
  if (now.active.workspace && now.active.workspace !== before.active.workspace) tell('workspace.activated', { workspace: now.active.workspace })

  for (const [tab, { workspace, record }] of added(before.tabs, now.tabs)) tell('tab.opened', { tab, workspace, record })
  renamed('tabs', 'tab.renamed', (tab, { workspace }) => ({ tab, workspace }))
  for (const [tab, { workspace }] of added(now.tabs, before.tabs)) tell('tab.closed', { tab, workspace })
  if (now.active.tab && now.active.tab !== before.active.tab) tell('tab.activated', { tab: now.active.tab, workspace: now.tabs.get(now.active.tab)?.workspace })

  for (const [terminal, { workspace, record }] of added(before.terminals, now.terminals)) tell('terminal.opened', { terminal, workspace, record })
  for (const [terminal, { workspace, record }] of added(now.terminals, before.terminals)) tell(record.running === false ? 'terminal.exited' : 'terminal.closed', { terminal, workspace })
  if (now.active.terminal && now.active.terminal !== before.active.terminal) tell('terminal.activated', { terminal: now.active.terminal, workspace: now.active.workspace })

  for (const [terminal, { workspace, agent, status, record }] of now.agents) {
    const old = before.agents.get(terminal)
    if (!old) tell('agent.appeared', { terminal, workspace, agent })
    const { title, name, notes } = record
    if (old?.status !== status) tell('agent.status', { terminal, workspace, agent, status, ...(title !== undefined && { title }), ...(name !== undefined && { name }), ...(notes !== undefined && { notes }) })
  }
  for (const [terminal, { workspace, agent }] of added(now.agents, before.agents)) tell('agent.left', { terminal, workspace, agent })
  for (const [tab, { workspace, record }] of now.layouts) {
    const old = before.layouts.get(tab)
    if (old && !isDeepStrictEqual(old.record, record)) tell('layout.changed', { tab, workspace, layout: record })
  }
  return events
}

/** The events of `events.subscribe`. They are worked out only while somebody listens. */
export class Events {
  private last: Picture | null = null
  private readonly stops: (() => void)[]
  private readonly look = coalesce(() => this.compare(), 0, TOLD_MS)

  constructor(private readonly rooms: Rooms, private readonly records: Records, private readonly channel: { hasSubscribers(): boolean; emit(event: Event): void }) {
    const { sessions, terminals, workspaces, prefs, window } = rooms.app
    const look = (): void => {
      if (this.last) this.look()
    }
    this.stops = [
      sessions.on('change', look), terminals.on('change', look), terminals.on('closed', (gone) => this.noteEnd(gone)), terminals.on('look', look), workspaces.on('change', look), prefs.on('change', look), window.on('page', look)
    ]
  }

  /** Somebody is about to listen: they hear what happens from now on. */
  begin(): void {
    if (this.channel.hasSubscribers()) this.look.flush()
    this.last = pictureOf(this.rooms, this.records)
  }

  /** Its program ended by itself: nobody closed the terminal. */
  private noteEnd(gone: TerminalKey): void {
    if (!this.last) return
    const handle = this.records.paneHandle(gone)
    const ended = (this.last.sessions.get(handle)?.tryWait() ?? null) !== null
    const terminal = this.last.terminals.get(handle)
    if (ended && terminal) terminal.record.running = false
    this.look()
  }

  private compare(): void {
    if (!this.last || !this.channel.hasSubscribers()) return void (this.last = null)
    const now = pictureOf(this.rooms, this.records)
    const events = changesOf(this.last, now)
    this.last = now
    for (const event of events) this.channel.emit(event)
  }

  close(): void {
    this.look.cancel()
    for (const stop of this.stops) stop()
  }
}
