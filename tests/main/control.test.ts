import { folder, program, root as sandbox } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AppConfig, workspace_trust } from '../../src/core/config'
import * as computer from '../../src/core/computer'
import * as api from '../../src/core/control'
import { AgentKind } from '../../src/core/providers'
import type { App } from '../../src/main/app'
import { ComputerUse } from '../../src/main/computer_use'
import { Control } from '../../src/main/control'
import { changesOf, type Picture } from '../../src/main/control/events'
import type { MainWindow } from '../../src/main/main_window'
import { Messages } from '../../src/main/messages'
import { PrefsFile } from '../../src/main/prefs_file'
import { Sessions } from '../../src/main/sessions'
import { Settings } from '../../src/main/settings'
import { Terminals } from '../../src/main/terminals'
import { Workspaces } from '../../src/main/workspaces'
import { Emitter } from '../../src/core/util/emitter'
import type { Shown } from '../../src/shared/page'

vi.mock('electron', () => ({ clipboard: {}, nativeTheme: { on: () => {}, shouldUseDarkColors: true } }))

/** Shows its prompt; `work` keeps it busy for a while, `quit` ends it. */
const AGENT = `
process.stdout.write('\\x1b]0;Stand-in\\x07❯ ')
process.stdin.setRawMode && process.stdin.setRawMode(true)
let line = ''
process.stdin.on('data', (data) => {
  line += data
  if (!/[\\r\\n]/.test(line)) return
  const said = line
  line = ''
  if (said.includes('quit')) process.exit(0)
  process.stdout.write('\\r\\nYou said ' + said.replace(/[^ -~]/g, '') + '\\r\\n❯ ')
})
setInterval(() => {}, 1000)`

class Window extends Emitter<{ page: Shown | null }> {
  shown: Shown | null = null
  readonly asked: [string, unknown, front: boolean][] = []
  send = (id: string, payload?: unknown): void => void this.asked.push([id, payload, false])
  run = (id: string, payload?: unknown): void => void this.asked.push([id, payload, true])
  shows(shown: Shown): void {
    this.shown = shown
    this.emit('page', shown)
  }
}

let app: App
let window: Window
let control: Control
let said: { title: string; sound: string | null }[]
let [shop, docs] = ['', '']

const wait = <T,>(check: () => T): Promise<T> => vi.waitFor(check, { timeout: 15_000, interval: 20 })
const alive = new AbortController().signal
/** One call, as the `cosmo` command in `workspace` makes it. */
const ask = async (method: string, params: object = {}, workspace: string | null = shop, gone = alive): Promise<any> => control.answer({ id: '1', method, params, workspace }, gone)
const refused = (method: string, params: object = {}): Promise<string> => ask(method, params).then(() => 'fine', (e: api.MethodError) => e.code)

beforeAll(async () => {
  vi.stubEnv('SHELL', '/bin/sh')
  vi.stubEnv('PS1', '$ ')
  ;[shop, docs] = [folder('shop'), folder('docs')]
  for (const root of [shop, docs]) workspace_trust.setTrusted(root, true)
  const prefs = new PrefsFile(path.join(sandbox, 'control-prefs.json'))
  const settings = new Settings()
  const command = program('stand-in', AGENT)
  settings.update((config) => { for (const kind of AgentKind.all()) AppConfig.providerMut(config, kind).command = command })
  const sessions = new Sessions(settings)
  const terminals = new Terminals(settings, prefs, sessions)
  const workspaces: Workspaces = new Workspaces(prefs, settings, new Messages(), [sessions, terminals])
  window = new Window()
  said = []
  app = {
    prefs, settings, sessions, terminals, workspaces, window: window as unknown as MainWindow, title: { set: () => {} }, reloadConfig: () => ['a warning'],
    notices: { say: ({ title }: { title: string }, sound: string | null) => said.push({ title, sound }) }
  } as unknown as App
  Object.assign(app, { computerUse: new ComputerUse(app) })
  control = new Control(app)
  await workspaces.open(docs)
  await workspaces.open(shop)
})
afterAll(async () => {
  control.close()
  await app.workspaces.releaseAll('stop')
  vi.unstubAllEnvs()
})

