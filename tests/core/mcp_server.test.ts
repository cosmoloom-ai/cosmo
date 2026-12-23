import fs from 'node:fs'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as bus from '../../src/core/bus'
import { MethodError, Server } from '../../src/core/control'
import { Access, Serve } from '../../src/core/mcp/server'
import * as missions from '../../src/core/missions'
import * as screens from '../../src/core/screens'
import { Store } from '../../src/core/store'
import { useTemp } from './util/temp'

const { at, write } = useTemp()

let store: Store
let server: Serve
const root = () => at('project')
beforeEach(() => {
  store = new Store(root())
  store.ensure()
  server = new Serve(root(), 'run-1', 'lead')
})

type Answer = { id: unknown; result: Record<string, any>; error: { code: number; message: string } }
const request = (method: string, params: unknown = {}, id: unknown = 1) => ({ jsonrpc: '2.0', id, method, params })
const ask = async (method: string, params: unknown = {}, to = server) => (await to.handle(request(method, params))) as Answer

/** A tool's text; `error` when it failed. */
async function call(name: string, args: object = {}, to = server): Promise<{ text: string; error: boolean }> {
  const { result } = await ask('tools/call', { name, arguments: args }, to)
  return { text: result.content[0].text as string, error: result.isError as boolean }
}
const data = async (name: string, args: object = {}) => {
  const { text, error } = await call(name, args)
  expect(error, text).toBe(false)
  return JSON.parse(text) as Record<string, any>
}
const failure = async (name: string, args: object = {}, to = server) => {
  const { text, error } = await call(name, args, to)
  expect(error, text).toBe(true)
  return text
}
const toolNames = async (to = server) => ((await ask('tools/list', {}, to)).result.tools as { name: string }[]).map((tool) => tool.name)

const NOT_FOUND = -32601
const BAD_PARAMS = -32602

describe('the protocol', () => {
  it('a version it speaks is kept, for any other the newest is offered', async () => {
    const version = async (asked: string) => (await ask('initialize', { protocolVersion: asked })).result.protocolVersion
    expect([await version('2025-03-26'), await version('2099-01-01')]).toEqual(['2025-03-26', '2025-06-18'])
    expect((await ask('initialize')).result).toMatchObject({ serverInfo: { name: 'cosmo' }, capabilities: { tools: {}, resources: {} } })
  })

  it('answers requests with their own id, and nothing else', async () => {
    expect(await server.handle(request('ping', null, 'a'))).toEqual({ jsonrpc: '2.0', id: 'a', result: {} })
    expect(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull()
    expect(await server.handle({ jsonrpc: '2.0', id: 3, result: {} })).toBeNull()
    expect(await server.handleLine('  ')).toBeNull()
    expect(await server.handle([request('ping', {}, 7), { jsonrpc: '2.0', method: 'notifications/initialized' }])).toEqual([{ jsonrpc: '2.0', id: 7, result: {} }])
  })

  it('says what is wrong with a request', async () => {
    const code = async (message: unknown) => ((await server.handle(message)) as Answer).error.code
    expect(await code(request('nope/never'))).toBe(NOT_FOUND)
    expect(await code({ jsonrpc: '2.0', id: 5 })).toBe(-32600)
    expect(await code([])).toBe(-32600)
    expect(await code(request('tools/call', { name: 'nope' }))).toBe(BAD_PARAMS)
    expect(await code(request('tools/call', { name: 'task_list', arguments: [] }))).toBe(BAD_PARAMS)
    expect(((await server.handleLine('{not json')) as Answer).error.code).toBe(-32700)
  })
})

describe('the tools', () => {
  it('each have a name agents take, a description and a schema', async () => {
    const { tools } = (await ask('tools/list')).result as { tools: { name: string; description: string; inputSchema: Record<string, any> }[] }
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length)
    for (const { name, description, inputSchema } of tools) {
      expect(name).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
      expect(description.length, name).toBeGreaterThan(20)
      expect(inputSchema, name).toMatchObject({ type: 'object', properties: {}, additionalProperties: false })
      for (const [key, param] of Object.entries<Record<string, any>>(inputSchema.properties)) {
        expect(['string', 'integer', 'boolean', 'object', 'array'], `${name}.${key}`).toContain(param.type)
        if (param.type === 'array') expect(param.items.type).toBe('string')
      }
      expect(Object.keys(inputSchema.properties)).toEqual(expect.arrayContaining(inputSchema.required ?? []))
    }
  })

  it('are all there', async () => {
    const app = ['app_status', 'workspace_list', 'terminal_list', 'terminal_read', 'terminal_send', 'terminal_create', 'terminal_wait', 'agent_list', 'agent_read']
    const more = ['agent_start', 'agent_prompt', 'agent_wait', 'file_open', 'notification_show', 'app_call', 'api_methods']
    const files = ['task_list', 'task_add', 'task_update', 'requirements_read', 'memory_list', 'memory_read', 'memory_add', 'manifest_rules', 'mission_show', 'mission_plan']
    const drawn = ['diagram_list', 'diagram_read', 'screen_list', 'screen_read']
    const browser = ['open', 'snapshot', 'click', 'type', 'press', 'scroll', 'wait', 'screenshot', 'console', 'evaluate'].map((name) => `browser_${name}`)
    expect((await toolNames()).sort()).toEqual([...app, ...more, ...files, ...drawn, ...browser, 'ask_user', 'send_message'].sort())
  })

  it('in Plan mode only those that read, ask or tell are offered, and taken', async () => {
    const plan = new Serve(root(), 'run-1', 'lead').withAccess('plan')
    const offered = await toolNames(plan)
    const closed = ['terminal_send', 'terminal_create', 'agent_start', 'agent_prompt', 'app_call', 'task_add', 'task_update', 'memory_add', 'file_open', 'browser_open', 'browser_click', 'browser_type', 'browser_press', 'browser_scroll', 'browser_evaluate']
    expect((await toolNames()).filter((name) => !offered.includes(name)).sort()).toEqual(closed.sort())
    for (const name of closed) expect((await ask('tools/call', { name, arguments: {} }, plan)).error.code, name).toBe(BAD_PARAMS)
    expect((await call('task_list', {}, plan)).error).toBe(false)
    expect(Access.parse('root')).toBeNull()
  })

  it('check what an agent sends, and say what they expect', async () => {
    expect(await failure('task_add')).toContain('`title` is required')
    expect(await failure('task_add', { title: ' ' })).toContain('`title` is required')
    expect(await failure('task_list', { status: 'later' })).toContain('must be one of')
    expect(await failure('ask_user', { question: 'x', wait_seconds: 'soon' })).toContain('must be a whole number')
    expect(await failure('task_add', { title: 'x', requirements: [1] })).toContain('must be a list of texts')
  })
})

