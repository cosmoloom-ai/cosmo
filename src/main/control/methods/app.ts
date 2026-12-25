import fs from 'node:fs'
import path from 'node:path'
import * as control from '../../../core/control'
import * as detect from '../../../core/detect'
import { RunState } from '../../../core/orchestrator'
import { status } from '../../../core/pane_api'
import { invalid } from '../../../core/pane_api/errors'
import { Pane } from '../../../core/panes'
import { attribute, listeners } from '../../../core/ports'
import { inside } from '../../../core/util/paths'
import { VERSION } from '../../../core/version'
import { list as worktrees } from '../../../core/worktrees'
import type { Page } from '../../../shared/page'
import type { Desk, Methods } from '../method'
import { missing } from '../rooms'

const PROTOCOL = 2
const PAGES: Record<string, Page> = {
  home: { place: 'home', view: 'now' }, board: { place: 'home', view: 'board' }, activity: { place: 'home', view: 'activity' }, history: { place: 'home', view: 'history' },
  automations: { place: 'home', view: 'automations' }, usage: { place: 'home', view: 'usage' }, database: { place: 'home', view: 'database' }, diagrams: { place: 'design', view: 'diagrams' }, screens: { place: 'design', view: 'screens' },
  contracts: { place: 'design', view: 'contracts' }, code: { place: 'code' }, changes: { place: 'git', view: 'changes' }, commits: { place: 'git', view: 'history' },
  pulls: { place: 'git', view: 'pulls' }, issues: { place: 'git', view: 'issues' }, ci: { place: 'git', view: 'ci' }, terminals: { place: 'terminals', shell: null }, browser: { place: 'browser' }
}
const SOUNDS = ['none', 'done', 'request'] as const

