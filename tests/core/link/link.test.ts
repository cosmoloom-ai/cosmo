import { describe, expect, it } from 'vitest'
import '../util/session'
import { items } from '../util/session_reader'
import type { AcpServer } from '../../../src/core/mcp/launch'
import type { Opening } from '../../../src/core/link/adapter'
import { talk, type Talk } from './fake_wire'

const opening = (more: Partial<Opening> = {}): Opening => ({
  cwd: '/work', resume: null, model: null, effort: null, access: 'cli', modes: {}, folders: [], servers: [], own_key: false, ...more
})
const kinds = ({ signals }: Talk): string[] => signals.map(({ kind }) => kind)
/** The first message goes once the session is there. */
const greet = (t: Talk, words = 'Hello'): Talk => {
  if (t.link.isOpen && words) t.link.send(words)
  return t
}
/** What the agent said reaches the chat together, a moment later. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))
const requestOf = ({ signals }: Talk): string => {
  const asked = signals.findLast(({ kind }) => kind === 'permission_asked' || kind === 'question_asked')
  if (!asked || !('request' in asked)) throw new Error('nothing was asked')
  return asked.request
}

describe('ACP', () => {
  const answer = (id: unknown, result: object): object => ({ jsonrpc: '2.0', id, result })
  const option = (id: string, category: string, currentValue: string, values: string[]): object => (
    { type: 'select', id, category, name: id, currentValue, options: values.map((value) => ({ value, name: value })) }
  )

  /** As far as the first message. */
  async function opened(more: Partial<Opening> = {}, configOptions: object[] = []): Promise<Talk> {
    const t = talk('acp')
    t.link.open(opening(more))
    t.wire.says(answer(t.wire.next().id, { protocolVersion: 1, agentCapabilities: { loadSession: true } }))
    t.wire.says(answer(t.wire.next().id, { sessionId: 's1', configOptions }))
    await settled()
    return greet(t)
  }

  it('sets the model, the effort and the mode before the first message', async () => {
    const options = [
      option('model', 'model', 'big', ['big', 'small']), option('think', 'thought_level', 'low', ['low', 'high']),
      option('mode', 'mode', 'default', ['default', 'plan', 'accept-edits'])
    ]
    const t = await opened({ model: 'small', effort: 'high', access: 'auto' }, options)
    for (const [configId, value] of [['model', 'small'], ['think', 'high'], ['mode', 'accept-edits']]) {
      const asked = t.wire.next()
      expect(asked).toMatchObject({ method: 'session/set_config_option', params: { sessionId: 's1', configId, value } })
      expect(t.link.isOpen).toBe(false)
      t.wire.says(answer(asked.id, {}))
    }
    expect(t.link.isOpen).toBe(true)
    greet(t)
    expect(t.wire.next()).toMatchObject({ method: 'session/prompt', params: { prompt: [{ type: 'text', text: 'Hello' }] } })
  })

  it('gets its MCP servers with the session, those by URL as a program where it takes none', async () => {
    const files: AcpServer = { name: 'files', command: '/bin/files', args: ['-x'], env: [] }
    const docs = { type: 'http', name: 'docs', url: 'https://docs.example/mcp', headers: [], program: { name: 'docs', command: '/bin/cosmo', args: ['mcp', 'run', 'mcp-1'], env: [] } } satisfies AcpServer
    const given = async (http: boolean): Promise<Talk> => {
      const t = talk('acp')
      t.link.open(opening({ servers: [files, docs] }))
      t.wire.says(answer(t.wire.next().id, { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http } } }))
      await settled()
      return t
    }
    expect((await given(true)).wire.next()).toMatchObject({ method: 'session/new', params: { mcpServers: [files, { type: 'http', name: 'docs', url: docs.url, headers: [] }] } })
    expect((await given(false)).wire.next().params).toMatchObject({ mcpServers: [files, docs.program] })
  })

  it('goes on when an option is refused or not there, and says so', async () => {
    const t = await opened({ model: 'small', effort: 'high' }, [option('model', 'model', 'big', ['big', 'small'])])
    t.wire.says({ jsonrpc: '2.0', id: t.wire.next().id, error: { code: -1, message: 'not in your plan' } })
    await settled()
    expect(t.link.isOpen).toBe(true)
    expect(items(t.chat)).toMatchObject([{ type: 'status', text: expect.stringContaining('not in your plan') as string }, { type: 'status' }])
  })

  it('tells that nobody is signed in', async () => {
    const t = talk('acp')
    t.link.open(opening())
    t.wire.says(answer(t.wire.next().id, { protocolVersion: 1 }))
    t.wire.says({ jsonrpc: '2.0', id: t.wire.next().id, error: { code: -32000, message: 'Authentication required' } })
    await settled()
    expect(t.signals).toEqual([{ kind: 'no_link', reason: 'Authentication required', sign_in: true }])
  })

  const ask = (id: unknown): object => ({
    jsonrpc: '2.0', id, method: 'session/request_permission', params: {
      sessionId: 's1', toolCall: { toolCallId: 't1', title: 'rm x', kind: 'execute', rawInput: { command: 'rm x' } },
      options: [{ optionId: 'y', name: 'Yes', kind: 'allow_once' }, { optionId: 'n', name: 'No', kind: 'reject_once' }]
    }
  })

  it('asks the user before a tool runs', async () => {
    const t = await opened()
    t.wire.next()
    t.wire.says(ask('7'))
    await settled()
    t.link.answer(requestOf(t), false)
    expect(t.wire.next()).toEqual(answer('7', { outcome: { outcome: 'selected', optionId: 'n' } }))
    expect(t.signals.at(-1)).toMatchObject({ kind: 'permission_taken', allow: false })
  })

  it('says yes itself where the user allowed everything', async () => {
    const t = await opened({ access: 'full' }, [option('mode', 'mode', 'default', ['default', 'plan'])])
    t.wire.next()
    t.wire.says(ask(7))
    expect(t.wire.next()).toEqual(answer(7, { outcome: { outcome: 'selected', optionId: 'y' } }))
    await settled()
    expect(kinds(t)).not.toContain('permission_asked')
  })

  it('answers what is open before it stops the turn', async () => {
    const t = await opened()
    const { id } = t.wire.next()
    t.wire.says(ask(7))
    t.link.interrupt()
    expect(t.wire.next()).toEqual(answer(7, { outcome: { outcome: 'cancelled' } }))
    expect(t.wire.next()).toMatchObject({ method: 'session/cancel', params: { sessionId: 's1' } })
    t.wire.says(answer(id, { stopReason: 'cancelled' }))
    await settled()
    expect(t.link.inTurn).toBe(false)
    expect(kinds(t).slice(-2)).toEqual(['permission_dropped', 'turn_ended'])
  })

  it('does not show again what a loaded session said', async () => {
    const t = talk('acp')
    t.link.open(opening({ resume: 's1' }))
    t.wire.says(answer(t.wire.next().id, { protocolVersion: 1, agentCapabilities: { loadSession: true } }))
    const load = t.wire.next()
    expect(load).toMatchObject({ method: 'session/load', params: { sessionId: 's1' } })
    const chunk = { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old' } } }
    t.wire.says({ jsonrpc: '2.0', method: 'session/update', params: chunk }, answer(load.id, {}))
    await settled()
    expect(items(t.chat)).toEqual([])
    expect(t.link.isOpen).toBe(true)
  })

  it('refuses what it does not know', async () => {
    const t = await opened()
    t.wire.next()
    t.wire.says({ jsonrpc: '2.0', id: 3, method: 'fs/read_text_file', params: {} })
    expect(t.wire.next()).toMatchObject({ id: 3, error: { code: -32601 } })
  })
})

