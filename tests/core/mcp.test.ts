import fs from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as mcp from '../../src/core/mcp'
import * as catalog from '../../src/core/mcp/catalog'
import { readEntry, type Spelling } from '../../src/core/mcp/entries'
import { jsonWithout } from '../../src/core/mcp/json_cut'
import { nameFromCommand, nameFromUrl } from '../../src/core/mcp/names'
import { parse } from '../../src/core/mcp/paste'
import { AgentKind } from '../../src/core/providers'
import * as keychain from '../../src/core/util/keychain'
import { useTemp } from './util/temp'

const { cleanName, Draft, McpServer, McpStore, mergeKey, vault, Workspaces } = mcp
const { at, write, read } = useTemp()

const command = (name: string, line: string[], env: mcp.Pair[] = []): mcp.Draft => ({ name, kind: { kind: 'command', command: line[0]!, args: line.slice(1), env } })
const http = (name: string, url: string, headers: mcp.Pair[] = []): mcp.Draft => ({ name, kind: { kind: 'http', url, headers } })

describe('names', () => {
  it('are what every agent takes as a key', () => {
    for (const good of ['github', 'my_server-2', '9x', 'a'.repeat(64)]) expect(mcp.validName(good), good).toBe(true)
    for (const bad of ['-x', 'my.server', '', 'a'.repeat(65), 'a b', 'é']) expect(mcp.validName(bad), bad).toBe(false)
  })

  it('others are cleaned', () => {
    expect(['My Server.v2', '@scope/pkg', '__x__', '...'].map(cleanName)).toEqual(['My-Server-v2', 'scope-pkg', 'x__', ''])
    // A dash at the cut goes.
    expect(cleanName('abc '.repeat(20))).toHaveLength(63)
    expect(mcp.validName(cleanName('ab '.repeat(40)))).toBe(true)
  })
})

describe('the workspaces a server is on in', () => {
  it('follow a default with exceptions, and turning the default keeps every known one as it was', () => {
    const allButA = Workspaces.with(Workspaces.default(), 'a', false)
    expect([null, 'a', 'b'].map((key) => Workspaces.isOn(allButA, key))).toEqual([true, false, true])
    const onlyB = Workspaces.withLater(allButA, false, ['a', 'b', 'b'])
    expect(onlyB).toEqual(Workspaces.only(['b']))
    expect([null, 'b', 'c'].map((key) => Workspaces.isOn(onlyB, key))).toEqual([false, true, false])
    expect(Workspaces.with(onlyB, 'b', false)).toEqual(Workspaces.only([]))
    expect(Workspaces.isAll(Workspaces.with(allButA, 'a', true))).toBe(true)
  })

  it('are read in the earlier shape too; in one Cosmo does not know it is on nowhere', () => {
    expect(Workspaces.from({ later: false, on: ['x'], off: [] })).toEqual(Workspaces.only(['x']))
    expect(Workspaces.from({ later: true, on: [], off: ['x', 'x'] })).toEqual({ default_on: true, except: ['x'] })
    expect(Workspaces.isAll(Workspaces.from(undefined))).toBe(true)
    for (const odd of [{ mystery: true }, {}, 'all', { later: 'yes' }, { default_on: true, except: [1] }, null]) {
      expect(Workspaces.isOn(Workspaces.from(odd), null), JSON.stringify(odd)).toBe(false)
    }
  })

  it('are known by their folder', () => {
    expect(['/w/x/', '/w/x', '/'].map(mcp.workspaceKey)).toEqual(['/w/x', '/w/x', '/'])
  })
})

