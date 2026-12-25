import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Draft, McpStore, type Pair } from '../../src/core/mcp'
import { Access } from '../../src/core/mcp/access'
import { type Delivery, forLaunch, type Launch } from '../../src/core/mcp/launch'
import { AgentKind } from '../../src/core/providers'
import { MachineStore, standInBase } from '../../src/core/remote'
import * as keychain from '../../src/core/util/keychain'
import { useTemp } from './util/temp'

const { at, read, write } = useTemp()
const CLI = '/usr/local/bin/cosmo'
const PASSWORD = 's3cret-env'
const TOKEN = 'Bearer s3cret-header'

let store: McpStore
beforeEach(() => {
  vi.stubEnv('OPENCODE_CONFIG_CONTENT', undefined)
  store = McpStore.user()
  return () => vi.unstubAllEnvs()
})

const http = (name: string, headers: Pair[] = []): Draft => ({ name, kind: { kind: 'http', url: `https://${name}.example/mcp`, headers } })
const run = (name: string, line: string[], env: Pair[] = []): Draft => ({ name, kind: { kind: 'command', command: line[0]!, args: line.slice(1), env } })

/** A plain command, one with a saved variable, a URL with a saved header, and one where the user signs in. */
async function addFour(): Promise<{ db: string; tracker: string }> {
  await store.add(run('files', ['npx', '-y', 'server-files', 'D:\\src']))
  const db = await store.add(run('db', ['db-mcp'], [['DB_PASSWORD', PASSWORD]]))
  const tracker = await store.add(http('tracker', [['Authorization', TOKEN]]))
  await store.add(http('docs'))
  return { db: db.id, tracker: tracker.id }
}

const launch = (agent: string, more: Partial<Launch> = {}): Promise<Delivery> =>
  forLaunch({
    ...{ agent: AgentKind.fromId(agent)!, permission: 'auto', opencodeV2: false, acp: false, cosmoServer: false, delegates: 'yes', knowsProject: true, root: at('project') },
    ...{ filesDir: at('runs'), runId: 'run7', cli: CLI, env: [], ...more },
  })

const jsonOf = (file: string) => JSON.parse(read(file)) as Record<string, unknown>
const runFile = (agent: string) => at('runs', `run7.mcp-${agent}.json`)
const serversOf = (file: string) => jsonOf(file).mcpServers as Record<string, Record<string, unknown>>
const inline = (delivery: Delivery) => JSON.parse(delivery.env.findLast(([name]) => name === 'OPENCODE_CONFIG_CONTENT')![1]) as Record<string, any>

/** The variable that holds the tracker's token; the token is nowhere else. */
function tokenVariable(delivery: Delivery): string {
  const texts = [...delivery.args, ...delivery.files.map(read), ...delivery.env.filter(([, value]) => value !== TOKEN).map(([, value]) => value)]
  expect(texts.join('\n')).not.toContain('s3cret')
  const [name] = delivery.env.find(([, value]) => value === TOKEN)!
  // Codex keeps variables of this ending from the commands it runs.
  expect(name).toMatch(/^COSMO_MCP_[0-9A-F]{8}_HEADER_1_TOKEN$/)
  return name
}