/** The app as a whole, what it shows, and what it tells the user. */
export function appMethods({ app, rooms, records }: Desk): Methods {
  const activeOf = () => {
    const root = app.workspaces.onScreen
    const last = root === null ? null : rooms.lastSeen(root)
    return {
      workspace: root === null ? null : records.workspaceHandle(root), tab: last === null ? null : records.tabHandle(rooms.tabOf({ root: root!, id: last })),
      terminal: last === null ? null : records.paneHandle({ root: root!, id: last })
    }
  }
  /** A file of a workspace, by its path from there. */
  const fileIn = (file: string, workspace: string | null): { root: string; rel: string } => {
    const full = path.resolve(workspace ?? '/', file)
    if (!fs.statSync(full, { throwIfNoEntry: false })?.isFile()) throw missing(`file ${file}`)
    const root = rooms.roots.filter((one) => inside(full, one)).toSorted((a, b) => b.length - a.length)[0]
    return root ? { root, rel: path.relative(root, full).replaceAll('\\', '/') } : { root: rooms.workspace(null, workspace), rel: full }
  }

  return {
    'app.ping': () => ({ version: VERSION, pid: process.pid, protocol: PROTOCOL }),
    'app.status'() {
      const { shown } = app.window
      const agents: Record<string, number> = {}
      for (const { run } of rooms.roots.flatMap((root) => rooms.agents(root)).filter(({ run }) => RunState.isLive(run.state))) {
        const now = status(run.state, run.unseen)
        agents[now] = (agents[now] ?? 0) + 1
      }
      const [root, terminal] = [app.workspaces.onScreen, rooms.onScreen()]
      return {
        version: VERSION, pid: process.pid, window_active: app.sessions.inFront, place: shown?.page.place ?? null, workspace: root && { handle: records.workspaceHandle(root), root },
        terminal: terminal && records.paneHandle(terminal), agent: shown?.page.place === 'task' ? shown.page.run : null, workspaces: rooms.roots.length, agents,
        inbox: app.sessions.work().reduce((n, { asks }) => n + asks.length, 0), socket: control.socketPath()
      }
    },
    'app.snapshot'() {
      const tabs = rooms.roots.flatMap((root) => rooms.layouts(root).map((layout) => ({ root, layout })))
      return {
        version: VERSION, protocol: PROTOCOL, active: activeOf(), workspaces: rooms.roots.map((root) => records.workspace(root)), tabs: tabs.map((tab) => records.tab(tab)),
        terminals: rooms.roots.flatMap((root) => rooms.shells(root).map(({ id }) => records.terminal({ root, id }))), layouts: tabs.map((tab) => records.tree(tab)),
        agents: rooms.roots.flatMap((root) => rooms.agents(root).map((agent) => records.agent(agent)))
      }
    },
    'app.tree': () => ({
      workspaces: rooms.roots.map((root) => ({
        ...records.workspace(root),
        tabs: rooms.layouts(root).map((layout) => ({ ...records.tab({ root, layout }), terminals: Pane.terminals(layout).map((id) => records.terminal({ root, id })) })),
        agents: rooms.agents(root).map((agent) => records.agent(agent))
      }))
    }),

    'page.show'(params, { workspace }) {
      const [name, item] = [params.need('page'), params.text('item')]
      const page = PAGES[name]
      if (!page) throw invalid(`no page is called ${name}: ${Object.keys(PAGES).join(', ')}`)
      if (item === null) rooms.show(rooms.workspace(null, workspace), page)
      else if (page.place === 'design') rooms.show(rooms.workspace(null, workspace), { ...page, item })
      else {
        if (name !== 'code' && name !== 'changes') throw invalid(`the page ${name} has no item to show`)
        const { root, rel } = fileIn(item, workspace)
        rooms.show(root, name === 'code' ? { place: 'code', file: rel } : { place: 'git', view: 'changes', item: rel })
      }
      return {}
    },
    'file.open'(params, { workspace }) {
      const { root, rel } = fileIn(params.need('path'), workspace)
      const line = params.number('line')
      rooms.show(root, { place: 'code', file: rel, ...(line !== null && { line }) } satisfies Page, params.is('focus'))
      return {}
    },
    'file.diff'(params, { workspace }) {
      const { root, rel } = fileIn(params.need('path'), workspace)
      rooms.show(root, { place: 'git', view: 'changes', item: rel })
      return {}
    },

    'notification.show'(params, { workspace }) {
      const sound = params.text('sound') ?? 'none'
      if (!SOUNDS.includes(sound as never)) throw invalid('`sound` is none, done or request')
      const root = workspace === null ? null : (rooms.roots.find((one) => inside(workspace, one)) ?? null)
      app.notices.say({ title: params.need('title'), text: params.text('body') ?? '', root }, sound === 'none' ? null : (sound as 'done' | 'request'))
      return {}
    },
    async 'app.shot'(params) {
      const file = path.resolve(params.need('path'))
      const window = app.window.current
      if (!window) throw missing('window')
      const picture = await window.webContents.capturePage()
      await fs.promises.writeFile(file, picture.toPNG())
      return { path: file, ...picture.getSize() }
    },
    'window.title'(params) {
      app.title.set(params.text('title'))
      return {}
    },
    'config.reload': () => ({ warnings: app.reloadConfig() }),
    async 'automation.run'(params) {
      const run = await app.runAutomation(params.need('id'), params.text('rerun'))
      return { id: run.id, status: run.status, session: run.session }
    },
    async 'ports.list'(params, { workspace }) {
      if (params.is('all')) return listeners()
      const root = rooms.workspace(null, workspace)
      const [all, trees] = await Promise.all([listeners(), worktrees(root).catch(() => [])])
      return attribute(all, [root, ...trees.map((tree) => tree.path)])
    },
    'detect.rules'(params) {
      const rules = params.is('reload') ? detect.reload() : detect.list()
      return { dir: detect.overrideDir(), agents: rules.map(({ agent, origin, rules: { revision }, warning }) => ({ agent, origin, revision, warning })) }
    }
  }
}
