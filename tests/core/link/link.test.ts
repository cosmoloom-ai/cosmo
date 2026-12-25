import { describe, expect, it } from 'vitest'
import '../util/session'
import { items } from '../util/session_reader'
import type { AcpServer } from '../../../src/core/mcp/launch'
import type { Opening } from '../../../src/core/link/adapter'
import { talk, type Talk } from './fake_wire'

const opening = (more: Partial<Opening> = {}): Opening => ({
  cwd: '/work', resume: null, model: null, effort: null, access: 'cli', modes: {}, folders: [], servers: [], own_server: false, rules: null, own_key: false, ...more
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

  it('tells what each turn used, however the agent counts', async () => {
    const t = await opened({}, [option('model', 'model', 'big', ['big'])])
    const turn = async (result: object, before: object[] = []): Promise<unknown> => {
      const { id } = t.wire.next()
      for (const update of before) t.wire.says({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update } })
      t.wire.says(answer(id, { stopReason: 'end_turn', ...result }))
      await settled()
      const told = t.signals.findLast(({ kind }) => kind === 'turn_used')
      t.signals.length = 0
      t.link.send('More')
      return told && { ...told, turn: undefined }
    }
    const used = (input: number, output: number, cache_read: number, cost: object | null = null): object => ({ kind: 'turn_used', model: 'big', tokens: { input, output, cache_read, cache_write: 0 }, cost })
    // Antigravity: its thoughts are part of the output. OpenCode: they are not, and it says what the conversation cost so far.
    expect(await turn({ usage: { inputTokens: 14007, outputTokens: 202, cachedReadTokens: 9407, cachedWriteTokens: 0, thoughtTokens: 132, totalTokens: 23616 } })).toEqual(used(14007, 202, 9407))
    const cost = { sessionUpdate: 'usage_update', used: 16_710, size: 200_000, cost: { amount: 0.5, currency: 'USD' } }
    expect(await turn({ usage: { inputTokens: 3784, outputTokens: 34, totalTokens: 16710, thoughtTokens: 92, cachedReadTokens: 12800 } }, [cost])).toEqual(used(3784, 126, 12800, { usd: 0.5, of: 'conversation' }))
    // Grok, as its documents say: what it read from the cache is part of the input.
    const grok = { inputTokens: 48210, outputTokens: 1893, cachedReadTokens: 41000, reasoningTokens: 412, totalTokens: 50103, costUsdTicks: 126_890_500 }
    expect(await turn({ _meta: { usage: grok } })).toEqual(used(7210, 1893, 41000, { usd: 0.01268905, of: 'turn' }))
    expect(await turn({ _meta: { usage: { ...grok, costIsPartial: true } } })).toMatchObject({ cost: { usd: 0.5 } })
    expect(await turn({})).toBeUndefined()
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

  it('gets the rules with the session, where the agent has a place for them', async () => {
    const t = talk('acp')
    t.link.open(opening({ rules: 'Use Cosmo.' }))
    t.wire.says(answer(t.wire.next().id, { protocolVersion: 1 }))
    expect(t.wire.next()).toMatchObject({ method: 'session/new', params: { _meta: { antigravity: { systemPrompt: { append: 'Use Cosmo.' } } } } })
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

  it('does not ask for the tools of Cosmo itself, but for those of another server with its name', async () => {
    const [t, other] = [await opened({ own_server: true }), await opened()]
    t.wire.next()
    other.wire.next()
    const asks = (id: number, ServerName: string): object => ({ jsonrpc: '2.0', id, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: `t${id}`, rawInput: { ServerName, ToolName: 'delegate_task' } }, options: [{ optionId: 'y', name: 'Yes', kind: 'allow_once' }, { optionId: 'n', name: 'No', kind: 'reject_once' }] } })
    t.wire.says(asks(7, 'cosmo'), asks(8, 'files'))
    other.wire.says(asks(7, 'cosmo'))
    expect(t.wire.next()).toEqual(answer(7, { outcome: { outcome: 'selected', optionId: 'y' } }))
    await settled()
    for (const one of [t, other]) {
      expect(one.wire.isQuiet).toBe(true)
      expect(kinds(one)).toContain('permission_asked')
    }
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

  const says = (update: object): object => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update } })
  const speaks = (text: string): object => says({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  const helper = (childSessionId: string, status: string, more: object = {}): object => (
    { jsonrpc: '2.0', method: 'opencode/session/child_update', params: { rootSessionId: 's1', childSessionId, depth: 1, title: `Look at ${childSessionId}`, type: 'status', status, ...more } }
  )
  /** The turn that the first message began is over. */
  async function rested(...before: object[]): Promise<Talk> {
    const t = await opened()
    const { id } = t.wire.next()
    t.wire.says(...before, answer(id, { stopReason: 'end_turn' }))
    await settled()
    return t
  }

  it('says what its own helpers do, and that it goes on by itself when one is done', async () => {
    const t = await rested(helper('a', 'created'), helper('a', 'running'), helper('b', 'running'), helper('c', 'running', { depth: 2 }), helper('x', 'running', { rootSessionId: 'other' }))
    expect(t.link).toMatchObject({ inTurn: false, helpers: ['Look at a', 'Look at b', 'Look at c'] })
    // The helper of a helper is not its own to hear of.
    t.wire.says(helper('c', 'completed'), helper('c', 'completed', { depth: 2 }))
    t.wire.says(helper('a', 'completed'))
    await settled()
    expect(t.link).toMatchObject({ inTurn: true, endsQuietly: true, helpers: ['Look at b'] })
    t.wire.says(speaks('a found it'))
    await settled()
    t.link.wentQuiet()
    expect(t.link.inTurn).toBe(false)
    expect(items(t.chat).at(-1)).toMatchObject({ type: 'agent_text', text: 'a found it' })
    expect(kinds(t).slice(-4)).toEqual(['turn_started', 'turn_ended', 'turn_started', 'turn_ended'])
  })

  it('goes on after a turn in which a helper was done, but not while a tool runs', async () => {
    const t = await rested(helper('a', 'running'), helper('a', 'completed'))
    expect(t.link).toMatchObject({ inTurn: true, endsQuietly: true })
    t.wire.says(says({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Tests', status: 'in_progress' }))
    await settled()
    t.link.wentQuiet()
    expect(t.link).toMatchObject({ inTurn: true, endsQuietly: false })
    // A message of the user's begins a turn that has an end.
    t.link.send('And?')
    expect(t.link).toMatchObject({ inTurn: true, endsQuietly: false })
  })

  it('ends what its helpers do when the user stops it', async () => {
    const t = await rested(helper('a', 'running'))
    t.link.interrupt()
    expect(t.wire.next()).toMatchObject({ method: 'session/cancel' })
    t.wire.says(helper('a', 'cancelled'))
    await settled()
    expect(t.link).toMatchObject({ inTurn: false, helpers: [] })
    expect(kinds(t).at(-1)).toBe('interrupted')
  })

  it('tells the commands it left running, and speaks by itself only after such a one', async () => {
    const quiet = await rested()
    quiet.wire.says(speaks('and that was all'))
    await settled()
    expect(quiet.link.inTurn).toBe(false)
    const call = { toolCallId: 't1', title: 'npm test', kind: 'execute' }
    const t = await rested(says({ sessionUpdate: 'tool_call', status: 'pending', ...call }), says({ sessionUpdate: 'tool_call_update', status: 'completed', ...call, rawOutput: { metadata: { status: 'running', pid: 42 } } }))
    expect(t.link).toMatchObject({ inTurn: false, leftRunning: [{ title: 'npm test', pid: 42 }] })
    t.wire.says(speaks('all pass'))
    await settled()
    expect(t.link).toMatchObject({ inTurn: true, endsQuietly: true })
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

  it('says what its own helpers do; it is told when the last is done, and not when the user stopped them', async () => {
    const t = await opened()
    started(t)
    t.wire.next()
    const turn = (threadId: string, id: string, status = ''): object => ({ method: status ? 'turn/completed' : 'turn/started', params: { threadId, turn: { id, status } } })
    const begins = (name: string): object => ({ method: 'item/started', params: { threadId: 'th', item: { type: 'subAgentActivity', id: `s-${name}`, kind: 'started', agentThreadId: name, agentPath: `/root/${name}` } } })
    const shell = (method: string, processId: string): object => ({ method, params: { threadId: 'b', item: { type: 'commandExecution', id: `c${processId}`, processId, command: 'sleep 9' } } })
    t.wire.says(turn('th', 'u1'), begins('a'), turn('a', 'a1'), begins('b'), turn('b', 'b1'), turn('th', 'u1', 'completed'))
    await settled()
    expect(t.link).toMatchObject({ inTurn: false, helpers: ['a', 'b'] })
    t.wire.says(turn('a', 'a1', 'completed'))
    await settled()
    expect(kinds(t).at(-1)).toBe('turn_ended')
    t.wire.says(turn('b', 'b1', 'completed'))
    await settled()
    expect(t.link.helpers).toEqual([])
    expect(t.signals.at(-1)).toMatchObject({ kind: 'left_done', what: 'helpers' })

    t.wire.says(turn('b', 'b2'), shell('item/started', '7'), shell('item/started', '8'), shell('item/completed', '7'))
    t.link.interrupt()
    expect(t.wire.next()).toMatchObject({ method: 'turn/interrupt', params: { threadId: 'b', turnId: 'b2' } })
    t.wire.says(turn('b', 'b2', 'interrupted'))
    await settled()
    // The command it waited for would go on.
    expect(t.wire.next()).toMatchObject({ method: 'thread/backgroundTerminals/terminate', params: { threadId: 'b', processId: '8' } })
    expect(t.link.helpers).toEqual([])
    expect(kinds(t).at(-1)).toBe('interrupted')
  })

  it('tells the commands it left running, and how each ended', async () => {
    const t = await opened()
    started(t)
    t.wire.next()
    const command = (method: string, id: string, more: object = {}): object => ({ method, params: { threadId: 'th', item: { type: 'commandExecution', id, processId: id, command: `/bin/zsh -lc 'npm run ${id}'`, ...more } } })
    t.wire.says({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'u1' } } }, command('item/started', 'lint'), command('item/completed', 'lint'), command('item/started', 'test'), command('item/started', 'dev'))
    await settled()
    expect(t.link.leftRunning).toEqual([])
    t.wire.says({ method: 'turn/completed', params: { threadId: 'th', turn: { id: 'u1', status: 'completed' } } })
    await settled()
    expect(t.link.leftRunning.map(({ title }) => title)).toEqual(['npm run test', 'npm run dev'])
    t.wire.says(command('item/completed', 'test', { exitCode: 1, aggregatedOutput: '2 tests failed\n' }))
    await settled()
    expect(t.link.leftRunning.map(({ title }) => title)).toEqual(['npm run dev'])
    expect(t.signals.at(-1)).toEqual({ kind: 'left_done', what: 'command', text: 'The command you left running has ended with exit code 1: npm run test\nIt printed:\n2 tests failed' })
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
    expect(t.link.leftRunning).toEqual([{ title: 'Look at c', pid: null }])
    // The helper of a helper is nothing it goes on for.
    expect(await now(works('a'), works('b'), server, watcher)).toEqual([['Look at a', 'Look at b'], false])
    expect(await now(works('b'), server)).toEqual([['Look at b'], true])
    t.wire.says(init())
    await settled()
    expect(t.link).toMatchObject({ inTurn: true, goesOn: false })
    // The next one is done while it works: it is told in that turn, or begins one after it.
    expect(await now(server)).toEqual([[], true])
    t.wire.says({ type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>b</task-id>' } })
    await settled()
    expect(t.link).toMatchObject({ inTurn: true, goesOn: false })
    // It hears of the end of a command, too.
    expect(await now()).toEqual([[], true])
    expect(t.link.leftRunning).toEqual([])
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