describe('each agent gets the servers in its own way, and no saved value in words or files', () => {
  it.each(['claude_code', 'claude_agent_teams'])('%s: one file', async (agent) => {
    const { db } = await addFour()
    const delivery = await launch(agent)
    expect(delivery).toMatchObject({ args: [`--mcp-config=${runFile('claude')}`], files: [runFile('claude')], skipped: [] })
    const variable = tokenVariable(delivery)
    expect(jsonOf(runFile('claude'))).toEqual({
      mcpServers: {
        files: { type: 'stdio', command: 'npx', args: ['-y', 'server-files', 'D:\\src'] },
        db: { type: 'stdio', command: CLI, args: ['mcp', 'run', db] },
        tracker: { type: 'http', url: 'https://tracker.example/mcp', headers: { Authorization: `\${${variable}}` } },
        docs: { type: 'http', url: 'https://docs.example/mcp' },
      },
    })
  })

  it('Codex: options that add to its own servers', async () => {
    const { db } = await addFour()
    const delivery = await launch('codex')
    const options = [
      "files.command='npx'",
      "files.args=['-y','server-files','D:\\src']",
      `db.command='${CLI}'`,
      `db.args=['mcp','run','${db}']`,
      "db.env_vars=['COSMO_CONFIG_DIR']",
      "tracker.url='https://tracker.example/mcp'",
      `tracker.env_http_headers={Authorization='${tokenVariable(delivery)}'}`,
      "docs.url='https://docs.example/mcp'",
    ]
    expect(delivery.args).toEqual(options.flatMap((option) => ['-c', `mcp_servers.${option}`]))
    expect(delivery.files).toEqual([])
  })

  it('Codex: Cosmo\'s own programs are told where Cosmo is, which it would keep from them', async () => {
    await addFour()
    vi.stubEnv('COSMO_SOCKET_PATH', '/run/cosmo.sock')
    const { args } = await launch('codex', { cosmoServer: true })
    const names = "env_vars=['COSMO_CONFIG_DIR','COSMO_SOCKET_PATH']"
    expect(args.filter((one) => one.includes('env_vars'))).toEqual([`mcp_servers.cosmo.${names}`, `mcp_servers.db.${names}`])
  })

  it('Codex: what a plain TOML string cannot hold is escaped', async () => {
    await store.add(run('odd', ["it's", 'a"b\n\u0001']))
    expect((await launch('codex')).args).toEqual(['-c', `mcp_servers.odd.command="it's"`, '-c', String.raw`mcp_servers.odd.args=["a\"b\n\u0001"]`])
  })

  it('OpenCode: merged into the configuration the user gave, whose own server stays', async () => {
    const { db } = await addFour()
    const mine = { model: 'm', mcp: { files: { type: 'local', command: ['my-files'] } } }
    const delivery = await launch('opencode', { env: [['OPENCODE_CONFIG_CONTENT', JSON.stringify(mine)]] })
    expect(delivery).toMatchObject({ args: [], files: [] })
    expect(inline(delivery)).toEqual({
      model: 'm',
      mcp: {
        files: mine.mcp.files,
        db: { type: 'local', command: [CLI, 'mcp', 'run', db], enabled: true },
        tracker: { type: 'remote', url: 'https://tracker.example/mcp', headers: { Authorization: `{env:${tokenVariable(delivery)}}` }, enabled: true },
        docs: { type: 'remote', url: 'https://docs.example/mcp', enabled: true },
      },
    })
  })

  it('OpenCode 2: one level deeper, beside what else is there', async () => {
    await store.add(http('docs'))
    const mine = { mcp: { timeout: 5, servers: { mine: { type: 'remote', url: 'https://m' } } } }
    const delivery = await launch('opencode2', { opencodeV2: true, env: [['OPENCODE_CONFIG_CONTENT', JSON.stringify(mine)]] })
    expect(inline(delivery)).toEqual({ mcp: { timeout: 5, servers: { ...mine.mcp.servers, docs: { type: 'remote', url: 'https://docs.example/mcp' } } } })
  })

  it('OpenCode: a configuration with comments is not written over, and the user is told', async () => {
    await addFour()
    const delivery = await launch('opencode', { env: [['OPENCODE_CONFIG_CONTENT', '{ /* mine */ }']] })
    expect(delivery).toEqual({ args: [], env: [], files: [], servers: [], own: false, skipped: [expect.stringContaining('not plain JSON')] })
  })

  it('over the ACP: in the opening of the session; Cosmo stands in for a server with saved values', async () => {
    const { db, tracker } = await addFour()
    const delivery = await launch('opencode', { acp: true })
    expect(delivery).toMatchObject({ args: [], env: [], files: [], skipped: [] })
    const [files, ...others] = delivery.servers
    expect(files).toEqual({ name: 'files', command: expect.stringMatching(/npx/) as string, args: ['-y', 'server-files', 'D:\\src'], env: [] })
    const cosmo = (name: string, id: string) => ({ name, command: CLI, args: ['mcp', 'run', id], env: [] })
    const docs = store.get('docs')!.id
    expect(others).toEqual([cosmo('db', db), cosmo('tracker', tracker), { type: 'http', name: 'docs', url: 'https://docs.example/mcp', headers: [], program: cosmo('docs', docs) }])
    expect(JSON.stringify(delivery)).not.toContain('s3cret')
  })

  it('over the ACP: every agent gets them, unless they are off for it; in its terminal none without a way of its own', async () => {
    const { db } = await addFour()
    const names = async (agent: string, acp = true) => (await launch(agent, { acp, cosmoServer: true })).servers.map(({ name }) => name)
    expect(await names('kimi')).toEqual(['cosmo', 'files', 'db', 'tracker', 'docs'])
    expect((await launch('kimi', { acp: true, cosmoServer: true })).own).toBe(true)
    store.setAgent(db, 'kimi', false)
    expect(await names('kimi')).toEqual(['cosmo', 'files', 'tracker', 'docs'])
    expect(await names('goose')).toContain('db')
    store.setAllAgents(db, false)
    expect(await names('goose')).not.toContain('db')
    expect(await launch('kimi', { acp: false, cosmoServer: true })).toEqual({ args: [], env: [], files: [], servers: [], own: false, skipped: [] })
  })

  it('on another machine: without those whose saved values would have to come from this one', async () => {
    const { id } = MachineStore.user().addSsh('dev@box', null, [])
    const root = path.join(standInBase(), id, 'app')
    write(path.join(root, '.cosmo', 'remote.json'), JSON.stringify({ machine: id, folder: '/srv/app' }))
    await addFour()
    const delivery = await launch('copilot', { root })
    expect(Object.keys(serversOf(runFile('copilot')))).toEqual(['files', 'docs'])
    expect(delivery.skipped).toEqual([expect.stringContaining('db is left out'), expect.stringContaining('tracker is left out')])
  })

  it('Copilot and Amp: a file; Cosmo stands in for a server with saved headers', async () => {
    const { db, tracker } = await addFour()
    const copilot = await launch('copilot')
    expect(copilot).toMatchObject({ args: ['--additional-mcp-config', `@${runFile('copilot')}`], env: [], skipped: [] })
    expect(serversOf(runFile('copilot'))).toEqual({
      files: { type: 'local', command: 'npx', args: ['-y', 'server-files', 'D:\\src'], tools: ['*'] },
      db: { type: 'local', command: CLI, args: ['mcp', 'run', db], tools: ['*'] },
      tracker: { type: 'local', command: CLI, args: ['mcp', 'run', tracker], tools: ['*'] },
      docs: { type: 'http', url: 'https://docs.example/mcp', tools: ['*'] },
    })
    const amp = await launch('amp')
    expect(amp).toMatchObject({ args: ['--mcp-config', runFile('amp')], env: [], skipped: [] })
    expect(jsonOf(runFile('amp'))).toMatchObject({ files: { command: 'npx' }, tracker: { command: CLI }, docs: { url: 'https://docs.example/mcp' } })
    expect([runFile('copilot'), runFile('amp')].map(read).join()).not.toContain('s3cret')
  })

  it('nothing to hand over writes nothing', async () => {
    const empty = { args: [], env: [], files: [], servers: [], own: false, skipped: [] }
    expect(await launch('claude_code')).toEqual(empty)
    await addFour()
    expect(await launch('antigravity', { cosmoServer: true })).toEqual(empty)
    expect(fs.existsSync(at('runs'))).toBe(false)
  })
})

