import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { folder, write } from './util/session'
import { follow, items, readAll, until } from './util/session_reader'
import { writeDecision } from '../../src/core/bus'
import { setLocale } from '../../src/core/i18n'
import type { Json } from '../../src/core/session/json'
import { OllamaSession } from '../../src/core/session/ollama_agent'
import { complete, openModel, tags, Window } from '../../src/core/session/ollama_client'
import type { Message } from '../../src/core/session/ollama_client'
import { Conversation } from '../../src/core/session/ollama_conversation'
import { OllamaReader } from '../../src/core/session/ollama_journal'
import { accessOf, projectPath, Tools, toolsFor } from '../../src/core/session/ollama_tools'
import { Store } from '../../src/core/store'

const json = (v: unknown): Json => v as Json

describe('tools', () => {
  /** Tools whose questions are answered with `allow`; `asked` lists them. */
  function tools(root: string, access: 'read' | 'ask' | 'edit' | 'all', allow = false): { run: Tools['run']; asked: string[] } {
    const asked: string[] = []
    const made = new Tools(root, access, async (_, name) => {
      asked.push(name)
      if (!allow) throw new Error('User declined')
    })
    return { run: made.run.bind(made), asked }
  }
  const file = json({ path: 'sample.txt', content: 'test' })

  it('stay in the project', () => {
    const root = folder('project')
    fs.symlinkSync(path.dirname(root), path.join(root, 'linked'))
    fs.mkdirSync(path.join(root, 'sub/.git'), { recursive: true })
    for (const outside of ['../outside', '.cosmo/runs/events', '/', 'linked/outside', '.git/config', '.GIT/config', 'sub/.git/hooks/pre-commit', 'sub/../../x']) {
      expect(() => projectPath(root, outside), outside).toThrow()
    }
    expect(projectPath(root, 'new/deep/a.txt')).toBe(path.join(root, 'new/deep/a.txt'))
    expect(projectPath(root, '.')).toBe(root)
    expect(projectPath(root, '.github/x')).toBe(path.join(root, '.github/x'))
  })

  it('ask as the permission mode says', async () => {
    const root = folder('project')
    expect([['--read-only'], ['--auto-edit'], ['--allow-all'], []].map(accessOf)).toEqual(['read', 'edit', 'all', 'ask'])
    expect(toolsFor('read')).toHaveLength(2)
    const read = tools(root, 'read')
    await expect(read.run('1', 'write_file', file)).rejects.toThrow('not available')
    await expect(read.run('2', 'run_command', json({ command: 'echo test' }))).rejects.toThrow('not available')
    const declined = tools(root, 'ask')
    await expect(declined.run('3', 'write_file', file)).rejects.toThrow('declined')
    expect(fs.existsSync(path.join(root, 'sample.txt'))).toBe(false)
    const allowed = tools(root, 'ask', true)
    await allowed.run('4', 'write_file', file)
    expect(await allowed.run('5', 'read_file', file)).toBe('test')
    expect(allowed.asked).toEqual(['write_file'])
    // Auto: a write goes ahead, a command still asks.
    const edit = tools(root, 'edit')
    await edit.run('6', 'write_file', json({ path: 'new/deep/a.txt', content: 'auto' }))
    expect(fs.readFileSync(path.join(root, 'new/deep/a.txt'), 'utf8')).toBe('auto')
    await expect(edit.run('7', 'run_command', json({ command: 'echo hi' }))).rejects.toThrow('declined')
    // Full: nothing asks.
    const all = tools(root, 'all')
    expect(await all.run('8', 'run_command', json({ command: 'echo hi' }))).toBe('hi')
    expect([edit.asked, all.asked]).toEqual([['run_command'], []])
  })

  it('tell all that a failed command printed', async () => {
    const all = tools(folder('project'), 'all')
    // `cmd.exe` runs it on Windows.
    const command = process.platform === 'win32' ? 'echo out& echo err>&2& exit 3' : 'echo out; echo err >&2; exit 3'
    await expect(all.run('1', 'run_command', json({ command }))).rejects.toThrow(/out\r?\nerr\r?\n\[exit code 3\]/)
    await expect(all.run('2', 'read_file', json({}))).rejects.toThrow('Missing path')
  })
})

