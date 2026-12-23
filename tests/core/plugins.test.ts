import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { workspace_trust } from '../../src/core/config'
import * as plugins from '../../src/core/plugins'
import { runBounded } from '../../src/core/plugins/run'
import { Store, writeJson } from '../../src/core/store'
import { processAlive } from '../../src/core/util/process_alive'
import { VERSION } from '../../src/core/version'
import { useTemp } from './util/temp'

const { checkManifest, PluginManifest, PopupSize, PanePlacement } = plugins
const unix = process.platform !== 'win32'
const temp = useTemp()
const { at, write, read } = temp

let store: Store
const root = () => at('project')
beforeEach(() => {
  store = new Store(root())
  store.ensure()
})

/** A hook command that needs no shell: `script` in Node. */
const node = (script: string): string[] => [process.execPath, '-e', script]
const append = (file: string, text: string) => node(`require('fs').appendFileSync(${JSON.stringify(file)}, ${text})`)

/** A plugin of the workspace, turned on. */
function plugin(id: string, manifest: object): string {
  writeJson(path.join(store.pluginsDir(), id, 'plugin.json'), { id, name: id, version: '1', ...manifest })
  plugins.setEnabled(store, id, true)
  return path.join(store.pluginsDir(), id)
}

describe('manifests', () => {
  const FULL = `
id = "example.layout"
name = "Layout"
version = "0.1.0"
min_cosmo_version = "0.1.0"
platforms = ["linux", "macos", "windows"]

[[build]]
command = ["npm", "ci"]

[[build]]
command = ["npm", "run", "build"]
platforms = ["linux", "macos"]

[[startup]]
command = ["node", "dist/restore.js"]

[[actions]]
id = "apply"
title = "Apply layout"
contexts = ["workspace", "agent"]
command = ["node", "dist/apply.js"]

[[events]]
on = "worktree.created"
command = ["cosmo", "worktree", "list"]

[[events]]
on = "tab.renamed"
command = ["true"]

[[panes]]
id = "board"
title = "Project board"
command = ["board"]

[[panes]]
id = "picker"
title = "Picker"
placement = "popup"
width = "80%"
height = 20
command = ["sh", "picker.sh"]

[[link_handlers]]
id = "github-issue"
title = "Open GitHub issue"
pattern = "^https://github\\\\.com/[^/]+/[^/]+/(issues|pull)/[0-9]+$"
action = "apply"
`
  const manifestOf = (name: string, text: string) => plugins.readManifest(write(at(name), text))

  it('reads every section, from TOML and from JSON alike', () => {
    const m = manifestOf('cosmo-plugin.toml', FULL)
    expect(m.build).toEqual([
      { command: ['npm', 'ci'], platforms: null },
      { command: ['npm', 'run', 'build'], platforms: ['linux', 'macos'] },
    ])
    expect(m.actions[0]).toMatchObject({ id: 'apply', contexts: ['workspace', 'agent'] })
    expect(m.hooks.map((h) => h.event)).toEqual(['worktree.created', 'tab.renamed'])
    expect(m.panes.map(({ placement, width, height }) => [placement, width, height])).toEqual([['overlay', null, null], ['popup', '80%', 20]])
    expect(checkManifest(m)).toEqual(['event `tab.renamed` is not one Cosmo fires'])
    expect(PluginManifest.from(JSON.parse(JSON.stringify(m)))).toEqual(m)
  })

  it('takes a command line and `event` too, and tells what is not declared', () => {
    const m = manifestOf('plugin.json', '{"id":"ex.old","name":"Old","version":"1","hooks":[{"event":"run_failed","command":"echo x"}]}')
    expect(m.hooks).toEqual([{ event: 'run_failed', command: 'echo x', platforms: null }])
    expect(checkManifest(m)).toHaveLength(2)
    expect(() => manifestOf('bad.json', '{"id": 3}')).toThrow(/bad\.json is not a valid plugin manifest/)
  })

  it('shows everything it can run, in order', () => {
    const lines = plugins.previewLines(manifestOf('cosmo-plugin.toml', FULL))
    expect(lines.map((l) => l.kind)).toEqual(['build', 'build', 'startup', 'action', 'event', 'event', 'pane', 'pane', 'link handler'])
    expect(lines[1]).toEqual({ kind: 'build', name: '2/2', title: '', command: 'npm run build', supported: unix })
    expect(plugins.display(['node', 'a b.js', ''])).toBe('node "a b.js" ""')
  })

  type Edit = (m: plugins.PluginManifest) => void
  it.each<[string, Edit]>([
    ['`has space` is not valid', (m) => (m.id = 'has space')],
    ['needs a name', (m) => (m.name = ' ')],
    ['action id `has.dot` is not valid', (m) => (m.actions[0]!.id = 'has.dot')],
    ['two actions share the id', (m) => m.actions.push(m.actions[0]!)],
    ['has no title', (m) => (m.actions[0]!.title = ' ')],
    ['two panes share the id', (m) => (m.panes[1]!.id = 'board')],
    ['apply to popup panes only', (m) => (m.panes[0]!.width = 3)],
    ['percentage', (m) => (m.panes[1]!.width = 'wide')],
    ["runs `missing`, which the plugin doesn't define", (m) => (m.link_handlers[0]!.action = 'missing')],
    ['not a valid regular expression', (m) => (m.link_handlers[0]!.pattern = '(')],
    ['build step 1 has an empty command', (m) => (m.build[0]!.command = [])],
    ['hook has an empty command', (m) => (m.hooks[0]!.command = ['node', ''])],
    ['empty `platforms` list', (m) => (m.startup[0]!.platforms = [])],
    ['requires Cosmo 999.0.0', (m) => (m.min_cosmo_version = '999.0.0')],
    ['must be a version', (m) => (m.min_cosmo_version = 'not a version')],
  ])('refuses one where it %s', (why, edit) => {
    const m = manifestOf('cosmo-plugin.toml', FULL)
    edit(m)
    expect(() => checkManifest(m)).toThrow(why)
  })

  it('takes a minimum version up to this one', () => {
    for (const min of [VERSION, '0.0.1', null]) expect(() => plugins.checkMinVersion(min)).not.toThrow()
  })

  it('reads popup sizes and placements', () => {
    expect([PopupSize.of('50%', 200, 10), PopupSize.of(20, 200, 10), PopupSize.of('12', 200, 10), PopupSize.of('wide', 200, 10), PopupSize.of('150%', 200, 10)]).toEqual([100, 200, 120, null, null])
    expect([PanePlacement.parse('Zoomed'), PanePlacement.parse('sideways')]).toEqual(['zoomed', null])
  })
})