describe('the list', () => {
  let store: mcp.McpStore
  beforeEach(() => {
    store = McpStore.at(at('config'))
  })
  const pg = (value: string, name = 'pg') => command(name, ['npx', '-y', 'server-postgres'], [['PGPASSWORD', value]])

  it('keeps only the names of secret values; the values are in the keychain and leave with the server', async () => {
    const { id } = await store.add(pg('hunter2'))
    const file = read(store.file())
    expect(file).toContain('PGPASSWORD')
    expect(file).not.toContain('hunter2')
    expect((await vault.get(id)).env).toEqual({ PGPASSWORD: 'hunter2' })
    expect(store.get('PG')?.id).toBe(id)
    await store.remove(id)
    expect(store.list()).toEqual([])
    expect(await keychain.get(`mcp-server:${id}`)).toBeNull()
  })

  it('an edit that leaves a value empty keeps the saved one', async () => {
    const { id } = await store.add(pg('hunter2'))
    store.setAgent(id, 'codex', false)
    expect(await store.update(id, pg('', 'postgres'))).toMatchObject({ id, name: 'postgres', agents_off: ['codex'] })
    expect((await vault.get(id)).env).toEqual({ PGPASSWORD: 'hunter2' })
    await store.update(id, command('postgres', ['npx']))
    expect(await keychain.get(`mcp-server:${id}`)).toBeNull()
  })

  it('names are unique in any case, and a refused edit leaves the saved values', async () => {
    const { id } = await store.add(pg('hunter2'))
    await store.add(http('web', 'https://x.example/mcp'))
    await expect(store.add(http('PG', 'https://x.example/mcp'))).rejects.toThrow('already a server named PG')
    await expect(store.update(id, pg('other', 'Web'))).rejects.toThrow('already')
    expect((await vault.get(id)).env).toEqual({ PGPASSWORD: 'hunter2' })
    expect([store.freeName('pg'), store.freeName('new')]).toEqual(['pg-2', 'new'])
    const long = 'x'.repeat(64)
    await store.add(http(long, 'https://x.example'))
    expect(store.freeName(long)).toBe(`${'x'.repeat(62)}-2`)
  })

  it('a keychain that cannot be read fails the edit and wipes nothing', async () => {
    const { id } = await store.add(pg('hunter2'))
    const locked = vi.spyOn(keychain, 'get').mockRejectedValue(new Error('locked'))
    try {
      await expect(store.update(id, pg('', 'renamed'))).rejects.toThrow('locked')
    } finally {
      locked.mockRestore()
    }
    expect(store.get(id)?.name).toBe('pg')
    expect((await vault.get(id)).env).toEqual({ PGPASSWORD: 'hunter2' })
  })

  it('goes to the agents and workspaces it is on for', async () => {
    const { id } = await store.add(http('web', 'https://x.example/mcp'))
    const launched = (agent: string, root: string | null) => store.forLaunch(agent, root).length
    store.setAgent(id, 'codex', false)
    expect([launched('claude_code', '/work/shop'), launched('codex', '/work/shop')]).toEqual([1, 0])
    store.setWorkspace(id, mcp.workspaceKey('/work/shop/'), false)
    expect([launched('claude_code', '/work/shop'), launched('claude_code', '/work/other'), launched('claude_code', null)]).toEqual([0, 1, 1])
    store.setLater(id, false, ['/work/other'])
    expect([launched('claude_code', '/work/other'), launched('claude_code', '/work/third')]).toEqual([1, 0])
    store.setAllAgents(id, false)
    expect(launched('opencode', '/work/other')).toBe(0)
  })

  it('off for all is off for the agents that come later too, and one can be switched on again', async () => {
    const { id } = await store.add(http('web', 'https://x.example/mcp'))
    const on = (): string[] => ['claude_code', 'cursor', 'own:later'].filter((agent) => store.forLaunch(agent, null).some((s) => s.id === id))
    store.setAllAgents(id, false)
    expect(on()).toEqual([])
    store.setAgent(id, 'cursor', true)
    await store.update(id, http('renamed', 'https://x.example/mcp'))
    expect(on()).toEqual(['cursor'])
    // As an earlier version reads it: on for none of the five it knew.
    expect(JSON.parse(read(store.file())).servers.at(-1)).toMatchObject({ agents_only: ['cursor'], agents_off: ['claude_code', 'codex', 'opencode', 'copilot', 'amp'] })
    store.setAllAgents(id, true)
    expect(on()).toHaveLength(3)
    for (const agent of mcp.AGENT_KEYS) store.setAgent(id, agent, false)
    expect(on()).toEqual(['cursor', 'own:later'])
  })

  it('what an earlier version wrote as off for all is that', () => {
    write(store.file(), JSON.stringify({ servers: [{ id: 'm', name: 'x', transport: 'http', url: 'https://x', agents_off: [...mcp.AGENT_KEYS] }] }))
    expect(store.forLaunch('cursor', null)).toEqual([])
  })

  it('what a newer Cosmo wrote is kept, and hides nothing', async () => {
    const newer = { id: 'n', name: 'socket', transport: 'websocket', url: 'wss://x' }
    write(store.file(), JSON.stringify({ version: 9, servers: [newer, { id: 'm', name: 'x', transport: 'http', url: 'https://x', icon: 'star' }] }))
    expect(store.list().map((s) => s.id)).toEqual(['m'])
    store.setAgent('m', 'codex', false)
    await store.remove((await store.add(http('y', 'https://y'))).id)
    expect(JSON.parse(read(store.file()))).toMatchObject({ version: 9, servers: [newer, { id: 'm', icon: 'star', agents_off: ['codex'] }] })
  })

  it('a file that is broken is kept beside the new one', async () => {
    write(store.file(), '{ broken')
    await store.add(pg('hunter2'))
    expect(store.list().map((s) => s.name)).toEqual(['pg'])
    const kept = fs.readdirSync(at('config')).filter((name) => name !== 'mcp-servers.json' && name.startsWith('mcp-servers'))
    expect(kept.map((name) => read(at('config', name)))).toContain('{ broken')
  })

  it.each<[string, mcp.Draft]>([
    ["can't be a server name", http('a b', 'https://x')],
    ['starts with https', http('web', 'ftp://x')],
    ['needs the command', command('x', [' '])],
    ['environment variable name', command('x', ['x'], [['A=B', '1']])],
    ['header name', http('x', 'https://x', [['A b', '1']])],
    ['line break', http('x', 'https://x', [['A', 'one\ntwo']])],
    ['NUL', command('x', ['x'], [['A', '\0']])],
  ])('refuses a server where it %s', async (why, draft) => {
    await expect(store.add(draft)).rejects.toThrow(why)
    expect(fs.existsSync(store.file())).toBe(false)
  })
})

