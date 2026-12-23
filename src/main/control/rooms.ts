import { MethodError } from '../../core/control'
import type { RunInfo } from '../../core/orchestrator'
import { Handle } from '../../core/pane_api'
import { Pane, paneSession, sessionPane } from '../../core/panes'
import type { Layout, Shell } from '../../core/shells'
import { inside, samePath } from '../../core/util/paths'
import type { Page } from '../../shared/page'
import { FLOATING, type TerminalKey } from '../../shared/terminals'
import type { App } from '../app'
import type { Book } from './book'

export const missing = (what: string): MethodError => new MethodError('not_found', `${what} not found`)

export interface Tab {
  root: string
  layout: Layout
}
/** A session, by its workspace. */
export interface Agent {
  root: string
  run: RunInfo
}

/** What is open, and how a caller names it: a handle, an id, a folder, an agent's name, or nothing for what it is in itself. */
export class Rooms {
  /** The terminal the user looked at last, by workspace. */
  private readonly looked = new Map<string, string>()
  private floating = false

  constructor(readonly app: App, readonly book: Book) {
    app.terminals.on('look', ({ root, id }) => {
      if (root === FLOATING) this.floating = id !== null
      if (id !== null) this.looked.set(root, id)
    })
  }

  /** The folders of the open workspaces, in the user's order. */
  get roots(): string[] {
    return this.app.workspaces.all().map(({ root }) => root)
  }

  shells(root: string): readonly Shell[] {
    const all = this.app.terminals.of(root).list()
    for (const { id } of all) this.book.terminal(root, id)
    return all
  }

  layouts(root: string): readonly Layout[] {
    return this.app.terminals.of(root).layouts()
  }

  /** The sessions of a workspace, the oldest first: that is how they are numbered. */
  agents(root: string): Agent[] {
    return this.app.sessions.of(root).runs().toReversed().map((run) => {
      this.book.agent(root, run.id)
      return { root, run }
    })
  }

  // ---- what a caller names --------------------------------------------------------

  /** The workspace `named`; without a name the one the caller works in, else the one on screen. */
  workspace(named: string | null, from: string | null): string {
    const root = named === null ? this.around(from) : this.workspaceNamed(named)
    if (root !== null) return root
    throw named === null ? new MethodError('no_workspace', 'no workspace is open') : missing(`workspace ${named}`)
  }

  private around(folder: string | null): string | null {
    const around = folder ? this.roots.filter((root) => inside(folder, root)).toSorted((a, b) => b.length - a.length) : []
    return around[0] ?? this.app.workspaces.onScreen
  }

  private workspaceNamed(named: string): string | null {
    const handle = Handle.parse(named)
    const root = handle ? this.book.rootOf(handle.workspace) : named
    return this.roots.find((open) => root !== null && samePath(open, root)) ?? null
  }

  /** A terminal, or a session's own (the id of its pane). */
  terminal(named: string): TerminalKey {
    const handle = Handle.parse(named)
    const at = handle && this.book.rootOf(handle.workspace)
    const id = handle?.n && at !== null && (handle.kind === 'term' || handle.kind === 'agent') ? this.book.idOf(at, handle.kind, handle.n) : handle ? null : named
    for (const root of id === null ? [] : [...this.roots, FLOATING]) {
      if (handle && root !== at) continue
      if (this.app.terminals.of(root).get(id!)) return { root, id: id! }
    }
    try {
      const { root, run } = this.agent(named)
      return { root, id: sessionPane(run.id) }
    } catch {
      throw missing(`terminal ${named}`)
    }
  }

  /** A terminal in a tab: `named`, else the one that asks, else the one the user looked at last. */
  pane(named: string | null, caller: string | null, from: string | null): TerminalKey {
    const key = named === null ? this.paneHere(caller, from) : this.terminal(named)
    if (key && this.app.terminals.of(key.root).layout(key.id)) return key
    throw named === null ? missing('terminal') : missing(`terminal ${named}`)
  }

  private paneHere(caller: string | null, from: string | null): TerminalKey | null {
    try {
      if (caller !== null) return this.pane(caller, null, null)
    } catch {
      // A session asks, which is in no tab.
    }
    const root = this.workspace(null, from)
    const id = this.lastSeen(root)
    return id === null ? null : { root, id }
  }

  tab(named: string): Tab {
    const handle = Handle.parse(named)
    const root = handle?.kind === 'tab' ? this.book.rootOf(handle.workspace) : null
    const layout = root !== null && (root === FLOATING || this.roots.includes(root)) ? this.layouts(root).find((one) => this.book.tab(root, one) === handle!.n) : undefined
    if (!layout) throw missing(`tab ${named}`)
    return { root: root!, layout }
  }

  tabOf({ root, id }: TerminalKey): Tab {
    const layout = this.app.terminals.of(root).layout(id)
    if (!layout) throw missing('tab')
    return { root, layout }
  }

  /** A session: by its handle, its id, or the name it was given. */
  agent(named: string): Agent {
    const handle = Handle.parse(named)
    const at = handle && this.book.rootOf(handle.workspace)
    const id = handle?.kind === 'agent' && at !== null ? this.book.idOf(at, 'agent', handle.n) : (paneSession(named) ?? [...this.book.names].find(([, name]) => name === named)?.[0] ?? named)
    for (const root of this.roots) {
      const run = id === null ? null : this.app.sessions.run(root, id)
      if (run) return { root, run }
    }
    throw new MethodError('agent_not_found', `agent ${named} not found`)
  }

  // ---- on screen ------------------------------------------------------------------

  /** The terminal in the window's sheet; null while another page is there. */
  onScreen(): TerminalKey | null {
    const { shown } = this.app.window
    if (shown?.page.place !== 'terminals') return null
    const id = this.lastSeen(shown.root)
    return id === null ? null : { root: shown.root, id }
  }

  /** The terminal of a workspace the user looked at last; its first one when that is gone. */
  lastSeen(root: string): string | null {
    const seen = this.looked.get(root)
    if (seen !== undefined && this.app.terminals.of(root).layout(seen)) return seen
    const [first] = this.layouts(root)
    return first ? Pane.terminals(first)[0]! : null
  }

  /** Has the window show a page. It comes to the front only with `front`: whoever asks must not take the keyboard from another app. */
  show(root: string, page: Page, front = false): void {
    const { app } = this
    app.workspaces.show(root)
    if (page.place === 'terminals' && page.shell !== null) this.looked.set(root, page.shell)
    app.window[front ? 'run' : 'send']('page.show', { root, page, draft: null })
  }

  /** A terminal in its tab, or a session on its own page. */
  showTerminal({ root, id }: TerminalKey): void {
    const run = paneSession(id)
    if (root === FLOATING) {
      if (!this.floating) this.app.window.send('terminal.floating')
    } else this.show(root, run === null || this.app.terminals.of(root).layout(id) ? { place: 'terminals', shell: id } : { place: 'task', run })
  }
}