describe('Codex', () => {
  async function opened(more: Partial<Opening> = {}): Promise<Talk> {
    const t = talk('codex')
    t.link.open(opening(more))
    t.wire.says({ id: t.wire.next().id, result: {} })
    expect(t.wire.next()).toEqual({ method: 'initialized', params: {} })
    t.wire.says({ id: t.wire.next().id, result: { account: { type: 'chatgpt' }, requiresOpenaiAuth: true } })
    await settled()
    return t
  }
  const started = (t: Talk, words = 'Hello'): void => {
    t.wire.says({ id: t.wire.next().id, result: { thread: { id: 'th', path: '/r.jsonl' }, model: 'm' } })
    greet(t, words)
  }

  it('tells that nobody is signed in', async () => {
    const t = talk('codex')
    t.link.open(opening())
    t.wire.says({ id: t.wire.next().id, result: {} })
    t.wire.next()
    t.wire.says({ id: t.wire.next().id, result: { account: null, requiresOpenaiAuth: true } })
    await settled()
    expect(t.signals).toMatchObject([{ kind: 'no_link', sign_in: true }])
  })

  it('starts a thread with what the user chose', async () => {
    const t = await opened({ model: 'm', effort: 'high', access: 'auto' })
    expect(t.wire.next()).toMatchObject({
      method: 'thread/start',
      params: { cwd: '/work', model: 'm', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'workspace-write', config: { model_reasoning_effort: 'high' } }
    })
  })

  it('leaves the user\'s own settings alone, and adds a folder to those they let it write to', async () => {
    const t = await opened({ folders: ['/cosmo'] })
    const read = t.wire.next()
    expect(read).toMatchObject({ method: 'config/read', params: { cwd: '/work' } })
    t.wire.says({ id: read.id, result: { config: { sandbox_workspace_write: { writable_roots: ['/own'] } } } })
    const { params } = t.wire.next()
    expect(params).toEqual({ cwd: '/work', config: { 'sandbox_workspace_write.writable_roots': ['/own', '/cosmo'] } })
  })

  it('steers a running turn, and starts a new one when that was over', async () => {
    const t = await opened()
    started(t)
    expect(t.wire.next()).toMatchObject({ method: 'turn/start', params: { threadId: 'th', input: [{ text: 'Hello' }] } })
    t.wire.says({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'u1' } } })
    t.link.send('More')
    const steer = t.wire.next()
    expect(steer).toMatchObject({ method: 'turn/steer', params: { expectedTurnId: 'u1' } })
    t.wire.says({ method: 'turn/completed', params: { threadId: 'th', turn: { id: 'u1', status: 'completed' } } })
    t.wire.says({ id: steer.id, error: { code: -1, message: 'no active turn' } })
    expect(t.wire.next()).toMatchObject({ method: 'turn/start', params: { input: [{ text: 'More' }] } })
  })

  it('keeps what is said while a turn begins for that turn, and starts no second one', async () => {
    const t = await opened()
    started(t)
    t.wire.next()
    t.link.send('More')
    t.link.send('And more')
    expect(t.wire.isQuiet).toBe(true)
    t.wire.says({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'u1' } } })
    for (const text of ['More', 'And more']) expect(t.wire.next()).toMatchObject({ method: 'turn/steer', params: { expectedTurnId: 'u1', input: [{ text }] } })
    expect(t.wire.isQuiet).toBe(true)
  })

  it('loses nothing that was said for a turn that did not come about', async () => {
    const t = await opened()
    started(t)
    const start = t.wire.next()
    t.link.send('More')
    t.wire.says({ id: start.id, error: { code: -1, message: 'overloaded' } })
    expect(t.wire.next()).toMatchObject({ method: 'turn/start', params: { input: [{ text: 'More' }] } })
    t.link.interrupt()
    t.link.send('Then this')
    t.wire.says({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'u2' } } })
    expect(t.wire.next()).toMatchObject({ method: 'turn/interrupt', params: { turnId: 'u2' } })
    t.wire.says({ method: 'turn/completed', params: { threadId: 'th', turn: { id: 'u2', status: 'interrupted' } } })
    expect(t.wire.next()).toMatchObject({ method: 'turn/start', params: { input: [{ text: 'Then this' }] } })
  })

  it('ends a turn that has not begun yet as soon as it does', async () => {
    const t = await opened()
    started(t)
    t.wire.next()
    t.link.interrupt()
    expect(t.wire.isQuiet).toBe(true)
    t.wire.says({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'u1' } } })
    expect(t.wire.next()).toMatchObject({ method: 'turn/interrupt', params: { threadId: 'th', turnId: 'u1' } })
  })

  it('ends what a turn still runs when the user stops it, and leaves it alone when the turn is done', async () => {
    const t = await opened()
    started(t)
    t.wire.next()
    const command = (method: string, id: string, processId: string) => ({ method, params: { threadId: 'th', item: { type: 'commandExecution', id, processId, command: 'npm run dev', status: 'inProgress' } } })
    t.wire.says({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'u1' } } }, command('item/started', 'c1', '1'), { method: 'turn/completed', params: { threadId: 'th', turn: { id: 'u1', status: 'completed' } } })
    expect(t.wire.isQuiet).toBe(true)
    t.wire.says({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'u2' } } }, command('item/started', 'c2', '2'), command('item/started', 'c3', '3'), command('item/completed', 'c2', '2'))
    t.link.interrupt()
    expect(t.wire.next()).toMatchObject({ method: 'turn/interrupt' })
    t.wire.says({ method: 'turn/completed', params: { threadId: 'th', turn: { id: 'u2', status: 'interrupted' } } })
    expect(t.wire.next()).toMatchObject({ method: 'thread/backgroundTerminals/terminate', params: { threadId: 'th', processId: '3' } })
    expect(t.wire.isQuiet).toBe(true)
  })

  it('changes model, effort and access with the next turn', async () => {
    const t = await opened()
    started(t, '')
    t.link.change({ model: 'n', effort: 'low', access: 'full' })
    expect(t.wire.isQuiet).toBe(true)
    t.link.send('Go')
    expect(t.wire.next().params).toMatchObject({ model: 'n', effort: 'low', approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } })
  })

  it('tells a usage limit with its reset', async () => {
    const t = await opened()
    started(t)
    const resetsAt = Math.floor(Date.now() / 1000) + 3600
    t.wire.says(
      { method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent: 100, resetsAt }, secondary: { usedPercent: 20, resetsAt: resetsAt + 9 } } } },
      { method: 'turn/completed', params: { threadId: 'th', turn: { id: 'u', status: 'failed', error: { message: 'Limit', codexErrorInfo: 'usageLimitExceeded' } } } }
    )
    await settled()
    expect(t.signals.at(-1)).toMatchObject({ kind: 'usage_limit', value: { resets_at: resetsAt } })
  })

  it('asks the user its questions, and answers them together', async () => {
    const t = await opened()
    started(t)
    t.wire.next()
    const question = (id: string): object => ({ id, header: id, question: `${id}?`, options: [{ label: 'A' }, { label: 'B' }] })
    t.wire.says({ id: 9, method: 'item/tool/requestUserInput', params: { threadId: 'th', questions: [question('q1'), question('q2')] } })
    await settled()
    const asked = t.signals.filter((one) => one.kind === 'question_asked')
    expect(asked).toMatchObject([{ text: 'q1?', options: ['A', 'B'] }, { text: 'q2?' }])
    t.link.reply(asked[0]!.request, 'A')
    expect(t.wire.isQuiet).toBe(true)
    t.link.reply(asked[1]!.request, null)
    expect(t.wire.next()).toEqual({ id: 9, result: { answers: { q1: { answers: ['A'] }, q2: { answers: [] } } } })
  })

  it('leaves out what its helpers say', async () => {
    const t = await opened()
    started(t)
    t.wire.says({ method: 'item/completed', params: { threadId: 'other', item: { type: 'agentMessage', id: 'x', text: 'not mine' } } })
    await settled()
    expect(items(t.chat)).toEqual([])
  })
})

