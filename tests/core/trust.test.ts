import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse } from 'smol-toml'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-')))
process.env.COSMO_CONFIG_DIR = path.join(root, 'config')
process.env.COSMO_HOME_DIR = path.join(root, 'home')

const { claudeTrustKey, deadline, describe: told, grant, grantWithin, kimiTrustKey, locate, mainRepository, qwenDir, swapIn, TrustEnv } = await import('../../src/core/trust')
const { trustedToml } = await import('../../src/core/trust/codex')
const { tooBroad } = await import('../../src/core/trust/paths')
const { isTrusted, setTrusted } = await import('../../src/core/config/workspace_trust')
const { mayRead } = await import('../../src/core/git_trust')

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const FLAG = 'hasTrustDialogAccepted'
let made = 0
let base: string
let home: string
let folder: string
let env: ReturnType<typeof TrustEnv.forLaunch>

/** A folder of its own that stands in for every home and config folder. */
beforeEach(() => {
  base = path.join(root, String(made++))
  home = path.join(base, 'home')
  folder = path.join(base, 'work', 'repo')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(folder, { recursive: true })
  env = envWith({})
})

const envWith = (more: Record<string, string>) =>
  TrustEnv.forLaunch(
    Object.entries({
      HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CODEX_HOME: path.join(base, 'codex'), CLAUDE_CODE_CUSTOM_OAUTH_URL: '',
      COPILOT_HOME: '', KIMI_CODE_HOME: '', QWEN_CONFIG_DIR: '', QWEN_CLI_HOME: '', QWEN_HOME: '', ...more
    })
  )

const read = (file: string): string => fs.readFileSync(file, 'utf8')
const json = (file: string) => JSON.parse(read(file))
const write = (file: string, text: string): string => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}
const claudeFile = (): string => path.join(base, 'claude', '.claude.json')
const codexFile = (): string => path.join(base, 'codex', 'config.toml')

/** Makes `wt` a linked worktree of `repo`, as git does. */
function linkWorktree(repo: string, wt: string): string {
  const gitdir = path.join(repo, '.git', 'worktrees', 'wt')
  write(path.join(wt, '.git'), `gitdir: ${gitdir}\n`)
  write(path.join(gitdir, 'commondir'), '../..\n')
  write(path.join(gitdir, 'gitdir'), `${path.join(wt, '.git')}\n`)
  return gitdir
}

