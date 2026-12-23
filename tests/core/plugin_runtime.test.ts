import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as runtime from '../../src/core/plugin_runtime'
import { Home } from '../../src/core/user_plugins'
import { useTemp } from './util/temp'

const { Context, PluginAction, Worktree } = runtime
const { at, write, read } = useTemp()

const VARIABLES = ['PLUGIN_ID', 'PLUGIN_ACTION_ID', 'PLUGIN_EVENT', 'PLUGIN_CLICKED_URL', 'PLUGIN_LINK_HANDLER_ID', 'PANE_ID', 'PLUGIN_CONTEXT_JSON']
/** A command that writes its plugin variables to `file` in the plugin's folder. */
const record = (file: string): string[] => [
  process.execPath,
  '-e',
  `const f = '${file}'; require('fs').writeFileSync(f + '~', JSON.stringify(Object.fromEntries(${JSON.stringify(VARIABLES)}.map((n) => [n, process.env['COSMO_' + n]])))); require('fs').renameSync(f + '~', f)`,
]
type Recorded = Partial<Record<'PLUGIN_ID' | 'PLUGIN_ACTION_ID' | 'PLUGIN_EVENT' | 'PLUGIN_CLICKED_URL' | 'PLUGIN_LINK_HANDLER_ID' | 'PANE_ID', string>> & { context: runtime.Context }
function recorded(file: string): Recorded {
  const { PLUGIN_CONTEXT_JSON, ...values } = JSON.parse(read(at('plugin', file))) as Record<string, string>
  return { ...values, context: JSON.parse(PLUGIN_CONTEXT_JSON!) as runtime.Context }
}
const settled = (file: string) => vi.waitFor(() => recorded(file), 20_000)

const MANIFEST = {
  id: 'acme.tools',
  name: 'Tools',
  version: '0.2.0',
  min_cosmo_version: '0.1.0',
  startup: [{ command: record('startup.json') }],
  actions: [
    { id: 'sync', title: 'Sync', contexts: ['workspace'], command: record('sync.json') },
    { id: 'open', title: 'Open ticket', contexts: ['pane'], command: record('open.json') },
    { id: 'elsewhere', title: 'Not here', platforms: [process.platform === 'win32' ? 'linux' : 'windows'], command: ['x'] },
  ],
  panes: [{ id: 'dash', title: 'Dashboard', placement: 'popup', width: '70%', height: 18, command: ['./bin/dash', '--live'] }],
  link_handlers: [{ id: 'ticket', title: 'Ticket', pattern: '^https://tracker\\.example/[A-Z]+-[0-9]+$', action: 'open' }],
}

let home: Home
const link = async (folder: string, manifest: object) => {
  write(at(folder, 'plugin.json'), JSON.stringify(manifest))
  await (await home.prepareLink(at(folder))).install()
}
beforeEach(async () => {
  home = new Home(at('plugins'))
  await link('plugin', MANIFEST)
})

describe('actions', () => {
  it('are found by their whole name, or by their own when one plugin has it', async () => {
    expect(runtime.actions(home).map(PluginAction.qualifiedId)).toEqual(['acme.tools.elsewhere', 'acme.tools.open', 'acme.tools.sync'])
    expect(runtime.runnableActions(home)).toHaveLength(2)
    expect(runtime.findAction(home, 'acme.tools', 'open').action.id).toBe('open')
    expect(runtime.findAction(home, null, 'plugin:acme.tools.sync').action.id).toBe('sync')
    expect(() => runtime.findAction(home, null, 'nope')).toThrow('not found')
    expect(() => runtime.findAction(home, 'someone.else', 'sync')).toThrow('plugin not found')
    expect(() => runtime.findAction(home, null, 'elsewhere')).toThrow('does not support')
    await link('other', { ...MANIFEST, id: 'other', link_handlers: [] })
    expect(() => runtime.findAction(home, null, 'sync')).toThrow('more than one')
    expect(runtime.findAction(home, null, 'other.sync').plugin_id).toBe('other')
  })

  it('are offered where they belong', () => {
    const sync = runtime.findAction(home, null, 'sync')
    expect([PluginAction.offeredIn(sync, 'workspace'), PluginAction.offeredIn(sync, 'pane')]).toEqual([true, false])
  })

  it('run with what they were invoked about, and are logged', async () => {
    const context: runtime.Context = { ...Context.forWorkspace(at('shop'), 'palette'), selection: 'hello', terminal: { id: 'term-7' } }
    const line = await runtime.invokeAndWait(runtime.findAction(home, null, 'sync'), context)
    expect(line).toContain('[action sync] acme.tools')
    expect(line).toContain('exit 0')
    expect(home.readLog('acme.tools')).toBe(line)
    expect(recorded('sync.json')).toEqual({ PLUGIN_ID: 'acme.tools', PLUGIN_ACTION_ID: 'sync', PANE_ID: 'term-7', context })
  })

  it('of a plugin that is off do not run', () => {
    home.setEnabled('acme.tools', false)
    expect(() => runtime.findAction(home, null, 'sync')).toThrow('disabled')
    expect(runtime.runnableActions(home)).toEqual([])
  })
})