describe('Claude Code', () => {
  async function opened(account: object = { subscriptionType: 'max' }, prompt = 'Hello'): Promise<Talk> {
    const t = talk('claude')
    t.link.open(opening())
    const { request_id, request } = t.wire.next()
    expect(request).toEqual({ subtype: 'initialize' })
    t.wire.says({ type: 'control_response', response: { subtype: 'success', request_id, response: { account } } })
    await settled()
    return greet(t, prompt)
  }
  const init = (apiKeySource = 'none'): object => ({ type: 'system', subtype: 'init', session_id: 's', model: 'm', apiKeySource })

  it('edits without asking where it cannot judge by itself what is safe', async () => {
    const instead = { request: { subtype: 'set_permission_mode', mode: 'acceptEdits' } }
    // It was started so: the first turn shows whether it can.
    for (const [permissionMode, isRight] of [['auto', true], ['default', false]] as const) {
      const t = talk('claude')
      t.link.open(opening({ access: 'auto' }))
      t.wire.says({ type: 'control_response', response: { subtype: 'success', request_id: t.wire.next().request_id, response: {} } })
      await settled()
      greet(t).wire.next()
      for (let turn = 0; turn < 2; turn++) t.wire.says({ ...init(), permissionMode })
      await settled()
      if (!isRight) expect(t.wire.next()).toMatchObject(instead)
      expect(t.wire.isQuiet, permissionMode).toBe(true)
    }
    // The user chooses it later.
    const t = await opened(undefined, '')
    t.link.change({ access: 'auto' })
    const { request_id, request } = t.wire.next()
    expect(request).toEqual({ subtype: 'set_permission_mode', mode: 'auto' })
    t.wire.says({ type: 'control_response', response: { subtype: 'error', request_id, error: 'Cannot set permission mode to auto' } })
    await settled()
    expect(t.wire.next()).toMatchObject(instead)
    expect(items(t.chat)).toEqual([])
  })

  it('tells that nobody is signed in', async () => {
    const t = await opened({ tokenSource: 'none', apiProvider: 'firstParty' })
    expect(t.signals).toMatchObject([{ kind: 'no_link', sign_in: true }])
    expect(t.wire.isQuiet).toBe(true)
  })

  it('sends the first message once it is open', async () => {
    const t = await opened()
    expect(t.wire.next()).toMatchObject({ type: 'user', message: { content: 'Hello' } })
    expect(kinds(t)).toEqual(['ready', 'turn_started'])
    expect(t.link.inTurn).toBe(true)
  })

  it('says once when an API key pays, not the subscription', async () => {
    const t = await opened()
    t.wire.says(init('ANTHROPIC_API_KEY'), init('ANTHROPIC_API_KEY'))
    await settled()
    expect(items(t.chat)).toMatchObject([{ type: 'status' }])
  })

  it('asks the user before a tool runs', async () => {
    const t = await opened()
    t.wire.next()
    const input = { command: 'rm x' }
    t.wire.says(init(), { type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input } })
    await settled()
    expect(t.signals.at(-1)).toMatchObject({ kind: 'permission_asked', request: 'r1', tool: 'Bash', detail: 'rm x', held: true })
    t.link.answer('r1', true)
    expect(t.wire.next()).toMatchObject({ response: { request_id: 'r1', response: { behavior: 'allow', updatedInput: input } } })
    expect(t.signals.at(-1)).toMatchObject({ kind: 'permission_taken', request: 'r1', allow: true })
  })

  it('takes a question back that Claude does not wait for any more', async () => {
    const t = await opened()
    t.wire.says({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } })
    t.wire.says({ type: 'control_cancel_request', request_id: 'r1' })
    await settled()
    expect(t.signals.at(-1)).toEqual({ kind: 'permission_dropped', request: 'r1' })
  })

  it('hands on its questions and the user\'s answers', async () => {
    const t = await opened()
    t.wire.next()
    const input = { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] }
    t.wire.says({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input } })
    await settled()
    expect(t.signals.at(-1)).toMatchObject({ kind: 'question_asked', text: 'Which?', options: ['A', 'B'] })
    t.link.reply(requestOf(t), 'B')
    expect(t.wire.next()).toMatchObject({ response: { response: { behavior: 'allow', updatedInput: { answers: { 'Which?': 'B' } } } } })
  })

  it('changes model, effort and access at once, but does not take off all limits', async () => {
    const t = await opened(undefined, '')
    expect(t.link.can({ access: 'full' })).toBe(false)
    t.link.change({ model: 'haiku', effort: 'low', access: 'plan' })
    expect([t.wire.next(), t.wire.next(), t.wire.next()].map(({ request }) => request)).toEqual([
      { subtype: 'set_model', model: 'haiku' }, { subtype: 'apply_flag_settings', settings: { effortLevel: 'low' } }, { subtype: 'set_permission_mode', mode: 'plan' }
    ])
  })

  it('tells a usage limit apart from other errors', async () => {
    const t = await opened()
    const resetsAt = Math.floor(Date.now() / 1000) + 3600
    t.wire.says(
      init(), { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' } },
      { type: 'result', subtype: 'success', is_error: true, result: 'You have hit your limit' }
    )
    await settled()
    expect(t.signals.slice(-2)).toEqual([{ kind: 'turn_ended' }, { kind: 'usage_limit', value: { window: 'session', resets_at: resetsAt } }])
    t.wire.says(init(), { type: 'result', subtype: 'success', is_error: true, result: 'Overloaded' })
    await settled()
    expect(t.signals.at(-1)).toEqual({ kind: 'turn_failed', value: 'Overloaded' })
  })

  it('says what its own helpers do, and that it goes on when one is done', async () => {
    const t = await opened()
    const works = (task_id: string, more: object = {}): object => ({ task_id, task_type: 'local_agent', description: `Look at ${task_id}`, ...more })
    const now = async (...tasks: object[]): Promise<[readonly string[], boolean]> => {
      t.wire.says({ type: 'system', subtype: 'background_tasks_changed', tasks })
      await settled()
      return [t.link.helpers, t.link.goesOn]
    }
    const [server, watcher, inner] = [works('c', { task_type: 'local_bash' }), works('d', { ambient: true }), works('e', { parent_task_id: 'a' })]
    t.wire.says(init(), { type: 'result', subtype: 'success', is_error: false, result: '' })
    expect(await now(works('a'), works('b'), inner, server, watcher)).toEqual([['Look at a', 'Look at b', 'Look at e'], false])
    // A command that ends, and the helper of a helper, are nothing it goes on for.
    expect(await now(works('a'), works('b'), watcher)).toEqual([['Look at a', 'Look at b'], false])
    expect(await now(works('b'))).toEqual([['Look at b'], true])
    t.wire.says(init())
    await settled()
    expect(t.link).toMatchObject({ inTurn: true, goesOn: false })
    // The next one is done while it works: it is told in that turn, or begins one after it.
    expect(await now()).toEqual([[], true])
    t.wire.says({ type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>b</task-id>' } })
    await settled()
    expect(t.link).toMatchObject({ inTurn: true, goesOn: false })
    expect(items(t.chat)).toEqual([])
  })

  it('leaves out what its subagents say', async () => {
    const t = await opened()
    t.wire.says({ type: 'assistant', uuid: 'u', parent_tool_use_id: 't', message: { id: 'm', content: [{ type: 'text', text: 'not mine' }] } })
    await settled()
    expect(items(t.chat)).toEqual([])
  })
})

describe('a link', () => {
  it('is saved as of what is in the chat', async () => {
    const t = talk('claude')
    t.link.open(opening())
    const before = JSON.stringify(t.link)
    t.wire.says({ type: 'control_response', response: { subtype: 'success', request_id: 'cosmo-1', response: {} } })
    // Heard, but not in the chat yet.
    expect(JSON.stringify(t.link)).toBe(before)
    await settled()
    expect(JSON.parse(JSON.stringify(t.link))).toMatchObject({ protocol: 'claude', state: { ready: true } })
  })

  it('hands over what came in before it says that the program ended', () => {
    const t = talk('claude')
    t.link.open(opening())
    const seen: string[] = []
    t.link.on('exit', () => seen.push(...kinds(t)))
    t.wire.says({ type: 'control_response', response: { subtype: 'success', request_id: 'cosmo-1', response: {} } })
    t.wire.end(true)
    expect(seen).toContain('ready')
  })
})