describe('the control API', () => {
  it('answers every method it lists', () => {
    const listed = api.allMethods().map(({ name }) => name)
    expect(listed.filter((name) => !control.names.includes(name))).toEqual([])
    expect(control.names.filter((name) => !api.known(name))).toEqual([])
  })

  it('takes the workspace of the caller, by handle, folder or where they are', async () => {
    const { workspaces } = await ask('workspace.list')
    expect(workspaces.map(({ handle, root, active }: any) => [handle, root, active])).toEqual([['ws1', docs, false], ['ws2', shop, true]])
    expect((await ask('workspace.show', {}, path.join(docs, 'deep/inside'))).root).toBe(docs)
    expect((await ask('workspace.show', {}, '/somewhere/else')).root).toBe(shop)
    expect((await ask('workspace.get', { workspace: docs })).handle).toBe('ws1')
    expect(await refused('workspace.get', { workspace: 'ws9' })).toBe('not_found')
    expect(await refused('nothing.here')).toBe('unknown_method')
    expect((await ask('workspace.rename', { workspace: 'ws1', name: ' Handbook ' })).name).toBe('Handbook')
    expect((await ask('workspace.rename', { workspace: 'ws1', name: '' })).name).toBe(path.basename(docs))
  })

  it.skipIf(process.platform === 'win32')('opens, splits, types into and reads terminals without taking the focus', async () => {
    window.asked.length = 0
    const { tab, terminal } = await ask('tab.create', { name: 'Server' })
    expect([tab.handle, tab.name, terminal.handle, terminal.tab]).toEqual(['ws2.tab1', 'Server', 'ws2.term1', 'ws2.tab1'])
    const beside = await ask('pane.split', { terminal: 'ws2.term1', direction: 'right', ratio: 0.7 })
    expect([beside.handle, beside.tab]).toEqual(['ws2.term2', 'ws2.tab1'])
    expect(window.asked).toEqual([])

    await ask('pane.input', { terminal: 'ws2.term1', text: 'echo hello-$((40+2))', keys: ['enter'] })
    const found = await ask('pane.wait', { terminal: 'ws2.term1', regex: '^hello-\\d+$', timeout_ms: 10_000 })
    expect(found).toMatchObject({ terminal: 'ws2.term1', line: 'hello-42' })
    expect((await ask('pane.read', { terminal: terminal.id, source: 'visible' })).text).toContain('hello-42')
    await expect(ask('pane.wait', { terminal: 'ws2.term1', text: 'never', timeout_ms: 30 })).rejects.toMatchObject({ code: 'timeout' })

    const seen = await ask('pane.geometry', { terminal: 'ws2.term1' })
    expect(seen.edges).toEqual({ left: true, right: false, up: true, down: true })
    expect(seen.neighbors.right).toBe('ws2.term2')
    expect(seen.layout.dividers[0].ratio).toBeCloseTo(0.7, 2)
    expect(await ask('pane.focus', { terminal: 'ws2.term1', direction: 'left' })).toEqual({ changed: false, terminal: null, reason: 'no terminal in that direction' })
    expect((await ask('pane.swap', { terminal: 'ws2.term1', direction: 'right' })).changed).toBe(true)
    expect((await ask('pane.resize', { terminal: 'ws2.term1', direction: 'left', amount: 0.1 })).changed).toBe(true)

    expect(await ask('pane.focus', { terminal: 'ws2.term2' })).toEqual({ changed: true, terminal: 'ws2.term2' })
    expect(window.asked).toEqual([['page.show', { root: shop, page: { place: 'terminals', shell: beside.id }, draft: null }, false]])
    expect((await ask('pane.get', { caller: terminal.id })).handle).toBe('ws2.term1')
    expect((await ask('pane.get')).handle).toBe('ws2.term2')
  })

  it.skipIf(process.platform === 'win32')('builds a tab from a tree, replaces it whole, and never gives a number twice', async () => {
    const tree = { split: 'row', parts: [{ weight: 2, terminal: { name: 'left' } }, { split: 'column', parts: [{ terminal: { name: 'top', cwd: docs } }, { terminal: { command: ['echo', 'two words'] } }] }] }
    const made = await ask('layout.apply', { tree })
    expect(made.tree.parts.map(({ weight }: any) => weight)).toEqual([0.667, 0.333])
    expect(made.tree.parts[1].parts[0].terminal).toMatchObject({ name: 'top', cwd: docs })
    const last = made.tree.parts[1].parts[1].terminal.handle
    expect((await ask('pane.wait', { terminal: last, regex: '^two words$', timeout_ms: 10_000 })).line).toBe('two words')
    // What was exported builds the same again.
    const again = await ask('layout.apply', { tab: made.tab, tree: { split: 'row', parts: made.tree.parts.map((part: any) => ('split' in part ? part : { ...part, terminal: { name: part.terminal.name } })) } })
    expect(again.tab).not.toBe(made.tab)
    expect((await ask('tab.list')).tabs.map(({ handle }: any) => handle)).not.toContain(made.tab)
    expect(await refused('tab.get', { tab: made.tab })).toBe('not_found')
    expect((await ask('layout.ratio', { tab: again.tab, split: [], divider: 0, ratio: 0.5 })).tree.parts.map(({ weight }: any) => weight)).toEqual([0.5, 0.5])
    expect(await refused('layout.ratio', { tab: again.tab, split: [], divider: 4, ratio: 0.5 })).toBe('not_found')
    // One terminal that cannot start: nothing is left of the others.
    const before = (await ask('pane.list')).terminals.length
    await expect(ask('layout.apply', { tree: { split: 'row', parts: [{ terminal: {} }, { terminal: { cwd: '/not/there' } }] } })).rejects.toThrow('missing')
    expect((await ask('pane.list')).terminals.length).toBe(before)
    await ask('tab.close', { tab: again.tab })
  })

  it.skipIf(process.platform === 'win32')('starts an agent, prompts it, waits for it, and says why when it cannot', async () => {
    const { agent, argv } = await ask('agent.start', { name: 'helper', kind: 'amp', args: ['--verbose'], timeout_ms: 15_000 })
    expect(agent).toMatchObject({ handle: 'ws2.agent1', name: 'helper', kind: 'amp', live: true, ready: true, cwd: shop })
    expect(argv.at(-1)).toBe('--verbose')
    expect(await refused('agent.start', { name: 'helper', kind: 'claude' })).toBe('name_taken')
    expect(await refused('agent.start', { name: 'Not A Name', kind: 'claude' })).toBe('invalid_params')
    expect(await refused('agent.start', { name: 'other', kind: 'nobody' })).toBe('invalid_params')

    await ask('agent.send', { id: 'helper', text: 'hello there' })
    expect((await ask('pane.wait', { terminal: 'ws2.agent1', text: 'You said', timeout_ms: 10_000 })).line).toContain('hello there')
    expect((await ask('agent.read', { agent: 'helper' })).lines.join('\n')).toContain('You said')
    expect((await ask('agent.get', { agent: agent.id })).name).toBe('helper')
    expect((await ask('agent.explain', { agent: 'helper' })).session_status).toBeDefined()
    expect((await ask('agent.show', { id: 'helper' }))).toMatchObject({ agent: 'amp', id: agent.id })
    const done = await ask('agent.prompt', { agent: 'helper', text: 'again', wait: { until: ['idle', 'done'], timeout_ms: 20_000 } })
    expect(done.status_seq).toBeGreaterThan(2)
    expect(done.finished_seq).toBe(done.status_seq)
    expect((await ask('agent.rename', { agent: 'helper', name: null })).name).toBeUndefined()

    app.sessions.of(shop).stop(agent.id)
    const { status } = await ask('agent.wait', { agent: agent.id, until: ['idle', 'done'], timeout_ms: 10_000 })
    expect(status).toMatch(/idle|done/)
    expect(await refused('agent.get', { agent: 'helper' })).toBe('agent_not_found')
  }, 40_000)

  it.skipIf(process.platform === 'win32')('hands work of a session to others, and lets only that one ask about it', async () => {
    const { agent: lead } = await ask('agent.start', { name: 'lead', kind: 'amp', timeout_ms: 15_000 })
    const task = await ask('task.start', { from: lead.id, task: 'Write the rules\nfor codes', model: null })
    expect(task).toMatchObject({ title: 'Write the rules', agent: 'amp', folder: shop, branch: null })
    expect((await ask('task.list', { from: 'lead' })).tasks).toMatchObject([{ id: task.id }])
    expect(await ask('agent.show', { id: task.id })).toMatchObject({ agent: 'amp' })
    // It was given work, and hands none on.
    await expect(ask('task.start', { from: task.id, task: 'Half of it' })).rejects.toThrow('do it yourself')
    await expect(ask('task.read', { from: task.id, id: lead.id })).rejects.toThrow('You started no task')
    await expect(ask('task.start', { from: 'lead', task: ' ' })).rejects.toMatchObject({ code: 'invalid_params' })
    expect(await refused('task.start', { from: 'lead' })).toBe('invalid_params')
    expect(await refused('task.list', { from: 'nobody' })).toBe('agent_not_found')
    await ask('task.send', { from: 'lead', id: task.id, message: 'And their dates' })
    await ask('task.stop', { from: 'lead', id: task.id })
    await wait(async () => expect(await ask('task.read', { from: 'lead', id: task.id })).toMatchObject({ state: 'stopped', answer: 'The user stopped it.' }))
    app.sessions.of(shop).stop(lead.id)
  }, 40_000)

  it('ends a wait when nobody waits any more', async () => {
    const left = new AbortController()
    const id = app.terminals.create(shop, { folder: shop })
    const waiting = ask('pane.wait', { terminal: id, text: 'never' }, shop, left.signal)
    left.abort()
    await expect(waiting).rejects.toMatchObject({ code: 'timeout' })
    app.terminals.of(shop).close(id)
  })

  it('takes notes on terminals, which end, and reports of agents, the first source of which holds', async () => {
    const id = app.terminals.create(shop, { folder: shop })
    await wait(() => expect(app.terminals.session({ root: shop, id })).not.toBeNull())
    // In the agent's place: a shell at its prompt has none.
    const session = app.terminals.session({ root: shop, id })!
    // PowerShell has no such program, and keeps for itself what comes before one is there.
    session.input(process.platform === 'win32' ? `& '${process.execPath}' -e 'console.log(7); process.stdin.pipe(process.stdout)'\r` : 'echo; echo 7; cat\r')
    await wait(() => expect(session.lines().join('\n')).toMatch(/\n7/))
    session.input('here\r')
    await wait(() => expect(session.lines().join('\n')).toMatch(/\nhere\nhere/))
    const noted = await ask('pane.annotate', { terminal: id, source: 'ci', title: 'Deploy', tokens: { step: '3/4' }, ttl_ms: 60_000 })
    expect(noted.notes).toEqual({ title: 'Deploy', tokens: { step: '3/4' } })
    expect((await ask('pane.annotate', { terminal: id, source: 'ci', title: 'Codex', for_agent: 'codex' })).notes.title).toBe('Deploy')
    expect(await ask('agent.report', { terminal: id, source: 'cosmo:pi', agent: 'pi', state: 'blocked', message: 'May I?', seq: 1 })).toEqual({ applied: true })
    expect(await ask('agent.report', { terminal: id, source: 'other', agent: 'pi', state: 'idle' })).toEqual({ applied: false })
    expect(await wait(async () => {
      const { agent } = await ask('pane.get', { terminal: id })
      expect(agent).toBeDefined()
      return agent
    })).toMatchObject({ label: 'pi', status: 'blocked' })
    expect(await refused('agent.report', { terminal: id, source: '', agent: 'pi', state: 'idle' })).toBe('invalid_params')
    expect(await ask('agent.release', { terminal: id, source: 'cosmo:pi', agent: 'pi', seq: 2 })).toEqual({ applied: true })
    app.terminals.of(shop).close(id)
  })

  it('shows files and changes behind other apps unless it is asked to come forward', async () => {
    fs.mkdirSync(path.join(shop, 'src'), { recursive: true })
    fs.writeFileSync(path.join(shop, 'src/a.ts'), '')
    window.asked.length = 0
    await ask('file.open', { path: path.join(shop, 'src/a.ts'), line: 3 })
    await ask('file.open', { path: 'src/a.ts', focus: true })
    await ask('file.diff', { path: path.join(shop, 'src/a.ts') })
    expect(window.asked).toEqual([
      ['page.show', { root: shop, page: { place: 'code', file: 'src/a.ts', line: 3 }, draft: null }, false],
      ['page.show', { root: shop, page: { place: 'code', file: 'src/a.ts' }, draft: null }, true],
      ['page.show', { root: shop, page: { place: 'git', view: 'changes', item: 'src/a.ts' }, draft: null }, false]
    ])
    expect(await refused('file.open', { path: '/not/there' })).toBe('not_found')
    await ask('notification.show', { title: 'Built', sound: 'done' })
    expect(said).toEqual([{ title: 'Built', sound: 'done' }])
    expect(await ask('config.reload')).toEqual({ warnings: ['a warning'] })
  })

  it('lets only a session the user allowed use other apps, asked at every call', async () => {
    expect(await refused('computer.click', { session: 'r1' })).toBe('computer_use_not_allowed')
    expect(await refused('computer.list-apps')).toBe('computer_use_not_allowed')
    expect(await ask('computer.capabilities')).toHaveProperty('supported')
    computer.setSessionAllowed('r1', true)
    expect((await ask('computer.permissions', { session: 'r1' })).session).toEqual({ id: 'r1', allowed: true })
    expect(await refused('computer.click', { session: 'r1' })).not.toBe('computer_use_not_allowed')
    computer.setSessionAllowed('r1', false)
    expect(await refused('computer.click', { session: 'r1' })).toBe('computer_use_not_allowed')
  })

  it.skipIf(process.platform === 'win32')('is reached over its socket, tells who listens what happens, and is gone after', async () => {
    await control.start()
    const [found] = await api.instances()
    expect(found).toMatchObject({ pid: process.pid, workspaces: [docs, shop], active: shop })
    expect(await api.call(found!, 'app.ping', {}, null, 5000)).toMatchObject({ pid: process.pid, protocol: 2 })
    await expect(api.call(found!, 'tab.get', { tab: 'ws7.tab1' }, null, 5000)).rejects.toMatchObject({ body: { code: 'not_found' } })

    const lines: any[] = []
    const over = api.subscribe(found!, { subscriptions: ['terminal.opened', 'terminal.exited', 'terminal.closed', 'agent.status', 'tab.activated'].map((event) => ({ event })) }, null, (line) => {
      lines.push(line)
      return line.event !== 'terminal.closed'
    })
    await wait(() => expect(lines).toHaveLength(1))
    const [ends, closes] = [app.terminals.create(shop, { folder: shop }), app.terminals.create(shop, { folder: shop })]
    await wait(() => expect(lines.filter(({ event }) => event === 'terminal.opened')).toHaveLength(2))
    app.terminals.of(shop).runLine(ends, 'exit')
    await wait(() => expect(lines.at(-1)).toMatchObject({ event: 'terminal.exited', workspace: 'ws2' }))
    app.terminals.of(shop).close(closes)
    await over
    expect(lines.at(-1)).toMatchObject({ event: 'terminal.closed', workspace: 'ws2' })

    control.close()
    expect(await api.instances()).toEqual([])
  }, 30_000)
})

