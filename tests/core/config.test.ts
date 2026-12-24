import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AppConfig, checkFiles, live_runs, ProviderSettings, secrets, takeWarnings, workspace_trust } from '../../src/core/config'
import { configDir } from '../../src/core/config/dir'
import type { Seat } from '../../src/core/seat'
import * as home from '../../src/core/home'
import { useTemp } from './util/temp'

const temp = useTemp()
const settings = (): string => temp.at('config', 'config.json')
const write = (text: unknown): string => temp.write(settings(), typeof text === 'string' ? text : JSON.stringify(text))
const onDisk = (): Record<string, unknown> => JSON.parse(temp.read(settings()))

it('keeps everything in the home and settings folders it is told', () => {
  expect(home.dir()).toBe(temp.home())
  expect(home.appData()).toBe(temp.home('AppData', 'Roaming'))
  expect(configDir()).toBe(temp.at('config'))
  delete process.env.COSMO_CONFIG_DIR
  expect(configDir().startsWith(temp.home() + path.sep)).toBe(true)
  expect(AppConfig.worktreeBase(AppConfig.default())).toBe(temp.home('.cosmo', 'worktrees'))
})

describe('the settings', () => {
  it('fall back one by one, and stay as they are on disk', () => {
    write({ theme: 'blue', locale: 'tr', default_agent_chosen: true, permission_hold_secs: 'soon', default_agent: 'agent_of_tomorrow', of_tomorrow: [1] })
    const cfg = AppConfig.load()
    expect(cfg).toMatchObject({ theme: 'dark', locale: 'tr', permission_hold_secs: 90, default_agent: 'claude_code' })
    expect(takeWarnings()).toEqual([
      'config.json: `theme` has an invalid value; the default is used', 'config.json: `permission_hold_secs` has an invalid value; the default is used'
    ])
    expect(takeWarnings()).toEqual([])
    cfg.trust_workspaces = false
    AppConfig.save(cfg)
    expect(onDisk()).toEqual({
      theme: 'blue', locale: 'tr', default_agent_chosen: true, permission_hold_secs: 'soon', default_agent: 'agent_of_tomorrow', of_tomorrow: [1], trust_workspaces: false
    })
  })

  it('are saved field by field, so two of us never undo each other', () => {
    const [mine, other] = [AppConfig.load(), AppConfig.load()]
    AppConfig.save(mine)
    expect(fs.existsSync(settings())).toBe(false)
    other.locale = 'tr'
    AppConfig.save(other)
    expect(AppConfig.touchRecent(mine, '/w/shop')).toBe(true)
    AppConfig.save(mine)
    expect(onDisk()).toEqual({ locale: 'tr', recent: ['/w/shop'] })
    // What this one saved before is not its change any more.
    const later = AppConfig.load()
    AppConfig.touchRecent(later, '/w/site')
    AppConfig.save(later)
    mine.theme = 'light'
    AppConfig.save(mine)
    expect(onDisk()).toEqual({ locale: 'tr', recent: ['/w/site', '/w/shop'], theme: 'light' })
    AppConfig.providerMut(mine, 'codex').env.set('A', '1')
    AppConfig.save(mine)
    expect(AppConfig.provider(AppConfig.load(), 'codex').env).toEqual(new Map([['A', '1']]))
  })

  it('go out with the next save when one fails', () => {
    const cfg = AppConfig.load()
    cfg.locale = 'tr'
    fs.mkdirSync(settings(), { recursive: true })
    expect(() => AppConfig.save(cfg)).toThrow(/could not read/)
    fs.rmdirSync(settings())
    cfg.theme = 'light'
    AppConfig.save(cfg)
    expect(onDisk()).toEqual({ locale: 'tr', theme: 'light' })
  })

  it('keep a damaged file aside', () => {
    write('{ nope')
    expect(AppConfig.load()).toEqual(AppConfig.default())
    expect(takeWarnings()).toEqual(['config.json could not be read; defaults are used'])
    expect(fs.readdirSync(temp.at('config'))).toEqual([expect.stringMatching(/^config\.json\.corrupt-/), 'cosmo.log'])
  })

  it('list the eight folders opened last', () => {
    const cfg = AppConfig.default()
    for (let n = 0; n < 10; n++) AppConfig.touchRecent(cfg, `/w/${n}`)
    AppConfig.touchRecent(cfg, '/w/5/')
    expect(cfg.recent).toEqual(['/w/5/', '/w/9', '/w/8', '/w/7', '/w/6', '/w/4', '/w/3', '/w/2'])
    expect(AppConfig.touchRecent(cfg, '/w/5/')).toBe(false)
  })
})

