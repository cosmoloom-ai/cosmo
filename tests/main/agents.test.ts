import { bin, home, program, read, readJson, root, write } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import * as accounts from '../../src/core/accounts'
import { Accounts } from '../../src/core/accounts'
import { secrets } from '../../src/core/config'
import { Agents } from '../../src/main/agents'
import { Settings } from '../../src/main/settings'
import { type AgentRunState, effortsOf, effortThatFits } from '../../src/shared/agents'

const log = path.join(root, 'calls.txt')
const calls = (): string[] => (fs.existsSync(log) ? read(log).trim().split('\n') : [])
const LOG = `fs.appendFileSync(${JSON.stringify(log)}, path.basename(process.argv[1], '.cjs') + ' ' + args.join(' ') + '\\n')`

beforeAll(() => {
  process.env.PATH = [bin, ...(process.platform === 'win32' ? [`${process.env.SystemRoot}\\System32`] : ['/usr/bin', '/bin'])].join(path.delimiter)
  process.env.SHELL = '/usr/bin/false'
  program('codex', `${LOG}
    const home = process.env.CODEX_HOME || path.join(process.env.COSMO_HOME_DIR, '.codex')
    if (args.join(' ') === 'login status') {
      const there = fs.existsSync(path.join(home, 'auth.json'))
      console.log(there ? 'Logged in using ChatGPT' : 'Not logged in')
      process.exit(there ? 0 : 1)
    }
    if (args[0] === 'login') {
      console.log('Open https://auth.example.com/device and enter the code WXYZ-1234')
      if (args[1]) setTimeout(() => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, 'auth.json'), '{}'); process.exit(0) }, 300)
      else setInterval(() => {}, 1000)
    }`)
  program('cursor-agent', `${LOG}
    if (args[0] === 'status') console.log('Logged in as ada@example.com')
    if (args.includes('models') || args.includes('--list-models')) console.log('Available models\\n\\nauto - Auto (current)\\nswift-2 - Swift 2')`)
})
beforeEach(() => fs.rmSync(log, { force: true }))

const kindOf = (agents: Agents, id: string) => agents.list().agents.find((agent) => agent.id === id)!
const saved = (id: string) => readJson(path.join(root, 'config/config.json')).providers.find(({ kind }: { kind: string }) => kind === id)

describe('after the start', () => {
  test('finds the agents, reads their sign-ins and asks them for their models', async () => {
    const agents = new Agents(new Settings())
    expect(kindOf(agents, 'codex').installed).toBeNull()
    await agents.start()
    expect(agents.list().agents.filter(({ installed }) => installed).map(({ id }) => id)).toEqual(['codex', 'cursor'])
    expect(kindOf(agents, 'codex').accounts).toMatchObject([{ id: null, active: true, status: { state: 'signed_out' } }])
    expect(kindOf(agents, 'cursor').accounts[0]!.status).toMatchObject({ state: 'signed_in', who: 'ada@example.com' })
    expect(kindOf(agents, 'cursor').models.map(({ id }) => id)).toContain('swift-2')
  })

  test('saves a list of models once, and not again when it says the same (A11)', async () => {
    const settings = new Settings()
    settings.get().providers.find(({ kind }) => kind === 'cursor')!.listed = null
    const save = vi.spyOn(settings, 'update')
    const agents = new Agents(settings)
    await agents.listModels('cursor', 'forced')
    await agents.listModels('cursor', 'forced')
    expect(calls().length).toBe(2)
    expect(save).toHaveBeenCalledTimes(1)
  })

  test('a picker that opens does not ask again while the answer is fresh', async () => {
    const agents = new Agents(new Settings())
    await agents.listModels('cursor', 'picker')
    expect(calls()).toEqual([])
  })

  test('says why the models could not be listed, when the user asked for them', async () => {
    const agents = new Agents(new Settings())
    await expect(agents.listModels('codex', 'forced')).rejects.toThrow(/Codex/)
    expect(kindOf(agents, 'codex').listing).toBe(false)
  })
})

