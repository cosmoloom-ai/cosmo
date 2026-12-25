import fs from 'node:fs'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MethodError, Server } from '../../src/core/control'
import { Kind } from '../../src/core/diagrams/kinds'
import { Access, Serve } from '../../src/core/mcp/server'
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
  server = new Serve(root(), 'run-1')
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
    expect(await code(request('tools/call', { name: 'task_read', arguments: [] }))).toBe(BAD_PARAMS)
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
        if (param.type === 'array') expect(['string', 'object']).toContain(param.items.type)
      }
      expect(Object.keys(inputSchema.properties)).toEqual(expect.arrayContaining(inputSchema.required ?? []))
    }
  })

  it('are few, as every conversation pays for them; an agent that was handed work cannot hand it on', async () => {
    const files = ['design_guide', 'diagram_save', 'screen_save', 'browser']
    const project = ['project_context', 'decision_save']
    expect(await toolNames()).toEqual(['delegate_task', 'task_read', 'task_send', 'task_stop', ...project, ...files])
    const [helper, alone] = [new Serve(root(), 'run-2', 'full', { tasks: false, project: true }), new Serve(root(), null)]
    expect(await toolNames(helper)).toEqual([...project, ...files])
    expect(await toolNames(new Serve(root(), 'run-2', 'full', { tasks: false, project: false }))).toEqual(files)
    expect(await toolNames(alone)).toEqual(files)
    // Claude looks tools up first; one whose agent is to divide its work has that one at hand.
    const first = new Serve(root(), 'run-1', 'full', { tasks: 'first', project: true })
    const atHand = async (to: Serve): Promise<string[]> => ((await ask('tools/list', {}, to)).result.tools as { name: string; _meta?: object }[]).filter(({ _meta }) => _meta).map(({ name }) => name)
    expect([await atHand(server), await atHand(first)]).toEqual([[], ['delegate_task']])
    const size = async (to: Serve): Promise<number> => JSON.stringify((await ask('tools/list', {}, to)).result).length
    expect(await size(server)).toBeLessThan(8200)
    expect(await size(helper)).toBeLessThan(4900)
    const instructions = async (to: Serve): Promise<string> => (await ask('initialize', {}, to)).result.instructions as string
    expect([await instructions(server), await instructions(helper)].map((text) => text.includes('delegate_task'))).toEqual([true, false])
    // Agents have subagents of their own, and take those when they are not told. Not all of them read the instructions.
    const [delegate] = (await ask('tools/list')).result.tools as { description: string }[]
    for (const text of [await instructions(server), delegate!.description]) expect(text).toMatch(/divided? [^.]*subagent/)
  })

  it('in Plan mode change no file', async () => {
    const plan = new Serve(root(), 'run-1', 'plan')
    expect(await toolNames(plan)).toEqual(['delegate_task', 'task_read', 'task_send', 'task_stop', 'project_context', 'design_guide', 'browser'])
    for (const name of ['diagram_save', 'screen_save']) expect((await ask('tools/call', { name, arguments: {} }, plan)).error.code, name).toBe(BAD_PARAMS)
    expect((await call('design_guide', { what: 'contract' }, plan)).error).toBe(false)
    expect(Access.parse('root')).toBeNull()
  })

  it('check what an agent sends, and say what they expect', async () => {
    expect(await failure('task_send', { id: 'r-1' })).toContain('`message` is required')
    expect(await failure('task_send', { id: 'r-1', message: ' ' })).toContain('`message` is required')
    expect(await failure('design_guide', { what: 'song' })).toContain('must be one of')
    expect(await failure('delegate_task', { task: 'x', worktree: 'maybe' })).toContain('must be true or false')
  })
})