describe('events', () => {
  const picture = (change: Partial<Picture> = {}): Picture => ({ workspaces: new Map(), tabs: new Map(), terminals: new Map(), agents: new Map(), layouts: new Map(), sessions: new Map(), active: { workspace: null, tab: null, terminal: null }, ...change })
  const thing = (record: Record<string, unknown> = {}, name = '') => ({ workspace: 'ws1', name, record })
  const names = (before: Picture, now: Picture): string[] => changesOf(before, now).map(({ event }) => event)

  it('are what changed between two moments, once each', () => {
    const before = picture({ tabs: new Map([['ws1.tab1', thing({}, 'a')]]), layouts: new Map([['ws1.tab1', thing({ tree: 1 })]]), agents: new Map([['ws1.agent1', { ...thing(), agent: 'pi', status: 'working' }]]) })
    const now = picture({ tabs: new Map([['ws1.tab1', thing({}, 'b')]]), layouts: new Map([['ws1.tab1', thing({ tree: 2 })]]), agents: new Map([['ws1.agent1', { ...thing(), agent: 'pi', status: 'done' }], ['ws1.agent2', { ...thing(), agent: 'codex', status: 'idle' }]]) })
    expect(names(before, before)).toEqual([])
    expect(names(before, now)).toEqual(['tab.renamed', 'agent.status', 'agent.appeared', 'agent.status', 'layout.changed'])
    expect(names(now, before)).toEqual(['tab.renamed', 'agent.status', 'agent.left', 'layout.changed'])
    expect(names(now, picture())).toEqual(['tab.closed', 'agent.left', 'agent.left'])
  })
})
