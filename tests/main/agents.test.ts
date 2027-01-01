import { bin, home, program, read, readJson, root, write } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import * as accounts from '../../src/core/accounts'
import { Accounts } from '../../src/core/accounts'
import { secrets } from '../../src/core/config'
import * as models from '../../src/core/providers/models'
import { keepAgent } from '../../src/core/providers/own_agents'
import { Agents } from '../../src/main/agents'
import { Settings } from '../../src/main/settings'
import { type AgentRunState, effortsOf, effortThatFits } from '../../src/shared/agents'

/** A program starts slower on some computers. */
const LONG = 10_000
const log = path.join(root, 'calls.txt')
const calls = (): string[] => (fs.existsSync(log) ? read(log).trim().split('\n') : [])
/** `text` between the quotes this system's command lines have. */
const quoted = (text: string): string => (process.platform === 'win32' ? `"${text}"` : `'${text}'`)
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

  test('an agent installed meanwhile is found when the window is in front again, and asked for its models at once', async () => {
    const agents = new Agents(new Settings())
    await agents.lookForNew()
    expect(calls(), 'not while the start is still looking').toEqual([])
    await agents.start()
    fs.rmSync(log, { force: true })
    await agents.lookForNew()
    expect(calls(), 'nothing new, so nothing runs').toEqual([])
    const file = program('grok', `${LOG}
      require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
        const { id, method } = JSON.parse(line)
        const model = { type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'grok-9', options: [{ value: 'grok-9', name: 'Grok 9' }, { value: 'grok-8', name: 'Grok 8' }] }
        const result = method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} } : { sessionId: 's', configOptions: [model] }
        if (id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
      })`)
    expect(kindOf(agents, 'grok')).toMatchObject({ installed: false, models: [] })
    await agents.lookForNew()
    const grok = kindOf(agents, 'grok')
    expect([grok.installed, grok.models.map(({ id }) => id)]).toEqual([true, ['grok-9', 'grok-8']])
    expect(effortsOf(grok, 'grok-9'), 'its session names no levels').toEqual([])
    expect(calls()).toEqual(['grok agent stdio'])
    // Windows deletes no program that still runs, and ends one a moment late.
    await fs.promises.rm(file, { recursive: true, maxRetries: 12 })
    await agents.lookForNew()
    expect(kindOf(agents, 'grok').installed, 'taken away again').toBe(false)
  })

  test('one whose command was changed to something that is not there says which, until it is right again', async () => {
    const agents = new Agents(new Settings())
    await agents.start()
    expect([kindOf(agents, 'codex').lost_command, kindOf(agents, 'grok').lost_command], 'here, and never set').toEqual([null, null])
    await agents.change('codex', { command: 'codex-work' })
    expect(kindOf(agents, 'codex')).toMatchObject({ installed: false, lost_command: 'codex-work' })
    await agents.change('codex', { command: '' })
    expect(kindOf(agents, 'codex')).toMatchObject({ installed: true, lost_command: null })
  })

  test('“Check again” also asks those that listed no models yet', async () => {
    const settings = new Settings()
    const agents = new Agents(settings)
    await agents.start()
    settings.get().providers.find(({ kind }) => kind === 'cursor')!.listed = null
    await agents.checkAgain()
    await vi.waitFor(() => expect(kindOf(agents, 'cursor').models.map(({ id }) => id)).toContain('swift-2'), LONG)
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
    expect(await agents.page('cursor')).toMatchObject({ extra_args: `--flag ${quoted('two words')}`, extra_models: 'one\ntwo\nthree', env: 'A=1\nB=x=y' })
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
    await vi.waitFor(() => expect(agents.runs.state(run.id)).toMatchObject({ running: false, ok: true }), LONG)
    expect(states).toContainEqual({ url: 'https://auth.example.com/device', code: 'WXYZ-1234', running: true, ok: false })
    await vi.waitFor(() => expect(kindOf(agents, 'codex').accounts[1]).toMatchObject({ label: 'Work', active: false, status: { state: 'signed_in' } }), LONG)
    await agents.runs.end(run.id)
    expect(agents.runs.state(run.id)).toBeNull()

    fs.rmSync(log)
    agents.useAccount('codex', id)
    expect(kindOf(agents, 'codex').accounts.map(({ active }) => active)).toEqual([false, true])
    await vi.waitFor(() => expect(calls().join('\n'), 'another login has other models').toContain('app-server'), LONG)
    await agents.removeAccount(id)
    expect(kindOf(agents, 'codex').accounts).toMatchObject([{ id: null, active: true }])
    expect(fs.existsSync(folder)).toBe(false)
    expect(read(shared)).toBe('kept')
  })

  test('an account chosen while the agent is being asked for its models has it asked once more (A21)', async () => {
    // The test before chose an account too, and its question may still be under way: on a slow computer it would be taken for the first one here.
    await models.settled('codex')
    fs.rmSync(log, { force: true })
    const agents = new Agents(new Settings())
    const id = await agents.addAccount('codex', 'Second')
    const before = agents.listModels('codex', 'forced').catch(() => {})
    agents.useAccount('codex', id)
    await before
    await vi.waitFor(() => expect(calls().filter((call) => call.includes('app-server'))).toHaveLength(2), LONG)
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
    await vi.waitFor(() => expect(agents.runs.state(run.id)!.url).not.toBeNull(), LONG)
    fs.rmSync(log)
    await agents.runs.end(run.id)
    await vi.waitFor(() => expect(calls()).toContain('codex login status'), LONG)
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

describe('an agent the user adds', () => {
  test('is on the list at once with what it offers, and leaves nothing but its conversations when it goes', async () => {
    program('mine', `${LOG}
      require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
        const { id, method } = JSON.parse(line)
        const models = [{ value: 'tiny', name: 'Tiny' }, { value: 'huge', name: 'Huge' }]
        const result = method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} } : { sessionId: 's', configOptions: [{ type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'tiny', options: models }] }
        if (id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
      })`)
    const settings = new Settings()
    const agents = new Agents(settings)
    await agents.start()
    const id = await agents.addOwn(' My agent ', "mine --talk 'the protocol'")
    expect(id).toBe('own:my-agent')
    expect(kindOf(agents, id)).toMatchObject({ name: 'My agent', installed: true, takes_model: true, permissions: ['cli', 'full'] })
    expect(await agents.page(id)).toMatchObject({ added: true, connects: false, command: 'mine', usual_command: `mine --talk ${quoted('the protocol')}` })
    await vi.waitFor(() => expect(kindOf(agents, id).models.map(({ id }) => id)).toEqual(expect.arrayContaining(['tiny', 'huge'])), LONG)
    expect(calls()).toContain('mine --talk the protocol')
    expect(saved(id)).toMatchObject({ command: 'mine' })

    agents.setDefault(id)
    await agents.removeOwn(id)
    expect(agents.list()).toMatchObject({ default_agent: 'claude_code' })
    expect(kindOf(agents, id)).toBeUndefined()
    expect(saved(id)).toBeUndefined()
    // One of the catalogue stays.
    await agents.removeOwn('codex')
    expect(kindOf(agents, 'codex')).toBeDefined()
    expect(() => agents.addOwn('', 'x')).toThrow()
  })

  test('from the registry: what is here already, and in which version', async () => {
    const entry = (id: string, version: string, start: object): object => ({ id, name: id, version, description: '', distribution: start })
    const all = [entry('pack', '2', { npx: { package: 'pack@2' } }), entry('snake', '1', { uvx: { package: 'snake' } }), entry('bare', '1', {})]
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ agents: all })))
    program('npx', '')
    keepAgent({ id: 'own:pack', name: 'pack', command: 'npx', args: ['-y', 'pack@1'], env: [], homepage: '', offer: { id: 'pack', version: '1' } })
    const agents = new Agents(new Settings())
    expect(await agents.offers()).toMatchObject([
      { id: 'pack', start: 'npx -y pack@2', missing: null, added: { agent: 'own:pack', version: '1' } }, { id: 'snake', start: 'uvx snake', missing: 'uvx', added: null }, { id: 'bare', start: null, missing: null }
    ])
    expect(await agents.addOffered('pack')).toBe('own:pack')
    expect((await agents.offers())[0]!.added).toEqual({ agent: 'own:pack', version: '2' })
    await expect(agents.addOffered('gone')).rejects.toThrow()
    vi.unstubAllGlobals()
  })

  test('begins with settings of its own, whatever was left of one with its name', async () => {
    program('real-program', '')
    const agents = new Agents(new Settings())
    const id = await agents.addOwn('Mine', 'real-program --acp')
    await agents.change(id, { command: 'elsewhere' })
    await agents.removeOwn(id)
    // Someone still looks at the page of the one that is gone.
    await agents.page(id)
    expect(await agents.addOwn('Mine', 'real-program --acp')).toBe(id)
    expect(saved(id)).toMatchObject({ command: 'real-program' })
    expect(kindOf(agents, id)).toMatchObject({ installed: true })
  })

  test('is fetched once, however often that is asked for; its new version brings its variables', async () => {
    program('npx', '')
    let version = 1
    let asked = 0
    vi.stubGlobal('fetch', async () => {
      asked++
      await new Promise((done) => setTimeout(done, 20))
      return Response.json({ agents: [{ id: 'vars', name: 'vars', version: String(version), description: '', distribution: { npx: { package: `vars@${version}`, env: { MODE: `v${version}`, KEPT: `v${version}`, GONE: '1' } } } }] })
    })
    const agents = new Agents(new Settings())
    expect(await Promise.all([agents.addOffered('vars'), agents.addOffered('vars')])).toEqual(['own:vars', 'own:vars'])
    expect(asked).toBe(1)
    await agents.change('own:vars', { env: 'MODE=v1\nKEPT=mine\nOWN=x' })
    version = 2
    await agents.addOffered('vars')
    expect(saved('own:vars').env).toEqual({ MODE: 'v2', KEPT: 'mine', OWN: 'x' })
    vi.unstubAllGlobals()
  })
})