describe('Claude', () => {
  it('is added, keeping everything else', async () => {
    const file = claudeFile()
    expect(await grant('claude', folder, env)).toBe('missing_config')
    expect(fs.existsSync(file), 'never created').toBe(false)

    const key = claudeTrustKey(folder)
    write(file, JSON.stringify({ numStartups: 7, projects: { [key]: { allowedTools: ['Bash'] }, '/elsewhere': { x: 1 } }, zeta: true }))
    fs.chmodSync(file, 0o600)
    expect(await grant('claude', folder, env)).toBe('granted')
    const after = json(file)
    expect(after.projects[key]).toEqual({ allowedTools: ['Bash'], [FLAG]: true })
    expect(after.projects['/elsewhere']).toEqual({ x: 1 })
    expect(Object.keys(after)).toEqual(['numStartups', 'projects', 'zeta'])
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600)

    const { mtimeMs } = fs.statSync(file)
    expect(await grant('claude', folder, env)).toBe('unchanged')
    expect(fs.statSync(file).mtimeMs, 'nothing written').toBe(mtimeMs)
  })

  it.each(['{ not json', '{"projects": [1, 2]}', '[]'])('leaves a file of another shape alone: %s', async (text) => {
    write(claudeFile(), text)
    expect(await grant('claude', folder, env)).toBe('unreadable')
    expect(read(claudeFile())).toBe(text)
  })

  it('waits for its lock and never breaks it', async () => {
    const lock = `${write(claudeFile(), '{}')}.lock`
    fs.mkdirSync(lock)
    expect(await grant('claude', folder, env)).toBe('locked')
    expect(read(claudeFile())).toBe('{}')
    const waiting = grant('claude', folder, env)
    setTimeout(() => fs.rmdirSync(lock), 80)
    expect(await waiting).toBe('granted')
    expect(fs.existsSync(lock), 'released').toBe(false)
  })

  it('covers the repository and the main one of a worktree', async () => {
    const sub = path.join(folder, 'crates', 'app')
    fs.mkdirSync(sub, { recursive: true })
    const wt = path.join(base, 'work', 'wt')
    linkWorktree(folder, wt)
    write(claudeFile(), JSON.stringify({ projects: { [claudeTrustKey(sub)]: { [FLAG]: true } } }))
    expect(await grant('claude', sub, env)).toBe('granted')
    expect(json(claudeFile()).projects[claudeTrustKey(folder)][FLAG]).toBe(true)
    expect(await grant('claude', sub, env)).toBe('unchanged')

    fs.writeFileSync(claudeFile(), '{}')
    expect(await grant('claude', wt, env)).toBe('granted')
    expect(Object.keys(json(claudeFile()).projects).sort()).toEqual([claudeTrustKey(folder), claudeTrustKey(wt)].sort())
  })

  it('finds its older and its custom sign-in config', async () => {
    const custom = write(path.join(home, '.claude-custom-oauth.json'), '{}')
    expect(await grant('claude', folder, envWith({ CLAUDE_CONFIG_DIR: '', CLAUDE_CODE_CUSTOM_OAUTH_URL: 'https://example.test' }))).toBe('granted')
    expect(json(custom).projects).toBeDefined()
    const older = write(path.join(base, 'claude', '.config.json'), '{}')
    write(claudeFile(), '{}')
    expect(await grant('claude', folder, env)).toBe('granted')
    expect(json(older).projects).toBeDefined()
    expect(read(claudeFile())).toBe('{}')
  })

  it('is never given to a home or what holds one', async () => {
    write(claudeFile(), '{}')
    expect(await grant('claude', home, env)).toBe('too_broad')
    expect(await grant('claude', base, env)).toBe('too_broad')
    expect(tooBroad('/', [])).toBe(true)
    expect(tooBroad(folder, [home])).toBe(false)
  })
})

describe('Codex', () => {
  it('edits config.toml in place', async () => {
    const file = codexFile()
    expect(await grant('codex', folder, env)).toBe('missing_config')
    expect(fs.existsSync(path.dirname(file))).toBe(false)

    const original = '# my settings\r\nmodel = "gpt-5"   # pinned\r\n\r\n[mcp_servers.docs]\r\ncommand = "docs"\r\n'
    write(file, original)
    expect(await grant('codex', folder, env)).toBe('granted')
    const text = read(file)
    expect(text.startsWith(original)).toBe(true)
    expect(text.replaceAll('\r\n', '')).not.toContain('\n')
    expect(parse(text).projects).toEqual({ [folder]: { trust_level: 'trusted' } })
    expect(await grant('codex', folder, env)).toBe('unchanged')
    expect(read(`${file}.cosmo-backup`)).toBe(original)

    const untrusted = `[projects.'${folder}']\ntrust_level = "untrusted"\nnote = 1\n`
    write(file, untrusted)
    expect(await grant('codex', folder, env)).toBe('granted')
    expect(read(file)).toBe(untrusted.replace('untrusted', 'trusted'))
    expect(read(`${file}.cosmo-backup`), 'the first backup stays').toBe(original)
  })

  it.each(['not = [valid', 'projects = 3\n'])('leaves a config it cannot read alone: %s', async (text) => {
    write(codexFile(), text)
    expect(await grant('codex', folder, env)).toBe('unreadable')
    expect(read(codexFile())).toBe(text)
  })

  it('makes a config where Codex has its folder', async () => {
    fs.mkdirSync(path.dirname(codexFile()))
    expect(await grant('codex', folder, env)).toBe('granted')
    expect(fs.existsSync(`${codexFile()}.cosmo-backup`)).toBe(false)
  })

  it('knows a Windows project in any spelling', () => {
    const text = "[projects.'C:\\Work\\App']\ntrust_level = \"trusted\"\n"
    expect(trustedToml(text, 'c:/work/app')).toBe(text)
    expect(parse(trustedToml(text, 'C:\\Other')).projects).toHaveProperty(['C:\\Other', 'trust_level'], 'trusted')
  })
})