describe('the workspace’s files', () => {
  it('a mission can be read and planned, and only the user can start it', async () => {
    const { id } = missions.add(store, missions.Mission.new_('Discount codes', 'Codes at checkout.', 'main'))
    expect((await data('mission_show')).missions).toEqual([{ id, title: 'Discount codes', state: 'plan', steps: [] }])
    const rules = { id: 'rules', title: 'Rules', brief: 'Write them.', owns: ['src/rules'], checks: ['npm test'] }
    // Also by an agent that may only plan.
    const planner = new Serve(root(), 'run-1', 'lead').withAccess('plan')
    const bad = JSON.parse((await call('mission_plan', { id, plan: JSON.stringify({ steps: [{ ...rules, needs: ['types'] }] }) }, planner)).text)
    expect(bad).toMatchObject({ steps: 1, can_start: false, problems: [{ must_be_fixed: true, what: expect.stringContaining('types') }] })
    expect(await data('mission_plan', { id, plan: JSON.stringify({ steps: [rules] }) })).toEqual({ steps: 1, can_start: true, problems: [] })
    expect(await data('mission_show', { id })).toMatchObject({ goal: 'Codes at checkout.', state: 'plan', steps: [{ id: 'rules', brief: 'Write them.', owns: ['src/rules'], needs: [], checks: ['npm test'], reports: [] }] })
    expect(await failure('mission_plan', { id, plan: 'not json' })).not.toBe('')
    expect(await failure('mission_show', { id: 'm-none' })).toContain('m-none')
    missions.edit(store, id, (mission) => void (mission.state = 'running'))
    expect(await failure('mission_plan', { id, plan: JSON.stringify({ steps: [rules] }) })).toContain('It has begun')
    expect((await toolNames()).filter((name) => name.startsWith('mission'))).toEqual(['mission_show', 'mission_plan'])
  })

  it('tasks are added, changed and listed', async () => {
    const { id, status } = await data('task_add', { title: 'Write the parser', detail: 'done when tests pass', requirements: ['R-001'] })
    expect(status).toBe('todo')
    await data('task_update', { id, status: 'doing', requirements: ['R-002', 'R-001'] })
    expect((await data('task_list', { status: 'doing' })).tasks).toMatchObject([{ id, title: 'Write the parser', requirements: ['R-001', 'R-002'] }])
    expect((await data('task_list', { status: 'done' })).tasks).toEqual([])
    await failure('task_update', { id: 't-missing', status: 'done' })
    expect(await failure('task_update', { id })).toContain('nothing to change')
  })

  it('memory notes are added and read by name, never by path', async () => {
    await data('memory_add', { topic: 'decisions', text: 'Use SQLite' })
    expect((await data('memory_list')).notes).toMatchObject([{ name: 'README' }, { name: 'decisions', summary: expect.stringContaining('Use SQLite') }])
    expect((await call('memory_read', { name: 'decisions.md' })).text).toMatch(/Use SQLite \(lead,/)
    write(at('project', '.cosmo', 'secret.md'), 'no')
    expect(await failure('memory_read', { name: '../secret' })).toContain('no memory note')
  })

  it('intent and rules are read', async () => {
    write(store.path('intent.md'), '# A todo app\n')
    expect((await data('requirements_read')).intent).toContain('A todo app')
    expect((await call('manifest_rules')).text).toContain('no manifest')
  })

  it('diagrams and screens are read by the key or name they are listed with, never by path', async () => {
    const diagram = { title: 'Order flow', kind: 'flowchart', nodes: [{ id: 'a', label: 'Pay' }, { id: 'b', label: 'Ship' }], edges: [{ id: 'e', source: 'a', target: 'b' }] }
    write(store.path('diagrams/order.json'), JSON.stringify(diagram))
    screens.save(store, { ...screens.Screen.default(), name: 'home', title: 'Home', updated: 5 }, '<p>Hello</p>')
    expect((await data('diagram_list')).diagrams).toEqual([{ key: '.cosmo/diagrams/order.json', title: 'Order flow', kind: expect.any(String), nodes: 2, edges: 1 }])
    expect((await call('diagram_read', { key: '.cosmo/diagrams/order.json' })).text).toMatch(/^Order flow[^]*Pay/)
    expect((await data('diagram_read', { key: '.cosmo/diagrams/order.json', format: 'json' })).title).toBe('Order flow')
    expect((await data('screen_list')).screens).toMatchObject([{ name: 'home', title: 'Home' }])
    expect((await call('screen_read', { name: 'home' })).text).toContain('Hello')
    write(at('secret.json'), JSON.stringify(diagram))
    expect(await failure('diagram_read', { key: '../secret.json' })).toContain('diagram')
    expect(await failure('screen_read', { name: '../secret' })).toContain('not a screen name')
    expect(await failure('screen_read', { name: 'none' })).toContain('no screen')
  })

  it('are resources too', async () => {
    write(store.path('intent.md'), '# A todo app\n')
    await data('memory_add', { topic: 'decisions', text: 'Use SQLite' })
    const uris = ((await ask('resources/list')).result.resources as { uri: string }[]).map((r) => r.uri)
    expect(uris).toEqual(['cosmo://intent', 'cosmo://memory/README', 'cosmo://memory/decisions'])
    expect((await ask('resources/read', { uri: 'cosmo://intent' })).result.contents).toEqual([{ uri: 'cosmo://intent', mimeType: 'text/markdown', text: '# A todo app\n' }])
    for (const uri of ['cosmo://memory/none', 'cosmo://memory/../intent', 'cosmo://nope/x', 'file:///etc/passwd']) {
      expect((await ask('resources/read', { uri })).error.code, uri).toBe(-32002)
    }
  })

  it('outside a workspace nothing is written', async () => {
    fs.mkdirSync(at('bare'))
    expect(await failure('task_add', { title: 'x' }, new Serve(at('bare'), null, null))).toContain('not a Cosmo workspace')
    expect(fs.readdirSync(at('bare'))).toEqual([])
  })
})

describe('questions to the user', () => {
  const posted = (kind: bus.Kind) => bus.readOutbox(store, 0)[0].filter((message) => message.kind === kind)
  const deliver = (kind: bus.Kind, from: string, body: string, reply_to: string | null = null) =>
    bus.deliver(store, 'run-1', { ...bus.Envelope.new_(kind, from, body), reply_to })
  const question = () => vi.waitFor(() => posted('ask')[0] ?? expect.fail('no question yet'))
  const wait = (id: unknown = 42) => server.handle(request('tools/call', { name: 'ask_user', arguments: { question: 'Which database?', wait_seconds: 60 } }, id)) as Promise<Answer | null>

  it('and messages to others go over the bus', async () => {
    expect((await call('ask_user', { question: 'Which database?', approval: true, wait_seconds: 0 })).text).toContain('Asked the user')
    await data('send_message', { to: 'reviewer', text: 'ready' })
    expect(bus.readOutbox(store, 0)[0]).toMatchObject([
      { kind: 'ask', to: 'user', from_run: 'run-1', approval: true },
      { kind: 'send', to: 'reviewer', from_role: 'lead', body: 'ready' },
    ])
  })

  it('one that waits takes its own answer alone; other messages stay unread', async () => {
    const answer = wait()
    const { id } = await question()
    deliver('send', 'reviewer', 'first')
    deliver('reply', 'user', 'MySQL', 'another question')
    deliver('reply', 'user', 'Postgres', id)
    deliver('send', 'tester', 'second')
    expect((await answer)?.result.content[0].text).toBe('<cosmo from="user" kind="reply">\nPostgres\n</cosmo>')
    expect(bus.takeMailbox(store, 'run-1').map((message) => message.body)).toEqual(['first', 'MySQL', 'second'])
    expect(posted('status').map((message) => message.body)).toEqual(['waiting 60', 'working'])
  })

  it('a cancelled one is not answered and swallows no reply', async () => {
    const answer = wait()
    const { id } = await question()
    await server.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 42 } })
    expect(await answer).toBeNull()
    deliver('reply', 'user', 'Postgres', id)
    // It says so once it has stopped looking.
    expect(posted('status').at(-1)?.body).toBe('working')
    expect(bus.takeMailbox(store, 'run-1').map((message) => message.body)).toEqual(['Postgres'])
  })

  it('that cannot show their state still give the answer', async () => {
    const answer = wait()
    const { id } = await question()
    const post = vi.spyOn(bus, 'post').mockImplementation(() => {
      throw new Error('disk full')
    })
    deliver('reply', 'user', 'Postgres', id)
    const text = (await answer)?.result.content[0].text
    post.mockRestore()
    expect(text).toContain('Postgres')
  })
})