describe('the workspace’s files', () => {
  it('diagrams are drawn as the guide says, and an answer says what is wrong', async () => {
    const { tools } = (await ask('tools/list')).result as { tools: { name: string; description: string }[] }
    expect(tools.find(({ name }) => name === 'design_guide')!.description).toContain(`(${Kind.all().length} kinds: `)
    expect((await call('design_guide', { what: 'diagram' })).text).toContain('- data: erd\n')
    const guide = (await call('design_guide', { what: 'diagram', kind: 'erd' })).text
    const example = guide.split('\n').find((line) => line.startsWith('{"version"'))!
    expect(JSON.parse(example)).toMatchObject({ kind: 'erd', nodes: [{ type: 'entity' }] })
    expect(await failure('design_guide', { what: 'diagram', kind: 'poem' })).toContain('- data: erd\n')
    // As agents write them: flags for keys, an id twice, an edge to nowhere.
    const columns = [{ name: 'id', type: 'uuid', pk: true, fk: false }, { name: 'tenant_id', type: 'uuid', fk: true }, { name: 'role_id', type: 'uuid', fk: { table: 'roles', column: 'id' } }]
    const nodes = [{ id: 'users', type: 'entity', label: 'users', data: { columns } }, { id: 'roles', type: 'entity', label: 'roles' }]
    const edges = [{ id: 'e1', source: 'users', target: 'roles', type: 'relationship' }, { id: 'e1', source: 'roles', target: 'users', type: 'relationship' }, { source: 'users', target: 'nobody' }]
    const { key, problems } = await data('diagram_save', { diagram: JSON.stringify({ version: 1, kind: 'erd', title: 'Veri modeli', nodes, edges }) })
    expect([key, problems]).toEqual(['.cosmo/diagrams/veri-modeli.json', []])
    const saved = JSON.parse(fs.readFileSync(at('project', key), 'utf8'))
    expect(saved.nodes[0].data.columns).toMatchObject([{ pk: true }, { fk: '' }, { fk: 'roles.id' }])
    expect(new Set(saved.edges.map((edge: { id: string }) => edge.id)).size).toBe(2)
    expect(saved.edges).toHaveLength(2)
    // Over the same one, and over nothing that is no diagram.
    expect((await data('diagram_save', { key, diagram: JSON.stringify({ ...saved, title: 'Data' }) })).key).toBe(key)
    // Asked again, the guide names what there is.
    expect((await call('design_guide', { what: 'diagram' })).text).toContain(`- \`${key}\` — Data (erd)`)
    expect(await failure('diagram_save', { key: 'package.json', diagram: JSON.stringify(saved) })).toContain('no diagram')
    expect(await failure('diagram_save', { diagram: '{"nodes": [' })).toContain('not valid JSON')
    expect(await failure('diagram_save', { diagram: '{"error": "none"}' })).toContain('no list of `nodes`')
  })

  it('screens are handed in by their file, also as another design', async () => {
    write(at('login.html'), '```html\n<!DOCTYPE html><html><head><title>Sign in</title></head></html>\n```')
    const { name, file } = await data('screen_save', { file: at('login.html'), device: 'mobile' })
    expect([name, fs.readFileSync(file, 'utf8')]).toEqual(['sign-in', '<!DOCTYPE html><html><head><title>Sign in</title></head></html>'])
    expect((await call('design_guide', { what: 'screen' })).text).toContain('sign-in.html')
    await data('screen_save', { file: at('login.html'), device: 'mobile', title: 'Calm', variant_of: 'sign-in' })
    expect(screens.chosen(screens.list(store)).map((screen) => screen.name)).toEqual(['sign-in'])
    expect(await failure('screen_save', { file: at('login.html'), device: 'mobile', variant_of: 'none' })).toContain('no screen')
    write(at('notes.txt'), 'nothing')
    expect(await failure('screen_save', { file: at('notes.txt'), device: 'web' })).toContain('no HTML')
    expect((await call('design_guide', { what: 'contract' })).text).toContain('contracts/')
  })

  it('are resources too', async () => {
    screens.save(store, { ...screens.Screen.default(), title: 'Home' }, '<p>Hello</p>')
    const uris = ((await ask('resources/list')).result.resources as { uri: string }[]).map((r) => r.uri)
    expect(uris).toEqual(['cosmo://screen/home'])
    expect((await ask('resources/read', { uri: 'cosmo://screen/home' })).result.contents).toEqual([{ uri: 'cosmo://screen/home', mimeType: 'text/html', text: '<p>Hello</p>' }])
    for (const uri of ['cosmo://screen/none', 'cosmo://screen/../home', 'cosmo://nope/x', 'file:///etc/passwd']) {
      expect((await ask('resources/read', { uri })).error.code, uri).toBe(-32002)
    }
  })

  it('outside a workspace nothing is written', async () => {
    fs.mkdirSync(at('bare'))
    expect(await failure('diagram_save', { diagram: '{"nodes": []}' }, new Serve(at('bare'), null))).toContain('not a Cosmo workspace')
    expect(fs.readdirSync(at('bare'))).toEqual([])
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
    const heard: unknown[] = []
    // It takes the call and never answers.
    const app = await Server.start(({ params }) => {
      heard.push(params)
      return new Promise(() => {})
    })
    app.announce([root()], root())
    const { input, ended, lines } = serve()
    const text = [request('tools/call', { name: 'delegate_task', arguments: { task: 'Größe' } }, 'slow'), request('ping', {}, 'quick')].map((r) => `${JSON.stringify(r)}\r\n`).join('')
    // Chunks may end anywhere, within a letter too.
    const bytes = Buffer.from(text)
    const middle = bytes.indexOf(0xc3) + 1
    input.write(bytes.subarray(0, middle))
    input.write(bytes.subarray(middle))
    await vi.waitFor(() => expect(lines().map((a) => a.id)).toEqual(['quick']))
    await vi.waitFor(() => expect(heard).toMatchObject([{ task: 'Größe' }]))
    // The client goes: nobody waits for the other answer.
    const started = Date.now()
    input.end()
    await ended
    expect(Date.now() - started).toBeLessThan(10_000)
    app.close()
  })

  it('answers what was piped in before the end', async () => {
    const { input, ended, lines } = serve()
    input.end(JSON.stringify(request('tools/call', { name: 'design_guide', arguments: { what: 'screen' } })))
    await ended
    expect(lines()).toMatchObject([{ id: 1, result: { isError: false } }])
  })
})

