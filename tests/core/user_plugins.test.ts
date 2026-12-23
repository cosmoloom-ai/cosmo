import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { workspace_trust } from '../../src/core/config'
import * as plugins from '../../src/core/plugins'
import { Store } from '../../src/core/store'
import { GithubSource, Home, type Installed, type Prepared, Source } from '../../src/core/user_plugins'
import { fetchCheckout } from '../../src/core/user_plugins/fetch'
import { folderName } from '../../src/core/user_plugins/folder_name'
import { INSTALLING } from '../../src/core/user_plugins/prepared'
import { commit, git } from './util/repo'
import { useTemp } from './util/temp'

const temp = useTemp()
const { at, write, read } = temp

/** Stands for github.com: `acme/tools` with a plugin in `plug/`. */
const repo = () => at('github', 'acme', 'tools.git')
const PLUG = 'acme/tools/plug'
const SKILL = '---\nname: demo-skill\ndescription: a demo\n---\nbody'
let home: Home

const manifest = (id: string, more = {}) => ({ id, name: 'Tools', version: '0.1.0', min_cosmo_version: '0.1.0', hooks: [{ event: 'task_done', command: ['git', '--version'] }], ...more })
const publish = (content: object, files: Record<string, string> = {}) => commit(repo(), 'c', { 'plug/plugin.json': JSON.stringify(content), ...files })
const node = (script: string): string[] => [process.execPath, '-e', script]
const elsewhere = [plugins.Platform.current() === 'windows' ? 'linux' : 'windows']

const install = async (reference: string | null = null): Promise<Installed> => (await home.prepareInstall(PLUG, reference)).install()
const names = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
const stagings = () => names(path.join(home.dir, 'tmp'))

beforeEach(() => {
  fs.mkdirSync(repo(), { recursive: true })
  git(repo(), 'init', '-q', '-b', 'main')
  publish(manifest('acme.tools'), { 'plug/skills/demo-skill/SKILL.md': SKILL })
  home = new Home(at('plugins'), pathToFileURL(at('github')).href)
})

describe('installing from GitHub', () => {
  it('shows everything first; a no leaves nothing', async () => {
    const prepared = await home.prepareInstall(PLUG)
    expect(prepared.manifest.id).toBe('acme.tools')
    expect(prepared.skills.map((s) => s.name)).toEqual(['demo-skill'])
    expect(prepared.preview()).toMatchObject([{ kind: 'event', command: 'git --version' }])
    expect(Source.githubLabel(prepared.source)).toMatch(/^acme\/tools\/plug@[0-9a-f]{7}$/)
    await prepared.cancel()
    expect([home.registry(), stagings()]).toEqual([[], []])
  })

  it('puts it in a folder of its own, with its skills on', async () => {
    const installed = await install()
    expect(installed.enabled).toBe(true)
    expect(fs.existsSync(path.join(installed.root, 'plugin.json'))).toBe(true)
    expect(installed.root.startsWith(path.join(home.dir, 'installations'))).toBe(true)
    expect([home.configDir('acme.tools'), home.stateDir('acme.tools')].every((dir) => fs.statSync(dir).isDirectory())).toBe(true)
    expect(home.skills()).toMatchObject([{ name: 'demo-skill', source: { kind: 'plugin', value: 'acme.tools' } }])
    expect(stagings()).toEqual([])
  })

  it('updates to a new folder, on or off as it was, and removes all but its settings', async () => {
    const first = await install()
    expect(await home.prepareUpdate('acme.tools')).toBeNull()
    expect(stagings()).toEqual([])
    home.setEnabled('acme.tools', false)
    expect(home.skills()).toEqual([])
    publish(manifest('acme.tools', { version: '0.2.0' }))
    const update = (await home.prepareUpdate('ACME/tools/plug'))!
    expect([update.isUpdate(), update.replaces?.version]).toEqual([true, '0.1.0'])
    const second = await update.install()
    expect(second).toMatchObject({ version: '0.2.0', enabled: false })
    expect([second.root === first.root, fs.existsSync(first.root)]).toEqual([false, false])

    await home.remove('acme.tools')
    expect([home.registry(), fs.existsSync(second.root), fs.existsSync(home.configDir('acme.tools'))]).toEqual([[], false, true])
    await expect(home.remove('acme.tools')).rejects.toThrow('not installed')
  })

  it('takes the branch, tag or commit asked for', async () => {
    git(repo(), 'tag', 'v1')
    publish(manifest('acme.tools', { version: '9.9.9' }))
    expect(await install('v1')).toMatchObject({ version: '0.1.0', source: { requested_ref: 'v1' } })
    expect(await home.prepareUpdate('acme.tools')).toBeNull()
  })

  it.each([
    ['https://github.com/acme/tools', 'shorthand only'],
    ['acme', 'usage'],
    ['acme/tools/missing', 'no folder missing'],
    ['acme/nowhere', 'git fetch failed'],
  ])('refuses %s', async (spec, why) => {
    await expect(home.prepareInstall(spec)).rejects.toThrow(why)
    expect(stagings()).toEqual([])
  })

  it('refuses one that needs a newer Cosmo or has the id of one of Cosmo’s own', async () => {
    publish(manifest('acme.tools', { min_cosmo_version: '999.0.0' }))
    await expect(home.prepareInstall(PLUG)).rejects.toThrow('requires Cosmo 999.0.0')
    publish(manifest('cosmo-core'))
    await expect(home.prepareInstall(PLUG)).rejects.toThrow('taken by a plugin built into Cosmo')
    expect([home.registry(), stagings()]).toEqual([[], []])
  })

  it.runIf(process.platform !== 'win32')('refuses a folder that is a link out of the repository', async () => {
    write(at('private', 'plugin.json'), JSON.stringify(manifest('acme.out')))
    fs.symlinkSync(at('private'), path.join(repo(), 'out'))
    commit(repo(), 'link')
    await expect(home.prepareInstall('acme/tools/out')).rejects.toThrow('no folder out')
  })

  it('never takes a ref for an option of git', async () => {
    await expect(fetchCheckout(pathToFileURL(repo()).href, '--upload-pack=touch', at('checkout'))).rejects.toThrow('not a branch')
  })
})

