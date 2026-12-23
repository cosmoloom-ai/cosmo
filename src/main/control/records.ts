import { type RunInfo, RunState } from '../../core/orchestrator'
import { exportTree, geometry, Handle, rollup, status, type Status } from '../../core/pane_api'
import { Pane, paneSession } from '../../core/panes'
import { AgentKind } from '../../core/providers'
import type { ShellAgent } from '../../core/shell_agents'
import type { Shell } from '../../core/shells'
import { FLOATING, type TerminalKey } from '../../shared/terminals'
import { type Agent, missing, type Rooms, type Tab } from './rooms'

/** The size a layout is told for when nothing drew it yet. */
const SIZE = { cols: 120, rows: 40 }

/** What `cosmo pane …` and the rest answer with: plain records of what is open, as it is now. */
export class Records {
  constructor(private readonly rooms: Rooms) {}

  private get app() {
    return this.rooms.app
  }

  private get book() {
    return this.rooms.book
  }

  // ---- handles --------------------------------------------------------------------

  workspaceHandle = (root: string): string => Handle.workspace(this.book.workspace(root))
  tabHandle = ({ root, layout }: Tab): string => Handle.tab(this.book.workspace(root), this.book.tab(root, layout))
  agentHandle = ({ root, run }: Pick<Agent, 'root'> & { run: { id: string } }): string => Handle.agent(this.book.workspace(root), this.book.agent(root, run.id))

  /** Of a terminal, or of the session a pane shows. */
  paneHandle = ({ root, id }: TerminalKey): string => {
    const run = paneSession(id)
    return run === null ? Handle.terminal(this.book.workspace(root), this.book.terminal(root, id)) : this.agentHandle({ root, run: { id: run } })
  }

  // ---- what is open ---------------------------------------------------------------

  workspace(root: string) {
    const { ws } = this.app.workspaces.get(root)
    const agents = this.rooms.agents(root).filter(({ run }) => RunState.isLive(run.state))
    const last = this.rooms.lastSeen(root)
    return {
      handle: this.workspaceHandle(root), root, name: this.name(root), number: this.book.workspace(root), active: this.app.workspaces.onScreen === root, git: ws.isGit(),
      status: rollup(agents.map(({ run }) => status(run.state, run.unseen))), active_tab: last === null ? null : this.tabHandle(this.rooms.tabOf({ root, id: last })),
      counts: { terminals: this.rooms.shells(root).length, tabs: this.rooms.layouts(root).length, agents: agents.length }, ...this.book.notesField(root)
    }
  }

  /** The user's name for a workspace, else its folder's. */
  name(root: string): string {
    return root === FLOATING ? '' : this.app.prefs.get().sidebar.ws_names[root] || this.app.workspaces.get(root).ws.name()
  }

  tab(tab: Tab) {
    const { root, layout } = tab
    const panes = Pane.terminals(layout)
    const statuses = panes.map((id) => this.paneStatus({ root, id }))
    return {
      handle: this.tabHandle(tab), workspace: this.workspaceHandle(root), number: this.book.tab(root, layout), name: layout.name ?? this.paneName({ root, id: panes[0]! }),
      active: panes.includes(this.rooms.lastSeen(root) ?? ''), terminals: panes.length, status: rollup(statuses)
    }
  }

  private paneStatus({ root, id }: TerminalKey): Status {
    const run = paneSession(id)
    if (run !== null) {
      const info = this.app.sessions.run(root, run)
      return info ? status(info.state, info.unseen) : 'unknown'
    }
    const { agents } = this.app.terminals.of(root)
    const agent = agents.get(id)
    return agent ? status(agent.state, agents.isUnseen(id)) : 'unknown'
  }

  private paneName({ root, id }: TerminalKey): string {
    const run = paneSession(id)
    return run === null ? nameOf(this.shell({ root, id })) : (this.app.sessions.run(root, run)?.title ?? '')
  }

  private shell({ root, id }: TerminalKey): Shell {
    const shell = this.app.terminals.of(root).get(id)
    if (!shell) throw missing(`terminal ${id}`)
    return shell
  }

