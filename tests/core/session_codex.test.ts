import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { age, folder, write } from './util/session'
import { context, follow, items, readAll, replay, until } from './util/session_reader'
import { ProviderSettings } from '../../src/core/config'
import { Chat } from '../../src/core/session/chat'
import { codexReader, record } from '../../src/core/session/codex'
import type { Emit } from '../../src/core/session/emit'
import type { Json } from '../../src/core/session/json'
import { readerWithSettings } from '../../src/core/session/source'

const plain = (v: Json, out: Emit): void => record(v, out, null)
const meta = (id: string, cwd: string): string => JSON.stringify({ type: 'session_meta', payload: { id, cwd } })
const said = (message: string): string => JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message } })

describe('rollout', () => {
  it('becomes chat', () => {
    const { chat, signals } = replay(plain, [
      '{"type":"session_meta","payload":{"id":"abc","cwd":"/w"}}',
      '{"type":"event_msg","payload":{"type":"user_message","message":"<environment_context>x</environment_context>"}}',
      '{"type":"event_msg","payload":{"type":"user_message","message":"Add a test"}}',
      '{"type":"event_msg","payload":{"type":"agent_reasoning","text":"Planning"}}',
      '{"type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{\\"command\\":[\\"bash\\",\\"-lc\\",\\"cargo test\\"]}","call_id":"c1"}}',
      '{"type":"response_item","payload":{"type":"function_call_output","call_id":"c1","output":"{\\"output\\":\\"failed\\",\\"metadata\\":{\\"exit_code\\":1}}"}}',
      '{"type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","call_id":"c2","input":"*** Begin Patch\\n*** Update File: a.rs\\n-x\\n+y\\n*** End Patch"}}',
      '{"type":"event_msg","payload":{"type":"agent_message","message":"Done."}}',
      '{"type":"event_msg","payload":{"type":"task_complete"}}'
    ])
    expect(items(chat)).toMatchObject([
      { type: 'user_message', text: 'Add a test' },
      { type: 'thinking', text: 'Planning' },
      { type: 'tool_call', input: 'cargo test', output: 'failed', status: 'error' },
      { type: 'tool_call', input: 'a.rs' },
      { type: 'diff', file: 'a.rs' },
      { type: 'agent_text', text: 'Done.' }
    ])
    expect(signals).toEqual([{ kind: 'turn_started' }, { kind: 'turn_ended' }])
  })

  it('shows the items of newer builds once', () => {
    const chat = new Chat()
    chat.userMessage('Hi')
    const { signals } = replay(plain, [
      '{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","id":"u","content":[{"type":"text","text":"Hi"}]}}}',
      '{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","id":"m","content":[{"type":"Text","text":"Hello"}]}}}',
      '{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Hello"}]}}',
      '{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"Hello"}}'
    ], chat)
    expect(items(chat)).toEqual([{ type: 'user_message', text: 'Hi' }, { type: 'agent_text', text: 'Hello' }])
    expect(chat.entries()[1]!.key).toBe('codex:m')
    expect(signals).toEqual([{ kind: 'turn_started' }, { kind: 'turn_ended' }])
  })

  it('reads the exit code newer builds print before the output', () => {
    const output = 'Chunk ID: 1\nWall time: 0.1 seconds\nProcess exited with code 2\nOutput:\nno such file'
    const { chat } = replay(plain, [
      '{"type":"response_item","payload":{"type":"function_call","name":"exec_command","arguments":"{\\"cmd\\":\\"cat x\\"}","call_id":"c"}}',
      JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'c', output } })
    ])
    expect(items(chat)).toMatchObject([{ input: 'cat x', output: 'no such file', status: 'error' }])
  })

  it('tells once why there is no reply', () => {
    const { ops, signals } = replay(plain, ['{"type":"event_msg","payload":{"type":"task_complete","error":{"message":"context too small"}}}'])
    expect(ops).toEqual([])
    expect(signals).toEqual([{ kind: 'turn_failed', value: 'context too small' }])
  })

  it('takes a usage limit for a limit, not for a failure', () => {
    const limit = replay(plain, [
      '{"type":"event_msg","payload":{"type":"error","message":"You\'ve hit your usage limit. Try again in 3 hours.","codex_error_info":"usage_limit_exceeded"}}'
    ])
    expect(limit.signals).toEqual([{ kind: 'turn_ended' }, { kind: 'usage_limit', value: { window: null, resets_at: expect.any(Number) } }])
    const other = replay(plain, ['{"type":"event_msg","payload":{"type":"error","message":"stream disconnected"}}'])
    expect(other.signals).toEqual([{ kind: 'turn_failed', value: 'stream disconnected' }])
    // One read back long after it reset is only the failure it was.
    const old = replay(plain, ['{"timestamp":"2025-01-01T00:00:00Z","type":"event_msg","payload":{"type":"error","message":"You\'ve hit your usage limit. Try again in 3 hours."}}'])
    expect(old.signals.map((s) => s.kind)).toEqual(['turn_failed'])
  })
})