describe('the workspace’s plugins', () => {
  it('a skill has one name; Cosmo’s own comes first', () => {
    const dir = plugin('extra', {})
    write(path.join(dir, 'skills', 'cosmo-protocol', 'SKILL.md'), '---\nname: cosmo-protocol\ndescription: copy\n---\nx')
    write(path.join(dir, 'skills', 'new-one', 'SKILL.md'), '---\nname: new-one\ndescription: d\n---\nx')
    const active = plugins.activeSkills(store)
    expect(active.filter((s) => s.name === 'cosmo-protocol')).toMatchObject([{ source: { kind: 'built_in' } }])
    expect(active.find((s) => s.name === 'new-one')).toMatchObject({ source: { kind: 'plugin', value: 'extra' } })
  })

  it('every plugin and every skill can be switched off, in all projects or in one; off in either is off', () => {
    const names = (from: Store | null = store): string[] => plugins.activeSkills(from).map(({ name }) => name)
    const [all, elsewhere] = [names(), new Store(at('other'))]
    elsewhere.ensure()
    expect(all).toEqual(expect.arrayContaining(['cosmo-protocol', 'cosmo-uml', 'cosmo-erd', 'cosmo-linear']))

    plugins.setOn(null, 'skills', ['cosmo-uml'], false)
    plugins.setOn(store, 'skills', ['cosmo-erd'], false)
    plugins.setOn(store, 'plugins', ['linear'], false)
    const without = (...gone: string[]): string[] => all.filter((name) => !gone.includes(name))
    expect([names(), names(elsewhere), names(null)]).toEqual([without('cosmo-uml', 'cosmo-erd', 'cosmo-linear'), without('cosmo-uml'), without('cosmo-uml')])
    // A project that came with everything switched on brings back nothing the user does not want.
    plugins.setOn(store, 'skills', ['cosmo-uml'], true)
    expect(names()).not.toContain('cosmo-uml')

    // Cosmo's core as well.
    plugins.setOn(null, 'plugins', plugins.load(null).map(({ manifest }) => manifest.id), false)
    expect([names(), names(null)]).toEqual([[], []])
    plugins.setOn(null, 'plugins', plugins.load(null).map(({ manifest }) => manifest.id), true)
    plugins.setOn(null, 'skills', ['cosmo-uml'], true)
    expect(names(null)).toEqual(all)
  })

  it('a skill that is off gives its name to nobody else’s, and what the user wrote about others stays', () => {
    const dir = plugin('extra', {})
    write(path.join(dir, 'skills', 'cosmo-protocol', 'SKILL.md'), '---\nname: cosmo-protocol\ndescription: copy\n---\nx')
    store.updateJson('plugins.json', (raw) => raw as Record<string, unknown>, (file) => void (file.later = { kept: true }))
    plugins.setOn(store, 'skills', ['cosmo-protocol'], false)
    expect(plugins.activeSkills(store).some(({ name }) => name === 'cosmo-protocol')).toBe(false)
    expect(JSON.parse(read(path.join(root(), '.cosmo', 'plugins.json')))).toEqual({ enabled: { extra: true }, skills: { 'cosmo-protocol': false }, later: { kept: true } })
  })

  it('one whose manifest cannot be read does not hide the others', () => {
    write(path.join(store.pluginsDir(), 'broken', 'plugin.json'), '{')
    plugin('good', {})
    expect(plugins.load(store).filter((p) => !p.built_in).map((p) => p.manifest.id)).toEqual(['good'])
  })

  it('a new one is on, and never written over another', () => {
    const id = plugins.scaffold(store, 'My Plugin')
    expect(plugins.load(store).find((p) => p.manifest.id === id)?.enabled).toBe(true)
    const file = path.join(store.pluginsDir(), id, 'plugin.json')
    const before = read(file)
    expect(() => plugins.scaffold(store, 'my plugin')).toThrow('already')
    expect(read(file)).toBe(before)
  })
})