describe('the settings of an agent', () => {
  test('reads arguments, models and variables as people write them', async () => {
    const agents = new Agents(new Settings())
    await agents.change('cursor', { extra_args: `--flag 'two words'`, extra_models: 'one, two\nthree one', env: 'A=1\n B = x=y \n', defaults: { model: 'one', effort: 'high' } })
    expect(saved('cursor')).toMatchObject({ extra_args: ['--flag', 'two words'], extra_models: ['one', 'two', 'three'], env: { A: '1', B: 'x=y' }, default_model: 'one', default_effort: 'high' })
    expect(await agents.page('cursor')).toMatchObject({ extra_args: `--flag 'two words'`, extra_models: 'one\ntwo\nthree', env: 'A=1\nB=x=y' })
  })

  test('changes nothing when one value cannot be used', async () => {
    const agents = new Agents(new Settings())
    const before = saved('cursor')
    await expect(agents.change('cursor', { off: true, env: 'NO VALUE' })).rejects.toThrow('NO VALUE')
    await expect(agents.change('ollama', { port: 70_000 })).rejects.toThrow()
    await expect(agents.change('cursor', { extra_args: `'open` })).rejects.toThrow()
    expect(saved('cursor')).toEqual(before)
    expect(kindOf(agents, 'cursor').off).toBe(false)
  })

  test('another command is looked for at once; an empty one is the usual again', async () => {
    const agents = new Agents(new Settings())
    await agents.start()
    await agents.change('cursor', { command: 'no-such-program' })
    expect(kindOf(agents, 'cursor').installed).toBe(false)
    await agents.change('cursor', { command: ' ' })
    expect(kindOf(agents, 'cursor').installed).toBe(true)
  })

  test('a key goes to the keychain, and only that it is there comes back', async () => {
    const agents = new Agents(new Settings())
    expect((await agents.page('codex')).key_saved).toBe(false)
    await agents.setKey('codex', ' sk-very-secret ')
    const page = await agents.page('codex')
    expect(page).toMatchObject({ key_saved: true, auth: 'api_key' })
    expect(await secrets.get('codex')).toBe('sk-very-secret')
    expect(JSON.stringify([page, agents.list()]) + read(path.join(root, 'config/config.json'))).not.toContain('secret')
    await agents.setKey('codex', '')
    expect(await agents.page('codex')).toMatchObject({ key_saved: false, auth: 'subscription' })
  })
})

describe('accounts', () => {
  test('one is added, signed in with a code, used and removed with its folder (A14)', async () => {
    const shared = write(path.join(home, '.codex/sessions/one.jsonl'), 'kept')
    const agents = new Agents(new Settings())
    const id = await agents.addAccount('codex', 'Work')
    const folder = accounts.home(Accounts.get(accounts.get(), id)!)

    const run = await agents.runs.signIn('codex', 'device_login', id)
    const states: AgentRunState[] = []
    agents.runs.on('change', () => states.push(agents.runs.state(run.id)!))
    await vi.waitFor(() => expect(agents.runs.state(run.id)).toMatchObject({ running: false, ok: true }))
    expect(states).toContainEqual({ url: 'https://auth.example.com/device', code: 'WXYZ-1234', running: true, ok: false })
    await vi.waitFor(() => expect(kindOf(agents, 'codex').accounts[1]).toMatchObject({ label: 'Work', active: false, status: { state: 'signed_in' } }))
    await agents.runs.end(run.id)
    expect(agents.runs.state(run.id)).toBeNull()

    fs.rmSync(log)
    agents.useAccount('codex', id)
    expect(kindOf(agents, 'codex').accounts.map(({ active }) => active)).toEqual([false, true])
    await vi.waitFor(() => expect(calls().join('\n'), 'another login has other models').toContain('app-server'))
    await agents.removeAccount(id)
    expect(kindOf(agents, 'codex').accounts).toMatchObject([{ id: null, active: true }])
    expect(fs.existsSync(folder)).toBe(false)
    expect(read(shared)).toBe('kept')
  })

  test('an account chosen while the agent is being asked for its models has it asked once more (A21)', async () => {
    const agents = new Agents(new Settings())
    const id = await agents.addAccount('codex', 'Second')
    const before = agents.listModels('codex', 'forced').catch(() => {})
    agents.useAccount('codex', id)
    await before
    await vi.waitFor(() => expect(calls().filter((call) => call.includes('app-server'))).toHaveLength(2))
    await agents.removeAccount(id)
  })

  test('a limit shows with the time it ends', () => {
    const agents = new Agents(new Settings())
    const now = Date.now() / 1000
    accounts.update((all) => Accounts.coolDown(all, 'codex', null, now + 3600, now))
    expect(kindOf(agents, 'codex').accounts[0]!.limit_until).toMatch(/\d\d:\d\d$/)
  })

  test('closing the panel ends its command, and the sign-in is read again', async () => {
    const agents = new Agents(new Settings())
    const run = await agents.runs.signIn('codex', 'login', null)
    await vi.waitFor(() => expect(agents.runs.state(run.id)!.url).not.toBeNull())
    fs.rmSync(log)
    await agents.runs.end(run.id)
    await vi.waitFor(() => expect(calls()).toEqual(['codex login status']))
  })
})

test('an effort another model does not take becomes the nearest lower one (A12)', () => {
  expect(effortThatFits(['default', 'low', 'high'], 'max')).toBe('high')
  expect(effortThatFits(['default', 'low', 'high'], 'medium')).toBe('low')
  expect(effortThatFits(['default', 'medium'], 'low')).toBe('default')
  expect(effortThatFits([], 'high')).toBe('default')
  expect(effortThatFits(['default', 'high', 'low', 'very-deep'], 'max'), 'whatever order its CLI lists them in').toBe('high')
  const agent = kindOf(new Agents(new Settings()), 'codex')
  expect(effortsOf({ ...agent, models: [{ id: 'mini', label: 'Mini', efforts: ['default', 'low'], default_effort: 'low' }] }, 'mini')).toEqual(['default', 'low'])
})