describe('over stdio', () => {
  /** The server on streams of its own; `lines` are its answers so far. */
  function serve() {
    const [input, output] = [new PassThrough(), new PassThrough().setEncoding('utf8')]
    let text = ''
    output.on('data', (chunk: string) => (text += chunk))
    return { input, ended: server.run(input, output), lines: () => text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Answer) }
  }

  it('answers line by line, a quick request before a slow one', async () => {
    const { input, ended, lines } = serve()
    const text = [request('tools/call', { name: 'ask_user', arguments: { question: 'Größe?', wait_seconds: 60 } }, 'slow'), request('ping', {}, 'quick')].map((r) => `${JSON.stringify(r)}\r\n`).join('')
    // Chunks may end anywhere, within a letter too.
    const bytes = Buffer.from(text)
    const middle = bytes.indexOf(0xc3) + 1
    input.write(bytes.subarray(0, middle))
    input.write(bytes.subarray(middle))
    await vi.waitFor(() => expect(lines().map((a) => a.id)).toEqual(['quick']))
    expect(bus.readOutbox(store, 0)[0][0]?.body).toBe('Größe?')

    // The client goes: the question ends, and its answer stays for Cosmo to deliver.
    const started = Date.now()
    input.end()
    await ended
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(lines().map((a) => a.id)).toEqual(['quick', 'slow'])
    bus.deliver(store, 'run-1', bus.Envelope.new_('send', 'user', 'late'))
    expect(bus.hasUnread(store, 'run-1')).toBe(true)
  })

  it('answers what was piped in before the end', async () => {
    const { input, ended, lines } = serve()
    input.end(JSON.stringify(request('tools/call', { name: 'task_add', arguments: { title: 'x' } })))
    await ended
    expect(lines()).toMatchObject([{ id: 1, result: { isError: false } }])
  })
})