describe('hooks', () => {
  const log = () => path.join(store.runsDir(), 'hooks.log')
  const fire = (vars = {}) => plugins.fire(store, root(), 'task_done', vars)

  it('are off until the plugin is turned on, and never run in a workspace that is not trusted', async () => {
    writeJson(path.join(store.pluginsDir(), 'repo', 'plugin.json'), { id: 'repo', hooks: [{ event: 'task_done', command: append('out.txt', '"ran"') }] })
    expect(plugins.load(store).find((p) => p.manifest.id === 'repo')?.enabled).toBe(false)
    expect(plugins.workspaceHooks(store)).toEqual([])
    // The repository can turn it on in its own plugins.json.
    plugins.setEnabled(store, 'repo', true)
    expect(plugins.workspaceHooks(store)).toHaveLength(1)
    await fire()
    expect([fs.existsSync(log()), fs.existsSync(at('project', 'out.txt'))]).toEqual([false, false])
    workspace_trust.setTrusted(root(), true)
    await fire()
    expect(read(at('project', 'out.txt'))).toBe('ran')
    expect(read(log())).toMatch(/^\d+ \[task_done\] repo: .* → exit 0: \n$/)
  })

  it('get the event in their environment', async () => {
    const names = ['COSMO_EVENT', 'COSMO_TASK_ID', 'COSMO_PLUGIN_ID', 'COSMO_WORKSPACE']
    plugin('env', { hooks: [{ event: 'task_done', command: append('out.json', `JSON.stringify([...${JSON.stringify(names)}.map((n) => process.env[n]), process.env.COSMO_PLUGIN_EVENT_JSON, process.env.COSMO_PLUGIN_CONTEXT_JSON])`) }] })
    workspace_trust.setTrusted(root(), true)
    await fire({ task_id: 'T-1', worktree_path: at('project'), branch: 'fix' })
    const [event, context, ...values] = (JSON.parse(read(at('project', 'out.json'))) as string[]).toReversed()
    expect(values.toReversed()).toEqual(['task_done', 'T-1', 'env', root()])
    expect(JSON.parse(context!)).toMatchObject({ event: 'task_done', task_id: 'T-1', workspace: root(), data: { branch: 'fix' } })
    expect(JSON.parse(event!)).toMatchObject({ source: 'event', workspace: { path: root(), worktree: { branch: 'fix', linked: false } } })
  })

  it('of one plugin run in order, those of several side by side', async () => {
    // `slow` ends only when `other` has run: one after another it would never.
    const waitFor = (file: string) => node(`const w = () => require('fs').existsSync(${JSON.stringify(file)}) ? require('fs').appendFileSync('order.txt', 'first ') : setTimeout(w, 10); w()`)
    plugin('a-slow', { hooks: [{ event: 'task_done', command: waitFor('other.txt') }, { event: 'task_done', command: append('order.txt', '"second"') }] })
    plugin('b-other', { hooks: [{ event: 'task_done', command: append('other.txt', '"x"') }] })
    workspace_trust.setTrusted(root(), true)
    await fire()
    expect(read(at('project', 'order.txt'))).toBe('first second')
  })

  it('one that fails or does not start is logged, and stops nothing', async () => {
    plugin('bad', { hooks: [{ event: 'task_done', command: ['no-such-program-here'] }, { event: 'task_done', command: node('console.error("oops"); process.exit(3)') }] })
    workspace_trust.setTrusted(root(), true)
    await fire()
    const [first, second] = read(log()).trim().split('\n')
    expect(first).toContain('→ error: ')
    expect(second).toContain('→ exit 3:  | stderr: oops')
  })
})