describe('links', () => {
  const url = 'https://tracker.example/ABC-12'

  it('one that matches goes to its handler’s action', async () => {
    for (const other of ['https://elsewhere.example/ABC-1', `${url}/comments`]) expect(runtime.handleLink(home, other, { source: 'menu' })).toBeNull()
    expect(runtime.handleLink(home, url, { source: 'menu' })).toBe('ticket')
    expect(await settled('open.json')).toMatchObject({
      ...{ PLUGIN_ACTION_ID: 'open', PLUGIN_CLICKED_URL: url, PLUGIN_LINK_HANDLER_ID: 'ticket' },
      context: { source: 'link_click', link: { url, handler: 'ticket' } },
    })
    await vi.waitFor(() => expect(home.readLog('acme.tools')).toContain('[action open]'), 20_000)
  })

  it('a plugin that is off takes none', () => {
    home.setEnabled('acme.tools', false)
    expect(runtime.linkHandler(home, url)).toBeNull()
  })
})

describe('at Cosmo’s start', () => {
  it('the startup commands of the plugins that are on run', async () => {
    home.setEnabled('acme.tools', false)
    expect(runtime.runStartup(home, { source: 'x' })).toBe(0)
    home.setEnabled('acme.tools', true)
    expect(runtime.runStartup(home, { source: 'x' })).toBe(1)
    expect(await settled('startup.json')).toMatchObject({ PLUGIN_EVENT: 'startup', context: { source: 'startup' } })
    await vi.waitFor(() => expect(home.readLog('acme.tools')).toContain('[startup]'), 20_000)
  })
})

describe('panes', () => {
  const context: runtime.Context = { source: 'pane', terminal: { id: 'term-1' } }

  it('open with the plugin’s environment, in its folder', () => {
    expect(runtime.panes(home).map((p) => p.pane.id)).toEqual(['dash'])
    const launch = runtime.paneLaunch(home, 'acme.tools', 'dash', null, context)
    expect(launch).toMatchObject({ placement: 'popup', title: 'Dashboard', width: '70%', height: 18, args: ['--live'], cwd: at('plugin'), program: path.join(at('plugin'), 'bin', 'dash') })
    expect(launch.env).toMatchObject({ COSMO_PLUGIN_ENTRYPOINT_ID: 'dash', COSMO_PLUGIN_ID: 'acme.tools' })
    // It is a terminal of its own.
    expect(launch.env).not.toHaveProperty('COSMO_PANE_ID')
    expect(JSON.parse(launch.env.COSMO_PLUGIN_CONTEXT_JSON!)).toEqual(context)
    expect(home.readLog('acme.tools')).toContain('[pane dash]')
  })

  it('open where the user says; one that is not there is an error', () => {
    expect(runtime.paneLaunch(home, 'acme.tools', 'dash', 'split', context).placement).toBe('split')
    expect(() => runtime.paneLaunch(home, 'acme.tools', 'nope', null, context)).toThrow('no pane nope')
  })
})

describe('the context', () => {
  it('leaves out what it does not know', () => {
    const inside = Context.inside(Context.forWorkspace(at('shop'), 'menu'), at('worktrees', 'fix'), Worktree.of(at('shop'), at('worktrees', 'fix'), 'fix'))
    expect(inside).toEqual({
      source: 'menu',
      workspace: { path: at('shop'), name: 'shop', cwd: at('worktrees', 'fix'), worktree: { repo: 'shop', root: at('shop'), path: at('worktrees', 'fix'), linked: true, branch: 'fix' } },
    })
    fs.mkdirSync(at('shop'))
    expect(Worktree.of(at('shop'), `${at('shop')}${path.sep}`).linked).toBe(false)
  })
})
