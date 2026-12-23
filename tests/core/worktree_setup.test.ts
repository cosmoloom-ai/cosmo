import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { commit, git, read, repo, tempDir, write } from './util/repo'
import { workspace_trust } from '../../src/core/config'
import { Store } from '../../src/core/store'
import * as meta from '../../src/core/worktree_meta'
import * as setup from '../../src/core/worktree_setup'
import { copyIncludes, linkShared, sizeOf } from '../../src/core/worktree_setup/files'
import { normalizeRel, parseCosmoYaml, parseWorktreeinclude } from '../../src/core/worktree_setup/repo_files'

const WINDOWS = process.platform === 'win32'
const there = (...parts: string[]): boolean => fs.existsSync(path.join(...parts))

describe('the settings of a repository', () => {
  it('are read from cosmo.yaml, or it is refused as a whole', () => {
    const yaml = parseCosmoYaml(
      "scripts:\n  setup: |\n    pnpm install\n  archive: '  '\ndefaultTabs:\n  - title: Agent\n  - command: git status --short\n    color: '#zzz'\n  - {}\n  - plain\n  - color: '#AbC'\nworktree:\n  sharedDirectories: [node_modules, ../out, node_modules]\n"
    )
    expect(yaml).toMatchObject({ setup: 'pnpm install', archive: null, shared: ['node_modules'] })
    expect(yaml.tabs).toEqual([{ title: 'Agent', command: '', color: null }, { title: '', command: 'git status --short', color: null }, { title: '', command: '', color: '#AbC' }])
    expect(() => parseCosmoYaml('scripts:\n  setup: a\nscripts:\n  setup: b\n')).toThrow()
    expect(() => parseCosmoYaml('- a\n- b\n')).toThrow('must be a mapping')
    expect(() => parseCosmoYaml(`a: ${'x'.repeat(256 * 1024)}\n`)).toThrow('larger than 256 KiB')
    expect(parseCosmoYaml('')).toMatchObject({ setup: null, tabs: [] })
    expect(parseCosmoYaml(`scripts:\n  setup: ${'y'.repeat(64 * 1024 + 1)}\n`).setup).toBeNull()
  })

  // G2
  it('name paths inside the repository only', () => {
    expect([normalizeRel(' ./.vscode\\settings.json '), normalizeRel('a/b/')]).toEqual(['.vscode/settings.json', 'a/b'])
    for (const bad of ['', '.', '/etc', 'C:/x', 'a//b', 'a/../b', '..\\x', '.GIT/config', './']) expect(normalizeRel(bad), bad).toBeNull()
    expect(parseWorktreeinclude('# secrets\n.env\n\n./.env.local\n.vscode\\settings.json\n*.log\n!keep\n.env\n../x\n')).toEqual(['.env', '.env.local', '.vscode/settings.json'])
    expect(parseWorktreeinclude(Array.from({ length: 1500 }, (_, i) => `f${i}\n`).join(''))).toHaveLength(1000)
  })

  it('come from several files, the user\'s own first', () => {
    const dir = repo()
    const store = new Store(dir)
    const script = (text: string): string[] => [WINDOWS ? text : `set -e\n${text}`]
    write(dir, {
      'cosmo.yaml': 'scripts:\n  setup: npm ci\n  archive: echo bye\ndefaultTabs:\n  - title: Server\n    command: npm run dev\nworktree:\n  sharedDirectories: [node_modules]\n',
      '.worktreeinclude': '.env\n',
      'conductor.json': '{"scripts":{"setup":"bun install","archive":"x"}}',
      '.cosmo/worktree.json': '{"setup":["make"],"include":[".env","local.cfg"]}'
    })
    expect(setup.worktreeConfig(store)).toEqual({
      setup: ['make'], archive: script('echo bye'), include: ['.env', 'local.cfg'], shared: ['node_modules'], dependencies: true,
      tabs: [{ title: 'Server', command: 'npm run dev', color: null }]
    })
    fs.rmSync(path.join(dir, '.cosmo/worktree.json'))
    // A broken cosmo.yaml says nothing.
    write(dir, { 'cosmo.yaml': 'scripts:\n  setup: a\n  setup: b\n' })
    expect(setup.worktreeConfig(store)).toMatchObject({ setup: script('bun install'), archive: script('x') })
  })

  // G2
  it('run nothing until the workspace is trusted, or while the user turned it off', () => {
    const dir = repo()
    const store = new Store(dir)
    write(dir, { '.cosmo/worktree.json': '{"setup":["a"],"archive":["b"],"include":[".env"],"tabs":[{"title":"Server","command":"npm run dev"}]}' })
    const cfg = setup.worktreeConfig(store)
    expect([cfg.setup, cfg.archive, cfg.tabs[0]?.command]).toEqual([['a'], ['b'], 'npm run dev'])
    meta.updateFile(store, (file) => (file.setup = 'skip'))
    expect(setup.worktreeConfig(store)).toEqual({ ...cfg, setup: [], tabs: [{ title: 'Server', command: '', color: null }] })
    meta.updateFile(store, (file) => (file.setup = 'run'))
    workspace_trust.setTrusted(dir, false)
    expect(setup.worktreeConfig(store)).toEqual({ ...cfg, setup: [], archive: [], tabs: [{ title: 'Server', command: '', color: null }] })
    expect(setup.worktreeConfigAsWritten(store)).toEqual(cfg)
  })
})