describe('a plugin’s command', () => {
  it('is killed at its limit with everything it started', async () => {
    const child = `require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' })`
    const out = await runBounded(node(`console.log(process.pid, ${child}.pid); setInterval(() => {}, 1000)`), temp.dir, {}, 3000)
    expect(out).toMatchObject({ code: null, status: 'timed out after 3 s' })
    const pids = out.stdout.trim().split(' ').map(Number)
    expect(pids).toHaveLength(2)
    await vi.waitFor(() => expect(pids.filter(processAlive)).toEqual([]), 10_000)
  })

  it('keeps the end of a long output, and says how it ended', async () => {
    const out = await runBounded(node(`process.stdout.write('x'.repeat(600000) + 'end'); console.error('oops'); process.exitCode = 3`), temp.dir, {}, 30_000)
    expect(out).toMatchObject({ code: 3, status: 'exit 3', stderr: 'oops\n' })
    expect(out.stdout).toHaveLength(256 << 10)
    expect(out.stdout.endsWith('xend')).toBe(true)
  })

  it('that ends in time leaves running what it started', async () => {
    const stays = `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit', detached: false }); console.log(c.pid); c.unref()`
    const out = await runBounded(node(stays), temp.dir, {}, 30_000)
    const pid = Number(out.stdout)
    try {
      expect(out.code).toBe(0)
      expect(processAlive(pid)).toBe(true)
    } finally {
      process.kill(pid)
    }
  })

  it('a log that has grown large is cut to its end, from a line’s start', () => {
    const file = write(at('big.log'), `${'line of a log\n'.repeat(50_000)}`)
    plugins.appendLog(file, 'last\n')
    const text = read(file)
    expect(text.length).toBeLessThan(300_000)
    expect(text.startsWith('line of a log\n')).toBe(true)
    expect(text.endsWith('line of a log\nlast\n')).toBe(true)
  })
})