describe('the other agents', () => {
  it('keep lists of folders', async () => {
    const settings = path.join(home, '.gemini', 'antigravity-cli', 'settings.json')
    expect(await grant('antigravity', folder, env)).toBe('granted')
    expect(await grant('antigravity', folder, env)).toBe('unchanged')
    write(settings, '{"theme":"dark","trustedWorkspaces":["/x", 4]}')
    expect(await grant('antigravity', folder, env)).toBe('granted')
    expect(json(settings)).toEqual({ theme: 'dark', trustedWorkspaces: ['/x', folder] })

    const qoder = write(path.join(home, '.qoder', 'settings.json'), '{ // mine\n}')
    expect(await grant('qoder', folder, env)).toBe('unreadable')
    expect(read(qoder)).toBe('{ // mine\n}')
    write(qoder, '{"permissions": {"allow": ["x"]}}')
    expect(await grant('qoder', folder, env)).toBe('granted')
    expect(json(qoder)).toEqual({ permissions: { allow: ['x'], trustDirectories: [folder] } })

    expect(await grant('copilot', folder, env)).toBe('granted')
    expect(json(path.join(home, '.copilot', 'config.json'))).toEqual({ trustedFolders: [folder] })
    expect(await grant('qoder_cn', folder, env)).toBe('granted')
    expect(json(path.join(home, '.qoder-cn', 'settings.json')).permissions.trustDirectories).toEqual([folder])
  })

  it('leave marker files', async () => {
    expect(await grant('cursor', folder, env)).toBe('granted')
    expect(await grant('cursor', folder, env)).toBe('unchanged')
    const slug = folder.split(/[^A-Za-z0-9]+/).filter(Boolean).join('-')
    expect(json(path.join(home, '.cursor', 'projects', slug, '.workspace-trusted'))).toMatchObject({ workspacePath: folder, trustedAt: expect.stringMatching(/^\d{4}-.*\.\d{3}Z$/) })
    expect(await grant('kimi', folder, env)).toBe('granted')
    expect(fs.readdirSync(path.join(home, '.kimi-code', 'workspace-trust'))).toEqual([kimiTrustKey(folder)])
    expect(await grant('kimi', home, env)).toBe('too_broad')
  })

  it('follow their own variables', () => {
    expect(qwenDir(envWith({}))).toBe(path.join(home, '.qwen'))
    expect(qwenDir(envWith({ QWEN_CONFIG_DIR: '~/cfg' }))).toBe(path.join(home, 'cfg'))
    expect(qwenDir(envWith({ QWEN_CLI_HOME: '/q' }))).toBe(path.join('/q', '.qwen'))
    expect(qwenDir(envWith({ QWEN_HOME: '/qh' }))).toBe('/qh')
  })

  it('name a folder as Kimi does', () => {
    expect(kimiTrustKey('C:\\Work\\My Repo\\')).toBe(kimiTrustKey('c:/work/my repo'))
    // printf /srv/App | shasum -a 256
    expect(kimiTrustKey('/srv/App')).toBe('wd_app_2fe448942c64')
    expect(kimiTrustKey('/')).toMatch(/^wd_workspace_[0-9a-f]{12}$/)
  })
})