describe('building', () => {
  const step = (file: string, more = {}) => ({ command: node(`require('fs').writeFileSync('${file}', process.env.COSMO_PLUGIN_ID ?? 'built')`), ...more })
  const update = async () => ((await home.prepareUpdate('acme.tools')) as Prepared).install()

  it('runs the steps for this system after the yes, and logs them', async () => {
    publish(manifest('acme.tools', { build: [step('out.txt'), step('other.txt', { platforms: elsewhere })] }))
    const prepared = await home.prepareInstall(PLUG)
    expect(prepared.preview().map((l) => [l.kind, l.supported])).toEqual([['build', true], ['build', false], ['event', true]])
    expect(fs.existsSync(path.join(prepared.root, 'out.txt'))).toBe(false)
    const { root } = await prepared.install()
    expect(read(path.join(root, 'out.txt'))).toBe('built')
    expect(fs.existsSync(path.join(root, 'other.txt'))).toBe(false)
    expect(home.readLog('acme.tools')).toContain('[build 1/2] acme.tools')
  })

  it('that fails, or changes the manifest, installs nothing and keeps the one there is', async () => {
    const { root } = await install()
    publish(manifest('acme.tools', { version: '0.2.0', build: [{ command: ['git', 'no-such-command'] }] }))
    await expect(update()).rejects.toThrow(/plugin build failed[^]*build: 1\/1[^]*command: git no-such-command[^]*status: exit/)
    const sneaky = JSON.stringify({ id: 'acme.tools', name: 'Changed', version: '9.9.9' })
    publish(manifest('acme.tools', { version: '0.3.0', build: [{ command: node(`require('fs').writeFileSync('plugin.json', ${JSON.stringify(sneaky)})`) }] }))
    await expect(update()).rejects.toThrow('manifest changed in its build')
    expect(home.find('acme.tools')).toMatchObject({ version: '0.1.0', root })
    expect(names(home.installationsDir('acme.tools'))).toHaveLength(1)
    expect(stagings()).toEqual([])
  })
})

describe('linking a folder', () => {
  const linked = () => path.join(repo(), 'plug')
  const link = async () => (await home.prepareLink(linked())).install()

  it('uses it where it is, without building it, and nothing from GitHub replaces it', async () => {
    write(path.join(linked(), 'plugin.json'), JSON.stringify(manifest('acme.tools', { build: [{ command: node(`require('fs').writeFileSync('out.txt', '')`) }] })))
    expect(await link()).toMatchObject({ root: linked(), source: { kind: 'local' } })
    expect([names(path.join(home.dir, 'installations')), fs.existsSync(path.join(linked(), 'out.txt'))]).toEqual([[], false])
    await expect(home.prepareInstall(PLUG)).rejects.toThrow('linked')
    await expect(home.prepareUpdate('acme.tools')).rejects.toThrow("aren't updated")
    home.setEnabled('acme.tools', false)
    expect(home.skills()).toEqual([])
    home.setEnabled('acme.tools', true)
    expect(home.skills()).toHaveLength(1)
  })

  it('removing the link leaves the folder', async () => {
    await link()
    await home.remove('acme.tools')
    expect(read(path.join(linked(), 'skills', 'demo-skill', 'SKILL.md'))).toBe(SKILL)
  })

  it('one that is gone says so and hides no other', async () => {
    await link()
    fs.renameSync(linked(), at('moved'))
    expect(home.list()).toMatchObject([{ manifest: null, warnings: [expect.stringContaining('plugin.json')] }])
    expect(home.active()).toEqual([])
  })
})

