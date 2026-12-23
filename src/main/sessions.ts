import type { Notice } from '../core/attention'
import { workspace_trust } from '../core/config'
import * as inbox from '../core/inbox'
import { now } from '../core/model'
import { Orchestrator, type Report, type RunInfo } from '../core/orchestrator'
import { Emitter } from '../core/util/emitter'
import type { Workspace } from '../core/workspace'
import type { Work } from '../shared/work'
import type { Settings } from './settings'
import { workList, type WorkSource } from './work'
import type { Resident } from './workspaces'

interface Events {
  /** Something a list of sessions shows changed in this workspace. */
  change: { root: string }
  /** What is shown of one session changed, it is new, or it is gone. */
  run: { root: string; id: string }
  chat: { root: string; id: string }
  notice: { root: string } & Notice
  report: { root: string; id: string } & Report
  ended: { root: string; id: string; state: 'done' | 'failed' | 'stopped' }
  /** The Inbox of this workspace changed. */
  inbox: { root: string }
  /** The user looks at this session now. */
  look: { root: string; id: string }
  /** Another session, or none, is on screen. */
  screen: void
  /** Whether a window of ours has the keyboard now. */
  front: boolean
}

interface Entry {
  ws: Workspace
  orchestrator: Orchestrator
  /** The state each session was seen in last, and since when. */
  states: Map<string, { state: string; since: number }>
}

/** The agent sessions of all open workspaces. */
export class Sessions extends Emitter<Events> implements Resident {
  private readonly entries = new Map<string, Entry>()
  private clock: NodeJS.Timeout | null = null
  /** What the user looks at, and whether a window of ours has the keyboard. */
  private viewed: { root: string; id: string } | null = null
  /** The same for each window; the one looked at last is `viewed`. */
  private readonly views = new Map<number, { root: string; id: string }>()
  private focused = true
  /** The missions of a workspace, whose sessions stand under them in the lists. */
  missionsOf: (root: string) => NonNullable<WorkSource['missions']> = () => []

  constructor(private readonly settings: Settings) {
    super()
    settings.on('change', () => {
      for (const { orchestrator } of this.entries.values()) orchestrator.setConfig(settings.get())
    })
    workspace_trust.onChange(() => {
      for (const { orchestrator } of this.entries.values()) this.resume(orchestrator)
    })
  }

  async open(ws: Workspace): Promise<void> {
    const { root } = ws
    const orchestrator = await Orchestrator.open(ws, this.settings.get())
    const entry: Entry = { ws, orchestrator, states: new Map() }
    this.entries.set(root, entry)
    for (const run of orchestrator.runs()) entry.states.set(run.id, { state: run.state, since: run.ended ?? run.started })
    orchestrator.on('run', ({ id }) => {
      this.note(entry, id)
      this.emit('run', { root, id })
      this.emit('change', { root })
    })
    orchestrator.on('chat', ({ id }) => this.emit('chat', { root, id }))
    orchestrator.on('notice', (notice) => this.emit('notice', { root, ...notice }))
    orchestrator.on('report', (report) => this.emit('report', { root, ...report }))
    orchestrator.on('ended', (end) => this.emit('ended', { root, ...end }))
    ws.events.on('change', ({ domain }) => {
      if (domain !== 'inbox') return
      this.emit('inbox', { root })
      this.emit('change', { root })
    })
    this.clock ??= setInterval(() => {
      for (const { orchestrator } of this.entries.values()) orchestrator.tick()
    }, 1000)
  }

  /** What ran when Cosmo ended goes on; those who follow the sessions are there by now. */
  ready(root: string): void {
    this.resume(this.of(root))
  }

  /** `leave`: agents in the background core go on. */
  async close(root: string, how: 'stop' | 'leave'): Promise<void> {
    const entry = this.entries.get(root)
    if (!entry) return
    this.entries.delete(root)
    if (this.entries.size === 0 && this.clock) {
      clearInterval(this.clock)
      this.clock = null
    }
    await (how === 'leave' ? entry.orchestrator.detach() : entry.orchestrator.shutdown())
  }

  private resume(orchestrator: Orchestrator): void {
    const { resume_agents_on_restore, continue_cut_turns } = this.settings.get()
    if (resume_agents_on_restore) orchestrator.resumeInterrupted({ tell: continue_cut_turns })
  }

  private note({ orchestrator, states }: Entry, id: string): void {
    const run = orchestrator.run(id)
    if (!run) states.delete(id)
    else if (states.get(id)?.state !== run.state) states.set(id, { state: run.state, since: now() })
  }

  /** The sessions of an open workspace. Throws when it is not open. */
  of(root: string): Orchestrator {
    const entry = this.entries.get(root)
    if (!entry) throw new Error(`${root} is not open`)
    return entry.orchestrator
  }

  all(): { root: string; orchestrator: Orchestrator }[] {
    return [...this.entries].map(([root, { orchestrator }]) => ({ root, orchestrator }))
  }

  run(root: string, id: string): RunInfo | null {
    return this.entries.get(root)?.orchestrator.run(id) ?? null
  }

  /** The sessions as lists show them. */
  work(): Work[] {
    return [...this.entries].flatMap(([root, { ws, orchestrator, states }]) => workList({
      root, runs: orchestrator.runs(), items: inbox.load(ws.store).filter((item) => item.state === 'open'), since: (run) => states.get(run.id)?.since ?? run.started,
      missions: this.missionsOf(root)
    }))
  }

  /** The session on screen in a window; null when none is. */
  look(viewed: { root: string; id: string } | null, window = 0): void {
    this.views.delete(window)
    if (viewed) this.views.set(window, viewed)
    this.viewed = [...this.views.values()].at(-1) ?? null
    this.tellViewed()
    this.emit('screen')
    if (viewed && this.focused) this.seen(viewed)
  }

  /** The session on screen. */
  get onScreen(): { root: string; id: string } | null {
    return this.viewed
  }

  /** Whether a window of ours has the keyboard. */
  get inFront(): boolean {
    return this.focused
  }

  isOnScreen(root: string, id: string): boolean {
    return [...this.views.values()].some((viewed) => viewed.root === root && viewed.id === id)
  }

  private seen({ root, id }: { root: string; id: string }): void {
    this.markRead(root, id)
    this.emit('look', { root, id })
  }

  /** The user has seen what an agent reported and why it failed. */
  private markRead(root: string, id: string): void {
    const ws = this.entries.get(root)?.ws
    const isRead = (item: inbox.InboxItem): boolean => item.run_id === id && item.state === 'open' && (item.kind === 'report' || item.kind === 'error')
    if (!ws || !inbox.load(ws.store).some(isRead)) return
    inbox.updateWhere(ws.store, isRead, (item) => (item.state = 'archived'))
    ws.events.bump('inbox')
  }

  setFocused(focused: boolean): void {
    if (focused !== this.focused) this.emit('front', focused)
    this.focused = focused
    this.tellViewed()
    if (focused) for (const viewed of this.views.values()) this.seen(viewed)
  }

  private tellViewed(): void {
    for (const [root, { orchestrator }] of this.entries) {
      const [last = null, ...beside] = [...this.views.values()].reverse().flatMap((viewed) => (viewed.root === root ? viewed.id : []))
      orchestrator.setViewing(last, this.focused, beside)
    }
  }
}