describe('context', () => {
  it('comes from the model', () => {
    expect(Window.of(json({ serving_context_length: 16384, model_info: { 'qwen3.context_length': 40960 } }))).toEqual({ tokens: 16384, num_ctx: null })
    expect(Window.of(json({ parameters: 'temperature 0.6\nnum_ctx                        12000\nstop "<|im_end|>"' }))).toEqual({ tokens: 12000, num_ctx: null })
    // Nothing set: Cosmo asks for its default, at most what the model knows.
    expect(Window.of(json({ model_info: { 'qwen3.context_length': 40960 } }))).toEqual({ tokens: 8192, num_ctx: 8192 })
    expect(Window.of(json({ model_info: { 'llama.context_length': 4096 } }))).toEqual({ tokens: 4096, num_ctx: 4096 })
    expect(Window.of(json({}))).toEqual({ tokens: 8192, num_ctx: 8192 })
    expect([8192, 1024].map((tokens) => Window.budget({ tokens, num_ctx: null }))).toEqual([6144, 512])
  })

  it('has room made by the oldest exchanges, then by long outputs', () => {
    const window: Window = { tokens: 1024, num_ctx: null }
    const long = 'x'.repeat(600)
    const old: Message[] = [
      { role: 'system', content: 'rules' }, { role: 'user', content: long }, { role: 'assistant', content: long }, { role: 'user', content: long },
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: json({ path: 'a' }) } }] },
      { role: 'tool', tool_name: 'read_file', content: long }, { role: 'assistant', content: 'ok' }
    ]
    const fits = (c: Conversation): boolean => Buffer.byteLength(JSON.stringify(c.messages)) / 3 <= Window.budget(window) + 5
    const talk = new Conversation(old, window)
    talk.ask('now this')
    // Whole exchanges left, the oldest first; the instructions and this turn stay.
    expect(talk.fit([])).toBe(2)
    expect(talk.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'assistant', 'user'])
    expect(fits(talk)).toBe(true)

    // This turn alone is too big: its tool output is cut, not the request.
    const turn = new Conversation([{ role: 'system', content: 'rules' }], window)
    turn.ask('read it')
    turn.messages.push({ role: 'tool', tool_name: 'read_file', content: 'y'.repeat(5000) })
    expect(turn.fit([])).toBe(0)
    expect(turn.messages[2]!.content).toMatch(/^y{200,}\n\[output cut/)
    expect(fits(turn)).toBe(true)

    // A message that cannot fit says so.
    const hopeless = new Conversation([], window)
    hopeless.ask('z'.repeat(5000))
    expect(() => hopeless.fit([])).toThrow('larger context')
  })
})

describe('journal', () => {
  const event = (kind: string, more: object = {}): string => JSON.stringify({ event: kind, ...more })
  const ANSWER = [
    event('user', { text: 'hi' }), event('thinking_delta', { id: 'k', text: 'Let me' }), event('delta', { id: 'k', text: 'Hel' }), event('delta', { id: 'k', text: 'l' }),
    event('thinking_delta', { id: 'k', text: ' greet' }), event('thinking', { id: 'k', text: 'Let me greet' }), event('reply', { id: 'k', text: 'Hello' }),
    event('trimmed', { count: 3 }), event('done')
  ]

  it('an answer grows in the chat', async () => {
    setLocale('en')
    const { chat, signals } = await readAll(new OllamaReader(write(path.join(folder(), 'run.ollama.jsonl'), ANSWER)))
    expect(items(chat)).toMatchObject([
      { type: 'user_message', text: 'hi' }, { type: 'thinking', text: 'Let me greet' }, { type: 'agent_text', text: 'Hello' }, { type: 'status', text: expect.stringContaining('3') }
    ])
    expect(signals).toEqual([{ kind: 'turn_started' }, { kind: 'turn_ended' }])
  })

  it('after a restart in the middle of an answer all of it is there', async () => {
    const file = write(path.join(folder(), 'run.ollama.jsonl'), ANSWER.slice(0, 3))
    const before = new OllamaReader(file)
    const { chat } = await readAll(before)
    expect(items(chat)[2]).toEqual({ type: 'agent_text', text: 'Hel' })
    fs.appendFileSync(file, `${ANSWER[3]}\n`)
    await readAll(new OllamaReader(...(before.position() as [string, number])), chat)
    expect(items(chat)).toHaveLength(3)
    expect(items(chat)[2]).toEqual({ type: 'agent_text', text: 'Hell' })
  })
})