describe('Cosmo’s own server', () => {
  const own = async (more: Partial<Launch> = {}) => {
    await launch('claude_code', { cosmoServer: true, ...more })
    return serversOf(runFile('claude')).cosmo
  }

  it('goes first, with its workspace and run as arguments', async () => {
    await store.add(http('docs'))
    expect(await own()).toEqual({ type: 'stdio', command: CLI, args: ['mcp', 'serve', '--workspace', at('project'), '--run', 'run7'] })
    // One that was handed work hands none on.
    expect((await own({ delegates: 'no' }))?.args).toEqual(['mcp', 'serve', '--workspace', at('project'), '--run', 'run7', '--no-tasks'])
    // One that is to divide its work has the tool for that at hand.
    expect((await own({ delegates: 'first' }))?.args).toEqual(['mcp', 'serve', '--workspace', at('project'), '--run', 'run7', '--leads'])
    expect(Object.keys(serversOf(runFile('claude')))).toEqual(['cosmo', 'docs'])
  })

  it('in Plan mode writes nothing', async () => {
    expect((await own({ permission: 'plan' }))?.args).toEqual(['mcp', 'serve', '--workspace', at('project'), '--run', 'run7', '--access', 'plan'])
    expect((await own())?.args).not.toContain('--access')
    expect(['plan', ' Read-Only', 'Full', 'root'].map(Access.parse)).toEqual(['plan', 'plan', 'full', null])
  })

  it('gives way to one of the user’s with its name', async () => {
    await store.add(run('Cosmo', ['mine']))
    expect(await own()).toBeUndefined()
    expect(serversOf(runFile('claude')).Cosmo).toMatchObject({ command: 'mine' })
  })

  it('is not handed out for a folder of another machine, where its path means nothing', async () => {
    const { id } = MachineStore.user().addSsh('dev@box', null, [])
    const root = path.join(standInBase(), id, 'app')
    write(path.join(root, '.cosmo', 'remote.json'), JSON.stringify({ machine: id, folder: '/srv/app' }))
    await store.add(http('docs'))
    expect(await own({ root })).toBeUndefined()
  })
})

describe('saved headers', () => {
  it('are named by the server’s id: `my-db` and `my_db` never share a variable', async () => {
    await store.add(http('my-db', [['Authorization', 'one']]))
    await store.add(http('my_db', [['Authorization', 'two']]))
    const { env } = await launch('claude_code')
    expect(env.map(([, value]) => value)).toEqual(['one', 'two'])
    expect(new Set(env.map(([name]) => name)).size).toBe(2)
  })

  it('that cannot be read now leave the server out with the reason, this time only', async () => {
    await addFour()
    const locked = vi.spyOn(keychain, 'get').mockRejectedValueOnce(new Error('locked'))
    const delivery = await launch('claude_code')
    locked.mockRestore()
    expect(delivery.skipped).toEqual([expect.stringMatching(/tracker is left out, as the keychain cannot be read: locked/)])
    expect(Object.keys(serversOf(runFile('claude')))).toEqual(['files', 'db', 'docs'])
    expect((await launch('claude_code')).skipped).toEqual([])
  })

  it('that are gone from the keychain are never sent empty', async () => {
    const { tracker } = await addFour()
    await keychain.delete_(`mcp-server:${tracker}`)
    expect((await launch('codex')).skipped).toEqual([expect.stringContaining('no longer in the keychain')])
  })
})

it('files that cannot be written are said, and the agent still starts', async () => {
  await store.add(http('docs'))
  write(at('runs'), 'in the way')
  expect(await launch('claude_code')).toMatchObject({ args: [], files: [], skipped: [expect.stringContaining("starts without Cosmo's servers")] })
})
