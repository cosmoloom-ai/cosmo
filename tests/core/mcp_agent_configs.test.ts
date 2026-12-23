import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { McpStore, vault, Workspaces } from '../../src/core/mcp'
import { copy, discover, type Discovered, Homes, moveTo, repoServers, userLocations } from '../../src/core/mcp/agent_configs'
import { useTemp } from './util/temp'

const { at, home, write, read } = useTemp()
const unix = process.platform !== 'win32'

const CLAUDE = `{
  "numStartups": 3,
  "mcpServers": {
    "linear": {"type": "http", "url": "https://mcp.linear.app/mcp"},
    "fs": {"type": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem"], "env": {"TOKEN": "s3cret"}},
    "vars": {"command": "x", "env": {"T": "\${TOKEN}"}},
    "sse": {"type": "sse", "url": "https://x.example/sse"}
  },
  "projects": {
    "/work/shop": {"mcpServers": {"db": {"command": "pg-mcp"}}, "disabledMcpServers": ["db"]}
  }
}
`
const CODEX = `# my codex config
model = "gpt-5.5"

[mcp_servers.linear]
url = "https://mcp.linear.app/mcp"

[mcp_servers.docs]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
env = { KEY = "v" }
`

let store: McpStore
beforeEach(() => {
  store = McpStore.at(at('config'))
})
const claude = () => home('.claude.json')
const codex = () => home('.codex', 'config.toml')
const homes = (env: Homes['env'] = {}): Homes => ({ home: home(), env })
const rows = (h = homes()) => discover(h, store)
const row = async (name: string, h = homes()): Promise<Discovered> => (await rows(h)).find((r) => r.name === name)!