describe('reader', () => {
  it('leaves the rollout of one run to that run', async () => {
    const cwd = folder()
    write(path.join(cwd, 'profile/sessions/rollout-abc.jsonl'), [meta('abc', cwd)])
    // The user's own variable moves the folder.
    const settings: ProviderSettings = { ...ProviderSettings.default('codex'), env: new Map([['CODEX_HOME', 'profile']]) }
    const ctx = context(cwd)
    const first = await readAll(readerWithSettings(settings, ctx)!)
    const second = await readAll(readerWithSettings(settings, ctx)!)
    expect(first.signals).toContainEqual({ kind: 'session_id', value: 'abc' })
    expect(second.signals).toEqual([])
  })

  it('finds a new rollout under a year folder that is a month old', async () => {
    const home = folder('codex')
    const cwd = folder()
    const id = '01a28993-eac5-73e2-b7db-530e2eadd7a7'
    const sessions = path.join(home, 'sessions')
    for (const day of ['2026/11/30', '2025/12/31']) fs.mkdirSync(path.join(sessions, day), { recursive: true })
    const file = write(path.join(sessions, `2026/12/18/rollout-2026-12-18T17-35-02-${id}.jsonl`), [meta(id, cwd)])
    age(30, sessions, path.join(sessions, '2026'), path.join(sessions, '2026/12'))
    const got = await readAll(codexReader(context(cwd, { home })))
    expect(got.signals).toEqual([{ kind: 'session_id', value: id }, { kind: 'source_path', value: file }])
  })

  it('finds a resumed session of any day and reads only what is new', async () => {
    const home = folder('codex')
    const cwd = folder()
    const file = write(path.join(home, 'sessions/2025/01/02/rollout-2025-01-02T00-00-00-old.jsonl'), [meta('old', cwd), said('long ago')])
    write(path.join(home, 'sessions/2026/12/18/rollout-2026-12-18T00-00-00-x.jsonl'), [meta('x', cwd)])
    // The run starts after that file was written.
    const got = follow(codexReader(context(cwd, { home, session: 'old', started: Date.now() / 1000 + 1 })))
    await until(() => got.signals.length > 0)
    expect(got.signals).toEqual([{ kind: 'source_path', value: file }])
    fs.appendFileSync(file, `${said('now')}\n`)
    await until(() => got.chat.entries().length > 0)
    expect(items(got.chat)).toEqual([{ type: 'agent_text', text: 'now' }])
  })

  it('adds nothing when a rollout is read again from an older place', async () => {
    const cwd = folder()
    const source = write(path.join(cwd, 'rollout-x.jsonl'), [
      '{"type":"event_msg","payload":{"type":"user_message","message":"Add a test"}}',
      '{"type":"event_msg","payload":{"type":"agent_reasoning","text":"Planlama \u00e7ok \u{1f600}"}}\r',
      '',
      '{"type":"event_msg","payload":{"type":"agent_message","message":"Done."}}',
      '{"type":"event_msg","payload":{"type":"turn_aborted"}}'
    ])
    const chat = new Chat()
    const first = codexReader(context(cwd, { source }))
    await readAll(first, chat)
    expect(first.position()).toEqual([source, fs.statSync(source).size])
    expect(chat.entries()).toHaveLength(4)
    // The place of a line in the file is its key, from wherever the reading starts.
    const starts = fs.readFileSync(source, 'latin1').split('\n').map((_, i, all) => all.slice(0, i).join('\n').length + (i > 0 ? 1 : 0))
    expect(chat.entries().map((e) => e.key?.replace(/.*:/, ''))).toEqual([0, 1, 3, 4].map((i) => String(starts[i])))
    for (const offset of [0, starts[1]!, starts[3]!]) await readAll(codexReader(context(cwd, { source, offset })), chat)
    expect(chat.entries()).toHaveLength(4)
    // Two rollouts of one run do not mix their places up.
    const other = write(path.join(cwd, 'rollout-y.jsonl'), ['{"type":"event_msg","payload":{"type":"user_message","message":"More"}}'])
    await readAll(codexReader(context(cwd, { source: other })), chat)
    expect(chat.entries()).toHaveLength(5)
  })

  it('keys its records as chats saved by older versions have them', async () => {
    const cwd = folder()
    const source = write(path.join(cwd, 'rollout-x.jsonl'), [said('a')])
    const { chat } = await readAll(codexReader(context(cwd, { source })))
    // FNV-1a of `rollout-x.jsonl`.
    let hash = 0xcbf29ce484222325n
    for (const c of 'rollout-x.jsonl') hash = ((hash ^ BigInt(c.charCodeAt(0))) * 0x100000001b3n) & 0xffffffffffffffffn
    expect(chat.entries()[0]!.key).toBe(`codex@${hash.toString(16).padStart(16, '0')}:0`)
  })
})