describe('the settings of an agent', () => {
  it('of an older Cosmo are brought up to date', () => {
    write({
      planner: 'codex', trusted: ['C:/work'],
      providers: [
        { kind: 'antigravity', command: 'gemini', models: ['default', 'gemini-2.5-pro'], default_model: 'gemini-2.5-pro', default_permission: 'auto' },
        { kind: 'claude_code', models: ['default', 'claude-opus-5-5', 'my-gateway-model'], default_model: 'claude-opus-5-5' }
      ]
    })
    const cfg = AppConfig.load()
    expect(cfg.default_agent).toBe('codex')
    expect(AppConfig.provider(cfg, 'antigravity')).toMatchObject({ command: 'agy', default_model: 'default', default_permission: 'auto', extra_models: [] })
    expect(AppConfig.provider(cfg, 'claude_code')).toMatchObject({ default_model: 'claude-opus-5-5', extra_models: ['my-gateway-model'] })
    cfg.default_agent = 'claude_code'
    AppConfig.save(cfg)
    expect(AppConfig.load().default_agent).toBe('claude_code')
  })

  it('of a newer Cosmo are read as far as they are known', () => {
    write({ providers: [{ kind: 'claude_code', default_effort: 'beyond', default_permission: 'sandboxed', default_model: 'opus' }, { kind: 'agent_of_tomorrow' }] })
    const claude = AppConfig.provider(AppConfig.load(), 'claude_code')
    // An effort is whatever its CLI calls it; a permission nobody knows grants nothing.
    expect(claude).toEqual({ ...ProviderSettings.default('claude_code'), default_model: 'opus', default_effort: 'beyond' })
  })

  it('that only a newer Cosmo knows are kept when another is changed (F3)', () => {
    write({ providers: [{ kind: 'agent_of_tomorrow', orbit: 7 }, { kind: 'codex', default_model: 'old' }] })
    const cfg = AppConfig.load()
    AppConfig.providerMut(cfg, 'codex').default_model = 'new'
    AppConfig.save(cfg)
    AppConfig.providerMut(cfg, 'codex').default_model = 'newer'
    AppConfig.save(cfg)
    const saved = JSON.parse(temp.read(temp.at('config', 'config.json'))).providers as { kind: string }[]
    expect(saved.filter(({ kind }) => kind === 'agent_of_tomorrow')).toEqual([{ kind: 'agent_of_tomorrow', orbit: 7 }])
    expect(saved.find(({ kind }) => kind === 'codex')).toMatchObject({ default_model: 'newer' })
  })

  it('fill in what a seat leaves open', () => {
    const cfg = AppConfig.default()
    Object.assign(AppConfig.providerMut(cfg, 'codex'), { default_model: 'gpt-x', default_effort: 'high', default_permission: 'plan' })
    const seat: Seat = { ...AppConfig.defaultSeat(cfg), agent: 'codex', permission: 'inherit' }
    expect(AppConfig.resolve(cfg, seat)).toMatchObject({ model: 'gpt-x', effort: 'high', permission: 'plan' })
    expect(AppConfig.resolve(cfg, { ...seat, model: 'other', effort: 'low', permission: 'full' })).toMatchObject({ model: 'other', effort: 'low', permission: 'full' })
  })

  it('one-shot jobs use the default agent, and another in its place only while none was chosen', () => {
    const cfg = AppConfig.default()
    expect(AppConfig.oneshotAgent(cfg, ['codex', 'claude_code'])).toBe('claude_code')
    expect(AppConfig.oneshotAgent(cfg, ['codex', 'opencode'])).toBe('codex')
    expect(AppConfig.oneshotAgent(cfg, [])).toBe('claude_code')
    Object.assign(cfg, { default_agent_chosen: true, default_agent: 'antigravity' })
    expect(AppConfig.oneshotAgent(cfg, ['codex'])).toBe('antigravity')
  })
})