describe('what is in the agents’ own files', () => {
  it('is read from each, with what is off there', async () => {
    write(claude(), CLAUDE)
    write(codex(), CODEX)
    write(home('.gemini', 'settings.json'), '{"mcpServers": {"sse": {"url": "https://g.example/sse"}, "web": {"httpUrl": "https://g.example/mcp"}}}')
    const found = (await rows()).flatMap((r) => r.found)
    expect(found.map((f) => [f.location.agent, f.entry.config_name])).toEqual([['claude_code', 'linear'], ['codex', 'linear'], ['claude_code', 'fs'], ['claude_code', 'db'], ['codex', 'docs'], ['gemini', 'web']])
    expect(found[3]).toMatchObject({ entry: { disabled: true }, project_path: '/work/shop', key_path: ['projects', '/work/shop', 'mcpServers', 'db'] })
    expect([found[2], found[4]].map((f) => f?.entry.draft.kind)).toMatchObject([{ env: [['TOKEN', 's3cret']] }, { env: [['KEY', 'v']] }])
  })

  it('is one row per server; an agent that does not get Cosmo’s list keeps its own', async () => {
    write(claude(), CLAUDE)
    write(codex(), CODEX)
    write(home('.gemini', 'settings.json'), '{"mcpServers": {"web": {"httpUrl": "https://g.example/mcp"}}}')
    expect(await row('linear')).toMatchObject({ agents: ['claude_code', 'codex'], removes_from: ['claude_code', 'codex'], files: [claude(), codex()] })
    expect(await row('web')).toMatchObject({ agents: ['gemini'], removes_from: [] })
  })

  it('a file that does not parse hides no other', async () => {
    write(claude(), '{ broken')
    write(codex(), CODEX)
    expect((await rows()).map((r) => r.name)).toEqual(['linear', 'docs'])
  })

  it('is found where the agents’ variables say', () => {
    const fileOf = (agent: string, env = {}) => userLocations(homes(env)).filter((l) => l.agent === agent).map((l) => l.path)
    expect(fileOf('claude_code')).toEqual([claude()])
    write(home('.claude', '.config.json'), '{}')
    expect(fileOf('claude_code')).toEqual([home('.claude', '.config.json')])
    expect(fileOf('claude_code', { CLAUDE_CONFIG_DIR: '/elsewhere' })).toEqual([path.join('/elsewhere', '.claude.json')])
    const same = home('.config', 'opencode', 'opencode.json')
    expect(fileOf('opencode', { OPENCODE_CONFIG: same })).toEqual([same])
  })

  it('a moved home is not left by a variable of the real one', () => {
    const before = process.env.CODEX_HOME
    process.env.CODEX_HOME = '/real/codex'
    try {
      expect(userLocations(Homes.user()).find((l) => l.agent === 'codex')?.path).toBe(codex())
    } finally {
      if (before === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = before
    }
  })

  it('a repository’s own are listed apart', async () => {
    write(at('repo', '.mcp.json'), '{"mcpServers": {"playwright": {"command": "npx", "args": ["@playwright/mcp@latest"]}}}')
    expect(await repoServers(at('repo'))).toMatchObject([{ detail: 'npx @playwright/mcp@latest', found: [{ location: { project: true } }] }])
  })
})

describe('Copy', () => {
  it('writes nothing in the agents’ files, and keeps values, switches and folders', async () => {
    write(claude(), CLAUDE)
    const saved = await copy(store, await row('fs'))
    expect(read(store.file())).not.toContain('s3cret')
    expect((await vault.get(saved.id)).env).toEqual({ TOKEN: 's3cret' })
    expect(await copy(store, await row('db'))).toMatchObject({ workspaces: Workspaces.only(['/work/shop']), agents_off: ['claude_code'] })
    expect(read(claude())).toBe(CLAUDE)
    expect(fs.existsSync(`${claude()}.bak`)).toBe(false)
  })

  it('of one the list has gives that one; it is not offered again', async () => {
    write(claude(), CLAUDE)
    const linear = await row('linear')
    const { id } = await copy(store, linear)
    expect((await copy(store, linear)).id).toBe(id)
    expect((await rows()).map((r) => r.name)).not.toContain('linear')
  })
})

describe('Move', () => {
  const move = async (name: string) => moveTo(store, await row(name))

  it('takes it out of every agent that gets Cosmo’s list, and nothing else; the files are backed up', async () => {
    write(claude(), CLAUDE)
    write(codex(), CODEX)
    const [server, edited] = await move('linear')
    expect([server.name, edited]).toEqual(['linear', [claude(), codex()]])
    expect(read(claude())).toBe(CLAUDE.replace('"linear": {"type": "http", "url": "https://mcp.linear.app/mcp"},\n    ', ''))
    expect(read(codex())).toBe(CODEX.replace('[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\n\n', ''))
    expect([read(`${claude()}.bak`), read(`${codex()}.bak`)]).toEqual([CLAUDE, CODEX])
  })

  it.runIf(unix)('keeps a linked file a link, with its permissions', async () => {
    const real = write(at('dotfiles', 'claude.json'), CLAUDE)
    fs.chmodSync(real, 0o600)
    fs.mkdirSync(home(), { recursive: true })
    fs.symlinkSync(real, claude())
    await move('linear')
    expect(fs.readlinkSync(claude())).toBe(real)
    expect(JSON.parse(read(real)).mcpServers).not.toHaveProperty('linear')
    expect(fs.statSync(real).mode & 0o777).toBe(0o600)
    // The backup is beside the name the user knows, as private as the file.
    expect([read(`${claude()}.bak`), fs.statSync(`${claude()}.bak`).mode & 0o777]).toEqual([CLAUDE, 0o600])
    expect(fs.readdirSync(at('dotfiles'))).toEqual(['claude.json'])
  })

  it('of one that changed since it was shown leaves that file alone, and still does the others', async () => {
    write(claude(), CLAUDE)
    write(codex(), CODEX)
    const linear = await row('linear')
    const now = CLAUDE.replace('"https://mcp.linear.app/mcp"', '"https://mcp.linear.app/mcp", "headers": {"A": "b"}')
    write(claude(), now)
    await expect(moveTo(store, linear)).rejects.toThrow(`${claude()} keeps its copy`)
    expect(read(claude())).toBe(now)
    expect(fs.existsSync(`${claude()}.bak`)).toBe(false)
    expect(read(codex())).not.toContain('linear')
    expect(store.get('linear')).not.toBeNull()
  })

  it('never writes over a file that is not UTF-8 text', async () => {
    write(claude(), CLAUDE)
    const linear = await row('linear')
    // A letter of an older encoding, in a value that has nothing to do with the server.
    const bytes = Buffer.from(CLAUDE.replace('"numStartups": 3', '"name": "\xe9"'), 'latin1')
    fs.writeFileSync(claude(), bytes)
    await expect(moveTo(store, linear)).rejects.toThrow('keeps its copy')
    expect(fs.readFileSync(claude())).toEqual(bytes)
  })

  it('leaves a repository’s own files alone', async () => {
    const file = write(at('repo', '.mcp.json'), '{"mcpServers": {"web": {"url": "https://w.example"}}}')
    const before = read(file)
    expect((await moveTo(store, (await repoServers(at('repo')))[0]!))[1]).toEqual([])
    expect(read(file)).toBe(before)
  })
})