  /** A shell terminal; for a session's pane the record of the session. */
  terminal(key: TerminalKey): object {
    const run = paneSession(key.id)
    if (run !== null) return this.agent(this.rooms.agent(run))
    const { root, id } = key
    const { entry, session, status: state, error } = this.shell(key)
    const agent = this.app.terminals.of(root).agents.get(id)
    return {
      handle: this.paneHandle(key), id, workspace: this.workspaceHandle(root), tab: this.tabHandle(this.rooms.tabOf(key)), active: this.rooms.lastSeen(root) === id, name: nameOf(this.shell(key)),
      // One that waits for its shell counts: it starts as soon as somebody needs it.
      cwd: this.app.terminals.folder(key), running: state !== 'failed' && (session === null || session.tryWait() === null), revision: session?.generation() ?? 0, status: this.paneStatus(key),
      ...(entry.name && { custom_name: entry.name }), ...(session?.title() && { title: session.title() }), ...(session?.pwd() && { shell_cwd: session.pwd() }), ...(error && { restore_error: error }),
      ...(agent && { agent: this.agentInside(key, agent) }), ...this.book.notesField(id)
    }
  }

  private agentInside(key: TerminalKey, { label, session_id: session }: ShellAgent) {
    return { label, status: this.paneStatus(key), session }
  }

  /** The status of a session now, and how often it has changed. */
  noteStatus(run: RunInfo): { now: Status; seq: number } {
    const now = status(run.state, run.unseen)
    return { now, seq: this.book.statusSeq(run.id, now) }
  }

  agent({ root, run }: Agent) {
    const { now, seq } = this.noteStatus(run)
    const name = this.book.names.get(run.id)
    const live = RunState.isLive(run.state)
    return {
      handle: this.agentHandle({ root, run }), id: run.id, workspace: this.workspaceHandle(root), kind: AgentKind.id(run.agent), kind_label: AgentKind.label(run.agent), title: run.title,
      status: now, state: run.state, live, needs_you: RunState.needsYou(run.state), unseen: run.unseen, starting: run.starting, ready: live && run.state !== 'queued' && !run.starting,
      status_seq: seq, active: this.app.sessions.isOnScreen(root, run.id), cwd: run.cwd, role: run.role, model: run.model, branch: run.branch, task: run.task_id, crew: run.crew_id,
      parent: run.parent, mission: run.mission?.id ?? null, started: run.started, last_line: run.last_line, ...(name && { name }), ...((now === 'idle' || now === 'done') && { finished_seq: seq }), ...this.book.notesField(run.id)
    }
  }

  // ---- layouts --------------------------------------------------------------------

  tree(tab: Tab) {
    const { root, layout } = tab
    const leaf = (id: string) => ({ handle: this.paneHandle({ root, id }), name: this.paneName({ root, id }), cwd: this.app.terminals.folder({ root, id }) })
    const last = this.rooms.lastSeen(root)
    return {
      tab: this.tabHandle(tab), workspace: this.workspaceHandle(root), active: last !== null && Pane.contains(layout, last) ? this.paneHandle({ root, id: last }) : null, tree: exportTree(layout, leaf)
    }
  }

  /** Where each terminal of a tab sits, in cells: as large as its terminals are together. */
  geometry(tab: Tab) {
    const { root, layout } = tab
    const { cols, rows } = this.size(tab)
    return { tab: this.tabHandle(tab), cols, rows, ...geometry(layout, cols, rows, (id) => this.paneHandle({ root, id })) }
  }

  private size({ root, layout }: Tab): { cols: number; rows: number } {
    const shares = Pane.rects(layout, { x: 0, y: 0, w: 1, h: 1 })
    const first = shares.map(([id, share]) => ({ share, size: this.app.terminals.session({ root, id })?.size() })).find(({ size }) => size)
    return first?.size ? { cols: Math.round(first.size[0] / first.share.w), rows: Math.round(first.size[1] / first.share.h) } : SIZE
  }
}

/** The user's name for a terminal, else "Terminal 2". */
export const nameOf = ({ entry }: Shell): string => entry.name ?? `Terminal ${entry.n}`