describe('the app', () => {
  it('when it is not running, tools say so and what still works', async () => {
    expect(await failure('app_status')).toMatch(/not running.*files/)
    expect(await failure('app_call', { method: 'nope.never' })).toContain('unknown method')
    expect((await call('api_methods')).text).toContain('agent.start')
  })

  it('gets the calls, with what was given', async () => {
    const calls: [string, unknown][] = []
    const app = await Server.start(({ method, params }) => {
      calls.push([method, params])
      if (method === 'agent.list') throw new MethodError('not_found', 'no such workspace')
      return { ok: method }
    })
    try {
      app.announce([root()], root())
      expect(await data('terminal_create', { cwd: 'web', focus: true })).toEqual({ ok: 'tab.create' })
      await data('terminal_send', { terminal: 'ws1.term1', text: 'npm test', enter: true })
      expect(await data('file_open', { path: 'src/a.ts', line: 3 })).toEqual({ ok: true, path: at('project', 'src', 'a.ts') })
      await data('agent_prompt', { agent: 'fixer', text: 'go', wait: true, timeout_ms: 5_000_000 })
      expect(await failure('agent_list')).toContain('no such workspace')
      expect(await failure('terminal_send', { terminal: 'ws1.term1' })).toContain('give `text`')
      expect(calls).toEqual([
        ['tab.create', { cwd: at('project', 'web'), focus: true }],
        ['pane.input', { terminal: 'ws1.term1', text: 'npm test', keys: ['enter'] }],
        ['file.open', { path: at('project', 'src', 'a.ts'), line: 3, focus: false }],
        ['agent.prompt', { agent: 'fixer', text: 'go', wait: { timeout_ms: 600_000 } }],
        ['agent.list', {}],
      ])
    } finally {
      app.close()
    }
  })
})
