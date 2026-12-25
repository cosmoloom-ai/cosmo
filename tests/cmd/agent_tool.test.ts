import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, test } from 'vitest'
import { APP_TOOL } from '../../src/cmd/agent_tool'
import * as bus from '../../src/core/bus'
import type { Access } from '../../src/core/mcp/access'
import { Serve } from '../../src/core/mcp/server'
import { Store } from '../../src/core/store'
import { usePlace } from './run'
import { refuse, useApp } from './stand_in'

const place = usePlace()
const app = useApp(place)
beforeEach(() => {
  process.env.COSMO_WORKSPACE = place.root
  process.env.COSMO_RUN_ID = 'run-1'
})

type Answer = { result: { content: { text: string }[]; isError: boolean } }
/** What an agent gets for a command. */
async function call(command: string, access: Access = 'full'): Promise<{ text: string; error: boolean }> {
  const server = new Serve(place.root, 'run-1', access, { tasks: true, project: true }, [APP_TOOL])
  const { result } = (await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'app', arguments: { command } } })) as Answer
  return { text: result.content[0]!.text, error: result.isError }
}
const good = async (command: string, access?: Access): Promise<string> => {
  const { text, error } = await call(command, access)
  expect(error, text).toBe(false)
  return text
}
const bad = async (command: string, access?: Access): Promise<string> => {
  const { text, error } = await call(command, access)
  expect(error, text).toBe(true)
  return text
}