describe('agents', () => {
  it('and their variants follow one switch; one that takes no servers has none', () => {
    const key = (id: string) => mcp.agentKey(AgentKind.fromId(id)!)
    expect(['claude_code', 'claude_agent_teams', 'opencode2', 'kimi', 'aider'].map(key)).toEqual(['claude_code', 'claude_code', 'opencode', 'kimi', null])
  })

  it('that Cosmo is connected to all have a switch of their own, once', () => {
    const all = mcp.agents()
    expect(all.slice(0, mcp.AGENT_KEYS.length)).toEqual([...mcp.AGENT_KEYS])
    expect(new Set(all).size).toBe(all.length)
    for (const kind of AgentKind.all()) expect(mcp.agentKey(kind) !== null, kind).toBe(all.includes(kind) || ['claude_agent_teams', 'opencode2'].includes(kind))
    expect(all).toEqual(expect.arrayContaining(['kimi', 'goose', 'qoder']))
  })
})

describe('definitions', () => {
  it('are shown as they would be typed, and compared by what they start', () => {
    expect(Draft.detail(command('x', ['my tool', 'a b', 'c']))).toBe('"my tool" "a b" c')
    const key = (d: mcp.Draft) => mergeKey(Draft.endpoint(d))
    expect(key(http('x', 'https://a/mcp/'))).toBe(key(http('y', ' https://a/mcp')))
    expect(key(command('x', ['a', 'b c']))).not.toBe(key(command('x', ['a', 'b', 'c'])))
  })

  it('a missing command is seen without starting it', () => {
    const server = McpServer.from({ id: 'a', name: 'a', transport: 'command', command: 'no-such-program-here' })!
    expect(McpServer.problem(server)).toBe('command_not_found')
    expect(McpServer.problem({ ...server, command: process.execPath } as mcp.McpServer)).toBeNull()
  })
})

describe('the catalogue', () => {
  it('lists usable https servers, each section with some', () => {
    const ids = catalog.CATALOG.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const entry of catalog.CATALOG) {
      expect(() => Draft.validate(catalog.Entry.draft(entry))).not.toThrow()
      expect(entry.url).toMatch(/^https:/)
      expect(entry.browser_sign_in && entry.token_header !== null, entry.id).toBe(false)
    }
    expect(new Set(catalog.CATALOG.map((e) => e.category))).toEqual(new Set(catalog.Category.ALL))
    expect(catalog.Entry.draft(catalog.CATALOG[0]!)).toEqual(http('github', 'https://api.githubcopilot.com/mcp/', [['Authorization', 'Bearer ']]))
  })

  it('knows its servers by URL, and their names', () => {
    expect(['https://mcp.linear.app/mcp/', 'https://api.githubcopilot.com/mcp', 'https://elsewhere.example/mcp'].map((url) => catalog.entryFor(url)?.id)).toEqual(['linear', 'github', undefined])
    expect(['linear', 'my-tool_x', ''].map(catalog.title)).toEqual(['Linear', 'My tool x', ''])
  })
})