describe('what is kept', () => {
  it('clean-up leaves what is installed, what another Cosmo builds, and settings', async () => {
    const { root } = await install()
    const dir = home.installationsDir('acme.tools')
    fs.mkdirSync(path.join(dir, 'left-over'))
    write(path.join(dir, 'in-work', INSTALLING), '')
    write(path.join(dir, 'crashed', INSTALLING), '')
    fs.utimesSync(path.join(dir, 'crashed', INSTALLING), 1, 1)
    await home.cleanup()
    expect(names(dir).sort()).toEqual([path.basename(path.dirname(path.dirname(root))), 'in-work'].sort())
    expect(fs.existsSync(root)).toBe(true)
  })

  it('the registry keeps what a newer Cosmo wrote, and an entry with less in it hides no other', async () => {
    await install()
    const file = path.join(home.dir, 'registry.json')
    const saved = JSON.parse(read(file)) as { format?: number; plugins: Record<string, unknown>[] }
    saved.format = 9
    saved.plugins[0]!.channel = 'beta'
    saved.plugins.push({ id: 'sparse', source: { kind: 'elsewhere', mirror: 'm' } })
    write(file, JSON.stringify(saved))
    expect(home.active().map((p) => p.entry.id)).toEqual(['acme.tools'])
    home.setEnabled('acme.tools', false)
    expect(JSON.parse(read(file))).toMatchObject({ format: 9, plugins: [{ id: 'acme.tools', enabled: false, channel: 'beta' }, { id: 'sparse', source: { mirror: 'm' } }] })
  })
})

describe('in a workspace', () => {
  it('its skills are there, and its hooks run in its folder, without a shell, once the workspace is trusted', async () => {
    const user = Home.user()
    const plugin = at('plugin')
    const shell = plugins.Platform.current() === 'windows' ? 'echo %COSMO_PLUGIN_ID%;%COSMO_TASK_ID%> env.txt' : 'echo "$COSMO_PLUGIN_ID;$COSMO_TASK_ID" > env.txt'
    const hooks = [
      { event: 'task_done', command: ['git', 'config', '--file', 'out.cfg', 'hook.value', 'a & echo $HOME %PATH%'] },
      { event: 'task_done', command: shell },
      { event: 'task_done', command: 'echo nope > nope.txt', platforms: elsewhere },
    ]
    write(path.join(plugin, 'plugin.json'), JSON.stringify(manifest('acme.hooks', { hooks })))
    write(path.join(plugin, 'skills', 'demo-skill', 'SKILL.md'), SKILL)
    await (await user.prepareLink(plugin)).install()
    const store = new Store(at('project'))
    store.ensure()
    expect(plugins.activeSkills(store).find((s) => s.name === 'demo-skill')).toMatchObject({ source: { kind: 'plugin', value: 'acme.hooks' } })

    await plugins.fire(store, at('project'), 'task_done', { task_id: 'T-1' })
    expect(names(plugin).sort()).toEqual(['plugin.json', 'skills'])
    workspace_trust.setTrusted(at('project'), true)
    await plugins.fire(store, at('project'), 'task_done', { task_id: 'T-1' })
    expect(git(plugin, 'config', '--file', 'out.cfg', 'hook.value')).toBe('a & echo $HOME %PATH%')
    expect(read(path.join(plugin, 'env.txt')).trim()).toBe('acme.hooks;T-1')
    expect(fs.existsSync(path.join(plugin, 'nope.txt'))).toBe(false)
    expect(user.readLog('acme.hooks').trim().split('\n')).toHaveLength(2)
  })
})

describe('names', () => {
  it('of folders are readable, and different for different ids', () => {
    expect(['examples.agent-notify', 'example:a', 'Example', 'con', 'example.'].map(folderName)).toEqual(['examples.agent-notify', 'example%3Aa', '%45xample', '%con', 'example%2E'])
    const [a, b] = ['A', 'B'].map((letter) => folderName(letter.repeat(120)))
    expect([a!.length <= 120, a === b]).toEqual([true, false])
  })

  it('of GitHub folders', () => {
    expect(GithubSource.parse('acme/tools/a/b')).toEqual({ owner: 'acme', repo: 'tools', subdir: 'a/b' })
    for (const bad of ['git@github.com:a/b', 'a', 'a/../b', 'a/b/..', 'C:/x/y', '-x/y z']) expect(() => GithubSource.parse(bad), bad).toThrow()
  })
})