describe('session', () => {
  /** A stand-in for the Ollama server; `answers` are the pieces of each reply to `/api/chat`. */
  async function server(answers: object[][]): Promise<{ port: number; asked: { messages: Message[]; options?: object }[] }> {
    const asked: { messages: Message[]; options?: object }[] = []
    const made = http.createServer(async (request, response) => {
      let body = ''
      for await (const piece of request) body += piece
      if (request.url === '/api/tags') return response.end(JSON.stringify({ models: [{ name: 'tiny:1b' }, { name: 'big:cloud' }, { name: 'far', remote_host: 'x' }] }))
      if (request.url === '/api/show') return response.end(JSON.stringify({ model_info: { 'tiny.context_length': 4096 } }))
      asked.push(JSON.parse(body))
      for (const piece of answers.shift() ?? []) response.write(`${JSON.stringify(piece)}\n`)
      response.end()
    })
    await new Promise<void>((resolve) => made.listen(0, '127.0.0.1', resolve))
    onTestFinished(() => void made.close())
    return { port: (made.address() as AddressInfo).port, asked }
  }
  const says = (content: string): object => ({ message: { content } })
  const done = { done: true, prompt_eval_count: 40 }

  async function session(answers: object[][], access: 'ask' | 'all') {
    const root = folder('project')
    const store = new Store(root)
    fs.mkdirSync(store.runsDir(), { recursive: true })
    const { port, asked } = await server(answers)
    const made = new OllamaSession({ store, id: 'run', root, port, model: 'tiny:1b', access }, [{ role: 'system', content: 'rules' }], await openModel(port, 'tiny:1b'))
    const got = follow(new OllamaReader(path.join(store.runsDir(), 'run.ollama.jsonl')))
    return { made, root, store, asked, got }
  }

  it('knows the local models only', async () => {
    const { port } = await server([[says('4'), says('2'), done], [says('cut')]])
    expect(await tags(port)).toEqual(['tiny:1b'])
    expect(await complete(port, 'tiny:1b', 'x')).toBe('42')
    await expect(complete(port, 'tiny:1b', 'x')).rejects.toThrow('before the answer was complete')
    await expect(complete(port, 'big:cloud', 'x')).rejects.toThrow('Choose a downloaded')
  })

  it('runs a tool when the user allows it, then answers', async () => {
    const call = { message: { content: '', tool_calls: [{ function: { name: 'write_file', arguments: { path: 'a.txt', content: 'hi' } } }] } }
    const { made, root, store, asked, got } = await session([[call, done], [says('Writ'), says('ten.'), done]], 'ask')
    const turn = made.turn('write it')
    await until(() => got.signals.some((s) => s.kind === 'permission_asked'))
    expect(fs.existsSync(path.join(root, 'a.txt'))).toBe(false)
    const question = got.signals.find((s) => s.kind === 'permission_asked')!
    expect(question).toMatchObject({ tool: 'write_file', held: true })
    writeDecision(store, 'run', question.request, true)
    expect(await turn).toBe(true)
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('hi')
    expect(asked[1]!.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool'])
    expect(asked[0]!.options).toEqual({ num_ctx: 4096 })
    await until(() => got.signals.at(-1)?.kind === 'turn_ended')
    expect(items(got.chat)).toMatchObject([
      { type: 'user_message', text: 'write it' }, { type: 'tool_call', name: 'write_file', output: 'Saved', status: 'ok' }, { type: 'diff', file: 'a.txt' }, { type: 'agent_text', text: 'Written.' }
    ])
  })

  it('leaves the conversation as it was when a turn fails', async () => {
    const { made, got } = await session([[{ error: 'out of memory' }]], 'all')
    expect(await made.turn('hello')).toBe(false)
    expect(made.messages()).toEqual([{ role: 'system', content: 'rules' }])
    await until(() => got.signals.some((s) => s.kind === 'turn_failed'))
    expect(got.signals.at(-1)).toEqual({ kind: 'turn_failed', value: 'out of memory' })
  })
})
