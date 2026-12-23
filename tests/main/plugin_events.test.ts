import { folder, program, root as sandbox } from '../core/util/sandbox'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AppConfig, live_runs, workspace_trust } from '../../src/core/config'
import { AgentKind } from '../../src/core/providers'
import { RunSpec } from '../../src/core/orchestrator'
import * as plugins from '../../src/core/plugins'
import { Messages } from '../../src/main/messages'
import { tellPlugins } from '../../src/main/plugin_events'
import { PrefsFile } from '../../src/main/prefs_file'
import { Sessions } from '../../src/main/sessions'
import { Settings } from '../../src/main/settings'
import { Terminals } from '../../src/main/terminals'
import { Workspaces } from '../../src/main/workspaces'

vi.mock('electron', () => ({ clipboard: {}, nativeTheme: { on: () => {}, shouldUseDarkColors: true } }))
vi.mock('../../src/core/plugins', async (load) => ({ ...(await load<typeof plugins>()), fire: vi.fn(async () => {}) }))

it.skipIf(process.platform === 'win32')('tells plugins what the user opened and closed, and what agents do, but not what came back at the start', async () => {
  vi.stubEnv('SHELL', '/bin/sh')
  const [old, next] = [folder('old'), folder('next')]
  for (const root of [old, next]) workspace_trust.setTrusted(root, true)
  const prefs = new PrefsFile(path.join(sandbox, 'plugin-events.json'))
  prefs.set({ open_workspaces: [old], active_workspace: old })
  const settings = new Settings()
  const command = program('rests', `process.stdout.write('❯ '); setInterval(() => {}, 1000)`)
  settings.update((config) => { for (const kind of AgentKind.all()) AppConfig.providerMut(config, kind).command = command })
  const sessions = new Sessions(settings)
  const terminals = new Terminals(settings, prefs, sessions)
  const workspaces: Workspaces = new Workspaces(prefs, settings, new Messages(), [sessions, terminals])
  onTestFinished(async () => {
    await workspaces.releaseAll('stop')
    vi.unstubAllEnvs()
  })
  // What sessions tell themselves comes from the core.
  const fired = () => vi.mocked(plugins.fire).mock.calls.filter(([, , event]) => event.includes('.')).map(([, root, event, vars]) => [event, path.basename(root).split('-')[0], vars] as const)
  const names = () => fired().map(([event, root]) => `${event} ${root}`)

  const restored = workspaces.restore(null)
  tellPlugins({ workspaces, sessions, terminals }, restored)
  await restored
  await Promise.resolve()
  expect(names()).toEqual([])

  await workspaces.open(next)
  expect(names()).toEqual(['workspace.created next', 'workspace.focused next'])
  const id = terminals.create(next, { folder: next })
  await vi.waitFor(() => expect(names().slice(2)).toEqual(['pane.created next']))
  expect(fired().at(-1)![2]).toEqual({ pane_id: id, kind: 'terminal', cwd: next })
  terminals.of(next).close(id)
  expect(fired().at(-1)).toEqual(['pane.closed', 'next', { pane_id: id, kind: 'terminal' }])

  const run = sessions.of(next).start({ ...RunSpec.default(), title: 'Tidy up', plain: true, placement: 'main', seat: { ...RunSpec.default().seat, agent: 'amp' } })
  await vi.waitFor(() => expect(fired().at(-1)).toEqual(['pane.agent_status_changed', 'next', { pane_id: run, agent_status: 'idle', agent: 'amp', title: 'Tidy up', cwd: next }]), { timeout: 10_000 })
  expect(fired().filter(([event]) => event === 'pane.agent_status_changed')).toHaveLength(1)
  await workspaces.close(next)
  await vi.waitFor(() => expect(names().slice(-2)).toEqual(['workspace.closed next', 'workspace.focused old']))
  // Ended by the user with the workspace: it does not start again by itself when the folder is opened next.
  expect(live_runs.get(next)).toEqual([])
}, 30_000)