describe('names from what a server is', () => {
  it('from a URL', () => {
    const urls = ['https://mcp.linear.app/mcp', 'https://mcp.example.com/mcp', 'http://localhost:3333/mcp', 'http://127.0.0.1:3333/mcp', 'https://user@tools.acme.dev']
    expect(urls.map(nameFromUrl)).toEqual(['linear', 'example', 'localhost', 'server', 'acme'])
  })

  it.each([
    ['fetch', 'uvx mcp-server-fetch'],
    ['context7', 'npx -y @upstash/context7-mcp@latest'],
    ['airtable', 'pnpm dlx airtable-mcp-server'],
    ['github', 'docker run -i --rm -e GITHUB_TOKEN ghcr.io/github/github-mcp-server:main'],
    ['weather', 'python3 /opt/tools/weather_mcp.py'],
    ['notes', 'C:\\tools\\notes-server.exe'],
    ['npx', 'npx'],
    ['server', '!!!'],
  ])('%s from `%s`', (name, line) => {
    const [program, ...args] = line.split(' ')
    expect(nameFromCommand(program!, args)).toBe(name)
  })
})

describe('an entry of a config file', () => {
  const kind = (spelling: Spelling, raw: object) => readEntry('x', raw, spelling)?.draft.kind ?? null
  const HTTP = (url: string, headers: mcp.Pair[] = []) => ({ kind: 'http', url, headers })
  const RUN = (line: string, env: mcp.Pair[] = []) => command('', line.split(' '), env).kind

  it.each<[string, Spelling, object, object]>([
    ['a command', 'mcp_servers', { command: 'npx', args: ['a'], env: { K: 'v' } }, RUN('npx a', [['K', 'v']])],
    ['Copilot’s spelling', 'mcp_servers', { type: 'local', command: 'npx', tools: ['*'] }, RUN('npx')],
    ['Windsurf’s spelling', 'mcp_servers', { serverUrl: 'https://w/mcp' }, HTTP('https://w/mcp')],
    ['Cline’s spelling', 'pasted', { type: 'streamableHttp', url: 'https://c/mcp' }, HTTP('https://c/mcp')],
    ['Gemini’s spelling', 'gemini', { httpUrl: 'https://g/mcp' }, HTTP('https://g/mcp')],
    ['OpenCode’s spelling', 'open_code', { type: 'local', command: ['bun', 'x.ts'], environment: { A: '1' } }, RUN('bun x.ts', [['A', '1']])],
    ['Codex’s spelling', 'codex_toml', { url: 'https://c', http_headers: { A: 'b' } }, HTTP('https://c', [['A', 'b']])],
  ])('is read in %s', (_, spelling, raw, expected) => {
    expect(kind(spelling, raw)).toEqual(expected)
  })

  it.each<[string, Spelling, object]>([
    ['has a filter of tools', 'mcp_servers', { command: 'npx', tools: ['read'] }],
    ['is an SSE server', 'mcp_servers', { type: 'sse', url: 'https://x' }],
    ['is an SSE server of Gemini', 'gemini', { url: 'https://g/sse' }],
    ['is an SSE server of Cline', 'pasted', { url: 'https://c/sse', autoApprove: [] }],
    ['has a key Cosmo does not know', 'mcp_servers', { url: 'https://x', oauth: { clientId: 'a' } }],
    ['has arguments that are no text', 'mcp_servers', { command: 'x', args: [1] }],
    ['has a value filled in at the start', 'mcp_servers', { command: 'x', env: { T: '${TOKEN}' } }],
    ['has one of Gemini’s', 'gemini', { command: 'x', env: { K: '$HOME' } }],
    ['has one of OpenCode’s', 'open_code', { type: 'remote', url: 'https://o', headers: { A: '{env:T}' } }],
  ])('is left out when it %s', (_, spelling, raw) => {
    expect(kind(spelling, raw)).toBeNull()
  })

  it('says when it is off, under a name Cosmo can use', () => {
    expect(readEntry('Bad Name!', { command: 'x', enabled: false }, 'mcp_servers')).toMatchObject({ config_name: 'Bad Name!', disabled: true, draft: { name: 'Bad-Name' } })
  })
})