describe('the files of a new worktree', () => {
  /** A main checkout with ignored and tracked folders, and an empty worktree beside it. */
  function setUp(): { base: string; root: string; worktree: string } {
    const [root, base] = [repo(), tempDir()]
    const worktree = path.join(base, 'wt')
    fs.mkdirSync(worktree)
    write(root, { '.gitignore': 'node_modules/\n.env\n.vscode/\n', 'node_modules/pkg/index.js': 'x', 'tracked/a.txt': 'a', '.env': 'S=1', '.vscode/settings.json': '{}' })
    return { base, root, worktree }
  }

  it('are linked where shared and ignored, and copied where included', async () => {
    const { root, worktree } = setUp()
    const cfg = setup.WorktreeConfig.from({ shared: ['node_modules', 'tracked', 'missing'], include: ['.env', '.vscode', 'node_modules', 'tracked/a.txt', 'missing', '../x'] })
    const lines: string[] = []
    await setup.linkAndCopy(root, worktree, cfg, (line) => lines.push(line))
    expect(lines).toEqual(['⇄ linked node_modules', '⧉ copied .env', '⧉ copied .vscode', '⧉ copied tracked/a.txt', '⚠ ../x not copied: not a path inside the repository'])
    expect([read(worktree, 'node_modules/pkg/index.js'), read(worktree, '.vscode/settings.json')]).toEqual(['x', '{}'])
    // What is there already stays.
    write(worktree, { '.env': 'mine' })
    expect(await copyIncludes(root, worktree, ['.env'])).toEqual([[], []])
    expect(read(worktree, '.env')).toBe('mine')
    fs.unlinkSync(path.join(worktree, 'node_modules'))
    expect(there(root, 'node_modules/pkg/index.js')).toBe(true)
  })

  // G2
  it.skipIf(WINDOWS)('do not leave it through a link the repository brought', async () => {
    const { base, root, worktree } = setUp()
    fs.mkdirSync(path.join(base, 'outside'))
    fs.symlinkSync(path.join(base, 'outside'), path.join(worktree, 'cache'))
    write(root, { '.gitignore': 'cache/\n', 'cache/key': 'k', 'cache/dir/x': 'x' })
    const [copied, warnings] = await copyIncludes(root, worktree, ['cache/key', '/etc/hosts', '.git/config'])
    expect([copied, warnings]).toHaveLength(2)
    expect([copied.length, warnings.length]).toEqual([0, 3])
    expect(await linkShared(root, worktree, ['cache/dir'])).toEqual([])
    expect(fs.readdirSync(path.join(base, 'outside'))).toEqual([])
  })

  it.skipIf(WINDOWS)('keep their links and rights, but a link by itself is copied as what it leads to', async () => {
    const { root, worktree } = setUp()
    write(root, { 'tools/run.sh': 'x', 'shared.env': 'S=2' })
    fs.chmodSync(path.join(root, 'tools/run.sh'), 0o755)
    fs.symlinkSync('run.sh', path.join(root, 'tools/start'))
    fs.symlinkSync('shared.env', path.join(root, 'linked.env'))
    expect((await copyIncludes(root, worktree, ['tools', 'linked.env']))[0]).toEqual(['tools', 'linked.env'])
    expect(fs.readlinkSync(path.join(worktree, 'tools/start'))).toBe('run.sh')
    expect(fs.statSync(path.join(worktree, 'tools/run.sh')).mode & 0o777).toBe(0o755)
    expect(fs.lstatSync(path.join(worktree, 'linked.env')).isFile()).toBe(true)
  })

  it('bring the packages that are installed, as copies, unless the setup installs them', async () => {
    const root = repo()
    write(root, { '.gitignore': 'node_modules/\n.env\nbuild/\n', 'web/package.json': '{}', 'gone/package.json': '{}' })
    commit(root, 'two packages')
    write(root, { 'node_modules/a/index.js': 'a', 'web/node_modules/b/index.js': 'b', 'gone/node_modules/c/index.js': 'c', 'build/out.js': 'o', '.env': 'S=1' })
    const worktree = path.join(tempDir(), 'wt')
    git(root, 'worktree', 'add', '-q', '-b', 'one', worktree)
    fs.rmSync(path.join(worktree, 'gone'), { recursive: true })
    const lines: string[] = []
    const bring = (more: object): Promise<void> => setup.linkAndCopy(root, worktree, setup.WorktreeConfig.from(more), (line) => lines.push(line))
    await bring({ dependencies: false })
    await bring({ setup: ['npm ci'] })
    expect(lines).toEqual([])
    await bring({})
    expect(lines.sort()).toEqual(['⧉ copied node_modules', '⧉ copied web/node_modules'])
    expect([there(worktree, 'build'), there(worktree, 'gone'), there(worktree, '.env')]).toEqual([false, false, false])
    // What an agent installs is its own.
    write(worktree, { 'node_modules/a/index.js': 'changed' })
    expect(read(root, 'node_modules/a/index.js')).toBe('a')
    await bring({})
    expect(read(worktree, 'node_modules/a/index.js')).toBe('changed')
  })

  // Its tests would run the code of the user's checkout, and pass.
  it.skipIf(WINDOWS)('give a Python environment the code of the worktree', async () => {
    const root = fs.realpathSync(repo())
    write(root, { '.gitignore': '.venv/\n' })
    commit(root, 'ignore')
    const site = '.venv/lib/python3.14/site-packages'
    write(root, {
      '.venv/pyvenv.cfg': `home = /usr/bin\ncommand = python -m venv ${root}/.venv\n`, '.venv/bin/pytest': `#!${root}/.venv/bin/python\nrun()\n`,
      [`${site}/__editable__.shop.pth`]: `${root}/src\n${root}-other/src\n`, [`${site}/shop-1.dist-info/direct_url.json`]: `{"url": "file://${root}"}`, [`${site}/pkg/data.txt`]: root
    })
    fs.symlinkSync('/usr/bin/python3', path.join(root, '.venv/bin/python'))
    const worktree = path.join(fs.realpathSync(tempDir()), 'wt')
    git(root, 'worktree', 'add', '-q', '-b', 'one', worktree)
    await setup.bringDependencies(root, worktree)
    expect(read(worktree, '.venv/bin/pytest')).toBe(`#!${worktree}/.venv/bin/python\nrun()\n`)
    expect(read(worktree, `${site}/__editable__.shop.pth`)).toBe(`${worktree}/src\n${root}-other/src\n`)
    expect(read(worktree, `${site}/shop-1.dist-info/direct_url.json`)).toBe(`{"url": "file://${worktree}"}`)
    expect(read(worktree, '.venv/pyvenv.cfg')).toContain(`${worktree}/.venv`)
    expect([fs.readlinkSync(path.join(worktree, '.venv/bin/python')), read(worktree, `${site}/pkg/data.txt`)]).toEqual(['/usr/bin/python3', root])
    expect(read(root, `${site}/__editable__.shop.pth`)).toBe(`${root}/src\n${root}-other/src\n`)
  })

  it('are counted no further than the budget', async () => {
    const dir = tempDir()
    for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(dir, `f${i}`), '1234')
    expect(await sizeOf(dir, { entries: 1000, bytes: 1000 })).toEqual({ entries: 201, bytes: 800 })
    expect((await sizeOf(dir, { entries: 3, bytes: 1000 })).entries).toBeLessThan(200)
    expect(await sizeOf(path.join(dir, 'f0'), { entries: 3, bytes: 1000 })).toEqual({ entries: 1, bytes: 4 })
  })
})