describe('trust in Cosmo', () => {
  it('is needed before any agent is told', async () => {
    const wt = path.join(base, 'elsewhere', 'wt')
    linkWorktree(folder, wt)
    write(claudeFile(), '{}')
    expect(await grantWithin('claude', folder, env, 5000)).toBe('not_trusted')
    expect(read(claudeFile())).toBe('{}')
    expect(fs.existsSync(`${claudeFile()}.cosmo-backup`)).toBe(false)
    setTrusted(folder, true)
    expect(await grantWithin('claude', wt, env, 5000), 'a worktree of a trusted repository').toBe('granted')
    expect(read(`${claudeFile()}.cosmo-backup`)).toBe('{}')

    fs.writeFileSync(claudeFile(), '{}')
    fs.mkdirSync(`${claudeFile()}.lock`)
    expect(await grantWithin('claude', folder, env, 30), 'no answer in time').toBeNull()
    expect(deadline('codex')).toBeGreaterThan(deadline('claude'))
    expect(told('claude', null, 0)).toContain('the agent will ask')
  })

  it('is not borrowed with a made-up .git file', () => {
    const wt = path.join(base, 'work', 'wt')
    const gitdir = linkWorktree(folder, wt)
    expect(mainRepository(path.join(wt, '.git'))).toBe(folder)
    const fake = path.join(base, 'download')
    write(path.join(fake, '.git'), `gitdir: ${gitdir}\n`)
    expect(mainRepository(path.join(fake, '.git'))).toBeNull()
    write(path.join(fake, 'gd', 'commondir'), `${path.join(folder, '.git')}\n`)
    write(path.join(fake, 'gd', 'gitdir'), `${path.join(fake, '.git')}\n`)
    write(path.join(fake, '.git'), 'gitdir: gd\n')
    expect(mainRepository(path.join(fake, '.git'))).toBeNull()
    write(path.join(gitdir, 'gitdir'), '../../../../wt/.git\n')
    expect(mainRepository(path.join(wt, '.git'))).toBe(folder)
  })
})

describe.skipIf(process.platform === 'win32')('an agent file', () => {
  it('of a folder in a repository covers its git, also in linked worktrees, and no other repository', () => {
    const web = path.join(folder, 'packages', 'web')
    const other = path.join(folder, 'vendor', 'other')
    const wt = path.join(base, 'work', 'wt')
    for (const dir of [path.join(folder, '.git'), web, path.join(other, '.git'), wt]) fs.mkdirSync(dir, { recursive: true })
    linkWorktree(folder, wt)
    const places = [folder, web, path.join(folder, 'packages'), wt]
    expect(places.map(mayRead)).toEqual([false, false, false, false])
    setTrusted(other, true)
    expect(places.map(mayRead)).toEqual([false, false, false, false])
    setTrusted(web, true)
    expect(places.map(mayRead)).toEqual([true, true, true, true])
    setTrusted(other, false)
    expect(mayRead(other)).toBe(false)
    // Its scripts are another matter: only what was trusted runs those.
    expect(isTrusted(folder)).toBe(false)
  })

  it('is found through a link and written behind it', () => {
    const real = write(path.join(base, 'dotfiles', 'settings.json'), 'one')
    const link = path.join(home, 'settings.json')
    fs.symlinkSync(real, link)
    expect(locate(link)).toEqual({ kind: 'at', value: real })
    expect(swapIn(real, Buffer.from('two'), Buffer.from('other'), 0o600), 'changed meanwhile').toBe(false)
    expect(swapIn(real, Buffer.from('two'), Buffer.from('one'), 0o600)).toBe(true)
    expect(read(link)).toBe('two')
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    expect(fs.statSync(`${real}.cosmo-backup`).mode & 0o777).toBe(0o600)
    expect(locate(home)).toEqual({ kind: 'broken' })
    expect(locate(path.join(home, 'none'))).toEqual({ kind: 'absent' })
  })
})