describe('what is pasted', () => {
  it('a URL or a command line', () => {
    expect(parse(' https://mcp.linear.app/mcp ')).toEqual([http('linear', 'https://mcp.linear.app/mcp')])
    expect(parse('PGHOST=db PGPORT=5433 npx -y @modelcontextprotocol/server-postgres postgresql://localhost/app')).toEqual([
      command('postgres', ['npx', '-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost/app'], [['PGHOST', 'db'], ['PGPORT', '5433']]),
    ])
    expect(() => parse('ONLY=vars')).toThrow('no command')
    expect(() => parse('  ')).toThrow('paste a server')
  })

  it('a block of JSON, as other tools keep them', () => {
    const block = {
      files: { command: 'npx', args: ['-y', 'x'], env: { LOG: '1' } },
      remote: { type: 'http', url: 'https://x.example/mcp', headers: { Authorization: 'Bearer t' } },
      legacy: { type: 'sse', url: 'https://y.example/sse' },
    }
    expect(parse(JSON.stringify({ mcpServers: block }))).toEqual([command('files', ['npx', '-y', 'x'], [['LOG', '1']]), http('remote', 'https://x.example/mcp', [['Authorization', 'Bearer t']])])
    expect(parse('{"servers": {"gh": {"url": "https://api.githubcopilot.com/mcp/"}}}')[0]?.name).toBe('gh')
    expect(parse('{"command": "uvx", "args": ["mcp-server-git"]}')[0]?.name).toBe('git')
    expect(parse('{"a": {"command": "x"}, "b": {"url": "https://b.example/mcp"}}')).toHaveLength(2)
    expect(() => parse('{"mcpServers": {"vault": {"command": "x", "env": {"T": "${TOKEN}"}}}}')).toThrow('vault')
    expect(() => parse('{"mcpServers": {}}')).toThrow('no servers')
    expect(() => parse('{ not json')).toThrow('not valid JSON')
  })

  it('the agents’ own add commands, any number of them', () => {
    const lines = [
      '# from the docs',
      'claude mcp add --transport http sentry https://mcp.sentry.dev/mcp',
      'claude mcp add -e API_KEY=abc -s user airtable -- npx -y airtable-mcp-server',
      'claude mcp add --transport=http gh https://api.githubcopilot.com/mcp/ --header "Authorization: Bearer xyz"',
      'claude mcp add tool node server.js --port 3',
      'claude mcp add split \\',
      '  -- npx -y pkg',
      'codex mcp add ctx --env K=V -- npx -y @upstash/context7-mcp',
      'codex mcp add lin --url https://mcp.linear.app/mcp --bearer-token-env-var LINEAR',
      `claude mcp add-json --scope user weather '{"type":"http","url":"https://w.example/mcp"}'`,
    ]
    expect(parse(lines.join('\n'))).toEqual([
      http('sentry', 'https://mcp.sentry.dev/mcp'),
      command('airtable', ['npx', '-y', 'airtable-mcp-server'], [['API_KEY', 'abc']]),
      http('gh', 'https://api.githubcopilot.com/mcp/', [['Authorization', 'Bearer xyz']]),
      command('tool', ['node', 'server.js', '--port', '3']),
      command('split', ['npx', '-y', 'pkg']),
      command('ctx', ['npx', '-y', '@upstash/context7-mcp'], [['K', 'V']]),
      http('lin', 'https://mcp.linear.app/mcp'),
      http('weather', 'https://w.example/mcp'),
    ])
  })

  it.each([
    ['SSE', 'claude mcp add -t sse s https://x/sse'],
    ['names no server', 'claude mcp add'],
    ['NAME=value', 'claude mcp add -e NOEQUALS s cmd'],
    ['needs a value', 'claude mcp add x --header'],
    ['command is missing', 'codex mcp add only-a-name'],
  ])('says why it cannot be taken: %s', (why, line) => {
    expect(() => parse(line)).toThrow(why)
  })
})

describe('cutting an entry out of JSON', () => {
  const cut = (text: string, ...keys: string[]) => jsonWithout(text, keys)

  it('leaves everything else as it was, to the letter', () => {
    const text = '{\n  "z": 1.0e3,\n  "s": {\n    "a": {"x": "},{\\""},\n    "b": [1, 2],\n    "c": null\n  },\n  "a": "\\u0041"\n}\n'
    expect(cut(text, 's', 'a')).toBe(text.replace('"a": {"x": "},{\\""},\n    ', ''))
    expect(cut(text, 's', 'b')).toBe(text.replace('"b": [1, 2],\n    ', ''))
    expect(cut(text, 's', 'c')).toBe(text.replace(',\n    "c": null', ''))
    expect(cut('{"s": { "only": 1 }}', 's', 'only')).toBe('{"s": {}}')
  })

  it('takes a name given twice out twice, and finds nothing where nothing is', () => {
    expect(cut('{"a": 1, "b": 2, "a": 3}', 'a')).toBe('{"b": 2}')
    expect([cut('{"a": {}}', 'a', 'b'), cut('{"a": 1}', 'a', 'b'), cut('[]', 'a')]).toEqual([null, null, null])
  })
})