describe('work for other agents', () => {
  it('needs the app; without it the files can still be written', async () => {
    expect(await failure('delegate_task', { task: 'Write the tests' })).toMatch(/not running.*files/)
  })

  it('goes to the app, with the session that asks', async () => {
    const calls: [string, unknown][] = []
    const app = await Server.start(({ method, params }) => {
      calls.push([method, params])
      if (method === 'task.stop') throw new MethodError('failed', 'You started no task `r-9`. There is none.')
      return { ok: method }
    })
    try {
      app.announce([root()], root())
      expect(await data('delegate_task', { task: 'Write the tests', agent: 'codex', effort: 'low' })).toEqual({ ok: 'task.start' })
      await data('delegate_task', { task: 'Build it', title: 'Build', model: 'opus', worktree: true, after: ['Write the tests'] })
      await data('task_read')
      await data('task_read', { id: 'r-2' })
      await data('task_send', { id: 'r-2', message: 'in euros' })
      expect(await failure('task_stop', { id: 'r-9' })).toContain('You started no task')
      expect(calls).toEqual([
        ['task.start', { task: 'Write the tests', agent: 'codex', effort: 'low', worktree: false, after: [], from: 'run-1' }],
        ['task.start', { task: 'Build it', title: 'Build', model: 'opus', worktree: true, after: ['Write the tests'], from: 'run-1' }],
        ['task.list', { from: 'run-1' }],
        ['task.read', { id: 'r-2', from: 'run-1' }],
        ['task.send', { id: 'r-2', message: 'in euros', from: 'run-1' }],
        ['task.stop', { id: 'r-9', from: 'run-1' }]
      ])
    } finally {
      app.close()
    }
  })
})