it('the check tells what is wrong in every file and changes none', () => {
  expect(checkFiles()).toEqual([])
  write({ theme: 'blue' })
  temp.write(temp.at('config', 'app.json'), '{ nope')
  temp.write(temp.at('config', 'keybindings.json'), '{"keybindings": {"app.nothing": "F1"}}')
  expect(checkFiles()).toEqual([
    'app.json is not valid JSON', 'config.json: `theme` has an invalid value; the default is used', 'unknown action `app.nothing` in `keybindings`'
  ])
  write('nope')
  expect(checkFiles()).toContain('config.json is not valid JSON')
  expect(fs.readdirSync(temp.at('config')).sort()).toEqual(['app.json', 'config.json', 'keybindings.json'])
})

describe('trust', () => {
  it('covers a workspace, what is in it and what stands for it', () => {
    const [repo, sub, other] = [temp.at('repo'), temp.at('repo', 'src'), temp.at('repo-other')]
    for (const dir of [sub, other]) fs.mkdirSync(dir, { recursive: true })
    const changed = vi.fn()
    const stop = workspace_trust.onChange(changed)
    expect(workspace_trust.covers(sub)).toBe(false)
    workspace_trust.setTrusted(repo, true)
    workspace_trust.setTrusted(`${repo}/`, true)
    expect(workspace_trust.entries()).toEqual([repo])
    expect([repo, sub].map((dir) => workspace_trust.covers(dir))).toEqual([true, true])
    expect([workspace_trust.isTrusted(repo), workspace_trust.isTrusted(sub)]).toEqual([true, false])
    expect([workspace_trust.covers(other), workspace_trust.covers(other, [repo])]).toEqual([false, true])
    workspace_trust.setTrusted(repo, false)
    expect([workspace_trust.isTrusted(repo), workspace_trust.covers(sub)]).toEqual([false, false])
    expect(changed).toHaveBeenCalledTimes(3)
    stop()
  })

  it('given by another process holds here too', () => {
    const repo = temp.at('repo')
    fs.mkdirSync(repo)
    expect(workspace_trust.isTrusted(repo)).toBe(false)
    temp.write(temp.at('config', 'workspace-trust.json'), JSON.stringify({ trusted: [repo] }))
    expect(workspace_trust.isTrusted(repo)).toBe(true)
  })
})

it('notes the runs of a workspace outside it', () => {
  const root = temp.at('shop')
  fs.mkdirSync(root)
  live_runs.set(root, ['r-1', 'r-2'])
  live_runs.set(temp.at('other'), ['r-3'])
  expect(live_runs.get(root)).toEqual(['r-1', 'r-2'])
  expect(fs.readdirSync(root)).toEqual([])
  live_runs.set(root, [])
  expect([live_runs.get(root), live_runs.get(temp.at('other'))]).toEqual([[], ['r-3']])
})

it('keeps the API keys apart from the settings, one for the agents of a vendor', async () => {
  await secrets.set('codex', ' sk-1 ')
  expect(await secrets.get('codex')).toBe('sk-1')
  await secrets.set('codex', '')
  expect(await secrets.get('codex')).toBeNull()
  await expect(secrets.set('ollama', 'x')).rejects.toThrow(/takes no API key/)
  const cfg = AppConfig.default()
  AppConfig.providerMut(cfg, 'codex').auth = 'api_key'
  expect(await AppConfig.answersByKey(cfg, 'codex')).toBe(false)
  await secrets.set('codex', 'sk-2')
  expect(await AppConfig.answersByKey(cfg, 'codex')).toBe(true)
  await secrets.set('codex', '')
})