describe('every command of the app as one tool', () => {
  it('is short, and says on demand what there is and how it is used', async () => {
    expect(JSON.stringify(APP_TOOL.json).length).toBeLessThan(800)
    const list = (await new Serve(place.root, 'run-1', 'full', { tasks: true, project: true }, [APP_TOOL]).handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as { result: object }
    expect(JSON.stringify(list.result).length).toBeLessThan(9000)
    const all = await good('help')
    expect(all.length).toBeLessThan(3500)
    for (const line of ['terminal: list, show, read, send', 'usage', 'diagram: list, show, rm', 'agent: ', 'automation: ', 'computer: ', 'emulator: ', 'linear: ']) expect(all).toContain(line)
    expect(all).not.toMatch(/\bhook\b|completion|report-agent|browser:|subscribe/)
    expect(await good('help terminal')).toContain('wait <id> [--for idle|exit]')
    expect(await good('cosmo worktree create --help')).toContain('usage: cosmo worktree create <branch>')
  })

  it('asks the app what the command would, with words as a shell reads them', async () => {
    app.answers = { 'terminal.send': {}, 'terminal.read': { lines: ['a', 'b'] } }
    expect(await good(`terminal send ws1.term1 'git commit -m "two words"' --enter`)).toBe('Done.')
    expect(await good('cosmo terminal read ws1.term1 --limit 2')).toBe('a\nb')
    expect(app.calls).toEqual([
      ['terminal.send', { id: 'ws1.term1', text: 'git commit -m "two words"', enter: true }], ['terminal.read', { id: 'ws1.term1', limit: 2 }]
    ])
  })

  it('says what is wrong, so that the agent can put it right', async () => {
    app.answers = { 'terminal.show': refuse('not_found', 'terminal ws9.term9 not found') }
    expect(await bad('terminal show ws9.term9')).toContain('terminal ws9.term9 not found')
    expect(await bad('terminal send ws1.term1')).toContain('usage: cosmo terminal send <id> <text> [--enter]')
    expect(await bad('frobnicate')).toContain('unknown command `frobnicate`')
    expect(await bad('browser click e1')).toContain('a tool of its own')
    for (const line of ['hook claude', 'mcp serve', 'mcp run x', 'events subscribe', 'completion zsh', 'linear connect', 'ollama run x']) expect(await bad(line), line).toContain('for a shell')
  })

  it('leaves the middle of a very long answer out', async () => {
    app.answers = { 'terminal.read': { lines: [`first ${'x'.repeat(40_000)} last`] } }
    const text = await good('terminal read ws1.term1')
    expect(text.length).toBeLessThan(20_200)
    expect([text.startsWith('first'), text.endsWith('last'), text.includes('characters are left out')]).toEqual([true, true, true])
  })

  it('never waits longer than an agent does', async () => {
    app.answers = { 'pane.wait': { line: 'ready' }, 'agent.start': {}, 'computer.wait': {} }
    for (const line of ['pane wait-output t --match ready', 'pane wait-output t --match ready --timeout 900000', 'pane wait-output t --match ready --timeout 500', 'agent start fix --kind codex']) await good(line)
    expect(app.calls.map(([, params]) => (params as { timeout_ms: number | null }).timeout_ms)).toEqual([50_000, 50_000, 500, null])
    app.answers = { 'pane.wait': refuse('timeout', 'timed out waiting for output') }
    expect(await good('pane wait-output t --match ready')).toContain('Not yet, after 50 seconds. Call this again')
    // The time it was given itself is an answer as from the command.
    expect(await bad('pane wait-output t --match ready --timeout 500')).toContain('timed out')
  })

  it('a message for the agent is not lost when it stopped waiting', async () => {
    const [stop, store] = [new AbortController(), new Store(place.root)]
    const session = { access: 'full', run: 'run-1', root: place.root } as never
    const waiting = APP_TOOL.call({ command: 'wait' }, session, stop.signal)
    waiting.catch(() => {})
    await new Promise((done) => setTimeout(done, 50))
    stop.abort()
    const message = { ...bus.Envelope.new_('send', 'user', 'Use Postgres'), to: 'run-1' }
    bus.deliver(store, 'run-1', message)
    await waiting.catch(() => {})
    expect(await good('inbox')).toContain('Use Postgres')
  })
})

describe('a session that only plans', () => {
  /** What it may do: whoever adds a command that changes something finds it closed. */
  const OPEN = [
    'ask', 'wait', 'inbox', 'guide', 'terminal list', 'terminal show', 'terminal read', 'terminal wait', 'agent installed', 'agent list', 'agent show', 'agent read', 'agent wait', 'task list', 'task read',
    'worktree list', 'repo list', 'repo show', 'ports', 'doctor', 'diagram list', 'diagram show', 'screen list', 'contract list', 'machine list', 'machine status', 'machine hosts', 'machine wsl',
    'machine ports', 'mcp list', 'search', 'usage', 'database', 'config path', 'config defaults', 'config check', 'keys path', 'api snapshot', 'workspace list', 'workspace get', 'tab list', 'tab get', 'pane list',
    'pane current', 'pane get', 'pane layout', 'pane edges', 'pane geometry', 'pane neighbor', 'pane read', 'pane wait-output', 'agent get', 'agent explain', 'agent manifests', 'integration status',
    'layout export', 'session snapshot', 'app status', 'app ls', 'app commands', 'automation list', 'automation show', 'automation history', 'worktree current', 'workspace cleanup preview',
    'workspace cleanup report', 'sparse list', 'sparse show', 'computer permissions', 'computer capabilities', 'computer list-apps', 'computer list-windows', 'computer get-app-state', 'computer wait',
    'emulator list', 'emulator screenshot', 'linear list', 'linear search', 'linear issue', 'linear team list', 'linear team states', 'linear team members', 'linear branch', 'help', 'version'
  ]

  test('may look, and change nothing', async () => {
    const lines = (await good('help', 'plan')).split('\n').slice(1, -1)
    const names = lines.flatMap((line, i) => line.replace(/^[\w-]+: /, '').split(', ').map((name) => (i === 0 ? name : `${line.split(':')[0]} ${name}`)))
    expect(names.toSorted()).toEqual(OPEN.toSorted())
  })

  it('is told so, also about other machines', async () => {
    for (const line of ['terminal send t hi', 'worktree create x', 'app do file.open', 'app shot', 'config reload', 'mcp add x y']) expect(await bad(line, 'plan'), line).toContain('this session only plans')
    expect(await bad('--machine box terminal send t hi', 'plan')).toContain('this session only plans')
    const all = await good('help', 'plan')
    expect(all).toContain('terminal: list, show, read, wait\n')
    expect(all).not.toContain('emulator: list, attach')
  })
})

describe('what the window shows, by command', () => {
  it('diagrams, screens and contracts: listed, shown, removed', async () => {
    const write = (file: string, text: string): void => {
      fs.mkdirSync(path.dirname(path.join(place.root, file)), { recursive: true })
      fs.writeFileSync(path.join(place.root, file), text)
    }
    write('.cosmo/diagrams/shop.json', JSON.stringify({ version: 1, kind: 'flowchart', title: 'Shop', nodes: [{ id: 'a', type: 'process', label: 'Pay' }, { id: 'b', type: 'process', label: 'Ship' }], edges: [{ id: 'e', source: 'a', target: 'b' }] }))
    write('contracts/orders.yaml', 'openapi: 3.1.0\ninfo: { title: Orders, version: "1" }\npaths: {}\n')
    expect(await good('diagram list')).toBe('.cosmo/diagrams/shop.json  flowchart  Shop')
    expect(await good('diagram show .cosmo/diagrams/shop.json')).toMatch(/Pay[\s\S]*Ship/)
    expect(JSON.parse(await good('diagram show .cosmo/diagrams/shop.json --json'))).toMatchObject({ title: 'Shop' })
    expect(await good('contract list')).toBe('contracts/orders.yaml  openapi')
    expect(await bad('diagram rm ../../etc/passwd')).toContain('no diagram')
    expect(await good('diagram rm .cosmo/diagrams/shop.json')).toBe('Done.')
    expect(await good('diagram list')).toBe('No diagrams.')
    expect([await good('screen list'), await bad('screen rm login')]).toEqual(['No screens.', expect.stringContaining('no screen `login`')])
  })

  it('what the agents used, a page put before the user, a session ended', async () => {
    expect(await good('usage --days 1')).toContain('Last 1 days: 0 tokens')
    expect(await good('usage --project')).toContain('Last 7 days in this project: 0 tokens')
    expect(await good('database')).toMatch(/^sessions\.db .*bytes\n {2}entries +0 rows\n {2}sessions +0 rows\n {2}usage +0 rows$/)
    expect(await good('database usage --find opus')).toBe('agent\tconversation\tturn\tday\tmodel\tinput\toutput\tcache_read\tcache_write\tcost\n0 of 0 rows')
    expect(await bad('database notes')).toContain('no table notes')
    expect(JSON.parse(await good('usage --json'))).toMatchObject({ days: [], models: [], total: { tokens: 0 } })
    app.answers = { 'page.show': {}, 'agent.stop': {} }
    expect([await good('app show diagrams .cosmo/diagrams/shop.json'), await good('app show board'), await good('agent stop r-1')]).toEqual(['On screen now: diagrams .cosmo/diagrams/shop.json', 'On screen now: board', 'Done.'])
    expect(app.calls).toEqual([
      ['page.show', { page: 'diagrams', item: '.cosmo/diagrams/shop.json' }], ['page.show', { page: 'board', item: null }], ['agent.stop', { id: 'r-1' }]
    ])
  })
})
