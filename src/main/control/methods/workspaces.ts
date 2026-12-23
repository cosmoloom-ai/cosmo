import fs from 'node:fs'
import { Pane } from '../../../core/panes'
import type { Desk, Methods, Params } from '../method'
import { missing } from '../rooms'

/** `cosmo workspace …` and `cosmo tab …`. */
export function workspaceMethods({ app, book, rooms, records }: Desk): Methods {
  const named = (params: Params): string => rooms.workspace(params.need('workspace'), null)
  const folder = (path: string): string => {
    if (!fs.statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw missing(`folder ${path}`)
    return path
  }
  const rename = (root: string, name: string): void => {
    const { [root]: _, ...others } = app.prefs.get().sidebar.ws_names
    app.prefs.set({ sidebar: { ws_names: name.trim() ? { ...others, [root]: name.trim() } : others } })
  }
  /** Opens one that may be open already, and leaves on screen what is there. */
  const openBehind = async (path: string): Promise<string> => {
    const before = app.workspaces.onScreen
    const root = await app.workspaces.open(folder(path))
    if (before !== null) app.workspaces.show(before)
    return root
  }

  return {
    'workspace.list': () => ({ workspaces: rooms.roots.map((root) => records.workspace(root)) }),
    async 'workspace.create'(params, { workspace }) {
      const root = await openBehind(params.text('cwd') ?? workspace ?? '')
      const name = params.text('name')
      if (name !== null) rename(root, name)
      const id = app.terminals.create(root, { folder: root })
      if (params.is('focus')) rooms.show(root, { place: 'terminals', shell: id })
      return { workspace: records.workspace(root), tab: records.tab(rooms.tabOf({ root, id })), terminal: records.terminal({ root, id }) }
    },
    'workspace.get': (params) => records.workspace(named(params)),
    'workspace.focus'(params) {
      const root = named(params)
      app.workspaces.show(root)
      app.window.send('workspace.show', root)
      return records.workspace(root)
    },
    'workspace.rename'(params) {
      const root = named(params)
      rename(root, params.text('name') ?? '')
      return records.workspace(root)
    },
    async 'workspace.close'(params) {
      await app.workspaces.close(named(params))
      return { closed: true }
    },
    'workspace.annotate'(params) {
      const root = named(params)
      book.notesOn(root).annotate(params.raw, false)
      return records.workspace(root)
    },
    /** Opens a folder in front of the user. */
    async 'workspace.open'(params) {
      const root = await app.workspaces.open(folder(params.need('path')))
      app.window.send('workspace.show', root)
      return { root }
    },
    'workspace.show'(params, { workspace }) {
      const root = rooms.workspace(params.text('root'), workspace)
      const { name, git, counts } = records.workspace(root)
      const inbox = app.sessions.work().filter((one) => one.root === root).reduce((n, { asks }) => n + asks.length, 0)
      return { root, name, git, agents: rooms.agents(root).length, live_agents: counts.agents, terminals: counts.terminals, open_inbox: inbox }
    },

    'tab.list'(params, { workspace }) {
      const root = rooms.workspace(params.text('workspace'), workspace)
      return { tabs: rooms.layouts(root).map((layout) => records.tab({ root, layout })) }
    },
    'tab.create'(params, { workspace }) {
      const root = rooms.workspace(params.text('workspace'), workspace)
      const cwd = params.text('cwd')
      const id = app.terminals.create(root, { folder: cwd === null ? root : folder(cwd) })
      const name = params.text('name')
      if (name !== null) app.terminals.of(root).dress(id, { name })
      if (params.is('focus')) rooms.show(root, { place: 'terminals', shell: id })
      return { tab: records.tab(rooms.tabOf({ root, id })), terminal: records.terminal({ root, id }) }
    },
    'tab.get': (params) => records.tab(rooms.tab(params.need('tab'))),
    'tab.focus'(params) {
      const tab = rooms.tab(params.need('tab'))
      const [panes, last] = [Pane.terminals(tab.layout), rooms.lastSeen(tab.root)]
      rooms.showTerminal({ root: tab.root, id: last !== null && panes.includes(last) ? last : panes[0]! })
      return records.tab(tab)
    },
    'tab.rename'(params) {
      const tab = rooms.tab(params.need('tab'))
      app.terminals.of(tab.root).dress(Pane.terminals(tab.layout)[0]!, { name: params.text('name')?.trim() ?? null })
      return records.tab(tab)
    },
    'tab.close'(params) {
      const { root, layout } = rooms.tab(params.need('tab'))
      for (const id of Pane.terminals(layout)) app.terminals.of(root).close(id)
      return { closed: true }
    }
  }
}