describe('setup scripts', () => {
  const node = (script: string): string => `"${process.execPath}" -e "${script}"`

  it('say what they print as they run, and the first that fails stops the rest', async () => {
    const [root, worktree] = [repo(), tempDir()]
    const lines: string[] = []
    let atOnce = ''
    const commands = [node("console.log(process.env.COSMO_ROOT_PATH + ' ' + process.env.CONDUCTOR_WORKSPACE_NAME)"), node('console.error(1);process.exit(3)'), 'never']
    const done = await setup.runScripts(root, worktree, commands, (line) => {
      lines.push(line)
      if (line.startsWith(root)) atOnce = lines.join('\n')
    })
    expect(done).toBe(false)
    expect(lines).toEqual([`$ ${commands[0]}`, `${root} ${path.basename(worktree)}`, `$ ${commands[1]}`, '1', `✕ failed: ${commands[1]}: exit 3`])
    expect(atOnce).not.toContain(commands[1])
    expect(await setup.runScripts(root, worktree, [], () => {})).toBe(true)
  })

  it('make a worktree ready, files first', async () => {
    const [root, worktree] = [repo(), tempDir()]
    write(root, { '.env': 'S=1' })
    const script = node("require('fs').copyFileSync('.env', 'copy')")
    const cfg = setup.WorktreeConfig.from({ include: ['.env'], setup: [script] })
    expect(await setup.prepareWorktree(root, worktree, cfg, () => {})).toBe(true)
    expect(read(worktree, 'copy')).toBe('S=1')
  })

  it('know the project and the worktree under the names of other tools, too', () => {
    expect(Object.fromEntries(setup.setupEnv("/r/it's", '/w/feat'))).toMatchObject({ COSMO_WORKTREE_PATH: '/w/feat', COSMO_WORKSPACE_NAME: 'feat', CONDUCTOR_ROOT_PATH: "/r/it's", GHOSTX_ROOT_PATH: "/r/it's" })
  })
})

it('starts git once for all shared folders', async () => {
  const { gitStarts } = await import('../../src/core/process')
  const [root, worktree] = [repo(), tempDir()]
  const names = Array.from({ length: 20 }, (_, i) => `cache${i}`)
  write(root, { '.gitignore': 'cache*\n', ...Object.fromEntries(names.map((name) => [`${name}/x`, 'x'])) })
  const starts = gitStarts()
  expect(await linkShared(root, worktree, names)).toHaveLength(20)
  expect(gitStarts() - starts).toBe(1)
  expect(git(root, 'status', '--porcelain')).toBe('?? .gitignore')
})
